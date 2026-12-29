package io.mywallet.app_air.uifutures.viewControllers.futuresEdit

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.PorterDuff
import android.os.Build
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.appcompat.widget.AppCompatImageView
import androidx.constraintlayout.widget.ConstraintLayout
import androidx.core.view.isVisible
import androidx.core.widget.NestedScrollView
import androidx.transition.ChangeBounds
import androidx.transition.Fade
import androidx.transition.TransitionManager
import androidx.transition.TransitionSet
import io.mywallet.app_air.uicomponents.AnimationConstants
import io.mywallet.app_air.uicomponents.R as UIComponentsR
import io.mywallet.app_air.uicomponents.base.WNavigationBar
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.showAlert
import io.mywallet.app_air.uicomponents.commonViews.KeyValueRowView
import io.mywallet.app_air.uicomponents.commonViews.ReversedCornerViewUpsideDown
import io.mywallet.app_air.uicomponents.commonViews.cells.SwitchCell
import io.mywallet.app_air.uicomponents.commonViews.confirmation.ConfirmationAsset
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToast
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToastOverlay
import io.mywallet.app_air.uicomponents.extensions.GradientDrawables
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingDp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.toFuturesAmountString
import io.mywallet.app_air.uicomponents.helpers.toFuturesMoneyString
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.image.WActivityImageView
import io.mywallet.app_air.uicomponents.viewControllers.StatementsConsentVC
import io.mywallet.app_air.uicomponents.widgets.WAlertLabel
import io.mywallet.app_air.uicomponents.widgets.WButton
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.menu.WMenuPopup
import io.mywallet.app_air.uicomponents.widgets.menu.WMenuPopup.BackgroundStyle
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uifutures.FuturesPasscodeConfirmVC
import io.mywallet.app_air.uifutures.FuturesScreen
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.pendingDepositAmount
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.FUTURES_SLIPPAGE_OPTIONS
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.budgetEstimate
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.feeEstimate
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.formatFuturesChange
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.futuresHint
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.isolateInRtl
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.reviewedPrice
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toFuturesTokenEstimate
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toPriceString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toSlippageString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toTokenPaymentText
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toUsdcString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.wrapLtrInRtl
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesActivityHeaderView
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesReceipt
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.presentFuturesOperationReceipt
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.FuturesOperationFlows
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.FuturesOperationHandoff
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.FuturesOrderFeedback
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.futuresOperationSymbol
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.futuresOperationTitle
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.futuresSubmissionFailure
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.hasOrderFeedback
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.movesFunds
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.paysFromArbitrum
import io.mywallet.app_air.uifutures.viewControllers.futuresRoute.isOutdatedBy
import io.mywallet.app_air.uifutures.viewControllers.futuresRoute.isSdkRefusal
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationToastController
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationsKeepAlive
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationsPresentation
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationsRouter
import io.mywallet.app_air.uifutures.viewControllers.statusRow.StatusRow
import io.mywallet.app_air.uifutures.viewControllers.statusRow.StatusRowView
import io.mywallet.app_air.uipasscode.ProtectedActionAuth
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeViewState
import io.mywallet.app_air.uisend.send.ProviderTermsConsent
import io.mywallet.app_air.walletbasecontext.DEBUG_MODE
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.getDrawableCompat
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.utils.VerticalImageSpan
import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDraftRequest
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuoteRoute
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.PERPS_FUNDING_BALANCE
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_FAILED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_PARTIAL
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_RUNNING
import io.mywallet.app_air.walletcore.moshi.PERPS_PARTIAL_FILL_ERROR
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN_REMOVAL
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_REDUCE
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.moshi.isPerpsMarginChange
import io.mywallet.app_air.walletcore.moshi.isPerpsSwapFunding
import io.mywallet.app_air.walletcore.moshi.keepsRouteTermsOf
import io.mywallet.app_air.walletcore.moshi.toRouteOrderRequest
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.AuthStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.OperationsStore
import io.mywallet.app_air.walletcore.stores.PerpsDemo
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * A Futures order above its passcode, as on iOS: the position's summary, its coin with the direction and leverage on it
 * and the amount, and what the order does under it
 */
internal fun futuresConfirmationHeader(context: Context, summary: View, title: String) =
    LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(0, CONFIRM_HEADER_GAP.dp, 0, CONFIRM_HEADER_BOTTOM_PADDING.dp)
        addView(summary, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        addView(
            WLabel(context).apply {
                setStyle(CONFIRM_TITLE_SIZE)
                setLineHeight(CONFIRM_TITLE_LINE_HEIGHT)
                gravity = Gravity.CENTER
                setTextColor(WColor.PrimaryText)
                text = title
            },
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                topMargin = CONFIRM_OPERATION_GAP.dp
            }
        )
    }

private const val CONFIRM_HEADER_GAP = 20
private const val CONFIRM_HEADER_BOTTOM_PADDING = 32
private const val CONFIRM_OPERATION_GAP = 8
private const val CONFIRM_TITLE_SIZE = 16f
private const val CONFIRM_TITLE_LINE_HEIGHT = 24f

enum class FuturesPositionChange(
    private val kind: String,
    val titleKey: String,
    val paymentKey: String,
    /** What the order did, as its receipt titles it */
    val completedTitleKey: String,
    /** What the order has set out to do with `%position%`, as the banners of a long operation say it */
    val startedTitleKey: String
) {
    REMOVE_MARGIN(
        PERPS_QUOTE_MARGIN_REMOVAL,
        "Remove Margin",
        "You Receive",
        "Margin Removed",
        "Remove Margin"
    ),
    MARGIN(PERPS_QUOTE_MARGIN, "Add Margin", "You Pay", "Margin Added", "Add Margin"),
    INCREASE(
        PERPS_QUOTE_INCREASE,
        "Increase Position",
        "You Pay",
        "Position Increased",
        "\$perps_toast_increasing"
    ),
    REDUCE(
        PERPS_QUOTE_REDUCE,
        "Reduce Position",
        "You Receive",
        "Position Reduced",
        "\$perps_toast_reducing"
    ),
    CLOSE(
        PERPS_QUOTE_CLOSE,
        "Close Position",
        "You Receive",
        "Position Closed",
        "\$perps_toast_closing"
    ),
    OPEN(PERPS_QUOTE_OPEN, "Open Position", "You Pay", "Position Opened", "\$perps_toast_opening");

    companion object {
        fun of(quote: MApiPerpsQuote): FuturesPositionChange? =
            entries.firstOrNull { it.kind == quote.kind }
    }
}

