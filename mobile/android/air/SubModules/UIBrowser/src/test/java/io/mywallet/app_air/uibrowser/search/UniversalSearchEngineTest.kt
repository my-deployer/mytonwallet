package io.mywallet.app_air.uibrowser.search

import io.mywallet.app_air.walletcore.models.MExploreHistory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The matching and the order that `docs/features/home/search-ranking.md` sets for every client */
class UniversalSearchEngineTest {
    private val now = 1_800_000_000_000L
    private val day = 24L * 60 * 60 * 1000

    private fun document(
        id: String,
        kind: SearchEntityKind,
        vararg fields: Pair<SearchFieldKind, String>,
        signals: SearchSignals = SearchSignals()
    ) = SearchDocument(id, kind, fields.map { SearchField(it.second, it.first) }, signals)

    private fun token(
        id: String,
        name: String,
        symbol: String = "",
        vararg traits: SearchTrait,
        value: Double = 0.0,
        stablecoinChainOrder: Int? = null,
        nativeCoinChainOrder: Int? = null
    ) = document(
        id,
        SearchEntityKind.TOKEN,
        SearchFieldKind.TITLE to name,
        SearchFieldKind.SYMBOL to symbol,
        signals = SearchSignals(
            traits.toSet(),
            value,
            stablecoinChainOrder,
            nativeCoinChainOrder
        )
    )

    private fun titled(
        id: String,
        kind: SearchEntityKind,
        title: String,
        vararg traits: SearchTrait
    ) = document(
        id,
        kind,
        SearchFieldKind.TITLE to title,
        signals = SearchSignals(traits.toSet())
    )

    private fun search(
        query: String,
        vararg documents: SearchDocument,
        origin: SearchSectionKind? = null,
        selections: SearchSelections = SearchSelections()
    ): List<String> = UniversalSearchEngine.search(
        UniversalSearchQuery(query),
        documents.map { IndexedSearchDocument(it) },
        SearchRankingContext(origin, selections.summaries(now))
    ).map { it.document.id }

    private fun finds(query: String, document: SearchDocument) =
        search(query, document).isNotEmpty()

    @Test
    fun `a word finds a Cyrillic or a Latin name by either spelling`() {
        assertTrue(finds("тон", token("ton", "Toncoin")))
        assertTrue(finds("майкрософт", token("msft", "Maykrosoft")))
        assertTrue(finds("shchuka", token("pike", "Щука")))
        assertTrue(finds("щука", token("pike", "Shchuka")))
        assertTrue(finds("фраг", titled("fragment", SearchEntityKind.APPLICATION, "Fragment")))
    }

    @Test
    fun `both spellings of a name are equally strong`() {
        for (query in listOf("щука", "shchuka")) {
            for (richest in listOf("cyrillic", "latin")) {
                val order = search(
                    query,
                    token("cyrillic", "Щука", value = if (richest == "cyrillic") 2.0 else 1.0),
                    token("latin", "Shchuka", value = if (richest == "latin") 2.0 else 1.0)
                )
                assertEquals("$query, $richest", richest, order.first())
            }
        }
    }

    @Test
    fun `case, width, accents and the tugrik sign make no difference`() {
        assertTrue(finds("usdt", token("usdt", "", "USD₮")))
        assertTrue(finds("tèthér", token("usdt", "Tether")))
        assertTrue(finds("ＴＥＴＨＥＲ", token("usdt", "tether")))
        // `й` decomposes into `и` and a mark, which is dropped only once the word is spelled in Latin
        assertTrue(finds("\u0438\u0306od", token("yod", "Yod")))
    }

    @Test
    fun `a word matches by its beginning, by a part of two letters or with one edit`() {
        assertTrue(finds("bitcon", token("btc", "Bitcoin")))
        assertFalse(finds("bitocin", token("btc", "Bitcoin")))
        assertTrue(finds("tc", token("btc", "Bitcoin")))
        assertFalse(finds("t", token("btc", "Bitcoin")))
        assertFalse(finds("btx", token("btc", "BTC")))
    }

