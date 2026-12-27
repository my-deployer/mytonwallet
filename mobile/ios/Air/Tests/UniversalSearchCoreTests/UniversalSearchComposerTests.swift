import Foundation
import Testing
import UniversalSearchCore

/// The names of the tests follow the scenarios of `docs/features/home/search-ranking.md`
@Suite("Universal Search composition")
struct UniversalSearchComposerTests {
    private static let addonSection = SearchSectionID.addon("sample")

    // MARK: - Best match

    @Test
    func `best-match-multiword - without a result covering every word the Agent takes the best match`() {
        let result = compose("what is staking", [document("token:a", title: "Liquid Staking Token")])

        #expect(result.bestMatch == .askAgent)
        #expect(result.defaultAction == .askAgent)
        #expect(ids(result, .tokens) == ["token:a"])
    }

    @Test(arguments: [("usd cin", "USD Coin"), ("gold coi", "Gold Bitcoin")])
    func `best-match-multiword - a typo or a part of a word covers nothing`(query: String, title: String) {
        #expect(compose(query, [document("token:a", title: title)]).bestMatch == .askAgent)
    }

    @Test
    func `rank-before-limit - a token matching both words wins over nine popular ones matching one`() {
        let popular = (0..<9).map { document("token:\($0)", title: "Gold \($0)", traits: [.popular]) }
        let both = document("token:z", title: "My Goldish Coins")
        let result = compose("gold coin", popular + [both])

        #expect(result.bestMatch == .document(both))
        #expect(result.defaultAction == .open(both.id))
    }

    @Test
    func `the best match is chosen from every result`() {
        let documents = (0..<300).map { document("token:\($0)", title: "My Gold \($0)", traits: [.held]) }
        let setting = document("setting:gold", kind: .setting, title: "Gold")

        #expect(compose("gold", documents + [setting]).bestMatch == .document(setting))
    }

    @Test
    func `token-before-futures - a market gives way to the token of its asset and not to another one`() {
        let market = asset("futures:BTC", kind: .futuresMarket, name: "Bitcoin", symbol: "BTC")
        let token = asset("token:btc", name: "Bitcoin", symbol: "BTC", traits: [.hasMarketData])
        let wrapped = asset("token:wbtc", name: "Wrapped BTC", symbol: "WBTC", traits: [.hasMarketData])

        for origin in [SearchSectionID.futures, nil] {
            #expect(compose("btc", [market, token, wrapped], origin: origin).bestMatch == .document(token))
        }

        let withoutToken = compose("btc", [market, wrapped])
        #expect(withoutToken.bestMatch == .document(market))
        #expect(ids(withoutToken, .tokens) == ["token:wbtc"])
    }

    @Test
    func `token-before-futures - any spelling of the name names the same asset`() {
        let market = asset("futures:X", kind: .futuresMarket, name: "Gram", symbol: "GRAM-PERP", traits: [.held])
        let token = SearchDocument(
            id: SearchEntityID("token:gram"), kind: .token,
            fields: [.init("Монета Грам", kind: .title)],
            asset: SearchAsset(names: ["Монета Грам", "Грам"], symbol: "GRM"),
            signals: .init(traits: [.hasMarketData])
        )

        #expect(compose("gram", [market, token]).bestMatch == .document(token))
    }

    @Test
    func `token-before-futures - a token that only contains the query does not replace the market`() {
        let market = asset("futures:TSLA", kind: .futuresMarket, name: "Tesla", symbol: "TSLA")
        let token = SearchDocument(
            id: SearchEntityID("token:neotesla"), kind: .token,
            fields: [.init("Neotesla", kind: .title)],
            asset: SearchAsset(names: ["Neotesla"], symbol: "TSLA"),
            signals: .init(traits: [.hasMarketData])
        )

        #expect(compose("tesla", [market, token]).bestMatch == .document(market))
    }

    @Test
    func `unpriced-before-futures - a token without a price leaves the best match to the market`() {
        let market = asset("futures:BTC", kind: .futuresMarket, name: "Bitcoin", symbol: "BTC")
        let airdrop = asset("token:btc", name: "Bitcoin", symbol: "BTC", traits: [.held])
        let result = compose("btc", [airdrop, market])

        #expect(result.bestMatch == .document(market))
        #expect(ids(result, .tokens) == ["token:btc"])
        for traits: SearchTraits in [[.held, .hasMarketData], [.popular], [.held, .tracked]] {
            let token = asset("token:btc", name: "Bitcoin", symbol: "BTC", traits: traits)
            #expect(compose("btc", [token, market]).bestMatch == .document(token))
        }
        #expect(compose("btc", [airdrop]).bestMatch == .document(airdrop))
    }

