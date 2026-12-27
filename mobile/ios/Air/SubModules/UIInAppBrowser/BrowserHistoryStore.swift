import Combine
import Foundation
import GRDB
import WalletContext
import WalletCore

private let log = Log("BrowserHistoryStore")

@MainActor
public final class BrowserHistoryStore: WalletCoreData.EventsObserver {

    public static let shared = BrowserHistoryStore()

    private static let maxItemsPerTag = 100

    private let onLoadedSubject = PassthroughSubject<Void, Never>()
    private let onChangedSubject = PassthroughSubject<Void, Never>()
    
    public var onLoaded: AnyPublisher<Void, Never> {
        onLoadedSubject.eraseToAnyPublisher()
    }

    public var onChanged: AnyPublisher<Void, Never> {
        onChangedSubject.eraseToAnyPublisher()
    }

    private var cachedAccountId: String?
    private var isLoaded: Bool = false
    public private(set) var items: [BrowserHistoryItem] = []

    private init() {
        WalletCoreData.add(eventObserver: self)
        loadCurrentAccount()
    }

    public func saveVisit(accountId: String, url: String, title: String, favicon: String, tag: String?) {
        let now = Date()

        // Update in-memory cache immediately — only when the DB load has completed,
        // so we don't add an item that will be wiped by the in-flight read.
        if cachedAccountId == accountId, isLoaded {
            let normalized = url.lowercased()
            items.removeAll { $0.url.lowercased() == normalized && $0.tag == tag }
            let newItem = BrowserHistoryItem(accountId: accountId, tag: tag,
                                             url: url, title: title, favicon: favicon, visitDate: now)
            items.insert(newItem, at: 0)
            onChangedSubject.send()
        }

        // Persist asynchronously off the main thread.
        let maxItems = Self.maxItemsPerTag
        Task.detached {
            guard let db else { return }
            do {
                try db.write { db in
                    // Deduplicate on (accountId, url, tag) — matches the UNIQUE constraint.
                    // Use === (IS) for null-safe tag comparison.
                    try BrowserHistoryItem
                        .filter(Column("accountId") == accountId
                            && Column("url") == url
                            && Column("tag") === tag)
                        .deleteAll(db)
                    let item = BrowserHistoryItem(accountId: accountId, tag: tag, url: url, title: title, favicon: favicon, visitDate: now)
                    try item.insert(db)
                    try db.execute(sql: """
                        DELETE FROM browser_history
                        WHERE accountId = ? AND tag IS ? AND rowid NOT IN (
                            SELECT rowid FROM browser_history
                            WHERE accountId = ? AND tag IS ?
                            ORDER BY visitDate DESC
                            LIMIT ?
                        )
                        """, arguments: [accountId, tag, accountId, tag, maxItems])
                }
            } catch {
                log.error("saveVisit failed: \(error, .public)")
            }
        }
    }

    public func removeVisits(accountId: String, tag: String, where isRemoved: @escaping @Sendable (_ url: String) -> Bool) {
        if cachedAccountId == accountId, isLoaded {
            items.removeAll { $0.tag == tag && isRemoved($0.url) }
            onChangedSubject.send()
        }

        Task.detached {
            guard let db else { return }
            do {
                try db.write { try Self.deleteVisits(accountId: accountId, tag: tag, where: isRemoved, db: $0) }
            } catch {
                log.error("removeVisits failed: \(error, .public)")
            }
        }
    }

    nonisolated static func deleteVisits(
        accountId: String,
        tag: String,
        where isRemoved: (_ url: String) -> Bool,
        db: Database
    ) throws {
        let visits = BrowserHistoryItem.filter(Column("accountId") == accountId && Column("tag") === tag)
        let removedURLs = try visits.fetchAll(db).map(\.url).filter(isRemoved)
        for url in removedURLs {
            try visits.filter(Column("url") == url).deleteAll(db)
        }
    }

    // MARK: - WalletCoreData.EventsObserver

    public func walletCore(event: WalletCoreData.Event) {
        switch event {
        case .accountChanged(let accountId, _):
            loadForAccount(accountId)
        case .accountDeleted(let accountId):
            if cachedAccountId == accountId {
                items = []
                isLoaded = false
                cachedAccountId = nil
                onChangedSubject.send()
            }
        case .accountsReset:
            items = []
            isLoaded = false
            cachedAccountId = nil
            onChangedSubject.send()
        default:
            break
        }
    }

    private func loadCurrentAccount() {
        guard let accountId = AccountStore.accountId else { return }
        loadForAccount(accountId)
    }

    private func loadForAccount(_ accountId: String) {
        guard accountId != cachedAccountId else { return }
        cachedAccountId = accountId
        isLoaded = false
        items = []

        Task {
            guard let db else { return }
            do {
                let loaded = try await db.read { db in
                    try BrowserHistoryItem
                        .filter(Column("accountId") == accountId)
                        .order(Column("visitDate").desc)
                        .fetchAll(db)
                }
                if self.cachedAccountId == accountId {
                    self.items = loaded
                    self.isLoaded = true
                    self.onLoadedSubject.send()
                    self.onChangedSubject.send()
                }
            } catch {
                log.error("loadForAccount failed: \(error, .public)")
            }
        }
    }
}