    @Test
    fun `an exact match does not hide a match with one edit`() {
        assertEquals(
            listOf("xallet", "wallet"),
            search("xallet", token("wallet", "Wallet"), token("xallet", "Xallet Tools"))
        )
    }

    @Test
    fun `one meaningful word of several finds a result, a stop word does not`() {
        assertTrue(finds("курс грам", token("gram", "Gram")))
        assertTrue(finds("what is toncoin", token("ton", "Toncoin")))
        assertFalse(finds("what is toncoin", token("isis", "What Is")))
        assertTrue(finds("is", token("isis", "What Is")))
    }

    @Test
    fun `only a space between words makes a query multiword`() {
        assertTrue(UniversalSearchQuery("foo bar").isMultiword)
        assertFalse(UniversalSearchQuery("foo-bar").isMultiword)
        assertFalse(UniversalSearchQuery("foo !").isMultiword)
        assertFalse(UniversalSearchQuery("!!!").isMultiword)
    }

    @Test
    fun `nobody is asked about a text without words or an identifier`() {
        assertTrue(UniversalSearchQuery("btc").hasSearchableWords)
        assertTrue(UniversalSearchQuery("btc !").hasSearchableWords)
        assertFalse(UniversalSearchQuery("!!!").hasSearchableWords)
        assertFalse(UniversalSearchQuery("🔥").hasSearchableWords)
        assertTrue(UniversalSearchQuery("a".repeat(23)).hasSearchableWords)
        assertFalse(UniversalSearchQuery("a".repeat(24)).hasSearchableWords)
    }

    @Test
    fun `a long text finds only identifiers and the beginning of a saved wallet's name`() {
        val name = "SavingsForTheTripAroundTheWorld"
        val address = "UQDuGgqZU7_AEgiOwEe-abozIefuoairTWLOyd7c_f8Gh27a"
        val prefix = name.take(24)

        assertTrue(finds(prefix, titled("wallet", SearchEntityKind.WALLET, name)))
        assertFalse(finds(name.drop(3), titled("wallet", SearchEntityKind.WALLET, name)))
        assertFalse(finds(prefix, token("token", name)))
        assertTrue(
            finds(
                address,
                document("wallet", SearchEntityKind.WALLET, SearchFieldKind.ADDRESS to address)
            )
        )
        assertFalse(
            finds(
                address,
                document(
                    "nft",
                    SearchEntityKind.COLLECTIBLE,
                    SearchFieldKind.DESCRIPTION to address
                )
            )
        )
    }

    @Test
    fun `an address finds only the results that hold it as it is spelled there`() {
        val address = "UQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_p0p"
        val wallet =
            document("wallet", SearchEntityKind.WALLET, SearchFieldKind.ADDRESS to address)
        fun group(text: String, addresses: Set<String>) = UniversalSearchEngine.search(
            UniversalSearchQuery(text, addresses),
            listOf(IndexedSearchDocument(wallet))
        ).singleOrNull()?.match?.group

        val raw = "0:b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe"
        assertEquals(SearchRelevanceGroup.EXACT_IDENTIFIER, group(raw, setOf(raw, address)))

        val typo = address.dropLast(1) + "P"
        assertEquals(null, group(typo, setOf(typo)))
    }

    @Test
    fun `an address in another case is another account where the case matters`() {
        listOf(
            "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
            "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
            "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa"
        ).forEach { address ->
            for (kind in listOf(SearchEntityKind.WALLET, SearchEntityKind.TOKEN)) {
                val document = document("id", kind, SearchFieldKind.ADDRESS to address)
                fun group(text: String) = UniversalSearchEngine.search(
                    UniversalSearchQuery(text, setOf(text)),
                    listOf(IndexedSearchDocument(document))
                ).singleOrNull()?.match?.group

                assertEquals(SearchRelevanceGroup.EXACT_IDENTIFIER, group(address))
                assertEquals(null, group(address.swapCase()))
            }
        }
    }

    private fun String.swapCase() =
        map { if (it.isUpperCase()) it.lowercaseChar() else it.uppercaseChar() }.joinToString("")

