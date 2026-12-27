package io.mywallet.app_air.uibrowser.search

import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.MTokenBalance
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import java.math.BigInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The best match and the sections of `docs/features/home/search-ranking.md` */
class SearchBestMatchTest {
    private val heldAndPriced = setOf(SearchTrait.HELD, SearchTrait.HAS_MARKET_PRICE)

    private fun token(
        id: String,
        name: String,
        symbol: String,
        traits: Set<SearchTrait> = emptySet(),
        stablecoinChainOrder: Int? = null,
        nativeCoinChainOrder: Int? = null
    ) = SearchDocument(
        id = id,
        kind = SearchEntityKind.TOKEN,
        fields = listOf(
            SearchField(name, SearchFieldKind.TITLE),
            SearchField(symbol, SearchFieldKind.SYMBOL)
        ),
        signals = SearchSignals(
            traits,
            stablecoinChainOrder = stablecoinChainOrder,
            nativeCoinChainOrder = nativeCoinChainOrder
        ),
        payload = SearchTarget.Token(MTokenBalance(id, BigInteger.ZERO, null, null, null))
    )

    private fun SearchDocument.with(kind: SearchFieldKind, vararg values: String) =
        copy(fields = fields + values.map { SearchField(it, kind) })

    private fun market(symbol: String, name: String) = SearchDocuments.futuresMarket(
        "account",
        MApiPerpsListedAsset(
            id = symbol,
            index = 0,
            name = symbol,
            chain = "arbitrum",
            provider = "hyperliquid",
            symbol = symbol,
            displayName = name
        ),
        isHeld = false
    )

    private fun external(address: String, domain: String? = null) = SearchDocument(
        id = "ton:$address",
        kind = SearchEntityKind.EXTERNAL_WALLET,
        fields = listOfNotNull(
            SearchField(address, SearchFieldKind.ADDRESS),
            domain?.let { SearchField(it, SearchFieldKind.DOMAIN) }
        ),
        payload = SearchTarget.Website(SearchWebsite(address, address))
    )

    private fun layout(
        query: String,
        vararg documents: SearchDocument,
        intent: SearchIntent = SearchIntent.Words,
        orderedRows: Map<SearchSectionKind, List<SearchRow>> = emptyMap(),
        origin: SearchSectionKind? = null,
        selected: Set<String> = emptySet(),
        addresses: Set<String>? = null,
        loading: Set<SearchSectionKind> = emptySet(),
        failed: Set<SearchSectionKind> = emptySet()
    ): SearchLayout {
        val searchQuery = UniversalSearchQuery(query, addresses)
        val hits = UniversalSearchEngine.search(
            searchQuery,
            documents.map { IndexedSearchDocument(it) },
            SearchRankingContext(
                origin,
                selected.associateWith { SearchSelections.Summary(1, 0) }
            )
        )
        return SearchLayoutBuilder.build(
            searchQuery,
            intent,
            hits,
            orderedRows,
            origin,
            loading,
            failed
        )
    }

    private fun SearchLayout.keys(kind: SearchSectionKind) =
        sections.firstOrNull { it.kind == kind }?.rows.orEmpty().map { it.key }

    @Test
    fun `a leading market gives the best match only to a token of the same asset`() {
        val bitcoin = market("BTC", "Bitcoin")
        val wrapped = token("wbtc", "Wrapped BTC", "WBTC")
        val btc = token("cbbtc", "Coinbase BTC", "BTC", setOf(SearchTrait.HAS_MARKET_PRICE))

        val withoutToken = layout("btc", bitcoin, wrapped)
        assertEquals("futures:BTC", withoutToken.bestMatch?.key)
        assertEquals(listOf("token:wbtc"), withoutToken.keys(SearchSectionKind.TOKENS))

        val withToken = layout("btc", bitcoin, wrapped, btc, origin = SearchSectionKind.FUTURES)
        assertEquals("token:cbbtc", withToken.bestMatch?.key)
        // The section the search was opened over comes first
        assertEquals(
            listOf(SearchSectionKind.FUTURES, SearchSectionKind.TOKENS),
            withToken.sections.map { it.kind }
        )
    }