    @Test
    func `unpriced-before-futures - the screen of tokens gives a token without a price no advantage`() {
        let market = asset("futures:BTC", kind: .futuresMarket, name: "Bitcoin", symbol: "BTC")
        let airdrop = asset("token:btc", name: "Bitcoin", symbol: "BTC", traits: [.held])
        let other = asset("futures:BTCD", kind: .futuresMarket, name: "Bitcoin Dominance", symbol: "BTCD")
        let result = compose("btc", [airdrop, other, market], origin: .tokens)

        #expect(result.bestMatch == .document(market))
        #expect(result.sections.map(\.id) == [.tokens, .futures])
    }

    @Test
    func `explore-tie and stronger-match - the origin decides only between equal matches`() {
        let app = document("application:appearance.example", kind: .application, title: "Appearance")
        let setting = document("setting:appearance", kind: .setting, title: "Appearance")
        let guide = document("application:guide.example", kind: .application, title: "Appearance Guide")

        #expect(compose("appe", [app, setting], origin: .apps).bestMatch == .document(app))
        #expect(compose("appe", [app, setting]).bestMatch == .document(setting))
        #expect(compose("Appearance", [guide, setting], origin: .apps).bestMatch == .document(setting))
    }

    // MARK: - Default action

    @Test
    func `no-single-word-best - one word without a match searches the web`() {
        for query in ["zebra", "foo-bar", "!!!"] {
            let result = compose(query, [document("token:a", title: "Gold")])

            #expect(result.bestMatch == nil)
            #expect(result.sections.isEmpty)
            #expect(result.defaultAction == .searchWeb)
        }
    }

    @Test
    func `never-best-match - an add-on's item never takes the best match, whatever the query`() {
        let item = addonItem("a", title: "Super Bowl", isFeatured: true)
        let oneWord = compose("super", [item])
        let twoWords = compose("super bowl", [item])

        #expect(oneWord.bestMatch == nil)
        #expect(oneWord.defaultAction == .searchWeb)
        #expect(ids(oneWord, Self.addonSection) == ["addon:a"])
        #expect(twoWords.bestMatch == .askAgent)
        #expect(ids(twoWords, Self.addonSection) == ["addon:a"])
    }

    @Test
    func `a query with a secret opens nothing and never offers the Agent`() {
        let wallet = document("wallet:1", kind: .wallet, title: "Main")
        let result = compose("main", [wallet], hasSecret: true)

        #expect(result.bestMatch == .document(wallet))
        #expect(result.defaultAction == .none)
        #expect(compose("abandon ability able", [], hasSecret: true).bestMatch == nil)
    }

    // MARK: - Sections

    @Test
    func `sections follow the default order and never repeat the best match`() {
        let kinds: [(SearchEntityKind, SearchSectionID)] = [
            (.site, .sites), (.webSearchHistory, .recentSearches), (.setting, .settings), (.walletAction, .actions),
            (.wallet, .wallets), (.addonItem, Self.addonSection), (.futuresMarket, .futures), (.application, .apps),
            (.collectible, .collectibles), (.token, .tokens), (.agentChat, .chats),
        ]
        let documents = kinds.flatMap { kind, _ in
            (0..<2).map {
                document("\(kind.rawValue):\($0)", kind: kind, title: "Gold", traits: kind == .addonItem ? [.featured] : [])
            }
        }
        let result = compose("gold", documents)

        #expect(result.sections.map(\.id) == kinds.reversed().map(\.1))
        #expect(result.bestMatch == .document(documents.first { $0.kind == .collectible }!))
        #expect(ids(result, .collectibles) == ["collectible:1"])
    }