    @Test
    fun `a part of an address finds a saved wallet from four characters`() {
        val wallet = SearchDocument(
            "wallet",
            SearchEntityKind.WALLET,
            listOf(
                SearchField(
                    "0x52908400098527886E0F7030069857D2E4169EE7",
                    SearchFieldKind.ADDRESS,
                    minFragmentLength = 4
                )
            )
        )
        assertTrue(finds("8527", wallet))
        assertFalse(finds("852", wallet))
        assertFalse(
            finds(
                "8527",
                document("token", SearchEntityKind.TOKEN, SearchFieldKind.ADDRESS to "0x8527")
            )
        )
    }

    @Test
    fun `the strength of the match comes before everything else`() {
        val held = arrayOf(SearchTrait.HELD, SearchTrait.HAS_MARKET_PRICE)
        val documents = arrayOf(
            document("keyword", SearchEntityKind.TOKEN, SearchFieldKind.KEYWORD to "main"),
            token("part", "Domain", "", *held, value = 9.0),
            token("word", "The Main", "", *held, value = 8.0),
            token("beginning", "Mainframe", "", *held, value = 7.0),
            token("name", "Main"),
            document("identifier", SearchEntityKind.WALLET, SearchFieldKind.DOMAIN to "main")
        )
        assertEquals(
            listOf("identifier", "name", "beginning", "word", "part", "keyword"),
            search("main", *documents)
        )
    }

    @Test
    fun `words matched from their beginning count before words matched in any way`() {
        assertEquals(
            listOf("both", "one-and-part", "one"),
            search(
                "gold bar",
                token("one", "Great Gold", "", SearchTrait.POPULAR),
                token("one-and-part", "Great Gold Crowbar"),
                token("both", "Great Bars of Gold")
            )
        )
    }

    @Test
    fun `trusted stablecoins lead look-alikes in the order of their chains`() {
        val documents = arrayOf(
            token("lookalike", "Tether", "USDT", SearchTrait.HELD, value = 1000.0),
            token("second", "Tether", "USDT", stablecoinChainOrder = 5),
            token("first", "Tether", "USDT", stablecoinChainOrder = 1)
        )
        assertEquals(listOf("first", "second", "lookalike"), search("usdt", *documents))

        assertEquals(
            listOf("usdc", "usdt", "other"),
            search(
                "us",
                token("other", "Us", "USX", SearchTrait.HELD, value = 1000.0).copy(
                    fields = listOf(SearchField("USX", SearchFieldKind.SYMBOL))
                ),
                token("usdt", "", "USDT", stablecoinChainOrder = 3),
                token("usdc", "", "USDC", stablecoinChainOrder = 2)
            )
        )
    }

    @Test
    fun `a native coin leads equally strong look-alikes`() {
        assertEquals(
            listOf("native", "lookalike"),
            search(
                "ton",
                token("lookalike", "TON", "TON", SearchTrait.HELD, value = 1000.0),
                token("native", "Toncoin", "TON", nativeCoinChainOrder = 0)
            )
        )
        assertEquals(
            listOf("native", "name", "prefix", "inside"),
            search(
                "Base",
                token("inside", "Database", "", SearchTrait.HELD, value = 3.0),
                token("prefix", "Based", "", SearchTrait.HELD, value = 2.0),
                token("name", "Base", "", SearchTrait.HELD, value = 1.0),
                token("native", "Base", "ETH", nativeCoinChainOrder = 0)
            )
        )
    }

    @Test
    fun `a stablecoin is preferred for its own name, not for its label, chain or keywords`() {
        val other = token("other", "Avalanche Bank", "AVB", SearchTrait.POPULAR)
        fun stablecoin(kind: SearchFieldKind, isAssetName: Boolean = false) =
            token("usdt", "Tether USD", "USDT", stablecoinChainOrder = 1).let {
                it.copy(
                    fields = it.fields + SearchField(
                        "Avalanche Dollar",
                        kind,
                        isAssetName = isAssetName
                    )
                )
            }

        assertEquals(
            listOf("other", "usdt"),
            search("avalanche", other, stablecoin(SearchFieldKind.ALIAS))
        )
        assertEquals(
            listOf("other", "usdt"),
            search("avalanche", other, stablecoin(SearchFieldKind.KEYWORD))
        )
        assertEquals(
            listOf("usdt", "other"),
            search("avalanche", other, stablecoin(SearchFieldKind.ALIAS, isAssetName = true))
        )
    }

