import Foundation
import Testing
import UniversalSearchCore

/// The names of the tests follow the scenarios of `docs/features/home/search-ranking.md`
@Suite("Universal Search ranking")
struct UniversalSearchRankingTests {
    private let engine = UniversalSearchEngine()
    private let now = Date(timeIntervalSince1970: 2_000_000_000)
    private let day: TimeInterval = 24 * 60 * 60

    // MARK: - Matching

    @Test
    func `cyrillic-name - a Latin name is found by its Cyrillic spelling`() {
        let toncoin = document("token:ton:native", title: "Toncoin")

        #expect(engine.search("тон", in: [toncoin], now: now).map(\.id) == [toncoin.id])
    }

    @Test(arguments: ["щука", "shchuka"])
    func `equal-spellings - both spellings of a word are equal, so the larger balance wins`(query: String) {
        for (cyrillicBalance, latinBalance) in [(10.0, 5.0), (5.0, 10.0)] {
            let cyrillic = document("token:a", title: "Щука", traits: [.held], balance: cyrillicBalance)
            let latin = document("token:b", title: "Shchuka", traits: [.held], balance: latinBalance)
            let expected = cyrillicBalance > latinBalance ? [cyrillic.id, latin.id] : [latin.id, cyrillic.id]

            #expect(engine.search(query, in: [cyrillic, latin], now: now).map(\.id) == expected)
        }
    }

    @Test
    func `tether-ticker - the tugrik sign in a ticker reads as a T`() {
        let tether = SearchDocument(
            id: SearchEntityID("token:usdt"), kind: .token,
            fields: [.init("Stable", kind: .title), .init("USD₮", kind: .symbol)]
        )
        let hit = engine.search("usdt", in: [tether], now: now).first

        #expect(hit?.match.kind == .exactPhrase)
        #expect(hit?.match.fieldKind == .symbol)
    }

    @Test
    func `one-word - one matching word of two lists the result`() {
        let gram = document("token:gram", title: "Gram")

        #expect(engine.search("курс грам", in: [gram], now: now).map(\.id) == [gram.id])
    }

    @Test
    func `question-words - the topic of a question is found and its common words find nothing`() {
        let toncoin = document("token:ton:native", title: "Toncoin")
        let unrelated = document("token:other", title: "What Is Love")

        #expect(engine.search("what is toncoin", in: [toncoin], now: now).map(\.id) == [toncoin.id])
        // `what is` is the beginning of no name here, and stop words alone admit nothing
        #expect(engine.search("is what toncoin", in: [unrelated], now: now).isEmpty)
    }

    // MARK: - Relevance

    @Test
    func `groups follow the strongest field from an exact identifier to a keyword`() {
        let documents = [
            SearchDocument(id: .init("token:1"), kind: .token, fields: [.init("eth", kind: .identifier, matchPolicy: .exact)]),
            document("token:2", title: "ETH"),
            document("token:3", title: "Ethereum Classic"),
            document("token:4", title: "Staked Ethereum"),
            document("token:5", title: "Tether"),
            SearchDocument(id: .init("token:6"), kind: .token, fields: [.init("Dollar", kind: .title), .init("eth", kind: .keyword)],
                           signals: .init(traits: [.held], baseCurrencyValue: 1_000_000)),
        ]

        #expect(engine.search("eth", in: documents.reversed(), now: now).map(\.id) == documents.map(\.id))
    }

