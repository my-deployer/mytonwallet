import Foundation
import Testing
import WalletContext
import WalletCore

@Suite("Link Token Resolver")
struct LinkTokenResolverTests {
    private static let fakeUsdt = token("ton:EQAvlWFDxGF2lXm67y4yzC17wYKD9A0guwPkMs1gOsM__NOT", "USDT", .ton, isPopular: true)
    private static let tonDogs = token("ton:EQCvxJy4eG8hyHBFsZ7eePxrRsUQSFE_jpptRAYBmcG_DOGS", "DOGS", .ton)
    private static let baseDogs = token("base:0x0000000000000000000000000000000000000001", "DOGS", .base)
    private static let polygonUsdc = token("polygon:0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", "USDC", .polygon)
    private static let officialTokens: [ApiToken] = [
        .TONCOIN, .TRX, .SOLANA, .ETH, .BASE, .ARBITRUM, .MYCOIN, .TON_USDT, .TON_USDT_TESTNET, .TRON_USDT,
        .TRON_USDT_TESTNET, .SOLANA_USDC_MAINNET,
    ]

    @Test(arguments: [
        ("gram", "ton:native"),
        ("TON", "ton:native"),
        ("toncoin", "ton:native"),
        ("ton:gram", "ton:native"),
        ("ton:native", "ton:native"),
        ("trx", "tron:native"),
        ("my", "ton:EQCFVNlRb-NHHDQfv3Q9xvDXBLJlay855_xREsq5ZDX6KN-w"),
        ("ton:usdt", "ton:EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs"),
        ("TON:USDT", "ton:EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs"),
        ("ton:USD₮", "ton:EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs"),
        ("ton:EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs", "ton:EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs"),
        ("tron:usdt", "tron:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"),
        ("solana:usdc", "solana:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"),
        ("base:eth", "base:native"),
    ])
    func `finds the token of a name`(name: String, tokenId: String) {
        #expect(findToken(name)?.tokenId == tokenId)
    }

    @Test(arguments: ["nothing", "ton:sol", "unsupported:usdt", ":usdt", "ton:", "", " "])
    func `finds nothing by a name that no token has`(name: String) {
        #expect(findToken(name) == nil)
    }