    @Test
    fun `native coins of one name follow the order of their chains, whichever is held`() {
        assertEquals(
            listOf("ethereum:native", "base:native", "arbitrum:native"),
            search(
                "eth",
                token(
                    "arbitrum:native",
                    "Ethereum",
                    "ETH",
                    SearchTrait.HELD,
                    value = 1000.0,
                    nativeCoinChainOrder = 5
                ),
                token("base:native", "Ethereum", "ETH", nativeCoinChainOrder = 4),
                token("ethereum:native", "Ethereum", "ETH", nativeCoinChainOrder = 1)
            )
        )
    }

    @Test
    fun `equal matches follow the order of their types`() {
        val name = "Main"
        val documents = listOf(
            titled("external", SearchEntityKind.EXTERNAL_WALLET, name),
            titled("connected", SearchEntityKind.APPLICATION, name, SearchTrait.CONNECTED),
            // The same type, by trust
            token("held popular", name, "", SearchTrait.HELD, SearchTrait.POPULAR),
            token("held", name, "", SearchTrait.HELD, SearchTrait.HAS_MARKET_PRICE),
            token("held tracked", name, "", SearchTrait.HELD, SearchTrait.TRACKED),
            token("tracked", name, "", SearchTrait.TRACKED, SearchTrait.POPULAR),
            titled("nft", SearchEntityKind.COLLECTIBLE, name),
            titled("collection", SearchEntityKind.COLLECTION, name),
            titled("own", SearchEntityKind.WALLET, name),
            titled("view", SearchEntityKind.WALLET, name, SearchTrait.VIEW_ONLY),
            titled("chat", SearchEntityKind.CHAT, name),
            titled("action", SearchEntityKind.ACTION, name),
            titled("setting", SearchEntityKind.SETTING, name),
            token("opened", name, "", SearchTrait.HELD),
            token("popular", name, "", SearchTrait.POPULAR),
            titled("app", SearchEntityKind.APPLICATION, name),
            titled("site", SearchEntityKind.SITE, name),
            titled("search", SearchEntityKind.RECENT_SEARCH, name),
            token("other", name, "", SearchTrait.HAS_MARKET_PRICE),
            titled("position", SearchEntityKind.FUTURES_MARKET, name, SearchTrait.HELD),
            titled("market", SearchEntityKind.FUTURES_MARKET, name),
            token("sent", name, "", SearchTrait.HELD),
            token("unpriced", name)
        )
        val selections = SearchSelections().withSelection("token:opened", now)

        assertEquals(
            documents.map { it.id },
            search("main", *documents.shuffled().toTypedArray(), selections = selections)
        )
    }

    @Test
    fun `the origin breaks a tie of equal matches and never a stronger one`() {
        val setting = titled("appearance", SearchEntityKind.SETTING, "Appearance")
        val guide = titled("guide", SearchEntityKind.APPLICATION, "Appearance Guide")

        assertEquals("guide", search("appe", setting, guide, origin = SearchSectionKind.APPS)[0])
        assertEquals("appearance", search("appe", setting, guide)[0])
        assertEquals(
            "appearance",
            search("Appearance", setting, guide, origin = SearchSectionKind.APPS)[0]
        )
    }

    @Test
    fun `selections rank equal tokens by their number and then by the latest`() {
        val selections = SearchSelections()
            .withSelection("token:b", now - 2 * day)
            .withSelection("token:b", now - day)
            .withSelection("token:a", now - day)
            .withSelection("token:a", now)
            .withSelection("token:c", now)

        assertEquals(
            listOf("a", "b", "c"),
            search(
                "main",
                token("c", "Main"),
                token("b", "Main"),
                token("a", "Main"),
                selections = selections
            )
        )
    }

