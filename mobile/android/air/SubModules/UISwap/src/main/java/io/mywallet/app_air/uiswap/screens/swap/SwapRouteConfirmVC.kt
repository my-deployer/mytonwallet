package io.mywallet.app_air.uiswap.screens.swap

import android.annotation.SuppressLint
import android.content.Context
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import androidx.constraintlayout.widget.ConstraintLayout
import androidx.constraintlayout.widget.ConstraintLayout.LayoutParams.MATCH_CONSTRAINT
import androidx.core.widget.NestedScrollView
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.commonViews.KeyValueRowView
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToastOverlay
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.widgets.WButton
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeConfirmVC
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeViewState
import io.mywallet.app_air.uiswap.screens.swap.helpers.SwapRouteTexts
import io.mywallet.app_air.uiswap.screens.swap.models.SwapEstimateResponse
import io.mywallet.app_air.uiswap.views.SwapConfirmView
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcore.moshi.MApiSwapRouteQuote
import kotlin.math.max

/**
 * Confirms a route the form quoted: how it goes, then the passcode, which authorizes every hop, as the route's
 * description says. The SDK signs the hops after the first later, with the session the passcode gives, which lets each
 * hop read the secret as a swap does, so a remembered passcode doesn't stand in for it.
 */
internal fun WViewController.confirmSwapRoute(
    estimate: SwapEstimateResponse,
    quote: MApiSwapRouteQuote,
    onAuthorized: (enclaveToken: String) -> Unit
) {
    push(
        SwapRouteConfirmVC(context, estimate, quote) {
            push(
                PasscodeConfirmVC(
                    context,
                    PasscodeViewState.CustomHeader(
                        makeSwapRouteHeader(context, estimate),
                        LocaleController.getString("Confirm")
                    ),
                    task = onAuthorized,
                    extraAuthUsages = quote.secretReads - 1
                )
            )
        }
    )
}

/** Closes the swap under the toast of the route it started, which opens how the route goes; its banners follow it */
internal fun WViewController.finishSwapRouteStart(
    estimate: SwapEstimateResponse,
    operationId: String
) {
    val navigationController = navigationController ?: return
    val window = navigationController.window
    SuccessToastOverlay.play(
        navigationController,
        SwapConfirmView.successToast(
            estimate.request.tokenToSend,
            estimate.request.tokenToReceive,
            estimate.fromAmount,
            estimate.toAmount,
            isOnchain = false
        ),
        onCovered = { window.dismissNav(navigationController) },
        onTap = {
            window.topViewController?.let { SwapRouteHandoff.current?.open(it, operationId) }
        },
        makeHeader = { makeSwapRouteHeader(context, estimate) }
    )
    SwapRouteHandoff.current?.follow(operationId)
}

/**
 * Closes the passcode of a trade that failed and returns the screen left in front, which has to show the error. The
 * entered address or the route's confirmation can cover the trade, and a covered screen shows no dialogs.
 */
internal fun WViewController.closePasscodeAndGetFrontScreen(): WViewController {
    val screens = navigationController?.viewControllers ?: return this
    if (screens.lastOrNull() is PasscodeConfirmVC) pop()
    // The closing passcode stays in the stack until its animation ends
    return screens.lastOrNull { !it.isDisappeared } ?: this
}

private fun makeSwapRouteHeader(context: Context, estimate: SwapEstimateResponse) =
    SwapConfirmView(context).apply {
        config(
            estimate.request.tokenToSend,
            estimate.request.tokenToReceive,
            estimate.fromAmount,
            estimate.toAmount
        )
    }

/**
 * How a swap route goes before the user confirms it: the swap, each hop with its venue, the least the route delivers,
 * what its hops cost and what it leaves for their gas
 */
