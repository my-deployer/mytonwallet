package io.mywallet.app_air.uicomponents.widgets.stories

import android.animation.Animator
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF
import android.graphics.RenderEffect
import android.graphics.Shader
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.util.SizeF
import android.view.Choreographer
import android.view.Gravity
import android.view.MotionEvent
import android.view.RoundedCorner
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.ViewOutlineProvider
import android.view.ViewTreeObserver
import android.view.accessibility.AccessibilityManager
import android.view.animation.AnimationUtils
import android.view.animation.LinearInterpolator
import android.view.animation.PathInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.appcompat.widget.AppCompatImageButton
import androidx.core.animation.doOnEnd
import androidx.core.view.ViewCompat
import androidx.core.view.doOnLayout
import androidx.core.view.isVisible
import io.mywallet.app_air.icons.R
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.drawable.WRippleDrawable
import io.mywallet.app_air.uicomponents.extensions.asImage
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.PopupHelpers
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.uicomponents.widgets.IPopup
import io.mywallet.app_air.uicomponents.widgets.WButton
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.stories.StoryPlaybackState.Change
import io.mywallet.app_air.uicomponents.widgets.stories.StoryPlaybackState.PauseReason
import io.mywallet.app_air.walletbasecontext.DEBUG_MODE
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.helpers.WInterpolator
import io.mywallet.app_air.walletcontext.utils.VerticalImageSpan
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Unless [turnsByTime], the pages wait for the person, who turns them with taps on the sides, their
 * buttons, the back button that every page but the first has before its own, and the actions of a
 * screen reader. The last page then stays until the person closes the stories. Such stories take no
 * other gestures: no drag closes them, no swipe turns them and no hold pauses them.
 *
 * [actionGap] is between a page's copy and its button, in dp. [sceneBoard] is the size in dp the
 * pictures are drawn at, for pictures that fit it into the free band themselves, right down to the
 * copy: where the band is not a phone's, the copy keeps in proportion to them.
 */