    @Test
    fun `an airdrop goes after the market of its name and the tokens that are worth something`() {
        val bitcoin = market("BTC", "Bitcoin")
        val airdrop = token("airdrop", "Bitcoin", "BTC", setOf(SearchTrait.HELD))

        val found = layout("btc", airdrop, bitcoin)
        assertEquals("futures:BTC", found.bestMatch?.key)
        assertEquals(listOf("token:airdrop"), found.keys(SearchSectionKind.TOKENS))

        // The screen of the search prefers its section, but not such a token
        val fromTokens = layout("btc", airdrop, bitcoin, origin = SearchSectionKind.TOKENS)
        assertEquals("futures:BTC", fromTokens.bestMatch?.key)
        assertEquals(SearchSectionKind.TOKENS, fromTokens.sections.first().kind)

        // The user has chosen it
        listOf(
            layout("btc", airdrop, bitcoin, selected = setOf("token:airdrop")),
            layout(
                "btc",
                token("airdrop", "Bitcoin", "BTC", setOf(SearchTrait.HELD, SearchTrait.TRACKED)),
                bitcoin
            )
        ).forEach { assertEquals("token:airdrop", it.bestMatch?.key) }

        val dogs = layout(
            "dogs",
            token("unknown", "Dogs", "DOGS"),
            token("sent", "Dogs", "DOGS", setOf(SearchTrait.HELD)),
            token("popular", "Dogs", "DOGS", setOf(SearchTrait.POPULAR)),
            token("priced", "Dogs", "DOGS", setOf(SearchTrait.HAS_MARKET_PRICE))
        )
        assertEquals("token:popular", dogs.bestMatch?.key)
        assertEquals(
            listOf("token:priced", "token:sent", "token:unknown"),
            dogs.keys(SearchSectionKind.TOKENS)
        )
    }

    @Test
    fun `the name of a chain finds its coin before the stablecoins on it`() {
        val sol = token("sol", "Solana", "SOL", nativeCoinChainOrder = 2)
            .with(SearchFieldKind.ALIAS, "Solana", "solana")
        val usdc = token("usdc", "USD Coin", "USDC", stablecoinChainOrder = 2)
            .with(SearchFieldKind.ALIAS, "Solana").with(SearchFieldKind.KEYWORD, "solana")
        assertEquals("token:sol", layout("solana", usdc, sol).bestMatch?.key)

        val gram = token("gram", "Gram", "GRAM", nativeCoinChainOrder = 5)
            .with(SearchFieldKind.ALIAS, "TON", "ton")
        val usdt = token("usdt", "Tether USD", "USD₮", stablecoinChainOrder = 5)
            .with(SearchFieldKind.ALIAS, "TON").with(SearchFieldKind.KEYWORD, "ton")
        assertEquals("token:gram", layout("ton", usdt, gram).bestMatch?.key)
        assertEquals("token:usdt", layout("usdt", usdt, gram).bestMatch?.key)
    }

    @Test
    fun `the token of a market is found by any of its names, but not by their common issuer`() {
        val apple = market("AAPL", "Apple").let {
            it.copy(fields = it.fields + SearchField("xStocks", SearchFieldKind.ALIAS))
        }
        fun stock(id: String, name: String) =
            token(id, name, "$id-x", setOf(SearchTrait.HAS_MARKET_PRICE))
                .with(SearchFieldKind.ALIAS, "xStocks")

        assertEquals(
            "token:apple",
            layout("apple", apple, stock("apple", "Apple")).bestMatch?.key
        )
        assertEquals(
            "futures:AAPL",
            layout("apple", apple, stock("hospitality", "Apple Hospitality")).bestMatch?.key
        )
    }

