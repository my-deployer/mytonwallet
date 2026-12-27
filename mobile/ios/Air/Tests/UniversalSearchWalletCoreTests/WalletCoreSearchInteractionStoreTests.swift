import Foundation
import Testing
import UniversalSearchCore
import UniversalSearchWalletCore

@Suite("Search selection history")
final class WalletCoreSearchInteractionStoreTests {
    private let suiteName = "SearchInteractionTests.\(UUID().uuidString)"
    private let now = Date(timeIntervalSince1970: 2_000_000_000)
    private let day: TimeInterval = 24 * 60 * 60

    deinit {
        UserDefaults.standard.removePersistentDomain(forName: suiteName)
    }

    @Test
    func `selections are kept with their moments in each wallet apart and survive a restart`() throws {
        let defaults = try makeDefaults()
        let token = SearchEntityID("token:ton:native")
        let store = makeStore(defaults)
        store.recordSelection(of: token, scopeID: "first", at: now - day)
        store.recordSelection(of: token, scopeID: "first", at: now)

        #expect(makeStore(defaults).records(scopeID: "first") == [.init(entityID: token, selectedAt: [now - day, now])])
        #expect(makeStore(defaults).records(scopeID: "second").isEmpty)
    }

    @Test
    func `a removed wallet leaves no history`() throws {
        let defaults = try makeDefaults()
        let store = makeStore(defaults)
        for scopeID in ["first", "second"] { store.recordSelection(of: .init("token:ton:native"), scopeID: scopeID, at: now) }
        store.clear(scopeID: "first")

        #expect(store.records(scopeID: "first").isEmpty)
        #expect(makeStore(defaults).records(scopeID: "first").isEmpty)
        #expect(makeStore(defaults).records(scopeID: "second").count == 1)

        store.clearAll()
        #expect(makeStore(defaults).records(scopeID: "second").isEmpty)
    }

    @Test
    func `selection-limit - the 101st result pushes out the one selected longest ago`() throws {
        let store = makeStore(try makeDefaults())
        let first = SearchEntityID("token:first")
        store.recordSelection(of: first, scopeID: "wallet", at: now)
        for index in 1...99 { store.recordSelection(of: .init("token:\(index)"), scopeID: "wallet", at: now + Double(index)) }
        #expect(store.records(scopeID: "wallet").contains { $0.entityID == first })

        store.recordSelection(of: .init("token:100"), scopeID: "wallet", at: now + 100)
        #expect(store.records(scopeID: "wallet").count == 100)
        #expect(!store.records(scopeID: "wallet").contains { $0.entityID == first })
    }

    @Test
    func `results selected at the same time keep the smaller identifier`() throws {
        let store = makeStore(try makeDefaults(), maximumRecordCount: 2)
        for id in ["token:c", "token:a", "token:b"] { store.recordSelection(of: .init(id), scopeID: "wallet", at: now) }

        #expect(store.records(scopeID: "wallet").map(\.entityID.rawValue) == ["token:a", "token:b"])
    }

    @Test
    func `selections older than 30 days are dropped as new ones come`() throws {
        let store = makeStore(try makeDefaults())
        let token = SearchEntityID("token:ton:native")
        for age in [31, 29, 0] { store.recordSelection(of: token, scopeID: "wallet", at: now - Double(age) * day) }

        #expect(store.records(scopeID: "wallet").first?.selectedAt == [now - 29 * day, now])
    }