@SuppressLint("ViewConstructor")
class StoriesView(
    private val window: WWindow,
    private val pages: List<StoryPage>,
    private val backgroundView: View? = null,
    backgroundColors: IntArray = DEFAULT_BACKGROUND_COLORS,
    private val turnsByTime: Boolean = true,
    private val actionGap: Int = COPY_BUTTON_GAP,
    private val sceneBoard: SizeF? = null,
    private val onCompletion: (() -> Unit)? = null
) : FrameLayout(window),
    IPopup {
    var presentationSource: StoriesPresentationSource? = null

    /** Called once the stories cover the window. */
    var onPresented: (() -> Unit)? = null

    /** Called once the stories have left the window, with everything in them. */
    var onRemoved: (() -> Unit)? = null
    private var onDismissed: (() -> Unit)? = null

    // When the stories opened, the start of the clock their pictures share across pages
    private var openedAt = 0L

    private val hasButtonOnEveryPage = pages.all { it.buttonTitle != null }

    // The current page's body as its picture changed it
    private var bodyOverride: String? = null

    private val playback = StoryPlaybackState(pages, turnsByTime)
    private var pageView: StoryPageView? = null
    private var preparedPageView: Pair<Int, StoryPageView>? = null
    private var pageAnimator: Animator? = null
    private var copyAnimator: Animator? = null
    private var transitionAnimator: Animator? = null
    private var isPresented = false

    // Whether the open has ended; the next page's heavy preparation waits for it
    private var hasOpened = false
    private var isClosing = false
    private var isCompletionDelivered = false
    private var isNextButtonVisible = false
    private var previousStatusBarLight: Boolean? = null
    private var previousBottomBarLight: Boolean? = null
    private var stageTop = 0
    private var stageBottom = 0

    // The system bars at the sides of the free band
    private var stageLeftInset = 0
    private var stageRightInset = 0

    // The height of the copy the stage leaves room for, and the shared ones of the pages with a
    // button and of those without one
    private var stageCopyHeight = 0
    private val sharedCopyHeights = mutableMapOf<SharedCopy, Int>()

    /** What the height of the tallest copy among the pages depends on. */
    private data class SharedCopy(val width: Int, val hasButton: Boolean, val scale: Float)

    // The copy's size to that of a phone's
    private var copyScale = 1f

    // The button's title and image as it last showed them, and when a page last turned by hand
    private var shownButtonPage: StoryPage? = null
    private var turnedAt = 0L

    // The screen a page's button has opened over the stories, and how far the back button is in
    private var actionScreen: WNavigationController? = null
    private var backButtonShare = 0f
    private var backButtonTarget = 0f
    private var backButtonAnimator: ValueAnimator? = null

    private val choreographer = Choreographer.getInstance()
    private var isClockRunning = false
    private var previousFrameNanos: Long? = null
    private val frameCallback = object : Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) {
            if (!isClockRunning) return
            tick(frameTimeNanos)
            if (isClockRunning) choreographer.postFrameCallback(this)
        }
    }

    private val accessibilityManager = window.getSystemService(AccessibilityManager::class.java)
    private val touchExplorationListener =
        AccessibilityManager.TouchExplorationStateChangeListener { updateEnvironment() }

    // What covers the bottom of the window: the system bar, and the minimized browser, which rests over the stories too
    private val bottomInset: Int
        get() {
            val browser =
                if (window.hasMinimizedBrowser) window.minimizedBrowser.occupiedHeight else 0
            return max(window.systemBars?.bottom ?: 0, browser)
        }
    private var measuredBottomInset = 0

    // The browser can be closed over the open stories, which changes none of their own sizes
    private val bottomInsetListener = ViewTreeObserver.OnGlobalLayoutListener {
        if (bottomInset != measuredBottomInset) requestLayout()
    }

    // The window as drawn while it moves: its four corners, top left first and clockwise, the
    // rectangle mapped onto them with its size and corner radius, the bounds they span, the
    // story's mapping onto them and what lies outside them
    private val windowCorners = FloatArray(8)
    private val rectCorners = FloatArray(8)

    // Where the open stories stand: where the app lays out for a large screen, as on a tablet, a
    // card of a phone's proportions in the middle of the window, as on iOS, with the screen blurred
    // and dimmed around it; elsewhere, a narrow window too, the whole view
    private val cardFrame = RectF()
    private var isCardLayout = false

    // The layout the resting stories last showed the screen behind and the system bars for
    private var restingCardLayout: Boolean? = null
    private val flightRect = RectF()
    private val windowMatrix = Matrix()
    private val quadValues = FloatArray(9)
    private val placement = FloatArray(3)
    private val quadMatrix = Matrix()
    private val windowOutside = Path()
    private val outsidePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_OUT)
    }
    private var isWindowShaped = false
    private var windowWidth = 0f
    private var windowHeight = 0f
    private var windowRadius = 0f
    private var windowBehind = 0f

    // What the window shows over the story: the source as the screen showed it at rest, in the
    // middle at its own proportions, as much as it shows, a pill's as one layer with the color
    // it has at rest filling the window
    private var innerPictureAlpha = 0f
    private var innerPictureScale = 1f
    private var isPictureOnColor = false
    private var innerPicture: Bitmap? = null
    private var innerPictureRadius = 0f
    private var sourceColor = Color.BLACK
    private val colorPaint = Paint()
    private val picturePaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val pictureMatrix = Matrix()

    // A source drawn of parts turns into the page part by part in place of its picture while the
    // window moves, carried by the window as it carries the stories; once the window has opened,
    // what is left of it, its card, fades out over the page
    private var morph: StoryMorph? = null
    private var leavingMorph: StoryMorph? = null
    private var morphLeave: Animator? = null
    private val morphMatrix = Matrix()
    private val morphVisible = RectF()
    private val morphSource = RectF()
    private val morphRest = RectF()

    // The window in flight, and the transition that moves the window, while one does
    private var flight: StoryFlight? = null
    private var transitionDriver: StoryFrameDriver? = null

    // The drag the window follows, how far down and across the finger has taken it, while it does
    // or the window springs back, the window's corners flowing after it and the frames they flow
    // on while the finger holds it, whether they spring back, and whether the drag hid the source,
    // which shows again if the window springs back
    private var drag: StoryDrag? = null
    private var dragDistance: Float? = null
    private var dragShift = 0f
    private var dragFlow: StoryDragFlow? = null
    private var dragDriver: StoryFrameDriver? = null
    private var isDragReturning = false
    private val dragGoal = FloatArray(8)
    private var isSourceHiddenByDrag = false

    // The screen behind the stories, as far as it has receded, and the background of the view they
    // are in, which the screen's own color stands in for as it recedes
    private val behindViews = mutableListOf<View>()
    private var behindScale = 1f
    private var behindParent: ViewGroup? = null
    private var behindParentBackground: Drawable? = null
    private val clipFrame = WindowFrame(window).apply { id = generateViewId() }
    private val flightView = FrameLayout(window).apply {
        id = generateViewId()
        pivotX = 0f
        pivotY = 0f
        // A card's corners round while it rests too
        outlineProvider = object : ViewOutlineProvider() {
            override fun getOutline(view: View, outline: Outline) {
                outline.setRoundRect(0, 0, view.width, view.height, CARD_RADIUS.dp.toFloat())
            }
        }
    }
    private val colors = backgroundColors.takeIf { it.isNotEmpty() } ?: DEFAULT_BACKGROUND_COLORS
    private val contentView = FrameLayout(window).apply {
        id = generateViewId()
        background = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, colors)
    }

    private val pageContainer = FrameLayout(window).apply { id = generateViewId() }
    private val progressView = StoryProgressView(window, pages.size).apply { id = generateViewId() }

    private val closeButton = AppCompatImageButton(window).apply {
        id = generateViewId()
        setImageResource(R.drawable.ic_close)
        imageTintList = ColorStateList.valueOf(Color.WHITE)
        scaleType = ImageView.ScaleType.CENTER
        background = null
        contentDescription = LocaleController.getString("Close")
        setOnClickListener { close() }
    }

    private val titleLabel = makeTitleLabel().apply {
        ViewCompat.setAccessibilityHeading(this, true)
        ViewCompat.addAccessibilityAction(this, LocaleController.getString("Previous")) { _, _ ->
            navigate(forward = false)
            true
        }
        ViewCompat.addAccessibilityAction(this, LocaleController.getString("Next")) { _, _ ->
            navigate(forward = true)
            true
        }
    }
    private val bodyLabel = makeBodyLabel()
    private val defaultBreakStrategy = titleLabel.breakStrategy
    private val copyColumn = makeCopyColumn(titleLabel, bodyLabel)

    // Measures the copy of pages other than the current one; never shown
    private val measuringTitleLabel by lazy { makeTitleLabel() }
    private val measuringBodyLabel by lazy { makeBodyLabel() }
    private val measuringColumn by lazy {
        makeCopyColumn(measuringTitleLabel, measuringBodyLabel)
    }
    private val copyScrollView = ScrollView(window).apply {
        id = generateViewId()
        isVerticalScrollBarEnabled = false
        overScrollMode = OVER_SCROLL_NEVER
        addView(copyColumn, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }
    private val nextButton = WButton(window, WButton.Type.PRIMARY).apply {
        buttonHeight = BUTTON_HEIGHT.dp
        customTint = NEXT_BUTTON_COLOR
        customTextColor = NEXT_BUTTON_TEXT_COLOR
        shouldCrossfadeText = !turnsByTime
        visibility = INVISIBLE
        setOnClickListener { pressNext() }
    }
    private val backButton = AppCompatImageButton(window).apply {
        id = generateViewId()
        setImageResource(R.drawable.ic_chevron_backward)
        imageTintList = ColorStateList.valueOf(Color.WHITE)
        scaleType = ImageView.ScaleType.CENTER
        background = WRippleDrawable.create((BUTTON_HEIGHT / 2f).dp).apply {
            backgroundColor = CLEAR_BUTTON_COLOR
            rippleColor = CLEAR_BUTTON_COLOR
        }
        contentDescription = LocaleController.getString("Back")
        visibility = INVISIBLE
        setOnClickListener { if (hasBackButton) navigate(forward = false) }
    }

    private val contentBlock = FrameLayout(window).apply {
        id = generateViewId()
        addView(copyScrollView, LayoutParams(MATCH_PARENT, 0, Gravity.TOP))
        addView(nextButton, LayoutParams(MATCH_PARENT, BUTTON_HEIGHT.dp, Gravity.BOTTOM))
        addView(
            backButton,
            LayoutParams(
                BUTTON_HEIGHT.dp,
                BUTTON_HEIGHT.dp,
                Gravity.BOTTOM or Gravity.START
            )
        )
    }

    init {
        id = generateViewId()
        isClickable = true
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
        backgroundView?.let {
            it.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            contentView.addView(it, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        }
        contentView.addView(pageContainer, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        contentView.addView(progressView, LayoutParams(MATCH_PARENT, PROGRESS_HEIGHT.dp))
        contentView.addView(
            closeButton,
            LayoutParams(
                CLOSE_SIZE.dp,
                CLOSE_SIZE.dp,
                Gravity.TOP or Gravity.END
            )
        )
        contentView.addView(
            contentBlock,
            LayoutParams(MATCH_PARENT, WRAP_CONTENT, Gravity.BOTTOM)
        )
        flightView.addView(contentView, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        clipFrame.addView(flightView, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        addView(clipFrame, LayoutParams(MATCH_PARENT, MATCH_PARENT))
    }

    /** [pageIndex] and [elapsed], in seconds, open the stories partway through. */
    fun present(pageIndex: Int = 0, elapsed: Double = 0.0) {
        if (isPresented) return
        isPresented = true
        playback.jump(pageIndex, elapsed)
        openedAt = AnimationUtils.currentAnimationTimeMillis()
        PopupHelpers.popupShown(this)
        window.windowView.addView(this, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        previousStatusBarLight = window.forceStatusBarLight
        previousBottomBarLight = window.forceBottomBarLight
        showCurrentPage(animated = false)
        doOnLayout { startPresentation() }
    }

    override fun onBackPressed() {
        actionScreen?.onBackPressed() ?: close()
    }

    override fun dismiss() {
        // A screen on its way over the stories closes the popups, which the stories stay under it as
        if (actionScreen?.isAttachedToWindow == false) return
        close()
    }

    /** Closes the stories as the close button does, then runs [then] once they are gone. */
    fun dismiss(then: () -> Unit) {
        if (isClosing || !isPresented) return
        onDismissed = then
        close()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        accessibilityManager?.addTouchExplorationStateChangeListener(touchExplorationListener)
        viewTreeObserver.addOnGlobalLayoutListener(bottomInsetListener)
        updateEnvironment()
    }

    override fun onDetachedFromWindow() {
        accessibilityManager?.removeTouchExplorationStateChangeListener(touchExplorationListener)
        viewTreeObserver.removeOnGlobalLayoutListener(bottomInsetListener)
        stopClock()
        stopDragFlow()
        clearBehind()
        super.onDetachedFromWindow()
        onRemoved?.invoke()
    }

    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility)
        setPaused(visibility != VISIBLE, PauseReason.BACKGROUND)
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val insets = window.systemBars
        if (measuredBottomInset != bottomInset) {
            measuredBottomInset = bottomInset
            // Margins alone do not have it laid out anew in a window of the same size
            contentBlock.requestLayout()
        }
        val screenWidth = MeasureSpec.getSize(widthMeasureSpec)
        val screenHeight = MeasureSpec.getSize(heightMeasureSpec)
        isCardLayout = window.isWideLayout &&
            min(screenWidth, screenHeight) >= CARD_LAYOUT_SMALLEST_WIDTH.dp
        measureCard(
            screenWidth,
            screenHeight,
            insets?.left ?: 0,
            insets?.top ?: 0,
            insets?.right ?: 0,
            measuredBottomInset
        )
        val width = cardFrame.width().roundToInt()
        val height = cardFrame.height().roundToInt()
        (flightView.layoutParams as LayoutParams).apply {
            this.width = width
            this.height = height
            gravity = Gravity.TOP or Gravity.LEFT
            setMargins(cardFrame.left.roundToInt(), cardFrame.top.roundToInt(), 0, 0)
        }
        flightView.clipToOutline = isCardLayout
        // A card sits clear of the system bars, with room of its own at its top and bottom
        val left = if (isCardLayout) 0 else insets?.left ?: 0
        val top = if (isCardLayout) CARD_TOP_INSET.dp else insets?.top ?: 0
        val right = if (isCardLayout) 0 else insets?.right ?: 0
        val bottom = if (isCardLayout) CARD_BOTTOM_INSET.dp else measuredBottomInset
        val gutter = GUTTER.dp
        (progressView.layoutParams as LayoutParams).setMargins(
            left + gutter,
            top + PROGRESS_TOP.dp,
            right + gutter,
            0
        )
        // Only the 24 dp icon counts for the spacing
        val closeInset = (CLOSE_SIZE - CLOSE_ICON_SIZE).dp / 2
        (closeButton.layoutParams as LayoutParams).apply {
            val side = if (layoutDirection == LAYOUT_DIRECTION_RTL) Gravity.LEFT else Gravity.RIGHT
            gravity = Gravity.TOP or side
            setMargins(
                left + gutter - closeInset,
                top + (PROGRESS_TOP + PROGRESS_HEIGHT + 16).dp - closeInset,
                right + gutter - closeInset,
                0
            )
        }
        val blockWidth = max(1, width - left - right - 2 * gutter)
        // The copy, or the button under it, ends 58 above the screen's bottom, navigation bar
        // included, and the copy grows up from there. Buttons that every page has stand lower.
        val isLandscape = width > height
        val actionSpace = if (isNextButtonVisible) (BUTTON_HEIGHT + actionGap).dp else 0
        val bottomSpace = if (isLandscape) {
            bottom + LANDSCAPE_COPY_BOTTOM.dp
        } else {
            val least = when {
                !hasButtonOnEveryPage -> COPY_BOTTOM
                isCardLayout -> 0
                else -> ACTION_BOTTOM
            }
            max(least.dp, bottom + NAVIGATION_BAR_GAP.dp)
        }
        val closeBottom = top + (PROGRESS_TOP + PROGRESS_HEIGHT + 16 + CLOSE_SIZE).dp - closeInset
        updateCopyScale(
            width - left - right,
            height - bottomSpace - actionSpace - closeBottom,
            isCardLayout || height < width * LEAST_PHONE_ASPECT
        )
        layOutBackButton()
        copyColumn.measure(
            MeasureSpec.makeMeasureSpec(blockWidth, MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
        )
        val available = max(actionSpace, height - top - bottomSpace - 97.dp)
        val copyHeight = min(copyColumn.measuredHeight, available - actionSpace)
        (contentBlock.layoutParams as LayoutParams).apply {
            this.height = copyHeight + actionSpace
            setMargins(left + gutter, 0, right + gutter, bottomSpace)
        }
        // Pages without a button leave room for the tallest copy among them, so the picture stays
        // put when a one-line body follows a two-line one, and so do pages with one
        stageLeftInset = left
        stageRightInset = right
        val hasButton = pages.getOrNull(playback.index)?.buttonTitle != null
        val sharedHeight = sharedCopyHeight(SharedCopy(blockWidth, hasButton, copyScale))
        stageCopyHeight = max(copyHeight, min(sharedHeight, available - actionSpace)) + actionSpace

        copyScrollView.layoutParams.height = copyHeight
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    }

    // Where the stories stand in a view [screenWidth] by [screenHeight] whose system bars take the
    // given insets: on a tablet a card of a phone's proportions as large as fits 24 dp inside the
    // rest, at most 1080 dp tall, in its middle, as on iOS; elsewhere the whole view
    private fun measureCard(
        screenWidth: Int,
        screenHeight: Int,
        insetLeft: Int,
        insetTop: Int,
        insetRight: Int,
        insetBottom: Int
    ) {
        if (!isCardLayout) {
            cardFrame.set(0f, 0f, screenWidth.toFloat(), screenHeight.toFloat())
            return
        }
        val margin = CARD_MARGIN.dp
        val availableWidth = max(1, screenWidth - insetLeft - insetRight - 2 * margin)
        val availableHeight = max(1, screenHeight - insetTop - insetBottom - 2 * margin)
        val cardHeight = minOf(
            CARD_MAX_HEIGHT.dp,
            availableHeight,
            (availableWidth / CARD_ASPECT).toInt()
        ).coerceAtLeast(1)
        val cardWidth = max(1, (cardHeight * CARD_ASPECT).roundToInt())
        val left = insetLeft + (screenWidth - insetLeft - insetRight - cardWidth) / 2
        val top = insetTop + (screenHeight - insetTop - insetBottom - cardHeight) / 2
        cardFrame.set(
            left.toFloat(),
            top.toFloat(),
            (left + cardWidth).toFloat(),
            (top + cardHeight).toFloat()
        )
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        stageTop = closeButton.bottom
        stageBottom =
            contentBlock.bottom - stageCopyHeight - if (sceneBoard == null) STAGE_COPY_GAP.dp else 0
        for (i in 0 until pageContainer.childCount) {
            (pageContainer.getChildAt(i) as? StoryPageView)?.scene?.let(::setStage)
        }
        // A window that turns wide enough for a card, or too narrow for one, while the stories rest
        // open gets the screen behind and the system bars of its new layout; a moving window sets
        // them as it ends
        val isMoving = isClosing || isDragging || isDragReturning || isTransitioning
        if (restingCardLayout != isCardLayout && hasOpened && !isMoving) showBehindAtRest()
    }

    private fun setStage(scene: StorySceneView) {
        scene.setStage(stageTop, stageBottom, stageLeftInset, stageRightInset)
    }

    // Keeps the copy in proportion to the picture, whose board takes what the copy leaves of a room
    // [width] by [height] for the two of them. A phone's copy has the size the person has set.
    private fun updateCopyScale(width: Int, height: Int, isScaled: Boolean) {
        var scale = 1f
        if (sceneBoard != null && isScaled) {
            val copy =
                SharedCopy((sceneBoard.width - 2 * GUTTER).roundToInt().dp, isNextButtonVisible, 1f)
            scale = min(
                width / sceneBoard.width.dp,
                height / (sceneBoard.height.dp + sharedCopyHeight(copy))
            ).coerceAtLeast(MIN_COPY_SCALE)
        }
        if (abs(scale - copyScale) <= COPY_SCALE_STEP) return
        copyScale = scale
        updateCopy()
    }

    private fun tick(frameTimeNanos: Long) {
        val interval = previousFrameNanos?.let { (frameTimeNanos - it) / 1e9 } ?: 0.0
        previousFrameNanos = frameTimeNanos
        apply(playback.advance(interval), isAutomatic = true)
        progressView.update(playback.index, playback.progress)
        updateSceneTime()
    }

    private fun updateSceneTime() {
        pageView?.scene?.setTime(if (isSceneMoving) playback.elapsed else null)
    }

    // Scenes show their last frame while the stories hold for a screen reader, and in debug builds
    // while system animations are off, so E2E runs get an idle main thread
    private val isSceneMoving: Boolean
        get() = WGlobalStorage.getAreAnimationsActive() &&
            accessibilityManager?.isTouchExplorationEnabled != true &&
            (
                !DEBUG_MODE || Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
                    ValueAnimator.areAnimatorsEnabled()
                )

    private fun setPaused(paused: Boolean, reason: PauseReason) {
        playback.setPaused(paused, reason)
        previousFrameNanos = null
        if (playback.isPaused || !isAttachedToWindow) stopClock() else startClock()
    }

    private fun startClock() {
        if (isClockRunning) return
        isClockRunning = true
        choreographer.postFrameCallback(frameCallback)
    }

    private fun stopClock() {
        isClockRunning = false
        choreographer.removeFrameCallback(frameCallback)
    }

    private fun updateEnvironment() {
        setPaused(
            accessibilityManager?.isTouchExplorationEnabled == true,
            PauseReason.ACCESSIBILITY
        )
        updateSceneTime()
    }

    /**
     * [isContinuing] swaps the pages in one frame, without the sweep: the new page's picture starts
     * as the previous one ended.
     */
    private fun showCurrentPage(
        animated: Boolean,
        forward: Boolean = true,
        isContinuing: Boolean = false
    ) {
        val page = pages.getOrNull(playback.index) ?: return
        setPaused(false, PauseReason.SCROLLING)
        setPaused(false, PauseReason.INTERACTION)
        pageAnimator?.end()
        val previous = pageView
        val prepared = preparedPageView
        preparedPageView = null
        val next = prepared?.takeIf { it.first == playback.index }?.second
            ?: makePageView(page).also {
                pageContainer.addView(it, LayoutParams(MATCH_PARENT, MATCH_PARENT))
            }
        if (prepared != null && prepared.second !== next) pageContainer.removeView(prepared.second)
        next.alpha = 1f
        next.bringToFront()
        previous?.isCurrent = false
        next.isCurrent = true
        bodyOverride = null
        next.scene?.setContinuing(isContinuing, stageTop, stageBottom)
        pageView = next
        updateSceneTime()
        val shouldAnimate = animated && previous != null && pageContainer.width > 0 &&
            WGlobalStorage.getAreAnimationsActive()
        if (shouldAnimate && !isContinuing) {
            val isRTL = (layoutDirection == LAYOUT_DIRECTION_RTL) != !forward
            val width = pageContainer.width.toFloat()
            val from = if (isRTL) -4 * width else width
            val to = if (isRTL) 0f else -3 * width
            next.isSweepRTL = isRTL
            next.sweepOffset = from
            val index = playback.index
            pageAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
                duration = PAGE_TRANSITION_DURATION
                interpolator = WInterpolator.easeInOut
                addUpdateListener {
                    val progress = it.animatedValue as Float
                    next.sweepOffset = from + (to - from) * progress
                    if (next.scene?.sharesBackground != true) previous.alpha = 1 - progress
                }
                doOnEnd {
                    next.sweepOffset = null
                    removePagesUnder(next)
                    pageAnimator = null
                    if (playback.index == index) prepareNextPage()
                }
                start()
            }
        } else {
            removePagesUnder(next)
            if (isContinuing || !turnsByTime) prepareNextPage()
        }
        changeCopy(shouldAnimate)
        progressView.update(playback.index, playback.progress)
        requestLayout()
        if (animated && accessibilityManager?.isTouchExplorationEnabled == true) {
            titleLabel.announceForAccessibility(
                page.title.ifEmpty {
                    next.scene?.contentDescription
                }
            )
        }
    }

    /** The pages that gave way to [page] stay until its picture covers them. */
    private fun removePagesUnder(page: StoryPageView) {
        val remove = {
            for (index in pageContainer.indexOfChild(page) - 1 downTo 0) {
                val view = pageContainer.getChildAt(index)
                if (view !== preparedPageView?.second) pageContainer.removeView(view)
            }
        }
        page.scene?.doOnCovering(remove) ?: remove()
    }

    private fun prepareNextPage() {
        val index = playback.index + 1
        val page = pages.getOrNull(index) ?: return
        if (preparedPageView?.first == index || pageView == null || !hasOpened ||
            (turnsByTime && !WGlobalStorage.getAreAnimationsActive())
        ) {
            return
        }
        preparedPageView?.second?.let(pageContainer::removeView)
        val next = makePageView(page).apply { alpha = 0f }
        // Without motion the page shows at once, so it has to look finished already
        if (!turnsByTime && !isSceneMoving) next.scene?.setTime(null)
        pageContainer.addView(next, 0, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        preparedPageView = index to next
    }

    private fun makePageView(page: StoryPage) = StoryPageView(context, page).also { view ->
        view.scene?.let(::setStage)
        view.scene?.setTime(0.0)
        view.scene?.onHoldPage = { isHeld ->
            if (pageView === view) setPaused(isHeld, PauseReason.INTERACTION)
        }
        view.scene?.onCloseStories = { then -> dismiss(then) }
        view.scene?.openedAt = openedAt
        view.scene?.onBodyChange = { text ->
            if (pageView === view) {
                bodyOverride = text
                bodyLabel.text = text
            }
        }
    }

    private fun makeTitleLabel() = WLabel(window).apply {
        setStyle(TITLE_SIZE, WFont.Bold)
        setLineHeight(TITLE_LINE_HEIGHT)
        setTextColor(Color.WHITE)
        gravity = Gravity.CENTER_HORIZONTAL
    }

    private fun makeBodyLabel() = WLabel(window).apply {
        setStyle(BODY_SIZE)
        setLineHeight(BODY_LINE_HEIGHT)
        setTextColor(Color.WHITE)
        gravity = Gravity.CENTER_HORIZONTAL
    }

    private fun makeCopyColumn(title: WLabel, body: WLabel) = LinearLayout(window).apply {
        id = generateViewId()
        orientation = LinearLayout.VERTICAL
        addView(title, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        addView(body, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }

    /** The tallest copy, title and body, among the pages with a button or among those without one. */
    private fun sharedCopyHeight(copy: SharedCopy) = sharedCopyHeights.getOrPut(copy) {
        // The labels take their layout parameters from the column, so it comes first
        val column = measuringColumn
        pages.filter { (it.buttonTitle != null) == copy.hasButton }.maxOfOrNull { page ->
            showCopy(page, page.body, copy.scale, measuringTitleLabel, measuringBodyLabel)
            column.measure(
                MeasureSpec.makeMeasureSpec(copy.width, MeasureSpec.EXACTLY),
                MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
            )
            column.measuredHeight
        } ?: 0
    }

    private fun updateCopy() {
        val page = pages.getOrNull(playback.index) ?: return
        showCopy(page, bodyOverride ?: page.body, copyScale, titleLabel, bodyLabel)
    }

    // Shows [page]'s title and [body] in the labels at [scale] of their size on a phone
    private fun showCopy(
        page: StoryPage,
        body: String,
        scale: Float,
        titleLabel: WLabel,
        bodyLabel: WLabel
    ) {
        val titleScale = scale * if (page.isTitleCaption) CAPTION_SIZE / TITLE_SIZE else 1f
        titleLabel.setStyle(TITLE_SIZE * titleScale, WFont.Bold)
        bodyLabel.setStyle(BODY_SIZE * scale)
        page.makeTypeface?.let { makeTypeface ->
            titleLabel.typeface = makeTypeface(CUSTOM_TITLE_WEIGHT)
            bodyLabel.typeface = makeTypeface(CUSTOM_BODY_WEIGHT)
            // Such a typeface has all the letters, so the system's fonts behind it must not stretch the lines
            for (label in listOf(titleLabel, bodyLabel)) {
                label.includeFontPadding = false
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    label.isFallbackLineSpacing = false
                }
            }
        }
        titleLabel.setLineHeight(TITLE_LINE_HEIGHT * titleScale)
        bodyLabel.setLineHeight(BODY_LINE_HEIGHT * scale)
        titleLabel.setTextColor(if (page.isTitleCaption) CAPTION_COLOR else Color.WHITE)
        titleLabel.breakStrategy =
            if (page.isTitleCaption) Layout.BREAK_STRATEGY_BALANCED else defaultBreakStrategy
        titleLabel.text = page.title
        titleLabel.isVisible = page.title.isNotEmpty()
        bodyLabel.text = body
        bodyLabel.isVisible = body.isNotEmpty()
        (bodyLabel.layoutParams as LinearLayout.LayoutParams).topMargin =
            if (page.title.isEmpty()) 0 else (COPY_LINES_GAP * scale).dp.roundToInt()
    }

    /**
     * The old copy, and the button if the new page has none, stays where it was and fades out;
     * the new one, laid out unseen, fades in a little later, rising into place. A button both
     * pages have stays, its title crossfading.
     */
    private fun changeCopy(animated: Boolean) {
        copyAnimator?.end()
        val page = pages.getOrNull(playback.index)
        val hadButton = isNextButtonVisible
        val hasButton = page?.buttonTitle != null
        val leaving = if (animated) {
            listOfNotNull(
                freeze(copyScrollView),
                if (hadButton && !hasButton) freeze(nextButton) else null
            )
        } else {
            emptyList()
        }
        updateCopy()
        copyScrollView.scrollTo(0, 0)
        if (page != null && hasButton) updateButton(page, animated && hadButton)
        isNextButtonVisible = hasButton
        nextButton.visibility = if (hasButton) VISIBLE else INVISIBLE
        updateBackButton(animated)
        if (!animated) return
        val isButtonComing = hasButton && !hadButton
        val coming = listOfNotNull(copyScrollView, nextButton.takeIf { isButtonComing })
        val rise = COPY_RISE.dp.toFloat()
        coming.forEach {
            it.alpha = 0f
            it.translationY = rise
        }
        val duration = COPY_IN_DELAY + COPY_IN_DURATION
        copyAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
            this.duration = duration.toLong()
            interpolator = LinearInterpolator()
            addUpdateListener {
                val time = it.animatedFraction * duration
                val out = 1 - min(1f, time / COPY_OUT_DURATION)
                leaving.forEach { view -> view.alpha = out }
                val progress = ((time - COPY_IN_DELAY) / COPY_IN_DURATION).coerceIn(0f, 1f)
                val eased = COPY_IN_EASING.getInterpolation(progress)
                coming.forEach { view ->
                    view.alpha = eased
                    view.translationY = rise * (1 - eased)
                }
            }
            doOnEnd {
                leaving.forEach(contentView::removeView)
                coming.forEach { view ->
                    view.alpha = 1f
                    view.translationY = 0f
                }
                copyAnimator = null
            }
            start()
        }
    }

    private fun updateButton(page: StoryPage, animated: Boolean) {
        val shown = shownButtonPage
        shownButtonPage = page
        nextButton.customTint = when (val style = page.buttonStyle) {
            StoryPage.ButtonStyle.Pale -> NEXT_BUTTON_COLOR
            StoryPage.ButtonStyle.Clear -> CLEAR_BUTTON_COLOR
            is StoryPage.ButtonStyle.Filled -> style.color
        }
        nextButton.customTextColor =
            if (page.buttonStyle == StoryPage.ButtonStyle.Pale) {
                NEXT_BUTTON_TEXT_COLOR
            } else {
                Color.WHITE
            }
        if (shown != null && shown.buttonTitle == page.buttonTitle &&
            shown.makeButtonIcon === page.makeButtonIcon
        ) {
            return
        }
        val title = SpannableStringBuilder(page.buttonTitle)
        page.makeButtonIcon?.invoke(context)?.let { icon ->
            icon.setBounds(0, 0, icon.intrinsicWidth, icon.intrinsicHeight)
            // The view knows its own direction only after the first measuring
            val isRTL = LocaleController.isRTL
            val span =
                VerticalImageSpan(
                    icon,
                    shouldFlipForRTL = isRTL && icon.isAutoMirrored,
                    startPadding = BUTTON_ICON_GAP.dp,
                    isRTL = isRTL
                )
            title.append(" ", span, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        nextButton.setText(title, animated)
        nextButton.contentDescription = page.buttonTitle
    }

    private val hasBackButton: Boolean get() = !turnsByTime && playback.index > 0

    /** Shows or hides the back button before the page's button, which makes room for it. */
    private fun updateBackButton(animated: Boolean) {
        val target = if (hasBackButton) 1f else 0f
        backButton.importantForAccessibility =
            if (hasBackButton) IMPORTANT_FOR_ACCESSIBILITY_YES else IMPORTANT_FOR_ACCESSIBILITY_NO
        // Another page turned while the button comes in lets it come in
        if (backButtonTarget == target) return
        backButtonTarget = target
        backButtonAnimator?.cancel()
        backButtonAnimator = null
        if (!animated) {
            backButtonShare = target
            layOutBackButton()
            return
        }
        backButtonAnimator = ValueAnimator.ofFloat(backButtonShare, target).apply {
            duration = BACK_BUTTON_DURATION
            interpolator = WInterpolator.easeInOut
            addUpdateListener {
                backButtonShare = it.animatedValue as Float
                layOutBackButton()
                nextButton.requestLayout()
            }
            start()
        }
    }

    private fun layOutBackButton() {
        backButton.visibility = if (backButtonShare > 0f) VISIBLE else INVISIBLE
        backButton.alpha = backButtonShare
        // A margin at the start would wait for the parameters to be set anew
        val room = ((BUTTON_HEIGHT + BACK_BUTTON_GAP).dp * backButtonShare).roundToInt()
        (nextButton.layoutParams as LayoutParams).apply {
            if (LocaleController.isRTL) rightMargin = room else leftMargin = room
        }
    }

    /** A picture of [view] where it is now, over the stories, that stays put as they change. */
    private fun freeze(view: View): View? {
        if (view.width == 0 || view.height == 0 || !view.isShown) return null
        val picture = view.asImage() ?: return null
        val location = IntArray(2).also(view::getLocationInWindow)
        val origin = IntArray(2).also(contentView::getLocationInWindow)
        val scale = max(MIN_SCALE, flightView.scaleX)
        return ImageView(context).apply {
            setImageBitmap(picture)
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            translationX = (location[0] - origin[0]) / scale
            translationY = (location[1] - origin[1]) / scale
            contentView.addView(
                this,
                LayoutParams(view.width, view.height, Gravity.TOP or Gravity.LEFT)
            )
        }
    }

    private fun navigate(forward: Boolean) {
        if (isClosing || isDragging || isTransitioning) {
            return
        }
        previousFrameNanos = null
        apply(if (forward) playback.next() else playback.previous(), forward)
    }

    /** Moves on to the next page, or opens the page's own screen. */
    private fun pressNext() {
        val makeScreen = pages.getOrNull(playback.index)?.makeActionScreen
        if (makeScreen == null) {
            navigate(forward = true)
            return
        }
        // A press this soon after a page turned was meant for the page before it
        val isMeantForPage = AnimationUtils.currentAnimationTimeMillis() - turnedAt > ACTION_DELAY
        if (isClosing || isDragging || isTransitioning || actionScreen != null || !isMeantForPage) {
            return
        }
        val screen = makeScreen() ?: return
        actionScreen = screen
        setPaused(true, PauseReason.ACTION_SCREEN)
        screen.addOnAttachStateChangeListener(object : OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(view: View) {}

            override fun onViewDetachedFromWindow(view: View) {
                screen.removeOnAttachStateChangeListener(this)
                actionScreen = null
                setPaused(false, PauseReason.ACTION_SCREEN)
            }
        })
        window.present(screen)
    }

    /** [isAutomatic]: the page's time ran out, rather than a tap or a swipe. */
    private fun apply(change: Change, forward: Boolean = true, isAutomatic: Boolean = false) {
        when (change) {
            Change.NONE -> {}

            Change.PAGE -> {
                turnedAt = AnimationUtils.currentAnimationTimeMillis()
                showCurrentPage(
                    animated = true,
                    forward = forward,
                    isContinuing = isAutomatic && forward
                )
            }

            Change.COMPLETED -> {
                close()
                if (!isCompletionDelivered) {
                    isCompletionDelivered = true
                    onCompletion?.invoke()
                }
            }
        }
    }

    // A control, a button or the picture's own, takes its touches whole: no tap, hold or swipe
    private enum class TouchArea { CONTROL, COPY, STAGE }

    private var touchArea = TouchArea.STAGE
    private var isTouchOutside = false
    private var downX = 0f
    private var downY = 0f
    private var isTapCandidate = false
    private var isHolding = false
    private var isDragging = false
    private var velocityTracker: VelocityTracker? = null
    private val touchSlop = ViewConfiguration.get(window).scaledTouchSlop
    private val holdRunnable = Runnable {
        isHolding = true
        isTapCandidate = false
        setPaused(true, PauseReason.TOUCH)
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (isClosing) return true
        // While the window moves, only the close button works
        if (isTransitioning) {
            if (event.actionMasked == MotionEvent.ACTION_DOWN && closeButton.contains(event)) {
                close()
            }
            return true
        }
        // Around a card, the dimmed screen takes no touches
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            isTouchOutside = isCardLayout && !cardFrame.contains(event.x, event.y)
        }
        if (isTouchOutside) return true
        velocityTracker?.addMovement(event)
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                velocityTracker?.recycle()
                velocityTracker = VelocityTracker.obtain().apply { addMovement(event) }
                downX = event.x
                downY = event.y
                isHolding = false
                touchArea = when {
                    closeButton.contains(event) ||
                        (isNextButtonVisible && nextButton.contains(event)) ||
                        (hasBackButton && backButton.contains(event)) ||
                        isSceneControl(event) ->
                        TouchArea.CONTROL

                    copyScrollView.contains(event) && isCopyScrollable() -> TouchArea.COPY

                    else -> TouchArea.STAGE
                }
                isTapCandidate = touchArea == TouchArea.STAGE &&
                    (turnsByTime || !isNearButton(event))
                if (touchArea != TouchArea.CONTROL && turnsByTime) {
                    postDelayed(holdRunnable, HOLD_DELAY)
                }
            }

            MotionEvent.ACTION_POINTER_DOWN -> if (!turnsByTime) isTapCandidate = false

            MotionEvent.ACTION_MOVE -> {
                val dx = event.x - downX
                val dy = event.y - downY
                if (isDragging) {
                    setDrag(dx, max(0f, dy))
                    return true
                }
                if (touchArea != TouchArea.CONTROL) {
                    if (!isHolding &&
                        hypot(dx, dy) > HOLD_ALLOWABLE_MOVEMENT.dp
                    ) {
                        removeCallbacks(holdRunnable)
                    }
                    if (abs(dx) > touchSlop || abs(dy) > touchSlop) isTapCandidate = false
                    if (turnsByTime && touchArea == TouchArea.STAGE && dy > touchSlop &&
                        dy > abs(dx)
                    ) {
                        beginDrag(event)
                        return true
                    }
                    if (touchArea == TouchArea.COPY && abs(dy) > touchSlop && abs(dy) > abs(dx)) {
                        setPaused(true, PauseReason.SCROLLING)
                    }
                }
            }

            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                removeCallbacks(holdRunnable)
                val isUp = event.actionMasked == MotionEvent.ACTION_UP
                val tracker = velocityTracker
                tracker?.computeCurrentVelocity(1000)
                val velocityX = tracker?.xVelocity ?: 0f
                val velocityY = tracker?.yVelocity ?: 0f
                tracker?.recycle()
                velocityTracker = null
                if (isDragging) {
                    endDrag(max(0f, event.y - downY), velocityX, velocityY, isUp)
                    return true
                }
                super.dispatchTouchEvent(event)
                if (isUp && touchArea != TouchArea.CONTROL && !isHolding) {
                    handleRelease(event, velocityX)
                }
                isHolding = false
                setPaused(false, PauseReason.TOUCH)
                setPaused(false, PauseReason.SCROLLING)
                return true
            }
        }
        super.dispatchTouchEvent(event)
        return true
    }

    private fun handleRelease(event: MotionEvent, velocityX: Float) {
        val dx = event.x - downX
        val dy = event.y - downY
        val isRTL = layoutDirection == LAYOUT_DIRECTION_RTL
        if (turnsByTime && abs(dx) > abs(dy) &&
            (
                abs(dx) > SWIPE_DISTANCE.dp ||
                    (abs(dx) > touchSlop && abs(velocityX) > SWIPE_VELOCITY.dp)
                )
        ) {
            navigate(forward = (dx < 0) != isRTL)
            return
        }
        val isLongPress = event.eventTime - event.downTime > ViewConfiguration.getLongPressTimeout()
        if (!isTapCandidate || (!turnsByTime && isLongPress)) return
        val isLeading = event.x < cardFrame.centerX()
        navigate(forward = isLeading == isRTL)
    }

    /** Whether a touch that missed a button by a little was still meant for it. */
    private fun isNearButton(event: MotionEvent): Boolean {
        val reach = BUTTON_MISS_DISTANCE.dp
        return closeButton.contains(event, reach) ||
            (isNextButtonVisible && nextButton.contains(event, reach)) ||
            (hasBackButton && backButton.contains(event, reach))
    }

    /** Whether [event] is on the view, or at most [reach] pixels away from it. */
    private fun View.contains(event: MotionEvent, reach: Int = 0): Boolean {
        if (!isShown) return false
        val location = IntArray(2).also(::getLocationInWindow)
        val origin = IntArray(2).also(this@StoriesView::getLocationInWindow)
        val x = event.x + origin[0] - location[0]
        val y = event.y + origin[1] - location[1]
        return x >= -reach && y >= -reach && x < width + reach && y < height + reach
    }

    private fun isSceneControl(event: MotionEvent): Boolean {
        val scene = pageView?.scene?.takeIf { it.isShown } ?: return false
        val location = IntArray(2).also(scene::getLocationInWindow)
        val origin = IntArray(2).also(::getLocationInWindow)
        return scene.isControl(event.x + origin[0] - location[0], event.y + origin[1] - location[1])
    }

    private fun isCopyScrollable() =
        copyScrollView.canScrollVertically(1) || copyScrollView.canScrollVertically(-1)

    private fun beginDrag(event: MotionEvent) {
        removeCallbacks(holdRunnable)
        isDragging = true
        isTapCandidate = false
        setPaused(true, PauseReason.DISMISSAL)
        val cancel = MotionEvent.obtain(event).apply { action = MotionEvent.ACTION_CANCEL }
        super.dispatchTouchEvent(cancel)
        cancel.recycle()
        // The screen behind shows as the window shrinks, so the source hides there from the start,
        // again if its list showed it under the stories; it shows again only if the drag hid it
        val source = presentationSource
        if (source != null && source.resolve(this) != null) {
            isSourceHiddenByDrag = isSourceHiddenByDrag || !source.isHidden
            source.hide()
        }
        drag = StoryDrag(
            cardFrame.width(),
            cardFrame.height(),
            resources.displayMetrics.density,
            dragCornerRadius(),
            downX - cardFrame.left,
            downY - cardFrame.top
        )
        cornersOf(fullScreen(), dragGoal)
        dragFlow = StoryDragFlow(dragGoal, resources.displayMetrics.density)
        setDrag(event.x - downX, max(0f, event.y - downY))
    }

    /**
     * The window follows the finger across and down, shrinking to 70 % at most around where the
     * finger took it, its corners rounding, as the screen behind comes back in proportion. It stays
     * whole on the screen. Its corners flow after the finger on springs of their own, the ones
     * nearest it faster, so it bends while the finger moves and stands square once it rests.
     */
    private fun setDrag(shift: Float, distance: Float) {
        val drag = drag ?: return
        val flow = dragFlow ?: return
        dragShift = shift
        dragDistance = distance
        cornersOf(measureDragged(drag, shift, distance), dragGoal)
        flow.follow(dragGoal, downX + shift, downY + distance)
        if (dragDriver != null) return
        var previous = 0.0
        val driver = StoryFrameDriver(DRAG_FLOW_LIMIT, { seconds ->
            val isResting = stepDragFlow(flow, seconds - previous, seconds >= DRAG_FLOW_LIMIT)
            previous = seconds
            isResting
        }) { dragDriver = null }
        dragDriver = driver
        driver.start()
    }

    // Moves the dragged window's corners on by [interval] seconds, or to their places at once if
    // [settles], draws them, and tells whether they rest there
    private fun stepDragFlow(flow: StoryDragFlow, interval: Double, settles: Boolean): Boolean {
        val isResting = if (settles) {
            flow.settle()
            true
        } else {
            flow.step(interval)
        }
        flow.corners.copyInto(windowCorners)
        val windowWidth = measureQuadWidth(windowCorners)
        val scale = windowWidth / max(1f, cardFrame.width())
        val drag = drag
        // A card keeps its rounded corners
        val radius = drag?.measureRadius(scale) ?: 0f
        applyWindow(
            windowWidth,
            cardFrame.height() * scale,
            if (isCardLayout) max(radius, CARD_RADIUS.dp.toFloat()) else radius,
            drag?.measureBehind(scale) ?: 1f
        )
        return isResting
    }

    // The window a drag measures, [shift] across and [distance] down, where the stories stand
    private fun measureDragged(drag: StoryDrag, shift: Float, distance: Float): StoryWindow {
        val window = drag.measure(shift, distance)
        return StoryWindow(
            cardFrame.left + window.left,
            cardFrame.top + window.top,
            window.width,
            window.height,
            if (isCardLayout) max(window.radius, CARD_RADIUS.dp.toFloat()) else window.radius,
            window.behind
        )
    }

    private fun stopDragFlow() {
        dragDriver?.stop()
        dragDriver = null
    }

    private fun endDrag(distance: Float, velocityX: Float, velocityY: Float, isUp: Boolean) {
        isDragging = false
        isHolding = false
        setPaused(false, PauseReason.TOUCH)
        if (isUp &&
            (
                distance > cardFrame.height() * DISMISS_DISTANCE_FRACTION ||
                    velocityY > DISMISS_VELOCITY.dp
                )
        ) {
            close(velocityX, velocityY)
            return
        }
        if (isUp) springBack(velocityX, velocityY) else springBack(0f, 0f)
    }

    /**
     * The window springs back to the full screen from where the finger left it, its centre at the
     * finger's speed, x then y in pixels a second, and its corners around it at their own.
     */
    private fun springBack(velocityX: Float, velocityY: Float) {
        val flow = dragFlow ?: return
        stopDragFlow()
        val corners = windowCorners
        val centerX = (corners[0] + corners[2] + corners[4] + corners[6]) / 4
        val centerY = (corners[1] + corners[3] + corners[5] + corners[7]) / 4
        val away = hypot(cardFrame.centerX() - centerX, cardFrame.centerY() - centerY)
        val speed = limitSpeed(velocityX, velocityY, away)
        cornersOf(fullScreen(), dragGoal)
        flow.springBack(dragGoal, speed[0], speed[1])
        isDragReturning = true
        var previous = 0.0
        runTransition(DRAG_FLOW_LIMIT, { seconds ->
            val isResting = stepDragFlow(flow, seconds - previous, seconds >= DRAG_FLOW_LIMIT)
            previous = seconds
            isResting
        }) {
            isDragReturning = false
            dragFlow = null
            dragDistance = null
            dragShift = 0f
            if (isSourceHiddenByDrag) presentationSource?.restore()
            isSourceHiddenByDrag = false
            resetFlight()
            showBehindAtRest()
            setPaused(false, PauseReason.DISMISSAL)
        }
    }

    /**
     * The stories open as an app does: a window grows from the source to the screen, with the
     * whole story in it scaled down uniformly, while the source's picture grows a little and fades,
     * or, out of a pill, gives way inside the window to the page's background and the story on it,
     * and the screen behind recedes, blurs and dims. The story plays all the while.
     */
    private fun startPresentation() {
        // The story plays from the open's first frame, as an app shows its live content while it
        // opens; the next page waits for the open to end
        setPaused(false, PauseReason.HIDDEN)
        val source = presentationSource
        val anchor = source?.resolve(this)
        val snapshot = anchor?.let { source.makeSnapshot() }
        if (anchor == null || snapshot == null || !WGlobalStorage.getAreAnimationsActive()) {
            anchor?.let { source.hide() }
            runFallbackTransition(isPresenting = true)
            return
        }
        source.hide()
        val opening = makeFlight(sourceWindow(anchor, source.cornerRadius), fullScreen(), 0.0)
        prepareInnerPicture(snapshot, source)
        // A source drawn of parts turns into the page part by part; the page shows its surfaces in
        // place from its first frame and waits for the window to open to play
        morph = makeMorph(source, opening)?.also {
            pageView?.scene?.skipEntrance()
            setPaused(true, PauseReason.MORPH)
        }
        opening.fly(1.0, STORY_OPEN_SPRING)
        runFlight(opening) {
            leaveMorph()
            resetFlight()
            finishPresentation()
        }
    }

    private fun finishPresentation() {
        showBehindAtRest()
        hasOpened = true
        onPresented?.invoke()
        updateEnvironment()
        prepareNextPage()
        if (pages.isEmpty()) close()
    }

    /**
     * The reverse of the opening from wherever the window is, at the swipe's speed after one, into
     * the source while it is on screen; otherwise the stories shrink a little and fade out.
     */
    private fun close(velocityX: Float = 0f, velocityY: Float = 0f) {
        if (isClosing || !isPresented) return
        // Set first: cancelled animators run their end actions, which then keep the current frame
        isClosing = true
        val running = transitionAnimator
        transitionAnimator = null
        running?.cancel()
        isDragging = false
        removeCallbacks(holdRunnable)
        actionScreen?.let { window.dismissNav(it, animated = false) }
        // A close that turns the open back keeps the story playing
        if (hasOpened) setPaused(true, PauseReason.DISMISSAL)
        copyAnimator?.end()
        // As the window springs back after a drag, the close goes on at the speed it has
        stopDragFlow()
        val returning = dragFlow?.takeIf { isDragReturning }
        dragFlow = null
        isDragReturning = false
        isSourceHiddenByDrag = false
        val swipeX = returning?.measureMiddleSpeed(0) ?: velocityX
        val swipeY = returning?.measureMiddleSpeed(1) ?: velocityY
        if (!WGlobalStorage.getAreAnimationsActive()) {
            stopTransition()
            clearBehind()
            runFallbackTransition(isPresenting = false)
            return
        }
        val source = presentationSource
        val anchor = source?.resolve(this)?.let(::withoutBehindScale)
        val snapshot = anchor?.let { source.makeSnapshot() }
        if (anchor == null || snapshot == null) {
            shrinkAway()
            return
        }
        // Even a source the stories left showing hides, so the window alone lands on it
        source.hide()
        // A close while the stories still open turns the window back from where it is, at the
        // speed it has
        val turning = flight?.apply { fly(0.0, STORY_CLOSE_SPRING) }
        val closing = turning
            ?: makeClosingFlight(sourceWindow(anchor, source.cornerRadius), swipeX, swipeY)
        if (innerPicture == null) prepareInnerPicture(snapshot, source)
        if (turning == null) {
            stopLeavingMorph()
            morph = makeMorph(source, closing)
        }
        dragDistance = null
        dragShift = 0f
        runFlight(closing) { land(source, closing) }
    }

    /**
     * The window from where the stories stand, full screen or where a drag left them, into
     * [source].
     */
    private fun makeClosingFlight(
        source: StoryWindow,
        velocityX: Float,
        velocityY: Float
    ): StoryFlight {
        val distance = dragDistance
        val drag = drag
        val open = if (distance != null && drag != null) {
            val dragged = measureDragged(drag, dragShift, distance)
            // The screen behind goes on from as far as it has come back under the window, so the
            // dim never jumps as the finger lets go
            val scale = measureQuadWidth(windowCorners) / max(1f, cardFrame.width())
            StoryWindow(
                dragged.left,
                dragged.top,
                dragged.width,
                dragged.height,
                dragged.radius,
                drag.measureBehind(scale)
            )
        } else {
            fullScreen()
        }
        // Where the finger left each corner off the dragged window's rectangle
        val deviations = FloatArray(8)
        if (distance != null) {
            cornersOf(open, rectCorners)
            for (i in 0 until 8) deviations[i] = windowCorners[i] - rectCorners[i]
        }
        val flight = makeFlight(source, open, 1.0, deviations)
        if (distance == null) {
            flight.fly(0.0, STORY_CLOSE_SPRING)
            return flight
        }
        // The window's centre flies on at the finger's speed, which bends its path when it heads
        // aside, and the swipe's speed toward the source carries on in the corners, which is toward
        // 0, so the window only shrinks. The faster the finger let go, toward the source or down,
        // the quicker the window flies, and a flick carries it on shrinking.
        val dx = source.centerX - open.centerX
        val dy = source.centerY - open.centerY
        val length = hypot(dx, dy)
        val centerSpeed = limitSpeed(velocityX, velocityY, length)
        val speed = max(0.0, swipeVelocity(open, source, centerSpeed[0], centerSpeed[1]))
        val towardSource = (centerSpeed[0] * dx + centerSpeed[1] * dy) / max(1f, length)
        val fingerSpeed = maxOf(0f, towardSource, centerSpeed[1]) / resources.displayMetrics.density
        flight.fly(
            0.0,
            makeSwipeCloseSpring(fingerSpeed.toDouble()),
            DoubleArray(4) { -speed },
            flick = measureFlick(fingerSpeed.toDouble()).toDouble(),
            centerVelocity = centerSpeed
        )
        return flight
    }

    private fun makeFlight(
        source: StoryWindow,
        open: StoryWindow,
        openness: Double,
        deviations: FloatArray = FloatArray(8)
    ) = StoryFlight(
        source,
        open,
        width.toFloat(),
        height.toFloat(),
        resources.displayMetrics.density,
        openness,
        deviations
    )

    /**
     * The stories have closed into the source, which takes over in its place, as large as its
     * picture stands, shrinking as fast as a swipe sets it, and settles. The window, showing just
     * that picture, stays over it for one more frame, so the swap never shows neither, and the
     * stories are taken down on the next frame after that, once the settling has started.
     */
    private fun land(source: StoriesPresentationSource, flight: StoryFlight) {
        source.restore(flight.handOverScale, flight.handOverScaleVelocity, flight.handOverSpring)
        clearBehind()
        postOnAnimation {
            clipFrame.visibility = INVISIBLE
            postOnAnimation { finishDismissal() }
        }
    }

    private fun shrinkAway() {
        flight = null
        dragDistance = null
        dragShift = 0f
        // The window keeps its shape as it shrinks about its centre
        val start = FloatArray(8)
        val from: StoryWindow
        if (isWindowShaped) {
            windowCorners.copyInto(start)
            from = StoryWindow(0f, 0f, windowWidth, windowHeight, windowRadius, windowBehind)
        } else {
            from = fullScreen()
            cornersOf(from, start)
        }
        val centerX = (start[0] + start[2] + start[4] + start[6]) / 4
        val centerY = (start[1] + start[3] + start[5] + start[7]) / 4
        runTransition(SHRINK_DURATION, { seconds ->
            val time = min(1.0, seconds / SHRINK_DURATION).toFloat()
            val progress = WInterpolator.easeInOut.getInterpolation(time)
            val scale = 1 - (1 - SHRINK_SCALE) * progress
            for (i in 0 until 8) {
                val center = if (i % 2 == 0) centerX else centerY
                windowCorners[i] = center + (start[i] - center) * scale
            }
            applyWindow(
                from.width * scale,
                from.height * scale,
                from.radius,
                from.behind * (1 - progress)
            )
            alpha = 1 - progress
            seconds >= SHRINK_DURATION
        }) { finishDismissal() }
    }

    /** A crossfade, when motion is off or there is no source to grow out of. */
    private fun runFallbackTransition(isPresenting: Boolean) {
        if (isPresenting) {
            alpha = 0f
            updateSystemBars(restingRect())
        }
        val startAlpha = alpha
        transitionAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
            // With animations off in Appearance, the stories show and go at once
            duration = if (WGlobalStorage.getAreAnimationsActive()) FADE_DURATION else 0L
            addUpdateListener {
                val progress = it.animatedValue as Float
                alpha = if (isPresenting) progress else startAlpha * (1 - progress)
            }
            doOnEnd {
                if (isPresenting && isClosing) return@doOnEnd
                transitionAnimator = null
                if (isPresenting) finishPresentation() else finishDismissal()
            }
            start()
        }
    }

    private fun finishDismissal() {
        transitionAnimator = null
        stopTransition()
        stopClock()
        pageAnimator?.cancel()
        clearBehind()
        presentationSource?.restore()
        window.forceStatusBarLight = previousStatusBarLight
        window.forceBottomBarLight = previousBottomBarLight
        (parent as? ViewGroup)?.removeView(this)
        PopupHelpers.popupDismissed(this)
        onDismissed?.also { onDismissed = null }?.invoke()
    }

    /**
     * The source as the screen shows it, its picture over the color behind it, and the color it
     * shows inside its leading round end, clear of its label, which a pill's picture comes in on.
     */
    private fun prepareInnerPicture(snapshot: Bitmap, source: StoriesPresentationSource) {
        val behind = source.findBackdropColor() ?: WColor.Background.color
        val picture = Bitmap.createBitmap(snapshot.width, snapshot.height, Bitmap.Config.ARGB_8888)
        Canvas(picture).apply {
            drawColor(behind)
            drawBitmap(snapshot, 0f, 0f, null)
        }
        innerPicture = picture
        innerPictureRadius = source.cornerRadius
        val inside = (source.cornerRadius / 2).roundToInt().coerceIn(0, picture.width - 1)
        sourceColor = picture.getPixel(inside, picture.height / 2) or OPAQUE_BLACK
        picturePaint.shader = BitmapShader(picture, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
    }

    // The finger's speed, x then y, no faster than [MAX_VELOCITY] times [distance] a second
    private fun limitSpeed(velocityX: Float, velocityY: Float, distance: Float): FloatArray {
        val speed = hypot(velocityX, velocityY)
        val limit = (MAX_VELOCITY * distance).toFloat()
        val factor = if (speed > limit) limit / speed else 1f
        return floatArrayOf(velocityX * factor, velocityY * factor)
    }

    private val isTransitioning: Boolean
        get() = transitionAnimator != null || transitionDriver != null

    /**
     * Runs a transition on the display's frames for at most [duration] seconds, as [onFrame] draws
     * it and tells when it has ended, then [onEnd], in place of any transition still running.
     */
    private fun runTransition(
        duration: Double,
        onFrame: (seconds: Double) -> Boolean,
        onEnd: () -> Unit
    ) {
        transitionDriver?.stop()
        val driver = StoryFrameDriver(duration, onFrame) {
            transitionDriver = null
            onEnd()
        }
        transitionDriver = driver
        driver.start()
    }

    private fun stopTransition() {
        transitionDriver?.stop()
        transitionDriver = null
        flight = null
        morph?.releaseStoryParts()
        morph = null
        setPaused(false, PauseReason.MORPH)
    }

    /**
     * The source's parts and their counterparts in the page shown, for a source drawn of parts
     * and a window that flies as more than the source itself.
     */
    private fun makeMorph(source: StoriesPresentationSource, flight: StoryFlight): StoryMorph? {
        if (flight.isNarrow) return null
        val pictures = source.morphPictures?.takeIf { it.isNotEmpty() } ?: return null
        val parts = source.morph ?: return null
        return StoryMorph(
            pictures,
            parts.makeMorphCard(),
            source.width.toFloat(),
            measureMorphTargets()
        )
    }

    // The page's parts that a source's parts turn into, as they stand in the stories at rest: its
    // copy, its close button and its picture's card
    private fun measureMorphTargets(): Map<StoryPartName, StoryMorph.Target> {
        val targets = mutableMapOf<StoryPartName, StoryMorph.Target>()
        for ((name, label) in listOf(
            StoryPartName.TITLE to titleLabel,
            StoryPartName.BODY to bodyLabel
        )) {
            if (label.text.isNullOrEmpty() || !label.isVisible) continue
            val box = frameInStory(label) ?: continue
            val shown = label.storyTextRect().apply { offset(box.left, box.top) }
            targets[name] = StoryMorph.Target(
                shown,
                label.textSize,
                label,
                box.centerX(),
                box.centerY(),
                clippingParents = clippingParents(label)
            )
        }
        frameInStory(closeButton)?.let {
            // Its cross's own lines alone, which a source's cross turns into
            val inset = (CLOSE_SIZE - CLOSE_GLYPH_SIZE).dp / 2f
            targets[StoryPartName.CLOSE] =
                StoryMorph.Target(
                    RectF(it).apply { inset(inset, inset) },
                    view = closeButton,
                    viewCenterX = it.centerX(),
                    viewCenterY = it.centerY(),
                    clippingParents = clippingParents(closeButton)
                )
        }
        val scene = pageView?.scene ?: return targets
        val sceneFrame = frameInStory(scene) ?: return targets
        val card = RectF()
        if (scene.findMorphCard(card)) {
            card.offset(sceneFrame.left, sceneFrame.top)
            val moved = RectF()
            targets[StoryPartName.CARD] = StoryMorph.Target(
                card,
                isLikeSource = scene.isMorphCardLikeSource,
                unitScale = scene.morphCardUnitScale,
                move = { rect, alpha ->
                    scene.moveMorphCard(
                        rect?.let {
                            moved.apply {
                                set(it)
                                offset(-sceneFrame.left, -sceneFrame.top)
                            }
                        },
                        alpha
                    )
                }
            )
        }
        return targets
    }

    // The views between [view] and the stories that cut off what they hold at their edges
    private fun clippingParents(view: View): List<ViewGroup> {
        val parents = mutableListOf<ViewGroup>()
        var parent = view.parent
        while (parent is ViewGroup && parent !== flightView) {
            if (parent.clipChildren) parents += parent
            parent = parent.parent
        }
        return parents
    }

    // Where [view] stands in the stories at rest, in their own pixels
    private fun frameInStory(view: View): RectF? {
        var x = 0f
        var y = 0f
        var current = view
        while (current !== flightView) {
            x += current.left + current.translationX
            y += current.top + current.translationY
            val parent = current.parent as? View ?: return null
            x -= parent.scrollX
            y -= parent.scrollY
            current = parent
        }
        return RectF(x, y, x + view.width, y + view.height)
    }

    // The window has opened: the source's parts stand where the page's do, which take over, and
    // the source's card fades out over the page's, which the page then plays from
    private fun leaveMorph() {
        val leaving = morph ?: return
        morph = null
        leaving.land()
        setPaused(false, PauseReason.MORPH)
        stopLeavingMorph()
        leavingMorph = leaving
        morphLeave = ValueAnimator.ofFloat(1f, 0f).apply {
            duration = MORPH_LEAVE_DURATION
            interpolator = WInterpolator.easeInOut
            addUpdateListener {
                leaving.leavingAlpha = it.animatedValue as Float
                clipFrame.invalidate()
            }
            doOnEnd {
                if (leavingMorph === leaving) leavingMorph = null
                clipFrame.invalidate()
            }
            start()
        }
    }

    private fun stopLeavingMorph() {
        val running = morphLeave
        morphLeave = null
        leavingMorph = null
        running?.cancel()
        clipFrame.invalidate()
    }

    /** Flies [flight] on the display's frames, then runs [onEnd] once the window is in place. */
    private fun runFlight(flight: StoryFlight, onEnd: () -> Unit) {
        this.flight = flight
        drawFlight(flight)
        runTransition(flight.duration, { seconds ->
            flight.update(seconds).also { drawFlight(flight) }
        }) {
            this.flight = null
            onEnd()
        }
    }

    private fun drawFlight(flight: StoryFlight) {
        flight.corners.copyInto(windowCorners)
        val morph = morph
        innerPictureAlpha = if (morph != null) 0f else flight.innerPictureAlpha
        innerPictureScale = flight.innerPictureScale
        isPictureOnColor = flight.isNarrow
        applyWindow(flight.width, flight.height, flight.radius, flight.behind)
        applyContentAlpha(morph?.let { placeMorph(it, flight) } ?: flight.contentAlpha)
    }

    // Places the source's parts as the window carries the stories now, and tells how much of the
    // page's content shows
    private fun placeMorph(morph: StoryMorph, flight: StoryFlight): Float {
        // The stories' own pixels onto the screen, as the window draws them
        morphMatrix.set(windowMatrix)
        morphMatrix.preTranslate(flightView.left.toFloat(), flightView.top.toFloat())
        // What the window shows of them: its rectangle, which they fill from its top
        val scale = max(0.0001f, placement[0])
        morphVisible.set(
            -placement[1] / scale,
            -placement[2] / scale,
            (windowWidth - placement[1]) / scale,
            (windowHeight - placement[2]) / scale
        )
        flight.measureSourceFrame(morphSource)
        flight.measureOpenFrame(morphRest)
        return morph.apply(
            flight.openness,
            !flight.isClosing,
            morphSource,
            morphRest,
            flightView.width.toFloat(),
            morphVisible,
            morphMatrix
        )
    }

    /**
     * Shows the story's content over its own background as much as [alpha] says: the picture's,
     * the progress bar, the close button and the copy with its button.
     */
    private fun applyContentAlpha(alpha: Float) {
        pageView?.scene?.contentAlpha = alpha
        progressView.alpha = alpha
        closeButton.alpha = alpha
        contentBlock.alpha = alpha
    }

    // The open stories' window: the whole screen, or a tablet's card
    private fun fullScreen() = StoryWindow(
        cardFrame.left,
        cardFrame.top,
        cardFrame.width(),
        cardFrame.height(),
        if (isCardLayout) CARD_RADIUS.dp.toFloat() else deviceCornerRadius(),
        behind = 1f
    )

    private fun sourceWindow(frame: RectF, radius: Float) =
        StoryWindow(frame.left, frame.top, frame.width(), frame.height(), radius, behind = 0f)

    private fun cornersOf(window: StoryWindow, out: FloatArray) {
        val right = window.left + window.width
        val bottom = window.top + window.height
        out[0] = window.left
        out[1] = window.top
        out[2] = right
        out[3] = window.top
        out[4] = right
        out[5] = bottom
        out[6] = window.left
        out[7] = bottom
    }

    // The swipe's speed along the way, as a part of the way per second
    private fun swipeVelocity(
        from: StoryWindow,
        to: StoryWindow,
        velocityX: Float,
        velocityY: Float
    ): Double {
        val dx = (to.centerX - from.centerX).toDouble()
        val dy = (to.centerY - from.centerY).toDouble()
        val length = dx * dx + dy * dy
        if (length < 1) return 0.0
        return ((velocityX * dx + velocityY * dy) / length).coerceIn(-MAX_VELOCITY, MAX_VELOCITY)
    }

    /**
     * Shapes the window on its corners as they were placed: a [rectWidth] by [rectHeight]
     * rectangle with [radius] corners mapped onto them in perspective, everything in it drawn
     * through that mapping, with the story scaled uniformly as little as fills it, on its top edge
     * and centred across, and the screen behind receded as far as [behind] says.
     */
    private fun applyWindow(rectWidth: Float, rectHeight: Float, radius: Float, behind: Float) {
        isWindowShaped = true
        windowWidth = rectWidth
        windowHeight = rectHeight
        windowRadius = radius
        windowBehind = behind
        mapRectToQuad(rectWidth, rectHeight, windowCorners, quadValues)
        quadMatrix.setValues(quadValues)
        fillWindow(rectWidth, rectHeight, cardFrame.width(), cardFrame.height(), true, placement)
        windowMatrix.set(quadMatrix)
        windowMatrix.preTranslate(placement[1], placement[2])
        windowMatrix.preScale(placement[0], placement[0])
        // The stories are drawn from where they stand, a card from its own place
        windowMatrix.preTranslate(-flightView.left.toFloat(), -flightView.top.toFloat())
        windowOutside.reset()
        windowOutside.addRoundRect(0f, 0f, rectWidth, rectHeight, radius, radius, Path.Direction.CW)
        windowOutside.transform(quadMatrix)
        windowOutside.fillType = Path.FillType.INVERSE_WINDING
        flightRect.set(windowCorners[0], windowCorners[1], windowCorners[0], windowCorners[1])
        for (i in 1 until 4) flightRect.union(windowCorners[2 * i], windowCorners[2 * i + 1])
        clipFrame.invalidate()
        applyBehind(behind)
        updateSystemBars(flightRect)
    }

    /**
     * Draws the stories onto the window's corners while it moves, and as they are otherwise. The
     * window is drawn in place: the stories never leave the window they were added to, so nothing
     * under them sees them go and come back.
     */
    private inner class WindowFrame(context: Context) : FrameLayout(context) {
        override fun dispatchDraw(canvas: Canvas) {
            if (!isWindowShaped) {
                super.dispatchDraw(canvas)
                leavingMorph?.let {
                    val count = canvas.save()
                    canvas.translate(flightView.left.toFloat(), flightView.top.toFloat())
                    it.draw(canvas)
                    canvas.restoreToCount(count)
                }
                return
            }
            val layer = canvas.saveLayer(flightRect, null)
            // The story, its own background and all, and the source's picture fading in over it,
            // so the two cross-fade with nothing between them
            val count = canvas.save()
            canvas.concat(windowMatrix)
            drawChild(canvas, flightView, drawingTime)
            canvas.restoreToCount(count)
            // The source's parts, over the stories as the window carries them
            morph?.let {
                val morphCount = canvas.save()
                canvas.concat(morphMatrix)
                it.draw(canvas)
                canvas.restoreToCount(morphCount)
            }
            val picture = innerPicture
            if (picture != null && innerPictureAlpha > 0f) drawInnerPicture(canvas, picture)
            canvas.drawPath(windowOutside, outsidePaint)
            canvas.restoreToCount(layer)
        }

        // The source in the middle of the window, at its own proportions as large as the flight
        // has it, its round corners and all
        private fun drawInnerPicture(canvas: Canvas, picture: Bitmap) {
            val alpha = toAlpha(innerPictureAlpha)
            // A pill's picture comes in as one layer with its color
            val count = if (isPictureOnColor) {
                canvas.saveLayerAlpha(flightRect, alpha)
            } else {
                canvas.save()
            }
            canvas.concat(quadMatrix)
            val pictureWidth = picture.width * innerPictureScale
            val pictureHeight = picture.height * innerPictureScale
            val left = (windowWidth - pictureWidth) / 2
            val top = (windowHeight - pictureHeight) / 2
            pictureMatrix.setScale(innerPictureScale, innerPictureScale)
            pictureMatrix.postTranslate(left, top)
            picturePaint.shader?.setLocalMatrix(pictureMatrix)
            // The pill's picture whole on its own color, which it has no rim to set it apart
            // from, so its triangle and label stay as they are, scaled evenly together
            if (isPictureOnColor) {
                colorPaint.color = sourceColor
                canvas.drawRect(0f, 0f, windowWidth, windowHeight, colorPaint)
            }
            picturePaint.alpha = if (isPictureOnColor) OPAQUE else alpha
            val radius = innerPictureRadius * innerPictureScale
            canvas.drawRoundRect(
                left,
                top,
                left + pictureWidth,
                top + pictureHeight,
                radius,
                radius,
                picturePaint
            )
            canvas.restoreToCount(count)
        }

        private fun toAlpha(amount: Float) = (255 * amount).roundToInt().coerceIn(0, 255)
    }

    /** The screen behind recedes to 94 %, blurs where the system can, and dims, by [amount]. */
    private fun applyBehind(amount: Float) {
        if (amount <= 0f) {
            clearBehind()
            return
        }
        setBackgroundColor(Color.argb((BEHIND_DIM * 255 * amount).roundToInt(), 0, 0, 0))
        val parent = parent as? ViewGroup ?: return
        if (behindViews.isEmpty()) {
            for (i in 0 until parent.indexOfChild(this)) {
                parent.getChildAt(i).takeIf { it.visibility == VISIBLE }?.let(behindViews::add)
            }
            // The receding screen moves away over its own color, not over the window's black
            behindParent = parent
            behindParentBackground = parent.background
            parent.setBackgroundColor(
                presentationSource?.findScreenColor(parent) ?: WColor.SecondaryBackground.color
            )
        }
        // Around a card the screen stays in place
        behindScale = if (isCardLayout) 1f else 1 - (1 - BEHIND_SCALE) * amount
        // Without the Blur setting the screen behind only dims
        val radius = if (WGlobalStorage.isBlurEnabled()) BEHIND_BLUR.dp * amount else 0f
        for (view in behindViews) {
            view.pivotX = parent.width / 2f - view.left
            view.pivotY = parent.height / 2f - view.top
            view.scaleX = behindScale
            view.scaleY = behindScale
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                view.setRenderEffect(
                    if (radius >= MIN_BLUR) {
                        RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.CLAMP)
                    } else {
                        null
                    }
                )
            }
        }
    }

    private fun clearBehind() {
        setBackgroundColor(Color.TRANSPARENT)
        for (view in behindViews) {
            view.scaleX = 1f
            view.scaleY = 1f
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) view.resetPivot()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) view.setRenderEffect(null)
        }
        behindViews.clear()
        behindScale = 1f
        behindParent?.background = behindParentBackground
        behindParent = null
        behindParentBackground = null
    }

    // Where a frame found on the receded screen behind is once that screen is back to its size
    private fun withoutBehindScale(frame: RectF): RectF {
        if (behindScale == 1f) return frame
        val centerX = width / 2f
        val centerY = height / 2f
        val left = centerX + (frame.left - centerX) / behindScale
        val top = centerY + (frame.top - centerY) / behindScale
        return RectF(left, top, left + frame.width(), top + frame.height())
    }

    /** `null` covers the whole window. */
    private fun updateSystemBars(rect: RectF?) {
        val insets = window.systemBars
        val coversTop = rect == null || rect.top < max(1, insets?.top ?: 0)
        val coversBottom = rect == null || rect.bottom > height - max(1, insets?.bottom ?: 0)
        val statusBarLight = if (coversTop) true else previousStatusBarLight
        val bottomBarLight = if (coversBottom) true else previousBottomBarLight
        if (window.forceStatusBarLight !=
            statusBarLight
        ) {
            window.forceStatusBarLight = statusBarLight
        }
        if (window.forceBottomBarLight !=
            bottomBarLight
        ) {
            window.forceBottomBarLight = bottomBarLight
        }
    }

    private fun resetFlight() {
        isWindowShaped = false
        innerPictureAlpha = 0f
        innerPictureScale = 1f
        applyContentAlpha(1f)
        flightRect.setEmpty()
        clipFrame.invalidate()
        updateSystemBars(restingRect())
    }

    // What the resting stories cover: a card, or the whole window
    private fun restingRect() = if (isCardLayout) cardFrame else null

    // The stories hide the screen behind until they move again; around a card it stays blurred
    // and dimmed
    private fun showBehindAtRest() {
        restingCardLayout = isCardLayout
        if (isCardLayout) applyBehind(1f) else clearBehind()
        updateSystemBars(restingRect())
    }

    private fun deviceCornerRadius(): Float {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return 0f
        return rootWindowInsets?.getRoundedCorner(
            RoundedCorner.POSITION_TOP_LEFT
        )?.radius?.toFloat()
            ?: 0f
    }

    private fun dragCornerRadius() = if (isCardLayout) {
        CARD_RADIUS.dp.toFloat()
    } else {
        max(deviceCornerRadius(), DRAG_CORNER_RADIUS.dp.toFloat())
    }

    companion object {
        val DEFAULT_BACKGROUND_COLORS = intArrayOf(
            Color.rgb(0, 183, 255),
            Color.rgb(10, 114, 244),
            Color.rgb(0, 104, 238)
        )

        private val NEXT_BUTTON_COLOR = Color.WHITE
        private val NEXT_BUTTON_TEXT_COLOR = Color.rgb(11, 31, 68)

        // Of the back button and of a page's clear button: white at 17 %
        private val CLEAR_BUTTON_COLOR = Color.argb(43, 255, 255, 255)
        private const val GUTTER = 24
        private const val CLOSE_SIZE = 44
        private const val CLOSE_ICON_SIZE = 24

        // The cross's lines in its icon, round ends and all
        private const val CLOSE_GLYPH_SIZE = 14
        private const val PROGRESS_TOP = 12
        private const val PROGRESS_HEIGHT = 3
        private const val BUTTON_HEIGHT = 50
        private const val COPY_BOTTOM = 58
        private const val ACTION_BOTTOM = 40
        private const val COPY_BUTTON_GAP = 24
        private const val BUTTON_ICON_GAP = 7
        private const val BACK_BUTTON_GAP = 8
        private const val BACK_BUTTON_DURATION = 280L

        // How far beside a button a tap was still meant for it
        private const val BUTTON_MISS_DISTANCE = 12

        // A press this many ms after a page turned at most opens no screen
        private const val ACTION_DELAY = 400L

        // The copy, whose title is smaller and paler as a caption to a number, and the weights of a
        // typeface of the page's own
        private const val TITLE_SIZE = 28f
        private const val TITLE_LINE_HEIGHT = 34f
        private const val CAPTION_SIZE = 26f
        private val CAPTION_COLOR = Color.argb(224, 255, 255, 255)
        private const val BODY_SIZE = 17f
        private const val BODY_LINE_HEIGHT = 23f
        private const val COPY_LINES_GAP = 12
        private const val CUSTOM_TITLE_WEIGHT = 600
        private const val CUSTOM_BODY_WEIGHT = 400

        // The smallest the copy gets as it follows the picture into a small card, and the least
        // change of its size
        private const val MIN_COPY_SCALE = 0.5f
        private const val COPY_SCALE_STEP = 0.001f
        private const val NAVIGATION_BAR_GAP = 6

        // A window with less height for its width is a phone on its side or a part of a split screen
        private const val LEAST_PHONE_ASPECT = 1.6f
        private const val LANDSCAPE_COPY_BOTTOM = 24
        private const val HOLD_DELAY = 150L
        private const val HOLD_ALLOWABLE_MOVEMENT = 20
        private const val SWIPE_DISTANCE = 80
        private const val SWIPE_VELOCITY = 300
        private const val DISMISS_DISTANCE_FRACTION = 0.2f
        private const val DISMISS_VELOCITY = 700
        private const val PAGE_TRANSITION_DURATION = 200L

        // Once the window has opened, the source's card gives way to the page's over this long
        private const val MORPH_LEAVE_DURATION = 250L

        // A page's copy: the old one fades out over 60 ms, the new one in over 100 ms from
        // 50 ms, rising 8 dp
        private const val COPY_OUT_DURATION = 60f
        private const val COPY_IN_DELAY = 50f
        private const val COPY_IN_DURATION = 100f
        private const val COPY_RISE = 8
        private val COPY_IN_EASING = PathInterpolator(0.33f, 1f, 0.68f, 1f)
        private const val MIN_SCALE = 0.01f

        // A swipe carries on at this many ways per second at most, and the dragged window's corners
        // flow for this many seconds at most, by when they rest
        private const val MAX_VELOCITY = 12.0
        private const val DRAG_FLOW_LIMIT = 10.0

        // In the wide layout, in a window at least 600 dp on its shorter side, the stories are a
        // card of a phone's proportions, 402 by 874, as large as fits 24 dp inside the system bars
        // and at most 1080 dp tall, its corners rounded by 24 dp, with 20 dp of room at its top and
        // 16 dp at its bottom, as on iOS
        private const val CARD_LAYOUT_SMALLEST_WIDTH = 600
        private const val CARD_ASPECT = 402f / 874f
        private const val CARD_MARGIN = 24
        private const val CARD_MAX_HEIGHT = 1080
        private const val CARD_RADIUS = 24
        private const val CARD_TOP_INSET = 20
        private const val CARD_BOTTOM_INSET = 16

        // The screen behind at its farthest: 94 %, blurred by 24 dp and dimmed by 20 % black
        private const val BEHIND_SCALE = 0.94f
        private const val BEHIND_BLUR = 24
        private const val BEHIND_DIM = 0.2f
        private const val MIN_BLUR = 0.5f

        private const val OPAQUE = 255
        private const val OPAQUE_BLACK = 0xFF000000.toInt()

        // Seconds: the stories shrink away where the source is gone
        private const val SHRINK_DURATION = 0.25
        private const val SHRINK_SCALE = 0.92f
        private const val FADE_DURATION = 200L
        private const val DRAG_CORNER_RADIUS = 24
        private const val STAGE_COPY_GAP = 24
    }
}