    @Test
    func `origin-group-first - the rest of the origin's section leads`() {
        let token = asset("token:btc", name: "Bitcoin", symbol: "BTC", traits: [.hasMarketData])
        let wrapped = asset("token:wbtc", name: "Wrapped BTC", symbol: "WBTC", traits: [.hasMarketData])
        let market = asset("futures:BTC", kind: .futuresMarket, name: "Bitcoin", symbol: "BTC")
        let app = document("application:btc.example", kind: .application, title: "BTC Map")
        let result = compose("btc", [app, wrapped, market, token], origin: .futures)

        #expect(result.bestMatch == .document(token))
        #expect(result.sections.map(\.id) == [.futures, .tokens, .apps])
        // Without a match of its own the origin changes nothing
        #expect(compose("btc", [app, wrapped, token], origin: .futures).sections.map(\.id) == [.tokens, .apps])
    }

    @Test
    func `a section keeps its nine best results after the best match leaves it`() {
        let documents = (0..<12).map { document("token:\(Character(UnicodeScalar(97 + $0)!))", title: "Gold") }
        let result = compose("gold", documents)

        #expect(result.bestMatch == .document(documents[0]))
        #expect(ids(result, .tokens) == documents[1...9].map(\.id.rawValue))
    }

    @Test
    func `held-tokens-first - a held token matching every word leads the section after the best match`() {
        let usdts = (1...10).map {
            SearchDocument(
                id: SearchEntityID("token:\($0)"), kind: .token,
                fields: [.init("Tether USD", kind: .title), .init("USDT", kind: .symbol)],
                signals: .init(traits: [.hasMarketData], stablecoinPosition: $0)
            )
        }
        func held(_ id: String, _ symbol: String, traits: SearchTraits = [.held, .hasMarketData]) -> SearchDocument {
            SearchDocument(id: .init(id), kind: .token, fields: [.init(symbol, kind: .symbol)], signals: .init(traits: traits))
        }

        let usdt0 = held("token:usdt0", "USDT0")
        let resembling = held("token:usdc", "USDC")
        let airdrop = held("token:airdrop", "USDT0", traits: [.held])
        let result = compose("usdt", usdts + [usdt0, resembling, airdrop])

        #expect(result.bestMatch == .document(usdts[0]))
        // The limit applies after the reordering, so USDT0 takes the place of the tenth USDT
        #expect(ids(result, .tokens) == ["token:usdt0"] + usdts[1...8].map(\.id.rawValue))
    }

    @Test
    func `results the wallet cannot open give their places to the next ones`() {
        let documents = (0..<12).map { document("token:\(Character(UnicodeScalar(97 + $0)!))", title: "Gold") }
        let composer = UniversalSearchComposer { !["token:a", "token:c"].contains($0.id.rawValue) }
        let query = UniversalSearchQuery("gold")
        let result = composer.compose(makeResults(query, documents))

        #expect(result.bestMatch == .document(documents[1]))
        #expect(ids(result, .tokens) == documents[3...11].map(\.id.rawValue))
    }

    // MARK: - Remote results

    @Test
    func `chats keep the Agent's order, and its answer replaces the local matches`() {
        let chats = ["old", "new", "other"].enumerated().map { position, id in
            SearchDocument(
                id: SearchEntityID("agent-chat:\(id)"), kind: .agentChat, fields: [.init("About gold", kind: .title)],
                signals: .init(sourcePosition: 2 - position)
            )
        }
        let foundByMessage = document("agent-chat:message", kind: .agentChat, title: "Unrelated")
        let token = document("token:gold", title: "Gold")

        let local = compose("gold", chats + [token], lookups: [.matches(.chats): .loading])
        #expect(ids(local, .chats) == ["agent-chat:other", "agent-chat:new", "agent-chat:old"])
        #expect(local.sections.first?.lookupState == .loading)

        let answered = compose("gold", chats + [token], matched: [.chats: [chats[1], foundByMessage, chats[0]]])
        #expect(ids(answered, .chats) == ["agent-chat:new", "agent-chat:message", "agent-chat:old"])
        #expect(answered.sections.first?.lookupState == nil)

        let nothingFound = compose("gold", chats + [token], matched: [.chats: []])
        #expect(ids(nothingFound, .chats).isEmpty)
    }

    @Test
    func `recent-chat-priority - a chat the Agent found takes the best match and leaves its section`() {
        let chat = document("agent-chat:1", kind: .agentChat, title: "Send")
        let action = document("action:send", kind: .walletAction, title: "Send")
        let result = compose("send", [chat, action], matched: [.chats: [chat]])

        #expect(result.bestMatch == .document(chat))
        #expect(result.sections.map(\.id) == [.actions])
    }

