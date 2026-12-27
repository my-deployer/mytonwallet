package io.mywallet.app_air.uifutures.viewControllers.swapRoute

import android.annotation.SuppressLint
import android.content.Context
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.core.view.isGone
import androidx.core.view.isVisible
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.commonViews.KeyValueRowView
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.viewControllers.ActivityDetailsVC
import io.mywallet.app_air.uicomponents.widgets.WButton
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayAdapter
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayData
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationStepListView
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationsRouter
import io.mywallet.app_air.uiswap.screens.swap.helpers.SwapRouteTexts
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.swapRoute
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.OperationsStore

/** How a swap route goes, in a sheet as Activity shows an action */
internal fun WViewController.presentSwapRouteProgress(operation: MApiOperation) {
    val window = window ?: return
    val navigation = WNavigationController(
        window,
        WNavigationController.PresentationConfig(
            style = WNavigationController.PresentationStyle.BottomSheet
        )
    )
    navigation.setRoot(SwapRouteProgressVC(context, operation))
    window.present(navigation)
}

/**
 * How a swap route goes, laid out as Activity shows an action: the swap, each hop with where it swaps and what it
 * swapped, the status under the hop it stands at, and the button its banner offers, Continue for one that waits for the
 * user and Retry for one that stopped; the least it delivers under Details. It follows the route as it goes, and one the
 * user cleared meanwhile keeps showing as it was until the screen closes.
 */
@SuppressLint("ViewConstructor")
internal class SwapRouteProgressVC(context: Context, private var operation: MApiOperation) :
    ActivityDetailsVC(context),
    WalletCore.EventObserver {
    @Suppress("PropertyName")
    override val TAG = "SwapRouteProgress"

    override val shouldDisplayBottomBar = false

    override val displayedAccount =
        DisplayedAccount(operation.accountId, AccountStore.isPushedTemporary)

    /** The route this screen follows, whose result toast it takes the place of */
    val operationId: String
        get() = operation.id

    private var renderedData: OperationDisplayData? = null
    private var renderedSummaryAmount: String? = null
    private var areRenderedAmountsHidden = false

    private val summaryContainer = FrameLayout(context)
    private val stepsView = OperationStepListView(context)

    override val headerView = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(0, 8.dp, 0, 12.dp)
        addView(summaryContainer, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        addView(
            stepsView,
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                setMargins(STEPS_INSET.dp, 16.dp, STEPS_INSET.dp, 4.dp)
            }
        )
    }

    private val minimumReceivedRow = KeyValueRowView(
        context,
        LocaleController.getString("Minimum Received"),
        "",
        isLast = true
    )
    override val detailsView = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        addView(minimumReceivedRow, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }

    private val actionButton = WButton(context).apply {
        id = View.generateViewId()
        isGone = true
        setOnClickListener { performAction() }
    }
    override val footerView: View = actionButton

    override fun setupViews() {
        super.setupViews()
        WalletCore.registerObserver(this)
        render()
    }

    override fun updateTheme() {
        super.updateTheme()
        detailsView.setBackgroundColor(
            WColor.Background.color,
            ViewConstants.BLOCK_RADIUS.dp,
            clipToBounds = true
        )
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        if (walletEvent != WalletEvent.OperationsUpdated) return
        OperationsStore.operation(operation.id)?.let { operation = it }
        render()
    }

    override fun onDestroy() {
        WalletCore.unregisterObserver(this)
        super.onDestroy()
    }

    // Amounts hide or show at once when the user toggles them, as on the route's banner
    override fun updateProtectedView() {
        render()
    }

    private fun render() {
        val swapRoute = operation.swapRoute ?: return
        val data = OperationDisplayAdapter.make(operation) ?: return
        // Hidden amounts read as a mask and the token's symbol, as on the banner, iOS and Classic
        val areAmountsHidden = WGlobalStorage.getIsSensitiveDataProtectionOn()
        if (data == renderedData && areAmountsHidden == areRenderedAmountsHidden) return
        val wasActionShown = actionButton.isVisible
        renderedData = data
        val route = swapRoute.route
        setNavTitle(data.title, animated = isViewConfigured)
        // What it received once it completed, and what it was quoted until then
        val toAmount = route.receivedAmount ?: route.toAmount
        if (toAmount != renderedSummaryAmount || areAmountsHidden != areRenderedAmountsHidden) {
            renderedSummaryAmount = toAmount
            summaryContainer.removeAllViews()
            makeSwapRouteSummary(context, route, toAmount, areAmountsHidden)?.let {
                summaryContainer.addView(it, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            }
        }
        areRenderedAmountsHidden = areAmountsHidden
        stepsView.configure(data)
        minimumReceivedRow.setValue(
            SwapRouteTexts.amount(route.toMinAmount, route.to.symbol, areAmountsHidden)
        )
        val actionTitle = actionTitle(data)
        actionTitle?.let { actionButton.text = it }
        actionButton.isGone = actionTitle == null
        if (wasActionShown != actionButton.isVisible) headerHeightChanged()
    }

    // One that may have gone through is not offered again, as on its banner
    private fun actionTitle(data: OperationDisplayData): String? = when (data.phase) {
        OperationDisplayData.Phase.FAILED ->
            if (data.isOutcomeUnknown) null else LocaleController.getString("Retry")

        OperationDisplayData.Phase.NEEDS_ACTION -> data.actionTitle

        OperationDisplayData.Phase.IN_PROGRESS, OperationDisplayData.Phase.COMPLETED -> null
    }

    private fun performAction() {
        val phase = renderedData?.phase ?: return
        if (phase == OperationDisplayData.Phase.FAILED) {
            SwapRouteFlows.retry(this, operation)
        } else {
            OperationsRouter.performAction(this, operation.id)
        }
    }

    private companion object {
        // In dp
        const val STEPS_INSET = 20
    }
}
