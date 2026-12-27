import Foundation
import Testing
import UIUniversalSearch
import UniversalSearchCore
import UniversalSearchWalletCore
import WalletCore
import WalletContext
import WalletCoreTypes
@testable import UniversalSearchFeature

@MainActor
@Suite("Universal Search results presentation")
struct UniversalSearchResultsPresenterTests {
    @Test(arguments: ["what is staking", "  What IS staking?  ", "staking risks"])
    func `multiword questions select Agent and retain topic results`(query: String) throws {
        let staking = SearchDocument(
            id: SearchEntityID("token:staking"), kind: .token,
            fields: [.init("Liquid Staking Token", kind: .title)]
        )
        let unrelated = SearchDocument(
            id: SearchEntityID("app:update"), kind: .application,
            fields: [.init("September update is live!", kind: .title)]
        )
        let presentation = makePresenter().presentation(
            for: rankedSnapshot(query: query, documents: [unrelated, staking]), context: context
        )
        let trimmedQuery = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let agentID = "agent-action:\(trimmedQuery.lowercased())"

        #expect(presentation.sections.map(\.id) == ["ask-agent", "tokens", "search-google"])
        #expect(presentation.preselectedItemID == agentID)
        #expect(presentation.sections.first?.items.first?.id == agentID)
        #expect(presentation.sections[1].items.map(\.id) == [staking.id.rawValue])
        #expect(presentation.routesByItemID.count == 3)
        guard case .agent(let prompt, _) = try #require(presentation.routesByItemID[agentID]) else {
            Issue.record("Expected the selected result to open Agent")
            return
        }
        #expect(prompt == trimmedQuery)
    }

    @Test(arguments: ["liquid staking", "staking liquid"])
    func `full multiword name matches remain top hit`(query: String) {
        let staking = SearchDocument(
            id: SearchEntityID("token:staking"), kind: .token,
            fields: [.init("Liquid Staking Token", kind: .title)]
        )
        let partial = SearchDocument(
            id: SearchEntityID("app:liquid"), kind: .application,
            fields: [.init("Liquid", kind: .title)],
            signals: .init(traits: [.connected])
        )
        let presentation = makePresenter().presentation(
            for: rankedSnapshot(query: query, documents: [partial, staking]), context: context
        )

        #expect(presentation.sections.map(\.id) == ["top-hit", "apps", "ask-agent", "search-google"])
        #expect(presentation.preselectedItemID == staking.id.rawValue)
    }

    @Test
    func `futures follow apps and a token keeps the top hit`() {
        let token = SearchDocument(
            id: SearchEntityID("token:btc"), kind: .token,
            fields: [.init("Bitcoin", kind: .title)],
            signals: .init(traits: [.hasMarketData])
        )
        let futures = SearchDocument(
            id: SearchEntityID("futures:btc"), kind: .futuresMarket,
            fields: [.init("Bitcoin", kind: .title)],
            asset: .init(names: ["Bitcoin"], symbol: "BTC"),
            signals: .init(traits: [.held])
        )
        let app = SearchDocument(
            id: SearchEntityID("app:bitcoin"), kind: .application,
            fields: [.init("Bitcoin Wallet", kind: .title)]
        )
        let presentation = makePresenter().presentation(
            for: rankedSnapshot(query: "bitcoin", documents: [futures, app, token]), context: context
        )

        #expect(presentation.sections.map(\.id) == ["top-hit", "apps", "futures", "ask-agent", "search-google"])
        #expect(presentation.preselectedItemID == token.id.rawValue)
        #expect(presentation.sections[2].items.map(\.id) == [futures.id.rawValue])
    }

    @Test
    func `an add-on's items take their section, which ends with the way to all of them`() throws {
        _ = Self.installSampleAddon
        let items = (0..<10).map { index in
            SearchDocument(
                id: SearchEntityID("addon:\(index)"), kind: .addonItem, addonSectionID: Self.sampleAddon.sectionID,
                fields: [.init("Bitcoin", kind: .title)], signals: .init(traits: [.featured])
            )
        }
        let presentation = makePresenter().presentation(
            for: rankedSnapshot(query: " bitcoin ", documents: items), context: context
        )
        let section = try #require(presentation.sections.first)

        #expect(presentation.sections.map(\.id) == ["addon-sample", "ask-agent", "search-google"])
        #expect(presentation.preselectedItemID == "web-action:google:bitcoin")
        #expect(section.items.map(\.id) == items.prefix(9).map(\.id.rawValue) + ["sample:footer"])
        guard case .tabSearch(let tabID, let query) = presentation.routesByItemID["sample:footer"] else {
            Issue.record("The footer should open the tab's search")
            return
        }
        #expect(tabID == AppTabId("sample"))
        #expect(query == "bitcoin")
    }

    @Test(arguments: ["https://bitcoin.example", "mtw://swap"])
    func `an add-on has no section for a page or an app link`(query: String) {
        _ = Self.installSampleAddon
        let item = SearchDocument(
            id: SearchEntityID("addon:1"), kind: .addonItem, addonSectionID: Self.sampleAddon.sectionID,
            fields: [.init("https mtw", kind: .title)]
        )
        let presentation = makePresenter().presentation(for: rankedSnapshot(query: query, documents: [item]), context: context)

        #expect(!presentation.sections.contains { $0.id == "addon-sample" })
    }

    @Test
    func `an add-on follows Futures in an empty query under the name of its only list`() throws {
        _ = Self.installSampleAddon
        let items = (0..<10).map { index in
            SearchDocument(
                id: SearchEntityID("addon:\(index)"), kind: .addonItem, addonSectionID: Self.sampleAddon.sectionID, fields: []
            )
        }
        let app = makeDocument(id: "app:1", kind: .application)
        let snapshot = UniversalSearchBrowseSnapshot(trendingDocuments: [Self.sampleAddon.sectionID: items, .apps: [app]])
        let market = makeDocument(id: "futures:1", kind: .futuresMarket)

        let presentation = makePresenter().browsePresentation(for: snapshot, trendingFutures: [market], context: context)
        let section = try #require(presentation.sections.last)
        #expect(presentation.sections.map(\.id) == ["chats", "apps", "futures", "addon-sample"])
        #expect(section.items.map(\.id) == items.prefix(9).map(\.id.rawValue))
        guard case .text(let label) = section.headerAccessory else {
            Issue.record("Expected the name of the only list")
            return
        }
        #expect(label == lang("Trending"))
        #expect(makePresenter().browsePresentation(for: snapshot, context: context).sections.map(\.id) == ["chats", "apps", "addon-sample"])
    }

    /// The add-ons of a process stay installed, so the tests share one
    private static let installSampleAddon: Void = UniversalSearchPresentationAddons.hooks.install(sampleAddon)

    private static let sampleAddon = UniversalSearchPresentationAddon(
        sectionID: .addon("sample"),
        sectionTitle: { "Sample" },
        resolve: { _, _ in nil },
        makeSectionFooter: { query in
            UniversalSearchResolvedResult(
                item: UniversalSearchItem(id: "sample:footer", content: .chat(UniversalSearchChatResult(title: "All", subtitle: ""))),
                route: .tabSearch(tabID: AppTabId("sample"), query: query)
            )
        },
        observeSources: { _ in nil },
        searchDidOpen: {}
    )

    @Test
    func `the origin's section follows the best match`() {
        let setting = SearchDocument(id: .init("setting:a"), kind: .setting, fields: [.init("Gold", kind: .title)])
        let app = SearchDocument(id: .init("app:a"), kind: .application, fields: [.init("Gold Shop", kind: .title)])
        let tokens = ["a", "b"].map { SearchDocument(id: .init("token:\($0)"), kind: .token, fields: [.init("Gold", kind: .title)]) }
        let presentation = makePresenter().presentation(
            for: rankedSnapshot(query: "gold", documents: [setting, app] + tokens, origin: .apps), origin: .apps, context: context
        )

        #expect(presentation.sections.map(\.id) == ["top-hit", "apps", "tokens", "ask-agent", "search-google"])
        #expect(presentation.sections.map(\.showsLeadingSeparator) == [false, false, true, true, true])
    }

    @Test
    func `held tokens matching the query as a word lead their section, behind the top hit`() throws {
        let tethers = ["avalanche", "ethereum", "solana", "tron"].map { chain in
            SearchDocument(
                id: SearchEntityID("token:usdt-\(chain)"), kind: .token,
                fields: [.init("Tether USD", kind: .title), .init("USDT", kind: .symbol)],
                signals: .init(traits: [.popular])
            )
        }
        let heldUsdtZero = SearchDocument(
            id: SearchEntityID("token:usdt0-arbitrum"), kind: .token,
            fields: [.init("USDT0", kind: .title), .init("USDT0", kind: .symbol)],
            signals: .init(traits: [.held, .hasMarketData])
        )
        let heldUsdc = SearchDocument(
            id: SearchEntityID("token:usdc"), kind: .token,
            fields: [.init("USD Coin", kind: .title), .init("USDC", kind: .symbol)],
            signals: .init(traits: [.held, .hasMarketData])
        )
        let presentation = makePresenter().presentation(
            for: rankedSnapshot(query: "usdt", documents: tethers + [heldUsdc, heldUsdtZero]), context: context
        )
        let tokens = try #require(presentation.sections.first { $0.id == "tokens" })

        #expect(presentation.preselectedItemID == tethers[0].id.rawValue)
        // USD Coin only resembles the query, so it keeps its place after the tokens that match it
        #expect(tokens.items.map(\.id) == [heldUsdtZero, tethers[1], tethers[2], tethers[3], heldUsdc].map(\.id.rawValue))
    }

    @Test
    func `a held token without a price keeps its place in its section`() throws {
        let tethers = ["avalanche", "ethereum", "solana", "tron"].map { chain in
            SearchDocument(
                id: SearchEntityID("token:usdt-\(chain)"), kind: .token,
                fields: [.init("Tether USD", kind: .title), .init("USDT", kind: .symbol)],
                signals: .init(traits: [.popular])
            )
        }
        let heldAirdrop = SearchDocument(
            id: SearchEntityID("token:usdt0-airdrop"), kind: .token,
            fields: [.init("USDT0", kind: .title), .init("USDT0", kind: .symbol)],
            signals: .init(traits: [.held])
        )
        let presentation = makePresenter().presentation(
            for: rankedSnapshot(query: "usdt", documents: tethers + [heldAirdrop]), context: context
        )
        let tokens = try #require(presentation.sections.first { $0.id == "tokens" })

        #expect(tokens.items.map(\.id) == [tethers[1], tethers[2], tethers[3], heldAirdrop].map(\.id.rawValue))
    }

    @Test
    func `a held token matching only one word of the query keeps its place in its section`() throws {
        let usdCoins = ["ethereum", "solana", "tron"].map { chain in
            SearchDocument(
                id: SearchEntityID("token:usdc-\(chain)"), kind: .token,
                fields: [.init("USD Coin", kind: .title), .init("USDC", kind: .symbol)],
                signals: .init(traits: [.popular])
            )
        }
        let heldTether = SearchDocument(
            id: SearchEntityID("token:usdt-ton"), kind: .token,
            fields: [.init("Tether USD", kind: .title), .init("USDT", kind: .symbol)],
            signals: .init(traits: [.held, .hasMarketData])
        )
        let presentation = makePresenter().presentation(
            for: rankedSnapshot(query: "usd coin", documents: usdCoins + [heldTether]), context: context
        )
        let tokens = try #require(presentation.sections.first { $0.id == "tokens" })

        #expect(presentation.preselectedItemID == usdCoins[0].id.rawValue)
        #expect(tokens.items.map(\.id) == [usdCoins[1], usdCoins[2], heldTether].map(\.id.rawValue))
    }

    @Test
    func `description matches do not displace Agent for a multiword question`() {
        let app = SearchDocument(
            id: SearchEntityID("app:guide"), kind: .application,
            fields: [.init("Guide", kind: .title), .init("What is staking", kind: .description)],
            signals: .init(traits: [.connected])
        )
        let presentation = makePresenter().presentation(
            for: rankedSnapshot(query: "what is staking", documents: [app]), context: context
        )

        #expect(presentation.sections.map(\.id) == ["ask-agent", "apps", "search-google"])
        #expect(presentation.preselectedItemID == "agent-action:what is staking")
    }

    private func rankedSnapshot(
        query: String,
        documents: [SearchDocument],
        origin: SearchSectionID? = nil
    ) -> UniversalSearchResultSnapshot {
        let query = UniversalSearchQuery(query)
        let hits = UniversalSearchEngine().search(query, in: documents, origin: origin)
        return UniversalSearchResultSnapshot(
            query: query, hits: hits,
            corpusRevision: 1, rankingPolicyVersion: "test", generatedAt: Date()
        )
    }

    @Test
    func `extracts top hit and groups remaining results without losing routes`() throws {
        let documents = makeDocuments()
        let hits = documents.map(makeSearchHit)
        let snapshot = UniversalSearchResultSnapshot(
            query: UniversalSearchQuery("wallet"),
            hits: hits,
            corpusRevision: 1,
            rankingPolicyVersion: "test",
            generatedAt: Date(timeIntervalSince1970: 1)
        )
        let presenter = makePresenter()
        let context = UniversalSearchContext(
            scopeID: "account",
            network: "mainnet",
            localeIdentifier: "en"
        )

        let presentation = presenter.presentation(for: snapshot, context: context)
        let topSection = try #require(presentation.sections.first)
        let tokenSection = try #require(presentation.sections.first { $0.id == "tokens" })

        #expect(presentation.sections.map(\.id) == [
            "top-hit", "tokens", "apps", "ask-agent", "search-google",
        ])
        #expect(topSection.items.count == 1)
        #expect(presentation.preselectedItemID == topSection.items.first?.id)
        #expect(tokenSection.items.count == 4)
        #expect(presentation.routesByItemID.count == hits.count + 2)
    }

    @Test
    func `empty input produces no result sections`() {
        let snapshot = UniversalSearchResultSnapshot(
            query: UniversalSearchQuery(""),
            hits: [],
            corpusRevision: 0,
            rankingPolicyVersion: "test",
            generatedAt: Date(timeIntervalSince1970: 1)
        )
        let presenter = UniversalSearchResultsPresenter(resolver: { _, _ in nil })
        let context = UniversalSearchContext(
            scopeID: nil,
            network: nil,
            localeIdentifier: "en"
        )

        let presentation = presenter.presentation(for: snapshot, context: context)

        #expect(presentation.sections.isEmpty)
        #expect(presentation.preselectedItemID == nil)
        #expect(presentation.routesByItemID.isEmpty)
    }

    @Test
    func `catalog app preserves external routing metadata`() throws {
        let document = SearchDocument(
            id: SearchEntityID("application:t.me/testbot"),
            kind: .application,
            fields: [SearchField("Test Bot", kind: .title)],
            attributes: [
                SearchAttribute(
                    key: WalletCoreSearchAttributeKey.url,
                    value: "https://t.me/testbot"
                ),
                SearchAttribute(
                    key: WalletCoreSearchAttributeKey.opensExternally,
                    value: "true"
                ),
            ]
        )
        let hits = [makeSearchHit(document)]
        let snapshot = UniversalSearchResultSnapshot(
            query: UniversalSearchQuery("Test"),
            hits: hits,
            corpusRevision: 1,
            rankingPolicyVersion: "test",
            generatedAt: Date(timeIntervalSince1970: 1)
        )
        let context = UniversalSearchContext(
            scopeID: "account",
            network: "mainnet",
            localeIdentifier: "en"
        )

        let presentation = UniversalSearchResultsPresenter().presentation(
            for: snapshot,
            context: context
        )
        let route = try #require(presentation.routesByItemID[document.id.rawValue])
        guard case .application(let url, let title, let opensExternally) = route else {
            Issue.record("Expected an application route")
            return
        }

        #expect(url == URL(string: "https://t.me/testbot"))
        #expect(title == "Test Bot")
        #expect(opensExternally)
    }

    @Test
    func `token without a balance shows a zero amount and its value`() throws {
        let token = ApiToken(
            tokenId: "ton-fragment-test",
            name: "Fragment",
            symbol: "FRAG",
            decimals: 9,
            chain: .ton,
            priceUsd: 2
        )
        let document = SearchDocument(
            id: SearchEntityID("token:\(token.tokenId)"),
            kind: .token,
            fields: [SearchField(token.name, kind: .title)],
            attributes: [SearchAttribute(
                key: WalletCoreSearchAttributeKey.tokenId,
                value: token.tokenId
            )]
        )
        let hits = [makeSearchHit(document)]
        let snapshot = UniversalSearchResultSnapshot(
            query: UniversalSearchQuery("fragment"),
            hits: hits,
            corpusRevision: 1,
            rankingPolicyVersion: "test",
            generatedAt: Date(timeIntervalSince1970: 1)
        )
        let context = UniversalSearchContext(
            scopeID: "unheld-token-test",
            network: "mainnet",
            localeIdentifier: "en"
        )
        let presenter = UniversalSearchResultsPresenter(
            tokenResolver: { _, tokenId in
                tokenId == token.tokenId ? token : nil
            },
            tokenBalanceResolver: { _, _ in nil }
        )

        let presentation = presenter.presentation(for: snapshot, context: context)
        let item = try #require(presentation.sections.first?.items.first)
        guard case .token(let result) = item.content else {
            Issue.record("Expected a token result")
            return
        }

        #expect(result.amount == "0 FRAG")
        #expect(result.isAmountSensitive)
    }

    @Test
    func `held token marks its amount as the user's own`() throws {
        let token = ApiToken(
            tokenId: "ton-held-test",
            name: "Held",
            symbol: "HELD",
            decimals: 9,
            chain: .ton
        )
        let document = WalletCoreTokenSearchDocuments.document(token: token)
        let presenter = UniversalSearchResultsPresenter(
            tokenResolver: { _, tokenId in tokenId == token.tokenId ? token : nil },
            tokenBalanceResolver: { _, tokenId in
                tokenId == token.tokenId
                    ? MTokenBalance(tokenId: token.tokenId, balance: 2_500_000_000, isStaking: false)
                    : nil
            }
        )

        let presentation = presenter.presentation(
            for: rankedSnapshot(query: token.symbol, documents: [document]),
            context: context
        )
        let item = try #require(presentation.sections.flatMap(\.items).first { $0.id == document.id.rawValue })
        guard case .token(let result) = item.content else {
            Issue.record("Expected a token result")
            return
        }

        #expect(result.amount == "2.5 HELD")
        #expect(result.isAmountSensitive)
    }

    @Test(arguments: [
        ApiToken.BASE, .ARBITRUM, .OPTIMISM, .TON_USDT, .TRON_USDT, .SOLANA_USDT_MAINNET, .ETH_USDT_MAINNET,
        .ETH,
        ApiToken(tokenId: "ton-empty-label", name: "Token", symbol: "TEST", decimals: 9, chain: .ton, label: ""),
        ApiToken(tokenId: "solana-stock", name: "Walmart xStock", symbol: "WMTx", decimals: 6,
                 chain: .solana, keywords: ["rwa"], label: "xStocks"),
    ])
    func `token results preserve network labels and stock styling`(token: ApiToken) throws {
        let document = WalletCoreTokenSearchDocuments.document(token: token)
        let presenter = UniversalSearchResultsPresenter(
            tokenResolver: { _, tokenId in tokenId == token.tokenId ? token : nil },
            tokenBalanceResolver: { _, _ in nil }
        )
        let presentation = presenter.presentation(
            for: rankedSnapshot(query: token.symbol, documents: [document]),
            context: context
        )
        let item = try #require(presentation.sections.flatMap(\.items).first { $0.id == document.id.rawValue })
        guard case .token(let result) = item.content else {
            Issue.record("Expected a token result")
            return
        }

        #expect(result.badge == (token.label?.isEmpty == false ? token.label : nil))
        #expect(result.badgeStyle == (token.isRwaStock ? .stock : .regular))
        if token.isRwaStock {
            #expect(result.title == "Walmart")
        }
    }

    @Test
    func `unresolved-domain - a pending check reserves the top hit and leaves the found results available`() throws {
        let domain = "wolf.t.me"
        let site = SearchDocument(
            id: SearchEntityID("site:\(domain)"),
            kind: .site,
            fields: [SearchField(domain, kind: .title)],
            attributes: [
                SearchAttribute(key: UniversalSearchFeatureAttributeKey.title, value: "Telegram: Contact @wolf"),
                SearchAttribute(key: WalletCoreSearchAttributeKey.url, value: "https://\(domain)"),
            ]
        )
        let presentation = UniversalSearchResultsPresenter().presentation(
            for: rankedSnapshot(query: domain, documents: [site]), lookups: [.wallet: .loading], context: context
        )
        let topSection = try #require(presentation.sections.first)
        guard case .loading = topSection.items.first?.content else {
            Issue.record("Expected a placeholder")
            return
        }
        #expect(topSection.title == lang("View Wallet"))
        #expect(presentation.sections.map(\.id) == ["top-hit", "sites", "ask-agent", "search-google"])
        #expect(presentation.preselectedItemID == nil)
        #expect(presentation.routesByItemID["top-hit:loading"] == nil)
        #expect(presentation.routesByItemID[site.id.rawValue] != nil)
    }

    @Test
    func `check-failed - a failed check has a row that repeats it and Return does nothing`() throws {
        let presentation = UniversalSearchResultsPresenter().presentation(
            for: rankedSnapshot(query: "mwme.ton", documents: []),
            lookups: [.wallet: .failed, .token: .failed], context: context
        )

        #expect(presentation.sections.map(\.id) == ["tokens", "wallets", "ask-agent", "search-google"])
        #expect(presentation.sections.map(\.title).prefix(2) == [lang("Tokens and Stocks"), lang("View Wallet")])
        #expect(presentation.preselectedItemID == nil)
        #expect(presentation.failedLookupsByItemID == ["tokens:failed": .token, "wallets:failed": .wallet])
        guard case .app(let row) = presentation.sections[1].items.first?.content else {
            Issue.record("Expected a row with an action")
            return
        }
        #expect(row.title == lang("Failed to Load"))
        #expect(row.actionTitle == lang("Retry"))
    }

    @Test
    func `Recent Searches can be cleared`() throws {
        let search = SearchDocument(
            id: .init("web-search-history:gold"), kind: .webSearchHistory, fields: [.init("gold price", kind: .title)],
            attributes: [.init(key: UniversalSearchFeatureAttributeKey.query, value: "gold price")]
        )
        let setting = SearchDocument(id: .init("app:a"), kind: .application, fields: [.init("Gold", kind: .title)],
                                     attributes: [.init(key: WalletCoreSearchAttributeKey.url, value: "https://gold.example")])
        let presentation = UniversalSearchResultsPresenter().presentation(
            for: rankedSnapshot(query: "gold", documents: [search, setting]), context: context
        )
        let section = try #require(presentation.sections.first { $0.id == "recent-searches" })
        guard case .action(let title) = section.headerAccessory else {
            Issue.record("Expected an action in the header")
            return
        }
        #expect(title == lang("Clear All"))
        guard case .google(let query) = presentation.routesByItemID[search.id.rawValue] else {
            Issue.record("Expected a past search to repeat")
            return
        }
        #expect(query == "gold price")
    }

    @Test
    func `clear-all - the best match has Clear All only when it is a past search`() throws {
        func makeSearch(_ text: String) -> SearchDocument {
            SearchDocument(
                id: .init("web-search-history:\(text)"), kind: .webSearchHistory, fields: [.init(text, kind: .title)],
                attributes: [.init(key: UniversalSearchFeatureAttributeKey.query, value: text)]
            )
        }
        func getClearableSections(_ documents: [SearchDocument]) -> [String] {
            UniversalSearchResultsPresenter()
                .presentation(for: rankedSnapshot(query: "gold", documents: documents), context: context)
                .sections
                .filter { if case .action(lang("Clear All")) = $0.headerAccessory { true } else { false } }
                .map(\.id)
        }
        let app = SearchDocument(id: .init("app:a"), kind: .application, fields: [.init("Gold", kind: .title)],
                                 attributes: [.init(key: WalletCoreSearchAttributeKey.url, value: "https://gold.example")])

        #expect(getClearableSections([makeSearch("gold")]) == ["top-hit"])
        #expect(getClearableSections([makeSearch("gold"), makeSearch("gold bar")]) == ["top-hit", "recent-searches"])
        #expect(getClearableSections([app, makeSearch("gold price")]) == ["recent-searches"])
        #expect(getClearableSections([app]).isEmpty)
    }

    @Test
    func `resolved external wallet routes through temporary wallet input`() throws {
        let address = "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c"
        let document = SearchDocument(
            id: SearchEntityID("wallet:external:mainnet:ton:mwme.ton"),
            kind: .wallet,
            fields: [SearchField("mwme.ton", kind: .domain, matchPolicy: .exact)],
            attributes: [
                SearchAttribute(key: WalletCoreSearchAttributeKey.address, value: address),
                SearchAttribute(key: WalletCoreSearchAttributeKey.addressName, value: "My Wallet"),
                SearchAttribute(key: WalletCoreSearchAttributeKey.chain, value: "ton"),
                SearchAttribute(key: WalletCoreSearchAttributeKey.compatibleChains, value: "ton"),
                SearchAttribute(key: WalletCoreSearchAttributeKey.domain, value: "mwme.ton"),
                SearchAttribute(
                    key: WalletCoreSearchAttributeKey.inputAddressOrDomain,
                    value: "mwme.ton"
                ),
                SearchAttribute(key: WalletCoreSearchAttributeKey.network, value: "mainnet"),
            ],
            signals: SearchSignals(traits: [.external, .viewOnly])
        )
        let hits = [makeSearchHit(document)]
        let snapshot = UniversalSearchResultSnapshot(
            query: UniversalSearchQuery("mwme.ton"),
            hits: hits,
            corpusRevision: 1,
            rankingPolicyVersion: "test",
            generatedAt: Date(timeIntervalSince1970: 1)
        )

        let presentation = UniversalSearchResultsPresenter().presentation(
            for: snapshot,
            context: context
        )
        let route = try #require(presentation.routesByItemID[document.id.rawValue])
        guard case .externalWallet(let network, let addressOrDomainByChain) = route else {
            Issue.record("Expected a temporary external wallet route")
            return
        }

        #expect(network == .mainnet)
        #expect(addressOrDomainByChain == ["ton": "mwme.ton"])
    }

    @Test
    func `browse presentation defaults each section to available recent or trending data`() throws {
        let fixture = makeMixedBrowseFixture()
        let tokens = try #require(fixture.presentation.sections.first { $0.id == "tokens" })
        let apps = try #require(fixture.presentation.sections.first { $0.id == "apps" })

        #expect(tokens.items.map(\.id) == [fixture.recentToken.id.rawValue])
        #expect(apps.items.map(\.id) == [fixture.trendingApp.id.rawValue])
        #expect(fixture.presentation.preselectedItemID == nil)
    }

    @Test
    func `browse presentation only exposes routes for the selected results`() {
        let fixture = makeMixedBrowseFixture()
        let expectedRouteIDs = [
            "agent-chat:start",
            fixture.trendingApp.id.rawValue,
            fixture.recentToken.id.rawValue,
        ].sorted()
        #expect(fixture.presentation.routesByItemID.keys.sorted() == expectedRouteIDs)
    }

    @Test
    func `browse selections are independent and the agent entry remains available`() throws {
        let recentToken = makeDocument(id: "token:recent", kind: .token)
        let trendingToken = makeDocument(id: "token:trending", kind: .token)
        let recentApp = makeDocument(id: "app:recent", kind: .application)
        let trendingApp = makeDocument(id: "app:trending", kind: .application)
        let snapshot = UniversalSearchBrowseSnapshot(
            recentDocuments: [.tokens: [recentToken], .apps: [recentApp]],
            trendingDocuments: [.tokens: [trendingToken], .apps: [trendingApp]]
        )

        let presentation = makePresenter().browsePresentation(
            for: snapshot,
            selectedModes: ["tokens": .recent],
            context: context
        )
        let tokens = try #require(presentation.sections.first { $0.id == "tokens" })
        let apps = try #require(presentation.sections.first { $0.id == "apps" })

        #expect(tokens.items.map(\.id) == [recentToken.id.rawValue])
        #expect(apps.items.map(\.id) == [recentApp.id.rawValue])
        let chats = try #require(presentation.sections.first { $0.id == "chats" })
        #expect(chats.items.first?.id == "agent-chat:start")
    }

    @Test
    func `browse mode override selects trending results`() throws {
        let recent = makeDocument(id: "token:recent", kind: .token)
        let trending = (0..<4).map { index in
            makeDocument(id: "token:trending-\(index)", kind: .token)
        }
        let snapshot = UniversalSearchBrowseSnapshot(
            recentDocuments: [.tokens: [recent]],
            trendingDocuments: [.tokens: trending]
        )

        let presentation = makePresenter().browsePresentation(
            for: snapshot,
            selectedModes: ["tokens": .trending],
            context: context
        )
        let tokens = try #require(presentation.sections.first { $0.id == "tokens" })

        #expect(tokens.items.map(\.id) == trending.map { $0.id.rawValue })
    }

    @Test
    func `futures browse switches between recently opened markets and markets by volume`() throws {
        let recent = makeDocument(id: "futures:recent", kind: .futuresMarket)
        let app = makeDocument(id: "app:trending", kind: .application)
        let snapshot = UniversalSearchBrowseSnapshot(
            recentDocuments: [.futures: [recent]],
            trendingDocuments: [.apps: [app]]
        )
        let market = try JSONDecoder().decode(ApiPerpsMarketSnapshot.self, from: Data("""
        {
            "assetsFetchedAt": 1,
            "assets": [
                {"id":"BTC","name":"BTC","symbol":"BTC","dex":"","szDecimals":5,"maxLeverage":40,
                 "context":{"markPx":"100","dayNtlVlm":"20"}},
                {"id":"ETH","name":"ETH","symbol":"ETH","dex":"","szDecimals":4,"maxLeverage":25,
                 "context":{"markPx":"50","dayNtlVlm":"100"}},
                {"id":"SOL","name":"SOL","symbol":"SOL","dex":"","szDecimals":2,"maxLeverage":20,
                 "context":{"markPx":"10","dayNtlVlm":"NaN"}}
            ]
        }
        """.utf8))
        let trending = UniversalSearchResultsPresenter.rankTrendingFutures(in: market)
        let presenter = makePresenter()

        let defaultPresentation = presenter.browsePresentation(for: snapshot, trendingFutures: trending, context: context)
        #expect(defaultPresentation.sections.map(\.id) == ["chats", "apps", "futures"])
        let recentSection = try #require(defaultPresentation.sections.last)
        #expect(recentSection.items.map(\.id) == [recent.id.rawValue])
        guard case .toggle(_, _, .primary) = recentSection.headerAccessory else {
            Issue.record("Expected the Futures toggle to start on Recent")
            return
        }

        let trendingPresentation = presenter.browsePresentation(
            for: snapshot,
            trendingFutures: trending,
            selectedModes: ["futures": .trending],
            context: context
        )
        let trendingSection = try #require(trendingPresentation.sections.last)
        #expect(trendingSection.items.map(\.id) == ["futures:ETH", "futures:BTC"])
        #expect(trendingPresentation.routesByItemID["futures:ETH"] != nil)
        #expect(trendingPresentation.routesByItemID[recent.id.rawValue] == nil)
    }

    private func makeDocuments() -> [SearchDocument] {
        let tokens = (0..<5).map { index in
            SearchDocument(
                id: SearchEntityID("token:\(index)"),
                kind: .token,
                fields: [SearchField("Wallet \(index)", kind: .title)]
            )
        }
        let apps = (0..<2).map { index in
            SearchDocument(
                id: SearchEntityID("app:\(index)"),
                kind: .application,
                fields: [SearchField("Wallet App \(index)", kind: .title)]
            )
        }
        return tokens + apps
    }

    private var context: UniversalSearchContext {
        UniversalSearchContext(
            scopeID: "account",
            network: "mainnet",
            localeIdentifier: "en"
        )
    }

    private func makeDocument(id: String, kind: SearchEntityKind) -> SearchDocument {
        SearchDocument(
            id: SearchEntityID(id),
            kind: kind,
            fields: [.init(id, kind: .title)]
        )
    }

    private struct MixedBrowseFixture {
        let presentation: UniversalSearchPresentation
        let recentToken: SearchDocument
        let trendingApp: SearchDocument
    }

    private func makeMixedBrowseFixture() -> MixedBrowseFixture {
        let recentToken = makeDocument(id: "token:recent", kind: .token)
        let trendingToken = makeDocument(id: "token:trending", kind: .token)
        let trendingApp = makeDocument(id: "app:trending", kind: .application)
        let snapshot = UniversalSearchBrowseSnapshot(
            recentDocuments: [.tokens: [recentToken]],
            trendingDocuments: [.tokens: [trendingToken], .apps: [trendingApp]]
        )
        return MixedBrowseFixture(
            presentation: makePresenter().browsePresentation(for: snapshot, context: context),
            recentToken: recentToken,
            trendingApp: trendingApp
        )
    }

    private func makePresenter() -> UniversalSearchResultsPresenter {
        UniversalSearchResultsPresenter { document, _ in
            guard let item = makeItem(for: document) else { return nil }
            return UniversalSearchResolvedResult(
                item: item,
                route: .application(
                    url: URL(string: "https://example.com")!,
                    title: "Test",
                    opensExternally: false
                )
            )
        }
    }

    private func makeItem(for document: SearchDocument) -> UniversalSearchItem? {
        switch document.kind {
        case .token, .futuresMarket, .addonItem:
            UniversalSearchItem(
                id: document.id.rawValue,
                content: .token(UniversalSearchTokenResult(
                    icon: UniversalSearchIconConfiguration(systemName: "circle"),
                    title: document.id.rawValue,
                    price: "$1"
                ))
            )
        case .application:
            UniversalSearchItem(
                id: document.id.rawValue,
                content: .app(UniversalSearchAppResult(
                    icon: UniversalSearchIconConfiguration(systemName: "app"),
                    title: document.id.rawValue,
                    subtitle: "example.com"
                ))
            )
        default:
            nil
        }
    }
}
