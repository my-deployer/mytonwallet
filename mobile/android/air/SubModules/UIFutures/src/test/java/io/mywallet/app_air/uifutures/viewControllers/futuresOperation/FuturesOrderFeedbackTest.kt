package io.mywallet.app_air.uifutures.viewControllers.futuresOperation

import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_FAILED
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import org.junit.Assert.assertTrue
import org.junit.Test

class FuturesOrderFeedbackTest {
    @Test
    fun aRefusalThatAsksForANewReviewIsToldAsAFailure() {
        listOf(
            "PerpsQuoteExpired",
            "PerpsReviewChanged",
            "PerpsNetworkFeeChanged",
            "PerpsPositionChanged",
            "PerpsPositionExists"
        ).forEach { error ->
            val order = MApiPerpsOperation(
                id = "order",
                accountId = "account",
                assetId = "hyperliquid:hl:BTC",
                kind = PERPS_QUOTE_OPEN,
                state = PERPS_OPERATION_FAILED,
                stage = "finished",
                createdAt = 1_000,
                error = error
            )

            assertTrue(error, order.isFeedbackFailure)
        }
    }
}
