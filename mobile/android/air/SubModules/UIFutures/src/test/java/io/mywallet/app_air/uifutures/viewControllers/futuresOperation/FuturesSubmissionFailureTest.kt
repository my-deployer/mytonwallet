package io.mywallet.app_air.uifutures.viewControllers.futuresOperation

import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_RUNNING
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_UNKNOWN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FuturesSubmissionFailureTest {
    @Test
    fun aLostReplyKeepsASentBalanceOrderBlockingASecondOne() {
        listOf(PERPS_QUOTE_OPEN, PERPS_QUOTE_INCREASE).forEach { kind ->
            val result = resolve(order(kind, activityId = "activity"))

            assertEquals(PERPS_OPERATION_RUNNING, result.state)
            assertTrue(result.blocksTrading)
        }
    }

    @Test
    fun aLostReplyLeavesUnknownWhatTheSdkCantLookUpByItsActivity() {
        val unknown = listOf(
            order(PERPS_QUOTE_CLOSE, activityId = null),
            order(PERPS_QUOTE_MARGIN, activityId = "activity"),
            order(PERPS_QUOTE_OPEN, activityId = "activity", stage = "preparing")
        ).map(::resolve)

        assertTrue(unknown.all { it.state == PERPS_OPERATION_UNKNOWN })
        assertFalse(unknown.first().blocksTrading)
    }

    private fun resolve(order: MApiPerpsOperation) =
        futuresSubmissionFailure(order, IOException("Connection lost"))

    private fun order(kind: String, activityId: String?, stage: String = "trade") =
        MApiPerpsOperation(
            id = "order",
            accountId = "account",
            assetId = "hyperliquid:hl:BTC",
            kind = kind,
            state = PERPS_OPERATION_RUNNING,
            stage = stage,
            createdAt = 1_000,
            activityId = activityId
        )
}
