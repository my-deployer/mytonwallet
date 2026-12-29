package io.mywallet.app_air.uifutures.viewControllers.futuresAmount

import android.annotation.SuppressLint
import android.content.Context
import android.os.SystemClock
import android.text.SpannableStringBuilder
import android.text.TextPaint
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import androidx.constraintlayout.widget.ConstraintLayout
import io.mywallet.app_air.uicomponents.base.WNavigationBar
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.showAlert
import io.mywallet.app_air.uicomponents.commonViews.AccountSelectorView
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingDp
import io.mywallet.app_air.uicomponents.extensions.sp
import io.mywallet.app_air.uicomponents.helpers.FuturesCurrency
import io.mywallet.app_air.uicomponents.viewControllers.selector.TokenSelectorVC
import io.mywallet.app_air.uicomponents.widgets.WImageButton
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.menu.WMenuPopup
import io.mywallet.app_air.uicomponents.widgets.setOnMenuClickListener
import io.mywallet.app_air.uifutures.FuturesScreen
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toPriceString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.wrapLtrInRtl
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesEditPositionView
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesModifyReviewVC
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesPositionChange
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesQuoteResult
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesRoutePrice
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.futuresExplanation
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.isArbitrumUsdc
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.loadDepositAssets
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.prepareFuturesQuote
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.prepareRoutedQuote
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.routeShortfall
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.walletToken
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.withoutEmptyRoutes
import io.mywallet.app_air.uiswap.screens.tokenTrade.TokenTradeDirection
import io.mywallet.app_air.uiswap.screens.tokenTrade.TokenTradeVC
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.getDrawableCompat
import io.mywallet.app_air.walletcontext.WalletContextManager
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDepositAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDraftRequest
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import io.mywallet.app_air.walletcore.moshi.MApiSwapAsset
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.math.BigDecimal
import kotlin.math.max
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@SuppressLint("ViewConstructor")
abstract class FuturesAmountVC(context: Context) :
    WViewController(context),
    FuturesScreen,
    WalletCore.EventObserver {
    override val shouldDisplayBottomBar = false

    override val displayedAccount =
        DisplayedAccount(AccountStore.activeAccountId, AccountStore.isPushedTemporary)
    protected val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var estimateJob: Job? = null
    private var bookRetryJob: Job? = null
    private var routeJob: Job? = null
    private var hasPendingEstimateRefresh = false
    private var estimatedAt = 0L
    private val routePrice = FuturesRoutePrice()
    private val refusalPause = FuturesRefusalPause(SystemClock::elapsedRealtime)
    private var reviewJob: Job? = null
    private var displayedRate = FuturesCurrency.rate

    /** Set while a funding trade covers the screen, so balance and price updates do not re-quote. */
    protected var isEstimateRefreshSuspended = false
        private set

    /** Set when a balance change arrives while another screen covers this one. */
    private var hasPendingFundingCheck = false

    protected abstract val model: FuturesAmountModel
    protected abstract val amountView: FuturesEditPositionView
    protected abstract val navTitle: String
    protected abstract val displayName: String

    protected abstract val reviewedPosition: MApiPerpsNativePosition?
    protected abstract val explanationKeys: List<String>

    protected abstract fun menuItems(): List<WMenuPopup.Item>

    protected abstract fun scheduleEstimate()

    /** Checks funding again after a funding trade closes. */
    protected abstract fun refreshFunding()

    /** Checks funding again after a balance change, when funding blocks the order. */
    protected abstract fun refreshBlockedFunding()

    protected abstract fun reviewRequest(): ReviewRequest

    protected class ReviewRequest(
        val draft: MApiPerpsDraftRequest,
        val onResult: (FuturesQuoteResult) -> Unit
    )

    private val accountSelectorView by lazy {
        AccountSelectorView(context, accountsProvider = {
            emptyList()
        }, onAccountSelected = {}).apply {
            isSwitchable = false
        }
    }

    private val infoButton by lazy {
        WImageButton(context).apply {
            updateColors(WColor.PrimaryLightText, WColor.BackgroundRipple)
            setImageDrawable(
                context.getDrawableCompat(
                    io.mywallet.app_air.icons.R.drawable.ic_token_trade_top_info
                )
            )
            setPaddingDp(8)
            contentDescription = LocaleController.getString("Info")
            setOnMenuClickListener { presentInfoMenu() }
        }
    }

    override fun setupViews() {
        super.setupViews()
        setTopBlur(visible = false, animated = false)
        setupNavBar(true)
        navigationBar?.setTitleGravity(Gravity.CENTER)
        navigationBar?.addCloseButton()
        val infoButtonParams = ConstraintLayout.LayoutParams(40.dp, 40.dp)
        if (model.isEditing) {
            // A position keeps its account, so its form leaves the account out
            navigationBar?.addLeadingView(infoButton, infoButtonParams)
        } else {
            AccountStore.activeAccount?.let { accountSelectorView.config(it) }
            navigationBar?.addLeadingView(
                FrameLayout(context).apply {
                    id = View.generateViewId()
                    setPaddingRelative(8.dp, 0, 0, 0)
                    addView(accountSelectorView)
                }
            )
            navigationBar?.addTrailingView(infoButton, infoButtonParams)
            infoButton.translationX = 8.dp.toFloat() * if (LocaleController.isRTL) -1f else 1f
        }
        navigationBar?.keepsCenteredTitleClearOfSideViews = true
        setNavTitle(navTitle)
        navigationBar?.titleLabel?.let { label ->
            label.id = io.mywallet.app_air.uifutures.R.id.futures_order_title
            val titleSize = label.textSize
            label.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
                label.fitTextSize(titleSize)
            }
        }
        amountView.titleTabs?.let { navigationBar?.setCenteredTitleView(it, animated = false) }
        updatePriceSubtitle()
        WalletCore.registerObserver(this)

        view.addView(amountView, ConstraintLayout.LayoutParams(MATCH_PARENT, 0))
        view.setConstraints {
            toTop(amountView)
            toBottom(amountView)
            toCenterX(amountView)
        }
        updateTheme()
        val accountId = displayedAccount.accountId ?: return
        scope.launch {
            // The order may start paying with the wallet's largest token once the catalogue is in
            loadDepositAssets(accountId)?.let { changeFunding { model.setDepositAssets(it) } }
        }
    }

    /** Quotes the order again where [change] picks another source for it. */
    protected fun changeFunding(change: () -> Unit) {
        val payment = model.selectedDeposit to model.isFundedFromBalance
        change()
        if (model.selectedDeposit to model.isFundedFromBalance != payment) {
            onFundingSelected()
        } else {
            amountView.render()
        }
    }

    override fun updateTheme() {
        super.updateTheme()
        view.setBackgroundColor(WColor.SecondaryBackground.color)
        amountView.updateTheme()
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        amountView.topInset = (navigationController?.getSystemBars()?.top ?: 0) +
            WNavigationBar.DEFAULT_HEIGHT.dp
        amountView.bottomInset = navigationController?.getSystemBars()?.bottom ?: 0
        amountView.setPaddingRelative(systemBarStartInset, 0, systemBarEndInset, 0)
        amountView.requestLayout()
    }

    override fun viewWillAppear() {
        super.viewWillAppear()
        PerpsStore.watch(this)
    }

    override fun viewDidEnterForeground() {
        super.viewDidEnterForeground()
        if (model.currentResult?.needsBook == true &&
            estimateJob?.isActive != true
        ) {
            refreshEstimate()
        }
        if (!hasPendingFundingCheck || isEstimateRefreshSuspended) return
        hasPendingFundingCheck = false
        refreshBlockedFunding()
    }

    override fun viewWillDisappear() {
        super.viewWillDisappear()
        bookRetryJob?.cancel()
        PerpsStore.unwatch(this)
    }

    override fun onDestroy() {
        WalletCore.unregisterObserver(this)
        scope.cancel()
        super.onDestroy()
    }

    /** A long title, such as in Russian, shrinks to fit between the side buttons instead of scrolling. */
    private fun WLabel.fitTextSize(maxSize: Float) {
        val available = width - paddingLeft - paddingRight
        if (available <= 0) return
        val textWidth = TextPaint(paint).apply { textSize = maxSize }.measureText(text.toString())
        val size = if (textWidth > available) {
            max(MIN_TITLE_SIZE_SP.sp, maxSize * available / textWidth)
        } else {
            maxSize
        }
        setTextSize(TypedValue.COMPLEX_UNIT_PX, size)
    }

    protected fun updatePriceSubtitle() {
        // The tabs take the title's place, and the info menu tells the price
        if (amountView.titleTabs != null) return
        setNavSubtitle(
            "${LocaleController.getString("Price")} " +
                wrapLtrInRtl(model.markPrice.toPriceString(model.sizeDecimals))
        )
    }

    protected fun onInputChanged() {
        cancelReview()
        refusalPause.reset()
        amountView.render()
        scheduleEstimate()
    }

    protected fun onFundingSelected() {
        cancelReview()
        refusalPause.reset()
        amountView.render()
        refreshSelectedFunding()
    }

    protected open fun refreshSelectedFunding() = refreshFunding()

    /**
     * Pay With, in the shared token picker as on iOS: the Futures balance first, then the wallet's
     * tokens Futures accepts, those it holds none of below the others
     */
    protected fun presentFundingPicker() {
        val usdc = TokenStore.getToken(PERPS_PAYMENT_TOKEN_ID)
        val futuresBalance = usdc?.takeIf {
            model.hyperliquidBalance != null || model.isFundedFromBalance
        }?.let { token ->
            TokenSelectorVC.ExternalBalance(
                LocaleController.getString("Futures"),
                token,
                (model.hyperliquidBalance ?: BigDecimal.ZERO)
                    .movePointRight(token.decimals).toBigInteger()
            ) {
                model.selectFunding(true)
                onFundingSelected()
            }
        }
        presentFuturesTokenPicker(
            model.depositAssets.withoutEmptyRoutes(displayedAccount.accountId),
            futuresBalance
        ) { _, deposit ->
            if (deposit == null) model.selectFunding(false) else model.selectDeposit(deposit)
            onFundingSelected()
        }
    }

    // The backend limits how often a swap is quoted, so a routed quote stays between its own refreshes
    private val isRouteQuoteFresh: Boolean
        get() = model.isPaidThroughRoute && !model.isEstimating &&
            SystemClock.elapsedRealtime() - estimatedAt < ROUTE_REFRESH_INTERVAL_MS

    /** A refusal stays until the next answer, so what the form hears of meanwhile makes no other draft of the same order. */
    protected val keepsRefusal: Boolean
        get() = refusalPause.isActive ||
            (refusalPause.isAfterRefusal && estimateJob?.isActive == true)

    /** An amount in coins keeps the price of its answer until the next one, as another price is another draft to quote. */
    protected val holdsCoinPrice: Boolean
        get() = model.isCoinAmount && (
            keepsRefusal ||
                (model.isPaidThroughRoute && (estimateJob?.isActive == true || isRouteQuoteFresh))
            )

    // Re-quotes on each refresh while shown, as iOS does
    protected fun refreshEstimate() {
        if (model.isPreparingReview || isDisappeared || isEstimateRefreshSuspended) return
        if (isRouteQuoteFresh || refusalPause.isActive) return
        if (estimateJob?.isActive == true) {
            hasPendingEstimateRefresh = true
        } else if (model.isPaidThroughRoute) {
            refreshRoute()
        } else {
            scheduleEstimate()
        }
    }

    /** Asks at once, in place of a quote under way, for one of the position as it has become */
    protected fun restartEstimate() {
        if (model.isPreparingReview || isDisappeared || isEstimateRefreshSuspended) return
        scheduleEstimate()
    }

    // The token of a route takes its current price before each refresh, as the quote is for what the dollars buy of it
    private fun refreshRoute() {
        if (routeJob?.isActive == true) return
        val accountId = displayedAccount.accountId ?: return
        routeJob = scope.launch {
            if (!routePrice.refresh({ loadDepositAssets(accountId) }, model::setDepositAssets)) {
                delay(BOOK_RETRY_MS)
                routeJob = null
                refreshEstimate()
                return@launch
            }
            estimatedAt = SystemClock.elapsedRealtime()
            amountView.render()
            scheduleEstimate()
        }
    }

    /** Checks again an estimate that waits for funds */
    protected fun refreshHeldEstimate() {
        if (model.requotesOnBalance) {
            scheduleEstimate()
        } else {
            // What the wallet lacks for a routed quote is told from its balance, without another quote
            amountView.render()
            if (model.isHeldByFunds) refreshEstimate()
        }
    }

    /** Opens the funding action and checks funding again when it closes. */
    protected fun presentFundsAction(tokenId: String, action: FuturesFundsHint.Action) {
        if (isEstimateRefreshSuspended) return
        val window = window ?: return
        val fundingVC = if (action == FuturesFundsHint.Action.RECEIVE) {
            if (AccountStore.activeAccountId != displayedAccount.accountId) return
            WalletContextManager.delegate?.get()
                ?.getReceiveVC(
                    MBlockchain.arbitrum.name,
                    tokenId,
                    isAccountSwitchable = false
                ) as? WViewController
                ?: return
        } else {
            if (AccountStore.accountById(displayedAccount.accountId)?.supportsSwap != true) {
                showAlert(
                    null,
                    LocaleController.getString("Swap is not supported on this account.")
                )
                return
            }
            val token = TokenStore.getToken(tokenId) ?: return
            val buyUsdc = model.fundsHint?.buyUsdc?.takeIf { tokenId == PERPS_PAYMENT_TOKEN_ID }
            TokenTradeVC(
                context,
                MApiSwapAsset.from(token),
                TokenTradeDirection.BUY,
                buyUsdc
            ).apply {
                displayedAccount = this@FuturesAmountVC.displayedAccount
                isAccountSwitchable = false
            }
        }
        val navVC = object : WNavigationController(window, PresentationConfig.PreferredFullScreen) {
            override val centeredWindowMinHeight: Int?
                get() = if (fundingVC is TokenTradeVC) {
                    TokenTradeVC.centeredWindowMinHeight
                } else {
                    super.centeredWindowMinHeight
                }

            override fun onDestroy() {
                super.onDestroy()
                isEstimateRefreshSuspended = false
                hasPendingFundingCheck = false
                refreshFunding()
            }
        }
        navVC.setRoot(fundingVC)
        cancelEstimate()
        isEstimateRefreshSuspended = true
        window.present(navVC)
    }

    // Balance updates check funding only while nothing covers the screen
    protected fun onBalanceChanged() {
        val isOnTop = navigationController?.viewControllers?.lastOrNull() === this &&
            window?.navigationControllers?.lastOrNull { !it.isDismissed } === navigationController
        if (isOnTop) {
            refreshBlockedFunding()
        } else {
            hasPendingFundingCheck = true
            amountView.render()
        }
    }

    protected fun onTokensChanged() {
        if (displayedRate != FuturesCurrency.rate) {
            onBaseCurrencyChanged()
        } else if (model.fundsHint != null || model.quoteError != null ||
            model.paymentFee?.isInsufficient == true
        ) {
            // The notice's action appears once its token loads
            amountView.render()
        }
    }

    // The quote is still in dollars, only the field and the displayed price change
    protected fun onBaseCurrencyChanged() {
        displayedRate = FuturesCurrency.rate
        model.updateBaseCurrency()
        updatePriceSubtitle()
        amountView.render()
    }

    protected fun estimate(isDebounced: Boolean = true, load: suspend () -> FuturesQuoteResult) {
        cancelEstimate()
        hasPendingEstimateRefresh = false
        if (model.isPaidThroughRoute && routePrice.isOutdated) {
            refreshRoute()
            return
        }
        estimateJob = scope.launch {
            if (isDebounced) delay(ESTIMATE_DEBOUNCE_MS)
            val result = load()
            estimatedAt = SystemClock.elapsedRealtime()
            // The providers' limit holds back swaps alone, and an order paid in USDC needs none
            if (model.isPaidBySwap) {
                refusalPause.follow(result, isShown = !model.isEstimating)
            } else {
                refusalPause.reset()
            }
            amountView.render()
            if (hasPendingEstimateRefresh) {
                hasPendingEstimateRefresh = false
                estimateJob = null
                refreshEstimate()
            } else {
                scheduleBookRetry()
            }
        }
    }

    // A price event normally arrives first. Retry if the stream missed it while reconnecting.
    private fun scheduleBookRetry() {
        if (model.currentResult?.needsBook != true || isDisappeared) return
        bookRetryJob = scope.launch {
            delay(if (model.isPaidThroughRoute) ROUTE_REFRESH_INTERVAL_MS else BOOK_RETRY_MS)
            if (view.hasWindowFocus() && model.currentResult?.needsBook == true) refreshEstimate()
        }
    }

    protected fun cancelEstimate() {
        bookRetryJob?.cancel()
        routeJob?.cancel()
        estimateJob?.cancel()
    }

    protected fun openReview() {
        val accountId = displayedAccount.accountId ?: return
        if (!model.canReview || reviewJob?.isActive == true) return
        val request = reviewRequest()
        cancelEstimate()
        model.isPreparingReview = true
        amountView.render()
        reviewJob = scope.launch {
            // The price read for a route stays out of the form, whose own estimate it would restart
            val (draft, result) = try {
                if (model.isPaidThroughRoute) {
                    prepareRoutedQuote(accountId, request.draft)
                } else {
                    request.draft to prepareFuturesQuote(accountId, request.draft)
                }
            } finally {
                model.isPreparingReview = false
            }
            val quote = result.quote
            val refusal = quote?.let { ConfigStore.perpsRegionAccess.tradeRefusalCode(it.kind) }

            // An answer for the position as it was leaves the form without a quote
            fun tellForm(answer: FuturesQuoteResult) {
                request.onResult(answer)
                if (!model.isEstimating) return
                refusalPause.reset()
                refreshEstimate()
            }
            if (quote == null || FuturesPositionChange.of(quote) == null) {
                tellForm(result)
                scheduleBookRetry()
            } else if (refusal != null) {
                tellForm(FuturesQuoteResult(null, refusal))
            } else if (quote.routeShortfall(accountId) != null) {
                // The form tells what is missing
                tellForm(result)
            } else {
                if (request.draft.isCheckedByForm(quote)) {
                    tellForm(result)
                    if (!model.canReview) {
                        amountView.render()
                        return@launch
                    }
                }
                push(
                    FuturesModifyReviewVC(
                        context,
                        accountId,
                        reviewedPosition,
                        displayName,
                        quote,
                        draft
                    )
                )
            }
            amountView.render()
        }
    }

    private fun cancelReview() {
        reviewJob?.cancel()
        model.isPreparingReview = false
    }

    protected fun menuItem(titleKey: String, value: String?) = WMenuPopup.Item(
        WMenuPopup.Item.Config.Item(
            icon = null,
            title = LocaleController.getString(titleKey),
            subtitle = value ?: "—"
        )
    )

    private fun presentInfoMenu() {
        val explanation = explanationView()
        explanation.measure(
            View.MeasureSpec.makeMeasureSpec(INFO_MENU_WIDTH.dp, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
        )
        val items = menuItems() + WMenuPopup.Item(
            WMenuPopup.Item.Config.CustomView(explanation, explanation.measuredHeight)
        )
        WMenuPopup.present(
            infoButton,
            items,
            popupWidth = INFO_MENU_WIDTH.dp,
            positioning = WMenuPopup.Positioning.ALIGNED,
            windowBackgroundStyle = WMenuPopup.BackgroundStyle.Cutout.fromView(
                infoButton,
                roundRadius = infoButton.height / 2f
            ),
            backdropStyle = WMenuPopup.BackdropStyle.Transparent
        )
    }

    private fun explanationView() = FrameLayout(context).apply {
        addView(
            WLabel(context).apply {
                setStyle(15f)
                setTextColor(WColor.SecondaryText.color)
                text = SpannableStringBuilder().apply {
                    explanationKeys.forEachIndexed { index, key ->
                        if (index > 0) append("\n\n")
                        append(futuresExplanation(key))
                    }
                }
                setPadding(20.dp, 12.dp, 20.dp, 16.dp)
            },
            FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
        )
    }

    private companion object {
        const val ESTIMATE_DEBOUNCE_MS = 300L
        const val BOOK_RETRY_MS = 10_000L
        const val ROUTE_REFRESH_INTERVAL_MS = 30_000L
        const val INFO_MENU_WIDTH = 260
        const val MIN_TITLE_SIZE_SP = 14f
    }
}