    @Test
    fun `an exact ticker beats a weaker match of another asset`() {
        val layout = layout(
            "AMAT",
            token("apple", "Apple Amateurs", "AAPL", setOf(SearchTrait.POPULAR)),
            token("amat", "Applied Materials", "AMAT")
        )
        assertEquals("token:amat", layout.bestMatch?.key)
    }

    @Test
    fun `several words need a result with all of them, or go to the Agent`() {
        val popular = (1..9).map {
            token("popular$it", "Gold $it", "G$it", setOf(SearchTrait.POPULAR))
        }
        val both = token("both", "Barometric Golden", "BG")

        val found = layout("gold bar", *(popular + both).toTypedArray())
        assertEquals("token:both", found.bestMatch?.key)
        assertEquals(9, found.keys(SearchSectionKind.TOKENS).size)

        val asked = layout("gold bar", *popular.toTypedArray())
        assertEquals(SearchTarget.AskAgent, asked.bestMatch?.target)

        // A part of a word is not enough
        assertEquals(
            SearchTarget.AskAgent,
            layout("gold bar", token("part", "Gold Crowbar", "")).bestMatch?.target
        )
    }

    @Test
    fun `one word without a match has no best match, nor has one that holds a secret`() {
        for (query in listOf("foo", "foo-bar", "!!!")) {
            assertEquals(query, SearchLayout(), layout(query))
        }
        val phrase = "abandon ability able about above absent"
        assertEquals(SearchTarget.AskAgent, layout(phrase).bestMatch?.target)
        assertNull(layout(phrase, intent = SearchIntent.Secret).bestMatch)
    }

    @Test
    fun `Enter opens the best match, asks Google about other words and keeps a secret`() {
        val gold = token("gold", "Gold", "GOLD")
        val found = layout("gold", gold)
        assertEquals(SearchSubmission.Open(found.bestMatch!!), found.submission)
        assertEquals(SearchSubmission.SearchInGoogle, layout("foo", gold).submission)

        val secret = layout("gold", gold, intent = SearchIntent.Secret)
        assertEquals("token:gold", secret.bestMatch?.key)
        assertEquals(SearchSubmission.Stay, secret.submission)
    }

    @Test
    fun `Enter waits for the checks of an address and never sends it to Google`() {
        val address = "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs"
        val wallet = external(address)
        assertNull(
            layout(address, wallet, intent = SearchIntent.Address(isPending = true)).submission
        )

        val checked = SearchIntent.Address(isPending = false)
        val found = layout(address, wallet, intent = checked)
        assertEquals(SearchSubmission.Open(found.bestMatch!!), found.submission)
        assertEquals(SearchSubmission.Stay, layout(address, intent = checked).submission)
    }

    @Test
    fun `held tokens with a price that match every word lead the rest, before the limit`() {
        val trusted = token("usdt", "Tether USD", "USDT", stablecoinChainOrder = 0)
        val others = (1..9).map {
            token("usdt$it", "Tether USD", "USDT", stablecoinChainOrder = it)
        }
        val usdt0 = token("usdt0", "USDT0", "USDT0", heldAndPriced)
        val airdrop = token("airdrop", "USDT Gift", "GIFT", setOf(SearchTrait.HELD))
        val usdc = token("usdc", "USD Coin", "USDC", heldAndPriced)

        val layout = layout("usdt", *others.toTypedArray(), usdt0, airdrop, usdc, trusted)

        assertEquals("token:usdt", layout.bestMatch?.key)
        assertEquals(
            listOf("token:usdt0") + (1..8).map { "token:usdt$it" },
            layout.keys(SearchSectionKind.TOKENS)
        )
    }

    @Test
    fun `the first chain's coin is the best match, and a held one of another leads the rest`() {
        val found = layout(
            "eth",
            token("base", "Ethereum", "ETH", nativeCoinChainOrder = 4),
            token("arbitrum", "Ethereum", "ETH", heldAndPriced, nativeCoinChainOrder = 5),
            token("ethereum", "Ethereum", "ETH", nativeCoinChainOrder = 1)
        )
        assertEquals("token:ethereum", found.bestMatch?.key)
        assertEquals(
            listOf("token:arbitrum", "token:base"),
            found.keys(SearchSectionKind.TOKENS)
        )
    }

