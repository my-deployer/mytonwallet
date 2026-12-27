package io.mywallet.app_air.uifutures.viewControllers.operations

import android.os.Handler
import android.os.Looper
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToastOverlay
import io.mywallet.app_air.uicomponents.helpers.paymentText
import io.mywallet.app_air.uicomponents.helpers.toFuturesAmountString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toUsdcString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.wrapLtrInRtl
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesReceipt
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.utils.toString
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.PerpsRegionAccess
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsActivityType
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.OPERATION_CANCELLED
import io.mywallet.app_air.walletcore.moshi.OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.OPERATION_FAILED
import io.mywallet.app_air.walletcore.moshi.OPERATION_KIND_FUTURES_ROUTE_ORDER
import io.mywallet.app_air.walletcore.moshi.OPERATION_KIND_PERPS_ORDER
import io.mywallet.app_air.walletcore.moshi.OPERATION_KIND_SWAP_ROUTE
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_ATTENTION
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_AUTHORIZATION
import io.mywallet.app_air.walletcore.moshi.OPERATION_RUNNING
import io.mywallet.app_air.walletcore.moshi.OPERATION_STEP_DONE
import io.mywallet.app_air.walletcore.moshi.PERPS_PARTIAL_FILL_ERROR
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN_REMOVAL
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_REDUCE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_WITHDRAW
import io.mywallet.app_air.walletcore.moshi.futuresRouteOrder
import io.mywallet.app_air.walletcore.moshi.isPerpsMarginChange
import io.mywallet.app_air.walletcore.moshi.routeOperationId
import io.mywallet.app_air.walletcore.moshi.swapRoute
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.OperationsStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore

/** How a long operation reads on its toast and its card, whatever its kind */
data class OperationDisplayData(
    val id: String,
    val phase: Phase,
    val title: String,
    /** What the operation is about, such as the market a buy is in */
    val subtitle: String,
    /** What is happening now, or how it ended */
    val status: String,
    /** The share of its steps done, from 0 to 1 */
    val progress: Double,
    val image: String? = null,
    /** The card's button */
    val actionTitle: String? = null,
    /**
     * Whether the operation stopped where what it did may have gone through. Its banner then reads as while it ran,
     * tells where to look, and offers no Retry, as a retry could repeat what already went through, and no surface
     * offers Hide, as the backend may still follow it.
     */
    val isOutcomeUnknown: Boolean = false,
    /** The plan of the operation, a step for each of its steps, in order */
    val steps: List<Step> = emptyList(),
    /**
     * A Futures close filled in part, which left the rest of the position open. Its banner stays until the user closes it,
     * and its button, [actionTitle], closes the rest as a retry does.
     */
    val leavesPositionOpen: Boolean = false,
    /** A routed order filled in part, which its banner tells until the user closes it */
    val isFilledInPart: Boolean = false
) {
    enum class Phase {
        IN_PROGRESS,

        /** Waits for the user, who continues it with the action */
        NEEDS_ACTION,
        COMPLETED,

        /** Stopped; the status says where the funds it moved are */
        FAILED
    }

    /**
     * A step of the plan; [title] is empty when the kind names none. [detail] is what the kind tells of the step under
     * its name on the operation's screen, such as what it swaps and where.
     */
    data class Step(
        val id: String,
        val title: String,
        val state: StepState,
        val detail: String? = null
    )

    enum class StepState {
        PENDING,
        ACTIVE,

        /** Waits for the user to continue the operation */
        NEEDS_ACTION,
        DONE,
        FAILED,

        /** Stopped where its outcome is not known */
        UNKNOWN
    }

    /**
     * The phase its status glyph and color show: one whose outcome is unknown neither runs nor failed, and the rest of a
     * position left open or of an order not filled waits for the user, so they show as waiting for a look
     */
    val shownPhase: Phase
        get() = if (isOutcomeUnknown || leavesPositionOpen || isFilledInPart) {
            Phase.NEEDS_ACTION
        } else {
            phase
        }

    /** Whether its banner stays until the user closes it: one that stopped, or that filled in part */
    val isClosable: Boolean
        get() = phase == Phase.FAILED || leavesPositionOpen || isFilledInPart
}