internal fun WViewController.presentFuturesTokenPicker(
    assets: List<MApiPerpsDepositAsset>,
    futuresBalance: TokenSelectorVC.ExternalBalance? = null,
    onSelect: (MToken, MApiPerpsDepositAsset?) -> Unit
) {
    val usdc = TokenStore.getToken(PERPS_PAYMENT_TOKEN_ID)
    val deposits = assets.filterNot { it.isArbitrumUsdc() }
        .mapNotNull { asset -> asset.walletToken()?.let { it.tokenId to asset } }
        .toMap()
    val tokens = (listOfNotNull(usdc) + assets.mapNotNull { it.walletToken() })
        .distinctBy { it.tokenId }
    if (tokens.size + listOfNotNull(futuresBalance).size < 2) return
    val picker = TokenSelectorVC(
        context,
        LocaleController.getString("Pay With"),
        tokens,
        showMyAssets = true,
        showChain = true,
        showsAssetCategories = true,
        showOnlyMyAssets = true,
        externalBalances = listOfNotNull(futuresBalance),
        listsEmptyAssets = true
    )
    picker.setOnAssetSelectListener { selected ->
        tokens.firstOrNull {
            it.tokenId == selected.tokenId
        }?.let { onSelect(it, deposits[it.tokenId]) }
    }
    presentInNavigation(picker)
}