    @Test
    fun `a selection counts for less than thirty days`() {
        val opened = token("opened", "Main")
        val popular = token("popular", "Main", "", SearchTrait.POPULAR)
        fun first(selectedAt: Long) = search(
            "main",
            opened,
            popular,
            selections = SearchSelections(mapOf("token:opened" to listOf(selectedAt)))
        ).first()

        assertEquals("opened", first(now - 30 * day + 1))
        assertEquals("popular", first(now - 30 * day))
    }

    @Test
    fun `only the hundred results selected last keep their history`() {
        var selections = SearchSelections().withSelection("token:opened", now - 1000)
        repeat(99) { selections = selections.withSelection("token:$it", now - 999 + it) }
        assertTrue("token:opened" in selections.summaries(now))

        selections = selections.withSelection("token:99", now)
        assertFalse("token:opened" in selections.summaries(now))

        // The smaller identifier stays among results selected at one time
        val tied = SearchSelections((0..99).associate { "site:$it" to listOf(now) })
            .withSelection("token:!", now)
        assertTrue("token:!" in tied.summaries(now))
        assertFalse("site:99" in tied.summaries(now))
    }

    @Test
    fun `cleared searches leave no selections of their own`() {
        val selections = SearchSelections()
            .withSelection("recent-search:my query", now)
            .withSelection("token:btc", now)
            .without(SearchEntityKind.RECENT_SEARCH)

        assertEquals(setOf("token:btc"), selections.timesByKey.keys)
    }

    @Test
    fun `the last tie goes by code points`() {
        // In UTF-16 a surrogate pair goes before U+FF01
        assertEquals(
            listOf("a", "\uFF01", "\uD83D\uDE00"),
            search(
                "main",
                token("\uD83D\uDE00", "Main"),
                token("\uFF01", "Main"),
                token("a", "Main")
            )
        )
    }

    @Test
    fun `an app is one result whichever of its links the wallet has connected`() {
        val connected = app("https://www.example.org", "Example")
        val catalogue = app("https://example.org/", "Example")
        val document = SearchDocuments.apps(listOf(catalogue), listOf(connected)).single()

        assertEquals("example.org", document.id)
        assertEquals(setOf(SearchTrait.CONNECTED), document.signals.traits)
        assertEquals(SearchTarget.Dapp(catalogue), document.payload)

        // The exact page keeps the link that was typed, whose spelling makes no other page
        val page = "https://www.Example.org:443"
        assertEquals("https://www.example.org/", SearchLinks.pageId(page))
        assertEquals(
            SearchTarget.Dapp(catalogue, page),
            SearchDocuments.apps(listOf(catalogue), listOf(connected), page).single().payload
        )
    }

    @Test
    fun `Telegram mini apps differ by their bots`() {
        val apps = listOf(
            app("https://t.me/FirstBot/app", "First"),
            app("https://telegram.me/second_bot", "Second")
        )
        assertEquals(
            listOf("t.me/firstbot", "t.me/second_bot"),
            SearchDocuments.apps(apps, emptyList()).map { it.id }
        )
    }

    @Test
    fun `a visited page is found by its own title, its app's name and its host`() {
        fun site(title: String, name: String?) = SearchDocuments.site(
            MExploreHistory.VisitedSite("", title, "https://example.org/a", 0),
            name
        )
        val page = site("Quarterly report", "Example")
        assertTrue(finds("quarterly", page))
        assertTrue(finds("example", page))
        assertEquals("Quarterly report", (page.payload as SearchTarget.Site).site.title)

        val untitled = site(" ", "example.org")
        assertTrue(finds("example.org", untitled))
        assertEquals("example.org", (untitled.payload as SearchTarget.Site).site.title)
    }

    @Test
    fun `an app of another page is no result of a page`() {
        val apps = listOf(app("https://example.org/first", "Example"))
        assertTrue(
            SearchDocuments.apps(apps, emptyList(), "https://example.org/second").isEmpty()
        )
    }

    private fun app(url: String, name: String) = io.mywallet.app_air.walletcore.moshi.ApiDapp(
        url = url,
        name = name,
        manifestUrl = null,
        connectedAt = null
    )
}
