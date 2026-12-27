package io.mywallet.app_air.uifutures.viewControllers.futuresOperation

import android.os.Build
import android.text.Spannable
import android.text.SpannableStringBuilder
import android.view.View
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.showAlert
import io.mywallet.app_air.uicomponents.helpers.spans.WForegroundColorSpan
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.widgets.passcode.headers.PasscodeHeaderSendView
import io.mywallet.app_air.uifutures.FuturesPasscodeConfirmVC
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.BALANCE_PRIMARY_SIZE
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toWithdrawalUsdcText
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.isTradeOf
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.presentAllFuturesActivities
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.presentFuturesActivity
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.presentFuturesOperationReceipt
import io.mywallet.app_air.uifutures.viewControllers.futuresPosition.FuturesPositionVC
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayAdapter
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationSamples
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationToastController
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationsKeepAlive
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationsPresentation
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationsRouter
import io.mywallet.app_air.uifutures.viewControllers.operations.isStoppedAfterTrade
import io.mywallet.app_air.uipasscode.ProtectedActionAuth
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeViewState
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.views.PasscodeScreenView
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_AUTHORIZATION
import io.mywallet.app_air.walletcore.moshi.PERPS_FUNDING_BALANCE
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_FAILED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_RUNNING
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_REDUCE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_WITHDRAW
import io.mywallet.app_air.walletcore.moshi.isPerpsMarginChange
import io.mywallet.app_air.walletcore.moshi.isPerpsSwapFunding
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.OperationsStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.lang.ref.WeakReference
import kotlin.coroutines.cancellation.CancellationException
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

/** What a Futures order's card and toast do: finish its withdrawal, hide it, or open what it changed */
internal object FuturesOperationFlows {
    /**
     * What an order's toast, banner and row open: its status while it runs, which says the step it is at, even where
     * the SDK has no record of it yet, and its receipt once it ended, with its trade where the history has it, as iOS
     * presents it; its status where it has no receipt
     */
    fun showOperation(screen: WViewController, operation: MApiOperation) {
        val order = operation.order ?: return
        // Margin changes have no trade to match.
        if (isPerpsMarginChange(order.kind)) {
            val activityId = order.activityId ?: operation.id
            PerpsStore.activitiesFor(operation.accountId)
                ?.firstOrNull { it.activityId == activityId }
                ?.let(screen::presentFuturesActivity)
            return
        }
        // A sample, which the SDK has no record of
        val saved = PerpsStore.operation(operation.accountId, operation.id)
            ?.takeUnless { OperationSamples.isSample(operation.id) }
        // The saved receipt can say a timed-out withdrawal failed, or only describe the trade before it.
        if (saved == null || operation.canContinueUnattended ||
            OperationDisplayAdapter.isOutcomeUnknown(operation) || operation.isStoppedAfterTrade
        ) {
            (saved ?: operation.mirroredPerpsOperation())?.let(screen::presentFuturesOperation)
            return
        }
        val fill = PerpsStore.fillsFor(operation.accountId)?.firstOrNull {
            it.isTradeOf(order.activityId, saved.orderId, saved.assetId)
        }
        if (!screen.presentFuturesOperationReceipt(saved, fill)) {
            fill?.let(screen::presentFuturesActivity) ?: screen.presentFuturesOperation(saved)
        }
    }

    /** The trade's receipt once the activity lists it; otherwise the position, or the activity of a withdrawal */
    fun showOrder(
        screen: WViewController,
        accountId: String,
        assetId: String,
        kind: String,
        orderId: Long?,
        activityId: String? = null
    ) {
        val fill = PerpsStore.fillsFor(accountId)?.firstOrNull {
            it.isTradeOf(activityId, orderId, assetId)
        }
        if (fill != null) {
            screen.presentFuturesActivity(fill)
            return
        }
        val coin = PerpsStore.assetsById[assetId]?.name
        if (kind == PERPS_QUOTE_WITHDRAW || coin == null) {
            screen.presentAllFuturesActivities()
        } else {
            // Pushed as Futures home does, so the position has its way back
            val navigation = screen.navigationController?.tabBarController?.mainNavigationController
                ?: screen.navigationController
            navigation?.push(FuturesPositionVC(screen.context, coin))
                ?: screen.presentInNavigation(FuturesPositionVC(screen.context, coin))
        }
    }