object OperationDisplayAdapter {
    /**
     * Null for a kind this version can't show, or one of a feature the backend config leaves out. The kind gives the
     * texts and the actions; whether the outcome is unknown and the states of the plan's steps are the same for all.
     */
    fun make(operation: MApiOperation): OperationDisplayData? {
        val data = makeOfKind(operation) ?: return null
        val steps = makeSteps(operation)
        if (!isOutcomeUnknown(operation)) return data.copy(steps = steps)
        // Its banner, card and toast name it as while it ran, and none offers Retry or Hide, as the
        // backend may still follow what may have gone through
        val underWay = makeOfKind(operation.copy(state = OPERATION_RUNNING))?.title
        return data.copy(
            title = underWay ?: data.title,
            actionTitle = null,
            isOutcomeUnknown = true,
            steps = steps
        )
    }

    private fun makeOfKind(operation: MApiOperation): OperationDisplayData? =
        when (operation.kind) {
            OPERATION_KIND_PERPS_ORDER ->
                if (ConfigStore.isFuturesEnabled) makePerpsOrder(operation) else null

            OPERATION_KIND_SWAP_ROUTE -> makeSwapRoute(operation)

            OPERATION_KIND_FUTURES_ROUTE_ORDER ->
                if (ConfigStore.isFuturesEnabled) makeFuturesRouteOrder(operation) else null

            else -> OperationKindAddon.of(operation)?.makeDisplayData(operation)
        }

    // A swap route names its hops, a routed order its swap and its position, and an addon's kind the steps it has
    private fun makeSteps(operation: MApiOperation): List<OperationDisplayData.Step> {
        operation.swapRoute?.let { return swapRouteSteps(operation, it) }
        operation.futuresRouteOrder?.let { return futuresRouteOrderSteps(operation, it) }
        val kind = OperationKindAddon.of(operation)
        return steps(operation, title = { kind?.stepTitle(it) })
    }

    /**
     * Whether the operation takes the token from the wallet or pays it in, as a Futures withdrawal or the exit of a
     * position pays USDC, so the token's page shows it too
     */
    fun movesToken(operation: MApiOperation, tokenId: String): Boolean {
        operation.order?.let { order ->
            return order.deposit?.let { it.tokenId == tokenId }
                ?: (tokenId == PERPS_PAYMENT_TOKEN_ID)
        }
        (operation.swapRoute?.route ?: operation.futuresRouteOrder?.route)?.let { route ->
            return tokenId == route.from.tokenId || tokenId == route.to.tokenId
        }
        return OperationKindAddon.of(operation)?.movesToken(operation, tokenId) == true
    }

    /** Whether the operation is a Futures order or withdrawal with a record of its own */
    fun isPerpsOrder(operation: MApiOperation): Boolean =
        operation.kind == OPERATION_KIND_PERPS_ORDER

    /** Whether the operation is a Futures order, one paid through a route too, which Futures home shows too */
    fun isFuturesOrder(operation: MApiOperation): Boolean =
        isPerpsOrder(operation) || operation.kind == OPERATION_KIND_FUTURES_ROUTE_ORDER

    /** The market a Futures order trades */
    fun tradedAssetId(operation: MApiOperation): String? =
        operation.order?.assetId ?: operation.futuresRouteOrder?.order?.assetId

    /**
     * Whether an operation stopped without knowing its result, as when its funds may have moved and its status tells
     * where to check. The SDK names such an outcome with a code ending in `_uncertain`, or as pending while the backend
     * still follows the operation.
     */
    fun isOutcomeUnknown(operation: MApiOperation): Boolean =
        operation.isOutcomePending || operation.error?.code?.endsWith("_uncertain") == true

    /** A Futures close that completed filled in part, which traded as a reduce and left the rest of the position open */
    fun isPartialClose(operation: MApiOperation): Boolean =
        isPerpsOrder(operation) && operation.state == OPERATION_COMPLETED &&
            operation.order?.kind == PERPS_QUOTE_CLOSE &&
            operation.order?.result?.isPartialFill == true

