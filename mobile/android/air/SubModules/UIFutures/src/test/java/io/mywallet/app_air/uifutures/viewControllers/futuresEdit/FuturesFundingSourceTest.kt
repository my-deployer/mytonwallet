package io.mywallet.app_air.uifutures.viewControllers.futuresEdit

import io.mywallet.app_air.uifutures.viewControllers.futuresRoute.canRetryOver
import io.mywallet.app_air.uifutures.viewControllers.futuresRoute.isOutdatedBy
import io.mywallet.app_air.uifutures.viewControllers.futuresRoute.isSdkRefusal
import io.mywallet.app_air.uifutures.viewControllers.futuresRoute.retryRefusal
import io.mywallet.app_air.uifutures.viewControllers.futuresRoute.tellsPositions
import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.moshi.MApiFuturesRouteOrder
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDepositAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDraftRequest
import io.mywallet.app_air.walletcore.moshi.MApiPerpsLeverage
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import io.mywallet.app_air.walletcore.moshi.MApiPerpsPosition
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuoteRoute
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSnapshot
import io.mywallet.app_air.walletcore.moshi.MApiPerpsTradingAvailability
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.moshi.PERPS_UNIT_CURRENCY
import java.math.BigDecimal
import java.math.BigInteger
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FuturesFundingSourceTest {
    @Test
    fun usdcThatCoversTheChangeStays() {
        assertNull(fromBalance(50).next(balance = 50, wallet = 500, largest = gram(900)))
        assertNull(fromWallet(50).next(balance = 500, wallet = 50, largest = gram(900)))
    }

    @Test
    fun usdcThatHasComeInTakesOverOnceItCoversTheChangeAndItsFees() {
        // $50 with 5% and $1 for the fees are $53.50
        assertNull(gram(90).next(balance = 53, largest = gram(90)))
        assertEquals(fromBalance(54), gram(90).next(balance = 54, largest = gram(90)))
        assertEquals(fromWallet(54), gram(90).next(wallet = 54, largest = gram(90)))
        assertEquals(fromBalance(60), gram(90).next(balance = 60, wallet = 70, largest = gram(90)))
        assertEquals(
            fromWallet(60),
            fromBalance(3).next(balance = 3, wallet = 60, largest = gram(90))
        )
    }

    @Test
    fun usdcThatWasThereDoesNotTakeOver() {
        for (picked in listOf(60, 80)) {
            assertNull(gram(90).next(wallet = 60, pickedWallet = picked, largest = gram(90)))
        }
    }

    @Test
    fun aSourceThatHoldsTooLittleGivesWayToTheLargestThatCoversTheChange() {
        assertEquals(gram(90), fromWallet(30).next(wallet = 30, largest = gram(90)))
        assertEquals(
            fromWallet(60),
            gram(30).next(wallet = 60, pickedWallet = 60, largest = fromWallet(60))
        )
        assertNull(fromWallet(30).next(wallet = 30, largest = gram(45)))
    }

    @Test
    fun aTokenThatHasToBeSwappedFirstPaysOnlyWhereNothingPaysDirectly() {
        assertEquals(routed(900), largest(routed = 900))
        // What pays directly and covers the edit comes first, however little it is next to the token
        assertEquals(fromWallet(60), largest(wallet = 60, routed = 900))
        assertEquals(gram(60), largest(direct = 60, routed = 900))
        assertEquals(routed(900), largest(wallet = 30, routed = 900))
        assertEquals(fromWallet(30), largest(wallet = 30, routed = 20))
    }

    @Test
    fun aRouteTokenTakesThePriceOfTheReloadedCatalogue() {
        val reloaded = listOf(GRAM.copy(priceUsd = 2.0), USDT.copy(priceUsd = 1.1))
        assertEquals(1.1, USDT.withRoutePriceOf(reloaded).priceUsd, 0.0)
        assertEquals(USDT, USDT.withRoutePriceOf(emptyList()))
        // A direct deposit keeps its draft, as its price is not in it
        assertEquals(GRAM, GRAM.withRoutePriceOf(reloaded))
    }

    @Test
    fun aTokenMovesToARouteWithTheCatalogueAndBack() {
        val direct = USDT.copy(sources = listOf("nearIntents"))
        assertEquals(USDT, direct.withRoutePriceOf(listOf(GRAM, USDT)))
        assertEquals(direct, USDT.withRoutePriceOf(listOf(GRAM, direct)))
    }

    @Test
    fun aPreparedRoutedOrderTakesTheCurrentPriceOfItsTokenAlone() {
        fun draft(asset: MApiPerpsDepositAsset) = MApiPerpsDraftRequest(
            assetId = "btc",
            side = MApiPerpsSide.LONG,
            amount = "10",
            unit = PERPS_UNIT_CURRENCY,
            leverage = 2,
            depositFrom = asset.toSwapDepositDraft()
        )
        val reloaded = listOf(GRAM.copy(priceUsd = 2.0), USDT.copy(priceUsd = 1.1))
        assertEquals(1.1, draft(USDT).withRoutePriceOf(reloaded)?.depositFrom?.priceUsd)
        // An old price would take a wrong amount of the token, so there is no draft without the current one
        assertNull(draft(USDT).withRoutePriceOf(emptyList()))
        assertNull(draft(USDT).withRoutePriceOf(listOf(USDT.copy(priceUsd = 0.0))))
        assertNull(draft(GRAM).withRoutePriceOf(reloaded))
    }

    @Test
    fun theSwapOfARouteIsHeldToTheExactBalance() {
        val route = MApiPerpsQuoteRoute("ton-usdt", "USDT", 6, "50.000001", emptyMap())
        assertTrue(route.isCoveredBy(BigInteger("50000001")))
        assertFalse(route.isCoveredBy(BigInteger("50000000")))
        assertFalse(route.copy(amountIn = "").isCoveredBy(BigInteger("50000000")))
    }

    @Test
    fun aRetryWaitsForTheTokenOfItsFundsInTheCatalogueAndInTheWallet() {
        val catalogue = listOf(GRAM, USDT)
        assertEquals(USDT, catalogue.findFunds("ton-usdt") { BigDecimal.ONE })
        assertNull(listOf(GRAM).findFunds("ton-usdt") { BigDecimal.ONE })
        assertNull(catalogue.findFunds("ton-usdt") { BigDecimal.ZERO })
        assertNull(catalogue.findFunds("ton-usdt") { null })
        assertNull(listOf(USDT.copy(priceUsd = 0.0)).findFunds("ton-usdt") { BigDecimal.ONE })
    }

    @Test
    fun onlyACompleteReadTellsWhichPositionsExist() {
        assertTrue(MApiPerpsSnapshot().tellsPositions)
        assertFalse(MApiPerpsSnapshot(unavailableDexs = listOf("xyz")).tellsPositions)
        assertFalse((null as MApiPerpsSnapshot?).tellsPositions)
    }

    @Test
    fun onlyARefusalOfTheSdkTellsThatNothingStarted() {
        fun error(raw: String?, type: MBridgeError) =
            JSWebViewBridge.ApiError("futuresRouteOrderStart", raw, type)
        val thrown = """{"message":"PerpsQuoteExpired"}"""
        assertTrue(error(thrown, MBridgeError.Type.UNKNOWN).isSdkRefusal)
        assertFalse(error("""{"id":7}""", MBridgeError.Type.PARSE_ERROR).isSdkRefusal)
        assertFalse(error(thrown, MBridgeError.Type.PARSE_ERROR).isSdkRefusal)
        assertFalse(error(null, MBridgeError.Type.BRIDGE_INTERRUPTED).isSdkRefusal)
        assertFalse(IllegalStateException("late").isSdkRefusal)
    }

    @Test
    fun aStoppedRoutedOrderIsRetriedOnlyAsTheOrderItWas() {
        fun order(kind: String) =
            MApiFuturesRouteOrder.Order(kind, "btc", MApiPerpsSide.LONG, leverage = 2)
        assertTrue(order(PERPS_QUOTE_OPEN).canRetryOver(null))
        assertFalse(order(PERPS_QUOTE_OPEN).canRetryOver(position()))
        assertTrue(order(PERPS_QUOTE_INCREASE).canRetryOver(position()))
        assertFalse(order(PERPS_QUOTE_INCREASE).canRetryOver(position(MApiPerpsSide.SHORT)))
        assertFalse(order(PERPS_QUOTE_INCREASE).canRetryOver(position(margin = "cross")))
        assertFalse(order(PERPS_QUOTE_INCREASE).canRetryOver(null))
    }

    @Test
    fun aRetryIsRefusedOverAChangedPositionOrAMarketThatDoesNotTrade() {
        val order =
            MApiFuturesRouteOrder.Order(PERPS_QUOTE_INCREASE, "btc", MApiPerpsSide.LONG, 2)
        val btc =
            MApiPerpsListedAsset("btc", 0, "BTC", "hyperliquid", "hyperliquid", symbol = "BTC")
        fun refusal(asset: MApiPerpsListedAsset?, over: MApiPerpsNativePosition? = position()) =
            order.retryRefusal(over, asset)
        assertNull(refusal(btc))
        val gone = "This action is no longer available."
        assertEquals(gone, refusal(btc, position(MApiPerpsSide.SHORT)))
        assertEquals(gone, refusal(btc, position(margin = "cross")))
        assertEquals(gone, refusal(btc, null))
        assertEquals("PerpsUnavailable", refusal(null))
        assertEquals("PerpsUnavailable", refusal(btc.copy(id = "eth")))
        assertEquals("PerpsTradingUnavailable", refusal(btc.copy(isDelisted = true)))
        val paused = MApiPerpsTradingAvailability(isAvailable = false, reason = "Paused")
        assertEquals("Paused", refusal(btc.copy(tradingAvailability = paused)))
        val open = order.copy(kind = PERPS_QUOTE_OPEN)
        assertNull(open.retryRefusal(null, btc))
        assertEquals(
            "PerpsTradingUnavailable",
            open.retryRefusal(null, btc.copy(isDelisted = true))
        )
    }

    @Test
    fun aRouteIsQuotedAtNoPriceThatCouldNotBeReadAnew() = runBlocking {
        val price = FuturesRoutePrice()
        val taken = mutableListOf<List<MApiPerpsDepositAsset>>()
        assertFalse(price.isOutdated)

        assertFalse(price.refresh({ null }, taken::add))
        assertTrue(price.isOutdated)
        assertEquals(emptyList<List<MApiPerpsDepositAsset>>(), taken)

        assertTrue(price.refresh({ listOf(USDT) }, taken::add))
        assertFalse(price.isOutdated)
        assertEquals(listOf(listOf(USDT)), taken)
    }

    @Test
    fun aChangedPositionStopsAReviewedOrderBeforeItsSwap() {
        fun isOutdated(kind: String, snapshot: MApiPerpsSnapshot?, previousSize: String? = null) =
            MApiPerpsQuote(
                id = "quote", accountId = "account", assetId = "btc", kind = kind,
                side = MApiPerpsSide.LONG, leverage = 2, inputAmount = "10", collateral = "10",
                size = "1", notional = "20", markPrice = "20", paymentAmount = "10",
                bridgeFee = "0", expiresAt = 2, createdAt = 1, previousSize = previousSize
            ).isOutdatedBy(snapshot)
        fun over(vararg positions: MApiPerpsNativePosition) =
            MApiPerpsSnapshot(positions = positions.toList())

        assertFalse(isOutdated(PERPS_QUOTE_INCREASE, over(position())))
        assertTrue(isOutdated(PERPS_QUOTE_INCREASE, over()))
        assertTrue(isOutdated(PERPS_QUOTE_INCREASE, over(position(MApiPerpsSide.SHORT))))
        assertTrue(isOutdated(PERPS_QUOTE_INCREASE, over(position(leverage = 3.0))))
        assertTrue(isOutdated(PERPS_QUOTE_INCREASE, over(position(margin = "cross"))))

        assertFalse(isOutdated(PERPS_QUOTE_INCREASE, over(position()), previousSize = "1.0"))
        assertFalse(isOutdated(PERPS_QUOTE_INCREASE, over(position(size = "-1")), "1"))
        assertTrue(isOutdated(PERPS_QUOTE_INCREASE, over(position(size = "0.4")), "1"))
        assertTrue(isOutdated(PERPS_QUOTE_INCREASE, over(position(size = "1.2")), "1"))
        assertFalse(isOutdated(PERPS_QUOTE_INCREASE, over(position(size = "0.4"))))

        assertFalse(isOutdated(PERPS_QUOTE_OPEN, over()))
        assertTrue(isOutdated(PERPS_QUOTE_OPEN, over(position())))

        val incomplete = MApiPerpsSnapshot(unavailableDexs = listOf("xyz"))
        assertFalse(isOutdated(PERPS_QUOTE_INCREASE, incomplete))
        assertFalse(isOutdated(PERPS_QUOTE_INCREASE, null))
        assertFalse(isOutdated(PERPS_QUOTE_OPEN, null))
    }

    private fun position(
        side: MApiPerpsSide = MApiPerpsSide.LONG,
        margin: String = "isolated",
        leverage: Double = 2.0,
        size: String = "1"
    ) = MApiPerpsNativePosition(
        id = "position",
        assetId = "btc",
        side = side,
        size = size,
        collateral = "10",
        equity = "10",
        raw = MApiPerpsPosition(
            coin = "BTC",
            leverage = MApiPerpsLeverage(margin, leverage),
            marginUsed = "10",
            positionValue = "20",
            returnOnEquity = "0",
            szi = "1",
            unrealizedPnl = "0"
        )
    )

    private fun largest(wallet: Int = 0, direct: Int? = null, routed: Int) =
        findLargestFundingSource(
            FuturesUsdc(BigDecimal.ZERO, BigDecimal(wallet)),
            direct?.let(::gram),
            routed(routed),
            BigDecimal(50)
        )

    private fun routed(value: Int) = FuturesFundingSource(BigDecimal(value), USDT)

    /** What takes over once an edit adds $50 */
    private fun FuturesFundingSource.next(
        balance: Int = 0,
        wallet: Int = 0,
        pickedWallet: Int = 0,
        largest: FuturesFundingSource
    ) = sourceForIncrease(
        BigDecimal(50),
        FuturesUsdc(BigDecimal(balance), BigDecimal(wallet)),
        FuturesUsdc(BigDecimal.ZERO, BigDecimal(pickedWallet)),
        largest
    )

    private fun fromBalance(value: Int) =
        FuturesFundingSource(BigDecimal(value), isFromBalance = true)

    private fun fromWallet(value: Int) = FuturesFundingSource(BigDecimal(value))

    private fun gram(value: Int) = FuturesFundingSource(BigDecimal(value), GRAM)

    private companion object {
        val USDT = MApiPerpsDepositAsset(
            "ton-usdt",
            "USDT",
            "Tether",
            6,
            "ton",
            priceUsd = 1.0,
            sources = listOf("route")
        )
        val GRAM = MApiPerpsDepositAsset("ton:native", "GRAM", "Gram", 9, "ton", priceUsd = 0.75)
    }
}
