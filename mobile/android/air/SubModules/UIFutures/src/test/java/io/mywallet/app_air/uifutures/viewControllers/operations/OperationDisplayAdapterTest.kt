package io.mywallet.app_air.uifutures.viewControllers.operations

import io.mywallet.app_air.uicomponents.commonViews.cells.activity.PerpsActivityRow
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesActivityEntry
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesOperationActivity
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayData.Phase
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayData.StepState
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayData.StepState.ACTIVE
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayData.StepState.DONE
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayData.StepState.FAILED
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayData.StepState.NEEDS_ACTION
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayData.StepState.PENDING
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayData.StepState.UNKNOWN
import io.mywallet.app_air.uifutures.viewControllers.withPerpsCache
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.ApiFuturesActivityOperation
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFill
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.MApiTransaction
import io.mywallet.app_air.walletcore.moshi.OPERATION_CANCELLED
import io.mywallet.app_air.walletcore.moshi.OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.OPERATION_FAILED
import io.mywallet.app_air.walletcore.moshi.OPERATION_KIND_FUTURES_ROUTE_ORDER
import io.mywallet.app_air.walletcore.moshi.OPERATION_KIND_PERPS_ORDER
import io.mywallet.app_air.walletcore.moshi.OPERATION_KIND_SWAP_ROUTE
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_ATTENTION
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_AUTHORIZATION
import io.mywallet.app_air.walletcore.moshi.OPERATION_RUNNING
import io.mywallet.app_air.walletcore.moshi.OPERATION_WAITING
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.PerpsWithdrawalStop
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.OperationsStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class OperationDisplayAdapterTest {
    private var wasFuturesEnabled = false
    private var wasAssetsCacheRead = false

    @Before
    fun enableFutures() {
        wasFuturesEnabled = readFlag(ConfigStore::class.java, "isFuturesEnabled")
        wasAssetsCacheRead = readFlag(PerpsStore::class.java, "isAssetsCacheRead")
        setFuturesEnabled(true)
        // No catalogue cache to read without the app's storage; titles then name the venue's coin
        setFlag(PerpsStore::class.java, "isAssetsCacheRead", true)
    }

    @After
    fun restoreStores() {
        setFuturesEnabled(wasFuturesEnabled)
        setFlag(PerpsStore::class.java, "isAssetsCacheRead", wasAssetsCacheRead)
    }

    @Test
    fun aWalletDepositOnlyPicksTheTradeOfItsSideAfterExecution() {
        val history = """
            [{"coin":"BTC","activityId":"earlier","assetId":"hyperliquid:hl:BTC",
              "positionSide":"long","eventKind":"opened","time":1000000}]
        """.trimIndent()
        val opening =
            ApiFuturesActivityOperation("open", "new", "hyperliquid:hl:BTC", MApiPerpsSide.SHORT)
        val pending = MApiTransaction.Perps(
            id = "other::backend-perps", timestamp = 1120000, status = "pendingTrusted",
            direction = "deposit", amount = "20", tokenId = PERPS_PAYMENT_TOKEN_ID,
            stage = "pending", source = "bridge", operation = opening
        )
        withPerpsCache("perpsActivities.account", history) {
            assertEquals(MApiPerpsSide.SHORT, PerpsStore.fillOf("account", pending)?.resolvedSide)
            val settled = pending.copy(status = "completed", stage = "executed")
            assertNull(PerpsStore.tradeOf("account", settled))
            val long = pending.copy(operation = opening.copy(side = MApiPerpsSide.LONG))
            assertNull(PerpsStore.tradeOf("account", long))
            val executed = long.copy(status = "completed", stage = "executed")
            assertEquals("earlier", PerpsStore.tradeOf("account", executed)?.activityId)
        }
    }

    @Test
    fun aPendingWithdrawalMatchesItsClosingTradeWithoutAnOrderId() {
        val history = """
            [{"coin":"BTC","activityId":"filled-close","assetId":"hyperliquid:hl:BTC",
              "positionSide":"long","eventKind":"closed","time":1000000,"netPnl":"3.25"}]
        """.trimIndent()
        val withdrawal = MApiTransaction.Perps(
            id = "withdrawal::backend-perps",
            timestamp = 1120000,
            status = "pendingTrusted",
            direction = "withdraw",
            amount = "103.05",
            tokenId = PERPS_PAYMENT_TOKEN_ID,
            stage = "withdrawPending",
            operation = ApiFuturesActivityOperation(
                "close",
                "position",
                "hyperliquid:hl:BTC",
                MApiPerpsSide.LONG
            )
        )
        withPerpsCache("perpsActivities.account", history) {
            val trade = PerpsStore.tradeOf("account", withdrawal)
            assertEquals("filled-close", trade?.activityId)
            assertEquals(3.25, trade?.realizedPnl)
        }
    }

    @Test
    fun aPartialReductionDoesNotClaimTheEntirePositionsUnrealizedProfit() {
        val records = """
            [{"id":"operation","accountId":"account","assetId":"hyperliquid:hl:BTC",
              "kind":"reduce","state":"running","stage":"trade","createdAt":1000,
              "reviewedQuote":{"id":"q","accountId":"account","assetId":"hyperliquid:hl:BTC",
                "kind":"reduce","side":"long","leverage":2,"inputAmount":"800","collateral":"800",
                "previousCollateral":"1000","size":"0.016","previousSize":"0.02","markPrice":"105000",
                "notional":"1680","profitLoss":"100","paymentAmount":"0","bridgeFee":"0.2",
                "expiresAt":61000,"createdAt":1000}}]
        """.trimIndent()
        withPerpsCache("account", records) {
            assertEquals(
                "100",
                PerpsStore.operation("account", "operation")?.reviewedQuote?.profitLoss
            )
            val row = FuturesOperationActivity.fromOperation(order("reduce"))!!
            assertNull(row.expectedProfitLoss)
            assertNull(row.captionKey)
            assertEquals(10.0, row.amount!!, 1e-9)
        }
    }

    @Test
    fun anOrderPaidFromTheWalletShowsOnThePageOfTheTokenItPaidWith() {
        val paidWithTon = order("open", deposit = deposit(TON))

        assertTrue(OperationDisplayAdapter.movesToken(paidWithTon, TON))
        assertFalse(OperationDisplayAdapter.movesToken(paidWithTon, PERPS_PAYMENT_TOKEN_ID))
        assertTrue(
            OperationDisplayAdapter.movesToken(
                order("increase", deposit = deposit(PERPS_PAYMENT_TOKEN_ID)),
                PERPS_PAYMENT_TOKEN_ID
            )
        )
    }

    @Test
    fun anExitOrAWithdrawalShowsOnTheUsdcPageItPaysInto() {
        listOf("close", "reduce", "withdraw").forEach { kind ->
            val exit = order(kind)
            assertTrue(kind, OperationDisplayAdapter.movesToken(exit, PERPS_PAYMENT_TOKEN_ID))
            assertFalse(kind, OperationDisplayAdapter.movesToken(exit, TON))
        }
    }

    @Test
    fun aStoppedOrCancelledOperationReadsAsFailedAndAnUnknownStateAsInProgress() {
        assertEquals(
            Phase.NEEDS_ACTION,
            OperationDisplayAdapter.phase(OPERATION_NEEDS_AUTHORIZATION)
        )
        assertEquals(Phase.COMPLETED, OperationDisplayAdapter.phase(OPERATION_COMPLETED))
        listOf(OPERATION_NEEDS_ATTENTION, OPERATION_FAILED, OPERATION_CANCELLED).forEach {
            assertEquals(it, Phase.FAILED, OperationDisplayAdapter.phase(it))
        }
        listOf(OPERATION_RUNNING, OPERATION_WAITING, "somethingNew").forEach {
            assertEquals(it, Phase.IN_PROGRESS, OperationDisplayAdapter.phase(it))
        }
    }

    @Test
    fun aRunningStepCountsAsHalfDone() {
        val operation = order(
            "open",
            deposit = deposit(TON),
            steps = listOf(step("deposit", "done"), step("trade", "running"))
        )

        assertEquals(0.75, OperationDisplayAdapter.progress(operation), 1e-9)
        assertEquals(
            1.0,
            OperationDisplayAdapter.progress(operation.copy(state = OPERATION_COMPLETED)),
            1e-9
        )
    }

    @Test
    fun aRunningOrderNamesItsLeverageSideAndMarketAndTheStepItIsOn() {
        val awaitingArrival = OperationDisplayAdapter.make(
            order(
                "open",
                deposit = deposit(TON),
                steps = listOf(step("deposit", "done"), step("trade", "pending"))
            )
        )!!

        assertEquals(Phase.IN_PROGRESS, awaitingArrival.phase)
        assertEquals("Opening 2x \$perps_feedback_long BTC", awaitingArrival.title)
        assertEquals("\$operation_step_arrival", awaitingArrival.status)
        assertNull(awaitingArrival.actionTitle)

        val withdrawing = OperationDisplayAdapter.make(
            order("close", steps = listOf(step("trade", "done"), step("withdrawal", "running")))
        )!!
        assertEquals("\$operation_step_withdraw", withdrawing.status)
        assertEquals("PerpsWithdrawalToWallet", withdrawing.subtitle)
    }

    @Test
    fun anExitThatTradedButWhoseWithdrawalMayHaveGoneReadsAsWhileItRanAndTellsToCheckActivity() {
        val display = OperationDisplayAdapter.make(
            order(
                "close",
                state = OPERATION_NEEDS_ATTENTION,
                steps = listOf(step("trade", "done"), step("withdrawal", "failed")),
                errorCode = "withdrawal_uncertain"
            )
        )!!

        assertEquals(Phase.FAILED, display.phase)
        assertEquals("\$operation_check_activity", display.status)
        // What may have been sent isn't offered again, nor put away, and its banner and card name
        // it as while it ran, with the neutral mark
        assertNull(display.actionTitle)
        assertTrue(display.isOutcomeUnknown)
        assertEquals("Closing 2x \$perps_feedback_long BTC", display.title)
        assertEquals(Phase.NEEDS_ACTION, display.shownPhase)
    }

    @Test
    fun anOperationTheBackendStillFollowsOffersNoButtonOnAnySurface() {
        val display = OperationDisplayAdapter.make(
            order(
                "open",
                state = OPERATION_NEEDS_ATTENTION,
                steps = listOf(step("trade", "running"))
            ).copy(isOutcomePending = true)
        )!!

        assertTrue(display.isOutcomeUnknown)
        assertNull(display.actionTitle)
    }

    @Test
    fun anExitThatTradedButWhoseWithdrawalFailedNamesTheWithdrawal() {
        val withAmount = OperationDisplayAdapter.make(
            order(
                "reduce",
                state = OPERATION_NEEDS_ATTENTION,
                steps = listOf(step("trade", "done"), step("withdrawal", "failed")),
                errorCode = "withdrawal_failed",
                withdrawalAmount = "12"
            )
        )!!
        assertEquals("\$operation_withdrawal_failed_title", withAmount.title)
        assertFalse(withAmount.isOutcomeUnknown)

        // The order's amount is the quote's estimate, so a withdrawal of an amount not known reads without one
        val withoutAmount = OperationDisplayAdapter.make(
            order(
                "reduce",
                state = OPERATION_NEEDS_ATTENTION,
                steps = listOf(step("trade", "done"), step("withdrawal", "failed")),
                errorCode = "withdrawal_failed"
            )
        )!!
        assertEquals("PerpsWithdrawalFailedTitle", withoutAmount.title)

        // Hidden amounts leave it out of the title, which the banner and the toast also read aloud
        setFlag(WGlobalStorage::class.java, "_isSensitiveDataProtectionOn", true)
        try {
            val hidden = OperationDisplayAdapter.make(
                order(
                    "reduce",
                    state = OPERATION_NEEDS_ATTENTION,
                    steps = listOf(step("trade", "done"), step("withdrawal", "failed")),
                    errorCode = "withdrawal_failed",
                    withdrawalAmount = "12"
                )
            )!!
            assertEquals("PerpsWithdrawalFailedTitle", hidden.title)
            // A withdrawal of the balance, with no trade before it, hides its amount as well
            val balanceWithdrawal = OperationDisplayAdapter.make(
                order(
                    "withdraw",
                    state = OPERATION_FAILED,
                    steps = listOf(step("withdrawal", "failed")),
                    errorCode = "withdrawal_failed"
                )
            )!!
            assertEquals("PerpsWithdrawalFailedTitle", balanceWithdrawal.title)
        } finally {
            setFlag(WGlobalStorage::class.java, "_isSensitiveDataProtectionOn", false)
        }
    }

    @Test
    fun aPartialCloseKeepsThePositionOpenWhileItsWithdrawalWaitsForAuthorization() {
        withPerpsCache("perpsActivities.account", "[]") {
            val close = order(
                "close",
                state = OPERATION_NEEDS_AUTHORIZATION,
                steps = listOf(step("trade", "done"), step("withdrawal", "pending")),
                withdrawalAmount = "4"
            )
            val partial = close.copy(
                order = close.order!!.copy(
                    result = MApiOperation.Order.Result(orderId = 7, isPartialFill = true)
                )
            )

            val waiting = FuturesOperationActivity.fromOperation(partial, emptyList())!!
            assertEquals("\$perps_activity_reducing", waiting.title)
            // The estimate for closing the entire position no longer applies
            assertNull(waiting.amount)

            val stopped = partial.copy(
                state = OPERATION_NEEDS_ATTENTION,
                steps = listOf(step("trade", "done"), step("withdrawal", "failed")),
                error = MApiOperation.Failure("withdrawal_uncertain")
            )
            // It traded, so it lists as the reduce it made, which tells where to look for its proceeds, as on Classic
            val reduced = FuturesOperationActivity.fromOperation(stopped, emptyList())!!
            assertEquals("\$perps_activity_reduced", reduced.title)
            assertEquals(PerpsWithdrawalStop.UNCERTAIN, reduced.withdrawalStop)
            assertEquals("\$operation_check_activity", reduced.statusKey)
            assertNull(reduced.amount)
            assertFalse(reduced.isFailed)
        }
    }

    @Test
    fun aBalanceWithdrawalWithAnUnknownOutcomeKeepsItsAmountHidden() {
        val withdrawal = order(
            "withdraw",
            state = OPERATION_NEEDS_ATTENTION,
            steps = listOf(step("withdrawal", "failed")),
            errorCode = "withdrawal_uncertain"
        )
        setFlag(WGlobalStorage::class.java, "_isSensitiveDataProtectionOn", true)
        try {
            val display = OperationDisplayAdapter.make(withdrawal)!!
            // Named as while it ran, its amount a mask
            assertEquals("\$operation_withdrawing_title", display.title)
            assertEquals(Phase.NEEDS_ACTION, display.shownPhase)
            assertEquals("\$operation_check_activity", display.status)
        } finally {
            setFlag(WGlobalStorage::class.java, "_isSensitiveDataProtectionOn", false)
        }
    }

    // The worked examples E1-E9 of the plan's states, the same on every platform
    @Test
    fun thePlanShowsWhereTheOperationStandsAndHowItStopped() {
        val examples = listOf(
            PlanExample(
                OPERATION_RUNNING,
                null,
                listOf("running", "pending", "pending", "pending"),
                listOf(ACTIVE, PENDING, PENDING, PENDING)
            ),
            PlanExample(
                OPERATION_WAITING,
                null,
                listOf("done", "running", "pending", "pending"),
                listOf(DONE, ACTIVE, PENDING, PENDING)
            ),
            PlanExample(
                OPERATION_NEEDS_AUTHORIZATION,
                null,
                listOf("done", "done", "running", "pending"),
                listOf(DONE, DONE, NEEDS_ACTION, PENDING)
            ),
            PlanExample(
                OPERATION_RUNNING,
                null,
                listOf("done", "done", "done", "running"),
                listOf(DONE, DONE, DONE, ACTIVE)
            ),
            PlanExample(
                OPERATION_NEEDS_ATTENTION,
                "buy_uncertain",
                listOf("done", "done", "done", "failed"),
                listOf(DONE, DONE, DONE, UNKNOWN)
            ),
            PlanExample(
                OPERATION_NEEDS_ATTENTION,
                "price_moved",
                listOf("done", "done", "failed", "pending"),
                listOf(DONE, DONE, FAILED, PENDING)
            ),
            PlanExample(
                OPERATION_FAILED,
                "deposit_failed",
                listOf("failed", "failed", "pending", "pending"),
                listOf(FAILED, PENDING, PENDING, PENDING)
            ),
            PlanExample(
                OPERATION_COMPLETED,
                null,
                listOf("done", "done", "done", "done"),
                listOf(DONE, DONE, DONE, DONE)
            ),
            PlanExample(
                OPERATION_NEEDS_ATTENTION,
                "deposit_uncertain",
                listOf("failed", "pending", "pending", "pending"),
                listOf(UNKNOWN, PENDING, PENDING, PENDING)
            )
        )
        val ids = listOf("deposit", "arrival", "buy", "settlement")
        examples.forEachIndexed { index, example ->
            val plan = OperationDisplayAdapter.steps(
                MApiOperation(
                    id = "operation",
                    kind = "sample",
                    accountId = "account",
                    state = example.state,
                    steps = ids.zip(example.stepStates, ::step),
                    error = example.errorCode?.let { MApiOperation.Failure(it) }
                )
            )

            assertEquals("E${index + 1}", example.expected, plan.map { it.state })
            assertEquals("E${index + 1}", ids, plan.map { it.id })
        }
    }

    @Test
    fun anExitThatTradedButWhoseWithdrawalStoppedIsOneCloseRowTellingTheStop() {
        val history = """
            [{"coin":"BTC","activityId":"trade-7","assetId":"hyperliquid:hl:BTC","oid":7,
              "positionSide":"long","eventKind":"closed","time":500,"netPnl":"-1.5"}]
        """.trimIndent()
        fun stopped(kind: String, errorCode: String, orderId: Long) =
            FuturesOperationActivity.fromOperation(
                order(
                    kind,
                    state = OPERATION_NEEDS_ATTENTION,
                    steps = listOf(step("trade", "done"), step("withdrawal", "failed")),
                    errorCode = errorCode,
                    withdrawalAmount = "12.5",
                    result = MApiOperation.Order.Result(orderId)
                )
            )!!
        withPerpsCache("perpsActivities.account", history) {
            val failed = stopped("close", "withdrawal_failed", 7)
            val uncertain = stopped("reduce", "withdrawal_uncertain", 8)
            // Each reads as the close or the reduce that happened, not as a withdrawal
            assertEquals("\$perps_activity_closed", failed.title)
            assertEquals(PerpsActivityRow.Kind.CLOSE, failed.kind)
            assertEquals("PerpsWithdrawalFailedTitle", failed.statusKey)
            assertTrue(failed.isFailed)
            assertEquals("\$perps_activity_reduced", uncertain.title)
            assertEquals("\$operation_check_activity", uncertain.statusKey)
            // Its withdrawal may have gone through, so it is neither red nor under way
            assertFalse(uncertain.isFailed)
            assertFalse(uncertain.hasCornerIcon)

            // The close the history has lists as its trade, which tells the stop; the reduce it lacks as its order
            val merged = FuturesActivityEntry.merge(
                listOf(uncertain, failed),
                PerpsStore.activitiesFor("account")!!
            )
            assertEquals(2, merged.size)
            assertEquals("operation:operation", merged[0].key)
            val trade = merged[1] as FuturesActivityEntry.Trade
            assertEquals("trade-7", trade.fill.activityId)
            assertEquals(PerpsWithdrawalStop.FAILED, trade.withdrawalStop)
        }
    }

    @Test
    fun aWalletCloseThatBroughtNothingTellsHowTheWithdrawalOfItsOrderStopped() {
        fun stopped(id: String, errorCode: String, orderId: Long, createdAt: Long) = order(
            "close",
            state = OPERATION_NEEDS_ATTENTION,
            steps = listOf(step("trade", "done"), step("withdrawal", "failed")),
            errorCode = errorCode,
            result = MApiOperation.Order.Result(orderId)
        ).copy(id = id, createdAt = createdAt)
        fun row(orderId: Long?, timestamp: Long, stage: String = "executed") =
            MApiTransaction.Perps(
                id = "row-$timestamp::backend-perps",
                timestamp = timestamp,
                status = "completed",
                direction = "withdraw",
                amount = "0",
                tokenId = PERPS_PAYMENT_TOKEN_ID,
                stage = stage,
                operation = ApiFuturesActivityOperation(
                    "close",
                    "position",
                    "hyperliquid:hl:BTC",
                    MApiPerpsSide.LONG,
                    orderId = orderId
                )
            )
        val orders = listOf(
            stopped("failed", "withdrawal_failed", orderId = 9, createdAt = 1_000_000),
            stopped("uncertain", "withdrawal_uncertain", orderId = 10, createdAt = 2_000_000)
        )
        withOperations("account", orders) {
            assertEquals(
                PerpsWithdrawalStop.FAILED,
                PerpsStore.withdrawalStop("account", row(9, 1_020_000))
            )
            assertEquals(
                PerpsWithdrawalStop.UNCERTAIN,
                PerpsStore.withdrawalStop("account", row(10, 2_020_000))
            )
            // Without its order ID, the row takes the order of its kind placed nearest to it
            assertEquals(
                PerpsWithdrawalStop.FAILED,
                PerpsStore.withdrawalStop("account", row(null, 1_060_000))
            )
            // A row that brought its proceeds to the wallet, one of another order, or one made more than five minutes
            // away tells nothing
            assertNull(PerpsStore.withdrawalStop("account", row(9, 1_020_000, stage = "withdrawn")))
            assertNull(PerpsStore.withdrawalStop("account", row(11, 1_000_000)))
            assertNull(PerpsStore.withdrawalStop("account", row(null, 1_400_000)))
        }
    }

    @Test
    fun ordersStandAmongTheTradesByTimeAndAboveATradeOfTheSameTime() {
        val merged = FuturesActivityEntry.merge(
            listOf(row("running", time = 600), row("stopped", time = 400), row("tied", time = 100)),
            listOf(trade("t500", time = 500), trade("t300", time = 300), trade("t100", time = 100))
        )

        assertEquals(
            listOf(
                "operation:running",
                "t500",
                "operation:stopped",
                "t300",
                "operation:tied",
                "t100"
            ),
            merged.map { it.key }
        )
    }

    @Test
    fun aFailedOrderTellsWhereItsFundsAre() {
        val open = OperationDisplayAdapter.make(
            order(
                "open",
                deposit = deposit(TON),
                state = OPERATION_NEEDS_ATTENTION,
                steps = listOf(step("deposit", "done"), step("trade", "failed")),
                errorCode = "order_failed"
            )
        )!!
        assertEquals("Position Didn't Open", open.title)
        // The deposit reached the Futures balance
        assertEquals("\$perps_operation_in_balance", open.status)

        val close = OperationDisplayAdapter.make(
            order(
                "close",
                state = OPERATION_NEEDS_ATTENTION,
                steps = listOf(step("trade", "failed")),
                errorCode = "order_failed"
            )
        )!!
        assertEquals("Position Didn't Close", close.title)
        assertEquals("\$perps_operation_nothing_changed", close.status)
        assertFalse(close.isOutcomeUnknown)
        assertEquals(Phase.FAILED, close.shownPhase)

        val mayHaveClosed = OperationDisplayAdapter.make(
            order(
                "close",
                state = OPERATION_NEEDS_ATTENTION,
                steps = listOf(step("trade", "failed")),
                errorCode = "order_uncertain"
            )
        )!!
        assertEquals("\$operation_check_positions", mayHaveClosed.status)
        assertTrue(mayHaveClosed.isOutcomeUnknown)
        assertEquals("Closing 2x \$perps_feedback_long BTC", mayHaveClosed.title)

        val notSent = OperationDisplayAdapter.make(
            order("open", deposit = deposit(TON), state = OPERATION_FAILED, errorCode = "not_sent")
        )!!
        assertEquals("\$operation_nothing_spent", notSent.status)
    }

    @Test
    fun activityLeavesOutTheUnsentOrderOfARouteThatSwapped() {
        val unsent = order("open", state = OPERATION_FAILED, errorCode = "not_sent")
        val nested = unsent.copy(
            id = "nested",
            fields = mapOf("order" to mapOf("route" to mapOf("operationId" to "route")))
        )
        withPerpsCache("account", "[]") {
            withOperations("account", listOf(nested, unsent.copy(id = "direct"))) {
                val rows = FuturesOperationActivity.make("account")
                assertEquals(listOf("direct"), rows.map { it.id })
            }
        }
    }

    @Test
    fun aRefusedOrderThatMovedNoFundsNamesTheRegionOrSaysNothingChanged() {
        fun status(kind: String, reason: String, deposit: MApiOperation.Order.Deposit? = null) =
            OperationDisplayAdapter.make(
                order(
                    kind,
                    deposit = deposit,
                    state = OPERATION_FAILED,
                    errorCode = "order_failed",
                    errorMessage = reason
                )
            )!!.status

        listOf("marginRemoval", "marginTopUp").forEach { kind ->
            assertEquals(
                kind,
                "\$perps_operation_nothing_changed",
                status(kind, "PerpsOrderRejected")
            )
        }
        listOf("marginRemoval", "close").forEach { kind ->
            listOf("PerpsRegionCloseOnly", "PerpsRegionRestricted").forEach { code ->
                assertEquals(kind, code, status(kind, code))
            }
        }
        // The deposit reached the Futures balance, whatever refused the order
        assertEquals(
            "\$perps_operation_in_balance",
            status("marginTopUp", "PerpsRegionRestricted", deposit(TON))
        )
    }

    @Test
    fun aCompletedExitShowsWhatReachedTheWalletOrThatItStayedInTheBalance() {
        val withdrawn = OperationDisplayAdapter.make(
            order("reduce", state = OPERATION_COMPLETED, withdrawalAmount = "12.5")
        )!!
        assertEquals("Position Reduced", withdrawn.title)
        assertEquals("12.5 USDC", withdrawn.status)

        val kept = OperationDisplayAdapter.make(order("close", state = OPERATION_COMPLETED))!!
        assertEquals("\$perps_operation_in_balance", kept.status)

        val opened = OperationDisplayAdapter.make(
            order("open", deposit = deposit(TON), state = OPERATION_COMPLETED)
        )!!
        assertEquals("2x \$perps_feedback_long BTC Opened", opened.title)
        // The order's amount, not what its deposit sent
        assertEquals("10 USDC", opened.status)
    }

    @Test
    fun hiddenAmountsReadAsAMaskInTheBanner() {
        fun failedWithdrawal() = OperationDisplayAdapter.make(
            order("withdraw", state = OPERATION_FAILED, errorCode = "withdrawal_failed")
        )!!
        assertEquals("\$operation_withdrawal_failed_title", failedWithdrawal().title)
        val flag = "_isSensitiveDataProtectionOn"
        val wasHidden = readFlag(WGlobalStorage::class.java, flag)
        setFlag(WGlobalStorage::class.java, flag, true)
        try {
            val opened = OperationDisplayAdapter.make(
                order("open", deposit = deposit(TON), state = OPERATION_COMPLETED)
            )!!
            assertEquals("*** TOKEN", opened.subtitle)
            assertEquals("***", opened.status)
            val withdrawn = OperationDisplayAdapter.make(
                order("reduce", state = OPERATION_COMPLETED, withdrawalAmount = "12.5")
            )!!
            assertEquals("***", withdrawn.status)
            // A failed withdrawal names no amount, as its toast doesn't
            assertEquals("PerpsWithdrawalFailedTitle", failedWithdrawal().title)
        } finally {
            setFlag(WGlobalStorage::class.java, flag, wasHidden)
        }
    }

    @Test
    fun onlyAnExitStopsAtSendingItsProceeds() {
        val traded = listOf(step("trade", "done"), step("withdrawal", "failed"))
        // An opening that stopped after its trade failed as itself, as on iOS
        val opening = order(
            "open",
            state = OPERATION_NEEDS_ATTENTION,
            steps = traded,
            errorCode = "order_failed"
        )
        assertEquals(null, opening.perpsWithdrawalStop)
        val closing = order(
            "close",
            state = OPERATION_NEEDS_ATTENTION,
            steps = traded,
            errorCode = "withdrawal_failed"
        )
        assertEquals(PerpsWithdrawalStop.FAILED, closing.perpsWithdrawalStop)
    }

    @Test
    fun aFilledExitWhoseWithdrawalFailedNamesWhatDidNotReachTheWallet() {
        fun banner() = OperationDisplayAdapter.make(
            order(
                "close",
                state = OPERATION_NEEDS_ATTENTION,
                steps = listOf(step("trade", "done"), step("withdrawal", "failed")),
                errorCode = "withdrawal_failed",
                withdrawalAmount = "12.5"
            )
        )!!
        assertEquals("\$operation_withdrawal_failed_title", banner().title)
        val flag = "_isSensitiveDataProtectionOn"
        val wasHidden = readFlag(WGlobalStorage::class.java, flag)
        setFlag(WGlobalStorage::class.java, flag, true)
        try {
            assertEquals("PerpsWithdrawalFailedTitle", banner().title)
        } finally {
            setFlag(WGlobalStorage::class.java, flag, wasHidden)
        }
        // The toast masks what it would tell, as on iOS and Classic
        val history = """
            [{"coin":"BTC","activityId":"trade-7","assetId":"hyperliquid:hl:BTC","oid":7,
              "positionSide":"long","eventKind":"closed","time":1000000,"netPnl":"-1.5"}]
        """.trimIndent()
        withPerpsCache("perpsActivities.account", history) {
            // The storage this sets up starts with amounts shown
            setFlag(WGlobalStorage::class.java, flag, true)
            try {
                val closed = order(
                    "close",
                    state = OPERATION_COMPLETED,
                    result = MApiOperation.Order.Result(7)
                )
                val lines = OperationDisplayAdapter.perpsResultLines(closed)!!
                assertTrue(lines.second.endsWith("· ***"))
            } finally {
                setFlag(WGlobalStorage::class.java, flag, wasHidden)
            }
        }
    }

    @Test
    fun aFailedOrderListsAsItsTradeOnceTheHistoryHasItAlsoAfterItsBannerIsClosed() {
        withPerpsCache("perpsActivities.account", "[]") {
            val trade = MApiPerpsFill(
                activityId = "trade-7",
                assetId = "hyperliquid:hl:BTC",
                coin = "BTC",
                oid = 7,
                time = 500,
                status = "failed"
            )
            // Closing the banner cancels the stopped order
            listOf(OPERATION_NEEDS_ATTENTION, OPERATION_CANCELLED).forEach { state ->
                val failed = FuturesOperationActivity.fromOperation(
                    order(
                        "open",
                        deposit = deposit(TON),
                        state = state,
                        steps = listOf(step("deposit", "done"), step("trade", "failed")),
                        errorCode = "order_failed",
                        result = MApiOperation.Order.Result(7)
                    )
                )!!
                assertTrue(state, failed.isFailed)
                assertEquals(state, "Failed", failed.statusKey)
                // It shows what it was to put in, as an opening under way does, and so does its failed trade
                assertEquals(state, "Invested", failed.captionKey)
                val merged = FuturesActivityEntry.merge(listOf(failed), listOf(trade))
                assertEquals(state, listOf("trade-7"), merged.map { it.key })
                assertEquals(
                    state,
                    failed,
                    (merged[0] as FuturesActivityEntry.Trade).failedOrder
                )
            }
        }
    }

    @Test
    fun aFailedCloseShowsTheResultItsReviewExpectedOrNothingWithoutAReview() {
        val records = """
            [{"id":"operation","accountId":"account","assetId":"hyperliquid:hl:BTC",
              "kind":"close","state":"failed","stage":"finished","createdAt":1000,
              "reviewedQuote":{"id":"q","accountId":"account","assetId":"hyperliquid:hl:BTC",
                "kind":"close","side":"long","leverage":2,"inputAmount":"0","collateral":"0",
                "size":"0","markPrice":"105000","notional":"0","profitLoss":"-1.25",
                "paymentAmount":"0","bridgeFee":"0.2","expiresAt":61000,"createdAt":1000}}]
        """.trimIndent()
        val failedClose = order(
            "close",
            state = OPERATION_NEEDS_ATTENTION,
            steps = listOf(step("trade", "failed"), step("withdrawal", "pending")),
            errorCode = "order_failed"
        )
        withPerpsCache("account", records) {
            val row = FuturesOperationActivity.fromOperation(failedClose)!!
            assertTrue(row.isFailed)
            assertEquals(-1.25, row.expectedProfitLoss!!, 1e-9)
            assertEquals("Est. Loss", row.captionKey)
        }
        withPerpsCache("account", "[]") {
            val row = FuturesOperationActivity.fromOperation(failedClose)!!
            assertEquals("", row.amountText)
            assertNull(row.captionKey)
        }
    }

    @Test
    fun aCloseFilledInPartOffersToCloseTheRestInANeutralBanner() {
        val partial = order(
            "close",
            state = OPERATION_COMPLETED,
            result = MApiOperation.Order.Result(orderId = 7, isPartialFill = true)
        )
        assertTrue(OperationDisplayAdapter.isPartialClose(partial))
        val display = OperationDisplayAdapter.make(partial)!!

        assertEquals("Position Partially Closed", display.title)
        assertEquals("\$perps_partial_close_rest_open", display.status)
        assertEquals("Close the Rest", display.actionTitle)
        assertEquals(Phase.COMPLETED, display.phase)
        assertEquals(Phase.NEEDS_ACTION, display.shownPhase)
        assertTrue(display.isClosable)

        val full = order(
            "close",
            state = OPERATION_COMPLETED,
            result = MApiOperation.Order.Result(orderId = 7)
        )
        assertFalse(OperationDisplayAdapter.isPartialClose(full))
        assertFalse(OperationDisplayAdapter.make(full)!!.isClosable)
    }

    @Test
    fun theToastOfAFinishedCloseTellsWhatItsTradeRealized() {
        val history = """
            [{"coin":"BTC","activityId":"trade-7","assetId":"hyperliquid:hl:BTC","oid":7,
              "positionSide":"long","eventKind":"closed","time":1000000,
              "netPnl":"-1.5","closedPnl":"-1.25"},
             {"coin":"BTC","activityId":"trade-8","assetId":"hyperliquid:hl:BTC","oid":8,
              "positionSide":"long","eventKind":"reduced","time":1000000,"closedPnl":"2.75"}]
        """.trimIndent()
        fun lines(orderId: Long, isPartialFill: Boolean = false): Pair<String, String> {
            val result = MApiOperation.Order.Result(orderId, isPartialFill)
            val operation = order("close", state = OPERATION_COMPLETED, result = result)
            return OperationDisplayAdapter.perpsResultLines(operation)!!
        }
        withPerpsCache("perpsActivities.account", history) {
            val closed = lines(7)
            assertEquals("Position Closed", closed.first)
            // After fees where the history knows them
            assertTrue(closed.second.startsWith("BTC 2x "))
            assertTrue(closed.second.contains("1.5"))
            assertFalse(closed.second.contains("1.25"))

            // A close filled in part says so, as its banner does, with what its trade realized
            val reduced = lines(8, isPartialFill = true)
            assertEquals("Position Partially Closed", reduced.first)
            assertTrue(reduced.second.contains("2.75"))

            // Until the history has its trade, only the position
            val waiting = lines(9, isPartialFill = true)
            assertEquals("Position Partially Closed", waiting.first)
            assertFalse(waiting.second.contains("·"))
        }
    }

    @Test
    fun anOrderWaitingForAuthorizationOffersToFinishIt() {
        val display = OperationDisplayAdapter.make(
            order("close", state = OPERATION_NEEDS_AUTHORIZATION)
        )!!

        assertEquals(Phase.NEEDS_ACTION, display.phase)
        assertEquals("\$perps_operation_finish", display.actionTitle)
        assertEquals("\$operation_step_authorize", display.status)
    }

    @Test
    fun futuresLeftOutOfTheConfigShowsNoOrder() {
        setFuturesEnabled(false)

        assertNull(OperationDisplayAdapter.make(order("open", deposit = deposit(TON))))
    }

    // The backend config sets it, through an init that notifies the app's observers
    private fun setFuturesEnabled(isEnabled: Boolean) =
        setFlag(ConfigStore::class.java, "isFuturesEnabled", isEnabled)

    // Static flags whose setters go through the app's storage or notify the app
    private fun readFlag(store: Class<*>, name: String) =
        store.getDeclaredField(name).apply { isAccessible = true }.getBoolean(null)

    private fun setFlag(store: Class<*>, name: String, value: Boolean) =
        store.getDeclaredField(name).apply { isAccessible = true }.setBoolean(null, value)

    @Test
    fun aCompletedOrderTellsWhatItDidToItsPositionInTheToastAsTheWebAndIosDo() {
        fun lines(kind: String, deposit: MApiOperation.Order.Deposit? = null) =
            OperationDisplayAdapter.perpsResultLines(
                order(kind, deposit = deposit, state = OPERATION_COMPLETED)
            )!!
        withPerpsCache("perpsActivities.account", "[]") {
            val opened = lines("open", deposit(TON))
            assertEquals("Position Opened", opened.first)
            assertTrue(opened.second.startsWith("BTC 2x "))
            assertTrue(opened.second.contains(" · ") && opened.second.contains("10"))

            val increased = lines("increase")
            assertEquals("Position Increased", increased.first)
            assertTrue(increased.second.contains(" · ") && increased.second.contains("10"))

            // A close whose trade and review are not read yet names its position alone
            val closed = lines("close")
            assertEquals("Position Closed", closed.first)
            assertTrue(closed.second.startsWith("BTC 2x "))
            assertFalse(closed.second.contains("·"))

            // The storage this sets up starts with amounts shown
            setFlag(WGlobalStorage::class.java, "_isSensitiveDataProtectionOn", true)
            try {
                assertTrue(lines("increase").second.endsWith(" · ***"))
            } finally {
                setFlag(WGlobalStorage::class.java, "_isSensitiveDataProtectionOn", false)
            }

            assertNull(OperationDisplayAdapter.perpsResultLines(order("increase")))
        }
    }

    // A route from a TON jetton through TON to a Solana token, read as the web reads it
    @Test
    fun aSwapRouteNamesEachHopWithItsVenueAndTheHopUnderWay() = withSwapRouteTexts {
        val running = OperationDisplayAdapter.make(
            swapRoute(OPERATION_RUNNING, listOf(step("hop1", "done"), step("hop2", "running")))
        )!!

        assertEquals(Phase.IN_PROGRESS, running.phase)
        assertEquals("Swapping DUST to GRAM", running.title)
        assertEquals("DUST → TON → GRAM", running.subtitle)
        assertEquals("Step TON → GRAM", running.status)
        assertNull(running.actionTitle)
        assertEquals(listOf("DUST → TON", "TON → GRAM"), running.steps.map { it.title })
        assertEquals(listOf(DONE, ACTIVE), running.steps.map { it.state })
        // The venue once the hop was built for one, and the amounts once it swapped and delivered
        assertEquals(
            listOf("DeDust · 100 DUST → 2.5 TON", "NEAR Intents"),
            running.steps.map { it.detail }
        )

        // The pages of the tokens it sells and buys show its banner, not the coin it goes through
        val operation = swapRoute(OPERATION_RUNNING, emptyList())
        assertTrue(OperationDisplayAdapter.movesToken(operation, DUST))
        assertTrue(OperationDisplayAdapter.movesToken(operation, GRAM))
        assertFalse(OperationDisplayAdapter.movesToken(operation, TON))

        val waiting = OperationDisplayAdapter.make(
            swapRoute(
                OPERATION_NEEDS_AUTHORIZATION,
                listOf(step("hop1", "done"), step("hop2", "pending"))
            )
        )!!
        assertEquals(Phase.NEEDS_ACTION, waiting.phase)
        assertEquals("Swapping DUST to GRAM", waiting.title)
        assertEquals("Confirm to continue the swap", waiting.status)
        assertEquals("Continue", waiting.actionTitle)
        assertEquals(listOf(DONE, NEEDS_ACTION), waiting.steps.map { it.state })

        val completed = OperationDisplayAdapter.make(
            swapRoute(
                OPERATION_COMPLETED,
                listOf(step("hop1", "done"), step("hop2", "done")),
                receivedAmount = "41.7"
            )
        )!!
        assertEquals("Swapped DUST to GRAM", completed.title)
        // What reached the wallet, not what was quoted
        assertEquals("41.7 GRAM", completed.status)
    }

    @Test
    fun aStoppedSwapRouteTellsWhyAndWhereItsFundsAre() = withSwapRouteTexts {
        val stopped = OperationDisplayAdapter.make(
            swapRoute(
                OPERATION_NEEDS_ATTENTION,
                listOf(step("hop1", "done"), step("hop2", "failed")),
                errorCode = "price_moved"
            )
        )!!
        assertEquals(Phase.FAILED, stopped.phase)
        assertEquals("Swap of DUST to GRAM stopped", stopped.title)
        // The first hop delivered, so its coin is what the wallet holds
        assertEquals(
            "The price moved past the slippage. 2.5 TON is in your wallet.",
            stopped.status
        )
        assertFalse(stopped.isOutcomeUnknown)
        assertEquals(listOf(DONE, FAILED), stopped.steps.map { it.state })

        val notSent = OperationDisplayAdapter.make(
            swapRoute(
                OPERATION_NEEDS_ATTENTION,
                listOf(step("hop1", "failed"), step("hop2", "pending")),
                errorCode = "hop_failed",
                isFirstHopDelivered = false
            )
        )!!
        // Nothing delivered, so the funds are still in the token it sells
        assertEquals("A step of the swap failed. 100 DUST is in your wallet.", notSent.status)

        val failed = OperationDisplayAdapter.make(
            swapRoute(
                OPERATION_FAILED,
                listOf(step("hop1", "failed"), step("hop2", "pending")),
                errorCode = "route_not_sent",
                isFirstHopDelivered = false
            )
        )!!
        assertEquals("Nothing was swapped.", failed.status)

        // What the backend still follows reads as while it ran, offers no Retry and names no place for its funds
        val pending = OperationDisplayAdapter.make(
            swapRoute(
                OPERATION_NEEDS_ATTENTION,
                listOf(step("hop1", "done"), step("hop2", "failed")),
                errorCode = "hop_uncertain"
            ).copy(isOutcomePending = true)
        )!!
        assertTrue(pending.isOutcomeUnknown)
        assertEquals("Swapping DUST to GRAM", pending.title)
        assertEquals("The outcome of a step is not known yet. Check your activity.", pending.status)
        assertEquals(listOf(DONE, UNKNOWN), pending.steps.map { it.state })

        // A hop whose outcome is unknown may have spent what the hop before it delivered, so no place is named for the
        // funds once the backend stops following it either
        val uncertain = OperationDisplayAdapter.make(
            swapRoute(
                OPERATION_NEEDS_ATTENTION,
                listOf(step("hop1", "done"), step("hop2", "failed")),
                errorCode = "hop_uncertain"
            )
        )!!
        assertTrue(uncertain.isOutcomeUnknown)
        assertNull(uncertain.actionTitle)
        // It may still land, so it reads as under way, never as stopped
        assertEquals("Swapping DUST to GRAM", uncertain.title)
        assertEquals(
            "The outcome of a step is not known yet. Check your activity.",
            uncertain.status
        )
    }

    @Test
    fun hiddenAmountsOfASwapRouteReadAsAMaskOnItsBannerAndSteps() = withSwapRouteTexts {
        val flag = "_isSensitiveDataProtectionOn"
        val wasHidden = readFlag(WGlobalStorage::class.java, flag)
        setFlag(WGlobalStorage::class.java, flag, true)
        try {
            val completed = OperationDisplayAdapter.make(
                swapRoute(
                    OPERATION_COMPLETED,
                    listOf(step("hop1", "done"), step("hop2", "done")),
                    receivedAmount = "41.7"
                )
            )!!
            assertEquals("*** GRAM", completed.status)
            assertEquals(
                listOf("DeDust · *** DUST → *** TON", "NEAR Intents"),
                completed.steps.map { it.detail }
            )

            val stopped = OperationDisplayAdapter.make(
                swapRoute(
                    OPERATION_NEEDS_ATTENTION,
                    listOf(step("hop1", "done"), step("hop2", "failed")),
                    errorCode = "price_moved"
                )
            )!!
            assertEquals(
                "The price moved past the slippage. *** TON is in your wallet.",
                stopped.status
            )

            // Texts without amounts read as they do with amounts shown
            val running = OperationDisplayAdapter.make(
                swapRoute(OPERATION_RUNNING, listOf(step("hop1", "done"), step("hop2", "running")))
            )!!
            assertEquals("Swapping DUST to GRAM", running.title)
            assertEquals("DUST → TON → GRAM", running.subtitle)
            assertEquals("Step TON → GRAM", running.status)
        } finally {
            setFlag(WGlobalStorage::class.java, flag, wasHidden)
        }
    }

    @Test
    fun anAddonKindNamesEachStepOfItsPlanAndTellsNothingUnderIt() {
        val data = OperationDisplayAdapter.make(
            MApiOperation(
                id = "addon",
                kind = TestOperationKind.KIND,
                accountId = "account",
                state = OPERATION_RUNNING,
                steps = listOf(step("first", "done"), step("second", "running"))
            )
        )!!
        assertEquals(listOf("Step first", "Step second"), data.steps.map { it.title })
        assertEquals(listOf(null, null), data.steps.map { it.detail })
        assertEquals(listOf(DONE, ACTIVE), data.steps.map { it.state })
    }

    @Test
    fun aStoppedRoutedOrderTellsWhereItsFundsAre() = withSwapRouteTexts {
        fun status(
            vararg steps: String,
            errorCode: String,
            receivedAmount: String? = "20.1",
            state: String = OPERATION_NEEDS_ATTENTION
        ) = OperationDisplayAdapter.make(
            futuresRouteOrder(state, steps.toList(), errorCode, receivedAmount)
        )?.status

        assertEquals(
            "A step of the swap failed. 50 DUST is in your wallet.",
            status("failed", "pending", "pending", errorCode = "hop_failed", receivedAmount = null)
        )
        assertEquals(
            "The market moved. 20.1 TON is in your wallet.",
            status("done", "failed", "pending", errorCode = "price_moved")
        )
        assertEquals(
            "On the Futures balance",
            status("done", "done", "failed", errorCode = "order_failed")
        )
        // Naming the funds while the swap may still go through would be a guess
        assertEquals(
            "The outcome of a step is not known yet. Check your activity.",
            status(
                "failed",
                "pending",
                "pending",
                errorCode = "hop_uncertain",
                receivedAmount = null
            )
        )
    }

    @Test
    fun aRoutedOrderFilledInPartSaysSoUntilTheUserClosesItsBanner() = withSwapRouteTexts {
        fun completed(isPartialFill: Boolean) = futuresRouteOrder(
            OPERATION_COMPLETED,
            listOf("done", "done", "done"),
            receivedAmount = "20.1",
            result = mapOf(
                "orderId" to 7.0,
                "filledSize" to "0.05",
                "isPartialFill" to isPartialFill
            )
        )
        val partial = completed(isPartialFill = true)
        val display = OperationDisplayAdapter.make(partial)!!
        assertEquals("Partially filled.", display.status)
        assertEquals(Phase.COMPLETED, display.phase)
        assertEquals(Phase.NEEDS_ACTION, display.shownPhase)
        assertTrue(display.isClosable)
        assertNull(display.actionTitle)
        assertTrue(display.steps.last().detail!!.contains("0.05 BTC"))
        assertFalse(display.steps.last().detail!!.contains("48.5"))
        assertEquals(
            "Position Opened" to "Partially filled.",
            OperationDisplayAdapter.perpsResultLines(partial)
        )
        withOperations("account", listOf(partial)) {
            assertEquals(
                listOf(partial.id),
                OperationsPresentation.makeBanners("account").map { it.id }
            )
        }

        val full = completed(isPartialFill = false)
        val whole = OperationDisplayAdapter.make(full)!!
        assertTrue(whole.status.contains("48.5"))
        assertEquals(Phase.COMPLETED, whole.shownPhase)
        assertFalse(whole.isClosable)
        assertTrue(whole.steps.last().detail!!.contains("48.5"))
        withOperations("account", listOf(full)) {
            assertTrue(OperationsPresentation.makeBanners("account").isEmpty())
        }
    }

    @Test
    fun theRecordOfARoutedOrderShowsAsThatOrderAlone() {
        val routed = futuresRouteOrder(OPERATION_RUNNING, listOf("done", "running", "pending"))
        val record = order("open").copy(
            id = "record",
            fields = mapOf("order" to mapOf("route" to mapOf("operationId" to routed.id)))
        )
        withOperations("account", listOf(record, routed)) {
            assertEquals(
                listOf(routed.id),
                OperationsPresentation.makeCards("account").map { it.id }
            )
        }
    }

    private fun futuresRouteOrder(
        state: String,
        steps: List<String>,
        errorCode: String? = null,
        receivedAmount: String? = null,
        result: Map<String, Any>? = null
    ) = MApiOperation(
        id = "routed",
        kind = OPERATION_KIND_FUTURES_ROUTE_ORDER,
        accountId = "account",
        state = state,
        steps = listOf("swap", "deposit", "trade").zip(steps).map { (id, step) -> step(id, step) },
        error = errorCode?.let { MApiOperation.Failure(it) },
        fields = mapOf(
            "route" to mapOf(
                "from" to token(DUST, "DUST"),
                "to" to token(TON, "TON"),
                "fromAmount" to "50",
                "toAmount" to "20.2",
                "toMinAmount" to "19.8",
                "receivedAmount" to receivedAmount
            ),
            "order" to mapOf(
                "kind" to "open",
                "assetId" to "hyperliquid:hl:BTC",
                "side" to "long",
                "leverage" to 5.0
            ) + result?.let { mapOf("amount" to "48.5", "result" to it) }.orEmpty()
        )
    )

    private fun withSwapRouteTexts(block: () -> Unit) {
        val dictionary = LocaleController::class.java.getDeclaredField("dictionary")
            .apply { isAccessible = true }
        val previous = dictionary.get(null)
        dictionary.set(null, SWAP_ROUTE_TEXTS)
        try {
            block()
        } finally {
            dictionary.set(null, previous)
        }
    }

    private fun swapRoute(
        state: String,
        steps: List<MApiOperation.Step>,
        errorCode: String? = null,
        isFirstHopDelivered: Boolean = true,
        receivedAmount: String? = null
    ) = MApiOperation(
        id = "route",
        kind = OPERATION_KIND_SWAP_ROUTE,
        accountId = "account",
        state = state,
        steps = steps,
        error = errorCode?.let { MApiOperation.Failure(it) },
        fields = mapOf(
            "route" to mapOf(
                "from" to token(DUST, "DUST"),
                "to" to token(GRAM, "GRAM"),
                "fromAmount" to "100",
                "toAmount" to "41.5",
                "toMinAmount" to "40.2",
                "receivedAmount" to receivedAmount
            ),
            "hops" to listOf(
                mapOf(
                    "from" to token(DUST, "DUST"),
                    "to" to token(TON, "TON"),
                    "route" to "dex",
                    "label" to "dedust-router-v2",
                    "fromAmount" to "100",
                    "toAmount" to "2.5".takeIf { isFirstHopDelivered }
                ),
                mapOf(
                    "from" to token(TON, "TON"),
                    "to" to token(GRAM, "GRAM"),
                    "route" to "cex",
                    "label" to "near-intents"
                )
            )
        )
    )

    private fun token(tokenId: String, symbol: String) =
        mapOf("tokenId" to tokenId, "symbol" to symbol)

    private fun step(id: String, state: String) = MApiOperation.Step(id, state)

    // The account's long operations, as the SDK reports them, while the check runs
    private fun withOperations(
        accountId: String,
        operations: List<MApiOperation>,
        verify: () -> Unit
    ) {
        val field = OperationsStore::class.java.getDeclaredField("operations")
        field.isAccessible = true

        @Suppress("UNCHECKED_CAST")
        val byAccount = field.get(OperationsStore) as MutableMap<String, List<MApiOperation>>
        byAccount[accountId] = operations
        try {
            verify()
        } finally {
            byAccount.remove(accountId)
        }
    }

    private fun row(id: String, time: Long, side: MApiPerpsSide? = null) = FuturesOperationActivity(
        id = id,
        title = "Opened BTC",
        badgeText = null,
        isFailed = false,
        note = null,
        isCompleted = false,
        kind = PerpsActivityRow.Kind.OPEN,
        amount = 10.0,
        time = time,
        orderId = null,
        activityId = null,
        assetId = "hyperliquid:hl:BTC",
        side = side
    )

    private fun trade(
        id: String,
        time: Long,
        eventKind: String? = null,
        openedAt: Long? = null,
        sizeAfter: String? = null,
        status: String? = null
    ) = MApiPerpsFill(
        activityId = id,
        coin = "BTC",
        time = time,
        eventKind = eventKind,
        positionSide = MApiPerpsSide.LONG.takeIf { eventKind != null },
        positionOpenedAt = openedAt,
        sizeAfter = sizeAfter,
        status = status
    )

    private fun deposit(tokenId: String) =
        MApiOperation.Order.Deposit(tokenId = tokenId, symbol = "TOKEN", amount = "4")

    private fun order(
        kind: String,
        deposit: MApiOperation.Order.Deposit? = null,
        state: String = OPERATION_RUNNING,
        steps: List<MApiOperation.Step> = emptyList(),
        errorCode: String? = null,
        errorMessage: String = "",
        withdrawalAmount: String? = null,
        result: MApiOperation.Order.Result? = null
    ) = MApiOperation(
        id = "operation",
        kind = OPERATION_KIND_PERPS_ORDER,
        accountId = "account",
        state = state,
        steps = steps,
        createdAt = 1_000,
        updatedAt = 2_000,
        error = errorCode?.let { MApiOperation.Failure(it, errorMessage) },
        order = MApiOperation.Order(
            kind = kind,
            assetId = "hyperliquid:hl:BTC",
            side = MApiPerpsSide.LONG,
            leverage = 2,
            amount = "10",
            deposit = deposit,
            withdrawalAmount = withdrawalAmount,
            result = result
        )
    )

    private data class PlanExample(
        val state: String,
        val errorCode: String?,
        val stepStates: List<String>,
        val expected: List<StepState>
    )

    private companion object {
        const val TON = TONCOIN_TOKEN_ID
        const val DUST = "ton-eqdust"
        const val GRAM = "solana-gram"

        // The English texts, which a test without the app's resources otherwise reads as their keys
        val SWAP_ROUTE_TEXTS = mapOf(
            "\$swap_route_title_in_progress" to "Swapping %from% to %to%",
            "\$swap_route_title_completed" to "Swapped %from% to %to%",
            "\$swap_route_title_failed" to "Swap of %from% to %to% stopped",
            "\$swap_route_needs_confirmation" to "Confirm to continue the swap",
            "\$swap_route_hop_in_progress" to "Step %from% → %to%",
            "\$swap_route_funds" to "%amount% is in your wallet.",
            "\$swap_route_not_sent" to "Nothing was swapped.",
            "\$swap_route_price_moved" to "The price moved past the slippage.",
            "\$swap_route_hop_failed" to "A step of the swap failed.",
            "\$futures_route_price_moved" to "The market moved.",
            "PerpsPartialFill" to "Partially filled.",
            "\$perps_operation_in_balance" to "On the Futures balance",
            "\$swap_route_hop_uncertain" to
                "The outcome of a step is not known yet. Check your activity."
        )
    }
}
