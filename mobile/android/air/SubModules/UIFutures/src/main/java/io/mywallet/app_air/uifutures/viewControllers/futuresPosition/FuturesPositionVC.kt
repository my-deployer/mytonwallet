package io.mywallet.app_air.uifutures.viewControllers.futuresPosition

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.core.animation.doOnEnd
import androidx.core.graphics.ColorUtils
import androidx.core.view.isGone
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.icons.R
import io.mywallet.app_air.uiassets.viewControllers.token.cells.TokenChartCell
import io.mywallet.app_air.uicomponents.AnimationConstants
import io.mywallet.app_air.uicomponents.base.IBottomBarHost
import io.mywallet.app_air.uicomponents.base.ITabsVC
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WRecyclerViewAdapter
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.base.showAlert
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingDp
import io.mywallet.app_air.uicomponents.extensions.setPaddingLocalized
import io.mywallet.app_air.uicomponents.helpers.CubicBezierInterpolator
import io.mywallet.app_air.uicomponents.helpers.SelectiveItemAnimator
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.search.ScreenSearch
import io.mywallet.app_air.uicomponents.widgets.WButton
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WRecyclerView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uifutures.FuturesScreen
import io.mywallet.app_air.uifutures.FuturesWalletPickerVC
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.FuturesActivityRowCell
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.FuturesOperationStatusCell
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.FuturesTransferBannerCell
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.FuturesWalletBannerView
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.pendingDepositAmount
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.FuturesOnboarding
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.FuturesWalletRestriction
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesActivityEntry
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.presentFuturesActivity
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.FuturesOrderPrefill
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesEditPositionVC
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesEditPositionView
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesModifyReviewVC
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesPositionChange
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.balance
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.findFunds
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.futuresErrorText
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.loadDepositAssets
import io.mywallet.app_air.uifutures.viewControllers.futuresOpen.FuturesOpenPositionVC
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.FuturesOperationActions
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.FuturesOrderFeedback
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.isFeedbackFailure
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.isShownElsewhere
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.presentFuturesOperation
import io.mywallet.app_air.uifutures.viewControllers.futuresOperation.showFuturesOperationAlert
import io.mywallet.app_air.uifutures.viewControllers.futuresPosition.cells.FuturesLiquidationNoticeCell
import io.mywallet.app_air.uifutures.viewControllers.futuresPosition.cells.FuturesMarketOnboardingCell
import io.mywallet.app_air.uifutures.viewControllers.futuresPosition.cells.FuturesPositionDetailsCell
import io.mywallet.app_air.uifutures.viewControllers.futuresPosition.cells.FuturesPositionHeaderCell
import io.mywallet.app_air.uifutures.viewControllers.futuresPosition.cells.FuturesPositionInfoCell
import io.mywallet.app_air.uifutures.viewControllers.futuresRoute.retryRefusal
import io.mywallet.app_air.uifutures.viewControllers.futuresRoute.tellsPositions
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayAdapter
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayData
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationsPresentation
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationsRouter
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationsSectionCell
import io.mywallet.app_air.uiswap.screens.swap.views.SwapHintView
import io.mywallet.app_air.walletbasecontext.DEBUG_MODE
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.getDrawableCompat
import io.mywallet.app_air.walletbasecontext.utils.isSameDayAs
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.utils.IndexPath
import io.mywallet.app_air.walletcontext.utils.VerticalImageSpan
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.moshi.MApiFuturesRouteOrder
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDepositAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN_REMOVAL
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_REDUCE
import io.mywallet.app_air.walletcore.moshi.isPerpsMarginChange
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.ExploreHistoryStore
import io.mywallet.app_air.walletcore.stores.PerpsDemo
import io.mywallet.app_air.walletcore.stores.PerpsStore
import java.lang.ref.WeakReference
import java.util.Date
import kotlin.math.abs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