    @Test
    func `prefers the token the wallet holds the most of, counted in tokens`() {
        #expect(findToken("usdt", balances: [TON_USDT_TOKEN_ID: 1_000_000, TRON_USDT_TOKEN_ID: 7_000_000])?.tokenId
            == TRON_USDT_TOKEN_ID)
        #expect(findToken("usdt", balances: [TON_USDT_TOKEN_ID: 8_000_000, TRON_USDT_TOKEN_ID: 7_000_000])?.tokenId
            == TON_USDT_TOKEN_ID)

        // 2 tokens with 6 decimals against 1 with 18
        let bnbUsdt = Self.token(BSC_USDT_MAINNET_TOKEN_ID, "USDT", .bnb, decimals: 18)
        let balances: [String: BigInt] = [TON_USDT_TOKEN_ID: 2_000_000, BSC_USDT_MAINNET_TOKEN_ID: powI64(10, 18)]
        #expect(findToken("usdt", in: Self.officialTokens + [bnbUsdt], balances: balances)?.tokenId == TON_USDT_TOKEN_ID)
    }

    @Test
    func `counts the holdings of tokens without prices`() {
        var tronUsdt = ApiToken.TRON_USDT
        tronUsdt.priceUsd = nil

        let found = findToken("usdt", in: [.TON_USDT, tronUsdt], balances: [TON_USDT_TOKEN_ID: 1_000_000, TRON_USDT_TOKEN_ID: 7_000_000])

        #expect(found?.tokenId == TRON_USDT_TOKEN_ID)
    }

    @Test
    func `keeps to the chain of the name whatever the wallet holds elsewhere`() {
        #expect(findToken("tron:usdt", balances: [TON_USDT_TOKEN_ID: 900_000_000, TRON_USDT_TOKEN_ID: 1])?.tokenId
            == TRON_USDT_TOKEN_ID)
    }

    @Test
    func `prefers a chain of the wallet, then the display order of chains`() {
        #expect(findToken("eth")?.tokenId == "ethereum:native")
        #expect(findToken("eth", accountChains: [.ton, .base])?.tokenId == "base:native")
    }

    @Test(arguments: ["usdt", "ton:usdt"])
    func `never finds a look-alike of an official token, even one the wallet holds`(name: String) {
        let found = findToken(name, in: [Self.fakeUsdt, .TON_USDT], balances: [Self.fakeUsdt.tokenId: 900_000_000_000])

        #expect(found?.tokenId == TON_USDT_TOKEN_ID)
    }

    @Test
    func `counts the additional stablecoins of a chain as official`() {
        let lookAlike = Self.token("polygon:0x0000000000000000000000000000000000000001", "USDC", .polygon, isPopular: true)

        #expect(findToken("polygon:usdc", in: [lookAlike, Self.polygonUsdc])?.tokenId == Self.polygonUsdc.tokenId)
    }

    @Test
    func `prefers a popular token to another listed one`() {
        var popularDogs = Self.tonDogs
        popularDogs.isPopular = true

        let found = findToken("dogs", in: [popularDogs, Self.baseDogs], balances: [Self.baseDogs.tokenId: 1_000_000_000])

        #expect(found?.tokenId == popularDogs.tokenId)
    }

    @Test
    func `refuses a ticker that several listed tokens share`() {
        let tokens = [Self.tonDogs, Self.baseDogs]
        let balances: [String: BigInt] = [Self.baseDogs.tokenId: 1_000_000_000]

        #expect(findToken("dogs", in: [Self.tonDogs])?.tokenId == Self.tonDogs.tokenId)
        #expect(findToken("dogs", in: tokens, balances: balances) == nil)
        #expect(findToken("ton:dogs", in: tokens, balances: balances)?.tokenId == Self.tonDogs.tokenId)
        #expect(findToken(Self.tonDogs.tokenId, in: tokens, balances: balances)?.tokenId == Self.tonDogs.tokenId)
    }

    @Test
    func `refuses two popular tokens of one chain that the wallet holds the same amount of`() {
        var dogs = Self.tonDogs
        dogs.isPopular = true
        let otherDogs = Self.token("ton:EQAIb6KmdfdDR7CN1GBqVJuP25iCnLKCvBlJ07Evuu2dDOGS", "DOGS", .ton, isPopular: true)

        #expect(findToken("dogs", in: [dogs, otherDogs]) == nil)
        #expect(findToken("dogs", in: [dogs, otherDogs], balances: [otherDogs.tokenId: 1])?.tokenId == otherDogs.tokenId)
    }

    @Test
    func `never finds by its ticker a token that the backend does not list`() {
        var airdrop = Self.tonDogs
        airdrop.isFromBackend = nil
        airdrop.isPopular = true
        let balances: [String: BigInt] = [airdrop.tokenId: 1_000_000_000]

        #expect(findToken("dogs", in: [airdrop], balances: balances) == nil)
        #expect(findToken("ton:dogs", in: [airdrop], balances: balances) == nil)
        #expect(findToken(airdrop.tokenId, in: [airdrop])?.tokenId == airdrop.tokenId)
        #expect(findToken("dogs", in: [airdrop], swapTokenIds: [airdrop.tokenId])?.tokenId == airdrop.tokenId)
    }

    @Test
    func `finds only an ID or an official token until the catalogue loads`() {
        let tokens = Self.officialTokens + [Self.baseDogs, Self.fakeUsdt]

        #expect(findToken("dogs", in: tokens, isCatalogLoaded: false) == nil)
        #expect(findToken("base:dogs", in: tokens, isCatalogLoaded: false) == nil)
        #expect(findToken(Self.baseDogs.tokenId, in: tokens, isCatalogLoaded: false)?.tokenId == Self.baseDogs.tokenId)
        #expect(findToken("ton:usdt", in: tokens, isCatalogLoaded: false)?.tokenId == TON_USDT_TOKEN_ID)
        #expect(findToken("usdt", in: [Self.fakeUsdt], isCatalogLoaded: false) == nil)
    }

    @Test(arguments: [
        ("ton:usdt", "ton:EQD0GKBM8ZbryVk2aESmzfU6b9b_8era_IkvBSELujFZPnc4"),
        ("tron:usdt", "tron:TG3XXyExBkPp9nzdajDZsozEu4BkaSJozs"),
    ])
    func `takes the official tokens of the network`(name: String, tokenId: String) {
        #expect(findToken(name, network: .testnet)?.tokenId == tokenId)
    }

    // MARK: - Markets

    @Test
    func `finds the market of a ticker on the main book first`() throws {
        let assets = try [
            market("BTC", dex: "xyz"), market("BTC"), market("NVDA", dex: "xyz"), market("NVDA", dex: "abc"),
        ]

        #expect(LinkTokenName.findMarket(ticker: "btc", in: assets)?.id == "hyperliquid:hl:BTC")
        #expect(LinkTokenName.findMarket(ticker: "nvda", in: assets)?.id == "hyperliquid:xyz:NVDA")
        #expect(LinkTokenName.findMarket(ticker: "usdt", in: assets) == nil)
    }

    @Test(arguments: ["gram", "TON", "toncoin"])
    func `finds the market of Gram by its new ticker first`(ticker: String) throws {
        let ton = try market("TON")
        let gram = try market("GRAM", dex: "xyz")

        #expect(LinkTokenName.findMarket(ticker: ticker, in: [ton])?.id == "hyperliquid:hl:TON")
        #expect(LinkTokenName.findMarket(ticker: ticker, in: [ton, gram])?.id == "hyperliquid:xyz:GRAM")
    }

    @Test
    func `skips a market closed to trading`() throws {
        let closed = try market("OLD", isAvailable: false)
        let open = try market("OLD", dex: "xyz")

        #expect(LinkTokenName.findMarket(ticker: "old", in: [closed]) == nil)
        #expect(LinkTokenName.findMarket(ticker: "old", in: [closed, open])?.id == "hyperliquid:xyz:OLD")
    }

    // MARK: - Helpers

    private func findToken(
        _ identifier: String,
        in tokens: [ApiToken] = Self.officialTokens,
        swapTokenIds: Set<String> = [],
        isCatalogLoaded: Bool = true,
        network: ApiNetwork = .mainnet,
        accountChains: Set<ApiChain> = [.ton, .tron, .solana, .ethereum, .base, .arbitrum],
        balances: [String: BigInt] = [:]
    ) -> ApiToken? {
        LinkTokenResolver(
            tokensById: tokens.dictionaryByKey(\.tokenId),
            swapTokenIds: swapTokenIds,
            isCatalogLoaded: isCatalogLoaded,
            network: network,
            accountChains: accountChains,
            balances: balances
        ).findToken(identifier)
    }

    private static func token(
        _ tokenId: String, _ symbol: String, _ chain: ApiChain, decimals: Int = 9, isPopular: Bool? = nil
    ) -> ApiToken {
        ApiToken(tokenId: tokenId, name: symbol, symbol: symbol, decimals: decimals, chain: chain, isPopular: isPopular,
                 isFromBackend: true)
    }

    private func market(_ symbol: String, dex: String = "", isAvailable: Bool = true) throws -> ApiPerpsAsset {
        try JSONDecoder().decode(ApiPerpsAsset.self, from: Data("""
        {"id":"hyperliquid:\(dex.isEmpty ? "hl" : dex):\(symbol)","name":"\(symbol)","symbol":"\(symbol)","dex":"\(dex)",
         "szDecimals":2,"maxLeverage":10,"tradingAvailability":{"isAvailable":\(isAvailable)},"context":{"markPx":"1"}}
        """.utf8))
    }
}
