package io.mywallet.app_air.uisend.send

import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.ApiTokenWithPrice
import io.mywallet.app_air.walletcore.moshi.ApiTransferPayload
import io.mywallet.app_air.walletcore.moshi.MApiAnyDisplayError
import io.mywallet.app_air.walletcore.moshi.MApiCheckTransactionDraftResult
import io.mywallet.app_air.walletcore.moshi.explainedFee.MExplainedTransferFee
import io.mywallet.app_air.walletcore.moshi.explainedFee.MFee
import io.mywallet.app_air.walletcore.moshi.explainedFee.MFeePrecision
import io.mywallet.app_air.walletcore.moshi.explainedFee.MFeeTerms
import java.math.BigInteger
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class SellWithCardLauncherTest {
    private val ton = ApiTokenWithPrice(
        name = "Toncoin",
        symbol = "TON",
        tokenId = TONCOIN_TOKEN_ID,
        decimals = 9,
        chain = "ton",
        priceUsd = null,
        percentChange24h = null
    )

    @Test
    fun tonMaximumLeavesTheFeeOfAnExactTransferWithTheDepositComment() = runBlocking {
        // 3.000000001 GRAM less the 0.0054 GRAM fee of a transfer that carries the deposit's comment
        val maximum = SellWithCardLauncher.maximumAmount("account-id", ton, BALANCE) { _, options ->
            val hasComment = options.payload is ApiTransferPayload.Comment
            tonDraft(if (hasComment) TON_FEE_WITH_COMMENT else TON_FEE)
        }
        assertEquals(BigInteger("2994600001"), maximum)
    }

    @Test
    fun twoFactorTonMaximumLeavesTheFeeOfTheDraftWithoutComment() = runBlocking {
        // The SDK prices no whole-balance draft with a comment on a two-factor wallet:
        // 3.000000001 GRAM less the 0.0525 GRAM fee of the draft without one
        val maximum = SellWithCardLauncher.maximumAmount("account-id", ton, BALANCE) { _, options ->
            val fee = if (options.payload == null) TWO_FACTOR_FEE else null
            tonDraft(fee, MApiAnyDisplayError.INSUFFICIENT_BALANCE)
        }
        assertEquals(BigInteger("2947500001"), maximum)
    }

    @Test
    fun tonMaximumStillRespectsMoonpayCap() = runBlocking {
        val balance = BigInteger("2500000000000")
        val maximum = SellWithCardLauncher.maximumAmount("account-id", ton, balance) { _, _ ->
            tonDraft(TON_FEE_WITH_COMMENT)
        }
        assertEquals(BigInteger("2000000000000"), maximum)
    }

    private fun tonDraft(fee: BigInteger?, error: MApiAnyDisplayError? = null) =
        MApiCheckTransactionDraftResult(
            fee = fee,
            realFee = fee,
            addressName = null,
            isScam = null,
            resolvedAddress = null,
            isToAddressNew = null,
            isBounceable = null,
            isMemoRequired = null,
            error = error,
            diesel = null,
            explainedFee = fee?.let {
                MExplainedTransferFee(
                    isGasless = false,
                    fullFee = MFee(
                        precision = MFeePrecision.EXACT,
                        terms = MFeeTerms(token = null, native = it, stars = null),
                        nativeSum = it
                    ),
                    realFee = null,
                    canTransferFullBalance = error == null
                )
            }
        )

    companion object {
        private val BALANCE = BigInteger("3000000001")
        private val TON_FEE = BigInteger("5250000")
        private val TON_FEE_WITH_COMMENT = BigInteger("5400000")
        private val TWO_FACTOR_FEE = BigInteger("52500000")
    }
}
