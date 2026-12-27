import Foundation
import GRDB
import Testing
@testable import UIInAppBrowser
import UniversalSearchCore
import UniversalSearchWalletCore
@testable import UniversalSearchFeature
@testable import WalletCore

@Suite("Universal Search browser history")
struct UniversalSearchBrowserHistoryTests {
    private let context = UniversalSearchContext(scopeID: "account", network: "mainnet", localeIdentifier: "en")

    @Test
    func `clear-all - only the wallet's searches in Google are forgotten`() throws {
        let db = try DatabaseQueue()
        try makeMigrator().migrate(db)
        let searches = ["https://www.google.com/search?q=gold", "https://google.com/search?q=silver&hl=en"]
        let kept = [
            "https://www.google.com/", "https://www.google.com/search", "https://www.google.com/maps?q=gold",
            "https://google.evil.example/search?q=gold", "https://example.org/search?q=gold",
            "https://news.google.com/search?q=ton", "https://play.google.com/search?q=ton",
            "https://www.google.com/search/about?q=ton", "https://www.google.com/searchbyimage?q=ton",
        ]
        try db.write { db in
            for accountID in ["account", "other"] {
                try db.execute(sql: "INSERT INTO accounts (id, type) VALUES (?, 'mnemonic')", arguments: [accountID])
                for url in searches + kept { try Self.visit(url, accountID: accountID).insert(db) }
            }

            try Self.visit(searches[0], tag: "category").insert(db)
            try BrowserHistoryStore.deleteVisits(
                accountId: "account", tag: UniversalSearchBrowserHistorySource.historyTag,
                where: UniversalSearchBrowserHistorySource.isSearch, db: db
            )
        }

        func urls(_ accountID: String, tag: String = "explore") throws -> Set<String> {
            try db.read { db in
                Set(try BrowserHistoryItem.filter(Column("accountId") == accountID && Column("tag") == tag).fetchAll(db).map(\.url))
            }
        }
        #expect(try urls("account") == Set(kept))
        #expect(try urls("account", tag: "category") == [searches[0]])
        #expect(try urls("other") == Set(searches + kept))
    }

    @Test
    func `visited sites and searches are separate results, and a site is found by its page title too`() async throws {
        let snapshot = try await makeSnapshot(
            [("https://example.org/a#Part", 1), ("https://www.google.com/search?q=Gold%20Price", 2), ("https://fragment.com", 3)],
            catalogue: [Self.site("https://fragment.com/", name: "Fragment")]
        )
        let documentByID = Dictionary(uniqueKeysWithValues: snapshot.documents.map { ($0.id.rawValue, $0) })

        #expect(Set(documentByID.keys) == [
            "site:https://example.org/a#Part", "web-search-history:gold price", "site:https://fragment.com/",
        ])
        #expect(documentByID["site:https://fragment.com/"]?.fields.first == SearchField("Fragment", kind: .title))
        #expect(documentByID["site:https://example.org/a#Part"]?.fields.first == SearchField("example.org", kind: .title))
        #expect(UniversalSearchEngine().search("page title", in: snapshot.documents).map(\.match.kind) == [.exactPhrase, .exactPhrase])
        #expect(documentByID["web-search-history:gold price"]?.fields == [SearchField("Gold Price", kind: .title)])
    }

    @Test
    func `recent apps are the apps of the visited sites, the latest visit first and each once`() async throws {
        let snapshot = try await makeSnapshot([
            ("https://example.org/a", 1), ("https://fragment.com/x", 2), ("https://www.example.org/b", 3),
            ("https://www.google.com/search?q=gold", 4), ("https://unknown.example", 5),
        ])
        let coordinator = UniversalSearchCoordinator(sources: [
            WalletCoreExploreAppSearchSource(loader: { _ in
                .init(sites: ["https://fragment.com", "https://example.org", "https://google.com"].map { Self.site($0, name: $0) },
                      shouldRestrictSites: false)
            }),
        ])
        try await coordinator.refresh(context: context)
        await coordinator.replace(snapshot)

        #expect(await coordinator.browse().documents(in: .apps, for: .recent).map(\.id.rawValue)
            == ["application:example.org", "application:fragment.com"])
    }

    private func makeSnapshot(
        _ visits: [(url: String, date: TimeInterval)],
        catalogue: [ApiSite] = []
    ) async throws -> UniversalSearchSourceSnapshot {
        let items = visits.map { Self.visit($0.url, date: Date(timeIntervalSince1970: $0.date)) }
        return try await UniversalSearchBrowserHistorySource(loader: { _ in .init(items: items, catalogue: catalogue) })
            .snapshot(for: context)
    }

    private static func visit(
        _ url: String,
        accountID: String = "account",
        tag: String = "explore",
        date: Date = Date(timeIntervalSince1970: 0)
    ) -> BrowserHistoryItem {
        BrowserHistoryItem(accountId: accountID, tag: tag, url: url, title: "Page title", favicon: "", visitDate: date)
    }

    private static func site(_ url: String, name: String) -> ApiSite {
        ApiSite(
            url: url, name: name, icon: "", manifestUrl: nil, description: "", canBeRestricted: false, isExternal: nil,
            isFeatured: nil, isVerified: nil, categoryId: nil, extendedIcon: nil, badgeText: nil, withBorder: nil, borderColor: nil
        )
    }
}
