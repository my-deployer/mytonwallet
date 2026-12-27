package io.mywallet.app_air.uifutures.viewControllers.futuresRoute

import android.content.Context
import android.view.Gravity
import android.view.View
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.showAlert
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uifutures.viewControllers.futuresPosition.FuturesPositionVC
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationsRouter
import io.mywallet.app_air.uifutures.viewControllers.operations.hasFundsOnFutures
import io.mywallet.app_air.uifutures.viewControllers.swapRoute.SwapRouteFlows
import io.mywallet.app_air.uifutures.viewControllers.swapRoute.makeSwapRouteSummary
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.moshi.MApiFuturesRouteOrder
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSnapshot
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_AUTHORIZATION
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.futuresRouteOrder
import io.mywallet.app_air.walletcore.moshi.routeOrderSecretReads
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.PerpsStore

/**
 * The SDK threw before it started anything. An answer that didn't read or a bridge gone meanwhile leaves the outcome
 * unknown.
 */
internal val Exception.isSdkRefusal: Boolean
    get() = this is JSWebViewBridge.ApiError && thrownMessage != null &&
        parsed != MBridgeError.Type.PARSE_ERROR && parsed != MBridgeError.Type.BRIDGE_INTERRUPTED

/** Whether a read tells which positions exist: a failed or a partial one doesn't */
internal val MApiPerpsSnapshot?.tellsPositions: Boolean
    get() = this != null && unavailableDexs.isEmpty()

/**
 * An open that stopped is not an increase, nor is an increase one of a position on the other side or of a cross one,
 * which takes no orders here
 */
internal fun MApiFuturesRouteOrder.Order.canRetryOver(position: MApiPerpsNativePosition?): Boolean =
    if (kind == PERPS_QUOTE_INCREASE) {
        position != null && position.side == side && !position.isCross
    } else {
        position == null
    }

internal val MApiPerpsNativePosition.isCross: Boolean
    get() = raw.leverage.type == "cross"

/**
 * Whether a [snapshot] shows that the reviewed order can no longer be placed, so its swap would be in vain. One that is
 * absent or incomplete shows nothing.
 */
internal fun MApiPerpsQuote.isOutdatedBy(snapshot: MApiPerpsSnapshot?): Boolean {
    if (snapshot == null || !snapshot.tellsPositions) return false
    val position = snapshot.openPositions.firstOrNull { it.assetId == assetId }
    if (kind != PERPS_QUOTE_INCREASE) return position != null
    if (position == null || position.side != side || position.leverage != leverage) return true
    if (position.isCross) return true
    // A position closed in part elsewhere keeps its side and leverage
    val reviewedSize = previousSize?.toBigDecimalOrNull()?.abs() ?: return false
    val size = position.size.toBigDecimalOrNull()?.abs() ?: return false
    return size.compareTo(reviewedSize) != 0
}

/** Why the form of the order can't come up over the position and the market as they are, by a localization key */
internal fun MApiFuturesRouteOrder.Order.retryRefusal(
    position: MApiPerpsNativePosition?,
    asset: MApiPerpsListedAsset?
): String? = when {
    !canRetryOver(position) -> "This action is no longer available."
    asset == null || asset.id != assetId -> "PerpsUnavailable"
    asset.isTradingUnavailable -> asset.tradingAvailability?.reason ?: "PerpsTradingUnavailable"
    else -> null
}

/** What the banner and the toast of a routed Futures order do, over the order's own wallet */
internal object FuturesRouteOrderFlows {
    fun showOperation(screen: WViewController, operation: MApiOperation) {
        val order = operation.futuresRouteOrder?.order ?: return
        withMarket(screen, operation.accountId, order.assetId) {}
    }

    /** Authorizes the steps the order has left, or hides one that ended */
    fun continueOperation(screen: WViewController, operation: MApiOperation) {
        if (operation.state != OPERATION_NEEDS_AUTHORIZATION) {
            SwapRouteFlows.dismiss(screen, operation)
            return
        }
        SwapRouteFlows.withRouteAccount(screen, operation.accountId) {
            SwapRouteFlows.authorize(
                screen,
                operation.id,
                LocaleController.getString("Confirm"),
                isFutures = true
            ) { current ->
                val routeOrder = current.futuresRouteOrder ?: return@authorize null
                SwapRouteFlows.Authorization(
                    finishHeader(screen.context, routeOrder),
                    current.routeOrderSecretReads
                )
            }
        }
    }

    /**
     * Opens the form of the order again, paying with what the stopped one left: the Futures balance past the deposit,
     * the native coin past the swap, or else the token. The operation is cleared once the form is up.
     */
    fun retry(screen: WViewController, operation: MApiOperation) {
        val routeOrder = operation.futuresRouteOrder ?: return
        val order = routeOrder.order
        val route = routeOrder.route
        val funds = if (route.receivedAmount != null) route.to else route.from
        if (PerpsStore.assetsById[order.assetId] == null ||
            ConfigStore.perpsRegionAccess.tradeRefusalCode(order.kind) != null ||
            !PerpsStore.canTrade(AccountStore.accountById(operation.accountId))
        ) {
            screen.showUnavailable()
            return
        }
        withMarket(screen, operation.accountId, order.assetId) { market ->
            market.retryRouteOrder(
                order,
                depositTokenId = funds.tokenId.takeUnless { operation.hasFundsOnFutures },
                onUnavailable = { key -> market.showUnavailable(key) }
            ) { OperationsRouter.clear(market, operation.id) }
        }
    }

    // The market of the order, which the screen may already show, over the order's own wallet
    private fun withMarket(
        screen: WViewController,
        accountId: String,
        assetId: String,
        action: (FuturesPositionVC) -> Unit
    ) {
        val coin = PerpsStore.assetsById[assetId]?.name ?: return
        SwapRouteFlows.withRouteAccount(screen, accountId) {
            if (screen is FuturesPositionVC && screen.coin == coin &&
                screen.displayedAccount.accountId == accountId
            ) {
                action(screen)
                return@withRouteAccount
            }
            val market = FuturesPositionVC(screen.context, coin)
            action(market)
            // Pushed as Futures home does, so the market has its way back
            val navigation = screen.navigationController?.tabBarController?.mainNavigationController
                ?: screen.navigationController
            navigation?.push(market) ?: screen.presentInNavigation(market)
        }
    }

    // The swap of the order, with what the confirmation does, or that alone for tokens the app doesn't know
    private fun finishHeader(context: Context, routeOrder: MApiFuturesRouteOrder): View {
        val route = routeOrder.route
        val description = LocaleController.getString(
            if (routeOrder.order.kind == PERPS_QUOTE_INCREASE) {
                "\$futures_route_increase_finish_description"
            } else {
                "\$futures_route_finish_description"
            }
        )
        return makeSwapRouteSummary(context, route, route.receivedAmount ?: route.toAmount)
            ?.apply { setBatchNotice(description) }
            ?: WLabel(context).apply {
                setStyle(16f)
                gravity = Gravity.CENTER
                setPadding(24.dp, 16.dp, 24.dp, 16.dp)
                setTextColor(WColor.PrimaryText.color)
                text = description
            }
    }

    private fun WViewController.showUnavailable(
        key: String = "This action is no longer available."
    ) = showAlert(LocaleController.getString("Error"), LocaleController.getString(key))
}
