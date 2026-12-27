package io.mywallet.app_air.uifutures.viewControllers.operations

import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.helpers.PopupHelpers
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesActivityVC
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.FuturesOperationVC
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.FuturesOrderFeedback
import io.mywallet.app_air.uifutures.viewControllers.swapRoute.SwapRouteProgressVC
import io.mywallet.app_air.walletcontext.WalletContextManager
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.OPERATION_CANCELLED
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_AUTHORIZATION
import io.mywallet.app_air.walletcore.moshi.routeOperationId
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.OperationsStore

/**
 * Tells how a long operation of the shown account ended unless its own screen shows it: a short toast at the bottom with
 * the result, which opens the operation, as on iOS. Its banners and Activity follow it until then. An operation whose
 * next step comes to need the user's signature asks for it the same way while the app is on screen and unlocked, as on
 * iOS, and a tap opens the confirmation; its banner keeps asking beside the toast, and alone after a return.
 */
object OperationResultToasts : WalletCore.EventObserver {
    // The state each operation was last seen in. An operation the app sees for the first time, as after a launch, has
    // no earlier state, so an end it reached meanwhile makes no toast.
    private var states = emptyMap<String, MApiOperation>()
    private var isAppActive = true

    /**
     * Follows the operations, and the orders that only [window] tells of, from now on, registering anew since
     * `WalletCore.destroyBridge` drops observers
     */
    fun start(window: WWindow?) {
        WalletCore.unregisterObserver(this)
        WalletCore.registerObserver(this)
        states = OperationsStore.allOperations().associateBy { it.id }
        window?.let(FuturesOrderFeedback::attach)
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            WalletEvent.OperationsUpdated -> update()

            // The ongoing notification tells the end while the app is away
            WalletEvent.AppBackground -> isAppActive = false

            WalletEvent.AppForeground -> isAppActive = true

            else -> {}
        }
    }

    private fun update() {
        val previous = states
        val operations = OperationsStore.allOperations()
        states = operations.associateBy { it.id }
        for (operation in operations) {
            // The record of a routed order ends with that order, which tells of both
            if (operation.routeOperationId != null) continue
            val earlier = previous[operation.id] ?: continue
            if (earlier.state == operation.state &&
                earlier.isOutcomePending == operation.isOutcomePending
            ) {
                continue
            }
            if (operation.state == OPERATION_NEEDS_AUTHORIZATION) {
                if (isTold(operation)) {
                    OperationToastController.show(OperationFinishSubject(operation.id))
                }
            } else if (isUnderWay(earlier) && !isUnderWay(operation)) {
                tell(operation)
            }
        }
    }

    // An operation the user cleared before it ended makes no toast
    private fun tell(operation: MApiOperation) {
        if (operation.state == OPERATION_CANCELLED || !isTold(operation)) return
        val data = OperationDisplayAdapter.make(operation) ?: return
        if (data.phase != OperationDisplayData.Phase.COMPLETED &&
            data.phase != OperationDisplayData.Phase.FAILED
        ) {
            return
        }
        // Only a known end that went through holds its banner while the toast tells of it. The banner of one that failed
        // or may have gone through stays beside the toast, with its Retry or where to look, as does that of a close
        // filled in part, with Close the Rest, as on iOS and Classic, and of a routed order filled in part.
        val holdsBanner =
            data.phase == OperationDisplayData.Phase.COMPLETED &&
                !data.isOutcomeUnknown &&
                !OperationDisplayAdapter.isPartialClose(operation) && !data.isFilledInPart
        OperationToastController.show(OperationResultSubject(operation, holdsBanner))
    }

    // Only of the shown account, over no lock screen, and unless the operation's own screen follows it
    private fun isTold(operation: MApiOperation): Boolean =
        isAppShown && operation.accountId == AccountStore.activeAccountId && !isFollowed(operation)

    // The confirmation that starts the operation, or its own status on top, shows how it ended itself. Another order's
    // status or a past trade's receipt doesn't, so the toast still tells of this one, as on iOS.
    private fun isFollowed(operation: MApiOperation): Boolean =
        OperationsPresentation.isStarting(operation) || isShownOnScreen(operation)

    // An addon's receipt on top follows its own operation, which it can't name
    private fun isShownOnScreen(operation: MApiOperation): Boolean =
        when (val screen = (PopupHelpers.popupHost?.context as? WWindow)?.topViewController) {
            null -> false
            is FuturesOperationVC -> screen.followedOperationId == operation.id
            is SwapRouteProgressVC -> screen.operationId == operation.id
            else -> OperationKindAddon.of(operation)?.isReceipt(screen) == true
        }

    /** Whether a status or a receipt is on top, which shows how its operation or action ended itself */
    fun isStatusShown(): Boolean {
        val screen = (PopupHelpers.popupHost?.context as? WWindow)?.topViewController
            ?: return false
        return screen is FuturesOperationVC || screen is FuturesActivityVC ||
            screen is SwapRouteProgressVC || OperationKindAddon.all.any { it.isReceipt(screen) }
    }

    /** Whether the lock screen is off, which keeps the wallet's operations out of sight until the user unlocks it */
    fun isAppUnlocked(): Boolean = WalletContextManager.delegate?.get()?.isAppUnlocked() == true

    /** Whether the app is on screen and unlocked, the only time a result shows or opens */
    internal val isAppShown: Boolean
        get() = isAppActive && isAppUnlocked()

    // Running on its own, or waiting for the user to continue it
    private fun isUnderWay(operation: MApiOperation): Boolean =
        !operation.isFinished && !operation.isStopped
}

/**
 * How an operation ended, which the toast shows for a moment and a tap opens. Its banner waits while the toast tells
 * that it went through; one that failed, may have gone through or left the rest of a position open keeps its banner
 * beside the toast.
 */
private class OperationResultSubject(private val ended: MApiOperation, holdsBanner: Boolean) :
    OperationToastSubject {
    // The stored operation, or how it ended once the SDK forgets it; none once its feature turns off. A Futures order or
    // withdrawal reads in two lines, as the toast after a confirmation: what happened, and what it was about
    override val data: OperationDisplayData?
        get() {
            val operation = OperationsStore.operation(ended.id) ?: ended
            val data = OperationDisplayAdapter.make(operation) ?: return null
            val (title, line) = OperationDisplayAdapter.perpsResultLines(operation) ?: return data
            // A close filled in part tells that it closed in part, as one that went through; its banner stays beside the
            // toast and offers to close the rest
            return data.copy(
                title = title,
                subtitle = line,
                status = line,
                leavesPositionOpen = false
            )
        }

    // A Futures order or withdrawal
    override val showsToken: Boolean
        get() = OperationDisplayAdapter.isFuturesOrder(ended)

    override val heldOperationId = ended.id.takeIf { holdsBanner }

    override fun open(window: WWindow) {
        if (!OperationResultToasts.isAppUnlocked()) return
        val screen = window.topViewController ?: return
        OperationsRouter.open(screen, ended.id)
    }
}

/**
 * An operation whose next step signs, which the toast asks to finish while it still waits; a tap opens the confirmation.
 * Its banner keeps the button beside the toast.
 */
private class OperationFinishSubject(private val operationId: String) : OperationToastSubject {
    override val data: OperationDisplayData?
        get() = OperationsStore.operation(operationId)
            ?.takeIf { it.state == OPERATION_NEEDS_AUTHORIZATION }
            ?.let(OperationDisplayAdapter::make)

    override fun open(window: WWindow) {
        if (!OperationResultToasts.isAppUnlocked()) return
        val screen = window.topViewController ?: return
        OperationsRouter.open(screen, operationId)
    }
}
