package io.mywallet.app_air.uifutures.viewControllers.futuresOperation

import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.FuturesOperationStatus.Badge
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.FuturesOperationStatus.MessageStyle
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.OPERATION_KIND_PERPS_ORDER
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_ATTENTION
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_AUTHORIZATION
import io.mywallet.app_air.walletcore.moshi.OPERATION_WAITING
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_FAILED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_PARTIAL
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_RUNNING
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_UNKNOWN
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FuturesOperationStatusTest {

    @Test
    fun aLongOperationStillUnderWayMirrorsAsRunningAtItsStepAndWithoutAnError() {
        val mirrored = longOperation(
            OPERATION_WAITING,
            steps = listOf(step("deposit", "done"), step("trade", "running")),
            error = MApiOperation.Failure("retrying", "Temporary error")
        ).mirroredPerpsOperation()!!

        assertEquals(PERPS_OPERATION_RUNNING, mirrored.state)
        assertEquals("trade", mirrored.stage)
        assertNull(mirrored.error)
    }

    @Test
    fun aLongOperationThatStoppedAfterItsTradeMirrorsAsCompletedAndOneBeforeAsFailed() {
        val afterTrade = longOperation(
            OPERATION_NEEDS_ATTENTION,
            steps = listOf(step("trade", "done"), step("withdrawal", "failed")),
            error = MApiOperation.Failure("withdrawal_uncertain", "PerpsWithdrawalRejected")
        ).mirroredPerpsOperation()!!
        assertEquals(PERPS_OPERATION_COMPLETED, afterTrade.state)
        assertEquals("finished", afterTrade.stage)
        assertEquals("PerpsWithdrawalRejected", afterTrade.error)

        val beforeTrade = longOperation(
            OPERATION_NEEDS_ATTENTION,
            steps = listOf(step("deposit", "done"), step("trade", "failed")),
            error = MApiOperation.Failure("order_failed", "")
        ).mirroredPerpsOperation()!!
        assertEquals(PERPS_OPERATION_FAILED, beforeTrade.state)
        // An empty message is no error to show
        assertNull(beforeTrade.error)

        assertEquals(
            PERPS_OPERATION_COMPLETED,
            longOperation(OPERATION_COMPLETED).mirroredPerpsOperation()!!.state
        )
    }

    @Test
    fun aLongOperationWithoutAnOrderMirrorsNone() {
        assertNull(
            longOperation(
                OPERATION_COMPLETED,
                kind = "anAddonsKind",
                order = null
            )
                .mirroredPerpsOperation()
        )
    }

    @Test
    fun aFailedOrderSaysWhatDidntHappenAndWhyAsAnError() {
        val status = status(operation("open", PERPS_OPERATION_FAILED, error = "PerpsOrderRejected"))

        assertEquals(Badge.FAILED, status.badge)
        assertEquals("Position Didn't Open", status.caption)
        assertEquals("PerpsOrderRejected", status.message)
        assertEquals(MessageStyle.ERROR, status.messageStyle)
        assertNull(status.actionTitle)
        assertEquals(
            listOf("Position Didn't Close", "Position Didn't Reduce", "Position Didn't Increase"),
            listOf("close", "reduce", "increase").map {
                status(operation(it, PERPS_OPERATION_FAILED)).caption
            }
        )
    }

    @Test
    fun aStoppedOrderTellsWhereItsFundsStayedAsACautionAndNeverThatFuturesIsUnavailable() {
        val recorded = status(
            operation("open", PERPS_OPERATION_FAILED, error = "PerpsOrderRejected"),
            recordedStatus = "In your Futures balance"
        )
        assertEquals(Badge.FAILED, recorded.badge)
        assertEquals("In your Futures balance", recorded.message)
        assertEquals(MessageStyle.CAUTION, recorded.messageStyle)

        // An error the app doesn't know reads as Futures being unavailable, which a stopped order never says
        val unknown = status(operation("open", PERPS_OPERATION_FAILED, error = "SomethingNew"))
        assertNull(unknown.message)
    }

    @Test
    fun aTradeWhoseLongOperationStoppedAfterItShowsAsFailedWithACaution() {
        val status = status(
            operation("close", PERPS_OPERATION_COMPLETED),
            recordedStatus = "Check Activity",
            isStopped = true,
            hasReceipt = true
        )

        assertEquals(Badge.FAILED, status.badge)
        assertEquals("Check Activity", status.message)
        assertEquals(MessageStyle.CAUTION, status.messageStyle)
        // It traded, so its caption tells the withdrawal of its proceeds failed, not that the position didn't close
        assertEquals("PerpsWithdrawalFailedTitle", status.caption)
    }

    @Test
    fun anOrderThatMayHaveGoneThroughReadsAsUnderWayWithWhereToLookRatherThanFailed() {
        val order = status(
            operation("close", PERPS_OPERATION_FAILED),
            recordedStatus = "Check your positions",
            isStopped = true,
            isUncertain = true
        )
        assertNull(order.badge)
        assertNull(order.caption)
        assertEquals("\$perps_activity_closing", order.title)
        assertEquals("Check your positions", order.message)
        assertEquals(MessageStyle.CAUTION, order.messageStyle)

        // A filled close whose withdrawal may have been sent
        val withdrawal = status(
            operation("close", PERPS_OPERATION_COMPLETED),
            recordedStatus = "Check wallet activity",
            isStopped = true,
            hasReceipt = true,
            isUncertain = true
        )
        assertNull(withdrawal.badge)
        assertNull(withdrawal.caption)
        // It reads as the close it made, as its row in Activity does
        assertEquals("\$perps_activity_closed", withdrawal.title)
        assertEquals("Check wallet activity", withdrawal.message)

        // A saved balance withdrawal can say failed even though the SDK lost the response after submission.
        val balance = status(
            operation("withdraw", PERPS_OPERATION_FAILED),
            recordedStatus = "Check wallet activity",
            isStopped = true,
            isUncertain = true
        )
        assertNull(balance.badge)
        assertNull(balance.caption)
        assertNull(balance.actionTitle)
        assertEquals("Check wallet activity", balance.message)
        assertEquals(MessageStyle.CAUTION, balance.messageStyle)
    }

    @Test
    fun anOrderWaitingForTheUserReadsAsInProgressWithTheButtonToFinishIt() {
        val status = status(
            operation("close", PERPS_OPERATION_COMPLETED),
            recordedStatus = "Authorize the withdrawal",
            isAwaitingConfirmation = true
        )

        assertEquals(Badge.IN_PROGRESS, status.badge)
        assertEquals("Authorize the withdrawal", status.message)
        assertEquals(MessageStyle.NOTE, status.messageStyle)
        assertEquals("\$perps_operation_finish", status.actionTitle)
    }

    @Test
    fun aTradedOrderWaitingToAuthorizeItsWithdrawalReadsAsInProgressWithoutAFailedCaption() {
        val mirrored = longOperation(
            OPERATION_NEEDS_AUTHORIZATION,
            steps = listOf(step("trade", "done"), step("withdrawal", "pending"))
        ).mirroredPerpsOperation()!!
        assertEquals(PERPS_OPERATION_COMPLETED, mirrored.state)

        val status = status(
            mirrored,
            recordedStatus = "Authorize the withdrawal",
            isAwaitingConfirmation = true
        )
        assertEquals(Badge.IN_PROGRESS, status.badge)
        assertNull(status.caption)
        assertEquals("Authorize the withdrawal", status.message)
        assertEquals(MessageStyle.NOTE, status.messageStyle)
        assertEquals("\$perps_operation_finish", status.actionTitle)
    }

    @Test
    fun aCloseWaitingToAuthorizeItsWithdrawalBeforeItTradesDoesNotSayItDidNotClose() {
        val mirrored = longOperation(
            OPERATION_NEEDS_AUTHORIZATION,
            steps = listOf(step("withdrawal", "pending"), step("trade", "pending"))
        ).mirroredPerpsOperation()!!
        assertEquals(PERPS_OPERATION_FAILED, mirrored.state)

        val status = status(
            mirrored,
            recordedStatus = "Authorize the withdrawal",
            isAwaitingConfirmation = true
        )
        assertEquals(Badge.IN_PROGRESS, status.badge)
        assertNull(status.caption)
        assertEquals("\$perps_operation_finish", status.actionTitle)
    }

    @Test
    fun aCloseFilledInPartReadsAsAReduceSinceThePositionStaysOpen() {
        val close = longOperation(
            OPERATION_COMPLETED,
            order = MApiOperation.Order(
                kind = "close",
                assetId = "hyperliquid:hl:BTC",
                side = MApiPerpsSide.LONG,
                leverage = 2,
                amount = "10",
                result = MApiOperation.Order.Result(orderId = 7, isPartialFill = true)
            )
        )
        val mirrored = close.mirroredPerpsOperation()!!
        assertEquals("PerpsPartialFill", mirrored.error)
        assertEquals("\$perps_activity_reduced", status(mirrored).title)

        val withdrawing = close.copy(
            state = OPERATION_WAITING,
            steps = listOf(step("trade", "done"), step("withdrawal", "running"))
        )
        val saved = operation("close", PERPS_OPERATION_RUNNING)
        assertEquals(
            "\$perps_activity_reducing",
            status(withdrawing.mirroredPerpsOperation(saved)).title
        )
        assertEquals(
            "\$perps_activity_reducing",
            status(withdrawing.mirroredPerpsOperation()).title
        )
    }

    @Test
    fun anOrderWithAnUnknownOutcomeIsInProgressWithACaution() {
        val status = status(operation("open", PERPS_OPERATION_UNKNOWN))

        assertEquals(Badge.IN_PROGRESS, status.badge)
        assertEquals("PerpsExecutionUnknown", status.message)
        assertEquals(MessageStyle.CAUTION, status.messageStyle)
        assertNull(status.caption)
        assertNull(status.actionTitle)
    }

    @Test
    fun aPartialOrderIsOnHoldWithTheButtonToWithdrawWhatWasReleased() {
        val status = status(operation("close", PERPS_OPERATION_PARTIAL))

        assertEquals(Badge.HOLD, status.badge)
        assertEquals("PerpsWithdrawalPending", status.message)
        assertEquals(MessageStyle.CAUTION, status.messageStyle)
        assertEquals("PerpsWithdrawReleased", status.actionTitle)
    }

    @Test
    fun aCompletedTradeNeedsNoMessageUnlessItFilledInPartOrItsWithdrawalWasRejected() {
        val done = status(operation("open", PERPS_OPERATION_COMPLETED), hasReceipt = true)
        assertNull(done.badge)
        assertNull(done.message)

        val partialFill = status(
            operation("open", PERPS_OPERATION_COMPLETED, error = "PerpsPartialFill"),
            hasReceipt = true
        )
        assertEquals("PerpsPartialFill", partialFill.message)
        assertEquals(MessageStyle.CAUTION, partialFill.messageStyle)

        val rejected = status(
            operation("close", PERPS_OPERATION_COMPLETED, error = "PerpsWithdrawalRejected: limit"),
            hasReceipt = true
        )
        assertEquals("PerpsWithdrawalRejected", rejected.message)
        assertEquals(MessageStyle.CAUTION, rejected.messageStyle)
        assertNull(rejected.badge)
    }

    @Test
    fun aRunningOrderShowsWhatItsLongOperationSaysOrElseThatItIsProcessing() {
        val running = status(operation("open", PERPS_OPERATION_RUNNING))
        assertEquals(Badge.IN_PROGRESS, running.badge)
        assertEquals("PerpsProcessing", running.message)
        assertEquals(MessageStyle.NOTE, running.messageStyle)

        assertEquals(
            "Waiting for the deposit",
            status(
                operation("open", PERPS_OPERATION_RUNNING),
                recordedStatus = "Waiting for the deposit"
            ).message
        )
    }

    @Test
    fun noOperationReadsAsUnavailable() {
        val status = status(null)

        assertEquals("PerpsOperationStatus", status.title)
        assertNull(status.badge)
        assertEquals("Unavailable", status.message)
    }

    private fun status(
        operation: MApiPerpsOperation?,
        recordedStatus: String? = null,
        isAwaitingConfirmation: Boolean = false,
        isStopped: Boolean = false,
        hasReceipt: Boolean = false,
        isUncertain: Boolean = false
    ) = FuturesOperationStatus(
        operation,
        symbol = "BTC",
        hasAmount = true,
        recordedStatus = recordedStatus,
        isAwaitingConfirmation = isAwaitingConfirmation,
        isStopped = isStopped,
        hasReceipt = hasReceipt,
        isUncertain = isUncertain
    )

    private fun operation(kind: String, state: String, error: String? = null) = MApiPerpsOperation(
        id = "operation",
        accountId = "account",
        assetId = "hyperliquid:hl:BTC",
        kind = kind,
        state = state,
        stage = if (state == PERPS_OPERATION_RUNNING) "trade" else "finished",
        createdAt = 1_000,
        error = error
    )

    private fun step(id: String, state: String) = MApiOperation.Step(id, state)

    private fun longOperation(
        state: String,
        steps: List<MApiOperation.Step> = emptyList(),
        error: MApiOperation.Failure? = null,
        kind: String = OPERATION_KIND_PERPS_ORDER,
        order: MApiOperation.Order? = MApiOperation.Order(
            kind = "close",
            assetId = "hyperliquid:hl:BTC",
            side = MApiPerpsSide.LONG,
            leverage = 2,
            amount = "10"
        )
    ) = MApiOperation(
        id = "operation",
        kind = kind,
        accountId = "account",
        state = state,
        steps = steps,
        createdAt = 1_000,
        error = error,
        order = order
    )
}