    @Test
    func `the history of an earlier version is read as selections at its last date`() throws {
        let defaults = try makeDefaults()
        let evmAddress = "0x\(String(repeating: "a", count: 40))"
        let records = """
        [
            {"entityID":"token:ton-usdt-legacy","lastSelectedAt":1,"selectionCount":1},
            {"entityID":"token:ton:native","lastSelectedAt":2,"selectionCount":3},
            {"entityID":"site:https://Example.org","lastSelectedAt":3,"selectionCount":1},
            {"entityID":"collectible:EQnft","lastSelectedAt":4,"selectionCount":1},
            {"entityID":"collectible:solana:nft","lastSelectedAt":5,"selectionCount":1},
            {"entityID":"action:buy-with-card","lastSelectedAt":6,"selectionCount":1},
            {"entityID":"wallet:external:mainnet:base:\(evmAddress)","lastSelectedAt":7,"selectionCount":1},
            {"entityID":"wallet:external:mainnet:ton:eqabc","lastSelectedAt":8,"selectionCount":1},
            {"entityID":"setting:appearance","lastSelectedAt":9,"selectionCount":9223372036854775807}
        ]
        """
        defaults.set(Data(records.utf8), forKey: "test.d2FsbGV0")
        let restored = makeStore(defaults).records(scopeID: "wallet")

        #expect(restored.map(\.entityID.rawValue) == [
            "setting:appearance", "external-wallet:evm:\(evmAddress)", "action:buyWithCard", "collectible:solana:nft",
            "collectible:ton:EQnft", "site:https://example.org/", "token:ton:native",
        ])
        #expect(restored.last?.selectedAt == Array(repeating: Date(timeIntervalSinceReferenceDate: 2), count: 3))
    }

    @Test
    func `a picker takes over the tokens of the common history of earlier versions once`() throws {
        let defaults = try makeDefaults()
        let shared = makeStore(defaults)
        let (usdt, ton) = (SearchEntityID("token:tron:usdt"), SearchEntityID("token:ton:native"))
        for id in [usdt, .init("setting:appearance")] { shared.recordSelection(of: id, scopeID: "wallet", at: now) }
        func makePicker() -> WalletCoreSearchInteractionStore {
            WalletCoreSearchInteractionStore(userDefaults: defaults, storageKey: "picker", tokensStorageKey: "test")
        }

        #expect(makePicker().records(scopeID: "wallet").map(\.entityID) == [usdt])
        #expect(makePicker().records(scopeID: "other").isEmpty)

        shared.recordSelection(of: ton, scopeID: "wallet", at: now + 1)
        shared.recordSelection(of: ton, scopeID: "other", at: now + 1)
        #expect(makePicker().records(scopeID: "wallet").map(\.entityID) == [usdt])
        #expect(makePicker().records(scopeID: "other").isEmpty)
    }

    @Test
    func `opened screens keep only the last moment and are listed by section from the latest`() async throws {
        let store = makeStore(try makeDefaults(), keepsOnlyLatest: true)
        let opened = ["token:a", "futures:BTC", "token:b", "token:a", "futures:ETH"]
        for (index, id) in opened.enumerated() { store.recordSelection(of: .init(id), scopeID: "wallet", at: now + Double(index)) }
        let source = WalletCoreOpeningHistorySource(store: store)
        let context = UniversalSearchContext(scopeID: "wallet", network: "mainnet", localeIdentifier: "en")
        let snapshot = try await source.snapshot(for: context)

        #expect(store.records(scopeID: "wallet").allSatisfy { $0.selectedAt.count == 1 })
        #expect(snapshot.lists == [
            .init(.recent, in: .tokens, [.init("token:a"), .init("token:b")]),
            .init(.recent, in: .futures, [.init("futures:ETH"), .init("futures:BTC")]),
        ])
        // An opened screen is not a selection in search
        #expect(snapshot.signalContributions.isEmpty)
    }

    private func makeDefaults() throws -> UserDefaults {
        try #require(UserDefaults(suiteName: suiteName))
    }

    private func makeStore(
        _ defaults: UserDefaults,
        maximumRecordCount: Int = 100,
        keepsOnlyLatest: Bool = false
    ) -> WalletCoreSearchInteractionStore {
        WalletCoreSearchInteractionStore(
            userDefaults: defaults, storageKey: "test",
            maximumRecordCount: maximumRecordCount, keepsOnlyLatest: keepsOnlyLatest
        )
    }
}