    @Test
    func `home-first - featured items by relevance, then the found ones in their order, the featured first`() {
        let featured = addonItem("home", title: "Bitcoin above $100K?", isFeatured: true)
        let featuredByOtherWords = addonItem("home-2", title: "Halving soon?", isFeatured: true)
        let first = addonItem("first", title: "MicroStrategy sells?")
        let second = addonItem("second", title: "Bitcoin ATH?")
        let result = compose(
            "bitcoin",
            [featured, featuredByOtherWords, first, second],
            matched: [Self.addonSection: [first, second, featuredByOtherWords, featured]]
        )

        #expect(ids(result, Self.addonSection) == ["addon:home", "addon:home-2", "addon:first", "addon:second"])
    }

    @Test
    func `other-words - an item found by its source is listed although its title does not match`() {
        let item = addonItem("a", title: "Big Game halftime show")

        #expect(ids(compose("super bowl", [], matched: [Self.addonSection: [item]]), Self.addonSection) == ["addon:a"])
    }

    @Test
    func `a pending request holds a place in its section and a failed one of a remote source holds none`() {
        let pending = compose("gold", [], lookups: [.matches(.chats): .loading, .matches(Self.addonSection): .loading])

        #expect(pending.sections.map(\.id) == [.chats, Self.addonSection])
        #expect(pending.sections.allSatisfy { $0.documents.isEmpty && $0.lookupState == .loading })
        #expect(pending.defaultAction == .searchWeb)
        #expect(compose("gold", []).sections.isEmpty)
    }

    // MARK: - Addresses and links

    private static let address = "UQAbcdefghijklmnopqrstuvwxyz0123456789"

    private func addressed(_ id: String, kind: SearchEntityKind, traits: SearchTraits = []) -> SearchDocument {
        SearchDocument(
            id: SearchEntityID(id), kind: kind,
            fields: [.init("Name", kind: .title), .init(Self.address, kind: .address, matchPolicy: .exact)],
            signals: .init(traits: traits)
        )
    }

    @Test
    func `an address opens a saved wallet, then a token, then a wallet outside the saved ones`() {
        let saved = addressed("wallet:1", kind: .wallet, traits: [.viewOnly])
        let token = addressed("token:1", kind: .token)
        let external = addressed("external-wallet:1", kind: .wallet, traits: [.external])
        let collectible = addressed("collectible:1", kind: .collectible)

        let confirmed: [SearchSectionID: [SearchDocument]] = [.wallets: [external, saved], .tokens: [token]]
        func compose(_ documents: [SearchDocument]) -> UniversalSearchComposition {
            self.compose(Self.address, documents, target: .address, matched: confirmed)
        }

        #expect(compose([collectible, external, token, saved]).bestMatch == .document(saved))
        let tokenFirst = compose([collectible, external, token])
        #expect(tokenFirst.bestMatch == .document(token))
        // contract-and-wallet
        #expect(ids(tokenFirst, .wallets) == ["external-wallet:1"])
        #expect(ids(tokenFirst, .collectibles) == ["collectible:1"])
        #expect(compose([collectible, external]).bestMatch == .document(external))
    }

    @Test
    func `a saved wallet whose domain the check did not confirm never takes the best match`() {
        let saved = addressed("wallet:1", kind: .wallet)
        let external = addressed("external-wallet:1", kind: .wallet, traits: [.external])
        let moved = compose(Self.address, [saved, external], target: .address, matched: [.wallets: [external]])

        #expect(moved.bestMatch == .document(external))
        #expect(ids(moved, .wallets) == ["wallet:1"])

        let failed = compose(Self.address, [saved], target: .address, lookups: [.wallet: .failed])
        #expect(failed.bestMatch == nil)
        #expect(failed.defaultAction == .none)
        #expect(ids(failed, .wallets) == ["wallet:1"])
    }

    @Test
    func `enter-during-lookup - a pending check reserves the best match and Return does nothing`() {
        let token = addressed("token:1", kind: .token)
        let both = compose(Self.address, [token], target: .address, lookups: [.wallet: .loading, .token: .loading])

        #expect(both.bestMatch == .loading(.wallet))
        #expect(both.defaultAction == .none)
        #expect(ids(both, .tokens) == ["token:1"])
        #expect(both.sections.first?.lookup == .token)

        let onlyToken = compose(Self.address, [], target: .address, lookups: [.token: .loading])
        #expect(onlyToken.bestMatch == .loading(.token))
        #expect(onlyToken.sections.isEmpty)
    }

