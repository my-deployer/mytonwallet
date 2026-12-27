package io.mywallet.app_air.uifutures.viewControllers.futures.onboarding

import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FuturesStoryMarketsTest {
    @Test
    fun gramTileFindsTheGramMarketOnABuildersBookByItsTicker() {
        // As the catalogue lists it: no market named TON, and Gram only on the xyz book
        val catalogue = listOf(
            market("hyperliquid:BTC", "BTC", "BTC"),
            market("hyperliquid:xyz:GRAM", "xyz:GRAM", "GRAM", dex = "xyz"),
            market("hyperliquid:xyz:TSLA", "xyz:TSLA", "TSLA", dex = "xyz")
        )
        val gram = findListedMarket(catalogue, listOf("GRAM", "TON"))
        assertEquals("xyz:GRAM", gram?.name)
        assertEquals("BTC", findListedMarket(catalogue, listOf("BTC"))?.name)
        assertNull(findListedMarket(catalogue, listOf("SOL")))
    }

    @Test
    fun aTickerOnTheMainBookComesBeforeABuildersAndAnEarlierTickerBeforeALaterOne() {
        val builders = market("hyperliquid:xyz:GRAM", "xyz:GRAM", "GRAM", dex = "xyz")
        val main = market("hyperliquid:GRAM", "GRAM", "GRAM")
        val ton = market("hyperliquid:TON", "TON", "TON")
        val tickers = listOf("GRAM", "TON")
        assertEquals("GRAM", findListedMarket(listOf(builders, ton, main), tickers)?.name)
        assertEquals("xyz:GRAM", findListedMarket(listOf(ton, builders), tickers)?.name)
        // A catalogue that still lists Gram only as TON
        assertEquals("TON", findListedMarket(listOf(ton), tickers)?.name)
        // A delisted market is no longer on the Futures screen
        val delisted = market("hyperliquid:GRAM", "GRAM", "GRAM", isDelisted = true)
        assertEquals("xyz:GRAM", findListedMarket(listOf(delisted, builders), listOf("GRAM"))?.name)
    }

    private fun market(
        id: String,
        name: String,
        symbol: String,
        dex: String = "",
        isDelisted: Boolean? = null
    ) = MApiPerpsListedAsset(
        id = id,
        index = 0,
        name = name,
        chain = "hyperliquid",
        provider = "hyperliquid",
        dex = dex,
        symbol = symbol,
        isDelisted = isDelisted
    )
}
