@preconcurrency import Combine
import Foundation
import UniversalSearchCore
import WalletCore
import WalletCoreTypes

public struct WalletCoreSearchInteractionRecord: Hashable, Sendable {
    public let entityID: SearchEntityID
    /// In ascending order
    public let selectedAt: [Date]

    public init(entityID: SearchEntityID, selectedAt: [Date]) {
        self.entityID = entityID
        self.selectedAt = selectedAt.sorted()
    }

    public var lastSelectedAt: Date { selectedAt.last ?? .distantPast }
}

/// Persists the identifiers of what the user opened in each wallet and the moments of it. The identifier of a past search
/// holds its text, so clearing the searches removes their records too.
public final class WalletCoreSearchInteractionStore: @unchecked Sendable {
    /// Results opened from universal search, which rank its typed queries
    public static let shared = {
        // The history that was not kept for each wallet apart
        UserDefaults.standard.removeObject(forKey: "universalSearch.interactions.v1")
        return WalletCoreSearchInteractionStore(storageKey: sharedStorageKey)
    }()
    /// Token and futures market screens opened from anywhere, which an empty query offers again
    public static let openings = WalletCoreSearchInteractionStore(
        storageKey: "universalSearch.openings.v1",
        keepsOnlyLatest: true
    )
    /// Tokens picked from the search of a token picker, which earlier versions kept together with those of universal search
    public static let tokenPicker = WalletCoreSearchInteractionStore(
        storageKey: "tokenPicker.interactions.v1",
        tokensStorageKey: sharedStorageKey
    )

    public static func clearAllStores(scopeID: String) {
        [shared, openings, tokenPicker].forEach { $0.clear(scopeID: scopeID) }
    }

    public static func clearAllStores() {
        [shared, openings, tokenPicker].forEach { $0.clearAll() }
    }

    private static let sharedStorageKey = "universalSearch.interactions.v2"
    private static let tokenPrefix = "token:"
    private static let maximumMigratedSelectionCount = 1_000

    /// Earlier versions kept a count and the last date and wrote no moments, and they can still read what this one writes
    private struct PersistedRecord: Codable {
        let entityID: String
        let lastSelectedAt: Date
        let selectionCount: Int
        let selectedAt: [Date]?
    }

    public var onChanged: AnyPublisher<Void, Never> { changes.eraseToAnyPublisher() }

    private let changes = PassthroughSubject<Void, Never>()
    private let userDefaults: UserDefaults
    private let storageKeyPrefix: String
    private let tokensStorageKey: String?
    private let maximumRecordCount: Int
    private let keepsOnlyLatest: Bool
    private let lock = NSLock()
    private var recordsByScopeID: [String: [WalletCoreSearchInteractionRecord]] = [:]

    /// The first time a wallet has no records here, the store takes over the tokens kept under `tokensStorageKey`
    public init(
        userDefaults: UserDefaults = .standard,
        storageKey: String,
        tokensStorageKey: String? = nil,
        maximumRecordCount: Int = 100,
        keepsOnlyLatest: Bool = false
    ) {
        self.userDefaults = userDefaults
        self.storageKeyPrefix = storageKey
        self.tokensStorageKey = tokensStorageKey
        self.maximumRecordCount = max(0, maximumRecordCount)
        self.keepsOnlyLatest = keepsOnlyLatest
    }

    public func recordSelection(
        of entityID: SearchEntityID,
        scopeID: String,
        at date: Date = Date()
    ) {
        lock.withLock {
            var records = loadedRecords(scopeID: scopeID)
            let previous = records.firstIndex { $0.entityID == entityID }.map { records.remove(at: $0).selectedAt } ?? []
            let kept = keepsOnlyLatest
                ? []
                : previous.filter { date.timeIntervalSince($0) < SearchInteractionSignal.lifetime }
            records.append(.init(entityID: entityID, selectedAt: kept + [date]))
            records = Array(Self.sorted(records).prefix(maximumRecordCount))
            recordsByScopeID[scopeID] = records
            persist(records, scopeID: scopeID)
        }

        changes.send()
    }

    /// From the most recent selection; the smaller identifier goes first when the moments tie
    public func records(scopeID: String) -> [WalletCoreSearchInteractionRecord] {
        lock.withLock { loadedRecords(scopeID: scopeID) }
    }

    public func selections(scopeID: String) -> [SearchEntityID: SearchInteractionSignal] {
        records(scopeID: scopeID).reduce(into: [:]) { $0[$1.entityID] = SearchInteractionSignal(selectedAt: $1.selectedAt) }
    }

    public func removeSelections(scopeID: String, where isRemoved: (SearchEntityID) -> Bool) {
        lock.withLock {
            let records = loadedRecords(scopeID: scopeID).filter { !isRemoved($0.entityID) }
            recordsByScopeID[scopeID] = records
            persist(records, scopeID: scopeID)
        }
    }

