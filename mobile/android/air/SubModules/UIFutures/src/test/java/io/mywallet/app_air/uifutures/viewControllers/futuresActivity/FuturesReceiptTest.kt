package io.mywallet.app_air.uifutures.viewControllers.futuresActivity

import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesReceipt.FeeRow
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesReceipt.Status
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesReceipt.Tone
import io.mywallet.app_air.walletcore.moshi.MApiPerpsActivityWithdrawal
import io.mywallet.app_air.walletcore.moshi.MApiPerpsBalanceWithdrawal
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFees
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFill
import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN_REMOVAL
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_REDUCE
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FuturesReceiptTest {

    @Test
    fun aCloseShowsItsLossAndWhatReachedTheWalletOnlyAsItsPayment() {
        val receipt = FuturesReceipt.fromFill(
            fill(
                "closed",
                netPnl = "-0.45",
                collateralBefore = "10",
                withdrawal = MApiPerpsActivityWithdrawal(
                    "9.55",
                    receivedAmount = "9.55",
                    status = "completed"
                )
            ),
            localize = { it },
            asset = null
        )

        assertEquals(-0.45, receipt.summaryAmount!!, 1e-9)
        assertEquals(Tone.NEGATIVE, receipt.summaryTone)
        assertEquals("Loss", receipt.summaryTitleKey)
        assertTrue(receipt.showsPlus)
        assertEquals(9.55, receipt.paymentAmount!!, 1e-9)
        assertEquals("Position Closed", receipt.titleKey)

        val smallLoss = FuturesReceipt.fromFill(
            fill("closed", netPnl = "-0.00391"),
            localize = { it },
            asset = null
        )
        assertEquals(Tone.NEGATIVE, smallLoss.summaryTone)
        assertEquals("Loss", smallLoss.summaryTitleKey)
    }

    @Test
    fun aCloseWhoseWithdrawalIsStillOnItsWayShowsItsProfitAndNoPayment() {
        val receipt = FuturesReceipt.fromFill(
            fill(
                "closed",
                netPnl = "12.34",
                withdrawal = MApiPerpsActivityWithdrawal("22.34", status = "pending")
            ),
            localize = { it },
            asset = null
        )

        assertEquals("Profit", receipt.summaryTitleKey)
        assertEquals(Tone.POSITIVE, receipt.summaryTone)
        assertEquals(12.34, receipt.summaryAmount!!, 1e-9)
        assertNull(receipt.paymentAmount)
    }

    @Test
    fun aLiquidationShowsItsLossAndWhatItsWithdrawalSentButNoClosingValue() {
        val receipt = FuturesReceipt.fromFill(
            fill(
                "liquidated",
                netPnl = "-20",
                withdrawal = MApiPerpsActivityWithdrawal(
                    "1",
                    receivedAmount = "1",
                    status = "completed"
                )
            ),
            localize = { it },
            asset = null
        )

        assertEquals("Loss", receipt.summaryTitleKey)
        assertFalse(receipt.showsPlus)
        assertEquals(1.0, receipt.paymentAmount!!, 1e-9)
        assertNull(receipt.outcome!!.closingValue)
    }

    @Test
    fun aTradeWithoutItsMarginShowsItsSizeAsTheTradeSize() {
        val receipt = FuturesReceipt.fromFill(
            fill("opened", notional = "100"),
            localize = { it },
            asset = null
        )

        assertEquals(100.0, receipt.summaryAmount!!, 1e-9)
        assertEquals("Trade Size", receipt.summaryTitleKey)
        assertNull(receipt.summaryPreviousMargin)
        assertTrue(receipt.isTradeSize)
        assertEquals("Trade Size", receipt.positionSizeTitleKey)
    }

    @Test
    fun anIncreaseShowsItsMarginBeforeAndAfterAsInvested() {
        val receipt = FuturesReceipt.fromFill(
            fill(
                "increased",
                collateralBefore = "10",
                collateralAfter = "20",
                notional = "50",
                notionalAfter = "200"
            ),
            localize = { it },
            asset = null
        )

        assertEquals(20.0, receipt.summaryAmount!!, 1e-9)
        assertEquals(10.0, receipt.summaryPreviousMargin!!, 1e-9)
        assertEquals("Invested", receipt.summaryTitleKey)
        assertEquals(Tone.NEUTRAL, receipt.summaryTone)
        assertEquals(200.0, receipt.positionSize!!, 1e-9)
        assertFalse(receipt.isTradeSize)
    }

    @Test
    fun aRunningCloseShowsTheResultItWasReviewedWithUntilItsTradeIsRead() {
        val receipt = FuturesReceipt.fromOperation(
            operation("close", "running", "trade", quote = quote("close", profitLoss = "-1.2")),
            asset = null,
            fill = null,
            localize = { it },
            errorText = { "error $it" }
        )!!

        assertEquals(-1.2, receipt.margin!!, 1e-9)
        assertEquals(Status.Submitted, receipt.status)
        assertEquals("Loss", receipt.summaryTitleKey)
        assertEquals("Position Closed", receipt.titleKey)
        assertTrue(receipt.canShare)
    }

    @Test
    fun aFailedOrderSaysWhyAndCannotBeShared() {
        val receipt = FuturesReceipt.fromOperation(
            operation(
                "open",
                "failed",
                "finished",
                error = "PerpsQuoteExpired",
                quote = quote("open")
            ),
            asset = null,
            fill = null,
            localize = { it },
            errorText = { "error $it" }
        )!!

        assertEquals("Failed", receipt.titleKey)
        assertEquals("error PerpsQuoteExpired", receipt.statusMessage)
        assertFalse(receipt.canShare)
        // What the review estimated isn't what happened
        assertNull(receipt.margin)

        val failedFill = FuturesReceipt.fromFill(
            fill("opened", status = "failed"),
            localize = { it },
            asset = null
        )
        assertEquals("Failed", failedFill.titleKey)
        assertFalse(failedFill.canShare)
    }

    @Test
    fun aWithdrawalOfTheBalanceTellsHowFarItGot() {
        val running = withdrawalReceipt("running", "preparing")
        assertEquals("In Progress", running.titleKey)
        assertEquals("PerpsWithdrawalProcessing", running.balanceWithdrawalNoteKey)

        val sent = withdrawalReceipt("running", "withdrawal")
        assertEquals("PerpsWithdrawalCompleted", sent.titleKey)
        assertEquals("PerpsWithdrawalOnItsWay", sent.balanceWithdrawalNoteKey)

        val failed = withdrawalReceipt("failed", "finished")
        assertEquals("Failed", failed.titleKey)
        assertNull(failed.paymentAmount)
        assertNull(failed.balanceWithdrawalNoteKey)
    }

    @Test
    fun feesSplitIntoTheExchangeAndServiceFeesWithTheirTotalOnceBridged() {
        val rows = FuturesReceipt.feeRows(
            MApiPerpsFees(
                exchange = "0.1",
                service = "0.05",
                trading = "0.15",
                bridge = "0.2",
                total = "0.35"
            )
        )

        assertEquals(
            listOf(
                FeeRow("PerpsExchangeFee", 0.1),
                FeeRow("PerpsServiceFee", 0.05),
                FeeRow("PerpsBridgeFee", 0.2),
                FeeRow("PerpsTotalFees", 0.35)
            ),
            rows
        )
        assertEquals(
            listOf(FeeRow("Trading Fee", 0.15), FeeRow("PerpsBridgeFee", null)),
            FuturesReceipt.feeRows(MApiPerpsFees(trading = "0.15", total = "0.15"))
        )
    }

    @Test
    fun addedMarginShowsTheEquityBeforeItOnlyOnceItWentIn() {
        val pending = marginReceipt("pending")
        assertEquals("In Progress", pending.titleKey)
        assertEquals("Equity", pending.summaryTitleKey)
        assertEquals(10.0, pending.summaryAmount!!, 1e-9)
        assertNull(pending.summaryPreviousMargin)
        assertEquals(5.0, pending.paymentAmount!!, 1e-9)

        val added = marginReceipt("completed")
        assertEquals("Margin Added", added.titleKey)
        assertEquals(15.0, added.summaryAmount!!, 1e-9)
        assertEquals(10.0, added.summaryPreviousMargin!!, 1e-9)

        assertEquals("Failed", marginReceipt("failed").statusMessage)

        val removed = FuturesReceipt.fromFill(
            fill(
                PERPS_QUOTE_MARGIN_REMOVAL,
                collateralBefore = "15",
                collateralAfter = "10",
                status = "completed",
                marginAmount = "5"
            ),
            localize = { it },
            asset = null
        )
        assertEquals("Margin Removed", removed.titleKey)
        assertEquals(10.0, removed.summaryAmount!!, 1e-9)

        // The journal reports equity, but the reviewed transfer must match the invested amount.
        val removal = operation(
            PERPS_QUOTE_MARGIN_REMOVAL,
            "completed",
            "finished",
            quote = quote(PERPS_QUOTE_MARGIN_REMOVAL).copy(
                previousCollateral = "15",
                collateral = "10",
                equity = "16",
                paymentAmount = "5"
            )
        )
        fun receipt(result: MApiPerpsOperation) = FuturesReceipt.fromOperation(
            result,
            asset = null,
            fill = null,
            localize = { it },
            errorText = { "error $it" }
        )!!
        val reviewed = receipt(removal)
        assertEquals("Invested", reviewed.summaryTitleKey)
        assertEquals(15.0, reviewed.summaryPreviousMargin!!, 1e-9)
        assertEquals(10.0, reviewed.summaryAmount!!, 1e-9)
        val failed = receipt(removal.copy(state = "failed", error = "PerpsPositionChanged"))
        assertEquals("error PerpsPositionChanged", failed.statusMessage)
        assertEquals(15.0, failed.summaryAmount!!, 1e-9)
        assertNull(failed.summaryPreviousMargin)
    }

    @Test
    fun aReductionShowsTheInvestedAmountsOfItsReviewFromActivityAndFromItsOrder() {
        val reviewed = quote(PERPS_QUOTE_REDUCE).copy(
            previousCollateral = "100",
            collateral = "75",
            estimatedCollateral = "75",
            size = "0.0015"
        )
        val operation = operation(PERPS_QUOTE_REDUCE, "completed", "finished", quote = reviewed)

        fun assertInvested(before: Double, after: Double, trade: MApiPerpsFill) {
            val receipts = listOf(
                FuturesReceipt.fromFill(
                    trade,
                    localize = { it },
                    reviewedQuote = reviewed,
                    asset = null
                ),
                FuturesReceipt.fromOperation(
                    operation,
                    asset = null,
                    fill = trade,
                    localize = { it },
                    errorText = { "error $it" }
                )!!
            )
            receipts.forEach {
                assertEquals(before, it.summaryPreviousMargin!!, 1e-9)
                assertEquals(after, it.summaryAmount!!, 1e-9)
            }
        }

        val reduced = fill("reduced", collateralBefore = "180", collateralAfter = "135")
        assertInvested(100.0, 75.0, reduced.copy(sizeAfter = "0.00150"))
        // Less than the reviewed size was sold
        assertInvested(180.0, 162.0, reduced.copy(collateralAfter = "162", sizeAfter = "0.0018"))
    }

    private fun marginReceipt(status: String) = FuturesReceipt.fromFill(
        fill(
            PERPS_QUOTE_MARGIN,
            collateralBefore = "10",
            collateralAfter = "15",
            status = status,
            marginAmount = "5"
        ),
        localize = { it },
        asset = null
    )

    private fun withdrawalReceipt(state: String, stage: String) =
        FuturesReceipt.fromBalanceWithdrawal(
            operation(
                "withdraw",
                state,
                stage,
                balanceWithdrawal = MApiPerpsBalanceWithdrawal(
                    balance = "30",
                    amount = "20",
                    bridgeFee = "1",
                    receiveAmount = "19",
                    destination = "0xdestination"
                )
            ),
            localize = { it },
            errorText = { "error $it" }
        )!!

    private fun fill(
        eventKind: String,
        netPnl: String? = null,
        collateralBefore: String? = null,
        collateralAfter: String? = null,
        notional: String? = null,
        notionalAfter: String? = null,
        withdrawal: MApiPerpsActivityWithdrawal? = null,
        status: String? = null,
        marginAmount: String? = null
    ) = MApiPerpsFill(
        activityId = "activity",
        coin = "BTC",
        time = 1_000,
        px = "100",
        eventKind = eventKind,
        positionSide = MApiPerpsSide.LONG,
        leverage = 10,
        netPnl = netPnl,
        collateralBefore = collateralBefore,
        collateralAfter = collateralAfter,
        notional = notional,
        notionalAfter = notionalAfter,
        withdrawal = withdrawal,
        status = status,
        marginAmount = marginAmount
    )

    private fun operation(
        kind: String,
        state: String,
        stage: String,
        error: String? = null,
        quote: MApiPerpsQuote? = null,
        balanceWithdrawal: MApiPerpsBalanceWithdrawal? = null
    ) = MApiPerpsOperation(
        id = "operation",
        accountId = "account",
        assetId = "hyperliquid:hl:BTC",
        kind = kind,
        state = state,
        stage = stage,
        createdAt = 1_000,
        error = error,
        reviewedQuote = quote,
        balanceWithdrawal = balanceWithdrawal
    )

    private fun quote(kind: String, profitLoss: String? = null) = MApiPerpsQuote(
        id = "quote",
        accountId = "account",
        assetId = "hyperliquid:hl:BTC",
        kind = kind,
        side = MApiPerpsSide.LONG,
        leverage = 2,
        inputAmount = "50",
        collateral = "50",
        profitLoss = profitLoss,
        size = "1",
        notional = "100",
        markPrice = "100",
        paymentAmount = "50",
        bridgeFee = "0",
        expiresAt = 0,
        createdAt = 0
    )
}
