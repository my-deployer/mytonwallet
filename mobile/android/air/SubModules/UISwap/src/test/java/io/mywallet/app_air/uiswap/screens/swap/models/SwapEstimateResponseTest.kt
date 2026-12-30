package io.mywallet.app_air.uiswap.screens.swap.models

import io.mywallet.app_air.walletbasecontext.utils.thinSpace
import io.mywallet.app_air.walletcore.moshi.MApiSwapAsset
import io.mywallet.app_air.walletcore.moshi.MApiSwapEstimateResponse
import io.mywallet.app_air.walletcore.moshi.MDieselStatus
import java.math.BigDecimal
import java.math.BigInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SwapEstimateResponseTest {
    private val ton =
        MApiSwapAsset(tokenId = "ton:native", chain = "ton", decimals = 9, symbol = "TON")
    private val usdt =
        MApiSwapAsset(tokenId = "ton:usdt", chain = "ton", decimals = 6, symbol = "USDT")

    @Test
    fun unknownFeeLeavesTheBalanceUndecidedWithoutAFeeError() {
        val estimate = estimate(fee = null)

        assertNull(estimate.isEnoughBalance)
        assertFalse(estimate.hasInsufficientFeeError)
    }

    @Test
    fun feeWithinTheNativeBalanceIsEnoughBalance() {
        assertEquals(true, estimate(fee = BigInteger("50000000")).isEnoughBalance)
    }

    @Test
    fun nativeTokenMissingFromTheBalancesCountsAsZero() {
        assertEquals(true, estimate(fee = BigInteger.ZERO, nativeBalance = null).isEnoughBalance)

        val estimate = estimate(fee = BigInteger("50000000"), nativeBalance = null)
        assertEquals(false, estimate.isEnoughBalance)
        assertTrue(estimate.hasInsufficientFeeError)
    }

    @Test
    fun aPriceImpactPastTheLimitWarnsWithItsSizeInPlainDigits() {
        // What Jupiter answers for 3 000 000 SOL into USDC
        val estimate = estimate(fee = BigInteger.ZERO, impact = 83.01904516401225)

        assertTrue(estimate.shouldShowPriceImpactWarning)
        assertFalse(estimate.isRateAboveMarket)
        assertEquals("83.01%", estimate.rateGapFmt)
        assertEquals("83.01%", estimate.priceImpactFmt)
    }

    @Test
    fun aRateAboveTheMarketWarnsWithItsSizeAndIsNoPriceImpact() {
        // 84 383 tokens priced like USDT for 0.22 TON, as DeDust valued them
        val estimate =
            estimate(fee = BigInteger.ZERO, impact = 35_621_738.45, isRateAboveMarket = true)

        assertTrue(estimate.shouldShowPriceImpactWarning)
        assertTrue(estimate.isRateAboveMarket)
        assertEquals("35${thinSpace}621${thinSpace}738.45%", estimate.rateGapFmt)
        assertEquals("0%", estimate.priceImpactFmt)
    }

    @Test
    fun anImpactTheVenueDoesNotMeasureShowsAsADashWithoutAWarning() {
        val estimate = estimate(fee = BigInteger.ZERO, impact = -1.0)

        assertFalse(estimate.shouldShowPriceImpactWarning)
        assertEquals("—", estimate.priceImpactFmt)
    }

    private fun estimate(
        fee: BigInteger?,
        nativeBalance: BigInteger? = BigInteger("1000000000"),
        impact: Double = 0.0,
        isRateAboveMarket: Boolean? = null
    ): SwapEstimateResponse {
        val wallet = SwapWalletState(
            accountId = "account",
            addressByChain = mapOf("ton" to "wallet-ton"),
            balances = listOfNotNull(
                nativeBalance?.let { "ton:native" to it },
                "ton:usdt" to BigInteger("100000000")
            ).toMap(),
            assets = listOf(ton, usdt)
        )
        val request = requireNotNull(
            SwapEstimateRequest.create(
                key = "usdt-to-ton", wallet = wallet,
                tokenToSend = usdt, tokenToReceive = ton,
                nativeTokenToSend = ton, nativeTokenToSendBalance = "1",
                amount = BigInteger("10000000"), slippage = 1f,
                reverse = false, isFromAmountMax = false, prevEst = null
            )
        )
        val dex = MApiSwapEstimateResponse(
            toAmount = BigDecimal("3"),
            fromAmount = BigDecimal("10"),
            toMinAmount = BigDecimal("2.9"),
            networkFee = "0.05",
            realNetworkFee = null,
            swapFee = BigDecimal.ZERO,
            swapFeePercent = 0.0,
            ourFee = null,
            ourFeePercent = null,
            impact = impact,
            isRateAboveMarket = isRateAboveMarket,
            dexLabel = null,
            dieselStatus = MDieselStatus.NOT_AVAILABLE,
            dieselFee = null,
            from = "ton:usdt",
            to = "ton:native",
            slippage = 1.0,
            routes = null
        )
        return SwapEstimateResponse(
            request = request,
            dex = dex,
            cex = null,
            fee = fee,
            realFee = fee,
            error = null
        )
    }
}