    @Test
    func `check-failed and no-fallback - a failed check stays in its section and Return does nothing`() {
        let nothing = compose(Self.address, [], target: .address, lookups: [.wallet: .failed])

        #expect(nothing.bestMatch == nil)
        #expect(nothing.defaultAction == .none)
        #expect(nothing.sections.map(\.id) == [.wallets])
        #expect(nothing.sections.first?.lookup == .wallet)

        let token = addressed("token:1", kind: .token)
        let confirmed = compose(Self.address, [token], target: .address, matched: [.tokens: [token]], lookups: [.wallet: .failed])
        #expect(confirmed.bestMatch == .document(token))
        #expect(confirmed.defaultAction == .open(token.id))
    }

    @Test
    func `a page opens the best of its results or itself, and an app link opens in the app`() {
        let site = SearchDocument(
            id: SearchEntityID("site:https://example.org/"), kind: .site,
            fields: [.init("https://example.org/", kind: .identifier, matchPolicy: .exact)]
        )
        let query = UniversalSearchQuery("example.org", identifier: "https://example.org/")
        let composer = UniversalSearchComposer()
        let found = composer.compose(makeResults(query, [site]), target: .page)

        #expect(found.bestMatch == .document(site))
        #expect(composer.compose(makeResults(query, []), target: .page).defaultAction == .openLink)
        #expect(composer.compose(makeResults(.init("mtw://swap"), []), target: .appLink).bestMatch == .link)
    }

    // MARK: - Helpers

    private func compose(
        _ text: String,
        _ documents: [SearchDocument],
        target: UniversalSearchQueryTarget = .words,
        matched: [SearchSectionID: [SearchDocument]] = [:],
        lookups: [SearchLookup: SearchLookupState] = [:],
        origin: SearchSectionID? = nil,
        hasSecret: Bool = false
    ) -> UniversalSearchComposition {
        UniversalSearchComposer(addonSectionIDs: [Self.addonSection]).compose(
            makeResults(UniversalSearchQuery(text), documents, matched: matched, origin: origin),
            target: target,
            lookups: lookups,
            origin: origin,
            hasSecret: hasSecret
        )
    }

    private func makeResults(
        _ query: UniversalSearchQuery,
        _ documents: [SearchDocument],
        matched: [SearchSectionID: [SearchDocument]] = [:],
        origin: SearchSectionID? = nil
    ) -> UniversalSearchResultSnapshot {
        UniversalSearchResultSnapshot(
            query: query, hits: UniversalSearchEngine().search(query, in: documents, origin: origin), matchedDocuments: matched,
            corpusRevision: 1, rankingPolicyVersion: "test", generatedAt: Date()
        )
    }

    private func ids(_ composition: UniversalSearchComposition, _ sectionID: SearchSectionID) -> [String] {
        composition.sections.first { $0.id == sectionID }?.documents.map(\.id.rawValue) ?? []
    }

    private func document(
        _ id: String,
        kind: SearchEntityKind = .token,
        title: String,
        traits: SearchTraits = []
    ) -> SearchDocument {
        SearchDocument(
            id: SearchEntityID(id),
            kind: kind,
            addonSectionID: kind == .addonItem ? Self.addonSection : nil,
            fields: [.init(title, kind: .title)],
            signals: .init(traits: traits)
        )
    }

    private func addonItem(_ id: String, title: String, isFeatured: Bool = false) -> SearchDocument {
        document("addon:\(id)", kind: .addonItem, title: title, traits: isFeatured ? [.featured] : [])
    }

    private func asset(
        _ id: String,
        kind: SearchEntityKind = .token,
        name: String,
        symbol: String,
        traits: SearchTraits = []
    ) -> SearchDocument {
        SearchDocument(
            id: SearchEntityID(id),
            kind: kind,
            fields: [.init(name, kind: .title), .init(symbol, kind: .symbol)],
            asset: SearchAsset(names: [name], symbol: symbol),
            signals: .init(traits: traits)
        )
    }
}