    /** Authorizes the withdrawal of an order's proceeds, or hides one that ended */
    fun continueOperation(screen: WViewController, operation: MApiOperation) {
        if (operation.state == OPERATION_NEEDS_AUTHORIZATION) {
            finishWithdrawal(screen, operation)
            return
        }
        OperationToastController.scope.launch {
            try {
                OperationsStore.dismiss(operation)
            } catch (e: Exception) {
                screen.showFailure(e)
            }
        }
    }

    private fun finishWithdrawal(screen: WViewController, operation: MApiOperation) {
        val window = screen.window ?: return
        var sheet: WNavigationController? = null
        var isSubmitted = false
        fun resume(enclaveToken: String) {
            if (isSubmitted || !ConfigStore.isFuturesEnabled) return
            isSubmitted = true
            // A sample, which the SDK has no record of, plays its withdrawal itself
            if (OperationSamples.resume(operation)) {
                sheet?.let { window.dismissNav(it) }
                return
            }
            OperationToastController.scope.launch {
                val resumed = try {
                    OperationsStore.resume(operation, enclaveToken)
                } catch (e: Exception) {
                    sheet?.let { window.dismissNav(it) }
                    screen.showFailure(e)
                    return@launch
                }
                // The user resumed it, so it keeps the app running off screen while it runs
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                    OperationsKeepAlive.follow(resumed.id)
                }
                // Its banners follow the withdrawal from here
                sheet?.let { window.dismissNav(it) }
            }
        }
        ProtectedActionAuth.confirm(
            onConfirmed = ::resume,
            requiresFreshAuthentication = true,
            onPasscodeRequired = {
                sheet = OperationsRouter.makeConfirmationSheet(window, operation.id)?.apply {
                    setRoot(
                        FuturesPasscodeConfirmVC(
                            screen.context,
                            PasscodeViewState.CustomHeader(
                                passcodeHeader(screen, operation),
                                LocaleController.getString("\$perps_operation_finish")
                            ),
                            task = ::resume
                        )
                    )
                    window.present(this)
                }
            }
        )
    }

    // No review comes before this passcode, so it shows the Bridge Fee under where the USDC goes
    private fun passcodeHeader(screen: WViewController, operation: MApiOperation): View {
        val order = operation.order
        val amount = (order?.withdrawalAmount ?: order?.amount)?.toDoubleOrNull()
        val availableHeight = screen.window?.windowView?.height ?: 0
        return PasscodeHeaderSendView(
            WeakReference(screen),
            (availableHeight * PasscodeScreenView.TOP_HEADER_MAX_HEIGHT_RATIO).roundToInt(),
            titleSizeSp = BALANCE_PRIMARY_SIZE
        ).apply {
            val destination = withdrawalSubtitle(operation.accountId)
            val fee = releasedWithdrawalFee(operation)
            config(
                TokenStore.getToken(PERPS_PAYMENT_TOKEN_ID)?.let { Content.of(it, false) }
                    ?: Content(Content.Image.Empty),
                amount?.toWithdrawalUsdcText() ?: "—",
                if (fee != null) destination.withBridgeFee(fee) else destination
            )
        }
    }

    /**
     * The Bridge Fee of a withdrawal of a reduce's or close's proceeds: the fee its order was reviewed with, or else the
     * one a withdrawal of the balance costs now
     */
    private fun releasedWithdrawalFee(operation: MApiOperation): String? {
        val reviewed = PerpsStore.operation(operation.accountId, operation.id)?.reviewedQuote
        val fee = reviewed?.bridgeFee
            ?: PerpsStore.snapshotFor(operation.accountId)?.balanceWithdrawal?.bridgeFee
        return fee?.toDoubleOrNull()?.toWithdrawalUsdcText()
    }

    private fun CharSequence.withBridgeFee(fee: String) = SpannableStringBuilder(this).apply {
        append("\n")
        val start = length
        append("${LocaleController.getString("PerpsBridgeFee")} $fee")
        setSpan(
            WForegroundColorSpan(WColor.SecondaryText),
            start,
            length,
            Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
        )
    }

    private fun WViewController.showFailure(error: Throwable) {
        if (error is CancellationException) return
        showAlert(
            LocaleController.getString("Error"),
            error.message ?: LocaleController.getString("Error")
        )
    }
}

