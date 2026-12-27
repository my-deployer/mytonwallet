import Foundation
import Testing
import UniversalSearchCore
import UniversalSearchWalletCore
import WalletContext
import WalletCore
import WalletCoreTypes

@Suite("WalletCore Universal Search sources")
struct WalletCoreSearchSourceTests {
    private let account = MAccount(
        id: "account-mainnet",
        title: "Main Wallet",
        type: .mnemonic,
        byChain: [.ton: AccountChain(address: "EQ-main")]
    )

    @Test
    func `token source maps searchable fields ownership and stock traits`() {
        let token = ApiToken(
            tokenId: "ton-tesla",
            name: "Tesla xStock",
            symbol: "TSLAx",
            decimals: 9,
            chain: .ton,
            tokenAddress: "EQ-stock",
            isPopular: true,
            keywords: ["rwa", "shares"],
            label: "xStocks",
            priceUsd: 10
        )
        let balance = MTokenBalance(tokenId: token.tokenId, balance: 1, isStaking: false)

        let documents = WalletCoreTokenSearchSource.documents(input: .init(
            account: account,
            tokens: [token],
            balances: [balance],
            trackedTokenIds: [token.tokenId]
        ))
        let document = documents.first

        #expect(document?.id == SearchEntityID("token:ton-tesla"))
        #expect(document?.kind == .stock)
        #expect(document?.signals.traits.contains([
            .held,
            .tracked,
            .popular,
            .hasMarketData,
        ]) == true)
        #expect(document?.fields.contains(SearchField("Tesla", kind: .title)) == true)
        #expect(document?.fields.contains(SearchField("TSLAx", kind: .symbol)) == true)
        #expect(document?.fields.contains(SearchField(
            "EQ-stock",
            kind: .address,
            matchPolicy: .exact,
            isCaseSensitive: true
        )) == true)
        #expect(document?.attributeValue(for: WalletCoreSearchAttributeKey.tokenId) == token.tokenId)
    }

    @Test(arguments: [(ApiNetwork.mainnet, ApiToken.TON_USDT), (.testnet, .TON_USDT_TESTNET)])
    func `token source keeps only the built-in tokens of the account's network`(network: ApiNetwork, own: ApiToken) {
        let account = MAccount(
            id: "account-\(network.rawValue)", title: "Wallet", type: .mnemonic,
            byChain: [.ton: AccountChain(address: "EQ-main")]
        )
        let documents = WalletCoreTokenSearchSource.documents(input: .init(
            account: account, tokens: [.TON_USDT, .TON_USDT_TESTNET], balances: [], trackedTokenIds: []
        ))

        #expect(documents.map(\.id) == [SearchEntityID("token:\(own.tokenId)")])
    }

    @Test
    func `a token of the catalogue and the swap list opens as the first and is found by the text of both`() {
        func token(_ id: String, name: String, symbol: String = "GLD", keywords: [String]? = nil, isPopular: Bool? = nil) -> ApiToken {
            ApiToken(tokenId: id, name: name, symbol: symbol, decimals: 9, chain: .ton, isPopular: isPopular, keywords: keywords)
        }
        let catalogue = [token("ton:gold", name: "Gold", keywords: ["NEWT"])]
        let swapList = [
            token("ton:gold", name: "Gold Token", symbol: "NEWT", keywords: ["bullion"], isPopular: true),
            token("ton:silver", name: "Silver"),
        ]
        let documents = WalletCoreTokenSearchSource.documents(input: .init(
            account: account, tokens: catalogue + swapList, balances: [], trackedTokenIds: []
        ))
        let engine = UniversalSearchEngine()

        #expect(documents.map(\.id.rawValue) == ["token:ton:gold", "token:ton:silver"])
        #expect(documents.first?.fields.first == SearchField("Gold", kind: .title))
        for (query, id) in [("gold", "token:ton:gold"), ("bullion", "token:ton:gold"), ("silver", "token:ton:silver")] {
            #expect(engine.search(query, in: documents).map(\.id.rawValue) == [id])
        }

        // The ticker of the swap list outweighs the same keyword of the catalogue
        #expect(engine.search("newt", in: documents).first?.match.fieldKind == .symbol)
        #expect(documents.first?.signals.traits == [.popular])
    }

    /// The market is Unit Bitcoin with the ticker UBTC
    @Test(arguments: [
        ("ubtc", ["Alpha", "OLD"], ["Alpha", "UBTC"]),
        ("ubtc", ["UBTC", "OLD"], ["UBTC", "UBTC"]),
        ("unit bitcoin", ["Alpha", "OLD"], ["Unit Bitcoin", "OLD"]),
        ("unit bitcoin", ["Alpha", "Unit Bitcoin"], ["Unit Bitcoin", "OLD"]),
    ])
    func `token-before-futures - a token takes the best match by its name or ticker in the swap list`(
        text: String, catalogue: [String], swapList: [String]
    ) {
        let tokens = [catalogue, swapList].map {
            ApiToken(tokenId: "ton:unit", name: $0[0], symbol: $0[1], decimals: 9, chain: .ton, priceUsd: 1)
        }
        let market = SearchDocument(
            id: SearchEntityID("futures:UBTC"), kind: .futuresMarket,
            fields: [.init("Unit Bitcoin", kind: .title), .init("UBTC", kind: .symbol)],
            asset: SearchAsset(names: ["Unit Bitcoin"], symbol: "UBTC")
        )
        let documents = [market] + WalletCoreTokenSearchSource.documents(input: .init(
            account: account, tokens: tokens, balances: [], trackedTokenIds: []
        ))
        let query = UniversalSearchQuery(text)
        let results = UniversalSearchResultSnapshot(
            query: query, hits: UniversalSearchEngine().search(query, in: documents, origin: .futures),
            corpusRevision: 1, rankingPolicyVersion: "test", generatedAt: Date()
        )
        let bestMatch = UniversalSearchComposer().compose(results, origin: .futures).bestMatch

        #expect(bestMatch == documents.last.map { .document($0) })
        #expect(documents.last?.kind == .token)
    }

    @Test
    func `token source excludes chains unsupported by active account`() {
        let solanaToken = ApiToken(
            tokenId: "solana-test",
            name: "Solana Test",
            symbol: "SOLT",
            decimals: 9,
            chain: .solana
        )

        let documents = WalletCoreTokenSearchSource.documents(input: .init(
            account: account,
            tokens: [solanaToken],
            balances: [],
            trackedTokenIds: []
        ))

        #expect(documents.isEmpty)
    }

    @Test
    func `popular price native and stablecoin signals come from the catalogue and the chain settings`() {
        func signals(_ token: ApiToken) -> SearchSignals { WalletCoreTokenSearchDocuments.document(token: token).signals }
        var popular = ApiToken(tokenId: "ton:a", name: "A", symbol: "A", decimals: 9, chain: .ton, isPopular: true, priceUsd: 1)
        #expect(signals(popular).traits == [.popular, .hasMarketData])
        popular.priceUsd = 0
        #expect(signals(popular).traits == [.popular])

        #expect(signals(ApiChain.ton.nativeToken).nativePosition != nil)
        #expect(signals(.TON_USDT).nativePosition == nil)
        #expect(signals(ApiChain.ton.nativeToken).stablecoinPosition == nil)

        // USDT and USDC of a chain are equal, and the chains follow their display order
        let positions = [ApiChain.ethereum, .solana, .ton].map { chain in
            let usdt = signals(ApiToken(tokenId: chain.usdtTokenId[.mainnet]!, name: "", symbol: "", decimals: 6, chain: chain))
            return usdt.stablecoinPosition!
        }
        #expect(positions == positions.sorted() && Set(positions).count == 3)
        let usdc = signals(ApiToken(tokenId: ApiChain.solana.usdcTokenId[.mainnet]!, name: "", symbol: "", decimals: 6, chain: .solana))
        #expect(usdc.stablecoinPosition == positions[1])
    }

    @Test(arguments: [
        ("ton", ApiChain.ton), ("solana", .solana), ("avalanche", .avalanche), ("base", .base), ("arbitrum", .arbitrum),
    ])
    func `chain-name - a chain's name finds its native coin ahead of the stablecoins marked with it`(query: String, chain: ApiChain) throws {
        let stablecoins = [("Tether USD", "USDT", chain.usdtTokenId), ("USD Coin", "USDC", chain.usdcTokenId)].compactMap {
            name, symbol, tokenIds in
            tokenIds[.mainnet]?.nilIfEmpty.map {
                ApiToken(tokenId: $0, name: name, symbol: symbol, decimals: 6, chain: chain, isPopular: true, label: chain.title, priceUsd: 1)
            }
        }
        let named = ApiToken(tokenId: "\(chain.rawValue):named", name: chain.title, symbol: "NAMED", decimals: 9, chain: chain,
                             isPopular: true, priceUsd: 1)
        let tokens = stablecoins + [named, chain.nativeToken]
        let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
        var picker = WalletCoreTokenSearch(interactionStore: .init(userDefaults: defaults, storageKey: "test"))
        picker.update(accountID: "wallet", tokens: tokens, balances: [], trackedTokenIds: [])
        let documents = WalletCoreTokenSearchDocuments.documents(tokens: tokens, balances: [], trackedTokenIds: [])
        func search(_ query: String) -> [String] {
            UniversalSearchEngine().search(query, in: documents).compactMap {
                $0.document.attributeValue(for: WalletCoreSearchAttributeKey.tokenId)
            }
        }

        #expect(!stablecoins.isEmpty)
        #expect(Array(search(query).prefix(2)) == [chain.nativeToken.tokenId, named.tokenId])
        #expect(Array(picker.search(query).prefix(2)) == [chain.nativeToken.tokenId, named.tokenId])
        // The name or the ticker of the stablecoin itself still gives it the lead
        #expect(Set(search("us").prefix(stablecoins.count)) == Set(stablecoins.map(\.tokenId)))
    }

    @Test
    func `native-chain-order - Ethereum leads the other ETH even if only Arbitrum's is held`() {
        let chains: [ApiChain] = [.base, .arbitrum, .ethereum]
        let account = MAccount(id: "main-mainnet", title: "Main", type: .mnemonic, byChain: Dictionary(
            uniqueKeysWithValues: chains.map { ($0, AccountChain(address: "0xAbCdEf0123456789aBcDeF0123456789abcdef01")) }
        ))
        let documents = WalletCoreTokenSearchSource.documents(input: .init(
            account: account, tokens: chains.map(\.nativeToken),
            balances: [MTokenBalance(tokenId: ApiChain.arbitrum.nativeToken.tokenId, balance: 1, isStaking: false)],
            trackedTokenIds: []
        ))

        #expect(UniversalSearchEngine().search("eth", in: documents).first?.id
            == TokenSearchMetadata.entityID(tokenId: ApiChain.ethereum.nativeToken.tokenId))
    }

    @Test
    func `trending tokens are MY, the native coins and the stablecoins in the order of the chains`() async throws {
        let account = MAccount(id: "main-mainnet", title: "Main", type: .mnemonic, byChain: [
            .ton: AccountChain(address: "EQ-main"), .solana: AccountChain(address: "sol-main"),
        ])
        let source = WalletCoreTokenSearchSource(loader: { _ in
            .init(account: account, tokens: [
                .TON_USDT, .MYCOIN, ApiChain.ton.nativeToken, ApiChain.solana.nativeToken,
                ApiToken(tokenId: ApiChain.solana.usdcTokenId[.mainnet]!, name: "USD Coin", symbol: "USDC", decimals: 6, chain: .solana),
                ApiToken(tokenId: ApiChain.solana.usdtTokenId[.mainnet]!, name: "Tether", symbol: "USDT", decimals: 6, chain: .solana),
                ApiToken(tokenId: "ton:other", name: "Other", symbol: "OTHER", decimals: 9, chain: .ton, isPopular: true),
                ApiChain.ethereum.nativeToken,
            ], balances: [], trackedTokenIds: [])
        })
        let coordinator = UniversalSearchCoordinator(sources: [source])
        _ = try await coordinator.refresh(context: .init(scopeID: account.id, network: "mainnet", localeIdentifier: "en"))

        #expect(await coordinator.browse().documents(in: .tokens, for: .trending).map(\.id.rawValue) == [
            "token:\(ApiToken.MYCOIN.tokenId)",
            "token:\(ApiChain.solana.nativeToken.tokenId)", "token:\(ApiChain.ton.nativeToken.tokenId)",
            "token:\(ApiChain.solana.usdtTokenId[.mainnet]!)", "token:\(ApiChain.solana.usdcTokenId[.mainnet]!)",
            "token:\(ApiToken.TON_USDT.tokenId)",
        ])
    }

    @Test
    func `wallet source holds the saved wallets and leaves out temporary ones`() {
        let owned = account
        let view = MAccount(
            id: "view-mainnet",
            title: "Watch",
            type: .view,
            byChain: [.ton: AccountChain(address: "EQ-view", domain: "watch.ton")]
        )
        let external = MAccount(
            id: "external-mainnet",
            title: nil,
            type: .view,
            byChain: [.ton: AccountChain(address: "EQ-external")],
            isTemporary: true
        )

        let documents = WalletCoreWalletSearchSource.documents(accounts: [owned, view, external])
        let byID = Dictionary(uniqueKeysWithValues: documents.map { ($0.id, $0) })
        let ownedDocument = byID[SearchEntityID("wallet:account-mainnet")]
        let viewDocument = byID[SearchEntityID("wallet:view-mainnet")]

        #expect(ownedDocument?.signals.traits == [])
        #expect(viewDocument?.signals.traits == .viewOnly)
        #expect(viewDocument?.fields.contains(SearchField("watch.ton", kind: .domain)) == true)
        #expect(viewDocument?.attributeValue(for: WalletCoreSearchAttributeKey.accountID) == view.id)
        #expect(viewDocument?.fields.contains(SearchField("EQ-view", kind: .address, matchPolicy: .fragment, isCaseSensitive: true)) == true)
        #expect(documents.count == 2)
    }

    @Test
    func `collectible source deduplicates collections and preserves account ownership`() {
        var first = ApiNft.ERROR
        first.address = "nft-1"
        first.name = "Alpha"
        first.collectionAddress = "collection-address"
        first.collectionName = "Alpha Collection"
        var second = first
        second.address = "nft-2"
        second.name = "Beta"

        let documents = WalletCoreCollectibleSearchSource.documents(
            nfts: [first, second],
            accountID: account.id
        )
        let collections = documents.filter { $0.kind == .collection }
        let collectibles = documents.filter { $0.kind == .collectible }

        #expect(collectibles.count == 2)
        #expect(collections.map(\.id) == [SearchEntityID("collection:ton:collection-address")])
        #expect(collectibles.map(\.id) == ["nft-1", "nft-2"].map { SearchEntityID("collectible:ton:\($0)") })
        #expect(collectibles.allSatisfy { $0.attributeValue(
            for: WalletCoreSearchAttributeKey.accountID
        ) == account.id })
    }

    @Test
    func `connected-catalogue-app - a connected catalogue app is one connected result that opens the catalogue link`() async throws {
        let documents = try await makeAppDocuments(
            sites: [Self.makeSite(url: "https://example.org/", name: "Example", isExternal: true)],
            connected: ["https://www.example.org"]
        )
        let document = try #require(documents.first)

        #expect(documents.map(\.id) == [SearchEntityID("application:example.org")])
        #expect(document.signals.traits == [.connected])
        #expect(document.attributeValue(for: WalletCoreSearchAttributeKey.url) == "https://example.org/")
        #expect(document.attributeValue(for: WalletCoreSearchAttributeKey.opensExternally) == "true")
    }

    @Test
    func `an app with several catalogue links is found by the text of each and opens the first`() async throws {
        let documents = try await makeAppDocuments(sites: [
            Self.makeSite(url: "https://shop.example/", name: "Shop"),
            Self.makeSite(url: "https://shop.example/gifts", name: "Presents"),
        ])
        let engine = UniversalSearchEngine()

        #expect(documents.count == 1)
        #expect(documents.first?.attributeValue(for: WalletCoreSearchAttributeKey.url) == "https://shop.example/")
        for query in ["shop", "presents", "https://shop.example/gifts"] {
            #expect(engine.search(query, in: documents).map(\.id.rawValue) == ["application:shop.example"])
        }
    }

    @Test
    func `connections of one app open its first link in code point order`() async throws {
        let documents = try await makeAppDocuments(connected: ["https://example.org/b", "https://Example.org/c", "https://example.org/a"])

        #expect(documents.count == 1)
        #expect(documents.first?.attributeValue(for: WalletCoreSearchAttributeKey.url) == "https://Example.org/c")
    }

    @Test
    func `distinct-bots - mini apps of different bots are separate results`() async throws {
        let documents = try await makeAppDocuments(sites: [
            Self.makeSite(url: "https://t.me/FirstBot/app", name: "Shop"),
            Self.makeSite(url: "https://telegram.me/secondbot", name: "Shop"),
            Self.makeSite(url: "https://t.me/firstbot?startapp=ref", name: "Shop"),
        ])

        #expect(UniversalSearchEngine().search("shop", in: documents).map(\.id.rawValue)
            == ["application:t.me/firstbot", "application:t.me/secondbot"])
    }

    @Test
    func `the catalogue supplies its fields without restricted sites and lists the featured ones as trending`() async throws {
        let sites = [
            Self.makeSite(url: "https://b.example", name: "B", description: "Trade on TON", isFeatured: true, categoryID: 7),
            Self.makeSite(url: "https://restricted.example", name: "Restricted", canBeRestricted: true, isFeatured: true),
            Self.makeSite(url: "https://c.example", name: "C"),
            Self.makeSite(url: "https://a.example", name: "A", isFeatured: true),
        ]
        let snapshot = try await WalletCoreExploreAppSearchSource(loader: { _ in .init(sites: sites, shouldRestrictSites: true) })
            .snapshot(for: .init(scopeID: nil, network: nil, localeIdentifier: "en"))

        #expect(snapshot.documents.map(\.id.rawValue) == ["b", "c", "a"].map { "application:\($0).example" })
        #expect(snapshot.documents.first?.fields == [
            SearchField("B", kind: .title),
            SearchField("Trade on TON", kind: .description),
            SearchField("https://b.example", kind: .url),
            SearchField("b.example", kind: .domain, matchPolicy: .exact),
            SearchField("https://b.example/", kind: .identifier, matchPolicy: .exact),
        ])
        #expect(snapshot.lists == [.init(.trending, in: .apps, [.init("application:b.example"), .init("application:a.example")])])
    }

    @Test
    func `the host of an app matches only as a whole`() async throws {
        let app = try await makeAppDocuments(sites: [Self.makeSite(url: "https://app.example.org", name: "Tool")])
        let send = SearchDocument(id: .init("action:send"), kind: .walletAction, fields: [SearchField("Send", kind: .title)])
        let bot = try await makeAppDocuments(sites: [Self.makeSite(url: "https://t.me/send", name: "Crypto Bot")])
        let engine = UniversalSearchEngine()

        #expect(engine.search("app.example.org", in: app).first?.match.kind == .exactIdentifier)
        #expect(engine.search("example", in: app).first?.match.fieldKind == .url)
        #expect(engine.search("send", in: bot + [send]).first?.id == send.id)
    }

    @Test(arguments: [
        ("HTTPS://Example.ORG", "https://example.org/"),
        ("https://example.org:443/Path?Q=A#Part", "https://example.org/Path?Q=A#Part"),
        ("http://example.org:80", "http://example.org/"),
        ("https://example.org:8443/", "https://example.org:8443/"),
    ])
    func `a page is identified by its full address`(url: String, identifier: String) {
        #expect(WalletCorePageIdentity.canonicalURL(url) == identifier)
    }

    private func makeAppDocuments(sites: [ApiSite] = [], connected: [String] = []) async throws -> [SearchDocument] {
        let apps = connected.map {
            ApiDapp(url: $0, name: "Example", iconUrl: "", connectedAt: 1, urlTrustStatus: .verified, sse: nil)
        }
        let coordinator = UniversalSearchCoordinator(sources: [
            WalletCoreConnectedAppSearchSource(loader: { _ in apps }),
            WalletCoreExploreAppSearchSource(loader: { _ in .init(sites: sites, shouldRestrictSites: false) }),
        ])
        _ = try await coordinator.refresh(context: .init(scopeID: "account", network: "mainnet", localeIdentifier: "en"))
        // Every app has `https` in its link
        return await coordinator.search(UniversalSearchQuery("https")).hits.map(\.document)
    }

    private static func makeSite(
        url: String,
        name: String,
        description: String = "",
        canBeRestricted: Bool = false,
        isExternal: Bool? = nil,
        isFeatured: Bool? = nil,
        isVerified: Bool? = nil,
        categoryID: Int? = nil
    ) -> ApiSite {
        ApiSite(
            url: url,
            name: name,
            icon: "https://example.com/icon.png",
            manifestUrl: nil,
            description: description,
            canBeRestricted: canBeRestricted,
            isExternal: isExternal,
            isFeatured: isFeatured,
            isVerified: isVerified,
            categoryId: categoryID,
            extendedIcon: nil,
            badgeText: nil,
            withBorder: nil,
            borderColor: nil
        )
    }
}
