package io.mywallet.app_air.uifutures.viewControllers.swapRoute

import android.content.Context
import android.os.Build
import android.view.Gravity
import android.view.View
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.showAlert
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationToastController
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationsKeepAlive
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationsPresentation
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationsRouter
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeConfirmVC
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeViewState
import io.mywallet.app_air.uiswap.screens.swap.SwapRouteHandoff
import io.mywallet.app_air.uiswap.screens.swap.SwapVC
import io.mywallet.app_air.uiswap.views.SwapConfirmView
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.utils.CoinUtils
import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MApiSwapAsset
import io.mywallet.app_air.walletcore.moshi.MApiSwapRouteOperation
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_AUTHORIZATION
import io.mywallet.app_air.walletcore.moshi.OPERATION_STEP_DONE
import io.mywallet.app_air.walletcore.moshi.SWAP_ROUTE_HOP_SECRET_READS
import io.mywallet.app_air.walletcore.moshi.swapRoute
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.AuthStore
import io.mywallet.app_air.walletcore.stores.OperationsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * What a swap route's banner, toast and screen do: open how it goes, authorize the hops it has left, or start it over
 * from the swap form. Each acts over the route's own wallet, which it makes the open one first, as the swap form and
 * Home show the open wallet.
 */
object SwapRouteFlows : SwapRouteHandoff {
    override fun follow(operationId: String) {
        OperationsPresentation.holdBannerUnderSuccessToast(operationId)
        // The user started it, so it keeps the app running off screen while it runs
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            OperationsKeepAlive.follow(operationId)
        }
    }

    override fun open(screen: WViewController, operationId: String) {
        OperationsRouter.open(screen, operationId)
    }

    fun showOperation(screen: WViewController, operation: MApiOperation) {
        withRouteAccount(screen, operation.accountId) {
            screen.presentSwapRouteProgress(operation)
        }
    }

    /** Authorizes the hops the route has left, or hides one that ended */
    fun continueOperation(screen: WViewController, operation: MApiOperation) {
        if (operation.state == OPERATION_NEEDS_AUTHORIZATION) {
            withRouteAccount(screen, operation.accountId) { finish(screen, operation.id) }
            return
        }
        dismiss(screen, operation)
    }

    /**
     * Starts the swap over from its form, filled in with the pair and amount of the route, which is cleared once the
     * form is up. The route's screen goes under the form, as Activity's goes under a repeated swap. A token the app
     * doesn't know opens nothing and leaves the route as it stopped, as the form would pick a pair of its own, as on iOS.
     */
    fun retry(screen: WViewController, operation: MApiOperation) {
        val route = operation.swapRoute?.route ?: return
        val from = swapAsset(route.from.tokenId)
        val to = swapAsset(route.to.tokenId)
        if (from == null || to == null) {
            screen.showAlert(
                LocaleController.getString("Error"),
                LocaleController.getString("Token Not Found")
            )
            return
        }
        withRouteAccount(screen, operation.accountId) {
            val window = screen.window ?: return@withRouteAccount
            val progress = (screen as? SwapRouteProgressVC)?.navigationController
            val navigation = WNavigationController(
                window,
                WNavigationController.PresentationConfig.PreferredFullScreen
            )
            navigation.setRoot(
                SwapVC(
                    screen.context,
                    from,
                    to,
                    amountIn = route.fromAmount.toBigDecimalOrNull()
                )
            )
            window.present(navigation, onCompletion = {
                progress?.let { window.dismissNav(it, animated = false) }
            })
            dismiss(screen, operation)
        }
    }

    private fun swapAsset(tokenId: String): MApiSwapAsset? =
        TokenStore.getToken(tokenId)?.let(MApiSwapAsset::from)

    private fun dismiss(screen: WViewController, operation: MApiOperation) {
        OperationToastController.scope.launch {
            try {
                OperationsStore.dismiss(operation)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                screen.showFailure(e)
            }
        }
    }

    /**
     * The passcode that lets the hops left read the secret, each as a swap does, after the SDK lost the authorization
     * the route started with. The SDK keeps it for those hops, so it is given back only when the resume fails.
     */
    private fun finish(screen: WViewController, operationId: String) {
        val operation = OperationsStore.operation(operationId)
            ?.takeIf { it.state == OPERATION_NEEDS_AUTHORIZATION }
            ?: return
        val swapRoute = operation.swapRoute ?: return
        val window = screen.window ?: return
        val hopsLeft = operation.steps.count { it.state != OPERATION_STEP_DONE }.coerceAtLeast(1)
        val secretReads = hopsLeft * SWAP_ROUTE_HOP_SECRET_READS
        val sheet = OperationsRouter.makeConfirmationSheet(window, operation.id) ?: return
        var isSubmitted = false
        sheet.setRoot(
            PasscodeConfirmVC(
                screen.context,
                PasscodeViewState.CustomHeader(
                    finishHeader(screen.context, swapRoute.route),
                    LocaleController.getString("Continue")
                ),
                task = task@{ enclaveToken ->
                    if (isSubmitted) return@task
                    isSubmitted = true
                    OperationToastController.scope.launch {
                        val resumed = try {
                            OperationsStore.resume(operation, enclaveToken)
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            AuthStore.releaseAuthUsages(enclaveToken, secretReads)
                            window.dismissNav(sheet)
                            screen.showFailure(e)
                            return@launch
                        }
                        // The user resumed it, so it keeps the app running off screen while it runs
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                            OperationsKeepAlive.follow(resumed.id)
                        }
                        window.dismissNav(sheet)
                    }
                },
                extraAuthUsages = secretReads - 1
            )
        )
        window.present(sheet)
    }

    // The swap the route makes, with what Continue does, or that alone for tokens the app doesn't know
    private fun finishHeader(context: Context, route: MApiSwapRouteOperation.Route): View {
        val description = LocaleController.getString("\$swap_route_finish_description")
        return makeSwapRouteSummary(context, route, route.toAmount)?.apply {
            setBatchNotice(description)
        } ?: WLabel(context).apply {
            setStyle(16f)
            gravity = Gravity.CENTER
            setPadding(24.dp, 16.dp, 24.dp, 16.dp)
            setTextColor(WColor.PrimaryText.color)
            text = description
        }
    }

    // The swap form trades with the open wallet, and Home shows it, so a route of another wallet opens over its own.
    // Nothing opens when the switch fails, or another one took its place.
    private fun withRouteAccount(screen: WViewController, accountId: String, action: () -> Unit) {
        if (AccountStore.activeAccountId == accountId) {
            action()
            return
        }
        WalletCore.ensureAccountActivated(accountId, onFailure = {}) { isChanged ->
            if (isChanged) {
                WalletCore.notifyEvent(
                    WalletEvent.AccountChangedInApp(persistedAccountsModified = false)
                )
            }
            screen.view.post {
                if (AccountStore.activeAccountId == accountId) action()
            }
        }
    }

    private fun WViewController.showFailure(error: Throwable) {
        val message = (error as? JSWebViewBridge.ApiError)?.let {
            it.thrownMessage ?: it.parsed.toLocalized
        } ?: error.message ?: LocaleController.getString("Error")
        showAlert(LocaleController.getString("Error"), message)
    }
}

/**
 * The swap of a route, from what it sells to [toAmount] of what it buys, with both amounts masked when
 * [areAmountsHidden]; null for tokens the app doesn't know
 */
internal fun makeSwapRouteSummary(
    context: Context,
    route: MApiSwapRouteOperation.Route,
    toAmount: String,
    areAmountsHidden: Boolean = false
): SwapConfirmView? {
    val from = TokenStore.getToken(route.from.tokenId) ?: return null
    val to = TokenStore.getToken(route.to.tokenId) ?: return null
    return SwapConfirmView(context).apply {
        config(
            from,
            to,
            CoinUtils.fromDecimal(route.fromAmount, from.decimals),
            CoinUtils.fromDecimal(toAmount, to.decimals),
            areAmountsHidden
        )
    }
}