    /** An order paid through a route that completed filled in part */
    fun isPartialRouteOrder(operation: MApiOperation): Boolean =
        operation.state == OPERATION_COMPLETED &&
            operation.futuresRouteOrder?.order?.result?.isPartialFill == true

    /**
     * The two lines of the toast that tells how a Futures order or withdrawal ended, as the toast after a confirmation
     * has them: what happened, and what it was about, as "Position Opened" over "BTC 2x Long · $10". A close tells the
     * profit or loss it was to realize, and a withdrawal its USDC. Null for one that hasn't ended, or that may have
     * gone through, which reads as its banner does.
     */
    fun perpsResultLines(operation: MApiOperation): Pair<String, String>? {
        // One that stopped reads as its banner does, which tells where the funds are
        val routed = operation.futuresRouteOrder?.order
        if (routed != null && operation.state != OPERATION_COMPLETED) return null
        val order = routed?.toPerpsOrder()
            ?: operation.order?.takeIf { !isPerpsMarginChange(it.kind) } ?: return null
        val phase = phase(operation.state)
        val isDone = phase == OperationDisplayData.Phase.COMPLETED
        if (!isDone && phase != OperationDisplayData.Phase.FAILED) return null
        if (isOutcomeUnknown(operation)) return null
        val label = perpsPositionLabel(order)
        val isHidden = WGlobalStorage.getIsSensitiveDataProtectionOn()
        val isWithdraw = order.kind == PERPS_QUOTE_WITHDRAW
        if (isWithdraw || (!isDone && operation.stepState("trade") == "done")) {
            val sent = order.withdrawalAmount ?: order.amount.takeIf { isWithdraw }
            val amount = sent?.toBigDecimalOrNull()?.let { it.paymentText() + " USDC" }
            // A hidden amount reads as a mask, as on iOS and Classic, and a failed withdrawal then names none
            if (isDone) {
                val line = (if (isHidden) HIDDEN_AMOUNT else amount)
                    ?: LocaleController.getString("Futures Withdrawal")
                return LocaleController.getString("PerpsWithdrawalCompleted") to line
            }
            val title = amount?.takeUnless { isHidden }?.let {
                LocaleController.getStringWithKeyValues(
                    "\$operation_withdrawal_failed_title",
                    listOf("%amount%" to wrapLtrInRtl(it))
                )
            } ?: LocaleController.getString("PerpsWithdrawalFailedTitle")
            val line = if (isWithdraw) LocaleController.getString("Futures Withdrawal") else label
            return title to line
        }
        // A close filled in part left the position open, so it reads as a reduce, as in Activity, and says it closed in
        // part, as its banner does, as on iOS and Classic
        val isPartialFill = order.kind == PERPS_QUOTE_CLOSE && order.result?.isPartialFill == true
        val (doneKey, failedKey) = when {
            isPartialFill -> "Position Partially Closed" to "Position Didn't Reduce"
            order.kind == PERPS_QUOTE_OPEN -> "Position Opened" to "Position Didn't Open"
            order.kind == PERPS_QUOTE_CLOSE -> "Position Closed" to "Position Didn't Close"
            order.kind == PERPS_QUOTE_REDUCE -> "Position Reduced" to "Position Didn't Reduce"
            else -> "Position Increased" to "Position Didn't Increase"
        }
        if (!isDone) return LocaleController.getString(failedKey) to label
        // The review expected the whole order, so its amount would tell more than what filled
        if (isPartialRouteOrder(operation)) {
            return LocaleController.getString(doneKey) to
                LocaleController.getString(PERPS_PARTIAL_FILL_ERROR)
        }
        val quote = PerpsStore.reviewedQuoteOf(operation.accountId, operation.id)
        val isClose = order.kind == PERPS_QUOTE_CLOSE
        val value = if (isClose) {
            // Its trade, found as Activity finds it, tells what it realized after fees. The review expected the whole
            // close, so a close filled in part shows no estimate.
            val trade = PerpsStore.tradeOfOrder(
                operation.accountId,
                order.activityId,
                order.result?.orderId,
                order.assetId
            )
            trade?.realizedPnl?.toString() ?: quote?.profitLoss?.takeUnless { isPartialFill }
        } else {
            // What this order put in, as Activity names it Invested; an increase's collateral is the whole position's
            quote?.expectedInvested?.toString()
                ?: quote?.estimatedCollateral
                ?: quote?.collateral
                ?: order.amount
        }
        // In the base currency, as the toast after the confirmation has it
        val amount = value?.toDoubleOrNull()?.let {
            if (isHidden) {
                HIDDEN_AMOUNT
            } else {
                wrapLtrInRtl(it.toFuturesAmountString(showPositiveSign = isClose))
            }
        }
        return LocaleController.getString(doneKey) to (amount?.let { "$label · $it" } ?: label)
    }