/** Shows the effect of an opening, margin change or close, and submits it after confirmation */
@SuppressLint("ViewConstructor")
class FuturesModifyReviewVC(
    context: Context,
    private val accountId: String,
    /** The position being changed; a new one has none yet. */
    private val position: MApiPerpsNativePosition?,
    private val displayName: String,
    initialQuote: MApiPerpsQuote,
    private var draft: MApiPerpsDraftRequest
) : WViewController(context),
    FuturesScreen,
    WalletCore.EventObserver {
    @Suppress("PropertyName")
    override val TAG = "FuturesModifyReview"

    override val shouldDisplayBottomBar = false

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    override val displayedAccount =
        DisplayedAccount(accountId, AccountStore.isPushedTemporary)
    private var submittingOperationId: String? = null
    private var orderFeedback: FuturesOrderFeedback? = null

    // Hands an order that moves funds to its banners, which follow it as a long operation
    private var handoff: FuturesOperationHandoff? = null
    private var isRefreshing = false
    private var positionChanged = false
    private var quote = PerpsDemo.shortenExpiry(initialQuote)
    private val change = FuturesPositionChange.of(initialQuote)!!
    private val showsWithdrawalChoice = change == FuturesPositionChange.CLOSE
    private val withdrawalSwitch: SwitchCell by lazy {
        SwitchCell(
            context,
            LocaleController.getString("PerpsKeepFundsOnExchange"),
            draft.withdrawToWallet == false,
            isFirst = true,
            isLast = true
        ) { checked ->
            draft = draft.copy(withdrawToWallet = !checked)
            bindQuote()
            updateTheme()
            refreshReview()
        }.apply { minimumHeight = PAYMENT_ROW_HEIGHT.dp }
    }

    // A refreshed quote can only replace this review for the same operation.

    private val margin
        get() = quote.previousCollateral?.toDoubleOrNull() ?: position?.invested
    private val newMargin
        get() = (quote.estimatedCollateral ?: quote.collateral).toDoubleOrNull()
            ?: position?.invested
            ?: 0.0

    // The least an increase paid through a route leaves in the position, which its order is held to
    private val leastMargin
        get() = quote.route?.minimum?.collateral?.toDoubleOrNull()
            ?.takeIf { change == FuturesPositionChange.INCREASE }
    private val badgeText
        get() = "${quote.leverage}x ${quote.side.title}"

    // What a close comes out at, as its header shows it
    private val closeResult
        get() = quote.profitLoss?.toDoubleOrNull() ?: position?.pnl ?: 0.0

    private val scrollView = NestedScrollView(context).apply {
        id = View.generateViewId()
        isVerticalScrollBarEnabled = false
    }
    private val content = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    private val headerCard = FrameLayout(context).apply {
        setPadding(0, HEADER_VERTICAL_PADDING.dp, 0, HEADER_VERTICAL_PADDING.dp)
    }
    private val reviewNotice = WAlertLabel(context, coloredText = true).apply {
        isVisible = false
        setStyle(14f)
        setLineHeight(20f)
        setPaddingDp(16, 12, 12, 12)
    }

    // The row Futures home shows for data it couldn't update, as on iOS and Classic
    private val pricesUpdatedRow = StatusRowView(context) {}.apply {
        isVisible = false
    }

    private fun configureUpdateRow(title: String) {
        pricesUpdatedRow.configure(
            StatusRow(
                io.mywallet.app_air.uifutures.R.drawable.ic_futures_status_updated,
                title,
                LocaleController.getString("\$perps_review_updated_message"),
                isWarning = true
            )
        )
    }
    private val reviewRows = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
    private var expiryRefresh: Job? = null

    // Above the Confirm button rather than in the rows, so it shows without scrolling however tall the rows grow
    private val liquidationWarning by lazy { warningCard().apply { id = View.generateViewId() } }
    private val showsLiquidationWarning
        get() = change != FuturesPositionChange.CLOSE && !isPerpsMarginChange(quote.kind)

    private val bottomPanel by lazy { ReversedCornerViewUpsideDown(context, scrollView) }

    private val confirmButton = WButton(context).apply {
        id = View.generateViewId()
        type = WButton.Type.PRIMARY
        text = LocaleController.getString("Confirm")
        setOnClickListener { confirm() }
    }

    override fun setupViews() {
        super.setupViews()
        WalletCore.registerObserver(this)
        setupNavBar(true)
        navigationBar?.addCloseButton()
        setNavTitle(LocaleController.getString(change.titleKey))

        content.addView(headerCard, sectionLayoutParams())
        content.addView(reviewNotice, sectionLayoutParams())
        content.addView(pricesUpdatedRow, sectionLayoutParams())
        content.addView(reviewRows, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        bindQuote()
        scheduleExpiryRefresh()

        scrollView.addView(content, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        view.addView(scrollView, ConstraintLayout.LayoutParams(MATCH_PARENT, 0))
        view.addView(bottomPanel, ConstraintLayout.LayoutParams(MATCH_PARENT, 0))
        view.addView(confirmButton, ConstraintLayout.LayoutParams(0, WRAP_CONTENT))
        if (showsLiquidationWarning) {
            view.addView(liquidationWarning, ConstraintLayout.LayoutParams(0, WRAP_CONTENT))
        }
        val panelTop = if (showsLiquidationWarning) liquidationWarning else confirmButton
        view.setConstraints {
            toTop(scrollView)
            toCenterX(scrollView)
            bottomToTop(scrollView, panelTop, 12f)
            if (showsLiquidationWarning) bottomToTop(liquidationWarning, confirmButton, 12f)
            toCenterX(confirmButton, 20f)
            topToTop(bottomPanel, panelTop, -ViewConstants.GAP - ViewConstants.BLOCK_RADIUS)
            toBottom(bottomPanel)
        }
        insetsUpdated()
        updateTheme()
    }

    override fun updateTheme() {
        super.updateTheme()
        view.setBackgroundColor(WColor.SecondaryBackground.color)
        styleCard(headerCard)
        for (index in 0 until reviewRows.childCount) {
            styleCard(reviewRows.getChildAt(index))
        }
        if (showsLiquidationWarning) styleCard(liquidationWarning)
        pricesUpdatedRow.updateTheme()
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        val bottomInset = navigationController?.getSystemBars()?.bottom ?: 0
        content.setPaddingRelative(
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarStartInset,
            (navigationController?.getSystemBars()?.top ?: 0) + WNavigationBar.DEFAULT_HEIGHT.dp,
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarEndInset,
            0
        )
        view.setConstraints {
            toBottomPx(confirmButton, bottomInset + BUTTON_BOTTOM_MARGIN.dp)
            if (showsLiquidationWarning) {
                toStartPx(
                    liquidationWarning,
                    ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarStartInset
                )
                toEndPx(
                    liquidationWarning,
                    ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarEndInset
                )
            }
        }
    }

    override fun onDestroy() {
        WalletCore.unregisterObserver(this)
        submittingOperationId?.let { orderFeedback?.releaseConfirmation(it) }
        handoff?.stop()
        submittingOperationId = null
        scope.cancel()
        super.onDestroy()
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        if (walletEvent != WalletEvent.PerpsUpdated || handoff != null) return
        val operationId = submittingOperationId ?: return
        val operation = PerpsStore.operation(accountId, operationId) ?: return
        val showsTradeFeedback = operation.hasOrderFeedback && !operation.paysFromArbitrum() &&
            operation.state == PERPS_OPERATION_RUNNING && operation.stage == "trade"
        if (operation.pendingDepositAmount == null && !showsTradeFeedback) return

        val nav = navigationController ?: return
        if (nav.isDismissed) return
        val window = window ?: return
        val topController = window.topViewController
        val isConfirmingHere = topController is FuturesPasscodeConfirmVC &&
            topController.navigationController === nav &&
            nav.viewControllers.getOrNull(nav.viewControllers.lastIndex - 1) === this
        if (topController !== this && !isConfirmingHere) return

        // PerpsStore owns execution after the review closes.
        submittingOperationId = null
        val feedback = orderFeedback
        if (feedback == null) {
            finish()
        } else {
            feedback.dismissConfirmation(operation) { dismissed ->
                window.dismissLastNav(onCompletion = dismissed)
            }
        }
    }

    private fun bindQuote() {
        headerCard.removeAllViews()
        headerCard.addView(headerView(), FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        reviewRows.removeAllViews()
        when (change) {
            FuturesPositionChange.REMOVE_MARGIN,
            FuturesPositionChange.MARGIN -> {
                if (quote.funding != PERPS_FUNDING_BALANCE) addSection(paymentRow())
                val changes = quote.marginChanges(sizeDecimals).map { row(it.first, it.second) }
                val fees = listOfNotNull(
                    quote.bridgeFee.takeIf { (it.toDoubleOrNull() ?: 0.0) > 0 }?.let {
                        row("PerpsBridgeFee", "$it USDC")
                    },
                    quote.networkFeeText()?.let { row("Network Fee", it) }
                )
                addSection(card(changes + fees))
                if (change == FuturesPositionChange.REMOVE_MARGIN) {
                    addSection(noticeCard(LocaleController.getString("PerpsMarginRemovalWarning")))
                }
            }

            FuturesPositionChange.CLOSE -> addCloseSections()

            else -> addChangeSections()
        }
    }

    private val needsSlippageQuote: Boolean
        get() = quote.slippage != null && draft.slippage != null && draft.slippage != quote.slippage

    private val needsWithdrawalQuote: Boolean
        get() = (draft.withdrawToWallet != false) != (quote.withdrawToWallet != false)

    /**
     * An automatic refresh that fails leaves the quote, which Confirm then asks for again. With
     * [isRenewal], Confirm goes on with the new quote if its terms are no worse. When
     * [isConfirming], a dialog says why the passcode didn't come, so the user looks at the new
     * prices before confirming again. A quote the user asked for with another slippage brings no
     * row about updated prices.
     */
    private fun refreshReview(
        isAutomatic: Boolean = false,
        isConfirming: Boolean = false,
        isRenewal: Boolean = false,
        hasFeeChanged: Boolean = false
    ) {
        if (isRefreshing) return
        val isWithdrawalChange = needsWithdrawalQuote
        val isSlippageChange = needsSlippageQuote
        isRefreshing = true
        if (showsWithdrawalChoice) withdrawalSwitch.isEnabled = false
        confirmButton.isLoading = true
        scope.launch {
            val reviewed = quote
            val confirmedQuoteId = reviewed.id.takeIf { isRenewal }
            val refreshed = if (reviewed.route != null) {
                val (priced, result) = prepareRoutedQuote(
                    accountId,
                    draft,
                    loadsFunding = false,
                    confirmedQuoteId = confirmedQuoteId
                )
                draft = priced
                result
            } else {
                prepareFuturesQuote(
                    accountId,
                    draft,
                    loadsFunding = false,
                    confirmedQuoteId = confirmedQuoteId
                )
            }
            isRefreshing = false
            confirmButton.isLoading = false
            if (showsWithdrawalChoice) withdrawalSwitch.isEnabled = true
            val updated = refreshed.quote?.takeIf {
                !isSlippageChange || it.slippage == draft.slippage
            }
            if (refreshed.error in POSITION_CHANGED_ERRORS ||
                (updated != null && !quote.matchesReviewedPosition(updated))
            ) {
                showPositionChanged()
                return@launch
            }
            if (updated == null && isAutomatic) {
                scheduleExpiryRefresh()
                return@launch
            }
            if (updated == null) {
                showAlert(
                    LocaleController.getString("Error"),
                    failureText(refreshed.error, refreshed.errorDetails)
                )
                return@launch
            }
            if (isSlippageChange) PerpsStore.slippage = updated.slippage
            quote = PerpsDemo.shortenExpiry(updated)
            bindQuote()
            updateTheme()
            if (isRenewal && quote.confirmedWorstPrice != null &&
                quote.keepsRouteTermsOf(reviewed)
            ) {
                updateReviewNotice(null)
                scheduleExpiryRefresh()
                confirm()
                return@launch
            }
            val title = if (hasFeeChanged) {
                LocaleController.getString(PERPS_NETWORK_FEE_CHANGED_ERROR)
            } else {
                LocaleController.getString("\$perps_review_updated_title")
            }
            configureUpdateRow(title)
            updateReviewNotice(
                quote.routeShortfallText(),
                arePricesUpdated = !isSlippageChange && !isWithdrawalChange
            )
            scheduleExpiryRefresh()
            if (isConfirming) {
                showAlert(
                    title,
                    LocaleController.getString("\$perps_review_updated_message")
                )
            }
        }
    }

    private fun MApiPerpsQuote.routeShortfallText(): String? =
        routeShortfall(accountId)?.let { futuresErrorText(it.error.orEmpty(), it.errorDetails) }

    // As in Classic, a quote that expires on screen is asked for again, so the prices the user
    // confirms are current. While a confirmation runs or another screen covers this one, the next
    // try comes a little later.
    private fun scheduleExpiryRefresh() {
        expiryRefresh?.cancel()
        expiryRefresh = scope.launch {
            val expiresIn = quote.expiresAt - System.currentTimeMillis()
            delay((expiresIn + 1_000).coerceAtLeast(EXPIRY_RETRY_MS))
            val isShown = window?.topViewController === this@FuturesModifyReviewVC
            if (isShown && submittingOperationId == null && !positionChanged) {
                refreshReview(isAutomatic = true)
            } else if (!positionChanged) {
                scheduleExpiryRefresh()
            }
        }
    }

    private fun MApiPerpsQuote.matchesReviewedPosition(refreshed: MApiPerpsQuote): Boolean =
        accountId == refreshed.accountId && assetId == refreshed.assetId &&
            kind == refreshed.kind && side == refreshed.side &&
            previousSize == refreshed.previousSize &&
            previousLeverage == refreshed.previousLeverage && isCross == refreshed.isCross &&
            (!isPerpsMarginChange(kind) || matchesMargin(refreshed))

    private fun MApiPerpsQuote.matchesMargin(refreshed: MApiPerpsQuote): Boolean =
        refreshed.marginTopUp != null && refreshed.marginTopUp?.error == null &&
            refreshed.funding == funding &&
            refreshed.swapDeposit?.tokenId == swapDeposit?.tokenId &&
            refreshed.marginTopUp?.amount == marginTopUp?.amount &&
            previousCollateral == refreshed.previousCollateral &&
            collateral == refreshed.collateral && entryPrice == refreshed.entryPrice &&
            paymentAmount == refreshed.paymentAmount && leverage == refreshed.leverage

    private fun showPositionChanged() {
        positionChanged = true
        if (showsWithdrawalChoice) withdrawalSwitch.isEnabled = false
        confirmButton.isEnabled = false
        updateReviewNotice(LocaleController.getString("PerpsPositionChanged"))
    }

    /** Shows [text] in the alert, or the row of updated prices, or neither. */
    private fun updateReviewNotice(text: CharSequence?, arePricesUpdated: Boolean = false) {
        val isVisible = text != null || arePricesUpdated
        val systemAnimationsAllowed =
            !DEBUG_MODE || Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
                ValueAnimator.areAnimatorsEnabled()
        val animates = content.isLaidOut && WGlobalStorage.getAreAnimationsActive() &&
            systemAnimationsAllowed
        val changes = reviewNotice.isVisible != (text != null) ||
            pricesUpdatedRow.isVisible != arePricesUpdated
        if (changes && animates) {
            val transition = TransitionSet()
                .addTransition(ChangeBounds().addTarget(reviewRows))
                .addTransition(Fade().addTarget(reviewNotice).addTarget(pricesUpdatedRow))
                .setDuration(AnimationConstants.VERY_QUICK_ANIMATION)
                .setInterpolator(DecelerateInterpolator())
            TransitionManager.beginDelayedTransition(content, transition)
        }
        if (text != null) reviewNotice.text = text
        reviewNotice.isVisible = text != null
        pricesUpdatedRow.isVisible = arePricesUpdated
        if (isVisible && scrollView.scrollY > 0) {
            if (animates) scrollView.smoothScrollTo(0, 0) else scrollView.scrollTo(0, 0)
        }
    }

    private fun addChangeSections() {
        addSection(card(listOf(positionSizeRow())))
        addSection(
            card(
                listOfNotNull(
                    row(priceTitle("\$perps_asset_price"), reviewPriceText()),
                    slippageRow(),
                    row(
                        "Liquidation Price",
                        formatFuturesChange(
                            quote.liquidationPrice,
                            quote.estimatedLiquidationPrice,
                            isAfterKnown = false,
                            isPrice = true,
                            sizeDecimals = sizeDecimals
                        ),
                        "\$perps_liquidation_price_hint"
                    )
                )
            )
        )
        val breakdown = quote.openPayment?.breakdown
        if (breakdown != null) {
            val feesHint = if (isPerpsSwapFunding(quote.funding)) {
                "PerpsOpenSwapFeesHint"
            } else {
                "\$perps_fees_hint"
            }
            addSection(
                card(
                    listOf(
                        reviewPaymentRow(),
                        *routeRows().toTypedArray(),
                        row(
                            "Position Margin",
                            quote.estimatedCollateral.budgetEstimate(futuresPaymentSymbol)
                        ),
                        row("Fees", breakdown.feeEstimate(futuresPaymentSymbol), feesHint),
                        row(
                            "PerpsFreeRemainder",
                            breakdown.remaining.budgetEstimate(futuresPaymentSymbol),
                            "PerpsFreeRemainderHint"
                        )
                    )
                )
            )
        } else {
            // The swap and the deposit of an increase paid through a route pay their network fees in the native coin
            val networkFee = quote.openPayment?.networkFee?.let {
                it.amount.toFuturesTokenEstimate(it.symbol)
            } ?: quote.routeNetworkFee() ?: quote.originNetworkFee?.let {
                it.amount.toFuturesTokenEstimate(it.symbol)
            }
            addSection(
                card(
                    listOfNotNull(reviewPaymentRow()) + routeRows() +
                        listOfNotNull(networkFee?.let { row("Network Fee", it) })
                )
            )
            quote.estimatedRemainingCollateral?.toDoubleOrNull()?.takeIf { it > 0 }?.let {
                addSection(
                    card(
                        listOf(
                            row(
                                "PerpsUnallocatedCollateral",
                                it.toUsdcString(futuresPaymentSymbol, isEstimated = true),
                                "PerpsUnallocatedCollateralHint"
                            )
                        )
                    )
                )
            }
        }
        routeNotice()?.let { addSection(noticeCard(it)) }
        if (quote.switchesToUnified == true) {
            addSection(noticeCard(LocaleController.getString("PerpsSwitchesToUnifiedAccount")))
        }
    }

    // What the swap is quoted to deliver, and the part of it that stays in the wallet for the deposit's network fee
    private fun routeRows(): List<KeyValueRowView> {
        val route = quote.route ?: return emptyList()
        val coin = quote.swapDeposit?.symbol ?: return emptyList()
        return listOfNotNull(
            row("\$futures_route_swap", route.toAmount.tokenAmountText(coin)),
            route.gasReserve?.let { reserve ->
                row("\$futures_route_gas_reserve", reserve.tokenAmountText(coin)).apply {
                    setHint {
                        showAlert(
                            key,
                            LocaleController.getStringWithKeyValues(
                                "\$futures_route_gas_reserve_hint",
                                listOf("%coin%" to coin)
                            )
                        )
                    }
                }
            }
        )
    }

    private fun routeNotice(): String? {
        val route = quote.route ?: return null
        val coin = quote.swapDeposit?.symbol ?: return null
        return LocaleController.getStringWithKeyValues(
            if (change == FuturesPositionChange.INCREASE) {
                "\$futures_route_increase_notice"
            } else {
                "\$futures_route_notice"
            },
            listOf(
                "%from%" to route.symbol,
                "%to%" to coin,
                "%asset%" to displayName,
                "%percent%" to (quote.slippage ?: DEFAULT_SLIPPAGE).toSlippageString()
            )
        )
    }

    private fun String?.tokenAmountText(symbol: String): String =
        this?.toDoubleOrNull()?.toTokenPaymentText(symbol) ?: "—"

    private fun positionSizeRow() = row("Position Size", positionSizeText()).apply {
        setHint { showAlert(key, positionSizeHint()) }
    }

    // An order paid through a route trades what its swap delivers: an open shows the size from the least the swap may
    // deliver to the quoted delivery, and an increase the least size the position gets
    private fun positionSizeText(): CharSequence {
        val least = quote.route?.minimum?.notional?.takeIf { it.toDoubleOrNull() != null }
        val quoted = quote.notional.toDoubleOrNull()
        return when {
            least == null || quoted == null ->
                formatFuturesChange(quote.previousNotional, quote.notional)

            change == FuturesPositionChange.INCREASE ->
                formatFuturesChange(quote.previousNotional, least, isAfterMinimum = true)

            else -> wrapLtrInRtl(
                "${least.toDouble().toFuturesAmountString()} – ${quoted.toFuturesAmountString()}"
            )
        }
    }

    private fun positionSizeHint(): String {
        val coin = quote.swapDeposit?.symbol?.takeIf { quote.route != null }
            ?: return quotedSizeHint()
        val routeHint = LocaleController.getStringWithKeyValues(
            "\$futures_route_size_hint",
            listOf("%to%" to coin)
        )
        return "${quotedSizeHint()}\n\n$routeHint"
    }

    private fun quotedSizeHint(): String {
        val size = quote.notional.toDoubleOrNull()
            ?: return LocaleController.getString("PerpsPositionSizeEstimateHint")
        return LocaleController.getStringWithKeyValues(
            "PerpsReviewPositionSizeHint",
            listOf(
                "%collateral%" to wrapLtrInRtl(newMargin.toFuturesAmountString()),
                "%leverage%" to quote.leverage.toString(),
                "%position_size%" to wrapLtrInRtl(size.toFuturesAmountString())
            )
        )
    }

    // From the quote, so a refreshed review stays current
    private fun addCloseSections() {
        val invested = quote.previousCollateral?.toDoubleOrNull() ?: position?.invested
        val value = quote.equity?.toDoubleOrNull() ?: position?.value
        val entryPrice = quote.entryPrice?.toDoubleOrNull() ?: position?.entryPrice
        addSection(
            card(
                listOf(
                    row(
                        "Invested",
                        invested?.toFuturesMoneyString() ?: "—",
                        "\$perps_invested_hint"
                    ),
                    // With cents rounded half up, as the value of a token row on Home
                    row(
                        "Current Value",
                        value?.toFuturesMoneyString() ?: "—",
                        "\$perps_current_value_hint"
                    )
                )
            )
        )
        addSection(
            card(
                listOfNotNull(
                    row(
                        priceTitle("\$perps_price_when_opened"),
                        entryPrice?.toPriceString(sizeDecimals) ?: "—"
                    ),
                    row(priceTitle("\$perps_price_now"), reviewPriceText()),
                    slippageRow()
                )
            )
        )
        addSection(paymentRow())
        if (showsWithdrawalChoice) addSection(withdrawalSwitch)
    }

    // How far the order may fill from the price above. The row opens a menu of others under its
    // value, and its hint's icon explains it.
    private fun slippageRow(): KeyValueRowView? {
        val slippage = quote.slippage?.let { draft.slippage ?: it } ?: return null
        return row("Max. Slippage", slippageText(slippage), "\$perps_max_slippage_hint").apply {
            valueLabel.setPadding(16.dp, 14.dp, 0, 14.dp)
            setOnClickListener { presentSlippageMenu(valueLabel, slippage) }
        }
    }

    private fun slippageText(slippage: Double) =
        SpannableStringBuilder(slippage.toSlippageString()).apply {
            val arrow = context.getDrawableCompat(
                io.mywallet.app_air.icons.R.drawable.ic_arrows_14
            )?.mutate() ?: return@apply
            arrow.setTint(WColor.SecondaryText.color)
            arrow.setBounds(0, 0, 7.dp, 14.dp)
            append("  ")
            append(" ", VerticalImageSpan(arrow), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }

    private fun presentSlippageMenu(anchor: View, current: Double) {
        if (isRefreshing || submittingOperationId != null || positionChanged) return
        WMenuPopup.present(
            anchor,
            FUTURES_SLIPPAGE_OPTIONS.map { option ->
                WMenuPopup.Item(
                    WMenuPopup.Item.Config.SelectableItem(
                        option.toSlippageString(),
                        null,
                        option == current
                    ),
                    onTap = { changeSlippage(option) }
                )
            },
            popupWidth = WRAP_CONTENT,
            positioning = WMenuPopup.Positioning.BELOW,
            isAlignedToEnd = true,
            windowBackgroundStyle = BackgroundStyle.Cutout.fromView(anchor, roundRadius = 16f.dp)
        )
    }

    // The quote binds the order to its slippage, so another one asks for a new quote, and later
    // orders keep it until the app restarts
    private fun changeSlippage(slippage: Double) {
        if (isRefreshing || slippage == (draft.slippage ?: quote.slippage)) return
        draft = draft.copy(slippage = slippage)
        bindQuote()
        updateTheme()
        if (needsSlippageQuote) refreshReview()
    }

    private fun priceTitle(key: String) =
        LocaleController.getStringWithKeyValues(key, listOf("%asset%" to displayName))

    private val sizeDecimals get() = PerpsStore.assetsById[quote.assetId]?.szDecimals

    private fun reviewPriceText() =
        quote.reviewedPrice.toDoubleOrNull()?.toPriceString(sizeDecimals) ?: "—"

    private fun paymentRow() = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = PAYMENT_ROW_HEIGHT.dp
        setPaddingRelative(12.dp, 0, 20.dp, 0)
        val swap = quote.swapDeposit?.takeIf { isPerpsSwapFunding(quote.funding) }
        val paymentTokenId = swap?.tokenId ?: PERPS_PAYMENT_TOKEN_ID
        addView(
            WActivityImageView(context, 28.dp).apply {
                chainSize = 12.dp
                set(
                    TokenStore.getToken(paymentTokenId)?.let {
                        Content.of(it, showChain = true)
                    }?.let {
                        if (quote.funding == PERPS_FUNDING_BALANCE ||
                            draft.withdrawToWallet == false
                        ) {
                            it.copy(subImageRes = MBlockchain.hyperliquid.icon)
                        } else {
                            it
                        }
                    }
                )
            },
            LinearLayout.LayoutParams(30.dp, 30.dp)
        )
        val title = LocaleController.getString(
            if (draft.withdrawToWallet == false) "PerpsToFuturesBalance" else change.paymentKey
        )
        val hint = if (paysForPosition || needsWithdrawalQuote) null else receiveEstimateHint()
        addView(
            LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                addView(
                    WLabel(context).apply {
                        setStyle(17f, WFont.Medium)
                        setSingleLine()
                        setTextColor(WColor.PrimaryText.color)
                        text = title
                    },
                    LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT)
                )
                if (hint != null) {
                    addView(
                        AppCompatImageView(context).apply {
                            setImageResource(io.mywallet.app_air.icons.R.drawable.ic_info_24)
                            setColorFilter(WColor.SecondaryText.color, PorterDuff.Mode.SRC_IN)
                            imageAlpha = 128
                        },
                        LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
                            marginStart =
                                4.dp
                        }
                    )
                }
            },
            LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = 8.dp }
        )
        hint?.let { text -> setOnClickListener { showAlert(title, text) } }
        addView(
            WLabel(context).apply {
                setStyle(17f)
                setSingleLine()
                setTextColor(WColor.PrimaryText.color)
                text = if (needsWithdrawalQuote) "—" else paymentText()
            },
            LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT)
        )
    }

    private fun addSection(view: View) {
        reviewRows.addView(view, sectionLayoutParams())
    }

    private fun sectionLayoutParams() =
        LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
            bottomMargin = ViewConstants.GAP.dp
        }

    private fun styleCard(card: View) {
        card.setBackgroundColor(
            WColor.Background.color,
            ViewConstants.BLOCK_RADIUS.dp,
            clipToBounds = true
        )
    }

    private fun headerView() = if (change == FuturesPositionChange.CLOSE) {
        FuturesActivityHeaderView(
            context,
            PerpsStore.assetsById[quote.assetId],
            quote.side,
            badgeText,
            closeResult,
            showsSign = true
        )
    } else if (isPerpsMarginChange(quote.kind)) {
        // The collateral change excludes deposit fees.
        FuturesActivityHeaderView(
            context,
            PerpsStore.assetsById[quote.assetId],
            quote.side,
            badgeText,
            (quote.marginTopUp?.amount ?: quote.paymentAmount).toDoubleOrNull(),
            amountSymbol = FuturesReceipt.USDC
        )
    } else {
        FuturesActivityHeaderView(
            context,
            PerpsStore.assetsById[quote.assetId],
            quote.side,
            badgeText,
            leastMargin ?: newMargin,
            previousAmount = margin,
            isAmountMinimum = leastMargin != null
        )
    }

    private fun card(rows: List<KeyValueRowView>) = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        rows.forEachIndexed { index, row ->
            row.setLast(index == rows.lastIndex)
            addView(row)
        }
    }

    private fun row(key: String, value: CharSequence, hintKey: String? = null) =
        KeyValueRowView(context, LocaleController.getString(key), value).apply {
            hintKey?.let { setHint { showAlert(this.key, futuresHint(it)) } }
        }

    private fun reviewPaymentRow(): KeyValueRowView {
        val amount = paymentText()
        if (!paysForPosition) {
            return row(change.paymentKey, amount).apply {
                receiveEstimateHint()?.let { hint -> setHint { showAlert(key, hint) } }
            }
        }
        if (quote.funding != PERPS_FUNDING_BALANCE) return row(change.paymentKey, amount)

        val row = row(change.paymentKey, "")
        row.setValueView(
            LinearLayout(context).apply {
                id = View.generateViewId()
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                addView(
                    WLabel(context).apply {
                        setStyle(16f)
                        setSingleLine()
                        ellipsize = TextUtils.TruncateAt.END
                        setTextColor(WColor.PrimaryText)
                        text = amount
                    },
                    LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, 1f)
                )
                addView(
                    FuturesFundingTag(context).apply {
                        text = LocaleController.getString("Futures Balance")
                    },
                    LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
                        marginStart = 4.dp
                    }
                )
            }
        )
        return row
    }

    private val paysForPosition: Boolean
        get() = change == FuturesPositionChange.OPEN || change == FuturesPositionChange.INCREASE ||
            change == FuturesPositionChange.MARGIN

    private fun receiveEstimateHint(): String? =
        quote.estimatedReceiveAmount?.toDoubleOrNull()?.let {
            LocaleController.getStringWithKeyValues(
                "\$perps_receive_estimate_hint",
                listOf("%amount%" to it.toUsdcString(futuresPaymentSymbol, isEstimated = false))
            )
        }

    private fun paymentText(): String {
        quote.route?.let { return it.amountIn.tokenAmountText(it.symbol) }
        val swap = quote.swapDeposit?.takeIf {
            paysForPosition &&
                isPerpsSwapFunding(quote.funding)
        }
        if (swap != null) {
            return (quote.openPayment?.transferAmount ?: swap.amountIn)
                .tokenAmountText(swap.symbol)
        }
        if (isPerpsMarginChange(quote.kind)) return quote.paymentAmount + " USDC"
        val amount = if (paysForPosition) {
            quote.displayPaymentAmount
        } else {
            quote.estimatedReceiveAmount
        }
        return amount?.toDoubleOrNull()?.toUsdcString(
            futuresPaymentSymbol,
            isEstimated = !paysForPosition
        ) ?: "—"
    }

    private fun noticeCard(text: String) = WLabel(context).apply {
        setStyle(14f)
        setLineHeight(20f)
        setTextColor(WColor.SecondaryText.color)
        setPaddingRelative(20.dp, 14.dp, 20.dp, 14.dp)
        this.text = text
    }

    private fun warningCard() = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPaddingRelative(12.dp, 14.dp, 20.dp, 14.dp)
        addView(
            AppCompatImageView(context).apply {
                setImageResource(io.mywallet.app_air.icons.R.drawable.ic_warning_triangle_28)
                scaleType = ImageView.ScaleType.CENTER
                setPadding(0, 0, 0, 4.dp)
                background = GradientDrawables.redDrawable
            },
            LinearLayout.LayoutParams(WARNING_ICON_SIZE.dp, WARNING_ICON_SIZE.dp)
        )
        addView(
            WLabel(context).apply {
                setStyle(14f)
                setLineHeight(20f)
                setTextColor(WColor.PrimaryText)
                text = LocaleController.getString("\$perps_liquidation_acknowledgment")
            },
            LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = 12.dp }
        )
    }

    private fun confirm() {
        if (submittingOperationId != null || isRefreshing || positionChanged) return
        // The quote can still have the other destination if its refresh failed
        val withdrawsToWallet = draft.withdrawToWallet != false
        if (window?.topViewController !== this || !isOrderAllowed(quote, withdrawsToWallet)) return
        if (change != FuturesPositionChange.REDUCE && change != FuturesPositionChange.CLOSE &&
            !WGlobalStorage.isFuturesRiskDisclosureAccepted()
        ) {
            presentInNavigation(
                StatementsConsentVC(
                    context,
                    title = LocaleController.getString("PerpsRiskDisclosure"),
                    description = LocaleController.getString("PerpsRiskDisclosureDescription"),
                    agreement = LocaleController.getSpannableStringWithKeyValues(
                        "\$perps_risk_disclosure_consent",
                        listOf("%terms%" to ProviderTermsConsent.walletTermsLink(context))
                    ),
                    animation = UIComponentsR.raw.animation_warning,
                    onAccept = WGlobalStorage::acceptFuturesRiskDisclosure,
                    onAccepted = ::confirm
                ),
                WNavigationController.PresentationConfig(
                    style = WNavigationController.PresentationStyle.BottomSheet
                )
            )
            return
        }
        if (quote.expiresAt <= System.currentTimeMillis() ||
            needsWithdrawalQuote || needsSlippageQuote
        ) {
            refreshReview(
                isConfirming = true,
                isRenewal = !needsWithdrawalQuote && !needsSlippageQuote
            )
            return
        }
        updateReviewNotice(null)
        val reviewedQuote = quote
        // Sending it as a direct deposit would spend a coin the user didn't choose
        if (reviewedQuote.hasUnreadableRoute) {
            updateReviewNotice(futuresErrorText("PerpsUnavailable"))
            return
        }
        reviewedQuote.routeShortfallText()?.let {
            updateReviewNotice(it)
            return
        }
        val route = reviewedQuote.route
        val task = { enclaveToken: String ->
            if (route != null) {
                startRouteOrder(reviewedQuote, route, enclaveToken)
            } else {
                submit(reviewedQuote, enclaveToken)
            }
        }
        ProtectedActionAuth.confirm(
            onConfirmed = task,
            requiresFreshAuthentication = true,
            onPasscodeRequired = passcode@{
                if (!ConfigStore.isFuturesEnabled) return@passcode
                push(
                    FuturesPasscodeConfirmVC(
                        context,
                        PasscodeViewState.CustomHeader(
                            createConfirmationHeader(),
                            LocaleController.getString("Confirm")
                        ),
                        task = task,
                        extraAuthUsages = reviewedQuote.extraAuthUsages
                    )
                )
            }
        )
    }

    private fun releaseAuthUsages(quote: MApiPerpsQuote, enclaveToken: String) =
        AuthStore.releaseAuthUsages(enclaveToken, 1 + quote.extraAuthUsages)

    private fun createConfirmationHeader() = futuresConfirmationHeader(
        context,
        headerView(),
        LocaleController.getString(change.titleKey)
    )

    private fun isOrderAllowed(quote: MApiPerpsQuote, withdrawsToWallet: Boolean): Boolean {
        val refusal = if (!ConfigStore.isFuturesEnabled ||
            AccountStore.activeAccountId != accountId
        ) {
            "This action is no longer available."
        } else if (PerpsStore.pendingOperation(
                accountId,
                quote.assetId,
                quote.kind,
                withdrawsToWallet
            ) != null
        ) {
            "PerpsOperationPending"
        } else {
            ConfigStore.perpsRegionAccess.tradeRefusalCode(quote.kind) ?: return true
        }
        updateReviewNotice(LocaleController.getString(refusal))
        return false
    }

    /**
     * Starts the swap of an order paid through a route together with the order. The SDK keeps the authorization for the
     * steps after the swap, so it is given back only when nothing started, and the operation's banners tell the rest.
     */
    private fun startRouteOrder(
        reviewedQuote: MApiPerpsQuote,
        route: MApiPerpsQuoteRoute,
        enclaveToken: String
    ) {
        if (submittingOperationId != null) return
        val shortfall = reviewedQuote.routeShortfallText()
        val isOutdated = reviewedQuote.isOutdatedBy(PerpsStore.snapshotFor(accountId))
        val isAllowed = isOrderAllowed(reviewedQuote, withdrawsToWallet = true) &&
            shortfall == null && !isOutdated
        shortfall?.let(::updateReviewNotice)
        if (isOutdated) showPositionChanged()
        if (!isAllowed || reviewedQuote.expiresAt <= System.currentTimeMillis()) {
            releaseAuthUsages(reviewedQuote, enclaveToken)
            popPasscodeIfShown()
            // The passcode authorized exactly this quote, so one that expired meanwhile is reviewed again
            if (isAllowed) refreshReview(isConfirming = true)
            return
        }
        val submissionId = UUID.randomUUID().toString()
        submittingOperationId = submissionId
        view.lockView()
        confirmButton.isLoading = true
        // Outlives the review, as the authorization has to be given back even once it has closed
        OperationToastController.scope.launch {
            // Null, like an answer that doesn't read, tells nothing of the order, which may be on its way
            val operation: MApiOperation? = try {
                WalletCore.call(
                    ApiMethod.Perps.StartRouteOrder(
                        accountId,
                        enclaveToken,
                        route,
                        reviewedQuote.toRouteOrderRequest(route)
                    )
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (e.isSdkRefusal) {
                    releaseAuthUsages(reviewedQuote, enclaveToken)
                    if (submittingOperationId == submissionId) showRouteOrderFailure(e)
                    return@launch
                }
                null
            }
            if (operation == null) {
                OperationsStore.refreshAnew(accountId)
                if (submittingOperationId == submissionId) closeWithUnknownOutcome()
                return@launch
            }
            // The user started it, so it keeps the app running off screen while it runs
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                OperationsKeepAlive.follow(operation.id)
            }
            if (submittingOperationId != submissionId) return@launch
            submittingOperationId = null
            finishWithSuccessToast(
                operation.id,
                title = startedTitle(),
                onCovered = ::finish,
                onTap = { screen -> OperationsRouter.open(screen, operation.id) },
                namesPosition = false
            )
        }
    }

    // The swap may be under way, so nothing here can start it again; its banner comes with the operations
    private fun closeWithUnknownOutcome() {
        val window = window ?: return
        window.dismissLastNav(onCompletion = {
            window.topViewController?.showAlert(
                LocaleController.getString("Error"),
                LocaleController.getString("PerpsExecutionUnknown")
            )
        })
    }

    private fun showRouteOrderFailure(error: Exception) {
        submittingOperationId = null
        view.unlockView()
        confirmButton.isLoading = false
        popPasscodeIfShown()
        val code = (error as? JSWebViewBridge.ApiError)?.thrownMessage.orEmpty()
        when {
            POSITION_CHANGED_ERRORS.any(code::contains) -> showPositionChanged()

            REVIEW_CHANGED_ERRORS.any(code::contains) -> {
                quote = quote.copy(expiresAt = 0L)
                refreshReview(isConfirming = true)
            }

            else -> showAlert(LocaleController.getString("Error"), futuresErrorText(code))
        }
    }

    /** Signs the quote shown at confirmation, even if it has expired since. */
    private fun submit(reviewedQuote: MApiPerpsQuote, enclaveToken: String) {
        if (submittingOperationId != null) return
        if (!isOrderAllowed(reviewedQuote, reviewedQuote.withdrawToWallet != false)) {
            releaseAuthUsages(reviewedQuote, enclaveToken)
            popPasscodeIfShown()
            return
        }
        val operationId = UUID.randomUUID().toString()
        submittingOperationId = operationId
        view.lockView()
        confirmButton.isLoading = true
        val operation = MApiPerpsOperation(
            id = operationId,
            accountId = accountId,
            assetId = reviewedQuote.assetId,
            kind = reviewedQuote.kind,
            state = PERPS_OPERATION_RUNNING,
            stage = "preparing",
            createdAt = System.currentTimeMillis(),
            reviewedQuote = reviewedQuote.copy(
                liquidationPrice = null,
                estimatedLiquidationPrice = null
            )
        )
        val handoff = FuturesOperationHandoff(accountId, operationId) { handedOff ->
            submittingOperationId = null
            // The order goes on after the passcode, so the toast says what it has set out to do, and its banners
            // follow it
            finishWithSuccessToast(
                handedOff.id,
                title = startedTitle(),
                onCovered = ::finish,
                onTap = { screen -> OperationsRouter.open(screen, handedOff.id) },
                namesPosition = false
            )
        }.takeIf { reviewedQuote.movesFunds }
        handoff?.start()
        this.handoff = handoff
        val feedback = window?.takeIf {
            handoff == null && operation.hasOrderFeedback
        }?.let(FuturesOrderFeedback::attach)
        feedback?.begin(operation)
        orderFeedback = feedback
        // Saved before execution so a restart reconciles it instead of allowing a second order
        val execution = PerpsStore.execute(
            operation,
            submit = {
                try {
                    WalletCore.call(
                        ApiMethod.Perps.ExecuteReviewedOrder(
                            accountId,
                            enclaveToken,
                            reviewedQuote.id,
                            operationId
                        )
                    ).also { releaseAuthUsages(reviewedQuote, enclaveToken) }
                } catch (e: JSWebViewBridge.ApiError) {
                    releaseAuthUsages(reviewedQuote, enclaveToken)
                    throw e
                }
            },
            resolveFailure = ::futuresSubmissionFailure
        )
        feedback?.follow(operation, execution)
        scope.launch {
            val result = execution.await()
            if (submittingOperationId != operationId) return@launch
            // Ended before the banners took it, so the review says how it ended
            handoff?.stop()
            submittingOperationId = null
            if (result.state == PERPS_OPERATION_RUNNING &&
                !isPerpsMarginChange(reviewedQuote.kind)
            ) {
                // Its banner follows it from here
                feedback?.releaseConfirmation(operationId)
                window?.dismissNav(navigationController)
                return@launch
            }
            view.unlockView()
            confirmButton.isLoading = false
            feedback?.keepInReview(result)
            // The receipt follows the margin transfer to completion.
            if (isPerpsMarginChange(reviewedQuote.kind) &&
                (
                    result.state == PERPS_OPERATION_COMPLETED ||
                        result.state == PERPS_OPERATION_RUNNING
                    )
            ) {
                showMarginReceipt(reviewedQuote, result)
                return@launch
            }
            if (result.state == PERPS_OPERATION_COMPLETED &&
                result.error != PERPS_PARTIAL_FILL_ERROR
            ) {
                finishWithSuccessToast(
                    result.id,
                    LocaleController.getString(change.completedTitleKey),
                    onCovered = ::finish,
                    onTap = { screen ->
                        FuturesOperationFlows.showOrder(
                            screen,
                            accountId,
                            result.assetId,
                            result.kind,
                            result.orderId
                        )
                    }
                )
                return@launch
            }
            when (result.state) {
                PERPS_OPERATION_COMPLETED -> {
                    if (result.error != PERPS_PARTIAL_FILL_ERROR) {
                        finish()
                        return@launch
                    }
                    PerpsStore.dismissOperationStatus(result.id)
                    popPasscodeIfShown()
                    showAlert(
                        futuresOperationTitle(result),
                        partialFillText(result),
                        buttonPressed = ::finish
                    )
                }

                PERPS_OPERATION_FAILED -> {
                    popPasscodeIfShown()
                    if (result.error in POSITION_CHANGED_ERRORS) {
                        showPositionChanged()
                        return@launch
                    }
                    if (result.error in REVIEW_CHANGED_ERRORS) {
                        // A failed refresh must not let Confirm reuse a consumed quote.
                        quote = quote.copy(expiresAt = 0L)
                        val hasFeeChanged = result.error == PERPS_NETWORK_FEE_CHANGED_ERROR
                        refreshReview(isConfirming = true, hasFeeChanged = hasFeeChanged)
                        return@launch
                    }
                    showAlert(
                        LocaleController.getString("Error"),
                        failureText(result.error)
                    )
                }

                PERPS_OPERATION_PARTIAL -> {
                    popPasscodeIfShown()
                    showAlert(
                        LocaleController.getString("Position Closed"),
                        LocaleController.getString("PerpsWithdrawalPending"),
                        buttonPressed = ::finish
                    )
                }

                // Unconfirmed; must not be repeated
                else -> {
                    popPasscodeIfShown()
                    showAlert(
                        LocaleController.getString("Error"),
                        LocaleController.getString("PerpsExecutionUnknown"),
                        buttonPressed = {
                            if (result.isUnconfirmed) {
                                PerpsStore.dismissOperationStatus(result.id)
                            }
                            finish()
                        }
                    )
                }
            }
        }
    }

    // The review closes under the toast, which opens what the order changed and holds back the order's banner. A title
    // that names the position, such as "Closing 10x Long BTC", leaves the amount alone under it.
    private fun finishWithSuccessToast(
        operationId: String,
        title: String,
        onCovered: () -> Unit,
        onTap: (WViewController) -> Unit,
        namesPosition: Boolean = true
    ) {
        val navigationController = navigationController ?: return
        val asset = PerpsStore.assetsById[quote.assetId]
        // A long opens green and a short red, and a close or a reduction lights as it comes out: green at a profit and
        // red at a loss, as the close's result and the position's profit or loss show
        val isRed = when (change) {
            FuturesPositionChange.OPEN,
            FuturesPositionChange.INCREASE,
            FuturesPositionChange.REMOVE_MARGIN,
            FuturesPositionChange.MARGIN -> quote.side == MApiPerpsSide.SHORT

            FuturesPositionChange.CLOSE -> closeResult < 0

            FuturesPositionChange.REDUCE -> {
                val current = PerpsStore.snapshotFor(accountId)?.positions
                    ?.firstOrNull { it.assetId == quote.assetId } ?: position
                (current?.pnl ?: 0.0) < 0
            }
        }
        val tint = if (isRed) SuccessToast.Tint.RED else SuccessToast.Tint.GREEN
        val window = navigationController.window
        SuccessToastOverlay.play(
            navigationController,
            SuccessToast(
                tint,
                title,
                if (namesPosition) {
                    "${wrapLtrInRtl(asset?.name ?: displayName)} $badgeText · " +
                        isolateInRtl(paymentText())
                } else {
                    paymentText()
                },
                listOfNotNull(asset?.let { ConfirmationAsset.Market(it.image, it.isRwaStock) })
            ),
            onCovered = onCovered,
            onTap = { window.topViewController?.let(onTap) }
        )
        OperationsPresentation.holdBannerUnderSuccessToast(operationId)
    }

    // What the order has set out to do, such as "Closing 10x Long BTC"
    private fun startedTitle(): String {
        val position = LocaleController.getStringWithKeyValues(
            "\$perps_feedback_position",
            listOf(
                "%leverage%" to "${quote.leverage}x",
                "%direction%" to quote.side.title,
                "%asset%" to (PerpsStore.assetsById[quote.assetId]?.name ?: displayName)
            )
        )
        return LocaleController.getStringWithKeyValues(
            change.startedTitleKey,
            listOf("%position%" to position)
        )
    }

    private fun showMarginReceipt(reviewed: MApiPerpsQuote, result: MApiPerpsOperation) {
        val window = window ?: return
        window.dismissLastNav(onCompletion = {
            if (AccountStore.activeAccountId == accountId) {
                window.topViewController?.presentFuturesOperationReceipt(
                    result.copy(reviewedQuote = reviewed),
                    fill = null
                )
            }
        })
    }

    private fun failureText(error: String?, details: JSONObject? = null): String = when (error) {
        "InsufficientBalance" -> LocaleController.getString("Insufficient Balance")
        else -> futuresErrorText(error.orEmpty(), details)
    }

    // The text refers to the amount below
    private fun partialFillText(operation: MApiPerpsOperation): String {
        val text = LocaleController.getString(PERPS_PARTIAL_FILL_ERROR)
        val filled = operation.filledSize ?: return text
        return "$text\n\n$filled ${futuresOperationSymbol(operation)}"
    }

    private fun popPasscodeIfShown() {
        if (navigationController?.viewControllers?.lastOrNull() is FuturesPasscodeConfirmVC) pop()
    }

    private fun finish() {
        window?.dismissLastNav()
    }

    private companion object {
        const val HEADER_VERTICAL_PADDING = 24
        const val BUTTON_BOTTOM_MARGIN = 16
        const val WARNING_ICON_SIZE = 40
        const val PAYMENT_ROW_HEIGHT = 50
        const val EXPIRY_RETRY_MS = 5_000L
        const val DEFAULT_SLIPPAGE = 0.05
        val POSITION_CHANGED_ERRORS = setOf("PerpsPositionChanged", "PerpsPositionExists")
        val REVIEW_CHANGED_ERRORS =
            setOf(
                PERPS_QUOTE_EXPIRED_ERROR,
                PERPS_REVIEW_CHANGED_ERROR,
                PERPS_NETWORK_FEE_CHANGED_ERROR
            )
    }
}