@SuppressLint("ViewConstructor")
class FuturesPositionVC(context: Context, val coin: String) :
    WViewController(context),
    FuturesScreen,
    IBottomBarHost,
    WRecyclerViewAdapter.WRecyclerViewDataSource,
    FuturesPositionVM.Delegate {
    @Suppress("PropertyName")
    override val TAG = "FuturesPosition"

    override val shouldDisplayBottomBar = true

    override val additionalBottomGradientHeight: Int
        get() = actionAreaHeight + BUTTONS_BOTTOM_MARGIN.dp

    // The buttons, or the wallet's banner in their place, as on iOS
    override val bottomBarTop: Int
        get() = (navigationController?.getSystemBars()?.bottom ?: 0) +
            additionalBottomGradientHeight

    private val actionAreaHeight: Int
        get() = when {
            !walletBanner.isGone -> walletBanner.height

            // Holds the notice too; zero until its first layout
            else -> buttonsView.height.takeIf { it > 0 } ?: BUTTON_HEIGHT.dp
        }

    private var marketAccount =
        DisplayedAccount(AccountStore.activeAccountId, AccountStore.isPushedTemporary)
    private var addWalletNavigation: WNavigationController? = null

    private val accountActivatedByAddWallet: String?
        get() = AccountStore.activeAccountId?.takeIf {
            addWalletNavigation != null && !AccountStore.isPushedTemporary &&
                it != marketAccount.accountId
        }

    // The tabs consult this during AccountChanged, before the Add Wallet sheet closes.
    override val displayedAccount: DisplayedAccount
        get() = accountActivatedByAddWallet?.let { DisplayedAccount(it, isPushedTemporary = false) }
            ?: marketAccount

    private val positionVM = FuturesPositionVM(coin, marketAccount.accountId, this)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var operationActions: FuturesOperationActions? = null
    private var isSwitchingTradingWallet = false

    private val walletRestriction: FuturesWalletRestriction?
        get() = FuturesWalletRestriction.forAccount(AccountStore.accountById(positionVM.accountId))

    private val symbolLabel = WLabel(context).apply {
        setStyle(20f, WFont.Medium)
        setSingleLine()
        ellipsize = TextUtils.TruncateAt.END
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    private val leverageLabel = WLabel(context).apply {
        setStyle(14f, WFont.Medium)
        setSingleLine()
        setPaddingDp(8, 0, 8, 0)
        gravity = Gravity.CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    private val positionTitleView = LinearLayout(context).apply {
        id = View.generateViewId()
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        isBaselineAligned = false
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
        addView(symbolLabel, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, 1f))
        addView(
            leverageLabel,
            LinearLayout.LayoutParams(WRAP_CONTENT, 24.dp).apply { marginStart = 6.dp }
        )
    }

    private val rvAdapter = WRecyclerViewAdapter(
        WeakReference(this),
        arrayOf(
            HEADER_CELL,
            OPERATIONS_CELL,
            ADDING_BANNER_CELL,
            ENDED_ORDER_CELL,
            LIQUIDATION_CELL,
            DETAILS_CELL,
            CHART_CELL,
            INFO_CELL,
            ACTIVITY_ROW_CELL,
            ONBOARDING_CELL
        )
    ).apply {
        setHasStableIds(true)
    }

    private val scrollListener = object : RecyclerView.OnScrollListener() {
        override fun onScrolled(recyclerView: RecyclerView, dx: Int, dy: Int) {
            if (dy != 0) updateBlurViews(recyclerView)
        }
    }

    private val recyclerView by lazy {
        WRecyclerView(this).apply {
            adapter = rvAdapter
            layoutManager = LinearLayoutManager(context)
            itemAnimator = SelectiveItemAnimator().apply {
                setAll(WGlobalStorage.getAreAnimationsActive())
                // The position's hero and details fade in as the market's rows make way for them
                addsWithMoves = true
            }
            clipToPadding = false
            addOnScrollListener(scrollListener)
        }
    }

    private var chartCell: TokenChartCell? = null
    private var infoCell: FuturesPositionInfoCell? = null
    private var displayedItems: List<Item> = emptyList()

    // The trades the card of Activity lists, and the row of the list its first trade takes
    private var displayedActivities: List<FuturesActivityEntry> = emptyList()
    private var firstActivityRow = -1
    private var shownMarketMode: Boolean? = null
    private var modeAnimator: ValueAnimator? = null

    private val editButton = WButton(context).apply {
        id = io.mywallet.app_air.uifutures.R.id.futures_market_long
        type = WButton.Type.SECONDARY_WITH_BACKGROUND
        text = LocaleController.getString("Edit Position")
        setOnClickListener {
            if (positionVM.position ==
                null
            ) {
                if (ensureTradingWallet { openNewPosition(MApiPerpsSide.LONG) }) {
                    openNewPosition(MApiPerpsSide.LONG)
                }
            } else if (ensureTradingWallet()) {
                openEditPosition()
            }
        }
    }

    private val closeButton = WButton(context).apply {
        id = io.mywallet.app_air.uifutures.R.id.futures_market_short
        type = WButton.Type.PRIMARY
        text = LocaleController.getString("Close Position")
        setOnClickListener {
            if (positionVM.position ==
                null
            ) {
                if (ensureTradingWallet { openNewPosition(MApiPerpsSide.SHORT) }) {
                    openNewPosition(MApiPerpsSide.SHORT)
                }
            } else if (ensureTradingWallet()) {
                openClosePosition()
            }
        }
    }

    // Disabled by the region, a button shows a lock, and a tap on it explains the limit
    private var isEditLocked = false
    private var isCloseLocked = false

    // A disabled button takes no taps, so these cover the locked ones
    private val editLockTapView = lockTapView(
        io.mywallet.app_air.uifutures.R.id.futures_market_long_lock
    ) { editButton }
    private val closeLockTapView = lockTapView(
        io.mywallet.app_air.uifutures.R.id.futures_market_short_lock
    ) { closeButton }

    private val lockTip = FuturesLockTipView(context)

    // Hides the tip on the first touch anywhere and lets the touch through, so a scroll starts
    @SuppressLint("ClickableViewAccessibility")
    private val lockTipDismissView = View(context).apply {
        id = View.generateViewId()
        isGone = true
        setOnTouchListener { _, event ->
            if (event.actionMasked == MotionEvent.ACTION_DOWN) hideLockTip()
            false
        }
    }

    private val noticeHint = SwapHintView(context, topPadding = 10) {}

    // Pads the hint off the buttons, so the gap goes with it when it hides
    private val noticeView = FrameLayout(context).apply {
        id = View.generateViewId()
        setPadding(0, 0, 0, NOTICE_BOTTOM_PADDING.dp)
        addView(noticeHint, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        isGone = true
    }

    private val buttonsView = WView(context).apply {
        addView(noticeView, ViewGroup.LayoutParams(0, WRAP_CONTENT))
        addView(editButton, ViewGroup.LayoutParams(0, WRAP_CONTENT))
        addView(closeButton, ViewGroup.LayoutParams(0, WRAP_CONTENT))
        addView(editLockTapView, ViewGroup.LayoutParams(0, 0))
        addView(closeLockTapView, ViewGroup.LayoutParams(0, 0))
        setConstraints {
            edgeToEdge(editLockTapView, editButton)
            edgeToEdge(closeLockTapView, closeButton)
            toTop(noticeView)
            toCenterX(noticeView)
            topToBottom(editButton, noticeView)
            toBottom(editButton)
            toStart(editButton)
            endToStart(editButton, closeButton, BUTTONS_SPACING / 2f)
            topToBottom(closeButton, noticeView)
            toBottom(closeButton)
            startToEnd(closeButton, editButton, BUTTONS_SPACING / 2f)
            toEnd(closeButton)
        }
        // The notice wraps by its text and by the width, which rotation and the mode change
        addOnLayoutChangeListener { _, _, top, _, bottom, _, oldTop, _, oldBottom ->
            if (!isGone && bottom - top != oldBottom - oldTop) {
                insetsUpdated()
            }
        }
    }

    private val walletBanner = FuturesWalletBannerView(context) { chooseTradingWallet() }.apply {
        isGone = true
        addOnLayoutChangeListener { _, _, top, _, bottom, _, oldTop, _, oldBottom ->
            if (!isGone && bottom - top != oldBottom - oldTop) {
                insetsUpdated()
            }
        }
    }

    // The app's search, folded into a circle before Long and Short, as the token screen's before Buy and Sell
    private val search = ScreenSearch(
        this,
        io.mywallet.app_air.uifutures.R.id.futures_market_search,
        isShown = false,
        look = ScreenSearch.Look(
            heightDp = BUTTON_HEIGHT,
            bottomMarginDp = BUTTONS_BOTTOM_MARGIN,
            // Where Long and Short's row starts and ends in the market
            sideMarginDp = { BUTTONS_HORIZONTAL_MARGIN + SIDE_BUTTONS_EXTRA_INSET }
        ),
        // Long and Short give way to the field as it grows over them, with the views over their locks, which TalkBack
        // reads until they are fully transparent
        onUnfolded = { progress ->
            val buttonsAlpha = (1f - progress * 2f).coerceAtLeast(0f)
            editButton.alpha = buttonsAlpha
            closeButton.alpha = buttonsAlpha
            editLockTapView.alpha = buttonsAlpha
            closeLockTapView.alpha = buttonsAlpha
        }
    )

    // Whether the buttons read Long and Short, which the search goes before
    private var areMarketButtonsShown = false

    override fun didSetupViews() {
        super.didSetupViews()
        buttonsView.bringToFront()
        walletBanner.bringToFront()
        lockTipDismissView.bringToFront()
        lockTip.bringToFront()
    }

    override fun setupViews() {
        super.setupViews()
        setupNavBar(true)
        view.addView(recyclerView, ViewGroup.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        view.addView(buttonsView, ViewGroup.LayoutParams(0, WRAP_CONTENT))
        view.addView(walletBanner, ViewGroup.LayoutParams(0, WRAP_CONTENT))
        view.addView(lockTipDismissView, ViewGroup.LayoutParams(0, 0))
        view.addView(lockTip, ViewGroup.LayoutParams(0, WRAP_CONTENT))
        search.setupViews()
        view.setConstraints {
            allEdges(recyclerView)
            allEdges(lockTipDismissView)
            startToStart(lockTip, buttonsView)
            endToEnd(lockTip, buttonsView)
            bottomToTop(lockTip, buttonsView, LOCK_TIP_SPACING)
        }
        positionVM.start()
        updateTitle()
        insetsUpdated()
        updateTheme()
    }

    override fun viewWillAppear() {
        super.viewWillAppear()
        search.searchResume.onShown()
        positionVM.refresh()
        positionVM.startPolling()
    }

    override fun viewDidAppear() {
        super.viewDidAppear()
        val accountId = marketAccount.accountId ?: return
        val market = PerpsStore.assetsByCoin[coin] ?: return
        ExploreHistoryStore.saveFuturesMarketVisit(accountId, market.id)
    }

    override fun viewWillDisappear() {
        search.searchResume.onHidden()
        super.viewWillDisappear()
        positionVM.stopPolling()
        hideLockTip()
    }

    override fun viewDidEnterForeground() {
        val addWallet = addWalletNavigation
        if (addWallet != null && window?.navigationControllers?.contains(addWallet) != true) {
            val accountId = accountActivatedByAddWallet
            addWalletNavigation = null
            accountId?.let(::bindTradingWallet)
        }
        super.viewDidEnterForeground()
        search.searchResume.onShown()
    }

    override fun updateTheme() {
        super.updateTheme()
        view.setBackgroundColor(WColor.SecondaryBackground.color)
        rvAdapter.updateTheme()
        walletBanner.updateTheme()
        lockTip.updateTheme()
        search.updateTheme()
        // The lock takes the color of the button's text
        if (shownMarketMode != null && modeAnimator == null) updateButtons()
        // Solid, as the notice floats over the scrolling content
        noticeHint.setBackgroundColor(
            ColorUtils.blendARGB(WColor.Background.color, WColor.Orange.color, NOTICE_TINT),
            12f.dp,
            true
        )
        updateTitle()
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        val bottomInset = navigationController?.getSystemBars()?.bottom ?: 0
        val startInset = additionalTabletPadding + systemBarStartInset
        view.setConstraints {
            toStartPx(buttonsView, BUTTONS_HORIZONTAL_MARGIN.dp + startInset)
            toEndPx(buttonsView, BUTTONS_HORIZONTAL_MARGIN.dp + systemBarEndInset)
            toBottomPx(buttonsView, bottomInset + BUTTONS_BOTTOM_MARGIN.dp)
            toBottomPx(walletBanner, bottomInset + BUTTONS_BOTTOM_MARGIN.dp)
            toStartPx(walletBanner, ViewConstants.HORIZONTAL_PADDINGS.dp + startInset)
            toEndPx(walletBanner, ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarEndInset)
        }
        recyclerView.setPaddingLocalized(
            startInset,
            navigationBar?.calculatedMinHeight ?: 0,
            systemBarEndInset,
            bottomInset + 2 * BUTTONS_BOTTOM_MARGIN.dp + actionAreaHeight
        )
        // Above the navigation bar, so the search's results, which open under the field, cover the whole screen
        search.insetsUpdated()
        lockTipDismissView.bringToFront()
        lockTip.bringToFront()
    }

    override fun onSizeChanged(w: Int, h: Int, oldW: Int, oldH: Int) {
        super.onSizeChanged(w, h, oldW, oldH)
        search.onSizeChanged(w, oldW)
    }

    override fun scrollToTop() {
        recyclerView.smoothScrollToPosition(0)
    }

    override fun onBackPressed(): Boolean = search.onBackPressed() && super.onBackPressed()

    override fun onDestroy() {
        search.onDestroy()
        retryHandler.removeCallbacksAndMessages(null)
        scope.cancel()
        positionVM.onDestroy()
        modeAnimator?.cancel()
        chartCell?.onDestroy()
        infoCell?.onDestroy()
        recyclerView.removeOnScrollListener(scrollListener)
        recyclerView.adapter = null
        recyclerView.layoutManager = null
        super.onDestroy()
    }

    /** The search goes before Long and Short; a position's buttons and the wallet's banner take the whole row. */
    private fun updateSearchVisibility() {
        if (!search.isAvailable) return
        val isShown = areMarketButtonsShown && buttonsView.visibility == View.VISIBLE
        if (search.isShown == isShown) return
        search.isShown = isShown
        buttonsView.setConstraints {
            toStartPx(editButton, if (isShown) BUTTON_HEIGHT.dp + BUTTONS_SPACING.toInt().dp else 0)
        }
    }

    override fun positionUpdated() {
        updateTitle()
        updateMode()
        updateAvailability()
        chartCell?.title = chartTitle
        reloadRows()
    }

    // An order that stopped, made again here once this screen has come in and settled, and when to stop waiting
    private var pendingRetry: MApiOperation.Order? = null
    private var routeRetry: Job? = null
    private var onRetryPresented: (() -> Unit)? = null
    private var retryDeadline = 0L
    private val retryHandler = Handler(Looper.getMainLooper())

    /**
     * Makes an order that stopped again from here: its form over this screen, filled in with what it asked for, or the
     * review of the close for a close. The form comes once this screen is on top, settled, with nothing over it and its
     * data in, however long its push takes, for up to 2 s. [onPresented] runs once it has come up.
     */
    fun retryOrder(order: MApiOperation.Order, onPresented: () -> Unit = {}) {
        pendingRetry = order
        onRetryPresented = onPresented
        retryDeadline = SystemClock.uptimeMillis() + RETRY_WAIT_MS
        retryHandler.removeCallbacksAndMessages(null)
        retryHandler.postDelayed(::pollPendingRetry, RETRY_POLL_MS)
    }

    /**
     * Opens the form of a routed order that stopped, once the positions are read again and both the catalogue and the
     * wallet have [depositTokenId], which holds its funds, or paying from the Futures balance with none. Until then no
     * form comes up, as another source would pay in it. [onUnavailable] tells why none did, by a localization key.
     */
    internal fun retryRouteOrder(
        order: MApiFuturesRouteOrder.Order,
        depositTokenId: String?,
        onUnavailable: (String) -> Unit,
        onPresented: () -> Unit
    ) {
        routeRetry?.cancel()
        routeRetry = scope.launch {
            val accountId = displayedAccount.accountId ?: return@launch
            withTimeoutOrNull(RETRY_WAIT_MS) {
                while (!isTopAndSettled) delay(RETRY_POLL_MS)
            } ?: return@launch
            // The user may leave the market meanwhile, which drops the retry
            fun stop(key: String) {
                if (isTopAndSettled) onUnavailable(key)
            }
            val deposit = depositTokenId?.let { tokenId ->
                withTimeoutOrNull(ROUTE_RETRY_WAIT_MS) { awaitFunds(accountId, tokenId) }
            }
            // After the funds, as the position may change while they load
            val snapshot = withTimeoutOrNull(ROUTE_RETRY_WAIT_MS) { PerpsStore.readSnapshotAnew() }
            if (!snapshot.tellsPositions || (depositTokenId != null && deposit == null)) {
                stop("PerpsUnavailable")
                return@launch
            }
            fun readPosition() = PerpsStore.snapshotFor(accountId)?.openPositions
                ?.firstOrNull { it.assetId == order.assetId }
            val isReady = withTimeoutOrNull(ROUTE_RETRY_WAIT_MS) {
                while (!canPresentRetry(readPosition()?.side)) delay(RETRY_POLL_MS)
            } != null
            val isSameAccount = displayedAccount.accountId == accountId &&
                AccountStore.activeAccountId == accountId
            val position = readPosition()
            val refusal = order.retryRefusal(position, positionVM.asset)
                ?: "PerpsUnavailable".takeUnless { isReady && isSameAccount }
            if (refusal != null) {
                stop(refusal)
                return@launch
            }
            val prefill = FuturesOrderPrefill(
                margin = if (position == null) 0.0 else null,
                leverage = order.leverage,
                depositTokenId = null,
                isFromBalance = deposit == null,
                deposit = deposit
            )
            val isPresented = if (position != null) {
                openEditPosition(prefill)
            } else {
                openNewPosition(order.side, prefill)
            }
            if (isPresented) onPresented()
        }
    }

    // The balances of a chain load on their own, after those of the others
    private suspend fun awaitFunds(accountId: String, tokenId: String): MApiPerpsDepositAsset {
        while (true) {
            loadDepositAssets(accountId)
                ?.findFunds(tokenId) { it.balance(accountId) }
                ?.let { return it }
            delay(FUNDS_POLL_MS)
        }
    }

    private fun canPresentRetry(side: MApiPerpsSide?): Boolean {
        val position = positionVM.position
        if (!isTopAndSettled || position?.side != side) return false
        if (position != null) return position.asset != null && position.markPrice != null
        return positionVM.asset?.context?.markPx != null
    }

    private val isTopAndSettled: Boolean
        get() = isViewConfigured && !isDisappeared && isOnTop() && window?.isAnimating != true &&
            navigationController?.isTransitioning != true

    private fun pollPendingRetry() {
        if (pendingRetry == null || runPendingRetry()) return
        if (SystemClock.uptimeMillis() >= retryDeadline) {
            // Nothing came up in the order's place, so its banner stays
            pendingRetry = null
            onRetryPresented = null
            return
        }
        retryHandler.postDelayed(::pollPendingRetry, RETRY_POLL_MS)
    }

    // Whether the retry has run, or been dropped as nothing can be made of it here
    private fun runPendingRetry(): Boolean {
        val order = pendingRetry ?: return true
        if (!isViewConfigured || isDisappeared || !isOnTop()) return false
        if (window?.isAnimating == true ||
            navigationController?.isTransitioning == true
        ) {
            return false
        }
        // Whether there is a position is known once the account's positions are read
        if (PerpsStore.snapshotFor(displayedAccount.accountId) == null) return false
        val position = positionVM.position
        // A reduce records what should reach the wallet as its amount. An order of an older version keeps the margin it
        // took out as its requested withdrawal.
        val reduced = order.reducedCollateral ?: order.withdrawalRequestedAmount
        val amount = (if (order.kind == PERPS_QUOTE_REDUCE) reduced else null)
            ?.toDoubleOrNull() ?: order.amount.toDoubleOrNull() ?: 0.0
        when {
            isPerpsMarginChange(order.kind) -> {
                position ?: return false
                pendingRetry = null
                if (retryMargin(order)) retryPresented() else onRetryPresented = null
            }

            order.kind == PERPS_QUOTE_CLOSE -> {
                position ?: return false
                pendingRetry = null
                openClosePosition()
                retryPresented()
            }

            // An order to add to a position gone since, as one closed or liquidated, opens it again with what it was to
            // add
            (order.kind == PERPS_QUOTE_OPEN || order.kind == PERPS_QUOTE_INCREASE) &&
                position == null -> {
                if (positionVM.asset?.context?.markPx == null) return false
                pendingRetry = null
                // A sent deposit already paid the fees. Retry with the credited amount from the futures balance.
                val sent = order.deposit?.txHash != null
                val budget = if (sent) amount else order.spendBudget?.toDoubleOrNull() ?: amount
                openNewPosition(
                    order.side ?: MApiPerpsSide.LONG,
                    FuturesOrderPrefill(
                        budget,
                        order.leverage,
                        order.deposit?.tokenId.takeUnless { sent },
                        isFromBalance = sent
                    )
                )
                retryPresented()
            }

            position != null -> {
                if (position.asset == null || position.markPrice == null) return false
                pendingRetry = null
                // The form of a position takes the margin it should come to
                val target = if (order.kind == PERPS_QUOTE_REDUCE) {
                    (position.invested - amount).coerceAtLeast(0.0)
                } else {
                    position.invested + amount
                }
                openEditPosition(FuturesOrderPrefill(target, null, order.deposit?.tokenId))
                retryPresented()
            }

            else -> {
                pendingRetry = null
                onRetryPresented = null
            }
        }
        return true
    }

    private fun retryPresented() {
        onRetryPresented?.invoke()
        onRetryPresented = null
    }

    /** Moves between the market and the position layouts, like the token screen's balance mode. */
    private fun updateMode() {
        val marketMode = isMarketMode
        val previousMode = shownMarketMode
        if (previousMode == marketMode) return
        shownMarketMode = marketMode
        hideLockTip()
        modeAnimator?.cancel()
        val target = if (marketMode) 1f else 0f
        if (previousMode == null ||
            !view.isLaidOut ||
            !WGlobalStorage.getAreAnimationsActive()
        ) {
            updateButtons()
            chartCell?.iconProgress = target
            return
        }
        val startIconProgress = chartCell?.iconProgress ?: (1f - target)
        var areButtonsSwapped = false
        modeAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = AnimationConstants.QUICK_ANIMATION
            interpolator = CubicBezierInterpolator.EASE_BOTH
            addUpdateListener {
                val fraction = it.animatedValue as Float
                chartCell?.iconProgress =
                    startIconProgress + (target - startIconProgress) * fraction
                setButtonsAlpha(abs(1f - fraction * 2f))
                if (fraction >= 0.5f && !areButtonsSwapped) {
                    areButtonsSwapped = true
                    updateButtons()
                }
            }
            doOnEnd {
                if (modeAnimator === it) modeAnimator = null
                setButtonsAlpha(1f)
                if (!areButtonsSwapped) updateButtons()
                chartCell?.iconProgress = if (isMarketMode) 1f else 0f
            }
            start()
        }
    }

    /**
     * Inserts and removes rows individually so the list animates when the layout changes; rows that
     * stay are updated in place, as TokenVC updates its cells, so no change animation runs.
     */
    private fun reloadRows() {
        val oldRows = displayedItems
        val newRows = items
        displayedItems = newRows
        displayedActivities = newRows.mapNotNull { it.entry }
        firstActivityRow = newRows.indexOfFirst { it.entry != null }
        if (oldRows.isEmpty() || newRows.isEmpty() || !view.isLaidOut) {
            rvAdapter.reloadData()
            return
        }
        // A row inserted above the first one, such as a banner or the position's hero, would otherwise stay above the
        // viewport
        val isAtTop = isListAtTop()
        DiffUtil.calculateDiff(
            object : DiffUtil.Callback() {
                override fun getOldListSize() = oldRows.size
                override fun getNewListSize() = newRows.size
                override fun areItemsTheSame(oldPos: Int, newPos: Int) =
                    oldRows[oldPos].id == newRows[newPos].id

                override fun areContentsTheSame(oldPos: Int, newPos: Int) = true
            },
            false
        ).dispatchUpdatesTo(WRecyclerViewAdapter.OffsetUpdateCallback(rvAdapter, 0))
        if (isAtTop) recyclerView.scrollToPosition(0)
        rvAdapter.updateVisibleCells()
    }

    // By the first row's place rather than `canScrollVertically`, which skips a row with no height, such as the
    // banners' row without banners, and so takes a list at its top for one scrolled down
    private fun isListAtTop(): Boolean {
        val firstRow = recyclerView.layoutManager?.findViewByPosition(0) ?: return false
        return firstRow.top >= recyclerView.paddingTop
    }

    /** No position is open in this market, so the screen shows the market and offers to open one. */
    private val isMarketMode: Boolean
        get() = positionVM.position == null

    private val longTitle by lazy {
        iconTitle(R.drawable.ic_futures_long, "Long", WColor.TextOnTint.color)
    }
    private val shortTitle by lazy {
        iconTitle(R.drawable.ic_futures_short, "Short", WColor.TextOnTint.color)
    }

    // The colors of the disabled text of a primary and a secondary button
    private val lockedPrimaryTint get() = WColor.TextOnTint.color.colorWithAlpha(166)
    private val lockedSecondaryTint get() = WColor.Tint.color.colorWithAlpha(128)

    private val lockedLongTitle by lazy {
        iconTitle(R.drawable.ic_lock, "Long", lockedPrimaryTint)
    }
    private val lockedShortTitle by lazy {
        iconTitle(R.drawable.ic_lock, "Short", lockedPrimaryTint)
    }

    private fun iconTitle(icon: Int, title: String, tint: Int): CharSequence {
        val text = LocaleController.getString(title)
        val drawable = context.getDrawableCompat(icon)?.mutate() ?: return text
        drawable.setTint(tint)
        drawable.setBounds(0, 0, SIDE_ICON_SIZE.dp, SIDE_ICON_SIZE.dp)
        return SpannableStringBuilder()
            .append(
                " ",
                VerticalImageSpan(drawable, startPadding = 0, endPadding = 6.dp),
                Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
            )
            .append(text)
    }

    private fun setButtonsAlpha(alpha: Float) {
        buttonsView.alpha = alpha
        if (search.isAvailable) search.fieldView.alpha = alpha
    }

    private fun updateButtons() {
        areMarketButtonsShown = isMarketMode
        val sideInset = if (isMarketMode) SIDE_BUTTONS_EXTRA_INSET.dp else 0
        buttonsView.setPaddingRelative(sideInset, 0, sideInset, 0)
        if (isMarketMode) {
            editButton.type = WButton.Type.PRIMARY
            editButton.customTint = WColor.Buy.color
            editButton.text = if (isEditLocked) lockedLongTitle else longTitle
            closeButton.customTint = WColor.Sell.color
            closeButton.text = if (isCloseLocked) lockedShortTitle else shortTitle
        } else {
            editButton.type = WButton.Type.SECONDARY_WITH_BACKGROUND
            editButton.customTint = null
            editButton.text = if (isEditLocked) {
                iconTitle(R.drawable.ic_lock, "Edit Position", lockedSecondaryTint)
            } else {
                LocaleController.getString("Edit Position")
            }
            closeButton.customTint = null
            closeButton.text = if (isCloseLocked) {
                iconTitle(R.drawable.ic_lock, "Close Position", lockedPrimaryTint)
            } else {
                LocaleController.getString("Close Position")
            }
        }
        editLockTapView.isGone = !isEditLocked
        closeLockTapView.isGone = !isCloseLocked
        editLockTapView.contentDescription = editButton.text?.toString()?.trim()
        closeLockTapView.contentDescription = closeButton.text?.toString()?.trim()
        updateSearchVisibility()
    }

    private fun updateAvailability() {
        val restriction = walletRestriction
        val showsWalletBanner = isMarketMode && restriction != null && positionVM.asset != null
        val isAssetUnavailable = isMarketMode && !showsWalletBanner &&
            positionVM.asset?.isTradingUnavailable == true
        // No wallet can trade past the region's limit, so it applies whichever wallet is shown
        val region = ConfigStore.perpsRegionAccess
        val regionAllowsEdit = showsWalletBanner || region.allowsEntry
        val regionAllowsClose = showsWalletBanner ||
            if (isMarketMode) region.allowsEntry else region.allowsClose
        val notice = if (isAssetUnavailable) {
            LocaleController.getString(
                positionVM.asset?.tradingAvailability?.reason ?: "PerpsTradingUnavailable"
            )
        } else {
            null
        }
        val isEditLocked = !isAssetUnavailable && !regionAllowsEdit
        val isCloseLocked = !isAssetUnavailable && !regionAllowsClose
        if (isEditLocked != this.isEditLocked || isCloseLocked != this.isCloseLocked) {
            this.isEditLocked = isEditLocked
            this.isCloseLocked = isCloseLocked
            hideLockTip()
            if (shownMarketMode != null && modeAnimator == null) updateButtons()
        }
        val needsInsetsUpdate = walletBanner.isGone == showsWalletBanner
        if (restriction != null) walletBanner.configure(restriction.title, restriction.message)
        walletBanner.isGone = !showsWalletBanner
        buttonsView.visibility = when {
            showsWalletBanner -> View.GONE
            positionVM.asset == null -> View.INVISIBLE
            else -> View.VISIBLE
        }
        updateSearchVisibility()
        editButton.isEnabled =
            !isAssetUnavailable && regionAllowsEdit &&
            positionVM.position?.raw?.leverage?.type != "cross"
        closeButton.isEnabled = !isAssetUnavailable && regionAllowsClose
        if (notice != null) noticeHint.configure(title = "", message = notice, actionTitle = "")
        noticeView.isGone = notice == null
        if (needsInsetsUpdate) {
            insetsUpdated()
        }
    }

    private fun lockTapView(viewId: Int, button: () -> WButton) = View(context).apply {
        id = viewId
        isGone = true
        isClickable = true
        setOnClickListener { showLockTip(button()) }
    }

    private fun showLockTip(button: WButton) {
        val text = ConfigStore.perpsRegionAccess.refusalCode?.let(LocaleController::getString)
            ?: return
        lockTip.show(text, button)
        lockTipDismissView.isGone = false
    }

    private fun hideLockTip() {
        lockTip.hide()
        lockTipDismissView.isGone = true
    }

    /**
     * For a conflicting order on this market, show its status instead of a new review.
     * For other markets and withdrawals, show only the pending alert.
     */
    private fun presentPendingOperation(assetId: String? = null, kind: String? = null): Boolean {
        val accountId = displayedAccount.accountId ?: return false
        // A close starts with its proceeds kept in the Futures Balance
        val operation =
            PerpsStore.pendingOperation(accountId, assetId, kind, withdrawsToWallet = false)
                ?: return false
        if (assetId != null && operation.assetId != assetId) {
            showAlert(null, LocaleController.getString("PerpsOperationPending"))
        } else {
            presentOperation(operation)
        }
        return true
    }

    private fun presentOperation(operation: MApiPerpsOperation) {
        if (DEBUG_MODE) {
            presentFuturesOperation(operation)
            return
        }
        val actions = operationActions?.takeIf { it.accountId == operation.accountId }
            ?: FuturesOperationActions(this, operation.accountId, scope)
                .also { operationActions = it }
        showFuturesOperationAlert(operation, actions)
    }

    /** Returns `false` after offering a trading wallet, as the shown one can't sign orders. */
    private fun ensureTradingWallet(onSwitched: () -> Unit = {}): Boolean {
        if (isSwitchingTradingWallet) return false
        if (PerpsStore.canTrade(AccountStore.accountById(displayedAccount.accountId))) return true
        if (displayedAccount.isPushedTemporary) {
            showAlert(
                null,
                LocaleController.getString("Action is not possible on a view-only wallet.")
            )
            return false
        }
        chooseTradingWallet(onSwitched)
        return false
    }

    private fun chooseTradingWallet(onSwitched: () -> Unit = {}) {
        if (isSwitchingTradingWallet) return
        presentInNavigation(
            FuturesWalletPickerVC(context, onAddWallet = { addWalletNavigation = it }) {
                switchAccount(it, onSwitched)
            }
        )
    }

    private fun switchAccount(account: MAccount, onSwitched: () -> Unit) {
        if (isSwitchingTradingWallet) return
        isSwitchingTradingWallet = true
        val previousAccount = marketAccount
        // Set first, so the tabs don't pop this screen on the account change
        marketAccount = DisplayedAccount(account.accountId, isPushedTemporary = false)
        WalletCore.ensureAccountActivated(
            account.accountId,
            onFailure = {
                view.post {
                    marketAccount = previousAccount
                    isSwitchingTradingWallet = false
                }
            }
        ) {
            view.post {
                isSwitchingTradingWallet = false
                bindTradingWallet(account.accountId)
                if (isMarketMode) onSwitched()
            }
        }
    }

    private fun bindTradingWallet(accountId: String) {
        marketAccount = DisplayedAccount(accountId, isPushedTemporary = false)
        positionVM.switchAccount(accountId)
    }

    /** Whether the form has come up */
    private fun openNewPosition(
        side: MApiPerpsSide,
        prefill: FuturesOrderPrefill? = null
    ): Boolean {
        val asset = positionVM.asset?.takeIf { it.context?.markPx != null } ?: return false
        if (presentPendingOperation(asset.id, PERPS_QUOTE_OPEN)) return false
        val window = window ?: return false
        val navVC = marginNavigationController(window)
        navVC.setRoot(
            FuturesOpenPositionVC(
                context,
                asset,
                side,
                positionVM.displayName,
                prefill = prefill
            )
        )
        window.present(navVC)
        return true
    }

    override fun priceDataUpdated() {
        configureChartCell()
    }

    private val chartTitle: String
        get() = if (isMarketMode) {
            LocaleController.getString("Price")
        } else {
            LocaleController.getStringWithKeyValues(
                "\$perps_asset_price",
                listOf("%asset%" to positionVM.displayName)
            )
        }

    /** Whether the form has come up */
    private fun openEditPosition(prefill: FuturesOrderPrefill? = null): Boolean {
        val position = positionVM.position?.takeIf { it.asset != null && it.markPrice != null }
            ?: return false
        if (presentPendingOperation(position.assetId, PERPS_QUOTE_INCREASE)) return false
        val window = window ?: return false
        val navVC = marginNavigationController(window)
        navVC.setRoot(FuturesEditPositionVC(context, position, positionVM.displayName, prefill))
        window.present(navVC)
        return true
    }

    private fun retryMargin(order: MApiOperation.Order): Boolean {
        val position = positionVM.position ?: return false
        if (position.raw.leverage.type != "isolated" ||
            positionVM.accountId != AccountStore.activeAccountId ||
            order.assetId != position.assetId || order.side != position.side ||
            order.leverage != position.leverage || !ensureTradingWallet() ||
            presentPendingOperation(position.assetId)
        ) {
            return false
        }
        val current = position.collateral.toBigDecimalOrNull() ?: return false
        val amount = order.amount.toBigDecimalOrNull()?.takeIf { it.signum() > 0 } ?: return false
        val target = if (order.kind ==
            PERPS_QUOTE_MARGIN_REMOVAL
        ) {
            current - amount
        } else {
            current + amount
        }
        if (target.signum() <= 0) {
            showAlert(null, futuresErrorText("PerpsPositionChanged"))
            return false
        }
        val window = window ?: return false
        val nav = marginNavigationController(window)
        nav.setRoot(
            FuturesEditPositionVC(
                context,
                position,
                positionVM.displayName,
                marginTarget = target
            )
        )
        window.present(nav)
        return true
    }

    private fun marginNavigationController(window: WWindow) = object : WNavigationController(
        window,
        PresentationConfig.PreferredFullScreen
    ) {
        override val centeredWindowMinHeight: Int
            get() = FuturesEditPositionView.centeredWindowMinHeight
    }

    // On tablets this screen sits in a navigation inside the tabs container, which is then the window's top
    private fun isOnTop(): Boolean {
        if (navigationController?.viewControllers?.lastOrNull() !== this) return false
        val top = window?.topViewController ?: return false
        return top === this || top is ITabsVC
    }

    private fun openClosePosition() {
        if (closeButton.isLoading) return
        val position = positionVM.position ?: return
        if (presentPendingOperation(position.assetId, PERPS_QUOTE_CLOSE)) return
        closeButton.isLoading = true
        positionVM.prepareClose { result ->
            closeButton.isLoading = false
            // Skipped if the user left this screen meanwhile
            if (isDisappeared || !isOnTop()) return@prepareClose
            val quote = result.quote
            if (quote == null || FuturesPositionChange.of(quote) == null) {
                showAlert(
                    LocaleController.getString("Error"),
                    futuresErrorText(result.error.orEmpty())
                )
                return@prepareClose
            }
            val accountId = displayedAccount.accountId ?: return@prepareClose
            presentInNavigation(
                FuturesModifyReviewVC(
                    context,
                    accountId,
                    position,
                    positionVM.displayName,
                    quote,
                    position.closeDraft()
                )
            )
        }
    }

    private fun updateTitle() {
        val position = positionVM.position ?: run {
            navigationBar?.setTitleView(null, animated = false)
            setNavTitle(
                LocaleController.getStringWithKeyValues(
                    "\$perps_market_title",
                    listOf("%asset%" to positionVM.displayName)
                ),
                animated = false
            )
            return
        }
        val sideText = "${position.leverage}x ${position.side.title}"
        val title = if (LocaleController.isRTL) {
            "\u200F${position.symbol} \u2068$sideText\u2069"
        } else {
            "${position.symbol} $sideText"
        }
        setNavTitle(title, animated = false)
        symbolLabel.text = position.symbol
        symbolLabel.setTextColor(WColor.PrimaryText.color)
        leverageLabel.text = if (LocaleController.isRTL) "\u2068$sideText\u2069" else sideText
        val sideColor = if (position.side == MApiPerpsSide.LONG) {
            WColor.Green.color
        } else {
            WColor.Red.color
        }
        leverageLabel.setTextColor(sideColor)
        leverageLabel.setBackgroundColor(sideColor.colorWithAlpha(38), 12f.dp)
        positionTitleView.contentDescription = title
        navigationBar?.setCenteredTitleView(positionTitleView, animated = false)
    }

    private val marketAssetId get() = positionVM.position?.assetId ?: positionVM.asset?.id

    /** The market's order that failed, or whose outcome stayed unknown */
    private val endedOrder
        get() = marketAssetId?.let {
            FuturesOrderFeedback.get(window)?.failureFor(positionVM.accountId, it)
                ?: PerpsStore.unconfirmedOrder(positionVM.accountId, it)
        }

    // An order the SDK records shows among the operation banners above instead, as on Futures home
    private val pendingDepositAmount
        get() = PerpsStore.pendingOperation(positionVM.accountId, marketAssetId)
            ?.takeIf { it.assetId == marketAssetId && !it.isShownElsewhere }
            ?.takeUnless { FuturesOrderFeedback.get(window)?.hidesBanner(it) == true }
            ?.pendingDepositAmount

    // The banners of the market's orders that run as long operations or stopped, at the top of the page
    private val operationBanners: List<OperationDisplayData>
        get() {
            val assetId = marketAssetId ?: return emptyList()
            return OperationsPresentation.makeBanners(positionVM.accountId) {
                OperationDisplayAdapter.tradedAssetId(it) == assetId
            }
        }

    private val rows: List<WCell.Type>
        get() {
            // How Futures Work stands above the activity, which loads older trades as the list scrolls, so it never ends
            val onboardingRow = ONBOARDING_CELL
            // The row stays without banners, so a banner's room opens and closes in it
            val operationsRow = OPERATIONS_CELL
            val hasActivity = positionVM.activities.isNotEmpty()
            val feedbackRow = when {
                pendingDepositAmount != null -> ADDING_BANNER_CELL
                endedOrder != null -> ENDED_ORDER_CELL
                else -> null
            }
            if (isMarketMode) {
                if (positionVM.asset == null) return emptyList()
                return listOfNotNull(
                    operationsRow,
                    feedbackRow,
                    CHART_CELL.takeIf { positionVM.chartToken != null },
                    INFO_CELL,
                    onboardingRow,
                    ACTIVITY_CARD.takeIf { hasActivity }
                )
            }
            // A position's banners show under its hero, as on iOS
            return listOfNotNull(
                HEADER_CELL,
                operationsRow,
                feedbackRow,
                LIQUIDATION_CELL.takeIf {
                    positionVM.position?.isNearLiquidation == true ||
                        (positionVM.position != null && PerpsDemo.isLiquidationRiskForced)
                },
                DETAILS_CELL,
                CHART_CELL.takeIf { positionVM.chartToken != null },
                INFO_CELL.takeIf {
                    positionVM.position?.asset != null || positionVM.description != null
                },
                onboardingRow,
                ACTIVITY_CARD.takeIf { hasActivity }
            )
        }

    /**
     * The rows, with the card of Activity as a row for each of the market's trades loaded so far, under the dates of
     * their days with no title over them
     */
    private val items: List<Item>
        get() = rows.flatMap { type ->
            if (type != ACTIVITY_CARD) return@flatMap listOf(Item(type, type.value.toString()))
            positionVM.activities.map { Item(ACTIVITY_ROW_CELL, it.key, it) }
        }

    override fun recyclerViewNumberOfSections(rv: RecyclerView): Int = 1

    override fun recyclerViewNumberOfItems(rv: RecyclerView, section: Int): Int =
        displayedItems.size

    override fun recyclerViewCellItemId(rv: RecyclerView, indexPath: IndexPath): String =
        displayedItems[indexPath.row].id

    override fun recyclerViewCellType(rv: RecyclerView, indexPath: IndexPath): WCell.Type =
        displayedItems[indexPath.row].type

    override fun recyclerViewCellView(rv: RecyclerView, cellType: WCell.Type): WCell =
        when (cellType) {
            HEADER_CELL -> FuturesPositionHeaderCell(context)

            OPERATIONS_CELL -> OperationsSectionCell(context) { this }

            ADDING_BANNER_CELL -> FuturesTransferBannerCell(context)

            ENDED_ORDER_CELL -> FuturesOperationStatusCell(context) {
                endedOrder?.let { operation ->
                    if (!operation.isFeedbackFailure) {
                        presentOperation(operation)
                        return@let
                    }
                    showAlert(
                        FuturesOrderFeedback.label(operation, FuturesOrderFeedback.Stage.FAILURE),
                        futuresErrorText(operation.error.orEmpty()),
                        buttonPressed = {
                            FuturesOrderFeedback.get(window)?.dismissFailure(operation)
                        }
                    )
                }
            }

            LIQUIDATION_CELL -> FuturesLiquidationNoticeCell(context)

            DETAILS_CELL -> FuturesPositionDetailsCell(context) { title, text ->
                showAlert(title, text)
            }

            CHART_CELL -> chartCell ?: TokenChartCell(
                recyclerView,
                activePeriod = positionVM.selectedPeriod,
                onSelectedPeriodChanged = { positionVM.selectedPeriod = it },
                onAnalyze = null,
                onHeightChange = null,
                title = chartTitle,
                isFuturesChart = true
            ).also {
                it.iconProgress = if (isMarketMode) 1f else 0f
                chartCell = it
            }

            INFO_CELL -> infoCell ?: FuturesPositionInfoCell(context) { title, text ->
                showAlert(title, text)
            }.also { infoCell = it }

            ONBOARDING_CELL -> FuturesMarketOnboardingCell(context) { source ->
                val window = window ?: return@FuturesMarketOnboardingCell
                // A tile of this market leaves its screen as it is
                val stories = FuturesOnboarding.makeStoriesView(window) { coin ->
                    if (coin != this@FuturesPositionVC.coin) {
                        navigationController?.push(FuturesPositionVC(context, coin))
                    }
                }
                stories.presentationSource = source
                stories.present()
            }

            else -> FuturesActivityRowCell(
                context,
                ::presentFuturesActivity,
                onOperationTap = { OperationsRouter.open(this, it) },
                drawsCard = true
            )
        }

    override fun recyclerViewConfigureCell(
        rv: RecyclerView,
        cellHolder: WCell.Holder,
        indexPath: IndexPath
    ) {
        val position = positionVM.position
        when (val cell = cellHolder.cell) {
            is FuturesPositionHeaderCell -> position?.let(cell::configure)

            is OperationsSectionCell -> cell.configure(operationBanners)

            is FuturesTransferBannerCell -> pendingDepositAmount?.let(cell::configureDeposit)

            is FuturesOperationStatusCell -> endedOrder?.let(cell::configure)

            is FuturesLiquidationNoticeCell -> position?.let(cell::configure)

            is FuturesPositionDetailsCell -> position?.let(cell::configure)

            is TokenChartCell -> {
                cell.insetLikeTokenScreen()
                configureChartCell()
            }

            is FuturesPositionInfoCell -> cell.configure(
                positionVM.asset,
                positionVM.description,
                positionVM.originalDescription,
                isCollapsible = !isMarketMode
            )

            is FuturesMarketOnboardingCell -> cell.configure(
                bottomSpacing = if (ACTIVITY_CARD in rows) ViewConstants.GAP else 0
            )

            is FuturesActivityRowCell ->
                configureActivityRow(cell, indexPath.row - firstActivityRow)
        }
    }

    /**
     * Each trade of the market under the date of its day when it is the first of that day, as the token screen lists its
     * activity, and older trades load as the list nears its end
     */
    private fun configureActivityRow(cell: FuturesActivityRowCell, index: Int) {
        val activities = displayedActivities
        val activity = activities.getOrNull(index) ?: return
        if (index >= activities.size - LOAD_MORE_THRESHOLD && positionVM.hasMoreActivities) {
            positionVM.loadMoreActivities()
        }
        val isLast = index == activities.lastIndex
        val positioning = FuturesActivityRowCell.Positioning(
            isFirst = index == 0,
            isFirstInDay = index == 0 ||
                !Date(activity.time).isSameDayAs(Date(activities[index - 1].time)),
            isLast = isLast,
            isAdded = false,
            isAddedAsNewDay = false
        )
        when (activity) {
            is FuturesActivityEntry.Trade ->
                cell.configure(
                    activity.fill,
                    positioning,
                    activity.withdrawalStop,
                    activity.failedOrder
                )

            is FuturesActivityEntry.Order -> cell.configure(activity.operation, positioning)
        }
    }

    /** A row of the list: one of its cells, or one of the market's trades in the card of Activity */
    private class Item(
        val type: WCell.Type,
        val id: String,
        val entry: FuturesActivityEntry? = null
    )

    /**
     * The cell sizes its chart and loading indicator from its own width, so it is inset by margins
     * as TokenVC's list insets it, not by padding inside it.
     */
    private fun TokenChartCell.insetLikeTokenScreen() {
        val inset = ViewConstants.HORIZONTAL_PADDINGS.dp
        val params = layoutParams as? ViewGroup.MarginLayoutParams ?: return
        if (params.marginStart == inset && params.marginEnd == inset) return
        params.marginStart = inset
        params.marginEnd = inset
        layoutParams = params
    }

    private fun configureChartCell() {
        val token = positionVM.chartToken ?: return
        chartCell?.configure(
            token,
            positionVM.historyData?.toFuturesCurrency(),
            positionVM.selectedPeriod,
            positionVM.chartAnnotations,
            isHistoryRestored = positionVM.isHistoryRestored
        )
    }

    private companion object {
        const val SIDE_ICON_SIZE = 20
        const val RETRY_POLL_MS = 100L
        const val RETRY_WAIT_MS = 2_000L
        const val ROUTE_RETRY_WAIT_MS = 15_000L
        const val FUNDS_POLL_MS = 1_000L
        val HEADER_CELL = WCell.Type(1)
        val DETAILS_CELL = WCell.Type(2)
        val CHART_CELL = WCell.Type(3)
        val INFO_CELL = WCell.Type(4)

        // Where the card of Activity goes among the rows, as its trades
        val ACTIVITY_CARD = WCell.Type(5)

        val ONBOARDING_CELL = WCell.Type(6)
        val ADDING_BANNER_CELL = WCell.Type(7)
        val ENDED_ORDER_CELL = WCell.Type(8)
        val LIQUIDATION_CELL = WCell.Type(9)
        val OPERATIONS_CELL = WCell.Type(10)
        val ACTIVITY_ROW_CELL = WCell.Type(12)
        const val LOAD_MORE_THRESHOLD = 20

        const val BUTTON_HEIGHT = 50
        const val BUTTONS_SPACING = 12f
        const val BUTTONS_HORIZONTAL_MARGIN = 16
        const val SIDE_BUTTONS_EXTRA_INSET = 4
        const val BUTTONS_BOTTOM_MARGIN = 16
        const val NOTICE_BOTTOM_PADDING = 12
        const val LOCK_TIP_SPACING = 8f

        // The share of the alert color in the notice, as iOS tints it
        const val NOTICE_TINT = 0.12f
    }
}