    fun phase(state: String): OperationDisplayData.Phase = when (state) {
        OPERATION_NEEDS_AUTHORIZATION -> OperationDisplayData.Phase.NEEDS_ACTION

        OPERATION_COMPLETED -> OperationDisplayData.Phase.COMPLETED

        OPERATION_NEEDS_ATTENTION, OPERATION_FAILED, OPERATION_CANCELLED ->
            OperationDisplayData.Phase.FAILED

        // Running, waiting, or a state this version doesn't know
        else -> OperationDisplayData.Phase.IN_PROGRESS
    }

    // A running step counts as half done, so the progress moves when a step starts
    fun progress(operation: MApiOperation): Double {
        if (operation.state == OPERATION_COMPLETED || operation.steps.isEmpty()) return 1.0
        val done = operation.steps.sumOf {
            when (it.state) {
                "done" -> 1.0
                "running" -> 0.5
                else -> 0.0
            }
        }
        return done / operation.steps.size
    }

    /**
     * The plan as the banners and the operation's screen show it, with each step's name from [title] and the line under
     * it from [detail]. A completed operation has done every step. Otherwise the steps before the first one not done are
     * done and those after it are pending, and that one, where the operation stands, waits for the user, failed, stopped
     * with its outcome unknown, or is under way, as the operation is.
     */
    fun steps(
        operation: MApiOperation,
        detail: (String) -> String? = { null },
        title: (String) -> String? = { null }
    ): List<OperationDisplayData.Step> {
        val stop = if (operation.state == OPERATION_COMPLETED) {
            -1
        } else {
            operation.steps.indexOfFirst { it.state != OPERATION_STEP_DONE }
        }
        return operation.steps.mapIndexed { index, step ->
            val state = when {
                stop < 0 || index < stop -> OperationDisplayData.StepState.DONE
                index > stop -> OperationDisplayData.StepState.PENDING
                else -> stopState(operation)
            }
            OperationDisplayData.Step(step.id, title(step.id).orEmpty(), state, detail(step.id))
        }
    }

    private fun stopState(operation: MApiOperation): OperationDisplayData.StepState =
        when (operation.state) {
            OPERATION_NEEDS_AUTHORIZATION -> OperationDisplayData.StepState.NEEDS_ACTION

            OPERATION_NEEDS_ATTENTION, OPERATION_FAILED, OPERATION_CANCELLED ->
                if (isOutcomeUnknown(operation)) {
                    OperationDisplayData.StepState.UNKNOWN
                } else {
                    OperationDisplayData.StepState.FAILED
                }

            // Running, waiting, or a state this version doesn't know
            else -> OperationDisplayData.StepState.ACTIVE
        }
}