/**
 * "Withdraw to" and the wallet that the USDC reaches, as the passcode header of a transfer names its
 * recipient
 */
internal fun PasscodeHeaderSendView.withdrawalSubtitle(accountId: String): CharSequence {
    val account = AccountStore.accountById(accountId)
        ?: return LocaleController.getString("PerpsBalanceWithdrawalTitle")
    val withdraw = LocaleController.getString("PerpsWithdraw")
    return buildToAccountSubtitle("$withdraw ${LocaleController.getString("to")}", account)
}

/**
 * Whether the SDK records the order as a long operation, which its banners follow: it moves funds
 * to or from the wallet
 */
internal val MApiPerpsQuote.movesFunds: Boolean
    get() = kind == PERPS_QUOTE_REDUCE || depositsFromWallet ||
        (kind == PERPS_QUOTE_CLOSE && withdrawToWallet != false)

/**
 * Whether the order's own banner gives way: the SDK records it as a long operation, whose banners show it, or a toast
 * tells of it for now
 */
internal val MApiPerpsOperation.isShownElsewhere: Boolean
    get() = OperationsStore.operation(id) != null || OperationsPresentation.isBannerHeld(id)

/** Paid by a deposit from the wallet */
internal val MApiPerpsQuote.depositsFromWallet: Boolean
    get() = isPerpsSwapFunding(funding) ||
        (funding != PERPS_FUNDING_BALANCE && (paymentAmount.toDoubleOrNull() ?: 0.0) > 0)

/**
 * Hands an order the SDK records to its banners as soon as it has started, as the SDK sets out to
 * send its deposit from the wallet or sign it, so [onHandedOff] closes the confirmation without
 * waiting for the deposit or the trade. An order that fails before that stays in the confirmation,
 * which says why. Call [start] before executing, and [stop] once the confirmation keeps the order.
 */
internal class FuturesOperationHandoff(
    private val accountId: String,
    private val operationId: String,
    private val onHandedOff: (MApiOperation) -> Unit
) : WalletCore.EventObserver {
    private var isActive = false

    fun start() {
        isActive = true
        OperationsStore.load(accountId)
        // An end the confirmation shows itself makes no toast
        OperationsPresentation.beginStart(accountId)
        WalletCore.registerObserver(this)
    }

    fun stop() {
        if (!isActive) return
        isActive = false
        WalletCore.unregisterObserver(this)
        OperationsPresentation.endStart(accountId)
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        if (walletEvent != WalletEvent.OperationsUpdated &&
            walletEvent != WalletEvent.PerpsUpdated
        ) {
            return
        }
        if (!isStarted()) return
        val operation = OperationsStore.operation(operationId) ?: return
        stop()
        onHandedOff(operation)
    }

    private fun isStarted(): Boolean {
        val order = PerpsStore.operation(accountId, operationId) ?: return false
        return when (order.state) {
            PERPS_OPERATION_RUNNING -> order.stage != "preparing"
            PERPS_OPERATION_FAILED -> false
            else -> true
        }
    }
}