@SuppressLint("ViewConstructor")
class SwapRouteConfirmVC(
    context: Context,
    private val estimate: SwapEstimateResponse,
    private val quote: MApiSwapRouteQuote,
    private val onContinue: () -> Unit
) : WViewController(context) {
    @Suppress("PropertyName")
    override val TAG = "SwapRouteConfirm"

    override val shouldDisplayBottomBar = false

    private val summaryView = makeSwapRouteHeader(context, estimate).apply {
        val hops = quote.value.hops
        val path = SwapRouteTexts.path(
            hops.map { SwapRouteTexts.symbol(it.from) } +
                listOfNotNull(hops.lastOrNull()?.let { SwapRouteTexts.symbol(it.to) })
        )
        setBatchNotice(
            LocaleController.getStringWithKeyValues(
                "\$swap_route_description",
                listOf("%route%" to path)
            )
        )
    }

    private val rowsView = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        val rows = makeRows()
        rows.forEachIndexed { index, row ->
            row.setLast(index == rows.lastIndex)
            addView(row, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        }
    }

    private val contentView = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        addView(summaryView, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        addView(
            rowsView,
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                topMargin = ViewConstants.GAP.dp
            }
        )
    }

    private val scrollView = NestedScrollView(context).apply {
        id = View.generateViewId()
        isVerticalScrollBarEnabled = false
        addView(contentView, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }

    private val continueButton = WButton(context).apply {
        id = View.generateViewId()
        text = LocaleController.getString("Continue")
        setOnClickListener { onContinue() }
    }

    override fun setupViews() {
        super.setupViews()

        setNavTitle(LocaleController.getString("Swap"))
        setupNavBar(true)

        view.addView(scrollView, ConstraintLayout.LayoutParams(MATCH_PARENT, 0))
        view.addView(continueButton, ConstraintLayout.LayoutParams(MATCH_CONSTRAINT, 50.dp))
        view.setConstraints {
            toCenterX(scrollView)
            navigationBar?.let { topToBottom(scrollView, it) }
            bottomToTop(scrollView, continueButton, 20f)
        }

        insetsUpdated()
        updateTheme()
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        scrollView.setPaddingRelative(
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarStartInset,
            0,
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarEndInset,
            0
        )
        view.setConstraints {
            toStartPx(continueButton, 20.dp + systemBarStartInset)
            toEndPx(continueButton, 20.dp + systemBarEndInset)
            toBottomPx(
                continueButton,
                20.dp + max(
                    navigationController?.getSystemBars()?.bottom ?: 0,
                    navigationController?.imeInsetBottom ?: 0
                )
            )
        }
    }

    override fun updateTheme() {
        super.updateTheme()
        view.setBackgroundColor(WColor.SecondaryBackground.color)
        summaryView.setBackgroundColor(WColor.Background.color, ViewConstants.BLOCK_RADIUS.dp)
        rowsView.setBackgroundColor(
            WColor.Background.color,
            ViewConstants.BLOCK_RADIUS.dp,
            clipToBounds = true
        )
    }

    private fun makeRows(): List<KeyValueRowView> {
        val value = quote.value
        val hops = value.hops.map { hop ->
            val hopEstimate = hop.estimate
            val venue = if (hopEstimate.isCex) {
                SwapRouteTexts.venue(
                    hopEstimate.route,
                    hopEstimate.cexLabel,
                    hopEstimate.providerName
                )
            } else {
                SwapRouteTexts.venue(hopEstimate.route, hopEstimate.dexRouterLabel)
            }
            row(
                SwapRouteTexts.pair(SwapRouteTexts.symbol(hop.from), SwapRouteTexts.symbol(hop.to)),
                venue.orEmpty()
            )
        }
        return hops + listOfNotNull(
            row(LocaleController.getString("Minimum Received"), estimate.minReceivedFmt),
            value.networkFeeByChain.takeIf { it.isNotEmpty() }?.let {
                row(LocaleController.getString("Blockchain Fee"), SwapRouteTexts.nativeAmounts(it))
            },
            value.gasReserves.takeIf { it.isNotEmpty() }?.let {
                row(
                    LocaleController.getString("\$swap_route_gas_reserve"),
                    SwapRouteTexts.nativeAmounts(it)
                )
            }
        )
    }

    private fun row(key: String, value: String) = KeyValueRowView(context, key, value)
}