private fun OperationDisplayAdapter.makePerpsOrder(
    operation: MApiOperation
): OperationDisplayData? {
    val order = operation.order ?: return null
    val phase = phase(operation.state)
    val asset = PerpsStore.assetsById[order.assetId]
    val actionTitle = when (phase) {
        OperationDisplayData.Phase.NEEDS_ACTION ->
            LocaleController.getString("\$perps_operation_finish")

        OperationDisplayData.Phase.FAILED -> LocaleController.getString("Hide")

        else -> null
    }
    // Hidden amounts read as a mask in the banner, as on iOS and Classic
    val isHidden = WGlobalStorage.getIsSensitiveDataProtectionOn()
    val subtitle = order.deposit?.let { deposit ->
        val amount = if (isHidden) {
            HIDDEN_AMOUNT
        } else {
            deposit.amount.toDoubleOrNull()
                ?.toString(COIN_DECIMALS, "", COIN_DECIMALS, smartDecimals = true) ?: "—"
        }
        "$amount ${deposit.symbol}"
    } ?: LocaleController.getString(
        when (order.kind) {
            PERPS_QUOTE_MARGIN -> "PerpsFromBalance"
            PERPS_QUOTE_MARGIN_REMOVAL -> "PerpsToFuturesBalance"
            else -> "PerpsWithdrawalToWallet"
        }
    )
    val image = if (order.kind == PERPS_QUOTE_WITHDRAW) {
        TokenStore.getToken(PERPS_PAYMENT_TOKEN_ID)?.image
    } else {
        asset?.image
    }
    // A filled reduce or close stopped at sending its proceeds. A withdrawal that may have been sent reads as the exit
    // that happened, with where to look, and one that failed names what didn't reach the wallet when that is known.
    // A close filled in part left the position open, so it reads as a reduce, as in Activity
    val traded = if (order.kind == PERPS_QUOTE_CLOSE && order.result?.isPartialFill == true) {
        order.copy(kind = PERPS_QUOTE_REDUCE)
    } else {
        order
    }
    // The rest of a position a close left open, as on Classic and iOS
    if (isPartialClose(operation)) {
        return OperationDisplayData(
            operation.id,
            phase,
            LocaleController.getString("Position Partially Closed"),
            subtitle,
            LocaleController.getString("\$perps_partial_close_rest_open"),
            progress(operation),
            image,
            LocaleController.getString("Close the Rest"),
            leavesPositionOpen = true
        )
    }
    val title = if (operation.isStoppedAfterTrade) {
        if (operation.error?.code == "withdrawal_failed") {
            perpsWithdrawalFailedTitle(order.withdrawalAmount)
        } else {
            perpsOrderTitle(traded, OperationDisplayData.Phase.COMPLETED, asset?.symbol, isHidden)
        }
    } else {
        perpsOrderTitle(traded, phase, asset?.symbol, isHidden)
    }
    return OperationDisplayData(
        operation.id,
        phase,
        title,
        subtitle,
        perpsOrderStatus(operation, order, isHidden),
        progress(operation),
        image,
        actionTitle
    )
}

