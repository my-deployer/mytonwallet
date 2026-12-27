package io.mywallet.app_air.uifutures.viewControllers.futuresOperation

import android.animation.ValueAnimator
import android.os.Build
import android.os.SystemClock
import android.view.View
import androidx.constraintlayout.widget.ConstraintLayout
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.base.showAlert
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToastOverlay
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.toFuturesAmountString
import io.mywallet.app_air.uifutures.R
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.wrapLtrInRtl
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.futuresErrorText
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationResultToasts
import io.mywallet.app_air.walletbasecontext.DEBUG_MODE
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.PERPS_FUNDING_BALANCE
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_FAILED
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_REDUCE
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Tells how an order ended once Review has closed, without taking ownership of execution: a toast at the bottom, which
 * hides by itself and opens the trade or the failure. Its banners on Futures follow it until then.
 */
internal class FuturesOrderFeedback private constructor(private val window: WWindow) :
    WalletCore.EventObserver,
    View.OnAttachStateChangeListener {

    private val root = window.windowView
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var current: MApiPerpsOperation? = null
    private val failures = mutableMapOf<Pair<String, String>, MApiPerpsOperation>()

    /** Completes when Review hands the order over (`true`) or shows its result itself (`false`). */
    private var confirmation: CompletableDeferred<Boolean>? = null
    private var timer: Job? = null
    private var toast: FuturesOrderToastView? = null
    private var toastOrder: MApiPerpsOperation? = null
    private var toastStage: Stage? = null
    private var isAwaitingUnlock = false

    init {
        root.addOnAttachStateChangeListener(this)
    }

    fun begin(operation: MApiPerpsOperation) {
        timer?.cancel()
        removeToast()
        confirmation?.complete(true)
        confirmation = CompletableDeferred()
        current = operation
        failures.remove(operation.accountId to operation.assetId)
    }

    /** A fast result waits until the confirmation is off screen. */
    fun dismissConfirmation(operation: MApiPerpsOperation, dismiss: (() -> Unit) -> Boolean) {
        val handoff = confirmation?.takeIf { current?.id == operation.id }
        if (handoff == null) {
            dismiss {}
            return
        }
        if (!dismiss { handoff.complete(true) }) handoff.complete(true)
    }

    /** Review shows the result itself, so no toast or banner follows it. */
    fun keepInReview(operation: MApiPerpsOperation) {
        if (current?.id == operation.id) confirmation?.complete(false)
    }

    /** Review closed without handing the order over, so the result shows here. */
    fun releaseConfirmation(operationId: String) {
        if (current?.id == operationId) confirmation?.complete(true)
    }

    fun follow(operation: MApiPerpsOperation, execution: Deferred<MApiPerpsOperation>) {
        scope.launch {
            val settledOperation = execution.await()
            val result = settledOperation.copy(
                reviewedQuote = settledOperation.reviewedQuote ?: operation.reviewedQuote
            )
            val isHandedOff = confirmation?.takeIf { current?.id == operation.id }?.await() ?: true
            // An order of another account took over the toast; the failure still shows on its account
            if (current?.id != operation.id) {
                if (result.isFeedbackFailure) {
                    failures[result.accountId to result.assetId] = result
                    notifyUpdate()
                }
                return@launch
            }
            current = null
            confirmation = null
            if (isHandedOff) tell(result)
            notifyUpdate()
        }
    }

    /** Keeps a failure for its banner, and shows a toast of either result */
    private fun tell(result: MApiPerpsOperation) {
        val stage = when {
            result.isFeedbackFailure -> Stage.FAILURE
            result.state == PERPS_OPERATION_COMPLETED && result.error == null -> Stage.SUCCESS
            else -> return
        }
        if (stage == Stage.FAILURE) failures[result.accountId to result.assetId] = result
        // The toast shows only for the account shown, and not over the trade's receipt or the order's status
        if (result.accountId != AccountStore.activeAccountId ||
            OperationResultToasts.isStatusShown()
        ) {
            return
        }
        // On every screen, Futures included, beside the failure's banner, as on iOS and Classic
        showToast(result, stage)
        scheduleDismiss(
            if (stage == Stage.FAILURE) FAILURE_DURATION_MS else SUCCESS_DURATION_MS
        )
    }

    /** Tells how orders ended that were still running when their execution returned or the app closed */
    private fun tellLateOutcomes() {
        if (!OperationResultToasts.isAppShown) {
            if (isAwaitingUnlock) return
            isAwaitingUnlock = window.deferUntilUnlocked {
                isAwaitingUnlock = false
                tellLateOutcomes()
            }
            return
        }
        val accountId = AccountStore.activeAccountId ?: return
        val outcomes = PerpsStore.takeLateOutcomes(accountId).filter { it.hasOrderFeedback }
        if (outcomes.isEmpty()) return
        outcomes.forEach(::tell)
        notifyUpdate()
    }

    /**
     * The toast tells how the order ended, so its banner doesn't repeat it meanwhile. A failure keeps its banner beside
     * the toast, with what to do about it.
     */
    fun hidesBanner(operation: MApiPerpsOperation): Boolean =
        toastOrder?.id == operation.id && toastStage != Stage.FAILURE

    fun failureFor(accountId: String?, assetId: String? = null): MApiPerpsOperation? =
        failures.values.lastOrNull {
            it.accountId == accountId && (assetId == null || it.assetId == assetId) &&
                !hidesBanner(it)
        }

    fun dismissFailure(operation: MApiPerpsOperation) {
        val market = operation.accountId to operation.assetId
        if (failures[market]?.id != operation.id) return
        failures.remove(market)
        notifyUpdate()
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            // The realized PnL of a close shows once its fill is read
            WalletEvent.PerpsUpdated -> {
                if (toastStage == Stage.SUCCESS) {
                    toastOrder?.let { toast?.updateText(label(it, Stage.SUCCESS)) }
                }
                tellLateOutcomes()
            }

            is WalletEvent.AccountChanged -> hideToast(animated = false)

            else -> {}
        }
    }

    override fun onViewAttachedToWindow(v: View) = Unit

    override fun onViewDetachedFromWindow(v: View) {
        scope.cancel()
        removeToast()
        WalletCore.unregisterObserver(this)
        v.removeOnAttachStateChangeListener(this)
        v.setTag(R.id.futures_order_feedback, null)
    }

    // Where the app's toasts rest, above the bar or the panel at the bottom of the screen on top
    private fun showToast(operation: MApiPerpsOperation, stage: Stage) {
        val enters = toast == null
        val currentToast = toast ?: FuturesOrderToastView(window).also { pill ->
            toast = pill
            pill.setOnClickListener { openToast() }
            root.addView(
                pill,
                ConstraintLayout.LayoutParams(
                    ConstraintLayout.LayoutParams.MATCH_CONSTRAINT,
                    ConstraintLayout.LayoutParams.WRAP_CONTENT
                ).apply {
                    startToStart = ConstraintLayout.LayoutParams.PARENT_ID
                    endToEnd = ConstraintLayout.LayoutParams.PARENT_ID
                    bottomToBottom = ConstraintLayout.LayoutParams.PARENT_ID
                    bottomMargin = SuccessToastOverlay.bottomInset(window)
                    // As iOS's overlay toast: 12 dp from the sides, as wide as on a large phone
                    matchConstraintMaxWidth = TOAST_MAXIMUM_WIDTH.dp
                    marginStart = TOAST_SIDE_INSET.dp
                    marginEnd = TOAST_SIDE_INSET.dp
                }
            )
        }
        toastOrder = operation
        toastStage = stage
        currentToast.bind(label(operation, stage), isFailure = stage == Stage.FAILURE)
        if (enters) currentToast.playEntrance()
    }

    // The trade's receipt, as its row in Activity opens it, or why the order failed, as its banner tells
    private fun openToast() {
        val operation = toastOrder ?: return
        val stage = toastStage ?: return
        val screen = window.topViewController ?: return
        hideToast()
        if (stage == Stage.FAILURE) {
            screen.showAlert(label(operation, stage), futuresErrorText(operation.error.orEmpty()))
            return
        }
        FuturesOperationFlows.showOrder(
            screen,
            operation.accountId,
            operation.assetId,
            operation.kind,
            operation.orderId
        )
    }

    private fun scheduleDismiss(duration: Long) {
        timer?.cancel()
        timer = scope.launch {
            val deadline = SystemClock.elapsedRealtime() + duration
            while (SystemClock.elapsedRealtime() < deadline) {
                if (window.topViewController?.isLockedScreen == true) break
                delay(minOf((deadline - SystemClock.elapsedRealtime()).coerceAtLeast(1), 80L))
            }
            timer = null
            hideToast()
        }
    }

    private fun hideToast(animated: Boolean = true) {
        timer?.cancel()
        timer = null
        val pill = toast ?: return
        if (!animated) {
            removeToast()
            notifyUpdate()
            return
        }
        if (toastStage == null) return
        toastStage = null
        pill.playExit {
            if (toast === pill && toastStage == null) {
                removeToast()
                notifyUpdate()
            }
        }
    }

    private fun removeToast() {
        toast?.let(root::removeView)
        toast = null
        toastOrder = null
        toastStage = null
    }

    private fun notifyUpdate() = WalletCore.notifyEvent(WalletEvent.PerpsUpdated)

    enum class Stage { PROGRESS, SUCCESS, FAILURE }

    private enum class Copy(val progress: String, val success: String, val failure: String) {
        OPEN(
            "Opening %leverage% %side% %asset%",
            "%leverage% %side% %asset% Opened",
            "Position Didn't Open"
        ),
        CLOSE("Closing %leverage% %side% %asset%", "Position Closed", "Position Didn't Close"),
        INCREASE(
            "Increasing %leverage% %side% %asset%",
            "Position Increased",
            "Position Didn't Increase"
        ),
        REDUCE("Reducing %leverage% %side% %asset%", "Position Reduced", "Position Didn't Reduce")
    }

    companion object {
        private const val SUCCESS_DURATION_MS = 3_000L
        private const val FAILURE_DURATION_MS = 4_000L
        private const val TOAST_MAXIMUM_WIDTH = 480
        private const val TOAST_SIDE_INSET = 12

        fun get(window: WWindow?): FuturesOrderFeedback? =
            window?.windowView?.getTag(R.id.futures_order_feedback) as? FuturesOrderFeedback

        fun attach(window: WWindow): FuturesOrderFeedback {
            val feedback = get(window) ?: FuturesOrderFeedback(window).also {
                window.windowView.setTag(R.id.futures_order_feedback, it)
            }
            // `WalletCore.destroyBridge` drops observers
            WalletCore.unregisterObserver(feedback)
            WalletCore.registerObserver(feedback)
            feedback.tellLateOutcomes()
            return feedback
        }

        fun label(operation: MApiPerpsOperation, stage: Stage): String {
            // A filled close or reduce stopped at sending its proceeds, so the withdrawal failed
            if (stage == Stage.FAILURE && operation.isExitFilled) {
                return futuresWithdrawalFailedTitle(operation)
            }
            val copy = when (operation.kind) {
                PERPS_QUOTE_OPEN -> Copy.OPEN
                PERPS_QUOTE_CLOSE -> Copy.CLOSE
                PERPS_QUOTE_INCREASE -> Copy.INCREASE
                else -> Copy.REDUCE
            }
            val template = when (stage) {
                Stage.PROGRESS -> copy.progress
                Stage.SUCCESS -> copy.success
                Stage.FAILURE -> copy.failure
            }
            val quote = operation.reviewedQuote
            val asset = PerpsStore.snapshotFor(operation.accountId)?.assets
                ?.firstOrNull { it.id == operation.assetId }
                ?: PerpsStore.assetsById[operation.assetId]
            val side = when (quote?.side) {
                MApiPerpsSide.LONG -> LocaleController.getString("\$perps_feedback_long")
                MApiPerpsSide.SHORT -> LocaleController.getString("\$perps_feedback_short")
                null -> ""
            }
            val leverage = quote?.leverage?.let { wrapLtrInRtl("${it}x") }.orEmpty()
            val title = LocaleController.getStringWithKeyValues(
                template,
                listOf(
                    "%leverage%" to leverage,
                    "%side%" to side,
                    "%asset%" to (asset?.symbol ?: futuresOperationSymbol(operation))
                )
            ).trim()
            val pnl = if (stage == Stage.SUCCESS && operation.kind == PERPS_QUOTE_CLOSE) {
                operation.orderId?.let { id ->
                    PerpsStore.fillsFor(operation.accountId)?.firstOrNull {
                        it.oid == id && it.asset?.id == operation.assetId
                    }?.realizedPnl
                }
            } else {
                null
            }
            if (pnl == null) return title
            return "$title ${wrapLtrInRtl(pnl.toFuturesAmountString(showPositiveSign = true))}"
        }
    }
}

internal val MApiPerpsOperation.hasOrderFeedback: Boolean
    get() = kind == PERPS_QUOTE_OPEN || kind == PERPS_QUOTE_CLOSE ||
        kind == PERPS_QUOTE_INCREASE || kind == PERPS_QUOTE_REDUCE

internal val MApiPerpsOperation.isFeedbackFailure: Boolean
    get() = state == PERPS_OPERATION_FAILED

internal fun MApiPerpsOperation.paysFromArbitrum(): Boolean =
    (kind == PERPS_QUOTE_OPEN || kind == PERPS_QUOTE_INCREASE) &&
        reviewedQuote?.let {
            it.funding != PERPS_FUNDING_BALANCE &&
                (it.paymentAmount.toDoubleOrNull() ?: 0.0) > 0
        } == true

internal fun animatesOrderFeedback(): Boolean = WGlobalStorage.getAreAnimationsActive() &&
    (
        !DEBUG_MODE || Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
            ValueAnimator.areAnimatorsEnabled()
        )
