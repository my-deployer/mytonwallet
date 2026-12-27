package io.mywallet.app_air.uiswap.screens.swap.models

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

    private fun estimate(
        fee: BigInteger?,
        nativeBalance: BigInteger? = BigInteger("1000000000")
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
            impact = 0.0,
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