/** The titles of the order feedback the Futures screens show elsewhere, as on iOS */
internal fun perpsOrderTitle(
    order: MApiOperation.Order,
    phase: OperationDisplayData.Phase,
    symbol: String?,
    isHidden: Boolean
): String {
    val isActive =
        phase == OperationDisplayData.Phase.IN_PROGRESS ||
            phase == OperationDisplayData.Phase.NEEDS_ACTION
    if (order.kind == PERPS_QUOTE_WITHDRAW) {
        // A failed one names what left the Futures balance, before the costs of sending it, as its toast does
        if (phase == OperationDisplayData.Phase.FAILED) {
            return perpsWithdrawalFailedTitle(order.withdrawalAmount ?: order.amount)
        }
        val key = if (isActive) "\$operation_withdrawing_title" else "\$operation_withdrawn_title"
        return LocaleController.getStringWithKeyValues(
            key,
            listOf("%amount%" to wrapLtrInRtl(money(order.amount, isHidden)))
        )
    }
    val (progress, completed, failed) = when (order.kind) {
        PERPS_QUOTE_MARGIN_REMOVAL -> Triple("Remove Margin", "Margin Removed", "Failed")

        PERPS_QUOTE_MARGIN -> Triple("Add Margin", "Margin Added", "Failed")

        PERPS_QUOTE_OPEN -> Triple(
            "Opening %leverage% %side% %asset%",
            "%leverage% %side% %asset% Opened",
            "Position Didn't Open"
        )

        PERPS_QUOTE_CLOSE -> Triple(
            "Closing %leverage% %side% %asset%",
            "Position Closed",
            "Position Didn't Close"
        )

        PERPS_QUOTE_REDUCE -> Triple(
            "Reducing %leverage% %side% %asset%",
            "Position Reduced",
            "Position Didn't Reduce"
        )

        else -> Triple(
            "Increasing %leverage% %side% %asset%",
            "Position Increased",
            "Position Didn't Increase"
        )
    }
    val template = when {
        isActive -> progress
        phase == OperationDisplayData.Phase.COMPLETED -> completed
        else -> failed
    }
    val side = when (order.side) {
        MApiPerpsSide.LONG -> LocaleController.getString("\$perps_feedback_long")
        MApiPerpsSide.SHORT -> LocaleController.getString("\$perps_feedback_short")
        null -> ""
    }
    return LocaleController.getStringWithKeyValues(
        template,
        listOf(
            "%leverage%" to order.leverage?.let { wrapLtrInRtl("${it}x") }.orEmpty(),
            "%side%" to side,
            // A catalogue not read yet leaves the venue's name, the last part of the ID
            "%asset%" to (symbol ?: order.assetId.substringAfterLast(":"))
        )
    ).split(" ").filter { it.isNotEmpty() }.joinToString(" ")
}

private fun perpsOrderStatus(
    operation: MApiOperation,
    order: MApiOperation.Order,
    isHidden: Boolean
): String {
    val isExit = order.deposit == null && !isPerpsMarginChange(order.kind)
    return when (operation.state) {
        OPERATION_COMPLETED -> when {
            isHidden && isPerpsMarginChange(order.kind) -> HIDDEN_AMOUNT

            isPerpsMarginChange(order.kind) ->
                order.amount.toBigDecimalOrNull()?.let { it.paymentText() + " USDC" } ?: "—"

            !isExit || order.kind == PERPS_QUOTE_WITHDRAW -> money(order.amount, isHidden)

            // A reduce or close whose proceeds the venue did not offer to withdraw leaves them in the balance
            else -> order.withdrawalAmount?.let { money(it, isHidden) }
                ?: LocaleController.getString("\$perps_operation_in_balance")
        }

        OPERATION_NEEDS_AUTHORIZATION -> LocaleController.getString(
            "\$operation_step_authorize"
        )

        OPERATION_NEEDS_ATTENTION, OPERATION_FAILED, OPERATION_CANCELLED ->
            LocaleController.getString(
                perpsOrderProblemKey(operation.error, hasDeposit = order.deposit != null)
            )

        else -> LocaleController.getString(
            when {
                operation.stepState("deposit") == "running" -> "\$operation_step_deposit"

                // The backend places the order once the deposit arrives
                operation.stepState(
                    "deposit"
                ) == "done" && operation.stepState("trade") != "done" ->
                    "\$operation_step_arrival"

                operation.stepState(
                    "withdrawal"
                ) == "running" -> "\$operation_step_withdraw"

                else -> "\$operation_step_order"
            }
        )
    }
}

/** Where the funds of an order that stopped are, or why one that moved none was refused */
private fun perpsOrderProblemKey(error: MApiOperation.Failure?, hasDeposit: Boolean): String =
    when (error?.code) {
        "not_sent" -> "\$operation_nothing_spent"

        "deposit_uncertain", "withdrawal_uncertain" -> "\$operation_check_activity"

        "order_uncertain" -> "\$operation_check_positions"

        // A deposit had reached the Futures balance before its order failed
        "order_failed" -> if (hasDeposit) {
            "\$perps_operation_in_balance"
        } else {
            PerpsRegionAccess.entries.firstOrNull { it.refusalCode == error.message }?.refusalCode
                ?: "\$perps_operation_nothing_changed"
        }

        else -> "\$perps_operation_in_balance"
    }

private const val COIN_DECIMALS = 8