    @Test
    fun `an addon's results never take the best match`() {
        val rows = mapOf(
            SearchSectionKind.ADDON to
                listOf(SearchRow("addon:venue:1", SearchTarget.AddonMatch("Bitcoin above 100K")))
        )
        assertNull(layout("bitcoin", orderedRows = rows).bestMatch)

        val several = layout("bitcoin above 100K", orderedRows = rows)
        assertEquals(SearchTarget.AskAgent, several.bestMatch?.target)
        assertEquals(listOf("addon:venue:1"), several.keys(SearchSectionKind.ADDON))
    }

    @Test
    fun `chats keep the Agent's order while the strongest one can be the best match`() {
        fun chat(id: String, title: String) = SearchDocument(
            id = id,
            kind = SearchEntityKind.CHAT,
            fields = listOf(SearchField(title, SearchFieldKind.TITLE)),
            payload = SearchTarget.Site(
                io.mywallet.app_air.walletcore.models.MExploreHistory.VisitedSite("", title, id, 0)
            )
        )
        val chats =
            listOf(
                chat("answer", "Portfolio"),
                chat("rewards", "Staking rewards"),
                chat("staking", "Staking")
            )
        val setting = SearchDocument(
            "earn",
            SearchEntityKind.SETTING,
            listOf(SearchField("Staking", SearchFieldKind.TITLE)),
            payload = SearchTarget.AskAgent
        )

        val layout = layout(
            "staking",
            setting,
            *chats.toTypedArray(),
            orderedRows = mapOf(SearchSectionKind.CHATS to chats.map(SearchLayoutBuilder::row))
        )

        assertEquals("chat:staking", layout.bestMatch?.key)
        assertEquals(
            listOf("chat:answer", "chat:rewards"),
            layout.keys(SearchSectionKind.CHATS)
        )
    }

    @Test
    fun `an address opens a saved wallet, a token or a new wallet once its checks end`() {
        val address = "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs"
        val contract = token("usdt", "Tether USD", "USDT").let {
            it.copy(fields = it.fields + SearchField(address, SearchFieldKind.ADDRESS))
        }
        val saved = external(address).copy(id = "0-mainnet", kind = SearchEntityKind.WALLET)
        val done = SearchIntent.Address(isPending = false)

        val pending = layout(
            address,
            external(address),
            contract,
            intent = SearchIntent.Address(isPending = true)
        )
        assertNull(pending.bestMatch)
        assertEquals(listOf("token:usdt"), pending.keys(SearchSectionKind.TOKENS))

        val unsaved = layout(address, external(address), contract, intent = done)
        assertEquals("token:usdt", unsaved.bestMatch?.key)
        assertEquals(
            listOf("external-wallet:ton:$address"),
            unsaved.keys(SearchSectionKind.WALLETS)
        )
        assertEquals(
            "wallet:0-mainnet",
            layout(address, contract, saved, intent = done).bestMatch?.key
        )

        // The same text may be saved in one chain and new to another
        val checking = SearchIntent.Address(isPending = true)
        val savedWhileChecking = layout(address, saved, intent = checking)
        assertNull(savedWhileChecking.bestMatch)
        assertEquals(listOf(saved.key), savedWhileChecking.keys(SearchSectionKind.WALLETS))

        val savedElsewhere = layout(address, external(address), saved, intent = done)
        assertEquals(saved.key, savedElsewhere.bestMatch?.key)
        assertEquals(
            listOf(external(address).key),
            savedElsewhere.keys(SearchSectionKind.WALLETS)
        )

        // A domain names a wallet, so what only resembles it stays in its section
        val domain = layout("gold.ton", token("gold", "Gold", "GOLD"), intent = done)
        assertNull(domain.bestMatch)
        assertEquals(listOf("token:gold"), domain.keys(SearchSectionKind.TOKENS))
    }

