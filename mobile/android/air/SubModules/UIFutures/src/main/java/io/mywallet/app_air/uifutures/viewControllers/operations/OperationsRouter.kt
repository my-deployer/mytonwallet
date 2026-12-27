package io.mywallet.app_air.uifutures.viewControllers.operations

import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.FuturesOperationActions
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.FuturesOperationFlows
import io.mywallet.app_air.uifutures.viewControllers.futuresPosition.FuturesPositionVC
import io.mywallet.app_air.uifutures.viewControllers.futuresRoute.FuturesRouteOrderFlows
import io.mywallet.app_air.uifutures.viewControllers.swapRoute.SwapRouteFlows
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.OPERATION_KIND_FUTURES_ROUTE_ORDER
import io.mywallet.app_air.walletcore.moshi.OPERATION_KIND_SWAP_ROUTE
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_AUTHORIZATION
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_WITHDRAW
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.OperationsStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import java.lang.ref.WeakReference

/** What a card's or a banner's tap and buttons do, from any screen that shows operations */
object OperationsRouter {
    private val confirmations = mutableMapOf<String, WeakReference<WNavigationController>>()

    /** A banner, card and toast can ask for the same signature. A new action has no operation ID yet. */
    fun makeConfirmationSheet(window: WWindow, operationId: String?): WNavigationController? {
        // A sheet whose window was destroyed, as when the app's activity is recreated, can no longer be finished
        confirmations.values.removeAll { reference ->
            val sheet = reference.get()
            sheet == null || sheet.isDismissed || sheet.window.isDestroyed
        }
        if (operationId != null && operationId in confirmations) return null
        val sheet =
            WNavigationController(
                window,
                WNavigationController.PresentationConfig.PreferredFullScreen
            )
        if (operationId != null) confirmations[operationId] = WeakReference(sheet)
        return sheet
    }

    /** Finishes an operation that waits for the user, or opens its receipt */
    fun open(screen: WViewController, operationId: String) {
        val operation = OperationsStore.operation(operationId) ?: return
        if (operation.state == OPERATION_NEEDS_AUTHORIZATION) {
            continueOperation(screen, operation)
        } else if (OperationDisplayAdapter.isPerpsOrder(operation)) {
            FuturesOperationFlows.showOperation(screen, operation)
        } else if (operation.kind == OPERATION_KIND_SWAP_ROUTE) {
            SwapRouteFlows.showOperation(screen, operation)
        } else if (operation.kind == OPERATION_KIND_FUTURES_ROUTE_ORDER) {
            FuturesRouteOrderFlows.showOperation(screen, operation)
        } else {
            OperationKindAddon.of(operation)?.showOperation(screen, operation)
        }
    }

    /** The card's button: finishes it, or hides one that ended */
    fun performAction(screen: WViewController, operationId: String) {
        OperationsStore.operation(operationId)?.let { continueOperation(screen, it) }
    }

    /**
     * A banner's Retry: makes an operation that stopped again. An order comes up in its form over its market or position,
     * filled in as it was, or as the review of the close; a withdrawal, or an order that traded and only failed to send
     * its proceeds to the wallet, opens the withdrawal of the Futures balance, as on iOS; a swap route opens the swap
     * form, and an addon its own. A close that left the rest of the position open opens the closing of what is left, as
     * the position's Close does. The operation is cleared, as making it again ends its banner; an order's and a route's
     * once its form has come up in its place.
     */
    fun retry(screen: WViewController, operationId: String) {
        val operation = OperationsStore.operation(operationId) ?: return
        val isPartialClose = OperationDisplayAdapter.isPartialClose(operation)
        if (!operation.isStopped && !isPartialClose) return
        // An outcome the SDK couldn't confirm may still land, so sending it again could do it twice
        if (OperationDisplayAdapter.isOutcomeUnknown(operation)) return
        if (operation.kind == OPERATION_KIND_SWAP_ROUTE) {
            SwapRouteFlows.retry(screen, operation)
            return
        }
        if (operation.kind == OPERATION_KIND_FUTURES_ROUTE_ORDER) {
            FuturesRouteOrderFlows.retry(screen, operation)
            return
        }
        val order = operation.order
        if (OperationDisplayAdapter.isPerpsOrder(operation) && order != null) {
            if (isPartialClose) {
                retryOrder(screen, operation.accountId, order) { clear(screen, operationId) }
                return
            }
            if (order.kind == PERPS_QUOTE_WITHDRAW || operation.stepState("trade") == "done") {
                FuturesOperationActions(screen, operation.accountId, OperationToastController.scope)
                    .withdrawBalance()
            } else {
                retryOrder(screen, operation.accountId, order) { clear(screen, operationId) }
                return
            }
        } else {
            OperationKindAddon.of(operation)?.retry(screen, operation)
        }
        clear(screen, operationId)
    }

    /** A banner's close button: clears an operation that stopped, whose funds stay where it left them */
    fun clear(screen: WViewController, operationId: String) {
        if (OperationSamples.forget(operationId)) return
        performAction(screen, operationId)
    }

    // The order comes up over its market or position, which the banner asking to retry may already show. The form trades
    // with the active wallet, so the order's own wallet is made active first.
    private fun retryOrder(
        screen: WViewController,
        accountId: String,
        order: MApiOperation.Order,
        onPresented: () -> Unit
    ) {
        if (AccountStore.activeAccountId != accountId) {
            WalletCore.ensureAccountActivated(accountId) { _ ->
                screen.view.post {
                    if (AccountStore.activeAccountId == accountId) {
                        retryOrder(screen, accountId, order, onPresented)
                    }
                }
            }
            return
        }
        val coin = PerpsStore.assetsById[order.assetId]?.name ?: return
        if (screen is FuturesPositionVC && screen.coin == coin &&
            screen.displayedAccount.accountId == accountId
        ) {
            screen.retryOrder(order, onPresented)
            return
        }
        val market = FuturesPositionVC(screen.context, coin).apply {
            retryOrder(order, onPresented)
        }
        // Pushed as Futures home does, so the market has its way back
        val navigation = screen.navigationController?.tabBarController?.mainNavigationController
            ?: screen.navigationController
        navigation?.push(market) ?: screen.presentInNavigation(market)
    }

    private fun continueOperation(screen: WViewController, operation: MApiOperation) {
        if (OperationDisplayAdapter.isPerpsOrder(operation)) {
            FuturesOperationFlows.continueOperation(screen, operation)
        } else if (operation.kind == OPERATION_KIND_SWAP_ROUTE) {
            SwapRouteFlows.continueOperation(screen, operation)
        } else if (operation.kind == OPERATION_KIND_FUTURES_ROUTE_ORDER) {
            FuturesRouteOrderFlows.continueOperation(screen, operation)
        } else {
            OperationKindAddon.of(operation)?.continueOperation(screen, operation)
        }
    }
}