    public func clear(scopeID: String) {
        lock.withLock {
            recordsByScopeID[scopeID] = []
            userDefaults.removeObject(forKey: storageKey(for: scopeID))
        }
    }

    public func clearAll() {
        lock.withLock {
            recordsByScopeID.removeAll()
            for key in userDefaults.dictionaryRepresentation().keys where key.hasPrefix("\(storageKeyPrefix).") {
                userDefaults.removeObject(forKey: key)
            }
        }
    }

    private func loadedRecords(scopeID: String) -> [WalletCoreSearchInteractionRecord] {
        if let records = recordsByScopeID[scopeID] { return records }

        let records = readRecords(prefix: storageKeyPrefix, scopeID: scopeID) ?? takeOverTokens(scopeID: scopeID)
        recordsByScopeID[scopeID] = records
        return records
    }

    private func takeOverTokens(scopeID: String) -> [WalletCoreSearchInteractionRecord] {
        guard let tokensStorageKey else { return [] }

        let records = (readRecords(prefix: tokensStorageKey, scopeID: scopeID) ?? [])
            .filter { $0.entityID.rawValue.hasPrefix(Self.tokenPrefix) }
        persist(records, scopeID: scopeID)
        return records
    }

    /// Returns `nil` when nothing was ever kept for the scope
    private func readRecords(prefix: String, scopeID: String) -> [WalletCoreSearchInteractionRecord]? {
        guard let data = userDefaults.data(forKey: storageKey(prefix: prefix, scopeID: scopeID)) else { return nil }
        guard let persistedRecords = try? JSONDecoder().decode([PersistedRecord].self, from: data) else {
            return []
        }

        var selectedAtByID: [SearchEntityID: [Date]] = [:]
        for record in persistedRecords where record.selectionCount > 0 {
            guard let entityID = Self.currentEntityID(record.entityID) else { continue }
            selectedAtByID[entityID, default: []] += record.selectedAt ?? Array(
                repeating: record.lastSelectedAt,
                count: min(record.selectionCount, Self.maximumMigratedSelectionCount)
            )
        }

        return Array(Self.sorted(selectedAtByID.map { .init(entityID: $0, selectedAt: $1) }).prefix(maximumRecordCount))
    }

    private func persist(_ records: [WalletCoreSearchInteractionRecord], scopeID: String) {
        let persistedRecords = records.map {
            PersistedRecord(
                entityID: $0.entityID.rawValue,
                lastSelectedAt: $0.lastSelectedAt,
                selectionCount: $0.selectedAt.count,
                selectedAt: $0.selectedAt
            )
        }
        guard let data = try? JSONEncoder().encode(persistedRecords) else { return }
        userDefaults.set(data, forKey: storageKey(for: scopeID))
    }

    private func storageKey(for scopeID: String) -> String {
        storageKey(prefix: storageKeyPrefix, scopeID: scopeID)
    }

    private func storageKey(prefix: String, scopeID: String) -> String {
        let encodedScopeID = Data(scopeID.utf8).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        return "\(prefix).\(encodedScopeID)"
    }

    private static func sorted(
        _ records: [WalletCoreSearchInteractionRecord]
    ) -> [WalletCoreSearchInteractionRecord] {
        records.sorted {
            $0.lastSelectedAt == $1.lastSelectedAt
                ? $0.entityID < $1.entityID
                : $0.lastSelectedAt > $1.lastSelectedAt
        }
    }

    /// The identifier the sources give today to an entity saved by an earlier version, or nil if it cannot be told
    private static func currentEntityID(_ savedID: String) -> SearchEntityID? {
        guard let separator = savedID.firstIndex(of: ":") else { return nil }
        let prefix = String(savedID[...separator])
        let value = String(savedID[savedID.index(after: separator)...])

        switch prefix {
        case tokenPrefix:
            return value.contains(":") ? SearchEntityID(savedID) : nil
        case "site:":
            return URL(string: value).map(WalletCorePageIdentity.entityID)
        case "collectible:":
            return SearchEntityID(value.contains(":") ? savedID : "collectible:ton:\(value)")
        case "action:" where value == "buy-with-card":
            return SearchEntityID("action:buyWithCard")
        case "wallet:" where value.hasPrefix("external:"):
            // The saved address is in lower case, which only EVM addresses can be told from
            let address = value.split(separator: ":").last.map(String.init) ?? ""
            return ApiChain.ethereum.isValidAddress(address)
                ? WalletCoreExternalWalletIdentity.entityID(chain: .ethereum, address: address)
                : nil
        default:
            return SearchEntityID(savedID)
        }
    }
}