// What an amount reads as while amounts are hidden, as on iOS and Classic
private const val HIDDEN_AMOUNT = "***"

/** A close or reduce that traded and then stopped did so at withdrawing its proceeds. */
internal val MApiOperation.isStoppedAfterTrade: Boolean
    get() = OperationDisplayAdapter.phase(state) == OperationDisplayData.Phase.FAILED &&
        stepState("trade") == "done"

/**
 * What the In Progress sections and the banners show of the operations, which follow them until they end. An operation
 * a toast tells of shows in neither until the toast goes, as on iOS.
 */
object OperationsPresentation {
    // While a confirmation starts an operation, when it began, per account. An operation that starts meanwhile and ends
    // before the confirmation closes shows how it ended there, so no toast repeats it.
    private val startTimes = mutableMapOf<String, Long>()

    // How many toasts, on screen or waiting for their turn, tell of each operation
    private val toastCounts = mutableMapOf<String, Int>()
    private val handler = Handler(Looper.getMainLooper())
    private val notifyBanners = Runnable { WalletCore.notifyEvent(WalletEvent.OperationsUpdated) }

    /** Call before the confirmation that starts an operation, and [endStart] once it closes or hands it over */
    fun beginStart(accountId: String) {
        startTimes[accountId] = System.currentTimeMillis()
    }

    fun endStart(accountId: String) {
        startTimes.remove(accountId)
    }

    /** Whether a confirmation is starting the operation, which then shows how it ended itself */
    internal fun isStarting(operation: MApiOperation): Boolean =
        startTimes[operation.accountId]?.let { operation.createdAt >= it } == true

    /**
     * Holds back the banner of [operationId] while the toast after its confirmation plays or shows, until that toast
     * goes, even for another toast. Call right after `SuccessToastOverlay.play`.
     */
    fun holdBannerUnderSuccessToast(operationId: String) {
        holdBanner(operationId)
        SuccessToastOverlay.doWhenGone { releaseBanner(operationId) }
    }

    /**
     * Holds back the card and banner of [operationId] while a toast tells of it, or waits for its turn to, until
     * [releaseBanner], once for each call. Two toasts may tell of one operation at once, as the result after the toast
     * of its confirmation, so it shows again only once neither does.
     */
    internal fun holdBanner(operationId: String) {
        val count = (toastCounts[operationId] ?: 0) + 1
        toastCounts[operationId] = count
        if (count == 1) updateBanners()
    }

    internal fun releaseBanner(operationId: String) {
        val count = toastCounts[operationId] ?: return
        if (count > 1) {
            toastCounts[operationId] = count - 1
            return
        }
        toastCounts.remove(operationId)
        updateBanners()
    }

    /** Whether a toast tells of the operation, whose banner waits for it to go */
    internal fun isBannerHeld(operationId: String): Boolean = operationId in toastCounts

    /**
     * The account's operations in progress, those waiting for the user, those that stopped until the user hides them,
     * and those that just completed, newest first, but none while a toast tells of it
     */
    fun makeCards(
        accountId: String?,
        isIncluded: (MApiOperation) -> Boolean = { true }
    ): List<OperationDisplayData> = makeCardsIncludingHeld(accountId) {
        isIncluded(it) && it.id !in toastCounts
    }

    /**
     * The account's banners: the newest operation in progress, and the newest that stopped or waits for the user. A
     * completed operation has none, only its toast, unless it filled in part, and a stopped one has none once a later
     * operation of its kind, or a later Futures trade or withdrawal, puts its funds to use. A banner held back for a
     * toast leaves its place empty rather than to an older operation.
     */
    fun makeBanners(
        accountId: String?,
        isIncluded: (MApiOperation) -> Boolean = { true }
    ): List<OperationDisplayData> {
        val operations = OperationsStore.operations(accountId)
        val cards = makeCardsIncludingHeld(accountId) { operation ->
            val isStopped = operation.isStopped || OperationDisplayAdapter.isPartialClose(operation)
            isIncluded(operation) && (!isStopped || !isPutToUse(operation, operations))
        }
        // A banner a toast holds back leaves its place empty rather than to an older operation
        return listOfNotNull(
            cards.firstOrNull { it.phase == OperationDisplayData.Phase.IN_PROGRESS },
            cards.firstOrNull {
                it.phase == OperationDisplayData.Phase.FAILED ||
                    it.phase == OperationDisplayData.Phase.NEEDS_ACTION || it.leavesPositionOpen ||
                    it.isFilledInPart
            }
        ).filter { it.id !in toastCounts }
    }

