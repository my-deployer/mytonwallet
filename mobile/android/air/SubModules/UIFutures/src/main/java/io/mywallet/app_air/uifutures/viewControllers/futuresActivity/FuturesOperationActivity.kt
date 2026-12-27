package io.mywallet.app_air.uifutures.viewControllers.futuresActivity

import io.mywallet.app_air.uicomponents.commonViews.cells.activity.PerpsActivityRow
import io.mywallet.app_air.uicomponents.helpers.toFuturesAmountString
import io.mywallet.app_air.uicomponents.helpers.toFuturesMoneyString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toUsdcString
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayAdapter
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayData
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsActivityType
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFill
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_LEVERAGE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_REDUCE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_WITHDRAW
import io.mywallet.app_air.walletcore.moshi.PerpsWithdrawalStop
import io.mywallet.app_air.walletcore.moshi.isPerpsMarginChange
import io.mywallet.app_air.walletcore.moshi.routeOperationId
import io.mywallet.app_air.walletcore.stores.OperationsStore
import io.mywallet.app_air.walletcore.stores.PerpsStore

/**
 * A Futures order or withdrawal the SDK runs as a long operation, which Activity lists among the trades by time as a
 * swap in progress or failed lists: with its trade's title and badge, and a clock while it runs or a cross once it
 * stopped. One that stopped where what it did may have gone through tells where to look instead of failing. A completed
 * one lists as its trade instead, and keeps its place without a status until Futures has read that trade, so the order
 * doesn't drop out of Activity for a moment. A reduce or a close that traded and then stopped did so at withdrawing its
 * proceeds, so it lists as the close that happened, which tells the stop ([withdrawalStop]), and as its trade once the
 * history has it, as on iOS and Classic.
 */
