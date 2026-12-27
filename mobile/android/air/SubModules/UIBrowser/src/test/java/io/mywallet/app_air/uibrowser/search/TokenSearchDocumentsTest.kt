package io.mywallet.app_air.uibrowser.search

import io.mywallet.app_air.walletcore.moshi.IApiToken
import io.mywallet.app_air.walletcore.moshi.MApiSwapAsset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TokenSearchDocumentsTest {
    private fun asset(
        name: String,
        symbol: String,
        chain: String = "ethereum",
        address: String = "native",
        isPopular: Boolean? = null,
        label: String? = null,
        keywords: List<String>? = null
    ) = MApiSwapAsset(
        name = name,
        symbol = symbol,
        chain = chain,
        tokenId = "$chain:$address",
        decimals = 6,
        isPopular = isPopular,
        tokenAddress = address.takeIf { it != "native" },
        keywords = keywords,
        label = label
    )

    private fun match(query: String, token: IApiToken, swapAsset: IApiToken? = null) =
        UniversalSearchMatcher.match(
            IndexedSearchDocument(
                SearchDocument(
                    token.tokenId,
                    SearchEntityKind.TOKEN,
                    TokenSearchDocuments.buildFields(token, swapAsset, usesLocalizedNames = false)
                )
            ),
            UniversalSearchQuery(query)
        )

    @Test
    fun `a token of the catalogue and the swap list is found by both, by the stronger field`() {
        val listed = asset("Newton", "NWT", address = "0x1", keywords = listOf("NEWT"))
        val swapped = asset("Newton Protocol", "NEWT", address = "0x1", label = "ERC-20")

        assertEquals(SearchRelevanceGroup.KEYWORD, match("newt", listed.copy(name = ""))?.group)
        val ticker = match("newt", listed, swapped)
        assertEquals(SearchRelevanceGroup.EXACT_NAME, ticker?.group)
        assertEquals(SearchFieldKind.SYMBOL, ticker?.field?.kind)

        assertEquals(SearchRelevanceGroup.EXACT_NAME, match("nwt", listed, swapped)?.group)
        assertEquals(
            SearchRelevanceGroup.EXACT_NAME,
            match("newton protocol", listed, swapped)?.group
        )
        assertEquals(SearchRelevanceGroup.EXACT_NAME, match("erc-20", listed, swapped)?.group)
    }

    @Test
    fun `a token is popular when either list says so`() {
        val plain = asset("Token", "TKN")
        val popular = plain.copy(isPopular = true)

        assertTrue(TokenSearchDocuments.isPopular(plain, popular))
        assertTrue(TokenSearchDocuments.isPopular(popular, plain))
        assertFalse(TokenSearchDocuments.isPopular(plain, plain))
        assertFalse(TokenSearchDocuments.isPopular(plain, null))
    }

    @Test
    fun `a token is priced when either list has its price`() {
        val swapped = asset("Token", "TKN").copy(priceUsd = 1.5)

        assertTrue(TokenSearchDocuments.isPriced(0.0, swapped))
        assertTrue(TokenSearchDocuments.isPriced(Double.NaN, swapped))
        assertTrue(TokenSearchDocuments.isPriced(1.5, null))
        assertFalse(TokenSearchDocuments.isPriced(0.0, swapped.copy(priceUsd = 0.0)))
        assertFalse(TokenSearchDocuments.isPriced(Double.NaN, null))
    }

    @Test
    fun `a chain's name is a name of its coin and a keyword of its other tokens`() {
        val coin = asset("Ethereum", "ETH", chain = "base")
        val other = asset("Some Token", "TKN", chain = "base", address = "0x1")

        assertEquals(SearchRelevanceGroup.EXACT_NAME, match("base", coin)?.group)
        assertEquals(SearchRelevanceGroup.KEYWORD, match("base", other)?.group)
    }
}