    @Test
    fun `a domain opens the wallet it leads to now, not the one that was saved with it`() {
        val oldAddress = "UQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_p0p"
        val newAddress = "UQDYzZmfsrGzhObKJUw4gzdeIxEai3jAFbiGKGwxvxHinf4K"
        val wallet = SearchDocuments.wallet(
            MAccount(
                accountId = "0-mainnet",
                byChain = mapOf("ton" to MAccount.AccountChain(oldAddress, domain = "alice.ton")),
                name = "Savings",
                accountType = MAccount.AccountType.MNEMONIC,
                importedAt = null,
                isTemporary = false
            )
        )
        val found = external(newAddress, "alice.ton")
        val done = SearchIntent.Address(isPending = false)

        val moved = layout(
            "alice.ton",
            wallet,
            found,
            intent = done,
            addresses = setOf(newAddress)
        )
        assertEquals(found.key, moved.bestMatch?.key)
        assertEquals(listOf(wallet.key), moved.keys(SearchSectionKind.WALLETS))

        val same = layout("alice.ton", wallet, intent = done, addresses = setOf(oldAddress))
        assertEquals(wallet.key, same.bestMatch?.key)

        // The check has not answered yet, or has failed
        val pending = SearchIntent.Address(isPending = true)
        for (unknown in listOf(pending, done)) {
            val layout = layout("alice.ton", wallet, intent = unknown, addresses = emptySet())
            assertNull(layout.bestMatch)
            assertEquals(listOf(wallet.key), layout.keys(SearchSectionKind.WALLETS))
        }
    }

    @Test
    fun `a wallet shows the address that a part of it has found`() {
        val addresses = mapOf(
            "ton" to "UQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_p0p",
            "ethereum" to "0x52908400098527886E0F7030069857D2E4169EE7"
        )
        val account = MAccount(
            accountId = "0-mainnet",
            byChain = addresses.mapValues { MAccount.AccountChain(it.value) },
            name = "Savings",
            accountType = MAccount.AccountType.MNEMONIC,
            importedAt = null,
            isTemporary = false
        )
        fun shown(query: String) = UniversalSearchEngine.search(
            UniversalSearchQuery(query),
            listOf(IndexedSearchDocument(SearchDocuments.wallet(account)))
        ).single().let(SearchDocuments::withMatchedAddress).document.payload

        for ((query, chain) in listOf("nGfaRO" to "ton", "527886e" to "ethereum")) {
            val wallet = shown(query) as SearchTarget.OwnWallet
            assertEquals(addresses[chain], wallet.address)
        }
    }

    @Test
    fun `sections come in their order, and a request keeps its section open`() {
        val layout = layout(
            "gold",
            token("best", "Gold", "GOLD"),
            token("token", "Gold Bar", "BAR"),
            market("XAU", "Gold Futures"),
            origin = SearchSectionKind.APPS,
            loading = setOf(SearchSectionKind.CHATS, SearchSectionKind.ADDON),
            failed = setOf(SearchSectionKind.WALLETS)
        )
        assertEquals(
            listOf(
                SearchSectionKind.CHATS,
                SearchSectionKind.TOKENS,
                SearchSectionKind.FUTURES,
                SearchSectionKind.ADDON,
                SearchSectionKind.WALLETS
            ),
            layout.sections.map { it.kind }
        )
        assertTrue(layout.sections.first().isLoading)
        assertTrue(layout.sections.last().isFailed)
    }

    @Test
    fun `a page is a link of its own unless an app or a visited site opens it`() {
        val website = SearchWebsite("https://example.org/path", "example.org/path")
        val intent = SearchIntent.Page(website)
        assertEquals(
            SearchTarget.Website(website),
            layout(website.url, intent = intent).bestMatch?.target
        )

        assertEquals("https://example.org/path", SearchLinks.pageId("HTTPS://Example.org:443/path"))
        assertEquals("http://example.org/?a=B#C", SearchLinks.pageId("http://example.org:80?a=B#C"))
    }
}