    private fun makeCardsIncludingHeld(
        accountId: String?,
        isIncluded: (MApiOperation) -> Boolean
    ): List<OperationDisplayData> = OperationsStore.operations(accountId).filter { operation ->
        // The record of a routed order shows as that order alone
        if (operation.routeOperationId != null || !isIncluded(operation)) return@filter false
        when (operation.state) {
            // One filled in part stays, as one that stopped does, until the user hides it
            OPERATION_COMPLETED -> OperationsStore.isRecentlyCompleted(operation.id) ||
                OperationDisplayAdapter.isPartialClose(operation) ||
                OperationDisplayAdapter.isPartialRouteOrder(operation)

            OPERATION_CANCELLED -> false

            else -> true
        }
    }.sortedByDescending { it.createdAt }.mapNotNull(OperationDisplayAdapter::make)

    private fun isPutToUse(operation: MApiOperation, operations: List<MApiOperation>): Boolean {
        if (operations.any { it.kind == operation.kind && it.createdAt > operation.createdAt }) {
            return true
        }
        if (!OperationDisplayAdapter.isPerpsOrder(operation)) return false
        val accountId = operation.accountId
        val hasLaterTrade = PerpsStore.fillsFor(accountId).orEmpty().any {
            it.time > operation.updatedAt && !it.isFailed &&
                it.activityType != MApiPerpsActivityType.LIQUIDATED
        }
        return hasLaterTrade || listOfNotNull(
            PerpsStore.pendingOperation(accountId),
            PerpsStore.visibleWithdrawal(accountId)
        ).any { it.id != operation.id && it.createdAt > operation.updatedAt }
    }

    // Once the toasts of the moment have changed hands, so a banner one toast passes to the next doesn't blink
    private fun updateBanners() {
        handler.removeCallbacks(notifyBanners)
        handler.post(notifyBanners)
    }
}

/** "Couldn't Withdraw 12 USDC", without the amount while it isn't known or amounts are hidden */
internal fun perpsWithdrawalFailedTitle(amount: String?): String {
    if (amount?.toBigDecimalOrNull() == null || WGlobalStorage.getIsSensitiveDataProtectionOn()) {
        return LocaleController.getString("PerpsWithdrawalFailedTitle")
    }
    return LocaleController.getStringWithKeyValues(
        "\$operation_withdrawal_failed_title",
        listOf("%amount%" to wrapLtrInRtl(money(amount, isHidden = false)))
    )
}

// The amounts of an operation are the USDC it moves, as its banner shows them on iOS and Classic, or a mask while amounts
// are hidden
internal fun money(value: String?, isHidden: Boolean): String {
    if (isHidden) return HIDDEN_AMOUNT
    val amount = value?.toBigDecimalOrNull() ?: return "—"
    return amount.toDouble().toUsdcString(FuturesReceipt.USDC, isEstimated = false)
}

/**
 * The market, the leverage and the side of an order, as in "BTC 2x Long". The Latin ticker is wrapped, so in Arabic and
 * Persian it doesn't turn the line left to right.
 */
internal fun perpsPositionLabel(order: MApiOperation.Order): String {
    // A catalogue not read yet leaves the venue's name, the last part of the ID
    val ticker =
        PerpsStore.assetsById[order.assetId]?.symbol ?: order.assetId.substringAfterLast(":")
    val side = order.side ?: return ticker
    val market = wrapLtrInRtl(ticker)
    val leverage = order.leverage?.takeIf { it > 0 } ?: return "$market ${side.title}"
    return "$market ${leverage}x ${side.title}"
}