data class FuturesOperationActivity(
    val id: String,
    /** The title its trade has, such as "Opened BTC", or "Opening BTC" while it runs or waits */
    val title: String,
    /** The side and the leverage, as its trade's badge, such as "10x Long"; none for a withdrawal */
    val badgeText: String?,
    val isFailed: Boolean,
    /** Where to look, in place of a status, for one that stopped where what it did may have gone through */
    val note: String?,
    /** Completed, while its trade isn't read yet */
    val isCompleted: Boolean,
    /** What the order does, which picks its icon */
    val kind: PerpsActivityRow.Kind,
    /**
     * USDC put into the position, or expected to reach the wallet. An opening or an increase under way shows the
     * collateral its quote expects it to add, as [isInvesting] tells, and a withdrawal the USDC it moves.
     */
    val amount: Double?,
    val time: Long,
    /** The order's ID once placed, which its trade carries */
    val orderId: Long?,
    /** Its trade's activity, which a wallet-funded order may carry without the order's ID */
    val activityId: String?,
    /** The market, within whose book alone the order's ID names it */
    val assetId: String,
    /** The side of the position the order trades */
    val side: MApiPerpsSide? = null,
    /** What a close under way is expected to realize, as the user reviewed it */
    val expectedProfitLoss: Double? = null,
    /** How a close or a reduce that traded sent its proceeds to the wallet no further */
    val withdrawalStop: PerpsWithdrawalStop? = null
) {
    /** Whether the fill is this order's trade, which lists in its place, as on Classic */
    fun isTrade(fill: MApiPerpsFill): Boolean = fill.isTradeOf(activityId, orderId, assetId)

    /** What it tells before its time: how its withdrawal stopped, or how the order went */
    val statusKey: String
        get() = withdrawalStop?.statusKey ?: if (isFailed) "Failed" else "In Progress"

    /**
     * Its status shows in the corner of its icon: a clock while it runs, a cross once it failed. A completed one and
     * one that may have gone through have none.
     */
    val hasCornerIcon: Boolean
        get() = !isCompleted && note == null && withdrawalStop != PerpsWithdrawalStop.UNCERTAIN

    /** An opening or an increase, under way or failed, whose amount is the collateral it puts in, or was to */
    val isInvesting: Boolean
        get() = kind == PerpsActivityRow.Kind.OPEN || kind == PerpsActivityRow.Kind.INCREASE

    /**
     * A withdrawal moves USDC, which it shows in USDC; an order shows in the base currency, with the cents of what it
     * invests. A close that failed with no review shows nothing: what it was to send to the wallet never came, as on
     * iOS and Classic.
     */
    val amountText: String
        get() {
            expectedProfitLoss?.let { return PerpsActivityRow.profitLossText(it) }
            if (isFailedClose) return ""
            return amount?.let {
                when {
                    kind == PerpsActivityRow.Kind.WITHDRAWAL ->
                        it.toUsdcString(FuturesReceipt.USDC, isEstimated = false)

                    isInvesting -> it.toFuturesMoneyString()

                    else -> it.toFuturesAmountString()
                }
            } ?: "—"
        }

    /** A profit is green, and anything else reads in the text color */
    val amountColor: WColor
        get() = expectedProfitLoss?.let(PerpsActivityRow::profitLossColor) ?: WColor.PrimaryText

    private val isFailedClose: Boolean
        get() = isFailed && withdrawalStop == null && kind == PerpsActivityRow.Kind.CLOSE

    /**
     * What an opening or an increase puts in, or what a close is expected to realize, also once it failed, so its row
     * keeps the figure it had while it ran, as on iOS and Classic
     */
    val captionKey: String?
        get() = expectedProfitLoss?.let(PerpsActivityRow::expectedProfitLossCaptionKey)
            ?: "Invested".takeIf { isInvesting }

    companion object {
        /**
         * The account's, newest first; [assetId] keeps those of one market. A completed order stands in for its trade
         * until [fills] list it, the account's own trades by default.
         */
        fun make(
            accountId: String?,
            assetId: String? = null,
            fills: List<MApiPerpsFill>? = null
        ): List<FuturesOperationActivity> = OperationsStore.operations(accountId)
            .filter {
                // Margin changes have their own journal entries.
                OperationDisplayAdapter.isPerpsOrder(it) &&
                    !isPerpsMarginChange(it.order?.kind) &&
                    // The swap before it did spend, which only the operation of the whole route tells
                    !(it.routeOperationId != null && it.error?.code == "not_sent") &&
                    (assetId == null || it.order?.assetId == assetId)
            }
            .sortedByDescending { it.createdAt }
            .mapNotNull { fromOperation(it, fills) }

        /**
         * The row of one operation; none once it completed and its trade is read, or [TRADE_WAIT_MS] passed. [fills]
         * are the trades it looks for its own among, the account's by default.
         */
        fun fromOperation(
            operation: MApiOperation,
            fills: List<MApiPerpsFill>? = null
        ): FuturesOperationActivity? {
            val order = operation.order ?: return null
            val display = OperationDisplayAdapter.make(operation) ?: return null
            val isCompleted = display.phase == OperationDisplayData.Phase.COMPLETED
            if (isCompleted &&
                !isAwaitingTrade(
                    operation,
                    order,
                    fills ?: PerpsStore.fillsFor(operation.accountId).orEmpty()
                )
            ) {
                return null
            }
            val withdrawalStop = operation.perpsWithdrawalStop
            // Filled only in part, so its trade alone tells what it did
            val isPartialFill = order.result?.isPartialFill == true
            val isWithdrawal = order.kind == PERPS_QUOTE_WITHDRAW
            // A close filled in part left the position open, as a reduce does
            val tradedKind = if (isPartialFill && order.kind == PERPS_QUOTE_CLOSE) {
                PERPS_QUOTE_REDUCE
            } else {
                order.kind
            }
            val quote = if (isWithdrawal) {
                null
            } else {
                // Kept after the order ends, while its row stays in Activity
                PerpsStore.reviewedQuoteOf(operation.accountId, operation.id)
            }
            // Its trade happened where only its proceeds stopped, and what may have gone through reads as under way,
            // its note telling where to look
            val titlePhase = when {
                withdrawalStop != null -> OperationDisplayData.Phase.COMPLETED
                display.isOutcomeUnknown -> OperationDisplayData.Phase.IN_PROGRESS
                else -> display.phase
            }
            return FuturesOperationActivity(
                id = operation.id,
                title = if (isWithdrawal) {
                    LocaleController.getString("Futures Withdrawal")
                } else {
                    tradeTitle(tradedKind, order.assetId, titlePhase)
                },
                badgeText = order.side?.takeUnless { isWithdrawal }?.let { side ->
                    order.leverage?.let { "${it}x ${side.title}" } ?: side.title
                },
                isFailed = display.phase == OperationDisplayData.Phase.FAILED &&
                    !display.isOutcomeUnknown,
                note = display.status.takeIf { display.isOutcomeUnknown && withdrawalStop == null },
                isCompleted = isCompleted,
                kind = if (isWithdrawal) {
                    PerpsActivityRow.Kind.WITHDRAWAL
                } else {
                    PerpsActivityRow.orderKind(tradedKind) ?: PerpsActivityRow.Kind.REDUCE
                },
                amount = when {
                    isWithdrawal -> (order.withdrawalAmount ?: order.amount).toDoubleOrNull()
                    isPartialFill -> null
                    else -> quote?.expectedInvested ?: order.amount.toDoubleOrNull()
                },
                time = operation.createdAt,
                orderId = order.result?.orderId,
                activityId = order.activityId,
                assetId = order.assetId,
                side = order.side,
                // The quote reports the entire position's unrealized P&L. A reduction needs its fill, as does a close
                // filled in part. A close that ended keeps what it was reviewed to realize before its order ended: one
                // whose proceeds then didn't reach the wallet did realize it, and one that failed keeps the figure it had
                // while it ran.
                expectedProfitLoss = when {
                    order.kind != PERPS_QUOTE_CLOSE || isPartialFill -> null

                    withdrawalStop != null || display.phase == OperationDisplayData.Phase.FAILED ->
                        PerpsStore.reviewedQuoteOf(operation.accountId, operation.id)
                            ?.profitLoss
                            ?.toDoubleOrNull()

                    else -> quote?.profitLoss?.toDoubleOrNull()
                },
                withdrawalStop = withdrawalStop
            )
        }

        // Five minutes from completion at most, as on iOS, so a trade Futures can't read leaves its order out rather
        // than standing in for it
        private fun isAwaitingTrade(
            operation: MApiOperation,
            order: MApiOperation.Order,
            fills: List<MApiPerpsFill>
        ): Boolean {
            // A leverage change or a withdrawal makes no trade, as on the web
            if (order.kind == PERPS_QUOTE_LEVERAGE ||
                order.kind == PERPS_QUOTE_WITHDRAW
            ) {
                return false
            }
            val orderId = order.result?.orderId
            if (orderId == null && order.activityId == null) return false
            if (System.currentTimeMillis() - operation.updatedAt > TRADE_WAIT_MS) return false
            return fills.none { it.isTradeOf(order.activityId, orderId, order.assetId) }
        }

        // As a swap's: in the present while it runs or waits, and what didn't happen once it failed
        private fun tradeTitle(
            kind: String,
            assetId: String,
            phase: OperationDisplayData.Phase
        ): String {
            val activityType = when (kind) {
                PERPS_QUOTE_OPEN -> MApiPerpsActivityType.OPENED
                PERPS_QUOTE_INCREASE -> MApiPerpsActivityType.INCREASED
                PERPS_QUOTE_CLOSE -> MApiPerpsActivityType.CLOSED
                else -> MApiPerpsActivityType.REDUCED
            }
            // A catalogue not read yet leaves the venue's name, the last part of the ID, as the banners do
            val symbol = PerpsStore.assetsById[assetId]?.symbol
                ?: assetId.substringAfterLast(":")
            val key = when (phase) {
                OperationDisplayData.Phase.IN_PROGRESS, OperationDisplayData.Phase.NEEDS_ACTION ->
                    activityType.underWayTitleKey

                OperationDisplayData.Phase.FAILED -> activityType.failedTitleKey

                OperationDisplayData.Phase.COMPLETED -> null
            } ?: activityType.titleKey
            return LocaleController.getStringWithKeyValues(key, listOf("%asset%" to symbol))
        }

        private const val TRADE_WAIT_MS = 5 * 60_000L
    }
}

/**
 * Whether the fill is the trade of an order: by the activity of the order's trade, or by the order's ID within the book
 * of [assetId], the order's market, as `PerpsStore.fillOf` matches it. A wallet-funded order may carry either.
 */
internal fun MApiPerpsFill.isTradeOf(
    activityId: String?,
    orderId: Long?,
    assetId: String
): Boolean = (activityId != null && this.activityId == activityId) ||
    (orderId != null && oid == orderId && isInMarket(assetId))
