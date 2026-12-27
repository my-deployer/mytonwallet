import Foundation
import Testing
import UniversalSearchCore
import UniversalSearchWalletCore
import WalletCore
import WalletCoreTypes

@Suite("Shared token search")
struct WalletCoreTokenSearchTests {
    private let ethereumUSDT = token("ethereum-usdt", name: "Tether", symbol: "USDT", chain: .ethereum)
    private let tonUSDT = token("ton-usdt", name: "Tether", symbol: "USDT", chain: .ton)
    private let ether = token("ethereum", name: "Ethereum", symbol: "ETH", chain: .ethereum)

    @Test(arguments: ["usdt ethereum", "ethereum usdt", "usdt eth"])
    func `chain terms complete a token match without promoting chain-only results`(query: String) throws {
        let documents = WalletCoreTokenSearchDocuments.documents(
            tokens: [ether, tonUSDT, ethereumUSDT],
            balances: [MTokenBalance(tokenId: tonUSDT.tokenId, balance: 100, isStaking: false)],
            trackedTokenIds: []
        )
        let hits = UniversalSearchEngine().search(query, in: documents)

        #expect(hits.first?.id == TokenSearchMetadata.entityID(tokenId: ethereumUSDT.tokenId))
        let hit = try #require(hits.first)
        #expect(hit.match.matchedTermCount == 2)
        #expect(hit.match.totalTermCount == 2)
        #expect(hit.match.wordMatchCount == 2)
        #expect(hit.match.fieldKind == .symbol)
    }

    @Test(arguments: ["eth", "ethereum"])
    func `chain-only token matches stay weak`(query: String) throws {
        let chainOnly = token("ethereum-usdc", name: "USD Coin", symbol: "USDC", chain: .ethereum)
        let documents = WalletCoreTokenSearchDocuments.documents(
            tokens: [chainOnly, ether],
            balances: [MTokenBalance(tokenId: chainOnly.tokenId, balance: 100, isStaking: false)],
            trackedTokenIds: [chainOnly.tokenId]
        )
        let hits = UniversalSearchEngine().search(query, in: documents)

        #expect(hits.map(\.id) == [ether, chainOnly].map { TokenSearchMetadata.entityID(tokenId: $0.tokenId) })
        #expect(hits.last?.rank.relevanceBand == .weak)
    }

