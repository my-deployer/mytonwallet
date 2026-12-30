package io.mywallet.uihome.home.views.header

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.text.TextUtils
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.animation.LinearInterpolator
import android.widget.Scroller
import androidx.core.graphics.withClip
import androidx.core.view.doOnPreDraw
import androidx.core.view.isGone
import androidx.dynamicanimation.animation.FloatValueHolder
import androidx.dynamicanimation.animation.SpringAnimation
import androidx.dynamicanimation.animation.SpringForce
import io.mywallet.app_air.icons.R
import io.mywallet.app_air.uicomponents.AnimationConstants
import io.mywallet.app_air.uicomponents.base.WNavigationBar
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.commonViews.SkeletonView
import io.mywallet.app_air.uicomponents.commonViews.UpdateStatusView
import io.mywallet.app_air.uicomponents.drawable.WRippleDrawable
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.getLocationInWindow
import io.mywallet.app_air.uicomponents.helpers.CubicBezierInterpolator
import io.mywallet.app_air.uicomponents.helpers.HapticType
import io.mywallet.app_air.uicomponents.helpers.Haptics
import io.mywallet.app_air.uicomponents.helpers.HomeStatusController
import io.mywallet.app_air.uicomponents.helpers.HomeToolbarActions
import io.mywallet.app_air.uicomponents.helpers.RevealUpdates
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.adaptiveFontSize
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.uicomponents.widgets.AutoScaleContainerView
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WFrameLayout
import io.mywallet.app_air.uicomponents.widgets.WGradientMaskView
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WProtectedView
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.balance.WBalanceView
import io.mywallet.app_air.uicomponents.widgets.balance.WBalanceView.AnimateConfig
import io.mywallet.app_air.uicomponents.widgets.fadeIn
import io.mywallet.app_air.uicomponents.widgets.fadeOut
import io.mywallet.app_air.uicomponents.widgets.menu.WMenuPopup
import io.mywallet.app_air.uicomponents.widgets.sensitiveDataContainer.WSensitiveDataContainer
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.logger.LogMessage
import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.getDrawableCompat
import io.mywallet.app_air.walletbasecontext.utils.toBigInteger
import io.mywallet.app_air.walletbasecontext.utils.y
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.models.MToolbarConfiguration
import io.mywallet.app_air.walletcontext.utils.AnimUtils.Companion.lerp
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.api.activateAccount
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.BalanceStore
import io.mywallet.uihome.home.views.header.WalletCardView.BalanceSnapshot
import io.mywallet.uihome.home.views.header.seasonal.GarlandTouch
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@SuppressLint("ViewConstructor")
open class HomeHeaderView(
    private val window: WWindow,
    var overrideAccountIds: Array<String>?,
    private val updateStatusView: UpdateStatusView,
    private var onModeChange: ((animated: Boolean) -> Unit)?,
    private var onExpandPressed: (() -> Unit)?,
    private var onHeaderPressed: (() -> Unit)?,
    private var onHorizontalScrollListener: (
        (progress: Float, verticalOffset: Int, actionsFadeOutPercent: Float) -> Unit
    )? = null,
    private val wideHomeHeaderView: Boolean,
    private val topInsetOverride: Int? = null,
    private val collapsedCardTopInsetOverride: () -> Int? = { null },
    private val collapsedCardWidthOverride: Float? = null,
    private val collapsedCardTopOffsetOverride: Float? = null,
    private val collapsedBalanceStyle: CollapsedBalanceStyle? = null,
    private val collapsedHeightExtra: Int = 0,
    private val scrollCollapsedContent: Boolean = false,
    private val keepCollapsedCardVisibleForStatus: Boolean = false,
    private val topInsetExtra: () -> Int = { 0 }
) : WFrameLayout(window),
    WThemedView,
    WProtectedView {

    companion object {
        val DEFAULT_MODE = Mode.Expanded
        private val NAV_SIZE_OFFSET = 8.dp
        val navDefaultHeight = WNavigationBar.DEFAULT_HEIGHT.dp - NAV_SIZE_OFFSET
        const val CARD_RATIO = 208 / 358f
        const val ACTIONS_SWIPE_OFFSET = 94f
        private const val COLLAPSE_PROGRESS_THRESHOLD = 0.8f
        private const val EXPAND_PROGRESS_THRESHOLD = 0.84f

        private val BALANCE_CHANGE_TOP_TABS_OFFSET = 2.dp
        private val BALANCE_CHANGE_HEIGHT = 28.dp

        internal val BALANCE_DECIMALS_TOP_TABS_OFFSET = 4.5f.dp

        fun expandedContentHeight(width: Int): Float =
            NAV_SIZE_OFFSET + (width - 32.dp) * CARD_RATIO + 8.dp
    }

    data class CollapsedBalanceStyle(
        val topOffset: Float,
        val currencySize: Float,
        val primarySize: Float,
        val decimalsSize: Float
    )

    init {
        clipChildren = false
        clipToPadding = false
    }

    // State variables /////////////////////////////////////////////////////////////////////////////
    enum class Mode {
        Collapsed,
        Expanded
    }

    var mode = DEFAULT_MODE

    private var scrollY = 0
    private val expandProgress: Float
        get() {
            return currentExpandProgress.coerceIn(minExpandProgress, maxExpandProgress)
        }
    private var currentExpandProgress = if (DEFAULT_MODE == Mode.Expanded) 1f else 0f

    private val cardRadius: Float
        get() = (
            WalletCardView.COLLAPSED_RADIUS +
                expandProgress * (WalletCardView.EXPANDED_RADIUS - WalletCardView.COLLAPSED_RADIUS)
            ).dp

    // If user scrolls down a little bit, we increase this
    private var minExpandProgress = 0f

    // If user scrolls up a little bit, we increase this
    private var maxExpandProgress = currentExpandProgress

    private var activeValueAnimator: ValueAnimator? = null
    private var topContentClipInset = 0
    private var isUpdateStatusHidden = false
    private var isHomeVisible = true

    var expandedContentHeight: Float = 0f
    var diffPx: Float = 0f

    val collapseExtraScrollPx: Int
        get() = (collapsedHeight - COLLAPSE_PROGRESS_THRESHOLD * CARD_RATIO * width)
            .roundToInt().coerceAtLeast(0).let { if (it > 0) it + 2.dp else 0 }
    var isExpandAllowed = true
        set(value) {
            field = if (mode == Mode.Expanded) {
                true
            } else {
                value
            }
        }
    private var lastScrollIsExpandAllowed: Boolean? = null
    private var lastScrollCanExpandForHeight: Boolean? = null

    var availableHeight: Int = 0
        set(value) {
            if (field == value) return
            field = value
            if (isHeightLocked) {
                pinExpanded()
            } else if (!canExpandForHeight && mode == Mode.Expanded) {
                collapse(velocity = null, isGoingBack = false, instant = true)
            }
        }

    val canExpandForHeight: Boolean
        get() = availableHeight <= 0 || expandedContentHeight <= 0f ||
            availableHeight >= 1.3 * expandedContentHeight

    val isHeightLocked: Boolean
        get() = wideHomeHeaderView &&
            availableHeight >= WWindow.CENTERED_WINDOW_MIN_HEIGHT_DP.dp

    private val skeletonView = SkeletonView(context, isVertical = false, forcedLight = true)
    var isShowingSkeletons: Boolean = false

    // Horizontal scroll state variables ///////////////////////////////////////////////////////////
    private var horizontalScrollOffset = 0f
        set(value) {
            field = value
            // The collapsed page moves only as it is drawn
            if (mode == Mode.Collapsed) invalidate()
        }
    private var initialTouchX = 0f
    private var initialTouchY = 0f
    private var lastTouchX = 0f
    private var isHorizontalScrolling = false
    private var isAccountSwipeGesture = false
    private var scrollDirectionLocked = false
    private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
    private val horizontalScroller = Scroller(context)
    private var horizontalVelocity: VelocityTracker? = null
    private var horizontalScrollAnimator: ValueAnimator? = null
    private var balanceExpandProgress = 1f
    // //////////////////////////////////////////////////////////////////////////////////////////////

    // Views ///////////////////////////////////////////////////////////////////////////////////////
    private var prevCardView = WalletCardView(
        window = window,
        keepCollapsedCardVisible = keepCollapsedCardVisibleForStatus,
        topTabsMode = collapsedBalanceStyle != null
    ).apply {
        setRoundingParam(WalletCardView.EXPANDED_RADIUS.dp.toFloat())
        expand(false)
    }
    private var cardView = WalletCardView(
        window = window,
        keepCollapsedCardVisible = keepCollapsedCardVisibleForStatus,
        topTabsMode = collapsedBalanceStyle != null
    )
    private var nextCardView = WalletCardView(
        window = window,
        keepCollapsedCardVisible = keepCollapsedCardVisibleForStatus,
        topTabsMode = collapsedBalanceStyle != null
    ).apply {
        setRoundingParam(WalletCardView.EXPANDED_RADIUS.dp.toFloat())
        expand(false)
    }
    private val cardViews = setOf(prevCardView, cardView, nextCardView)
    val isCardPlaying: Boolean get() = cardViews.any { it.isCardPlaying }
    var canBeginCardPlay: () -> Boolean = { true }
        set(value) {
            field = value
            cardViews.forEach { it.canBeginCardPlay = value }
        }
    private val balanceView = WBalanceView(context).apply {
        typeface = WFont.Balance.typeface
        clipChildren = false
        clipToPadding = false
        smartDecimalsColor = true
        collapsedBalanceStyle?.let { style ->
            currencySize = style.currencySize * primarySize / style.primarySize
        }
    }
    private val balanceViewMaskWrapper = WGradientMaskView(balanceView)
    private val balanceAutoScaleView = AutoScaleContainerView(balanceViewMaskWrapper).apply {
        clipChildren = false
        clipToPadding = false
        maxAllowedWidth = window.windowView.width - 34.dp
        minPadding = 16.dp
        additionalRightPadding = if (collapsedBalanceStyle != null) 0 else 22f.dp.roundToInt()
    }
    private val balanceLabel = WSensitiveDataContainer(
        balanceAutoScaleView,
        WSensitiveDataContainer.MaskConfig(
            16,
            4,
            Gravity.CENTER,
            protectContentLayoutSize = false,
            hero = WSensitiveDataContainer.HeroConfig(
                if (collapsedBalanceStyle !=
                    null
                ) {
                    196f
                } else {
                    210f
                },
                30f,
                globalReveal = true,
                softwareSnapshot = true
            )
        )
    ).apply {
        clipChildren = false
        clipToPadding = false
    }

    private val walletNameChevron = collapsedBalanceStyle?.let {
        context.getDrawableCompat(R.drawable.ic_arrow_right_16_24)?.apply {
            mutate()
            setBounds(0, 0, intrinsicWidth, intrinsicHeight)
        }
    }
    private var isCollapsedBalanceChangePositive = false
    private val walletNameLabel = WLabel(context).apply {
        setStyle(adaptiveFontSize(), WFont.Medium)
        setSingleLine()
        isHorizontalFadingEdgeEnabled = true
        ellipsize = TextUtils.TruncateAt.MARQUEE
        isSelected = true
        useCustomEmoji = true
        if (collapsedBalanceStyle != null) {
            setPadding(8.dp, 2.dp, 8.dp, 2.dp)
            compoundDrawablePadding = 0
            setCompoundDrawablesRelativeWithIntrinsicBounds(null, null, walletNameChevron, null)
        } else {
            setPadding(10.dp, 4.dp, 10.dp, 4.dp)
        }
        val rippleRadius = if (collapsedBalanceStyle != null) 14f.dp else 12f.dp
        foreground = WRippleDrawable.create(rippleRadius).apply {
            rippleColor = WColor.SubtitleText.color.colorWithAlpha(25)
        }
    }
    private val walletNameView: View = if (collapsedBalanceStyle != null) {
        WSensitiveDataContainer(
            walletNameLabel,
            WSensitiveDataContainer.MaskConfig(
                16,
                3,
                Gravity.CENTER,
                protectContentLayoutSize = false,
                hero = WSensitiveDataContainer.HeroConfig(130f, 26f, softwareSnapshot = true)
            )
        )
    } else {
        walletNameLabel
    }

    private val balanceSkeletonView = View(context).apply {
        visibility = GONE
    }
    private val walletNameSkeletonView = View(context).apply {
        visibility = GONE
    }

    // //////////////////////////////////////////////////////////////////////////////////////////////

    // Helpers /////////////////////////////////////////////////////////////////////////////////////
    private fun resolveTopInset(): Int =
        (topInsetOverride ?: (window.systemBars?.top ?: 0)) + topInsetExtra()

    private var topInset = resolveTopInset()
    val collapsedMinHeight get() = topInset + navDefaultHeight
    val collapsedHeight: Int
        get() = 101.dp + NAV_SIZE_OFFSET + collapsedHeightExtra
    val centerAccount: MAccount?
        get() {
            return cardView.account
        }
    private val smallCardWidth: Float
        get() = collapsedCardWidthOverride ?: 36.dp.toFloat()

    private fun calcMaxExpandProgress(): Float {
        val realPossibleWidth = max(0, collapsedHeight - scrollY) / CARD_RATIO
        return max(
            minExpandProgress,
            ((realPossibleWidth) / (width))
                .coerceIn(0f, 1f)
        )
    }

    // Setup views /////////////////////////////////////////////////////////////////////////////////
    private var configured = false
    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (configured) return
        configured = true
        setupViews()
    }

    private fun setupViews() {
        addView(
            balanceLabel,
            LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
                gravity = Gravity.CENTER_HORIZONTAL
            }
        )
        addView(
            walletNameView,
            LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
                gravity = Gravity.CENTER_HORIZONTAL
            }
        )
        addView(
            balanceSkeletonView,
            LayoutParams(134.dp, 56.dp).apply {
                gravity = Gravity.CENTER_HORIZONTAL
            }
        )
        addView(
            walletNameSkeletonView,
            LayoutParams(80.dp, 28.dp).apply {
                gravity = Gravity.CENTER_HORIZONTAL
            }
        )
        addView(
            prevCardView,
            LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
                gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            }
        )
        addView(
            cardView,
            LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
                gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            }
        )
        addView(
            nextCardView,
            LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
                gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            }
        )
        addView(skeletonView, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        render()
        updateTheme()

        cardViews.forEach {
            it.setOnClickListener {
                onExpandPressed?.invoke()
            }
        }
        cardView.isClickable = DEFAULT_MODE == Mode.Collapsed

        walletNameLabel.setOnClickListener {
            if (mode == Mode.Collapsed) {
                if (collapsedBalanceStyle != null) {
                    cardView.openPortfolio()
                } else {
                    cardView.openAddressMenu(walletNameLabel)
                }
            }
        }
        walletNameLabel.setOnLongClickListener {
            if (mode == Mode.Collapsed && collapsedBalanceStyle == null) {
                cardView.copyFirstAddress()
                true
            } else {
                false
            }
        }

        if (collapsedBalanceStyle != null) {
            balanceAutoScaleView.setOnClickListener {
                WGlobalStorage.toggleSensitiveDataHidden()
            }
            balanceAutoScaleView.setOnLongClickListener {
                cardView.presentBaseCurrencyPopup(
                    anchor = balanceAutoScaleView,
                    windowBackgroundStyle = WMenuPopup.BackgroundStyle.Cutout.fromView(
                        balanceAutoScaleView,
                        roundRadius = 16f.dp
                    ),
                    backdropStyle = WMenuPopup.BackdropStyle.BlurDimmed
                )
                true
            }
        }

        setOnClickListener {
            onHeaderPressed?.invoke()
        }
        isClickable = false
        balanceView.onTotalWidthChanged = { width ->
            balanceViewMaskWrapper.setupLayout(
                width = width,
                height = 56.dp,
                parentWidth = this@HomeHeaderView.width
            )
        }

        WalletCore.doOnBridgeReady {
            AccountStore.activeAccount?.let { account ->
                updateAccountData(account)
            }
        }
    }

    fun viewWillDisappear() {
        isHomeVisible = false
        balanceView.interruptAnimation()
        cancelAccountScroll()
        cardViews.forEach { it.viewWillDisappear() }
        balanceLabel.setHeroActive(false)
        (walletNameView as? WSensitiveDataContainer<*>)?.setHeroActive(false)
    }

    private fun cancelAccountScroll() {
        val interruptedAccountScroll = isAccountSwipeGesture || isHorizontalScrolling ||
            horizontalScrollAnimator != null || horizontalScrollOffset != 0f
        cancelHorizontalSettle()
        removeCallbacks(cardEffectsIdle)
        horizontalVelocity?.recycle()
        horizontalVelocity = null
        heavyAnimationDone()
        isHorizontalScrolling = false
        horizontalScrollOffset = 0f
        if (interruptedAccountScroll) {
            finishAccountScroll()
            // Home cross-fades its lists by the last offset it was told, so it stays between two wallets without this
            notifyVerticalOffsetChange(0f)
        }
    }

    fun viewWillAppear() {
        isHomeVisible = true
        cardViews.forEach { it.viewWillAppear() }
        updateCollapsedBalanceVisibility()
    }

    fun setEffectsSuspended(suspended: Boolean) {
        cardViews.forEach { it.setEffectsSuspended(suspended) }
    }

    fun releaseCardPress(cancelled: Boolean = false) {
        cardViews.forEach { it.releasePress(cancelled = cancelled) }
    }

    /** Ends a press on the collapsed header, which lies over the list, as the list takes the touch over to scroll */
    fun cancelTouch() {
        val now = SystemClock.uptimeMillis()
        val cancelEvent = MotionEvent.obtain(now, now, MotionEvent.ACTION_CANCEL, 0f, 0f, 0)
        dispatchTouchEvent(cancelEvent)
        cancelEvent.recycle()
    }

    fun beginHorizontalScroll() {
        removeCallbacks(cardEffectsIdle)
        if (isAccountSwipeGesture) return
        if (mode == Mode.Collapsed) {
            isAccountSwipeGesture = canSwipeCollapsed
            return
        }
        isAccountSwipeGesture = true
        updateCollapsedBalanceVisibility()
        animateCarouselEdges(1f)
        cardViews.forEach { it.isAccountScrolling = true }
        prevCardView.syncEffectsFrom(cardView)
        nextCardView.syncEffectsFrom(cardView)
    }

    private var pendingBalanceUpdate = false
    var onAccountScrollIdle: (() -> Unit)? = null
    private val cardEffectsIdle = Runnable {
        if (isHorizontalScrolling || horizontalScrollAnimator?.isRunning == true) return@Runnable
        finishAccountScroll()
    }

    private fun finishAccountScroll() {
        onAccountScrollIdle?.invoke()
        isAccountSwipeGesture = false
        animateCarouselEdges(0f)
        render()
        if (pendingBalanceUpdate) {
            pendingBalanceUpdate = false
            updateBalance(false)
        }
    }

    fun endHorizontalScroll() {
        if (!isAccountSwipeGesture && !isHorizontalScrolling &&
            horizontalScrollAnimator == null
        ) {
            return
        }
        removeCallbacks(cardEffectsIdle)
        postDelayed(cardEffectsIdle, 80L)
    }

    override fun updateTheme() {
        balanceViewMaskWrapper.setupColors(
            intArrayOf(
                WColor.PrimaryText.color.colorWithAlpha(77),
                WColor.PrimaryText.color.colorWithAlpha(179),
                WColor.PrimaryText.color.colorWithAlpha(77)
            )
        )
        updateWalletNameAppearance()
        cardViews.forEach {
            it.updateTheme()
        }

        if (isShowingSkeletons) updateSkeletonViewColors()
        invalidate()
    }

    private fun updateWalletNameVisibility() {
        walletNameView.visibility = when {
            walletNameLabel.text.isNullOrEmpty() -> GONE
            !isCollapsedBalanceVisible || isShowingSkeletons -> INVISIBLE
            else -> VISIBLE
        }
        (walletNameView as? WSensitiveDataContainer<*>)?.setHeroActive(
            isHomeVisible && walletNameView.visibility == VISIBLE
        )
    }

    private val isCollapsedBalanceVisible: Boolean
        get() = expandProgress <= 0.98f && !isCardSwipeGesture

    private fun updateCollapsedBalanceVisibility() {
        val visible = isCollapsedBalanceVisible && !isShowingSkeletons
        balanceLabel.visibility = if (visible) VISIBLE else INVISIBLE
        balanceLabel.setHeroActive(isHomeVisible && visible)
        updateWalletNameVisibility()
    }

    private fun updateWalletNameAppearance() {
        val isEmpty = walletNameLabel.text.isNullOrEmpty()
        updateWalletNameVisibility()
        if (collapsedBalanceStyle == null) {
            walletNameLabel.setTextColor(WColor.SubtitleText.color)
            return
        }
        val color = if (isCollapsedBalanceChangePositive) {
            WColor.DarkGreen.color
        } else {
            WColor.SecondaryText.color
        }
        walletNameLabel.setTextColor(color)
        (walletNameView as? WSensitiveDataContainer<*>)?.setHeroColors(color)
        walletNameChevron?.setTint(color)
        walletNameLabel.setCompoundDrawablesRelativeWithIntrinsicBounds(
            null,
            null,
            if (isEmpty) null else walletNameChevron,
            null
        )
        if (isEmpty) {
            walletNameLabel.background = null
        } else {
            walletNameLabel.setBackgroundColor(color.colorWithAlpha(25), 13f.dp)
        }
    }

    override fun updateProtectedView() {}

    private var lastLayoutWidth = 0
    private var pendingWidthRecalc = false

    // Width recalc is deferred to a pre-draw pass, so hosts that read diffPx/canExpandForHeight
    // from layout-time callbacks observe stale values; this fires after the recalc completes.
    var onLayoutRecalculated: (() -> Unit)? = null

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        if (window.isWideLayout != wideHomeHeaderView) return
        if (abs(w - lastLayoutWidth) > 2) {
            if (lastLayoutWidth == 0) {
                applyLayoutWidth()
            } else if (!pendingWidthRecalc) {
                pendingWidthRecalc = true
                doOnPreDraw {
                    pendingWidthRecalc = false
                    applyLayoutWidth()
                }
            }
        }
    }

    private fun applyLayoutWidth() {
        val w = width
        if (w <= 0) return
        lastLayoutWidth = w
        balanceAutoScaleView.maxAllowedWidth = w - 34.dp
        balanceAutoScaleView.updateScale()
        balanceViewMaskWrapper.setupLayout(parentWidth = w)
        cardViews.forEach { it.setupLayout(parentWidth = w) }
        expandedContentHeight = expandedContentHeight(w)
        diffPx = expandedContentHeight - collapsedHeight
        if (isHeightLocked) {
            pinExpanded()
        } else if (!canExpandForHeight && mode == Mode.Expanded) {
            collapse(velocity = null, isGoingBack = false, instant = true)
        } else if (mode == Mode.Expanded) {
            scrollY = -diffPx.toInt()
            expand(false, null)
        }
        onLayoutRecalculated?.invoke()
    }

    // The collapsed header holds one wallet at a time, so its balance and small card slide out and fade together, and
    // from halfway those of the next wallet come in from the other side.
    private fun drawCollapsedPage(canvas: Canvas) {
        val halfwayProgress = 2 * horizontalScrollOffset / pageStride
        val alpha = (255 * (1 - halfwayProgress.pow(2))).roundToInt().coerceIn(0, 255)
        if (alpha == 0) return
        val layer = canvas.saveLayerAlpha(0f, 0f, width.toFloat(), height.toFloat(), alpha)
        canvas.translate(-horizontalScrollOffset, 0f)
        super.dispatchDraw(canvas)
        canvas.restoreToCount(layer)
    }

    override fun dispatchDraw(canvas: Canvas) {
        if (mode == Mode.Collapsed && horizontalScrollOffset != 0f) {
            drawCollapsedPage(canvas)
            return
        }
        if (topContentClipInset <= 0 || width == 0 || height == 0) {
            super.dispatchDraw(canvas)
            drawCarouselEdges(canvas)
            return
        }
        canvas.withClip(0, topContentClipInset, width, height) {
            super.dispatchDraw(canvas)
            drawCarouselEdges(canvas)
        }
    }

    fun setTopContentClipInset(inset: Int) {
        val newInset = inset.coerceAtLeast(0)
        if (topContentClipInset == newInset) {
            return
        }
        topContentClipInset = newInset
        invalidate()
    }

    fun setUpdateStatusHidden(isHidden: Boolean) {
        if (isUpdateStatusHidden == isHidden) {
            return
        }
        isUpdateStatusHidden = isHidden
        render()
    }
    // //////////////////////////////////////////////////////////////////////////////////////////////

    private fun pinExpanded() {
        activeValueAnimator?.cancel()
        scrollY = -diffPx.toInt()
        minExpandProgress = 1f
        maxExpandProgress = 1f
        currentExpandProgress = 1f
        if (mode != Mode.Expanded) {
            mode = Mode.Expanded
            cardViews.forEach { it.headerMode = Mode.Expanded }
            onModeChange?.invoke(false)
            cardView.expand(false)
            cardView.isClickable = false
        }
        render()
    }

    fun unlockPin(collapse: Boolean) {
        minExpandProgress = 0f
        if (collapse) {
            collapse(velocity = null, isGoingBack = false, instant = true)
        } else {
            scrollY = -diffPx.toInt()
            maxExpandProgress = 1f
            currentExpandProgress = 1f
            render()
        }
    }

    // Events //////////////////////////////////////////////////////////////////////////////////////
    fun updateScroll(scrollY: Int, velocity: Float? = null, isGoingBack: Boolean = false) {
        if (width == 0 || window.isConfiguring) return

        if (isHeightLocked) {
            pinExpanded()
            return
        }

        // Ignore if scrolling down in full collapsed mode
        val prevScrollY = this.scrollY
        this.scrollY = scrollY
        if (maxExpandProgress == 0f && scrollY > prevScrollY) {
            if (scrollCollapsedContent) render()
            return
        }

        // Ignore if scrolling up and still it's fully collapsed
        val prevMaxExpandProgress = maxExpandProgress
        maxExpandProgress = calcMaxExpandProgress()
        if (prevMaxExpandProgress == 0f && maxExpandProgress == 0f) {
            if (scrollCollapsedContent) render()
            return
        }

        // Nothing changed since the last handled scroll frame
        val canExpandForHeight = canExpandForHeight
        if (scrollY == prevScrollY &&
            maxExpandProgress == prevMaxExpandProgress &&
            isExpandAllowed == lastScrollIsExpandAllowed &&
            canExpandForHeight == lastScrollCanExpandForHeight
        ) {
            return
        }
        lastScrollIsExpandAllowed = isExpandAllowed
        lastScrollCanExpandForHeight = canExpandForHeight

        val secondaryPossibleWidth = max(0, -scrollY) / CARD_RATIO
        minExpandProgress = if (!canExpandForHeight) {
            0f
        } else {
            (secondaryPossibleWidth / (width - 32.dp - smallCardWidth)).pow(
                if (isExpandAllowed) 2 else 4
            )
                .coerceAtMost(1f)
        }
        if (isExpandAllowed && canExpandForHeight && mode == Mode.Collapsed &&
            maxExpandProgress > EXPAND_PROGRESS_THRESHOLD
        ) {
            expand(true, velocity)
        } else if (mode == Mode.Expanded && (maxExpandProgress < COLLAPSE_PROGRESS_THRESHOLD)) {
            collapse(velocity, isGoingBack)
        } else {
            render()
        }
    }

    fun expand(animated: Boolean, velocity: Float?) {
        if (mode == Mode.Collapsed && isAccountSwipeGesture) cancelAccountScroll()
        mode = Mode.Expanded
        cardViews.forEach { it.headerMode = Mode.Expanded }
        onModeChange?.invoke(animated)
        cardView.expand(animated)
        cardView.isClickable = false
        activeValueAnimator?.cancel()
        if (animated) {
            activeValueAnimator = ValueAnimator.ofFloat(currentExpandProgress, 1f).apply {
                duration = AnimationConstants.SLOW_ANIMATION /
                    ((velocity ?: 0f).roundToInt()).coerceIn(1, 2)
                interpolator = CubicBezierInterpolator.EASE_OUT_QUINT
                addUpdateListener {
                    currentExpandProgress = animatedValue as Float
                    render()
                }
                start()
            }
        } else {
            currentExpandProgress = 1f
            render()
        }
    }

    private fun collapse(velocity: Float?, isGoingBack: Boolean, instant: Boolean = false) {
        mode = Mode.Collapsed
        // The same drag can cross the wallet switch threshold once the card shrinks.
        if (isAccountSwipeGesture) cancelAccountScroll()
        cardViews.forEach { it.headerMode = Mode.Collapsed }
        onModeChange?.invoke(!instant)
        cardView.collapse(!instant)
        cardView.isClickable = true
        activeValueAnimator?.cancel()
        if (instant) {
            minExpandProgress = 0f
            currentExpandProgress = 0f
            render()
            requestLayout()
            return
        }
        activeValueAnimator = ValueAnimator.ofFloat(currentExpandProgress, 0f).apply {
            duration =
                if (isGoingBack) {
                    AnimationConstants.VERY_QUICK_ANIMATION
                } else {
                    (
                        AnimationConstants.SLOW_ANIMATION /
                            ((abs(velocity ?: 0f).times(2f)).roundToInt()).coerceIn(1, 5)
                        )
                }
            interpolator = CubicBezierInterpolator.EASE_OUT_QUINT
            addUpdateListener {
                currentExpandProgress = animatedValue as Float
                render()
            }
            start()
        }
    }

    fun insetsUpdated() {
        topInset = resolveTopInset()
        render()
        (parent as? WCell)?.setConstraints {
            toCenterX(this@HomeHeaderView, -ViewConstants.HORIZONTAL_PADDINGS.toFloat())
        }
    }

    fun update(state: UpdateStatusView.State, animated: Boolean) {
        cardViews.forEach { it.setStatusViewState(state, animated && it == cardView) }
        updateBalanceLoading()
    }

    /**
     * The phone header misses status changes while the tablet header is shown. Read the ring's current state
     * on every bind. After a Futures order settles the total stays unknown even if the ring has stopped.
     */
    fun updateBalanceLoading() {
        val isLoading = cardView.account?.accountId?.let { accountId ->
            HomeStatusController.state !is UpdateStatusView.State.Updated ||
                BalanceStore.totalBalanceInBaseCurrency(accountId) == null
        } == true
        cardViews.forEach { it.isBalanceLoading = it === cardView && isLoading }
        balanceViewMaskWrapper.isLoading = isLoading
    }

    fun updateAccountData(activeAccount: MAccount) {
        val accountIds = overrideAccountIds ?: WGlobalStorage.accountIds()
        lastShownBalances.keys.retainAll(accountIds.toSet())
        val accountChanged = cardView.account?.accountId != activeAccount.accountId
        fun bindCard(card: WalletCardView, account: MAccount?) {
            val snapshot = account?.accountId?.let { accountId ->
                rememberBalance(accountId, fetchBalance(accountId, WalletCore.baseCurrency))
            }
            card.updateAccountData(account, snapshot)
        }
        val activeAccountIndex = accountIds.indexOf(activeAccount.accountId)
        val prevAccountId =
            accountIds.getOrNull(activeAccountIndex - LocaleController.rtlMultiplier)
        val nextAccountId =
            accountIds.getOrNull(activeAccountIndex + LocaleController.rtlMultiplier)

        // Recycle the card views to prevent unnecessary `updateAccountData` calls
        val cardViewsCopy = mutableListOf(prevCardView, cardView, nextCardView)
        fun getViewForAccountId(id: String?): WalletCardView? =
            cardViewsCopy.firstOrNull { cardView ->
                cardView.account?.accountId == id
            }

        val prevView = getViewForAccountId(prevAccountId)
        if (prevView != null) cardViewsCopy.remove(prevView)
        val currentView = getViewForAccountId(activeAccount.accountId)
        if (currentView != null) cardViewsCopy.remove(currentView)
        val nextView = getViewForAccountId(nextAccountId)
        if (nextView != null) cardViewsCopy.remove(nextView)

        // The neighbours round as the shown card does, so a swipe that makes one of them the shown card redraws neither
        val neighbourRadius =
            if (expandProgress > 0.9f) cardRadius else WalletCardView.EXPANDED_RADIUS.dp.toFloat()
        prevCardView = (prevView ?: cardViewsCopy.removeAt(0)).apply {
            bindCard(this, AccountStore.accountById(prevAccountId))
            expand(false)
            setRoundingParam(neighbourRadius)
        }
        prevCardView.isInGoneState = expandProgress <= 0.9f
        cardView = (currentView ?: cardViewsCopy.removeAt(0)).apply {
            bindCard(this, activeAccount)
            this@HomeHeaderView.updateStatusView.state?.let {
                setStatusViewState(it, animated = false)
            }
            if (this@HomeHeaderView.mode == Mode.Expanded) expand(false) else collapse(false)
            setRoundingParam(cardRadius)
        }
        cardView.isInGoneState = false
        cardView.alpha = 1f
        cardView.isClickable = mode == Mode.Collapsed
        nextCardView = (nextView ?: cardViewsCopy.removeAt(0)).apply {
            bindCard(this, AccountStore.accountById(nextAccountId))
            expand(false)
            setRoundingParam(neighbourRadius)
        }
        nextCardView.isInGoneState = expandProgress <= 0.9f
        prevCardView.setTestViewIdsEnabled(false)
        nextCardView.setTestViewIdsEnabled(false)
        cardView.setTestViewIdsEnabled(true)
        if (isAccountSwipeGesture || abs(horizontalScrollOffset) > 0.5f.dp) {
            prevCardView.syncEffectsFrom(cardView)
            nextCardView.syncEffectsFrom(cardView)
        }
        layoutCardView()
        updateBalanceLoading()
        if (accountChanged) {
            prevBalance = null
            applyBalance(
                activeAccount.accountId,
                activeAccount.name,
                lastShownBalances[activeAccount.accountId],
                animated = false
            )
        }
    }

    fun updateCardImage() {
        cardViews.forEach {
            it.updateCardImage()
        }
    }

    fun updateCardFooterTopLine() {
        cardViews.forEach { it.updateFooterTopLine() }
    }

    fun updateSeasonalTheme() {
        cardViews.forEach {
            it.updateSeasonalTheme()
        }
    }

    fun updateAddressLabel(accountId: String) {
        cardViews.forEach {
            if (it.account?.accountId == accountId) it.updateAddressLabel()
        }
    }

    /** Where the cards start in the window, or null while art shows over their top edge */
    val cardsTopInWindow: Int?
        get() = if (cardViews.any { it.hasArtOverTopEdge }) {
            null
        } else {
            cardView.getLocationInWindow().y
        }

    val isAnimating: Boolean
        get() {
            return horizontalScrollAnimator?.isRunning == true
        }

    private var prevBalance: Double? = null

    // Presentation snapshots survive reuse of the three carousel views. Source data stays in BalanceStore.
    private val lastShownBalances = mutableMapOf<String, BalanceSnapshot>()

    private fun fetchBalance(accountId: String, currency: MBaseCurrency): BalanceSnapshot? {
        val amount = BalanceStore.totalBalanceInBaseCurrency(accountId) ?: return null
        return BalanceSnapshot(
            amount,
            BalanceStore.totalBalance24hInBaseCurrency(accountId),
            currency
        )
    }

    private fun rememberBalance(accountId: String, snapshot: BalanceSnapshot?): BalanceSnapshot? {
        if (snapshot != null) lastShownBalances[accountId] = snapshot
        return lastShownBalances[accountId]
    }

    private val balanceScope = CoroutineScope(Dispatchers.Main + SupervisorJob())

    fun updateBalance(animated: Boolean = true) {
        if (isCardSwipeGesture) {
            pendingBalanceUpdate = true
            return
        }
        val activeAccount = cardView.account ?: return
        val activeAccountId = activeAccount.accountId
        val currency = WalletCore.baseCurrency

        balanceScope.launch {
            val snapshot =
                if (animated) {
                    withContext(Dispatchers.Default) {
                        fetchBalance(activeAccountId, currency)
                    }
                } else {
                    fetchBalance(activeAccountId, currency)
                }

            if (activeAccountId != cardView.account?.accountId ||
                currency != WalletCore.baseCurrency
            ) {
                return@launch
            }
            val shownBalance = rememberBalance(activeAccountId, snapshot)

            // The first balance replaces the skeleton at once; later ones wait for a reveal to end.
            if (prevBalance == null) {
                applyBalance(activeAccountId, activeAccount.name, shownBalance, animated)
                return@launch
            }
            RevealUpdates.runOrHold(this@HomeHeaderView, balanceRevealKey) {
                if (activeAccountId != cardView.account?.accountId ||
                    currency != WalletCore.baseCurrency
                ) {
                    return@runOrHold
                }
                applyBalance(activeAccountId, activeAccount.name, shownBalance, animated)
            }
        }
    }

    private val balanceRevealKey = Any()

    private fun applyBalance(
        accountId: String,
        accountName: String,
        snapshot: BalanceSnapshot?,
        animated: Boolean
    ) {
        if (isCardSwipeGesture) {
            pendingBalanceUpdate = true
            return
        }
        val currency = snapshot?.currency ?: WalletCore.baseCurrency
        val balanceChange = cardView.updateBalanceChange(
            snapshot?.amount,
            snapshot?.amount24h,
            animated,
            currency
        )
        updateWalletName(
            shouldShow = snapshot != null,
            accountId = accountId,
            accountName = accountName,
            balanceChange = balanceChange,
            animated = animated
        )
        updateBalanceViews(snapshot, animated)
        updateSideCardBalanceViews(animated)
        updateBalanceLoading()

        if (snapshot != null) hideSkeletons() else showSkeletons()
    }

    private var walletNameAccountId: String? = null

    private fun updateWalletName(
        shouldShow: Boolean,
        accountId: String,
        accountName: String,
        balanceChange: WalletCardView.BalanceChange,
        animated: Boolean
    ) {
        val isSameAccount = accountId == walletNameAccountId
        walletNameAccountId = accountId
        if (shouldShow) {
            val text = if (collapsedBalanceStyle != null) balanceChange.text else accountName
            val appears = walletNameLabel.text.isNullOrEmpty() && !text.isNullOrEmpty()
            if (animated && (prevBalance == null || (appears && isSameAccount))) {
                walletNameView.alpha = 0f
                walletNameView.fadeIn(AnimationConstants.VERY_QUICK_ANIMATION)
            } else {
                walletNameView.alpha = 1f
            }
            walletNameLabel.setTextIfChanged(text)
        } else {
            walletNameLabel.setTextIfChanged("")
        }
        isCollapsedBalanceChangePositive = balanceChange.isPositive
        updateWalletNameAppearance()
    }

    private fun updateBalanceViews(snapshot: BalanceSnapshot?, animated: Boolean) {
        val currency = snapshot?.currency ?: WalletCore.baseCurrency
        val animateConfig = AnimateConfig(
            amount = snapshot?.amount?.toBigInteger(currency.decimalsCount),
            decimals = currency.decimalsCount,
            currency = currency.sign,
            animated = animated,
            setInstantly = true,
            forceCurrencyToRight = (currency == MBaseCurrency.RUB)
        )
        animateBalance(
            animateConfig.copy(
                animated =
                    animateConfig.animated && mode == Mode.Collapsed
            )
        )
        cardView.animateBalance(
            animateConfig.copy(
                animated =
                    animateConfig.animated && mode == Mode.Expanded
            )
        )
        updateZeroProgress(animated = animated && prevBalance != null)
        prevBalance = snapshot?.amount
    }

    private fun updateSideCardBalanceViews(animated: Boolean) {
        setOf(prevCardView, nextCardView).forEach { cardView ->
            val accountId = cardView.account?.accountId ?: return@forEach
            val currency = WalletCore.baseCurrency

            balanceScope.launch {
                val snapshot =
                    withContext(Dispatchers.Default) { fetchBalance(accountId, currency) }

                if (accountId != cardView.account?.accountId ||
                    currency != WalletCore.baseCurrency
                ) {
                    return@launch
                }
                val shownBalance = rememberBalance(accountId, snapshot)
                RevealUpdates.runOrHold(cardView, balanceRevealKey to cardView) {
                    if (accountId != cardView.account?.accountId ||
                        currency != WalletCore.baseCurrency
                    ) {
                        return@runOrHold
                    }
                    cardView.applyBalance(
                        shownBalance,
                        animated = animated && cardView.alpha > 0.05f && !isAccountSwipeGesture
                    )
                    if (cardView === this@HomeHeaderView.cardView) updateBalanceLoading()
                }
            }
        }
    }

    private fun animateBalance(animateConfig: AnimateConfig) {
        if (animateConfig.animated && prevBalance == null && animateConfig.amount != null) {
            balanceLabel.alpha = 0f
            balanceLabel.fadeIn(AnimationConstants.VERY_QUICK_ANIMATION)
        }
        balanceView.animateText(animateConfig)
    }

    val walletNameLabelSelectionHandler = Handler(Looper.getMainLooper())
    val walletNameLabelSelectionTask = Runnable {
        walletNameLabel.isSelected = true
    }

    private fun updateWalletNameMargin(balanceExpandProgress: Float) {
        val walletNameLayoutParams = walletNameView.layoutParams as? MarginLayoutParams ?: return
        val maxLabelMargin = when {
            wideHomeHeaderView -> 20.dp
            cardView.account?.accountType == MAccount.AccountType.MNEMONIC -> 104.dp
            else -> 56.dp
        }
        val labelMargin = lerp(maxLabelMargin.toFloat(), 20f.dp, balanceExpandProgress).roundToInt()
        val marginDelta = abs(walletNameLayoutParams.marginStart - labelMargin)
        if (marginDelta == 0) return
        // Skip sub-threshold relayouts mid-animation; endpoints always land exactly
        if (marginDelta < 3.dp && balanceExpandProgress != 0f && balanceExpandProgress != 1f) return
        walletNameView.layoutParams = walletNameLayoutParams.apply {
            marginStart = labelMargin
            marginEnd = labelMargin
        }
        walletNameLabel.isSelected = false
        walletNameLabelSelectionHandler.removeCallbacks(walletNameLabelSelectionTask)
        walletNameLabelSelectionHandler.postDelayed(walletNameLabelSelectionTask, 1000)
    }

    fun updateAccountName(accountName: String) {
        if (collapsedBalanceStyle != null) {
            return
        } else if (prevBalance != null) {
            walletNameLabel.setTextIfChanged(accountName)
        } else {
            walletNameLabel.setTextIfChanged("")
        }
        updateWalletNameVisibility()
    }

    fun accountRenamed(accountId: String, accountName: String) {
        cardViews.find { it.account?.accountId == accountId }?.accountRenamed(accountName)
    }

    fun updateMintIconVisibility() {
        cardView.updateMintIconVisibility()
    }

    fun updatePromotion() {
        cardView.updatePromotion()
    }

    private fun showSkeletons() {
        if (isShowingSkeletons) return
        isShowingSkeletons = true
        updateCollapsedBalanceVisibility()

        balanceSkeletonView.visibility = VISIBLE
        balanceSkeletonView.alpha = 1f
        walletNameSkeletonView.visibility = VISIBLE
        walletNameSkeletonView.alpha = 1f
        updateSkeletonViewColors()

        post {
            if (!isShowingSkeletons) return@post
            updateSkeletonMasks()
            skeletonView.startAnimating()
        }
    }

    private fun updateSkeletonViewColors() {
        balanceSkeletonView.setBackgroundColor(WColor.GroupedBackground.color, 8f.dp)
        walletNameSkeletonView.setBackgroundColor(WColor.GroupedBackground.color, 8f.dp)
    }

    private fun updateSkeletonMasks() {
        if (mode == Mode.Expanded) {
            skeletonView.applyMask(
                cardView.getSkeletonViews(),
                hashMapOf(0 to 8f.dp, 1 to 14f.dp)
            )
        } else {
            skeletonView.applyMask(
                listOf(
                    balanceSkeletonView,
                    walletNameSkeletonView
                ),
                hashMapOf(0 to 8f.dp, 1 to 8f.dp)
            )
        }
    }

    private fun hideSkeletons() {
        if (!isShowingSkeletons) return
        isShowingSkeletons = false
        updateCollapsedBalanceVisibility()
        balanceSkeletonView.fadeOut()
        walletNameSkeletonView.fadeOut(onCompletion = {
            if (!isShowingSkeletons) {
                balanceSkeletonView.visibility = GONE
                walletNameSkeletonView.visibility = GONE
            }
        })
        skeletonView.stopAnimating()
    }

    private var isHeavyAnimationIsProgress = false
    fun heavyAnimationInProgress() {
        if (isHeavyAnimationIsProgress) return
        isHeavyAnimationIsProgress = true
        WGlobalStorage.incDoNotSynchronize()
    }

    fun heavyAnimationDone() {
        if (!isHeavyAnimationIsProgress) return
        isHeavyAnimationIsProgress = false
        WGlobalStorage.decDoNotSynchronize()
    }
    // //////////////////////////////////////////////////////////////////////////////////////////////

    private val edgePaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val edgeMatrix = Matrix()
    private var edgeColor = 0
    private var leadingEdgeShader: LinearGradient? = null
    private var trailingEdgeShader: LinearGradient? = null
    private var edgeLevel = 0f
    private var edgeTarget = 0f
    private var edgeAnimator: ValueAnimator? = null
    private fun systemAnimationsEnabled(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.O || ValueAnimator.areAnimatorsEnabled()

    private fun coverFlowAllowed(): Boolean =
        WGlobalStorage.getAreAnimationsActive() && !WGlobalStorage.getIs3dCardDisabled() &&
            systemAnimationsEnabled() &&
            context.getSystemService(PowerManager::class.java)?.isPowerSaveMode != true

    private fun animateCarouselEdges(target: Float) {
        if (!coverFlowAllowed()) {
            edgeAnimator?.cancel()
            edgeAnimator = null
            edgeLevel = 0f
            edgeTarget = 0f
            invalidate()
            return
        }
        if (target == edgeTarget) return
        edgeTarget = target
        edgeAnimator?.cancel()
        edgeAnimator = ValueAnimator.ofFloat(edgeLevel, target).apply {
            duration = 240
            interpolator = android.view.animation.AccelerateDecelerateInterpolator()
            addUpdateListener {
                edgeLevel = it.animatedValue as Float
                invalidate()
            }
            start()
        }
    }

    private fun drawCarouselEdges(canvas: Canvas) {
        val sideAlpha = ((expandProgress - .9f) / .1f).coerceIn(0f, 1f)
        if (sideAlpha == 0f || cardView.width <= 0) return
        if (edgeLevel != 0f && !coverFlowAllowed()) animateCarouselEdges(0f)
        val inset = ((width - cardView.width) / 2f).coerceAtLeast(0f)
        if (inset == 0f) return
        val color =
            if (wideHomeHeaderView) WColor.Background.color else WColor.GroupedBackground.color
        if (leadingEdgeShader == null || edgeColor != color) {
            // Unit-width gradients, placed per frame through the local matrix.
            val opaque = (color and 0xFFFFFF) or 0x99000000.toInt()
            val transparent = color and 0xFFFFFF
            leadingEdgeShader = LinearGradient(
                0f,
                0f,
                1f,
                0f,
                intArrayOf(opaque, transparent),
                null,
                Shader.TileMode.CLAMP
            )
            trailingEdgeShader = LinearGradient(
                0f,
                0f,
                1f,
                0f,
                intArrayOf(transparent, opaque),
                null,
                Shader.TileMode.CLAMP
            )
            edgeColor = color
        }
        val top = cardView.y
        val bottom = top + cardView.height
        val leading = -inset * edgeLevel
        edgePaint.alpha = (255 * sideAlpha).roundToInt()
        edgeMatrix.setScale(inset, 1f)
        edgeMatrix.postTranslate(leading, 0f)
        leadingEdgeShader!!.setLocalMatrix(edgeMatrix)
        edgePaint.shader = leadingEdgeShader
        canvas.drawRect(leading, top, leading + inset, bottom, edgePaint)
        val trailing = width - inset + inset * edgeLevel
        edgeMatrix.setScale(inset, 1f)
        edgeMatrix.postTranslate(trailing, 0f)
        trailingEdgeShader!!.setLocalMatrix(edgeMatrix)
        edgePaint.shader = trailingEdgeShader
        canvas.drawRect(trailing, top, trailing + inset, bottom, edgePaint)
    }

    // Frame renderer //////////////////////////////////////////////////////////////////////////////
    private fun render() {
        layoutCardView()
        layoutBalance()
        val newHeight = collapsedMinHeight + max(0, collapsedHeight - scrollY)
        layoutParams?.let { layoutParams ->
            if (layoutParams.height != newHeight) {
                val needsLargerLayoutBounds = scrollCollapsedContent && height < newHeight
                layoutParams.height = newHeight
                if (needsLargerLayoutBounds) requestLayout()
            }
        }
        val isFullyCollapsed = collapsedHeight - scrollY <= 0
        isClickable = isFullyCollapsed
        walletNameLabel.isClickable = !isFullyCollapsed
        walletNameLabel.isLongClickable = !isFullyCollapsed
    }

    fun layoutCardView() {
        val expandProgress = this.expandProgress
        val newWidth =
            (smallCardWidth + (width - 26.dp - smallCardWidth) * expandProgress).roundToInt()
        if (newWidth <= 0) return
        if (cardView.layoutParams.width != newWidth) {
            cardView.layoutParams = cardView.layoutParams.apply {
                width = newWidth
                height = max(20, (newWidth * CARD_RATIO).toInt())
            }
        }
        val defaultCardY =
            topInset +
                19.dp +
                (WNavigationBar.DEFAULT_HEIGHT.dp - 27f.dp) * min(1f, expandProgress * 2) -
                scrollY -
                expandProgress.pow(2) * (expandedContentHeight - collapsedHeight)
        cardView.y = collapsedCardTopInsetOverride()?.let { collapsedTopInset ->
            lerp(
                collapsedTopInset + (collapsedCardTopOffsetOverride ?: 19f.dp) -
                    if (scrollCollapsedContent) scrollY else 0,
                defaultCardY,
                expandProgress
            )
        } ?: defaultCardY
        // Roundings
        cardView.setRoundingParam(cardRadius)
        // Address Container
        val actionsTransformProgress = if (expandProgress <= 0.9f) {
            0f
        } else {
            ((expandProgress - 0.9f) / 0.1f).coerceIn(0f, 1f)
        }
        cardView.updateActionsTransformProgress(actionsTransformProgress)

        balanceView.isGone = expandProgress > 0.98
        updateWalletNameVisibility()
        if (expandProgress > 0.9) {
            for (it in cardViews) {
                if (it === cardView) continue
                if (it.layoutParams.width != cardView.layoutParams.width) {
                    it.layoutParams = it.layoutParams.apply {
                        width = cardView.layoutParams.width
                        height = cardView.layoutParams.height
                    }
                }
                it.y = cardView.y
                it.alpha = actionsTransformProgress
                it.isInGoneState = false
            }

            val baseOffset = -horizontalScrollOffset
            val cardWidth = cardView.layoutParams.width
            val prevCardViewProgress = (baseOffset - cardWidth) / cardWidth
            val cardViewProgress = baseOffset / cardWidth
            val nextCardViewProgress = (baseOffset + cardWidth) / cardWidth

            val stride = cardWidth + 8.dp
            val position = baseOffset / stride
            val coverFlow = coverFlowAllowed()
            prevCardView.translationX =
                baseOffset - stride + prevCardView.setCarouselPosition(position - 1, coverFlow)
            cardView.isInGoneState = false
            cardView.translationX = baseOffset + cardView.setCarouselPosition(position, coverFlow)
            nextCardView.translationX =
                baseOffset + stride + nextCardView.setCarouselPosition(position + 1, coverFlow)
            prevCardView.isOffScreen = horizontalScrollOffset >= 0f
            nextCardView.isOffScreen = horizontalScrollOffset <= 0f
            cardView.isOffScreen = false
            val isAccountScrolling = isAccountSwipeGesture || abs(horizontalScrollOffset) > 0.5f.dp
            prevCardView.isAccountScrolling = isAccountScrolling
            cardView.isAccountScrolling = isAccountScrolling
            nextCardView.isAccountScrolling = isAccountScrolling
            cardView.isBalanceCollapsed = false
        } else {
            prevCardView.isAccountScrolling = false
            cardView.isAccountScrolling = false
            nextCardView.isAccountScrolling = false
            prevCardView.isInGoneState = true
            nextCardView.isInGoneState = true
            prevCardView.isOffScreen = true
            nextCardView.isOffScreen = true
            cardView.isInGoneState = false
            cardView.isOffScreen = false
            cardView.isBalanceCollapsed = expandProgress <= 0f
            cardView.translationX = 0f
            cardViews.forEach { it.setCarouselPosition(0f, false) }
        }

        val headerBottom = collapsedMinHeight + max(0, collapsedHeight - scrollY)
        val cardHeight = cardView.layoutParams.height
        val overflowScale = if (cardHeight > 0) {
            ((headerBottom - cardView.y) / cardHeight).coerceIn(0f, 1f)
        } else {
            1f
        }
        if (overflowScale != 1f || lastOverflowScale != 1f) {
            cardViews.forEach {
                it.pivotX = it.layoutParams.width / 2f
                it.pivotY = 0f
                it.scaleX = overflowScale
                it.scaleY = overflowScale
            }
        }
        lastOverflowScale = overflowScale
    }

    private var lastOverflowScale = 1f

    // In the collapsed header a lone zero moves down into the empty row of the daily change: 1 is moved, 0 is in place.
    // The label and the card share this value, so that their balances overlap while the card opens or closes.
    private var zeroProgress = 0f
    private var zeroTarget = 0f
    private var zeroAnimator: ValueAnimator? = null

    private fun updateZeroProgress(animated: Boolean) {
        // The tablet header has the wallet name in that row
        val target = if (collapsedBalanceStyle != null && cardView.showsOnlyZero) 1f else 0f
        val shouldAnimate = animated && WGlobalStorage.getAreAnimationsActive()
        if (!shouldAnimate || target != zeroTarget) {
            zeroTarget = target
            zeroAnimator?.cancel()
            zeroAnimator = null
            if (shouldAnimate) {
                zeroAnimator = ValueAnimator.ofFloat(zeroProgress, target).apply {
                    duration = AnimationConstants.QUICK_ANIMATION
                    interpolator = CubicBezierInterpolator.EASE_OUT_QUINT
                    addUpdateListener {
                        zeroProgress = it.animatedValue as Float
                        layoutBalance()
                    }
                    start()
                }
            } else {
                zeroProgress = target
            }
        }
        layoutBalance()
    }

    private fun layoutBalance() {
        val expandedBalanceY = (width - 32.dp) * CARD_RATIO * 0.41f - 28.dp
        val expandProgress = this.expandProgress
        balanceExpandProgress =
            if (scrollCollapsedContent) {
                1f
            } else if (scrollY > 0) {
                (1 - scrollY / 92f.dp).coerceIn(0f, 1f)
            } else {
                1f
            }
        val collapsedStyleProgress =
            if (collapsedBalanceStyle != null) {
                (1 - expandProgress) * balanceExpandProgress
            } else {
                0f
            }
        val additionalBalanceOffset = collapsedBalanceStyle?.let { style ->
            lerp(style.topOffset, 0f, expandProgress)
        } ?: 0f
        val balanceY =
            collapsedMinHeight -
                74f.dp + (balanceExpandProgress * 84f.dp) -
                (if (scrollCollapsedContent) scrollY else min(scrollY, 0)) -
                (
                    if (isExpandAllowed) {
                        (
                            expandedContentHeight - collapsedHeight + 5.5f.dp -
                                expandedBalanceY
                            ) *
                            expandProgress.pow(
                                2
                            )
                    } else {
                        0f
                    }
                    ) + additionalBalanceOffset
        val zeroOffset = (BALANCE_CHANGE_TOP_TABS_OFFSET + BALANCE_CHANGE_HEIGHT) *
            (1 - expandProgress) * zeroProgress
        balanceLabel.y = balanceY + zeroOffset
        updateCollapsedBalanceVisibility()
        balanceViewMaskWrapper.isAnimationAllowed =
            expandProgress <= 0.98f && balanceExpandProgress > 0f
        val primarySize = 18 + 18 * balanceExpandProgress + 16f * expandProgress
        val decimalsSize = 18 + 12 * balanceExpandProgress + 8f * expandProgress
        balanceView.setScale(
            lerp(
                primarySize,
                collapsedBalanceStyle?.primarySize ?: primarySize,
                collapsedStyleProgress
            ) / balanceView.primarySize,
            lerp(
                decimalsSize,
                collapsedBalanceStyle?.decimalsSize ?: decimalsSize,
                collapsedStyleProgress
            ) / balanceView.decimalsSize,
            (-1f).dp - 2.5f.dp * balanceExpandProgress + 1f.dp * expandProgress +
                BALANCE_DECIMALS_TOP_TABS_OFFSET * collapsedStyleProgress
        )
        balanceLabel.contentView.updateScale()
        balanceView.translationX =
            if (collapsedBalanceStyle != null) 0f else (-11).dp * expandProgress
        if (expandProgress > 0.9f) {
            cardViews.forEach {
                it.updatePositions(
                    balanceY - cardView.y,
                    zeroOffset,
                    expandProgress,
                    collapsedBalanceStyle,
                    collapsedStyleProgress
                )
            }
        } else {
            cardView.updatePositions(
                balanceY - cardView.y,
                zeroOffset,
                expandProgress,
                collapsedBalanceStyle,
                collapsedStyleProgress
            )
        }
        balanceLabel.setMaskPivotYPercent(1f)
        balanceLabel.setMaskScale(0.5f + balanceExpandProgress / 2f)
        walletNameView.pivotX = walletNameLabel.width.toFloat() / 2
        walletNameView.pivotY = walletNameLabel.height.toFloat() / 2
        walletNameView.scaleX = (14 + 2 * balanceExpandProgress) / 16
        walletNameView.scaleY = walletNameView.scaleX

        walletNameView.y =
            balanceY + balanceLabel.height - 12.dp + (12f * balanceExpandProgress).dp +
            (if (collapsedBalanceStyle != null) BALANCE_CHANGE_TOP_TABS_OFFSET else 0)
        updateWalletNameMargin(balanceExpandProgress)

        if (isUpdateStatusHidden) {
            updateStatusView.alpha = 0f
            updateStatusView.isGone = true
        } else {
            updateStatusView.alpha = balanceExpandProgress
            updateStatusView.isGone = balanceExpandProgress == 0f
        }

        balanceSkeletonView.pivotX = balanceSkeletonView.width.toFloat() / 2
        balanceSkeletonView.pivotY = balanceView.balanceBaseline + balanceView.offset2 * 2
        balanceSkeletonView.scaleX = balanceView.scale1
        balanceSkeletonView.scaleY = balanceView.scale1
        balanceSkeletonView.y = balanceY
        walletNameSkeletonView.pivotX = walletNameSkeletonView.width.toFloat() / 2
        walletNameSkeletonView.pivotY = walletNameSkeletonView.height.toFloat() / 2
        walletNameSkeletonView.y = walletNameView.y
    }

    fun onDestroy() {
        onAccountScrollIdle = null
        balanceView.onTotalWidthChanged = null
        balanceViewMaskWrapper.onDestroy()
        cardViews.forEach { it.onDestroy() }
        edgeAnimator?.cancel()
        heavyAnimationDone()
        onModeChange = null
        onExpandPressed = null
        onHeaderPressed = null
        onHorizontalScrollListener = null
        cancelHorizontalSettle()
        removeCallbacks(cardEffectsIdle)
        horizontalVelocity?.recycle()
        horizontalVelocity = null
        activeValueAnimator?.cancel()
        zeroAnimator?.cancel()
        springAnimation?.cancel()
        skeletonView.onDestroy()
        walletNameLabelSelectionHandler.removeCallbacks(walletNameLabelSelectionTask)
        balanceScope.cancel()
        lastShownBalances.clear()
    }

    // Horizontal Scroll Implementation ///////////////////////////////////////////////////////////

    /** Whether the cards move under the finger, rather than the collapsed header that shows its balance meanwhile */
    private val isCardSwipeGesture: Boolean
        get() = isAccountSwipeGesture && mode == Mode.Expanded

    /** Whether a swipe across the collapsed header switches wallets: on the phone, while all of the header shows */
    val canSwipeCollapsed: Boolean
        get() = scrollCollapsedContent && mode == Mode.Collapsed && expandProgress <= .05f &&
            scrollY <= 1 && (prevCardView.account != null || nextCardView.account != null)

    private val canSwipeAccounts: Boolean
        get() = if (mode == Mode.Expanded) expandProgress >= .95f else canSwipeCollapsed

    private val pageWidth: Int
        get() = if (mode == Mode.Expanded) cardView.width else width
    private val pageStride: Int
        get() = pageWidth + 8.dp

    override fun canScrollHorizontally(direction: Int): Boolean {
        if (!scrollCollapsedContent) {
            return super.canScrollHorizontally(direction)
        }
        if (!canSwipeAccounts) return false
        return when {
            direction < 0 -> prevCardView.account != null
            direction > 0 -> nextCardView.account != null
            else -> prevCardView.account != null || nextCardView.account != null
        }
    }

    // The card whose garland the current touch went down on. It gets the whole touch straight
    // away, past the views over it and wherever the finger goes, as the garland reaches above the
    // card's top edge, so a swipe along the bulbs never pages the cards.
    private var garlandTouchCard: WalletCardView? = null
    private val garlandTouchPoint = FloatArray(2)
    private val garlandTouchMatrix = Matrix()
    private val cardInverseMatrix = Matrix()

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            garlandTouchCard = cardView.takeIf {
                updateCardTouchMatrix(it)
                garlandTouchPoint[0] = event.x
                garlandTouchPoint[1] = event.y
                garlandTouchMatrix.mapPoints(garlandTouchPoint)
                it.isGarlandTouchAt(garlandTouchPoint[0], garlandTouchPoint[1])
            }
        }
        val card = garlandTouchCard ?: return super.dispatchTouchEvent(event)
        if (event.actionMasked == MotionEvent.ACTION_UP ||
            event.actionMasked == MotionEvent.ACTION_CANCEL
        ) {
            garlandTouchCard = null
        }
        val mapped = MotionEvent.obtain(event)
        try {
            updateCardTouchMatrix(card)
            mapped.transform(garlandTouchMatrix)
            card.dispatchTouchEvent(mapped)
        } finally {
            mapped.recycle()
        }
        return true
    }

    // Maps the header into the card the way a touch goes down to it: by the view's own scroll, not by the list's
    // `scrollY` the header follows, which has nothing to do with where its children are
    private fun updateCardTouchMatrix(card: WalletCardView) {
        garlandTouchMatrix.setTranslate(
            super.getScrollX() - card.left.toFloat(),
            super.getScrollY() - card.top.toFloat()
        )
        if (!card.matrix.isIdentity && card.matrix.invert(cardInverseMatrix)) {
            garlandTouchMatrix.postConcat(cardInverseMatrix)
        }
    }

    override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
        if (isCardPlaying || GarlandTouch.owns(event.downTime)) return false
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                val interrupted =
                    isAccountSwipeGesture || horizontalScrollAnimator != null ||
                        abs(horizontalScrollOffset) > .5f.dp
                cancelHorizontalSettle()
                horizontalVelocity?.recycle()
                horizontalVelocity = VelocityTracker.obtain().also { it.addMovement(event) }
                scrollerOffset = 0f
                initialTouchX = event.x + horizontalScrollOffset
                initialTouchY = event.y
                isHorizontalScrolling = interrupted
                scrollDirectionLocked = interrupted
                if (interrupted) {
                    beginHorizontalScroll()
                    parent?.requestDisallowInterceptTouchEvent(true)
                    return true
                }
            }

            MotionEvent.ACTION_MOVE -> {
                horizontalVelocity?.addMovement(event)
                if (detectHorizontalDrag(event)) return true
            }

            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                horizontalVelocity?.recycle()
                horizontalVelocity = null
                if (onTouchEnd(event.actionMasked == MotionEvent.ACTION_CANCEL)) return true
            }
        }
        return false
    }

    private fun detectHorizontalDrag(event: MotionEvent): Boolean {
        if (scrollDirectionLocked || GarlandTouch.owns(event.downTime)) return false
        val dx = abs(event.x - initialTouchX)
        val dy = abs(event.y - initialTouchY)
        if (dy > touchSlop && dy > dx) {
            scrollDirectionLocked = true
        } else if (dx > touchSlop && dx > dy && canSwipeAccounts) {
            scrollDirectionLocked = true
            isHorizontalScrolling = true
            initialTouchX = event.x + horizontalScrollOffset
            beginHorizontalScroll()
            parent?.requestDisallowInterceptTouchEvent(true)
            return true
        }
        return false
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (!isHorizontalScrolling && !canSwipeAccounts) return super.onTouchEvent(event)
        // The garland's touch never scrolls the cards, whichever way it gets here
        if (GarlandTouch.owns(event.downTime)) return true
        if (event.actionMasked != MotionEvent.ACTION_DOWN) horizontalVelocity?.addMovement(event)
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> return true

            MotionEvent.ACTION_MOVE -> {
                detectHorizontalDrag(event)
                if (isHorizontalScrolling) {
                    heavyAnimationInProgress()
                    var candidate = initialTouchX - event.x
                    // A bounded elastic edge returns through the same settling animation.
                    if ((prevCardView.account == null && candidate < 0) ||
                        (nextCardView.account == null && candidate > 0)
                    ) {
                        candidate =
                            candidate * .55f /
                            (1 + .55f * abs(candidate) / pageWidth.coerceAtLeast(1))
                    }
                    onScrollOffsetChanged(candidate)
                    return true
                }
            }

            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                val handled = onTouchEnd(event.actionMasked == MotionEvent.ACTION_CANCEL)
                horizontalVelocity?.recycle()
                horizontalVelocity = null
                if (handled) return true
            }
        }
        return super.onTouchEvent(event)
    }

    private fun onTouchEnd(cancelled: Boolean = false): Boolean {
        // Moving the header back into the list can send ACTION_CANCEL after the flick has ended
        if (cancelled && isAnimating) return false
        if (!isHorizontalScrolling && horizontalScrollOffset == 0f) return false
        horizontalVelocity?.computeCurrentVelocity(
            1000,
            ViewConfiguration.get(context).scaledMaximumFlingVelocity.toFloat()
        )
        val velocity = if (cancelled) 0f else -(horizontalVelocity?.xVelocity ?: 0f)
        val stride = pageStride
        val predicted = horizontalScrollOffset + velocity * .18f
        val hasNext = nextCardView.account != null
        val hasPrevious = prevCardView.account != null
        val destination = when {
            !cancelled && predicted > stride / 2 && hasNext -> stride.toFloat()
            !cancelled && predicted < -stride / 2 && hasPrevious -> -stride.toFloat()
            else -> 0f
        }
        isHorizontalScrolling = false
        scrollDirectionLocked = false
        parent?.requestDisallowInterceptTouchEvent(false)
        animateToTargetHorizontalOffset(destination, velocity)
        return true
    }

    private var springAnimation: SpringAnimation? = null
    private fun cancelHorizontalSettle() {
        val old = horizontalScrollAnimator
        horizontalScrollAnimator = null
        old?.cancel()
    }

    private fun animateToTargetHorizontalOffset(
        targetHorizontalOffset: Float,
        startVelocity: Float
    ) {
        cancelHorizontalSettle()
        scrollerOffset = 0f
        val from = horizontalScrollOffset
        val distance = targetHorizontalOffset - from
        if (abs(distance) < .1f || !WGlobalStorage.getAreAnimationsActive() ||
            !systemAnimationsEnabled()
        ) {
            onScrollOffsetChanged(targetHorizontalOffset)
            heavyAnimationDone()
            endHorizontalScroll()
            return
        }
        beginHorizontalScroll()
        heavyAnimationInProgress()
        val sameDirection = startVelocity * distance > 0
        val milliseconds = if (sameDirection && abs(startVelocity) > .001f) {
            minOf(280f, 3000 * abs(distance / startVelocity)).coerceAtLeast(80f)
        } else {
            280f
        }
        val tangent = if (sameDirection) {
            minOf(
                abs(startVelocity) * milliseconds / 1000,
                3 * abs(distance)
            ) *
                if (distance > 0) 1 else -1
        } else {
            0f
        }
        val animation = ValueAnimator.ofFloat(0f, 1f)
        horizontalScrollAnimator = animation
        animation.duration = milliseconds.toLong()
        animation.interpolator = LinearInterpolator()
        animation.addUpdateListener {
            if (horizontalScrollAnimator !== animation) return@addUpdateListener
            val t = it.animatedValue as Float
            val t2 = t * t
            val t3 = t2 * t
            onScrollOffsetChanged(
                from + distance * (3 * t2 - 2 * t3) + tangent * (t3 - 2 * t2 + t) + scrollerOffset
            )
        }
        animation.addListener(object : AnimatorListenerAdapter() {
            override fun onAnimationEnd(animator: Animator) {
                if (horizontalScrollAnimator !== animation) return
                horizontalScrollAnimator = null
                // The target was set for the card width at the start: a resize since leaves the card short of it
                onScrollOffsetChanged(0f)
                heavyAnimationDone()
                endHorizontalScroll()
            }
        })
        animation.start()
    }

    var changingAccountTo: String? = null
        private set
    private var scrollerOffset = 0f

    private fun onScrollOffsetChanged(value: Float) {
        if (horizontalScrollOffset == value) return
        horizontalScrollOffset = value
        if (pageWidth == 0) return
        val progress = horizontalScrollOffset / pageStride
        if (progress > 0.5 || progress < -0.5) {
            val nextAccount =
                if (progress > 0) nextCardView.account else prevCardView.account
            if (changingAccountTo == null || nextAccount?.accountId != changingAccountTo) {
                nextAccount?.accountId?.let { nextAccountId ->
                    changingAccountTo = nextAccountId
                    Haptics.play(this, HapticType.TRANSITION)
                    val rebase = (if (progress > 0) -1f else 1f) * pageStride
                    scrollerOffset += rebase
                    initialTouchX += rebase
                    horizontalScrollOffset += rebase
                    updateAccountData(nextAccount)
                    layoutCardView()
                    WalletCore.activateAccount(
                        nextAccountId,
                        notifySDK = true,
                        fromHome = true,
                        onSkipped = {
                            if (changingAccountTo == nextAccountId) changingAccountTo = null
                        }
                    ) { res, err ->
                        if (res == null || err != null) {
                            if (err?.type == MBridgeError.Type.BRIDGE_INTERRUPTED) {
                                if (changingAccountTo == nextAccountId) {
                                    changingAccountTo = null
                                    AccountStore.activeAccount?.let(::updateAccountData)
                                }
                                return@activateAccount
                            }
                            // Should not happen!
                            Logger.e(
                                Logger.LogTag.ACCOUNT,
                                LogMessage.Builder()
                                    .append(
                                        "Activation failed in home slider: $err",
                                        LogMessage.MessagePartPrivacy.PUBLIC
                                    ).build()
                            )
                            throw Exception()
                        } else {
                            WalletCore.notifyEvent(
                                WalletEvent.AccountChangedInApp(
                                    persistedAccountsModified = false
                                )
                            )
                            changingAccountTo = null
                        }
                    }
                    val progress = horizontalScrollOffset / pageStride
                    notifyVerticalOffsetChange(progress)
                    return
                }
            }
        }
        layoutCardView()
        notifyVerticalOffsetChange(progress)
    }

    private fun notifyVerticalOffsetChange(progress: Float) {
        // Read once a frame, as a swipe between cards calls this on every frame
        val configuration =
            if (wideHomeHeaderView) null else WGlobalStorage.getToolbarConfiguration()
        val hasRow = hasActionsRow(cardView.account, configuration)
        val hasNeighbourRow =
            hasActionsRow((if (progress < 0) prevCardView else nextCardView).account, configuration)
        val rowOffset = if (hasRow) ACTIONS_SWIPE_OFFSET.dp else 0f
        val neighbourRowOffset = if (hasNeighbourRow) ACTIONS_SWIPE_OFFSET.dp else 0f
        val verticalOffset = lerp(rowOffset, neighbourRowOffset, abs(progress)) - rowOffset
        val actionsFadeOutPercent = lerp(
            if (hasRow) 1f else 0f,
            if (hasNeighbourRow) 1f else 0f,
            abs(progress) * 2
        )
        onHorizontalScrollListener?.invoke(
            progress,
            verticalOffset.roundToInt(),
            actionsFadeOutPercent.coerceIn(0f, 1f)
        )
    }

    /**
     * Whether the content under the card makes room for the wallet's actions. [configuration] is null on the wide
     * header, whose row stands for every wallet but a view-only one.
     */
    private fun hasActionsRow(account: MAccount?, configuration: MToolbarConfiguration?): Boolean =
        if (configuration == null) {
            account?.isViewOnly != true
        } else {
            HomeToolbarActions.getCardItems(configuration, account).isNotEmpty()
        }
}