    @Test
    func `words matched as words come before words matched in any way, and both before personal signals`() {
        let bothWords = document("token:a", title: "Gold Coin")
        let wordAndPart = document("token:b", title: "Gold Bitcoin", traits: [.held], balance: 1_000)
        let oneWord = document("token:c", title: "Gold", traits: [.held], balance: 1_000_000)

        #expect(engine.search("coin gold", in: [oneWord, wordAndPart, bothWords], now: now).map(\.id)
            == [bothWords.id, wordAndPart.id, oneWord.id])
    }

    @Test
    func `the matched field precedes the identifier only after trust`() {
        let byAlias = SearchDocument(id: .init("token:a"), kind: .token, fields: [.init("Gold", kind: .alias)])
        let byTitle = document("token:b", title: "Gold")
        let priced = SearchDocument(id: .init("token:c"), kind: .token, fields: [.init("Gold", kind: .alias)],
                                    signals: .init(traits: [.hasMarketData]))
        let popular = SearchDocument(id: .init("token:d"), kind: .token, fields: [.init("Gold", kind: .alias)],
                                     signals: .init(traits: [.held, .popular]))
        let heldPriced = SearchDocument(id: .init("token:e"), kind: .token, fields: [.init("Gold", kind: .title)],
                                        signals: .init(traits: [.held, .hasMarketData]))

        #expect(engine.search("gold", in: [byAlias, byTitle, priced, popular, heldPriced], now: now).map(\.id)
            == [popular, heldPriced, priced, byTitle, byAlias].map(\.id))
    }

    @Test
    func `the last tie follows code points of the source identifier, not UTF-16 or the kind prefix`() {
        // U+FF5E sorts before U+1F600 by code points and after it by UTF-16
        let documents = ["token:\u{FF5E}", "token:\u{1F600}"].map { document($0, title: "Gold") }
        let prefixed = [document("token:a", title: "Gold"), document("stock:B", title: "Gold")]

        #expect(engine.search("gold", in: documents.reversed(), now: now).map(\.id) == documents.map(\.id))
        #expect(engine.search("gold", in: prefixed, now: now).map(\.id.rawValue) == ["stock:B", "token:a"])
    }

    // MARK: - Token order

    @Test
    func `stablecoin-lookalike - trusted USDT follows the chains ahead of a held look-alike`() {
        let ethereum = token("token:ethereum:usdt", name: "Tether USD", symbol: "USDT", stablecoinPosition: 1)
        let ton = token("token:ton:usdt", name: "Tether USD", symbol: "USD₮", stablecoinPosition: 4)
        let lookalike = token("token:a:usdt", name: "USDT", symbol: "USDT", traits: [.held, .popular], balance: 1_000_000)

        #expect(engine.search("usdt", in: [lookalike, ton, ethereum], now: now).map(\.id)
            == [ethereum.id, ton.id, lookalike.id])
    }

    @Test
    func `stablecoin-lookalike - for us, trusted USDT and USDC precede other tokens that match equally`() {
        let usdc = token("token:ethereum:usdc", name: "Circle", symbol: "USDC", stablecoinPosition: 1)
        let usdt = token("token:solana:usdt", name: "Tether", symbol: "USDT", stablecoinPosition: 2)
        let other = token("token:a", name: "Stable", symbol: "USDX", traits: [.held], balance: 1_000)

        #expect(engine.search("us", in: [other, usdt, usdc], now: now).map(\.id) == [usdc.id, usdt.id, other.id])
    }

    @Test(arguments: [("ton", "Toncoin", "TON"), ("eth", "Ethereum", "ETH")])
    func `native-lookalike - the native coin precedes a held look-alike`(query: String, name: String, symbol: String) {
        let native = token("token:z:native", name: name, symbol: symbol, nativePosition: 0)
        let lookalike = token("token:a", name: name, symbol: symbol, traits: [.held, .popular], balance: 1_000_000)

        #expect(engine.search(query, in: [lookalike, native], now: now).map(\.id) == [native.id, lookalike.id])
    }

    @Test
    func `native-chain-order - native coins follow the chains whatever the user holds`() {
        let ethereum = token("token:ethereum:native", name: "Ethereum", symbol: "ETH", nativePosition: 0)
        let base = token("token:base:native", name: "Ethereum", symbol: "ETH", nativePosition: 1)
        let arbitrum = token("token:arbitrum:native", name: "Ethereum", symbol: "ETH", traits: [.held], balance: 1_000,
                             nativePosition: 2)

        #expect(engine.search("eth", in: [arbitrum, base, ethereum], now: now).map(\.id)
            == [ethereum.id, base.id, arbitrum.id])
    }

    @Test
    func `native-lookalike - for Base, the native coin labelled Base leads a name, a prefix and a substring`() {
        let native = SearchDocument(
            id: SearchEntityID("token:base:native"), kind: .token,
            fields: [.init("Ethereum", kind: .title), .init("ETH", kind: .symbol), .init("Base", kind: .alias)],
            signals: .init(nativePosition: 0)
        )
        let named = document("token:a", title: "Base", traits: [.held])
        let prefix = document("token:b", title: "Based", traits: [.held])
        let interior = document("token:c", title: "Coinbase", traits: [.held])

        #expect(engine.search("Base", in: [interior, prefix, named, native], now: now).map(\.id)
            == [native, named, prefix, interior].map(\.id))
    }

    @Test
    func `the native coin precedes a token whose match is of a stronger kind in the same group`() {
        // Both are in the group of words: the beginning of `Gold` and the whole word `Gol`
        let native = token("token:native", name: "The Gold Rush", symbol: "RUSH", nativePosition: 0)
        let exactWord = document("token:word", title: "My Gol")

        #expect(engine.search("gol", in: [exactWord, native], now: now).map(\.id) == [native.id, exactWord.id])
    }

    // MARK: - Result order

    @Test
    func `equally matched results follow the order of their types`() {
        let types: [(String, SearchEntityKind, SearchTraits)] = [
            ("external-wallet", .wallet, [.external, .viewOnly]),
            ("connected-app", .application, [.connected]),
            ("held-token", .token, [.held, .hasMarketData]),
            ("tracked-token", .token, [.tracked]),
            ("collectible", .collectible, []),
            ("collection", .collection, []),
            ("own-wallet", .wallet, []),
            ("view-wallet", .wallet, [.viewOnly]),
            ("chat", .agentChat, []),
            ("action", .walletAction, []),
            ("setting", .setting, []),
            ("recent-token", .token, []),
            ("popular-token", .stock, [.popular]),
            ("catalogue-app", .application, []),
            ("site", .site, []),
            ("web-search", .webSearchHistory, []),
            ("other-token", .token, [.hasMarketData]),
            ("held-market", .futuresMarket, [.held]),
            ("market", .futuresMarket, []),
            ("held-unpriced-token", .token, [.held]),
            ("unpriced-token", .token, []),
        ]
        let documents = types.map { id, kind, traits in
            document("x:\(id)", kind: kind, title: "Wallet", traits: traits)
        }
        let selections = [SearchEntityID("x:recent-token"): SearchInteractionSignal(selectedAt: [now])]

        #expect(engine.search("wallet", in: documents.reversed(), selections: selections, now: now).map(\.id) == documents.map(\.id))
    }

    @Test
    func `a token takes the highest priority it qualifies for`() {
        let held = document("token:held", title: "Gold", traits: [.held, .tracked, .popular])
        let collectible = document("collectible:gold", kind: .collectible, title: "Gold")

        #expect(engine.search("gold", in: [collectible, held], now: now).first?.id == held.id)
    }

    @Test
    func `unpriced-copy - an airdrop without a price follows the popular token it copies`() {
        let popular = token("token:z:dogs", name: "Dogs", symbol: "DOGS", traits: [.popular])
        let airdrop = token("token:a:dogs", name: "Dogs", symbol: "DOGS", traits: [.held])

        #expect(engine.search("dogs", in: [airdrop, popular], now: now).map(\.id) == [popular.id, airdrop.id])
    }

    @Test
    func `a held token without a price keeps the type that its popularity, Settings or a recent selection gives`() {
        let collectible = document("collectible:gold", kind: .collectible, title: "Gold")
        for traits: SearchTraits in [[.held, .popular], [.held, .tracked]] {
            let held = document("token:held", title: "Gold", traits: traits)
            #expect(engine.search("gold", in: [collectible, held], now: now).first?.id == held.id)
        }

        let opened = document("token:opened", title: "Gold", traits: [.held])
        let popular = document("token:popular", title: "Gold", traits: [.popular])
        let setting = document("setting:gold", kind: .setting, title: "Gold")
        let results = engine.search("gold", in: [popular, opened, setting], selections: selections([opened: [now]]), now: now)
        #expect(results.map(\.id) == [setting, opened, popular].map(\.id))
    }

    @Test
    func `setting-prefix - from Home, a setting precedes a catalogue app and a popular token`() {
        let setting = document("setting:appearance", kind: .setting, title: "Appearance")
        let app = document("application:a.example", kind: .application, title: "Appearance")
        let token = document("token:a", title: "Appearance", traits: [.popular])

        #expect(engine.search("appe", in: [app, token, setting], now: now).first?.id == setting.id)
    }

    @Test
    func `personal-before-setting - a connected app and a held token precede a setting`() {
        let setting = document("setting:appearance", kind: .setting, title: "Appearance")
        let app = document("application:a.example", kind: .application, title: "Appearance", traits: [.connected])
        let token = document("token:a", title: "Appearance", traits: [.held, .hasMarketData])

        #expect(engine.search("appe", in: [setting, app], now: now).first?.id == app.id)
        #expect(engine.search("appe", in: [setting, token], now: now).first?.id == token.id)
    }

    @Test
    func `recent-chat-priority - a chat precedes actions, settings and popular tokens`() {
        let chat = document("agent-chat:1", kind: .agentChat, title: "Send")
        let action = document("action:send", kind: .walletAction, title: "Send")
        let setting = document("setting:send", kind: .setting, title: "Send")
        let token = document("token:send", title: "Send", traits: [.popular])

        #expect(engine.search("send", in: [action, setting, token, chat], now: now).first?.id == chat.id)
    }

    @Test
    func `recent-token-priority - a token opened from search precedes an unopened popular one`() {
        let opened = document("token:z", title: "Gold")
        let popular = document("token:a", title: "Gold", traits: [.popular])

        let results = engine.search("gold", in: [popular, opened], selections: selections([opened: [now]]), now: now)
        #expect(results.map(\.id) == [opened.id, popular.id])
    }

    @Test
    func `selection-history - more selections first, then the latest one`() {
        let (a, b, c) = (document("token:a", title: "Gold"), document("token:b", title: "Gold"), document("token:c", title: "Gold"))
        let selections = selections([a: [now - 3 * day, now], b: [now - 2 * day, now - day], c: [now]])

        #expect(engine.search("gold", in: [c, b, a], selections: selections, now: now).map(\.id) == [a.id, b.id, c.id])
    }

    @Test
    func `selections are counted in full`() {
        let (often, lessOften) = (document("token:z", title: "Gold"), document("token:a", title: "Gold"))
        let selections = selections([often: .init(repeating: now - day, count: 150), lessOften: .init(repeating: now, count: 120)])

        #expect(engine.search("gold", in: [lessOften, often], selections: selections, now: now).map(\.id) == [often.id, lessOften.id])
    }

    @Test
    func `selection-expiry - exactly 30 days after its last selection a token loses its history`() {
        let popular = document("token:popular", title: "Gold", traits: [.popular])
        func firstResult(age: TimeInterval) -> SearchEntityID? {
            let opened = document("token:a", title: "Gold")
            return engine.search("gold", in: [popular, opened], selections: selections([opened: [now - age]]), now: now).first?.id
        }

        #expect(firstResult(age: 30 * day - 1) == SearchEntityID("token:a"))
        #expect(firstResult(age: 30 * day) == popular.id)
    }

    @Test
    func `only selections younger than 30 days are counted`() {
        let (old, recent) = (document("token:a", title: "Gold"), document("token:b", title: "Gold"))
        let selections = selections([old: [now - 40 * day, now - 35 * day, now - day], recent: [now - 3 * day, now - 2 * day]])

        #expect(engine.search("gold", in: [old, recent], selections: selections, now: now).map(\.id) == [recent.id, old.id])
    }

    @Test
    func `exact-amat - an exact ticker precedes a weaker match of another issuer`() {
        let applied = token("token:amat", name: "Applied Materials", symbol: "AMAT")
        let apple = token("token:aapl", name: "Apple Amateur Fund", symbol: "AAPL", traits: [.popular, .held], balance: 100)

        #expect(engine.search("AMAT", in: [apple, applied], now: now).first?.id == applied.id)
    }

    // MARK: - Origin

    @Test
    func `the origin breaks a tie after the kind of the match and before the type`() {
        let app = document("application:a.example", kind: .application, title: "Appearance")
        let setting = document("setting:appearance", kind: .setting, title: "Appearance")
        let guide = document("application:guide.example", kind: .application, title: "Appearance Guide")

        #expect(engine.search("appe", in: [setting, app], origin: .apps, now: now).first?.id == app.id)
        #expect(engine.search("appe", in: [setting, app], now: now).first?.id == setting.id)
        #expect(engine.search("Appearance", in: [setting, guide], origin: .apps, now: now).first?.id == setting.id)
    }

    @Test
    func `deduplicates stable entity identities deterministically`() {
        let weak = document("token:gram", title: "My Gram Token")
        let strong = document("token:gram", title: "Gram")
        let other = document("token:other", title: "Gram")

        let results = engine.search("gram", in: [weak, other, strong], now: now)

        #expect(results.count == 2)
        #expect(results.first?.id == strong.id)
        #expect(results.first?.match.kind == .exactPhrase)
    }

    private func selections(_ moments: [SearchDocument: [Date]]) -> [SearchEntityID: SearchInteractionSignal] {
        moments.reduce(into: [:]) { $0[$1.key.id] = SearchInteractionSignal(selectedAt: $1.value) }
    }

    private func document(
        _ id: String,
        kind: SearchEntityKind = .token,
        title: String,
        traits: SearchTraits = [],
        balance: Double? = nil
    ) -> SearchDocument {
        SearchDocument(
            id: SearchEntityID(id),
            kind: kind,
            fields: [.init(title, kind: .title)],
            signals: .init(traits: traits, baseCurrencyValue: balance)
        )
    }

    private func token(
        _ id: String,
        name: String,
        symbol: String,
        traits: SearchTraits = [],
        balance: Double? = nil,
        stablecoinPosition: Int? = nil,
        nativePosition: Int? = nil
    ) -> SearchDocument {
        SearchDocument(
            id: SearchEntityID(id),
            kind: .token,
            fields: [.init(name, kind: .title), .init(symbol, kind: .symbol)],
            signals: .init(
                traits: traits, baseCurrencyValue: balance,
                stablecoinPosition: stablecoinPosition, nativePosition: nativePosition
            )
        )
    }
}