    /// The chains follow their display order: Ethereum, Solana, TON, TRON, BNB, Base, Arbitrum
    @Test(arguments: [
        ("usdt", [ApiChain.bnb, .ton, .solana, .ethereum, .tron], ApiChain.tron, [ApiChain.tron, .ethereum, .solana, .ton, .bnb]),
        ("eth", [.arbitrum, .base, .ethereum], .base, [.base, .ethereum, .arbitrum]),
    ])
    func `a picker puts the chain with a balance first and the rest in the order of chains`(
        query: String, chains: [ApiChain], heldChain: ApiChain, expected: [ApiChain]
    ) throws {
        func tokenId(_ chain: ApiChain) throws -> String {
            query == "eth" ? chain.nativeToken.tokenId : try #require(chain.usdtTokenId[.mainnet])
        }
        let tokens = try chains.map { chain in
            query == "eth" ? chain.nativeToken : token(try tokenId(chain), name: "Tether USD", symbol: "USDT", chain: chain)
        }
        let balances = [MTokenBalance(tokenId: try tokenId(heldChain), balance: 1, isStaking: false)]
        var picker = WalletCoreTokenSearch(interactionStore: makeStore())
        picker.update(accountID: "wallet", tokens: tokens, balances: balances, trackedTokenIds: [])

        #expect(picker.search(query) == (try expected.map(tokenId)))

        // Universal search keeps the order of chains whatever is held
        let documents = WalletCoreTokenSearchDocuments.documents(tokens: tokens, balances: balances, trackedTokenIds: [])
        #expect(UniversalSearchEngine().search(query, in: documents).first?.id
            == TokenSearchMetadata.entityID(tokenId: try tokenId(.ethereum)))
    }

    @Test
    func `a held look-alike stays below the real tokens in a picker`() throws {
        let tetherID = try #require(ApiChain.tron.usdtTokenId[.mainnet])
        let tether = token(tetherID, name: "Tether USD", symbol: "USDT", chain: .tron)
        let fakes = [
            token("tron:TFakeTether", name: "Tether USD", symbol: "USDT", chain: .tron),
            token("ethereum:0xfake", name: "Ethereum", symbol: "ETH", chain: .ethereum),
        ]
        var picker = WalletCoreTokenSearch(interactionStore: makeStore())
        picker.update(
            accountID: "wallet", tokens: fakes + [tether, ApiChain.ethereum.nativeToken],
            balances: fakes.map { MTokenBalance(tokenId: $0.tokenId, balance: 1_000_000_000, isStaking: false) },
            trackedTokenIds: []
        )

        #expect(picker.search("usdt") == [tetherID, "tron:TFakeTether"])
        #expect(picker.search("eth").prefix(2) == [ApiChain.ethereum.nativeToken.tokenId, "ethereum:0xfake"])
    }

    private func makeStore() -> WalletCoreSearchInteractionStore {
        WalletCoreSearchInteractionStore(userDefaults: UserDefaults(suiteName: UUID().uuidString)!, storageKey: "test")
    }

    @Test
    func `picker candidates include crosschain assets and deduplicate wallet and catalog entries`() {
        var search = WalletCoreTokenSearch()
        search.update(accountID: "ton-only", tokens: [ether, ether, tonUSDT], balances: [], trackedTokenIds: [])

        #expect(search.search("ethereum") == [ether.tokenId])
        #expect(search.search("").isEmpty)
        #expect(search.search("  ").isEmpty)
    }

    @Test
    func `updates remove ineligible tokens and refresh held-token ranking`() {
        var search = WalletCoreTokenSearch()
        search.update(accountID: "test", tokens: [tonUSDT, ethereumUSDT], balances: [], trackedTokenIds: [])
        #expect(search.search("usdt").first == ethereumUSDT.tokenId)

        search.update(
            accountID: "test", tokens: [tonUSDT, ethereumUSDT],
            balances: [MTokenBalance(tokenId: tonUSDT.tokenId, balance: 1, isStaking: false)], trackedTokenIds: []
        )
        #expect(search.search("usdt").first == tonUSDT.tokenId)

        search.update(accountID: "test", tokens: [ethereumUSDT], balances: [], trackedTokenIds: [])
        #expect(search.search("usdt") == [ethereumUSDT.tokenId])
    }

    @Test
    func `picker selections are kept for each account and apart from universal search`() {
        let suiteName = UUID().uuidString
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let store = WalletCoreSearchInteractionStore(userDefaults: defaults, storageKey: "test")
        var search = WalletCoreTokenSearch(interactionStore: store)
        search.recordSelection(tokenId: tonUSDT.tokenId, accountID: "first")
        search.update(accountID: "first", tokens: [ether, tonUSDT, ethereumUSDT], balances: [], trackedTokenIds: [])
        #expect(search.search("usdt").first == tonUSDT.tokenId)
        #expect(store.records(scopeID: "first").first?.entityID == TokenSearchMetadata.entityID(tokenId: tonUSDT.tokenId))

        search.update(accountID: "second", tokens: [ether, tonUSDT, ethereumUSDT], balances: [], trackedTokenIds: [])
        #expect(search.search("usdt").first == ethereumUSDT.tokenId)
        #expect(WalletCoreSearchInteractionStore.tokenPicker !== WalletCoreSearchInteractionStore.shared)
    }

    @Test
    func `full contract addresses match exactly`() {
        let address = "0x1234567890123456789012345678901234567890"
        var addressedToken = ethereumUSDT
        addressedToken.tokenAddress = address
        var search = WalletCoreTokenSearch()
        search.update(accountID: "test", tokens: [addressedToken, ether], balances: [], trackedTokenIds: [])

        #expect(search.search(address) == [addressedToken.tokenId])
        #expect(search.search(String(address.dropLast())).isEmpty)
    }
}

private func token(_ tokenId: String, name: String, symbol: String, chain: ApiChain) -> ApiToken {
    ApiToken(tokenId: tokenId, name: name, symbol: symbol, decimals: 6, chain: chain)
}
