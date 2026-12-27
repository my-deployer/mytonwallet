package io.mywallet.app_air.uicomponents.commonViews.successToast

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.Keyframe
import android.animation.ObjectAnimator
import android.animation.PropertyValuesHolder
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ComposeShader
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.PointF
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RadialGradient
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import android.view.PixelCopy
import android.view.RoundedCorner
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewOutlineProvider
import android.view.WindowInsets
import android.view.animation.Interpolator
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.core.graphics.createBitmap
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.drawToBitmap
import io.mywallet.app_air.uicomponents.base.IBottomBarHost
import io.mywallet.app_air.uicomponents.base.ITabsVC
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.commonViews.toast.ToastShine
import io.mywallet.app_air.uicomponents.commonViews.toast.ToastView
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.CubicBezierInterpolator
import io.mywallet.app_air.uicomponents.helpers.HapticType
import io.mywallet.app_air.uicomponents.helpers.Haptics
import io.mywallet.app_air.uicomponents.helpers.PopupHelpers
import io.mywallet.app_air.uicomponents.image.WCustomImageView
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.random.Random

/** A confirmation whose header flies into the toast after its action is confirmed */
interface SuccessToastHeaderSource {
    val successToastHeader: View?
}

/**
 * The end of a confirmed action. The confirmation goes under a veil of its background, its bar fading and its pinpad
 * sliding down out of the way, and its header falls to the middle, its assets spinning, while the edge of the display
 * glows in the colors of the action's icon in Activity, as it glows while the Agent thinks, a wave of brighter light
 * running down it as the header lands. Then the header is drawn into a drop at the bottom that grows into a toast.
 * A tap on the toast opens the details.
 *
 * The overlay lies above every screen and sheet of the window, so the toast stays while the flow under the veil
 * closes. The veil covers the confirmation's own frame: a sheet across the window opens up into the whole window as
 * the header falls, while a window in the middle, as on a tablet, keeps its frame. The light follows the edges of the
 * window in any size and orientation.
 */
object SuccessToastOverlay {
    private var current: SuccessToastLayer? = null
    private val whenHidden = mutableListOf<() -> Unit>()

    /** Whether a toast plays or shows, until it has gone */
    val isShowing: Boolean
        get() = current != null

    /**
     * Runs [action] once no toast plays or shows, at once when none does, so another toast at the bottom waits for its
     * place
     */
    fun doWhenHidden(action: () -> Unit) {
        if (current == null) action() else whenHidden.add(action)
    }

    /**
     * Runs [action] once the toast that plays or shows now has gone: hidden, taken over by another, or gone with its
     * window; at once when none does
     */
    fun doWhenGone(action: () -> Unit) {
        current?.doWhenGone(action) ?: action()
    }

    /**
     * Runs [action] in the toast's place, as another toast takes its spot: once the toast has landed, at once, as it
     * fades away, so its own flight and landing play out; at once where none shows
     */
    fun replaceWhenSettled(action: () -> Unit) {
        val layer = current ?: return action()
        layer.doWhenSettled {
            layer.finish(animated = true)
            action()
        }
    }

    /** How far above the bottom of [window] the app's toasts rest, over the screen on top */
    fun bottomInset(window: WWindow): Int {
        val types = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        val safeBottom =
            ViewCompat.getRootWindowInsets(window.windowView)?.getInsets(types)?.bottom ?: 0
        return maxOf(
            safeBottom + ToastView.SPACING_ABOVE_SYSTEM_BAR_DP.dp,
            window.topNavigationController?.let(::restingInset) ?: 0
        )
    }

    /**
     * How far above the bottom of [navigation] a toast rests: above the bar or the panel at the
     * bottom of its screen, such as the toolbar with search, a token's Buy and Sell or a market's
     * Long and Short, or above the system bar
     */
    internal fun restingInset(navigation: WNavigationController): Int {
        val barTop = (visibleScreen(navigation) as? IBottomBarHost)?.bottomBarTop ?: 0
        return maxOf(
            navigation.getSystemBars().bottom + ToastView.SPACING_ABOVE_SYSTEM_BAR_DP.dp,
            if (barTop > 0) barTop + ToastView.SPACING_ABOVE_BAR_DP.dp else 0
        )
    }

    // The screen on top of [navigation]: on a tablet, one pushed over the tabs shows in their content panel
    private fun visibleScreen(navigation: WNavigationController): WViewController? {
        val screen = navigation.viewControllers.lastOrNull()
        val content = (screen as? ITabsVC)?.mainNavigationController
            ?.takeIf { it !== navigation && it.viewControllers.size > 1 }
        return content?.viewControllers?.lastOrNull() ?: screen
    }

    /**
     * Plays over the screen on top of [flow]: its header, when it is a [SuccessToastHeaderSource], flies into the
     * toast. Without one, as when a remembered passcode skips the passcode screen, the header [makeHeader] makes as that
     * screen would show it comes up in the middle instead and flies all the same. [onCovered] runs once the veil hides
     * the confirmation, to close the flow under it, and [onTap] when the toast is tapped.
     */
    fun play(
        flow: WNavigationController,
        toast: SuccessToast,
        onCovered: () -> Unit,
        onTap: (() -> Unit)?,
        makeHeader: (() -> View?)? = null
    ) {
        // A toast that takes the place of another keeps what waits for them waiting
        current?.let { previous ->
            current = null
            previous.finish(animated = false)
        }
        val host = PopupHelpers.popupHost?.takeIf { it.isAttachedToWindow } ?: run {
            onCovered()
            runWhenHidden()
            return
        }
        val window = flow.window
        val screen = flow.viewControllers.lastOrNull()
        // The screens that may show once the flow closes, whose bar or panel the toast rests above
        val navigations = window.navigationControllers
        val beneath = navigations.take(navigations.indexOf(flow).coerceAtLeast(0))
        val layer = SuccessToastLayer(
            window,
            toast,
            veilColor = (screen?.view?.background as? ColorDrawable)?.color
                ?: WColor.SecondaryBackground.color,
            beneath = beneath,
            flow = flow,
            onTap = onTap,
            onFinished = {
                if (current === it) {
                    current = null
                    runWhenHidden()
                }
            }
        )
        current = layer
        host.addView(layer, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        layer.play(
            header = (screen as? SuccessToastHeaderSource)?.successToastHeader,
            frame = flow,
            screen = screen?.view,
            onCovered = onCovered,
            makeHeader = makeHeader
        )
    }

    private fun runWhenHidden() {
        val actions = whenHidden.toList()
        whenHidden.clear()
        actions.forEach { it() }
    }
}

// From the moment the action is committed, in seconds, as on the page of the design
private object Timing {
    // The header falls to the middle in one motion, quick at first and slowing into its place
    const val SETTLE = 0.85f

    // The flow has closed under the veil, and the toast takes its place on the screen that shows
    const val WIND_UP = 1.4f

    // The assets have stopped spinning and the wave has died down: they leave the header for the toast
    const val LIFT = 1.66f
    const val HEADER_FADE = 0.22f
    const val TRAVEL = 0.62f

    // Between the flights of assets apart, as a swap's two coins
    const val STAGGER = 0.06f

    // The toast starts opening this long before the assets land in it, its text a little before they land
    const val TOAST_AHEAD = 0.34f
    const val TEXT_AHEAD = 0.06f
    const val TEXT_IN = 0.3f
    const val OPENING = 0.6f

    // The stills stay over the picture this long after landing, giving with the toast, and then fade over it
    const val STILLS_LINGER = 0.05f
    const val STILLS_FADE = 0.15f

    // What stands on an asset fades this long after it sets off, over this long
    const val ATTACHMENT_FADE_DELAY = 0.05f
    const val ATTACHMENT_FADE = 0.25f
    const val GIVE = 0.4f
    const val SETTLE_AFTER_LANDING = 0.3f

    // A header without assets to fly shrinks into the toast, which opens a little after
    const val COLLAPSE = 0.45f
    const val COLLAPSE_OPEN_DELAY = 0.2f
    const val COLLAPSE_TEXT_DELAY = 0.18f
    const val COLLAPSE_SETTLE = 0.55f

    // The pieces scattered by the landing live up to this long
    const val PIECES_LIFE = 0.8f
    const val SHADOW_DELAY = 0.35f
    const val VEIL_OUT = 1.7f
    const val COVERED = 0.15f

    // The bar above the header fades, and then a sheet opens up, so the bar's corners never stand over the opening
    // veil's
    const val BAR_FADE = 0.18f
    const val SHEET_OPENING = 0.55f
    const val PINPAD_FADE = 0.35f

    // A header that stands in for the passcode screen's comes up in the middle as the confirmation fades under the veil
    const val STAND_IN_DELAY = 0.25f
    const val STAND_IN = 0.6f

    // Without the confirmation's parts, as without its header, it fades under the veil
    const val VEIL_IN_DURATION = 0.3f
    const val VEIL_OUT_DURATION = 0.3f
    const val FROZEN_FADE_DURATION = 0.3f
    const val CONTENT_IN_DURATION = 0.3f

    // The calm light comes in, and starts to fade as the header is drawn into the toast
    const val GLOW_IN = 0.7f
    const val GLOW_OUT = 1.65f
    const val GLOW_OUT_DURATION = 0.4f

    // The wave of brighter light runs down the edges as the header lands, and dies down at the bottom as the header
    // is pulled there
    const val WAVE_START = 0.35f
    const val WAVE = 1.3f

    // The assets spin from just after the first frame, ending as the wave does
    const val SPIN_START = 0.02f
    const val SPIN_STEP = 0.1f
    const val SPIN_MIN = 0.3f
    const val SHADOW_IN_DURATION = 0.25f
    const val SHINE_DELAY_MS = 100L
    const val TOAST_LIFE_MS = 4_000L
    const val HIDE_MS = 250L
}

/**
 * A header whose assets spin about their upright axis as it flies after its action: a coin three times, an NFT once
 * like a card, and a row of them in a wave
 */
interface SuccessToastSpinningAssets {
    /** Each asset in the order of its row, with how many turns it makes */
    val spinningAssets: List<Pair<View, Int>>

    /**
     * What stands on an asset without spinning with it, such as a position's leverage on its coin, by the asset's place
     * in the row: it flies off with the asset into the toast, fading on the way
     */
    val assetAttachments: Map<Int, View>
        get() = emptyMap()

    /**
     * The room around each asset inside its view, such as the ring of overlapping ones, which the toast leaves out. A
     * ring is the view's background, so the asset can be drawn without it.
     */
    val assetInset: Int
        get() = 0

    /** Each asset's corner radius inside that room, in the order of the row, for a row to close up into the toast's */
    val assetCornerRadii: List<Float>
        get() = emptyList()
}

@SuppressLint("ViewConstructor")
private class SuccessToastLayer(
    private val window: WWindow,
    toast: SuccessToast,
    private val veilColor: Int,
    private val beneath: List<WNavigationController>,
    private val flow: WNavigationController,
    private val onTap: (() -> Unit)?,
    private val onFinished: (SuccessToastLayer) -> Unit
) : FrameLayout(window) {
    // The screen that shows once the flow closes, which may close the ones right under it as well
    private val underlying: WNavigationController
        get() = beneath.lastOrNull { !it.isDismissed } ?: flow

    private val veil = View(window)
    private val glow = EdgeLightView(window, toast.tint.colors)
    private val toastView = SuccessToastView(window, toast)
    private var flyer: FrameLayout? = null

    // The header comes up in the middle as the passcode screen would show it, the flow having confirmed without it
    private var isStandIn = false
    private val spinningAssets = mutableListOf<SpinningAsset>()

    // The header's assets as they stand in it, with their stills apart, what stands on them, the room around each inside
    // its view, and the stills that fly into the toast
    private val assetImages = mutableListOf<AssetImage>()
    private val attachmentImages = mutableListOf<AssetImage>()
    private val flyerAttachments = mutableListOf<View>()
    private var assetInset = 0
    private var assetCornerRadii: List<Float> = emptyList()
    private val stills = mutableListOf<FlightStill>()
    private val pieces = PiecesView(window)

    // The toast's give and the landing stills' with it, set going as the assets set off, for the moment they land
    private var toastGive: Animator? = null
    private val stillGives = mutableListOf<Animator>()

    // When the assets land in the toast, the toast opens and its text comes, and it has settled, in seconds
    private var landingTime = 0f
    private var openTime = 0f
    private var textTime = 0f
    private var settleTime = 0f
    private var isLanded = false
    private var isLifted = false
    private var isEnded = false

    // The app as it stood with the confirmation's frame in the veil's color, kept under the veil while the flow closes,
    // and the confirmation without its header: the bar above it and the pinpad below it
    private var frozenApp: ImageView? = null

    // The confirmation as it stood, which fades over the veil when it has no parts to move, as without a header
    private var fadingScreen: ImageView? = null
    private var bar: ImageView? = null
    private var pinpad: ImageView? = null
    private var pinpadTravel = 0f
    private var still: Bitmap? = null

    // Where the header's bottom middle starts, and the scale it shows at
    private var flightStartX = 0f
    private var flightStartY = 0f
    private var flightStartScale = 1f

    // The confirmation's frame, the sheet's or the window's, and the veil's as it opens up into the window
    private val veilFrame = RectF()
    private val veilRect = RectF()
    private var veilRadius = 0f
    private var opensUp = false
    private var veilFillsWindow = false
    private var sheetRadius = 0f
    private var displayRadius = 0f

    // The sheet or the window the confirmation shows in, and the confirmation itself, until the flow closes
    private var veilFrameView: View? = null
    private var veilScreenView: View? = null

    private var timeline: ValueAnimator? = null
    private var onCovered: (() -> Unit)? = null
    private var isBlurAttached = false
    private var isSettled = false
    private val whenSettled = mutableListOf<() -> Unit>()
    private val whenGone = mutableListOf<() -> Unit>()

    // Once the toast takes its place, a tap opens what it shows, before it has settled
    private var isToastTappable = false
    private var isFinished = false
    private val hideRunnable = Runnable { finish(animated = true) }

    // The settled toast keeps to the screen under it, as when a closed position goes back to Futures home
    private val followRunnable = object : Runnable {
        override fun run() {
            followScreen()
            postDelayed(this, FOLLOW_INTERVAL_MS)
        }
    }

    init {
        clipChildren = false
        glow.alpha = 1f
        veil.alpha = 0f
        toastView.setOnClickListener { tap() }
        veil.outlineProvider = object : ViewOutlineProvider() {
            override fun getOutline(view: View, outline: Outline) {
                outline.setRoundRect(0, 0, view.width, view.height, veilRadius)
            }
        }
        veil.clipToOutline = true
        addView(veil, LayoutParams(0, 0))
        addView(glow, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        addView(toastView, LayoutParams(0, LayoutParams.WRAP_CONTENT))
        toastView.addUnderContent(pieces)
    }

    // While the transition plays, the app under it takes no touches; then only the toast does
    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (isFinished) return false
        if (!isSettled && !isToastTappable) return true
        if (event.actionMasked == MotionEvent.ACTION_DOWN && !isOverToast(event)) return !isSettled
        // From the wind-up the toast's place takes a tap, before the toast shows in it
        if (toastView.visibility != VISIBLE) {
            if (event.actionMasked == MotionEvent.ACTION_UP && isOverToast(event)) tap()
            return true
        }
        return super.dispatchTouchEvent(event)
    }

    private fun isOverToast(event: MotionEvent): Boolean = event.x >= toastView.left &&
        event.x <= toastView.right &&
        event.y >= toastView.top + toastView.translationY &&
        event.y <= toastView.bottom + toastView.translationY

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        // Where iOS's overlay toast rests: 12 dp inside the safe area at the sides, as wide as on a large phone
        val (columnLeft, columnRight) = restingColumn(MeasureSpec.getSize(widthMeasureSpec))
        val toastWidth =
            min(columnRight - columnLeft - 2 * TOAST_INSET_DP.dp, MAX_TOAST_WIDTH_DP.dp)
        (toastView.layoutParams as LayoutParams).width = toastWidth.coerceAtLeast(0)
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    }

    /**
     * The sides of the screen the toast rests over, inside the safe area, in the layer: the column beside a sidebar,
     * or the whole width
     */
    private fun restingColumn(width: Int): Pair<Int, Int> {
        val safe = safeInsets()
        val left = safe.left
        val right = width - safe.right
        val screen = underlying.viewControllers.lastOrNull()?.view
            ?.takeIf { it.isAttachedToWindow && it.width > 0 }
            ?: return left to right
        val rect = rectInLayer(screen, screen.width, screen.height)
        val columnLeft = max(left, rect.left.roundToInt())
        val columnRight = min(right, rect.right.roundToInt())
        return if (columnRight > columnLeft) columnLeft to columnRight else left to right
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        val safe = safeInsets()
        val width = right - left
        val height = bottom - top
        val toastWidth = toastView.measuredWidth
        val toastHeight = toastView.measuredHeight
        val (columnLeft, columnRight) = restingColumn(width)
        val toastLeft = columnLeft + (columnRight - columnLeft - toastWidth) / 2
        val toastBottom = min(
            height - safe.bottom - ToastView.SPACING_ABOVE_SYSTEM_BAR_DP.dp,
            underlyingToastBottom()
        )
        toastView.layout(toastLeft, toastBottom - toastHeight, toastLeft + toastWidth, toastBottom)
        // Along the edges of what the veil covers: the window's, or those of a confirmation in its middle
        val cover = coverFrame()
        glow.layout(
            cover.left.roundToInt(),
            cover.top.roundToInt(),
            cover.right.roundToInt(),
            cover.bottom.roundToInt()
        )
        layoutVeil()
        frozenApp?.layout(0, 0, width, height)
        for (part in listOfNotNull(bar, pinpad, fadingScreen)) {
            val frame = part.tag as Rect
            part.layout(frame.left, frame.top, frame.right, frame.bottom)
        }
        flyer?.let { it.layout(0, 0, it.measuredWidth, it.measuredHeight) }
        for (still in stills) still.view.layout(0, 0, still.width, still.height)
    }

    private fun layoutVeil() {
        veil.layout(
            veilRect.left.roundToInt(),
            veilRect.top.roundToInt(),
            veilRect.right.roundToInt(),
            veilRect.bottom.roundToInt()
        )
        veil.invalidateOutline()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        if (oldw == 0 || oldh == 0) return
        // A turn, a fold or a resize: the veil takes the confirmation's new frame, the header starts from where it
        // would be, the light and the toast take the new edges, and the still of the app, which can't follow, makes
        // way for the app itself
        for (view in listOfNotNull(frozenApp, bar, pinpad, fadingScreen)) view.visibility = GONE
        updateVeil()
        if (veilFillsWindow) veilRect.set(0f, 0f, w.toFloat(), h.toFloat())
        flightStartX *= w.toFloat() / oldw
        flightStartY *= h.toFloat() / oldh
    }

    // The insets come apart from a resize, as on a turn by half or a fold
    override fun onApplyWindowInsets(insets: WindowInsets): WindowInsets {
        displayRadius = displayCornerRadius()
        if (veilFrameView != null) shapeGlow() else glow.cornerRadius = displayRadius
        requestLayout()
        return super.onApplyWindowInsets(insets)
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        releaseStill()
        // Its window went before it could finish, which ends it, so neither the next toast nor what waits for this one
        // waits for a toast that can no longer land
        if (!isFinished) {
            stop()
            takeCovered()?.invoke()
            onFinished(this)
        }
        runWhenGone()
        runWhenSettled()
    }

    fun play(
        header: View?,
        frame: View?,
        screen: View?,
        onCovered: () -> Unit,
        makeHeader: (() -> View?)?
    ) {
        this.onCovered = onCovered
        veilFrameView = frame
        veilScreenView = screen
        Haptics.play(this, HapticType.SUCCESS)
        if (!isMotionAllowed) {
            playReduced()
            return
        }
        // Nothing shows until the still of the window is drawn, which shows the window as it stands
        toastView.visibility = INVISIBLE
        toastView.setTextAlpha(0f)
        toastView.setPictureAlpha(0f)
        toastView.setGlassAlpha(0f)
        toastView.setDrop(0f, 0f, 0f, 0f, 0f)
        doOnFirstLayout {
            displayRadius = displayCornerRadius()
            glow.cornerRadius = displayRadius
            veil.setBackgroundColor(veilColor)
            updateVeil()
            sheetRadius = veilRadius
            opensUp = veilFrameView != null && !isWholeWindow(veilFrame) &&
                veilFrame.left <= EDGE_TOLERANCE && veilFrame.right >= width - EDGE_TOLERANCE
            shapeGlow()
            val flyer = header?.let(::makeFlyer)
                ?: makeHeader?.takeIf { header == null }?.invoke()?.let(::makeStandInFlyer)
            // What the transition takes from the confirmation is drawn before the overlay shows anything, which
            // would otherwise show the veil alone for a frame
            drawStill { image ->
                if (isFinished) {
                    image?.recycle()
                    return@drawStill
                }
                still = image
                start(header.takeIf { flyer != null }, flyer)
            }
        }
    }

    private fun start(header: View?, flyer: FrameLayout?) {
        val image = still
        if (image != null) {
            // The parts are cut from the still first, which then becomes the frozen app itself, so no more than one
            // bitmap of the whole window is kept
            if (header != null) makeScreenParts(image, header)
            if (bar == null) {
                fadingScreen = makeFadingScreen(image)?.also { addView(it, indexOfChild(veil) + 1) }
            }
            still = null
            frozenApp = makeFrozenApp(image).also { addView(it, 0) }
        }
        this.flyer = flyer?.also { addView(it) }
        if (bar != null && flyer != null) {
            val headerTravel =
                coverFrame().centerY() + flyer.measuredHeight * flightStartScale / 2f -
                    flightStartY
            val pinpadHeight = (pinpad?.tag as? Rect)?.height() ?: 0
            pinpadTravel = max(headerTravel, 0f) + pinpadHeight * PINPAD_EXTRA_TRAVEL
        }
        makeStills()
        planEnd()
        glow.prepare()
        requestLayout()
        startTimeline()
    }

    // Where the end goes: the assets fly into the toast, which opens around its picture as they land, or the header
    // shrinks into the toast, which opens from its middle a little after
    private fun planEnd() {
        if (stills.isEmpty()) {
            val delay = if (flyer == null) 0f else Timing.COLLAPSE_OPEN_DELAY
            openTime = Timing.LIFT + delay
            textTime = openTime + Timing.COLLAPSE_TEXT_DELAY
            settleTime = Timing.LIFT + delay + Timing.COLLAPSE_SETTLE
            landingTime = Float.MAX_VALUE
            toastView.setPictureAlpha(1f)
            return
        }
        landingTime = Timing.LIFT + Timing.TRAVEL + (stills.size - 1) * Timing.STAGGER
        openTime = landingTime - Timing.TOAST_AHEAD
        textTime = landingTime - Timing.TEXT_AHEAD
        settleTime = landingTime + Timing.SETTLE_AFTER_LANDING
    }

    /**
     * Stills of the header's assets as they stand once their spin has ended: each asset apart on its own, and
     * overlapping ones, as a row of NFTs, together with their rings. What stands on an asset flies in its still.
     */
    private fun makeStills() {
        val groups = mutableListOf<MutableList<AssetImage>>()
        for (asset in assetImages) {
            val last = groups.lastOrNull()
            val bounds = last?.map {
                it.rect
            }?.reduce { union, rect -> RectF(union).apply { union(rect) } }
            if (bounds != null && RectF(bounds).apply { inset(1f, 1f) }.intersects(
                    asset.rect.left,
                    asset.rect.top,
                    asset.rect.right,
                    asset.rect.bottom
                )
            ) {
                last.add(asset)
            } else {
                groups.add(mutableListOf(asset))
            }
        }
        for (group in groups) {
            val bounds = RectF(group.first().rect)
            group.forEach { bounds.union(it.rect) }
            // Room around the assets for what is drawn past their frame, as the ring of overlapping ones
            val margin = max(
                STILL_MARGIN_DP.dp.toFloat(),
                min(bounds.width(), bounds.height()) * STILL_MARGIN_SHARE
            ).roundToInt()
            val image = createBitmap(
                (bounds.width() + 2 * margin).roundToInt().coerceAtLeast(1),
                (bounds.height() + 2 * margin).roundToInt().coerceAtLeast(1)
            )
            val canvas = Canvas(image)
            for (asset in group) {
                canvas.drawBitmap(
                    asset.bitmap,
                    asset.rect.left - bounds.left + margin,
                    asset.rect.top - bounds.top + margin,
                    null
                )
            }
            val view = FrameLayout(context).apply {
                clipChildren = false
                visibility = GONE
                importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
                addView(
                    ImageView(context).apply {
                        setImageBitmap(image)
                        scaleType = ImageView.ScaleType.FIT_XY
                    },
                    LayoutParams(image.width, image.height)
                )
            }
            val indices = group.map { it.index }
            val attachments = attachmentImages.filter { it.index in indices }.map { attachment ->
                ImageView(context).apply {
                    setImageBitmap(attachment.bitmap)
                    scaleType = ImageView.ScaleType.FIT_XY
                    translationX = attachment.rect.left - bounds.left + margin
                    translationY = attachment.rect.top - bounds.top + margin
                }.also {
                    view.addView(
                        it,
                        LayoutParams(attachment.bitmap.width, attachment.bitmap.height)
                    )
                }
            }
            stills.add(
                FlightStill(view, image, bounds, image.width, image.height, attachments, group)
            )
            addView(view, LayoutParams(image.width, image.height))
        }
    }

    /**
     * Covers the confirmation's own frame, a sheet or a window on a tablet and the whole window on a phone, rounded as
     * its sheet; once the flow has left the window, the whole window
     */
    private fun updateVeil() {
        veilFrame.set(0f, 0f, width.toFloat(), height.toFloat())
        val frame = veilFrameView?.takeIf { it.isAttachedToWindow }
        for (view in listOfNotNull(frame, veilScreenView?.takeIf { it.isAttachedToWindow })) {
            val rect = rectInLayer(view, view.width, view.height)
            if (!rect.isEmpty && RectF(veilFrame).intersect(rect)) veilFrame.intersect(rect)
        }
        veilRadius = if (isWholeWindow(veilFrame)) 0f else frameCornerRadius(frame)
        veilRect.set(veilFrame)
        if (!isInLayout) requestLayout()
    }

    private fun isWholeWindow(rect: RectF) = rect.width() >= width && rect.height() >= height

    // The light runs along the display's rounded edges, or along those of a confirmation in the middle of the window,
    // drawn with its rounding and cut to it
    private fun shapeGlow() {
        val isWindow = opensUp || isWholeWindow(veilFrame)
        val radius = if (isWindow) displayRadius else sheetRadius
        glow.cornerRadius = radius
        glow.clipToOutline = !isWindow
        glow.outlineProvider = object : ViewOutlineProvider() {
            override fun getOutline(view: View, outline: Outline) {
                outline.setRoundRect(0, 0, view.width, view.height, radius)
            }
        }
    }

    // The frame the header falls to the middle of: the window for a sheet that opens up into it
    private fun coverFrame(): RectF =
        if (opensUp) RectF(0f, 0f, width.toFloat(), height.toFloat()) else RectF(veilFrame)

    // Without motion the flow closes at once, and the toast is there on the next frame, on the screen under the flow
    private fun playReduced() {
        takeCovered()?.invoke()
        isSettled = true
        toastView.alpha = 0f
        postOnAnimation { toastView.alpha = 1f }
        doOnFirstLayout { settle() }
    }

    private fun startTimeline() {
        // On until the scattered pieces have fallen away, past the toast settling
        val piecesEnd = if (stills.isEmpty()) 0f else landingTime + Timing.PIECES_LIFE
        val end = maxOf(settleTime, Timing.VEIL_OUT + Timing.VEIL_OUT_DURATION, piecesEnd)
        timeline = ValueAnimator.ofFloat(0f, end).apply {
            duration = (end * 1000).toLong()
            interpolator = LinearInterpolator()
            addUpdateListener { render(it.animatedValue as Float) }
            addListener(object : AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: Animator) {
                    if (timeline !== animation) return
                    timeline = null
                    render(end)
                    settle()
                }
            })
            start()
        }
    }

    private fun render(time: Float) {
        // Without its parts the confirmation fades under the veil first
        if (time >=
            if (bar == null) Timing.VEIL_IN_DURATION else Timing.COVERED
        ) {
            takeCovered()?.invoke()
        }
        renderVeil(time)
        renderScreen(time)
        glow.render(time)
        flyer?.let { renderFlight(it, time) }
        renderSpin(time)
        renderStills(time)
        renderToast(time)
        pieces.render(time)
        if (time >= Timing.WIND_UP && !isToastTappable) {
            // The flow has closed by now, so the toast takes its place above the bar of the screen that shows, before
            // the assets set off for it
            isToastTappable = true
            requestLayout()
        }
        if (time >= settleTime) settle()
    }

    // The veil comes over the confirmation at once under its parts, or fades in without them, and a sheet opens up
    // into the whole window as the header falls, its top corners straightening into the display's
    private fun renderVeil(time: Float) {
        val fadeIn = if (bar != null || fadingScreen != null) {
            1f
        } else {
            EASE_BOTH.getInterpolation((time / Timing.VEIL_IN_DURATION).coerceIn(0f, 1f))
        }
        val fadeOut = EASE_BOTH.getInterpolation(
            ((time - Timing.VEIL_OUT) / Timing.VEIL_OUT_DURATION).coerceIn(0f, 1f)
        )
        veil.alpha = fadeIn * (1f - fadeOut)
        if (!opensUp || veilFillsWindow) return
        val progress = criticalSpring((time - Timing.BAR_FADE) / Timing.SHEET_OPENING)
        veilRect.set(
            veilFrame.left * (1f - progress),
            veilFrame.top * (1f - progress),
            veilFrame.right + (width - veilFrame.right) * progress,
            veilFrame.bottom + (height - veilFrame.bottom) * progress
        )
        veilRadius = sheetRadius + (displayRadius - sheetRadius) * progress
        layoutVeil()
        if (progress >= 1f) veilFillsWindow = true
    }

    // The bar above the header fades, the pinpad slides down out of the header's way, at its pace but further, fading
    // as it goes, and the still of the app goes once the veil has filled the window or as the veil fades
    private fun renderScreen(time: Float) {
        bar?.alpha = 1f - EASE_BOTH.getInterpolation((time / Timing.BAR_FADE).coerceIn(0f, 1f))
        pinpad?.let { pinpad ->
            pinpad.translationY =
                pinpadTravel * FALL.getInterpolation((time / Timing.SETTLE).coerceIn(0f, 1f))
            pinpad.alpha =
                1f - EASE_BOTH.getInterpolation((time / Timing.PINPAD_FADE).coerceIn(0f, 1f))
        }
        // Without its parts the confirmation as it stood fades over the veil, whatever the flow does under it meanwhile,
        // and the still of the app comes after it
        val screenFade = (time / Timing.VEIL_IN_DURATION).coerceIn(0f, 1f)
        fadingScreen?.let { screen ->
            screen.alpha = 1f - EASE_BOTH.getInterpolation(screenFade)
            if (screenFade >= 1f) screen.visibility = GONE
        }
        val frozenApp = frozenApp ?: return
        if (bar == null && screenFade < 1f) {
            frozenApp.visibility = INVISIBLE
            return
        }
        if (frozenApp.visibility == INVISIBLE) frozenApp.visibility = VISIBLE
        if (opensUp) {
            if (time >= Timing.BAR_FADE + Timing.SHEET_OPENING) frozenApp.visibility = GONE
        } else {
            val fadeStart = Timing.VEIL_OUT - Timing.COVERED
            frozenApp.alpha = 1f - EASE_BOTH.getInterpolation(
                ((time - fadeStart) / Timing.FROZEN_FADE_DURATION).coerceIn(0f, 1f)
            )
        }
    }

    // The header falls to the middle in one motion, swelling a little on the way and back to its size as it comes to
    // rest, and waits there. Its assets then leave it for the toast as the rest of it fades, or, without assets to
    // fly, it shrinks into the toast, fading.
    private fun renderFlight(flyer: FrameLayout, time: Float) {
        val baseScale = flightStartScale
        val cover = coverFrame()
        val middleX = cover.centerX()
        val middleY = cover.centerY() + flyer.measuredHeight * baseScale / 2f
        val fall = FALL.getInterpolation((time / Timing.SETTLE).coerceIn(0f, 1f))
        var x = flightStartX + (middleX - flightStartX) * fall
        var y = flightStartY + (middleY - flightStartY) * fall
        // A stand-in comes up in place as the confirmation fades under the veil, so the two never stand over each other
        val appearance = STAND_IN_SPRING.getInterpolation(
            ((time - Timing.STAND_IN_DELAY) / Timing.STAND_IN).coerceIn(0f, 1f)
        )
        var scale = if (isStandIn) {
            baseScale * (STAND_IN_SCALE + (1f - STAND_IN_SCALE) * appearance)
        } else {
            baseScale * sample(time, SCALE_TIMES, SCALES, SCALE_EASINGS)
        }
        var alpha = if (isStandIn) appearance.coerceIn(0f, 1f) else 1f
        if (stills.isNotEmpty()) {
            alpha *=
                1f -
                EASE_OUT.getInterpolation(
                    ((time - Timing.LIFT) / Timing.HEADER_FADE).coerceIn(0f, 1f)
                )
        } else if (time > Timing.LIFT) {
            val progress = COLLAPSE.getInterpolation(
                ((time - Timing.LIFT) / Timing.COLLAPSE).coerceIn(0f, 1f)
            )
            val endScale =
                min(baseScale, toastView.height / max(flyer.measuredHeight.toFloat(), 1f)) *
                    COLLAPSE_SCALE
            val endX = toastView.left + toastView.width / 2f
            val endY = toastView.top + toastView.height / 2f + flyer.measuredHeight * endScale / 2f
            x += (endX - x) * progress
            y += (endY - y) * progress
            scale += (endScale - scale) * progress
            alpha = 1f - progress
        }
        flyer.translationX = x - flyer.measuredWidth / 2f
        flyer.translationY = y - flyer.measuredHeight
        flyer.scaleX = scale
        flyer.scaleY = scale
        flyer.alpha = alpha
    }

    /**
     * The assets leave the header, each still put where it stands, and fly into the toast's picture: a toss up a little
     * and down along a curve, swelling as they leave, tilting as they go and shrinking into their place. A swap's two
     * coins land each in its place in the picture, and a row in the whole of it. As they land, the picture takes their
     * place as small pieces of them scatter, and the toast gives under them.
     */
    private fun renderStills(time: Float) {
        val flyer = flyer ?: return
        if (stills.isEmpty() || time < Timing.LIFT) return
        if (!isLifted) {
            isLifted = true
            lift(flyer)
            scheduleLanding(time)
        }
        // Once the picture under them has drawn the stills fade over it, taking what it doesn't show, as a token's
        // chain
        val fade = EASE_OUT.getInterpolation(
            ((time - landingTime - Timing.STILLS_LINGER) / Timing.STILLS_FADE).coerceIn(0f, 1f)
        )
        // What stands on an asset fades on the way
        val attachmentAlpha = 1f - (
            (time - Timing.LIFT - Timing.ATTACHMENT_FADE_DELAY) / Timing.ATTACHMENT_FADE
            ).coerceIn(0f, 1f)
        stills.forEachIndexed { index, still ->
            val progress = ((time - Timing.LIFT - index * Timing.STAGGER) / Timing.TRAVEL).coerceIn(
                0f,
                1f
            )
            val (x, y) = still.positionAt(TRAVEL_PACE.getInterpolation(progress))
            val scale =
                still.startScale *
                    sample(
                        progress,
                        FLIGHT_SCALE_TIMES,
                        floatArrayOf(1f, 1.06f, still.endScale),
                        FLIGHT_SCALE_EASINGS
                    )
            still.view.translationX = x - still.width / 2f
            // From the landing on, the still's give moves it
            if (time < landingTime) still.view.translationY = y - still.height / 2f
            still.view.scaleX = scale
            still.view.scaleY = scale
            still.view.rotation = sample(progress, TILT_TIMES, TILTS, TILT_EASINGS)
            // A row closes up as the still shrinks, once it has swelled
            still.row?.progress = ROW_SHRINK.getInterpolation(
                ((progress - ROW_HOLD) / (1f - ROW_HOLD)).coerceIn(0f, 1f)
            )
            still.view.alpha = 1f - fade
            still.view.visibility = if (fade >= 1f) GONE else VISIBLE
            still.attachments.forEach { it.alpha = attachmentAlpha }
        }
        if (time >= landingTime && !isLanded) {
            isLanded = true
            land()
        }
    }

    // The stills stand over the header's own assets, which hide under them, where the header stands now
    private fun lift(flyer: FrameLayout) {
        val scale = flyer.scaleX
        fun toLayer(x: Float, y: Float) = Pair(
            flyer.translationX + flyer.pivotX + (x - flyer.pivotX) * scale,
            flyer.translationY + flyer.pivotY + (y - flyer.pivotY) * scale
        )
        val toastLeft = toastView.left.toFloat()
        val toastTop = toastView.top.toFloat()
        val picture = toastView.pictureRect() ?: RectF(
            FALLBACK_PICTURE_START_DP.dp.toFloat(),
            toastView.height / 2f - FALLBACK_PICTURE_SIZE_DP.dp / 2f,
            (FALLBACK_PICTURE_START_DP + FALLBACK_PICTURE_SIZE_DP).dp.toFloat(),
            toastView.height / 2f + FALLBACK_PICTURE_SIZE_DP.dp / 2f
        )
        val assetRects = toastView.pictureAssetRects()
        stills.forEachIndexed { index, still ->
            val target = if (stills.size > 1 &&
                assetRects.size >= stills.size
            ) {
                assetRects[index]
            } else {
                picture
            }
            val (startX, startY) = toLayer(still.bounds.centerX(), still.bounds.centerY())
            still.startScale = scale
            // The asset alone fills its place in the picture, without the room around it
            still.endScale =
                target.height() / max((still.bounds.height() - 2 * assetInset) * scale, 1f)
            still.setPath(startX, startY, toastLeft + target.centerX(), toastTop + target.centerY())
            still.view.visibility = VISIBLE
            if (target === picture) makeRow(still, picture)
        }
        spinningAssets.forEach { it.view.visibility = INVISIBLE }
        flyerAttachments.forEach { it.visibility = INVISIBLE }
    }

    /**
     * Parts a row of overlapping assets in their still, each to close up into its place in the toast's row on the way.
     * A row the picture lays out wider than the header, where the still would show what lies under the next asset, or
     * one the picture doesn't hold all of, flies as it is.
     */
    private fun makeRow(still: FlightStill, picture: RectF) {
        val count = still.assets.size
        val toastRects = toastView.pictureAssetRects()
        val toastRadii = toastView.pictureAssetCornerRadii()
        if (count < 2 || toastRects.size != count || toastRadii.size != count) return
        if (assetImages.size != count || assetCornerRadii.size < count ||
            picture.height() <= 0f
        ) {
            return
        }
        val insides = still.assets.mapNotNull { it.inside }
        if (insides.size != count) return
        // Pixels in the still per pixel in the toast, as the still shrinks into the picture
        val ring = assetInset.toFloat()
        val scale = (still.bounds.height() - 2 * ring) / picture.height()
        val originX = still.bounds.left - (still.width - still.bounds.width()) / 2f
        val originY = still.bounds.top - (still.height - still.bounds.height()) / 2f
        val parts = still.assets.mapIndexed { position, asset ->
            val toastRect = toastRects[position]
            RowStillView.Part(
                image = insides[position],
                start = PointF(asset.rect.centerX() - originX, asset.rect.centerY() - originY),
                end = PointF(
                    still.width / 2f + (toastRect.centerX() - picture.centerX()) * scale,
                    still.height / 2f + (toastRect.centerY() - picture.centerY()) * scale
                ),
                startRadius = assetCornerRadii[asset.index],
                endRadius = toastRadii[position] * scale
            )
        }
        // The picture's row may not stand further apart than the header's
        for (position in 0 until count - 1) {
            val headerStep = parts[position + 1].start.x - parts[position].start.x
            val toastStep = parts[position + 1].end.x - parts[position].end.x
            if (abs(toastStep) > abs(headerStep) + ROW_STEP_TOLERANCE) return
        }
        val row = RowStillView(context, parts, ring, toastView.pictureAssetGap * scale)
        still.view.getChildAt(0)?.visibility = INVISIBLE
        still.view.addView(row, 1, LayoutParams(still.width, still.height))
        row.measure(
            MeasureSpec.makeMeasureSpec(still.width, MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(still.height, MeasureSpec.EXACTLY)
        )
        row.layout(0, 0, still.width, still.height)
        still.row = row
    }

    /**
     * What comes as the assets land is set going as they set off, timed for that moment by the animators' own clock
     * rather than by the first frame of the timeline past it: pieces of the assets scatter from under the picture, over
     * the toast's panel, and the toast gives with the stills over it
     */
    private fun scheduleLanding(time: Float) {
        val picture = toastView.pictureRect()
        val centerX = picture?.centerX()
            ?: (FALLBACK_PICTURE_START_DP + FALLBACK_PICTURE_SIZE_DP / 2).dp.toFloat()
        val centerY = picture?.centerY() ?: (toastView.height / 2f)
        // The assets alone, with as little room around them as the pieces were cut from at first
        val images = stills.mapNotNull { still ->
            val inset = ((still.width - still.bounds.width()) / 2f - STILL_MARGIN_DP.dp)
                .roundToInt().coerceAtLeast(0)
            runCatching {
                Bitmap.createBitmap(
                    still.image,
                    inset,
                    inset,
                    still.image.width - 2 * inset,
                    still.image.height - 2 * inset
                )
            }.getOrNull()
        }
        pieces.scatter(
            landingTime,
            centerX,
            centerY,
            picture?.width() ?: FALLBACK_PICTURE_SIZE_DP.dp.toFloat(),
            images
        )
        images.forEach { image -> if (stills.none { it.image === image }) image.recycle() }
        val delayMs = ((landingTime - time) * MS_PER_SECOND).roundToLong().coerceAtLeast(0)
        toastGive = makeGive(toastView, 0f, delayMs).apply { start() }
        stills.forEach { still ->
            val (_, y) = still.positionAt(1f)
            stillGives += makeGive(still.view, y - still.height / 2f, delayMs).apply { start() }
        }
    }

    // 3 dp down and back from where the view rests
    private fun makeGive(view: View, restingY: Float, delayMs: Long): Animator {
        val depth = GIVE_DP.dp.toFloat()
        val dip = PropertyValuesHolder.ofKeyframe(
            View.TRANSLATION_Y,
            Keyframe.ofFloat(0f, restingY),
            Keyframe.ofFloat(GIVE_PEAK, restingY + depth).apply { interpolator = EASE_OUT },
            Keyframe.ofFloat(1f, restingY).apply { interpolator = EASE_BOTH }
        )
        return ObjectAnimator.ofPropertyValuesHolder(view, dip).apply {
            duration = (Timing.GIVE * MS_PER_SECOND).roundToLong()
            startDelay = delayMs
            interpolator = LinearInterpolator()
        }
    }

    private fun land() {
        Haptics.play(this, HapticType.LIGHT_TAP)
    }

    // A coin turns three times and an NFT once, picking up speed gently and slowing into place, a row of them setting
    // off a step apart and all ending together as the wave does. As on iOS and Classic, the right side goes away first,
    // which a falling rotationY turns.
    private fun renderSpin(time: Float) {
        val end = Timing.WAVE_START + Timing.WAVE - Timing.SPIN_START
        spinningAssets.forEachIndexed { index, asset ->
            val delay = index * Timing.SPIN_STEP
            val duration = max(end - delay, Timing.SPIN_MIN)
            val progress = ((time - Timing.SPIN_START - delay) / duration).coerceIn(0f, 1f)
            asset.turn(-FULL_TURN * asset.turns * SPIN.getInterpolation(progress))
        }
    }

    // The toast opens from a round drop around its picture into the panel, the glass coming as it grows, and its text
    // comes sliding in; the picture shows as the assets land in it
    private fun renderToast(time: Float) {
        // Once it has settled and opened the toast is left to follow the screen under it
        if (time < openTime || (isEnded && time >= openTime + Timing.OPENING)) return
        if (!isBlurAttached) {
            isBlurAttached = true
            // The flow under the veil has closed by now, so the glass blurs the screen the toast rests on, and the
            // toast takes its place above that screen's bar
            toastView.attachBlurRoot(window.topNavigationController)
            requestLayout()
        }
        toastView.visibility = VISIBLE
        val width = toastView.width.toFloat()
        val height = toastView.height.toFloat()
        val picture = toastView.pictureRect()
        val fromX = if (stills.isEmpty()) width / 2f else picture?.centerX() ?: width / 2f
        val fromY = if (stills.isEmpty()) height / 2f else picture?.centerY() ?: height / 2f
        val progress = OPENING_SPRING.getInterpolation(
            ((time - openTime) / Timing.OPENING).coerceIn(0f, 1f)
        )
        val drop = DROP_DP.dp.toFloat()
        val radius = drop / 2f + (SuccessToastView.CORNER_RADIUS_DP.dp - drop / 2f) * progress
        toastView.setDrop(
            fromX + (width / 2f - fromX) * progress,
            fromY + (height / 2f - fromY) * progress,
            drop + (width - drop) * progress,
            drop + (height - drop) * progress,
            radius.coerceAtLeast(0f)
        )
        toastView.setGlassAlpha(progress.coerceIn(0f, 1f))
        val text = EASE_OUT.getInterpolation(((time - textTime) / Timing.TEXT_IN).coerceIn(0f, 1f))
        toastView.setTextAlpha(text)
        if (stills.isNotEmpty()) {
            // The picture shows at once under the stills, which stand exactly over it, and never fades
            toastView.setPictureAlpha(if (time >= landingTime) 1f else 0f)
        }
        toastView.elevation = SHADOW_ELEVATION_DP.dp * (
            (time - openTime - Timing.SHADOW_DELAY) / Timing.SHADOW_IN_DURATION
            ).coerceIn(0f, 1f)
    }

    private fun settle() {
        if (isFinished || isEnded) return
        isEnded = true
        isSettled = true
        isToastTappable = true
        flyer?.let { removeView(it) }
        flyer = null
        spinningAssets.clear()
        stillGives.forEach { it.cancel() }
        stillGives.clear()
        stills.forEach { removeView(it.view) }
        stills.clear()
        assetImages.clear()
        attachmentImages.clear()
        flyerAttachments.clear()
        for (view in listOfNotNull(frozenApp, bar, pinpad, fadingScreen)) removeView(view)
        frozenApp = null
        fadingScreen = null
        bar = null
        pinpad = null
        releaseStill()
        veil.visibility = GONE
        glow.visibility = GONE
        if (!isBlurAttached) {
            isBlurAttached = true
            toastView.attachBlurRoot(window.topNavigationController)
        }
        toastView.visibility = VISIBLE
        toastView.showFull()
        toastView.setContentAlpha(1f)
        toastView.setTextAlpha(1f)
        toastView.setPictureAlpha(1f)
        toastView.setGlassAlpha(1f)
        // The give runs on past the settling
        if (toastGive?.isStarted != true) toastView.translationY = 0f
        toastView.elevation = SHADOW_ELEVATION_DP.dp.toFloat()
        if (onTap != null) {
            ToastShine.play(
                toastView,
                SuccessToastView.CORNER_RADIUS_DP.dp.toFloat(),
                Timing.SHINE_DELAY_MS
            )
        }
        toastView.announceForAccessibility(toastView.contentDescription)
        postDelayed(hideRunnable, Timing.TOAST_LIFE_MS)
        postDelayed(followRunnable, FOLLOW_INTERVAL_MS)
        runWhenSettled()
    }

    /** Runs [action] once the toast has gone, or at once if it has */
    fun doWhenGone(action: () -> Unit) {
        if (isFinished || !isAttachedToWindow) action() else whenGone.add(action)
    }

    private fun runWhenGone() {
        val actions = whenGone.toList()
        whenGone.clear()
        actions.forEach { it() }
    }

    /** Runs [action] once the toast has landed, or at once if it has or has gone */
    fun doWhenSettled(action: () -> Unit) {
        if (isSettled || isFinished) action() else whenSettled.add(action)
    }

    private fun runWhenSettled() {
        val actions = whenSettled.toList()
        whenSettled.clear()
        actions.forEach { it() }
    }

    fun finish(animated: Boolean) {
        if (isFinished) return
        stop()
        takeCovered()?.invoke()
        onFinished(this)
        runWhenGone()
        runWhenSettled()
        if (!animated || !isMotionAllowed) {
            (parent as? ViewGroup)?.removeView(this)
            return
        }
        // As the Agent's overlay toast leaves: fading as it shrinks back
        toastView.animate()
            .alpha(0f)
            .scaleX(HIDDEN_SCALE)
            .scaleY(HIDDEN_SCALE)
            .setDuration(Timing.HIDE_MS)
            .setInterpolator(EASE_OUT)
            .withEndAction { (parent as? ViewGroup)?.removeView(this) }
            .start()
    }

    // Ends its motion and timers, as it finishes or its window goes
    private fun stop() {
        isFinished = true
        isSettled = false
        removeCallbacks(hideRunnable)
        removeCallbacks(followRunnable)
        timeline?.let {
            timeline = null
            it.cancel()
        }
        toastGive?.cancel()
        stillGives.forEach { it.cancel() }
    }

    // Glides to where the app's toasts rest on the screen that shows now, when that has moved
    private fun followScreen() {
        if (isFinished || !isLaidOut) return
        val bottom = min(
            height - safeInsets().bottom - ToastView.SPACING_ABOVE_SYSTEM_BAR_DP.dp,
            underlyingToastBottom()
        )
        val shift = bottom - toastView.bottom
        if (abs(shift) < FOLLOW_TOLERANCE_PX) return
        toastGive?.end()
        toastView.offsetTopAndBottom(shift)
        toastView.translationY -= shift
        toastView.animate().translationY(
            0f
        ).setDuration(FOLLOW_DURATION_MS).setInterpolator(EASE_OUT).start()
    }

    private fun tap() {
        if (!isSettled && !isToastTappable) return
        val onTap = onTap
        finish(animated = true)
        onTap?.invoke()
    }

    private fun takeCovered(): (() -> Unit)? = onCovered.also { onCovered = null }

    private fun releaseStill() {
        still?.recycle()
        still = null
    }

    private fun doOnFirstLayout(action: () -> Unit) {
        if (isLaidOut && width > 0) {
            action()
            return
        }
        addOnLayoutChangeListener(object : OnLayoutChangeListener {
            override fun onLayoutChange(
                v: View,
                left: Int,
                top: Int,
                right: Int,
                bottom: Int,
                oldLeft: Int,
                oldTop: Int,
                oldRight: Int,
                oldBottom: Int
            ) {
                if (right - left <= 0) return
                removeOnLayoutChangeListener(this)
                if (!isFinished) action()
            }
        })
    }

    /**
     * The window as it shows, copied from its surface so the frame is exactly what is on screen; null where the copy
     * isn't available. The overlay shows nothing until it comes.
     */
    private fun drawStill(onDrawn: (Bitmap?) -> Unit) {
        val surfaceWindow = window.window
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || surfaceWindow == null) {
            onDrawn(null)
            return
        }
        val location = IntArray(2).also(::getLocationInWindow)
        val source = Rect(location[0], location[1], location[0] + width, location[1] + height)
        val image = try {
            createBitmap(width, height)
        } catch (_: OutOfMemoryError) {
            onDrawn(null)
            return
        }
        try {
            PixelCopy.request(surfaceWindow, source, image, { result ->
                if (result == PixelCopy.SUCCESS) {
                    onDrawn(image)
                } else {
                    image.recycle()
                    onDrawn(null)
                }
            }, Handler(Looper.getMainLooper()))
        } catch (_: IllegalArgumentException) {
            image.recycle()
            onDrawn(null)
        }
    }

    // The confirmation's frame as it stood, rounded as the veil, laid out where it stood
    private fun makeFadingScreen(image: Bitmap): ImageView? {
        val frame = Rect()
        veilFrame.roundOut(frame)
        frame.intersect(0, 0, image.width, image.height)
        if (frame.isEmpty) return null
        val part = try {
            Bitmap.createBitmap(image, frame.left, frame.top, frame.width(), frame.height())
        } catch (_: OutOfMemoryError) {
            return null
        }
        val radius = veilRadius
        return ImageView(context).apply {
            setImageBitmap(part)
            scaleType = ImageView.ScaleType.FIT_XY
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            tag = frame
            clipToOutline = radius > 0f
            outlineProvider = object : ViewOutlineProvider() {
                override fun getOutline(view: View, outline: Outline) {
                    outline.setRoundRect(0, 0, view.width, view.height, radius)
                }
            }
            layoutParams = LayoutParams(frame.width(), frame.height())
        }
    }

    // The app as it stood, with the confirmation's frame in the veil's color, so the confirmation never shows again
    // as the veil fades over it: painted into the still, which it takes
    private fun makeFrozenApp(image: Bitmap): ImageView {
        Canvas(image).drawRoundRect(
            veilFrame,
            veilRadius,
            veilRadius,
            Paint(Paint.ANTI_ALIAS_FLAG).apply { color = veilColor }
        )
        return ImageView(context).apply {
            setImageBitmap(image)
            scaleType = ImageView.ScaleType.FIT_XY
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            layoutParams = LayoutParams(MATCH_PARENT, MATCH_PARENT)
        }
    }

    /**
     * The confirmation without its header, cut where the header ends: the bar above the header and the pinpad below
     * it, each with the sheet's corners on its side, over the veil
     */
    private fun makeScreenParts(image: Bitmap, header: View) {
        val frame = Rect()
        veilFrame.roundOut(frame)
        frame.intersect(0, 0, image.width, image.height)
        val headerRect = rectInLayer(header, header.width, header.height)
        val cut = headerRect.bottom.roundToInt().coerceIn(frame.top, frame.bottom)
        if (cut <= frame.top || cut >= frame.bottom) return
        // The header flies on its own, so its place stays in the veil's color
        Canvas(image).drawRect(headerRect, Paint().apply { color = veilColor })
        val radius = veilRadius
        fun makePart(top: Int, bottom: Int, isTop: Boolean): ImageView {
            val partFrame = Rect(frame.left, top, frame.right, bottom)
            val part = Bitmap.createBitmap(image, frame.left, top, frame.width(), bottom - top)
            return ImageView(context).apply {
                setImageBitmap(part)
                scaleType = ImageView.ScaleType.FIT_XY
                importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
                tag = partFrame
                clipToOutline = radius > 0f
                outlineProvider = object : ViewOutlineProvider() {
                    override fun getOutline(view: View, outline: Outline) {
                        // The corners of the sheet's side only
                        val extra = radius.roundToInt()
                        if (isTop) {
                            outline.setRoundRect(0, 0, view.width, view.height + extra, radius)
                        } else {
                            outline.setRoundRect(0, -extra, view.width, view.height, radius)
                        }
                    }
                }
                layoutParams = LayoutParams(partFrame.width(), partFrame.height())
            }
        }
        // Short of memory the confirmation fades under the veil without its parts
        val (bar, pinpad) = try {
            makePart(frame.top, cut, isTop = true) to makePart(cut, frame.bottom, isTop = false)
        } catch (_: OutOfMemoryError) {
            return
        }
        val index = indexOfChild(veil) + 1
        addView(pinpad, index)
        addView(bar, index)
        this.bar = bar
        this.pinpad = pinpad
    }

    /**
     * The header as the passcode screen would show it, laid out at the width of the veil's middle where a header falls
     * to, and standing there
     */
    private fun makeStandInFlyer(header: View): FrameLayout? {
        val cover = coverFrame()
        val width = cover.width().roundToInt()
        if (width <= 0) return null
        // Drawn into the flyer, never shown itself
        header.alpha = 0f
        addView(header, LayoutParams(width, LayoutParams.WRAP_CONTENT))
        header.measure(
            MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
        )
        header.layout(0, 0, width, header.measuredHeight)
        val flyer = makeFlyer(header)
        removeView(header)
        flyer ?: return null
        isStandIn = true
        flightStartScale = 1f
        flightStartX = cover.centerX()
        flightStartY = cover.centerY() + header.measuredHeight / 2f
        return flyer
    }

    /**
     * The header's content without the panel behind it, at the size it shows, its assets apart so they can spin about
     * their upright axis as it falls
     */
    private fun makeFlyer(header: View): FrameLayout? {
        if (!header.isAttachedToWindow || header.width <= 0 || header.height <= 0) return null
        val source = findSpinningAssets(header)
        val captured = source?.spinningAssets.orEmpty()
            .withIndex()
            .filter { (_, asset) -> asset.first.isLaidOutInWindow() }
            .mapNotNull { (index, asset) ->
                val (view, turns) = asset
                runCatching { view.drawToBitmap() }.getOrNull()?.let {
                    CapturedAsset(index, view, turns, it)
                }
            }
        val indices = captured.map { it.index }
        val attachments = source?.assetAttachments.orEmpty()
            .filter { (index, view) -> index in indices && view.isLaidOutInWindow() }
            .mapNotNull { (index, view) ->
                runCatching { view.drawToBitmap() }.getOrNull()?.let {
                    CapturedAsset(index, view, 0, it)
                }
            }
        assetInset = source?.assetInset ?: 0
        assetCornerRadii = source?.assetCornerRadii.orEmpty()
        val background = header.background
        header.background = null
        val hidden = (captured + attachments).map { it.view }
        hidden.forEach { it.visibility = INVISIBLE }
        val image = runCatching { header.drawToBitmap() }.getOrNull()
        hidden.forEach { it.visibility = VISIBLE }
        header.background = background
        image ?: return null
        val rect = rectInLayer(header, header.width, header.height)
        flightStartScale = header.scaleX
        flightStartX = rect.centerX()
        flightStartY = rect.bottom
        val flyer = FrameLayout(context).apply {
            clipChildren = false
            layoutParams = LayoutParams(header.width, header.height)
            pivotX = header.width / 2f
            pivotY = header.height.toFloat()
            addView(
                ImageView(context).apply {
                    setImageBitmap(image)
                    scaleType = ImageView.ScaleType.FIT_XY
                },
                LayoutParams(header.width, header.height)
            )
        }
        val headerLocation = IntArray(2).also(header::getLocationInWindow)
        val places = captured.map { (_, view) ->
            val location = IntArray(2).also(view::getLocationInWindow)
            val left = (location[0] - headerLocation[0]) / max(header.scaleX, MIN_SCALE)
            val top = (location[1] - headerLocation[1]) / max(header.scaleY, MIN_SCALE)
            RectF(left, top, left + view.width, top + view.height)
        }
        val piles = makeSolidPiles(places, captured)
        val chains = mutableListOf<AssetImage>()
        for ((position, capture) in captured.withIndex()) {
            val (index, view, turns, bitmap) = capture
            val place = places[position]
            val pileCard = piles[position]
            if (pileCard != null) {
                val (pile, card) = pileCard
                if (card == 0) {
                    pile.view.translationX = pile.bounds.left
                    pile.view.translationY = pile.bounds.top
                    flyer.addView(
                        pile.view,
                        LayoutParams(
                            ceil(pile.bounds.width()).toInt(),
                            ceil(pile.bounds.height()).toInt()
                        )
                    )
                }
                spinningAssets.add(SpinningAsset(pile.view, turns) { pile.view.setAngle(card, it) })
                assetImages.add(AssetImage(index, RectF(place), bitmap, drawInsideRing(view)))
                continue
            }
            // A token's chain stands on its coin without spinning with it, and flies off with it
            val chain = captureChain(view)
            val picture = chain?.wholeIcon ?: bitmap
            val asset = makeSolidAsset(place, turns, places, picture) ?: run {
                ImageView(context).apply {
                    setImageBitmap(picture)
                    scaleType = ImageView.ScaleType.FIT_XY
                    // As far from the asset as twice its width, as iOS's perspective of a half sets it
                    cameraDistance =
                        view.width * CAMERA_DISTANCE_WIDTHS * resources.displayMetrics.densityDpi /
                        CAMERA_UNITS_PER_INCH
                }
            }
            asset.translationX = place.left
            asset.translationY = place.top
            flyer.addView(asset, LayoutParams(view.width, view.height))
            val turn: (Float) -> Unit = if (asset is SolidAssetView) {
                { angle -> asset.setAngle(0, angle) }
            } else {
                { angle -> asset.rotationY = angle }
            }
            spinningAssets.add(SpinningAsset(asset, turns, turn))
            val bounds = asset.boundsInFlyer(view)
            assetImages.add(
                AssetImage(index, bounds, chain?.wholeIcon ?: bitmap, drawInsideRing(view))
            )
            chain?.let {
                val rect = RectF(it.bounds).apply { offset(bounds.left, bounds.top) }
                chains.add(AssetImage(index, rect, it.image))
            }
        }
        // What stands on the assets stays put as they spin, over them: a token's chain, or what the header marks
        for (chain in chains) {
            val view = ImageView(context).apply {
                setImageBitmap(chain.bitmap)
                scaleType = ImageView.ScaleType.FIT_XY
                translationX = chain.rect.left
                translationY = chain.rect.top
            }
            flyer.addView(view, LayoutParams(chain.bitmap.width, chain.bitmap.height))
            flyerAttachments.add(view)
            attachmentImages.add(chain)
        }
        for ((index, view, _, bitmap) in attachments) {
            val location = IntArray(2).also(view::getLocationInWindow)
            val attachment = ImageView(context).apply {
                setImageBitmap(bitmap)
                scaleType = ImageView.ScaleType.FIT_XY
                translationX = ((location[0] - headerLocation[0]) / max(header.scaleX, MIN_SCALE))
                translationY = ((location[1] - headerLocation[1]) / max(header.scaleY, MIN_SCALE))
            }
            flyer.addView(attachment, LayoutParams(view.width, view.height))
            flyerAttachments.add(attachment)
            attachmentImages.add(AssetImage(index, attachment.boundsInFlyer(view), bitmap))
        }
        // Measured at once, as the first frame of the flight places it before the next layout
        flyer.measure(
            MeasureSpec.makeMeasureSpec(header.width, MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(header.height, MeasureSpec.EXACTLY)
        )
        return flyer
    }

    private fun View.isLaidOutInWindow() = isAttachedToWindow && width > 0 && height > 0

    /**
     * An asset alone turns with a body, as on iOS and Classic, a coin as thick as the wallet logo's and an NFT thinner,
     * as a card, unless its picture isn't an opaque disc or rounded square. One that another overlaps turns with its row,
     * as [makeSolidPiles] makes, or flat.
     */
    private fun makeSolidAsset(
        place: RectF,
        turns: Int,
        places: List<RectF>,
        picture: Bitmap
    ): SolidAssetView? {
        if (abs(place.width() - place.height()) > EDGE_TOLERANCE) return null
        val inner = RectF(place).apply { inset(1f, 1f) }
        if (places.any { it !== place && RectF.intersects(it, inner) }) return null
        val inside = insideRing(picture)
        val face = inside ?: picture
        val asset = SolidAssetView.shapeOf(face)?.let { shape ->
            val halfThickness =
                if (turns >
                    1
                ) {
                    SolidAssetView.COIN_HALF_THICKNESS
                } else {
                    SolidAssetView.CARD_HALF_THICKNESS
                }
            val bounds = RectF(0f, 0f, place.width(), place.height())
            SolidAssetView(
                context,
                listOf(SolidAssetView.Solid(face, shape, halfThickness, bounds, assetInset))
            )
        }
        inside?.recycle()
        return asset
    }

    /**
     * A row of overlapping assets turns as solids in one view, each from its own picture with its ring, the later over
     * the earlier however they turn, as the row lies: a coin as thick as one alone and an NFT as a card. An asset whose
     * picture isn't an opaque disc or rounded square, such as one still loading, turns flat among them. By the place of
     * each asset in the row, with its own place in the view. A row with a chain on an asset turns flat.
     */
    private fun makeSolidPiles(
        places: List<RectF>,
        captured: List<CapturedAsset>
    ): Map<Int, Pair<SolidPile, Int>> {
        val rows = mutableListOf<MutableList<Int>>()
        places.forEachIndexed { position, place ->
            val inner = RectF(place).apply { inset(1f, 1f) }
            val row = rows.lastOrNull()
            if (row != null && row.any { RectF.intersects(places[it], inner) }) {
                row.add(position)
            } else {
                rows.add(mutableListOf(position))
            }
        }
        val piles = mutableMapOf<Int, Pair<SolidPile, Int>>()
        for (row in rows) {
            val hasChain = row.any { (captured[it].view as? WCustomImageView)?.chainBounds != null }
            if (row.size < 2 || hasChain) continue
            val bounds = RectF(places[row.first()]).apply { row.forEach { union(places[it]) } }
            val solids = row.map { position ->
                val place = places[position]
                val picture = captured[position].bitmap
                val isSquare = abs(place.width() - place.height()) <= EDGE_TOLERANCE
                SolidAssetView.Solid(
                    picture,
                    if (isSquare) SolidAssetView.shapeOf(picture) else null,
                    if (captured[position].turns > 1) {
                        SolidAssetView.COIN_HALF_THICKNESS
                    } else {
                        SolidAssetView.CARD_HALF_THICKNESS
                    },
                    RectF(place).apply { offset(-bounds.left, -bounds.top) },
                    0
                )
            }
            val pile = SolidPile(SolidAssetView(context, solids), bounds)
            row.forEachIndexed { card, position -> piles[position] = pile to card }
        }
        return piles
    }

    // A ringed asset's picture within its ring
    private fun insideRing(picture: Bitmap): Bitmap? {
        if (assetInset <= 0) return null
        return runCatching {
            Bitmap.createBitmap(
                picture,
                assetInset,
                assetInset,
                picture.width - 2 * assetInset,
                picture.height - 2 * assetInset
            )
        }.getOrNull()
    }

    // A ringed asset alone, without its ring and what the ring's color fills around its corners
    private fun drawInsideRing(view: View): Bitmap? {
        if (assetInset <= 0) return null
        val ring = view.background
        view.background = null
        val image = runCatching { view.drawToBitmap() }.getOrNull()
        view.background = ring
        image ?: return null
        val inside = runCatching {
            Bitmap.createBitmap(
                image,
                assetInset,
                assetInset,
                image.width - 2 * assetInset,
                image.height - 2 * assetInset
            )
        }.getOrNull()
        if (inside !== image) image.recycle()
        return inside
    }

    /**
     * A token's chain, on a disc of the sheet's color where its icon cuts the coin around it, so it keeps its ring over
     * the coin drawn whole under it, and the icon without it, which the toast's picture shows whole
     */
    private fun captureChain(view: View): ChainCapture? {
        val icon = view as? WCustomImageView ?: return null
        val chainBounds = icon.chainBounds ?: return null
        val chain = icon.drawChain() ?: return null
        val gap = icon.chainSizeGap.roundToInt()
        val bounds = Rect(chainBounds).apply { inset(-gap, -gap) }
        val image = try {
            createBitmap(bounds.width(), bounds.height())
        } catch (_: OutOfMemoryError) {
            chain.recycle()
            return null
        }
        Canvas(image).apply {
            drawCircle(
                bounds.width() / 2f,
                bounds.height() / 2f,
                chainBounds.width() / 2f + icon.chainSizeGap,
                Paint(Paint.ANTI_ALIAS_FLAG).apply { color = veilColor }
            )
            drawBitmap(chain, gap.toFloat(), gap.toFloat(), null)
        }
        chain.recycle()
        icon.isChainShown = false
        val wholeIcon = runCatching { icon.drawToBitmap() }.getOrNull()
        icon.isChainShown = true
        wholeIcon ?: run {
            image.recycle()
            return null
        }
        return ChainCapture(bounds, image, wholeIcon)
    }

    // Where a copy of [original] stands in the flyer, unscaled
    private fun View.boundsInFlyer(original: View) = RectF(
        translationX,
        translationY,
        translationX + original.width,
        translationY + original.height
    )

    private fun findSpinningAssets(view: View): SuccessToastSpinningAssets? {
        if (view is SuccessToastSpinningAssets) return view
        if (view !is ViewGroup) return null
        for (index in 0 until view.childCount) {
            findSpinningAssets(view.getChildAt(index))?.let { return it }
        }
        return null
    }

    /**
     * Where the toast rests above the bar or the panel at the bottom of the screen under the flow, such as the toolbar
     * with search or a token's Buy and Sell, as the app's other toasts rest above it
     */
    private fun underlyingToastBottom(): Int {
        // A screen the flow covers whole leaves the window until the flow closes
        val bottom = if (underlying.isAttachedToWindow) {
            rectInLayer(underlying, underlying.width, underlying.height).bottom.roundToInt()
        } else {
            height
        }
        return bottom - SuccessToastOverlay.restingInset(underlying)
    }

    // Where [view] shows in the layer, its own scale included
    private fun rectInLayer(view: View, width: Int, height: Int): RectF {
        val viewLocation = IntArray(2).also(view::getLocationInWindow)
        val layerLocation = IntArray(2).also(::getLocationInWindow)
        val left = (viewLocation[0] - layerLocation[0]).toFloat()
        val top = (viewLocation[1] - layerLocation[1]).toFloat()
        return RectF(left, top, left + width * view.scaleX, top + height * view.scaleY)
    }

    // A centered window rounds its card; a sheet below the top of the window rounds the block it is
    private fun frameCornerRadius(frame: View?): Float {
        if (frame?.clipToOutline == true) {
            val outline = Outline()
            frame.outlineProvider?.getOutline(frame, outline)
            if (outline.radius > 0f) return outline.radius
        }
        return ViewConstants.BLOCK_RADIUS.dp
    }

    private fun safeInsets() = ViewCompat.getRootWindowInsets(this)
        ?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        ?.let { Rect(it.left, it.top, it.right, it.bottom) }
        ?: Rect()

    // The rounding of the display, as the Agent's glow takes it, so the light hugs its corners; a window away from
    // them is square
    private fun displayCornerRadius(): Float {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return 0f
        val insets = rootWindowInsets ?: return 0f
        val location = IntArray(2).also(::getLocationInWindow)
        if (location[0] != 0 || width != rootView.width) return 0f
        return CORNER_POSITIONS.maxOf { insets.getRoundedCorner(it)?.radius ?: 0 }.toFloat()
    }

    private companion object {
        const val TOAST_INSET_DP = 12
        const val MAX_TOAST_WIDTH_DP = 480
        const val SHADOW_ELEVATION_DP = 8
        const val FOLLOW_INTERVAL_MS = 100L
        const val FOLLOW_DURATION_MS = 350L
        const val FOLLOW_TOLERANCE_PX = 1

        // The round drop the toast opens from, its text's slide in and how far it gives under the landing assets
        const val DROP_DP = 40
        const val GIVE_DP = 3

        // The give reaches its depth this far through
        const val GIVE_PEAK = 0.35f
        const val MS_PER_SECOND = 1000f

        // Around an asset in its still, a share of its size and no less than this, for what is drawn past its frame
        const val STILL_MARGIN_DP = 2
        const val STILL_MARGIN_SHARE = 0.15f

        // Where the picture of a toast without one would be
        const val FALLBACK_PICTURE_START_DP = 16
        const val FALLBACK_PICTURE_SIZE_DP = 26

        // A header without assets to fly shrinks to a little less than the toast's height
        const val COLLAPSE_SCALE = 0.9f
        const val HIDDEN_SCALE = 0.8f
        const val EDGE_TOLERANCE = 0.5f
        const val FULL_TURN = 360f
        const val CAMERA_DISTANCE_WIDTHS = 2f
        const val CAMERA_UNITS_PER_INCH = 72f
        const val MIN_SCALE = 0.01f

        // How much further than the header's way the pinpad slides, as a share of its height
        const val PINPAD_EXTRA_TRAVEL = 0.35f

        // A critically damped spring settles to within a thousandth after this many time constants
        const val SPRING_TIME_CONSTANTS = 7f

        val EASE_BOTH: Interpolator = CubicBezierInterpolator.EASE_BOTH
        val EASE_OUT: Interpolator = CubicBezierInterpolator.EASE_OUT
        val LINEAR: Interpolator = LinearInterpolator()
        val FALL: Interpolator = CubicBezierInterpolator(0.22, 1.0, 0.36, 1.0)
        val SPIN: Interpolator = CubicBezierInterpolator(0.45, 0.0, 0.25, 1.0)

        val CORNER_POSITIONS = intArrayOf(
            RoundedCorner.POSITION_TOP_LEFT,
            RoundedCorner.POSITION_TOP_RIGHT,
            RoundedCorner.POSITION_BOTTOM_RIGHT,
            RoundedCorner.POSITION_BOTTOM_LEFT
        )

        val COLLAPSE: Interpolator = CubicBezierInterpolator(0.5, 0.0, 0.75, 0.4)
        val TRAVEL_PACE: Interpolator = CubicBezierInterpolator(0.45, 0.0, 0.2, 1.0)
        val OPENING_SPRING: Interpolator = DampedSpring(0.78)
        val STAND_IN_SPRING: Interpolator = DampedSpring(0.75)

        // A row holds while the still swells, the first 20% of the flight, and closes up with its shrink after
        const val ROW_HOLD = 0.2f
        val ROW_SHRINK: Interpolator = CubicBezierInterpolator(0.5, 0.0, 0.25, 1.0)
        const val ROW_STEP_TOLERANCE = 1f
        const val STAND_IN_SCALE = 0.9f

        // The swell peaks 40% of the way down
        val SCALE_TIMES = floatArrayOf(0f, Timing.SETTLE * 0.4f, Timing.SETTLE)
        val SCALES = floatArrayOf(1f, 1.06f, 1f)
        val SCALE_EASINGS = arrayOf(EASE_OUT, EASE_BOTH)

        // A still swells as it leaves and shrinks into its place, tilting back and forth on the way, in degrees
        val FLIGHT_SCALE_TIMES = floatArrayOf(0f, 0.2f, 1f)
        val FLIGHT_SCALE_EASINGS = arrayOf(EASE_OUT, CubicBezierInterpolator(0.5, 0.0, 0.25, 1.0))
        val TILT_TIMES = floatArrayOf(0f, 0.4f, 0.8f, 1f)
        val TILTS =
            floatArrayOf(0f, Math.toDegrees(-0.2).toFloat(), Math.toDegrees(0.08).toFloat(), 0f)
        val TILT_EASINGS = arrayOf(EASE_BOTH, EASE_BOTH, EASE_BOTH)

        // Down and back up, a share of the way through

        val isMotionAllowed: Boolean
            get() = WGlobalStorage.getAreAnimationsActive() &&
                (
                    Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
                        ValueAnimator.areAnimatorsEnabled()
                    )

        // A spring that settles without a bounce, [fraction] of the way through its duration
        fun criticalSpring(fraction: Float): Float {
            if (fraction <= 0f) return 0f
            if (fraction >= 1f) return 1f
            val k = SPRING_TIME_CONSTANTS
            val end = 1f - (1f + k) * exp(-k)
            return (1f - (1f + k * fraction) * exp(-k * fraction)) / end
        }

        // The value at [time] of keyframes at [times], each segment eased by its own curve
        fun sample(
            time: Float,
            times: FloatArray,
            values: FloatArray,
            easings: Array<out Interpolator>
        ): Float {
            if (time <= times.first()) return values.first()
            if (time >= times.last()) return values.last()
            val index = (1 until times.size).first { time < times[it] } - 1
            val progress = (time - times[index]) / (times[index + 1] - times[index])
            val eased = easings[index].getInterpolation(progress)
            return values[index] + (values[index + 1] - values[index]) * eased
        }
    }
}

/**
 * The assets of a row of overlapping ones in their still as it flies: each drawn alone, without its ring, in its own
 * shape and away where the next one lies on it, so the ring shows nothing but what lies under it, closing up into the
 * picture's row as [progress] goes from 0 to 1, their spacing, rounding and the gaps between them, [ring] wide at first,
 * changing into the picture's, [gap] wide, on the way
 */
@SuppressLint("ViewConstructor")
private class RowStillView(
    context: Context,
    private val parts: List<Part>,
    private val ring: Float,
    private val gap: Float
) : View(context) {
    /** An asset's picture inside its ring, where its middle stands in the header and in the toast, and its rounding */
    class Part(
        val image: Bitmap,
        val start: PointF,
        val end: PointF,
        val startRadius: Float,
        val endRadius: Float
    ) {
        val shader = BitmapShader(image, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
    }

    private val imagePaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val clearPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        xfermode = PorterDuffXfermode(PorterDuff.Mode.CLEAR)
    }
    private val shaderMatrix = Matrix()
    private val rect = RectF()

    var progress = 0f
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    override fun onDraw(canvas: Canvas) {
        parts.forEachIndexed { index, part ->
            val x = lerp(part.start.x, part.end.x)
            val y = lerp(part.start.y, part.end.y)
            val layer = canvas.saveLayer(
                x - part.image.width / 2f,
                y - part.image.height / 2f,
                x + part.image.width / 2f,
                y + part.image.height / 2f,
                null
            )
            // Its own shape
            shaderMatrix.setTranslate(x - part.image.width / 2f, y - part.image.height / 2f)
            part.shader.setLocalMatrix(shaderMatrix)
            imagePaint.shader = part.shader
            val radius = lerp(part.startRadius, part.endRadius)
            rect.set(
                x - part.image.width / 2f,
                y - part.image.height / 2f,
                x + part.image.width / 2f,
                y + part.image.height / 2f
            )
            canvas.drawRoundRect(rect, radius, radius, imagePaint)
            // Away where the next one lies on it: at its ring in the header, at the picture's gap in the toast
            parts.getOrNull(index + 1)?.let { next ->
                val nextX = lerp(next.start.x, next.end.x)
                val nextY = lerp(next.start.y, next.end.y)
                val around = lerp(ring, gap)
                rect.set(
                    nextX - next.image.width / 2f - around,
                    nextY - next.image.height / 2f - around,
                    nextX + next.image.width / 2f + around,
                    nextY + next.image.height / 2f + around
                )
                val nextRadius = lerp(next.startRadius, next.endRadius) + around
                canvas.drawRoundRect(rect, nextRadius, nextRadius, clearPaint)
            }
            canvas.restoreToCount(layer)
        }
    }

    private fun lerp(from: Float, to: Float) = from + (to - from) * progress
}

/**
 * An asset or what stands on it as the header showed it, by the asset's place in the row, where it stands in the flyer,
 * and a ringed asset alone inside its ring
 */
private class AssetImage(
    val index: Int,
    val rect: RectF,
    val bitmap: Bitmap,
    val inside: Bitmap? = null
)

private data class CapturedAsset(val index: Int, val view: View, val turns: Int, val bitmap: Bitmap)

/** An asset spinning in the flight, which [turn] turns by an angle, in degrees */
private class SpinningAsset(val view: View, val turns: Int, val turn: (Float) -> Unit)

/** A row of assets turning in one view in their order, and where the view stands in the flight */
private class SolidPile(val view: SolidAssetView, val bounds: RectF)

/** A token's chain where its icon draws it, and the icon without it */
private class ChainCapture(val bounds: Rect, val image: Bitmap, val wholeIcon: Bitmap)

/** A still of the header's assets, flying along a curve from where they stand into the toast's picture */
private class FlightStill(
    val view: FrameLayout,
    val image: Bitmap,
    val bounds: RectF,
    val width: Int,
    val height: Int,
    /** What stood on its assets in the header, which flies with them */
    val attachments: List<View>,
    /** Its assets as the header showed them */
    val assets: List<AssetImage>
) {
    /** A row of overlapping assets parted to close up into the toast's row, or null to fly as it is */
    var row: RowStillView? = null

    var startScale = 1f
    var endScale = 1f
    private var startX = 0f
    private var startY = 0f
    private var controlX = 0f
    private var controlY = 0f
    private var endX = 0f
    private var endY = 0f

    // The curve's length at each step of its parameter, so the still goes along it at an even pace
    private val lengths = FloatArray(PATH_STEPS + 1)

    /** A toss: up a little and down along a curve, from the start to the end */
    fun setPath(fromX: Float, fromY: Float, toX: Float, toY: Float) {
        startX = fromX
        startY = fromY
        endX = toX
        endY = toY
        val rise = min(MAX_RISE_DP.dp.toFloat(), abs(toY - fromY) * RISE_SHARE)
        controlX = fromX + (toX - fromX) * CONTROL_SHARE
        controlY = min(fromY, toY) - rise
        var previous = point(0f)
        for (step in 1..PATH_STEPS) {
            val next = point(step / PATH_STEPS.toFloat())
            lengths[step] =
                lengths[step - 1] +
                hypot(next.first - previous.first, next.second - previous.second)
            previous = next
        }
    }

    /** Where the still is [fraction] of the way along the curve */
    fun positionAt(fraction: Float): Pair<Float, Float> {
        val target = lengths.last() * fraction
        val step = (1..PATH_STEPS).firstOrNull { lengths[it] >= target } ?: PATH_STEPS
        val span = lengths[step] - lengths[step - 1]
        val within = if (span > 0f) (target - lengths[step - 1]) / span else 0f
        return point((step - 1 + within) / PATH_STEPS)
    }

    private fun point(t: Float): Pair<Float, Float> {
        val u = 1f - t
        return Pair(
            u * u * startX + 2 * u * t * controlX + t * t * endX,
            u * u * startY + 2 * u * t * controlY + t * t * endY
        )
    }

    private companion object {
        const val PATH_STEPS = 32
        const val MAX_RISE_DP = 56
        const val RISE_SHARE = 0.18f
        const val CONTROL_SHARE = 0.15f
    }
}

/** A spring with a little bounce, which comes to rest at the end of its duration */
private class DampedSpring(damping: Double) : Interpolator {
    private val decay = ln(1000.0)
    private val frequency = decay / damping * sqrt(1 - damping * damping)

    override fun getInterpolation(input: Float): Float {
        if (input >= 1f) return 1f
        val t = input.toDouble()
        val swing = cos(frequency * t) + decay / frequency * sin(frequency * t)
        return (1 - exp(-decay * t) * swing).toFloat()
    }
}

/**
 * Small pieces of the assets' pictures, in their own colors, flying out from where they land, as Telegram's gift
 * scatters as it lands in the chat: out in every direction, shrinking to nothing, fading and turning as they go
 */
@SuppressLint("ViewConstructor")
private class PiecesView(context: Context) : View(context) {
    private class Piece(
        val image: Bitmap,
        val bornAt: Float,
        val x: Float,
        val y: Float,
        val velocityX: Float,
        val velocityY: Float,
        val life: Float,
        val size: Float,
        val spin: Float
    )

    private val pieces = mutableListOf<Piece>()
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val destination = RectF()
    private var time = 0f

    init {
        isClickable = false
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    /** Pieces of [images] flying out of a circle around ([x], [y]) [spread] across, from [time] */
    fun scatter(time: Float, x: Float, y: Float, spread: Float, images: List<Bitmap>) {
        val density = resources.displayMetrics.density
        val random = Random(System.nanoTime())
        val radius = spread * EMITTER_SHARE / 2f
        for (image in images.flatMap { cut(it, random) }) {
            repeat(PIECES_PER_CUT) { index ->
                val angle = random.nextFloat() * 2f * PI.toFloat()
                val distance = radius * sqrt(random.nextFloat())
                val direction = random.nextFloat() * 2f * PI.toFloat()
                val speed = (SPEED + (random.nextFloat() * 2f - 1f) * SPEED_RANGE) * density
                pieces += Piece(
                    image = image,
                    bornAt = time + EMISSION * index / PIECES_PER_CUT,
                    x = x + cos(angle) * distance,
                    y = y + sin(angle) * distance,
                    velocityX = cos(direction) * speed,
                    velocityY = sin(direction) * speed,
                    life = LIFE + (random.nextFloat() * 2f - 1f) * LIFE_RANGE,
                    size = SIZE_DP * density * (1f + (random.nextFloat() * 2f - 1f) * SIZE_RANGE),
                    spin = (random.nextFloat() * 2f - 1f) * SPIN_RANGE
                )
            }
        }
    }

    fun render(time: Float) {
        this.time = time
        if (pieces.isNotEmpty()) invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        for (piece in pieces) {
            val age = time - piece.bornAt
            if (age < 0f || age > piece.life) continue
            val alpha = (1f - FADE * age).coerceIn(0f, 1f)
            val size = piece.size * (1f - age / piece.life)
            if (alpha <= 0f || size <= 0f) continue
            paint.alpha = (alpha * MAX_ALPHA).roundToInt()
            canvas.save()
            canvas.translate(
                piece.x + piece.velocityX * age,
                piece.y + piece.velocityY * age
            )
            canvas.rotate(Math.toDegrees((piece.spin * age).toDouble()).toFloat())
            destination.set(-size / 2f, -size / 2f, size / 2f, size / 2f)
            canvas.drawBitmap(piece.image, null, destination, paint)
            canvas.restore()
        }
    }

    // Five small squares cut from inside a picture, around its middle, where a round icon has color
    private fun cut(image: Bitmap, random: Random): List<Bitmap> {
        val reach = min(image.width, image.height).toFloat()
        val side = max(MIN_CUT_PX, (reach / CUT_SHARE).roundToInt())
        val turn = random.nextFloat() * 2f * PI.toFloat()
        return (0 until CUTS).mapNotNull { index ->
            val angle = turn + index / CUTS.toFloat() * 2f * PI.toFloat()
            val distance =
                reach * CUT_REACH * (CUT_NEAREST + random.nextFloat() * (1f - CUT_NEAREST))
            val left = (image.width / 2f + cos(angle) * distance - side / 2f).roundToInt()
                .coerceIn(0, max(image.width - side, 0))
            val top = (image.height / 2f + sin(angle) * distance - side / 2f).roundToInt()
                .coerceIn(0, max(image.height - side, 0))
            runCatching {
                Bitmap.createBitmap(
                    image,
                    left,
                    top,
                    min(side, image.width),
                    min(side, image.height)
                )
            }.getOrNull()
        }
    }

    // As iOS's emitter of the gift: 30 a second of each piece for 0.06 s, living 0.6 s, at 55 pt/s, in dp
    private companion object {
        const val CUTS = 5
        const val CUT_SHARE = 6
        const val MIN_CUT_PX = 4
        const val CUT_REACH = 0.22f
        const val CUT_NEAREST = 0.3f
        const val PIECES_PER_CUT = 2
        const val EMISSION = 0.06f
        const val EMITTER_SHARE = 0.6f
        const val SIZE_DP = 4f
        const val SIZE_RANGE = 0.3f
        const val LIFE = 0.6f
        const val LIFE_RANGE = 0.2f
        const val SPEED = 55f
        const val SPEED_RANGE = 25f
        const val FADE = 1.2f
        const val SPIN_RANGE = 6f
        const val MAX_ALPHA = 255f
    }
}

/**
 * The edge's light as the Agent's glow draws it, in the action's two colors, drawn once off the main thread and only
 * moved after: a calm light along the display's rounded edge, or along that of a confirmation in the middle of the
 * window, the first color at the top shading into the second at the bottom, which comes and goes. A brighter light comes in over the top edge as one band across the width and runs
 * down both sides; near the bottom it hands on to two bands that run in from the corners along the bottom edge, slow
 * down to meet in its middle and die down there. A faint, shapeless light of the first color goes down the middle of
 * the screen with it.
 */
@SuppressLint("ViewConstructor")
private class EdgeLightView(context: Context, colors: IntArray) : View(context) {
    private val firstColor = colors.first()
    private val secondColor = colors.last()
    private var images: EdgeLightImages? = null
    private var builtSize = 0 to 0
    private var builtRadius = -1f
    private var building: Thread? = null
    private val stripPaint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val wavePaint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val sweepPaint = Paint()

    // The wave's bells of light, made once for the size and moved by their matrices: one down the sides, and one
    // running in from each bottom corner
    private var downBell: Shader? = null
    private val alongBells = arrayOfNulls<Shader>(2)
    private val bellMatrix = Matrix()
    private val coverFrame = RectF()
    private var time = 0f

    var cornerRadius = 0f
        set(value) {
            if (field == value) return
            field = value
            build()
        }

    init {
        isClickable = false
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    /** Draws the light for the frame it lies over */
    fun prepare() {
        build()
    }

    fun render(time: Float) {
        this.time = time
        invalidate()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        // The faint light down the middle keeps to the frame the view lies over
        coverFrame.set(0f, 0f, w.toFloat(), h.toFloat())
        build()
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        building = null
        images?.recycle()
        images = null
    }

    // Both lights at once, on their own thread: they take a while to draw, and come in from nothing
    private fun build() {
        val width = width
        val height = height
        if (width <= 0 || height <= 0) return
        if (builtSize == width to height && builtRadius == cornerRadius) return
        builtSize = width to height
        builtRadius = cornerRadius
        val radius = cornerRadius
        val density = resources.displayMetrics.density
        makeBells(width.toFloat(), height.toFloat())
        val thread = Thread {
            val drawn = EdgeLightPainter.paint(
                width,
                height,
                density,
                radius,
                firstColor,
                secondColor,
                EdgeLightHandover(HANDOVER_DP, DOWN_FADE_START_DP, DOWN_FADE_END_DP, ALONG_EXTRA_DP)
            )
            post {
                if (!isAttachedToWindow || builtSize != width to height || builtRadius != radius) {
                    drawn.recycle()
                    return@post
                }
                images?.recycle()
                images = drawn
                invalidate()
            }
        }
        building = thread
        thread.start()
    }

    override fun onDraw(canvas: Canvas) {
        val waveProgress = (time - Timing.WAVE_START) / Timing.WAVE
        val isWaving = waveProgress in 0f..1f
        val trace = if (isWaving) trace(waveProgress) else null
        if (trace != null && trace.second > 0f) drawSweep(canvas, trace.first, trace.second)
        val images = images
        val calmOpacity = calmOpacity(time)
        if (calmOpacity > 0f && images != null) {
            stripPaint.alpha = (calmOpacity * MAX_ALPHA).roundToInt()
            images.calm.forEach { canvas.drawBitmap(it.image, null, it.frame, stripPaint) }
        }
        if (trace != null && trace.second > 0f && images != null) {
            drawWave(canvas, images, trace.first, trace.second)
        }
    }

    // Bells of light at full strength, three spreads to each side of their middle, which is at 0
    private fun makeBells(width: Float, height: Float) {
        val stops = FloatArray(BELL_STOPS) { it / (BELL_STOPS - 1f) }
        val colors = IntArray(BELL_STOPS) { index ->
            Color.argb(
                (bell((stops[index] - 0.5f) * 2f * BELL_REACH) * MAX_ALPHA).roundToInt(),
                0,
                0,
                0
            )
        }
        val downReach = height * DOWN_SPREAD * BELL_REACH
        downBell = LinearGradient(
            0f,
            -downReach,
            0f,
            downReach,
            colors,
            stops,
            Shader.TileMode.CLAMP
        )
        val alongReach = width * ALONG_SPREAD * BELL_REACH
        for (index in alongBells.indices) {
            alongBells[index] = LinearGradient(
                -alongReach,
                0f,
                alongReach,
                0f,
                colors,
                stops,
                Shader.TileMode.CLAMP
            )
        }
        sweepPaint.shader = null
    }

    /**
     * The bright light within a bell that runs down the sides across the whole width and fades out over the handover,
     * and within two that run in from the corners along the bottom, fading in over it: each strip drawn once under its
     * bell, which only moves, with no layer of its own
     */
    private fun drawWave(canvas: Canvas, images: EdgeLightImages, share: Float, strength: Float) {
        val downBell = downBell ?: return
        val w = width.toFloat()
        val h = height.toFloat()
        val density = resources.displayMetrics.density
        val handover = HANDOVER_DP * density
        val distance = distance(share, w, h, density)
        wavePaint.alpha = (strength * MAX_ALPHA).roundToInt()
        val downReach = h * DOWN_SPREAD * BELL_REACH
        bellMatrix.setTranslate(0f, distance)
        downBell.setLocalMatrix(bellMatrix)
        canvas.save()
        canvas.clipRect(0f, max(distance - downReach, 0f), w, min(distance + downReach, h))
        for (strip in images.down) {
            wavePaint.shader = strip.masked(downBell)
            canvas.drawRect(strip.frame, wavePaint)
        }
        canvas.restore()
        val inward = distance - (h - handover)
        val alongReach = w * ALONG_SPREAD * BELL_REACH
        val alongTop = h - handover - ALONG_EXTRA_DP * density
        floatArrayOf(inward, w - inward).forEachIndexed { index, center ->
            val alongBell = alongBells[index] ?: return@forEachIndexed
            bellMatrix.setTranslate(center, 0f)
            alongBell.setLocalMatrix(bellMatrix)
            canvas.save()
            canvas.clipRect(max(center - alongReach, 0f), alongTop, min(center + alongReach, w), h)
            for (strip in images.along) {
                wavePaint.shader = strip.masked(alongBell)
                canvas.drawRect(strip.frame, wavePaint)
            }
            canvas.restore()
        }
        wavePaint.shader = null
    }

    // Far wider than the screen and fading as light does, one color all the way out, so it shows no edge, shape or
    // ring of its own
    private fun drawSweep(canvas: Canvas, share: Float, strength: Float) {
        if (coverFrame.isEmpty) return
        val h = height.toFloat()
        val density = resources.displayMetrics.density
        val centerY = distance(share, width.toFloat(), h, density).coerceIn(0f, h)
        val radiusX = coverFrame.width() * SWEEP_WIDTH / 2f
        val radiusY = h * SWEEP_HEIGHT / 2f
        // Made once at full strength, which the paint's alpha scales
        if (sweepPaint.shader == null) {
            val stops = FloatArray(SWEEP_STOPS) { it / (SWEEP_STOPS - 1f) }
            val sweepColors = IntArray(SWEEP_STOPS) { index ->
                val alpha = SWEEP_ALPHA * exp(-SWEEP_FALLOFF * stops[index] * stops[index])
                Color.argb(
                    (alpha * MAX_ALPHA).roundToInt(),
                    Color.red(firstColor),
                    Color.green(firstColor),
                    Color.blue(firstColor)
                )
            }
            sweepPaint.shader =
                RadialGradient(0f, 0f, radiusX, sweepColors, stops, Shader.TileMode.CLAMP)
        }
        sweepPaint.alpha = (strength * MAX_ALPHA).roundToInt()
        canvas.save()
        canvas.clipRect(coverFrame)
        canvas.translate(coverFrame.centerX(), centerY)
        canvas.scale(1f, radiusY / radiusX)
        canvas.drawCircle(0f, 0f, radiusX, sweepPaint)
        canvas.restore()
    }

    private companion object {
        const val MAX_ALPHA = 255f

        // The bands' light spreads this far either way at full strength: down the sides in shares of the height,
        // along the bottom in shares of the width, three spreads to each side of a band's middle
        const val DOWN_SPREAD = 0.08f
        const val ALONG_SPREAD = 0.12f
        const val BELL_REACH = 3f
        const val BELL_STOPS = 25

        // How far above the bottom edge the light along the bottom takes over from the light down the sides, in dp,
        // and how the two fade over it
        const val HANDOVER_DP = 70f
        const val DOWN_FADE_START_DP = 40f
        const val DOWN_FADE_END_DP = 20f
        const val ALONG_EXTRA_DP = 60f

        // The faint light down the middle: three times the screen's width and 0.9 of its height
        const val SWEEP_WIDTH = 3f
        const val SWEEP_HEIGHT = 0.9f
        const val SWEEP_ALPHA = 0.08f
        const val SWEEP_FALLOFF = 4f
        const val SWEEP_STOPS = 11

        // The calm light comes in over 0.7 s and goes over 0.4 s, eased at both ends
        fun calmOpacity(time: Float): Float = when {
            time <= 0f -> 0f
            time < Timing.GLOW_IN -> smoothstep(time / Timing.GLOW_IN)
            time < Timing.GLOW_OUT -> 1f
            else -> 1f - smoothstep((time - Timing.GLOW_OUT) / Timing.GLOW_OUT_DURATION)
        }

        fun smoothstep(value: Float): Float {
            val x = value.coerceIn(0f, 1f)
            return x * x * (3f - 2f * x)
        }

        // Smootherstep: no jolt as it sets off nor as the bands meet
        fun smootherstep(value: Float): Float {
            val x = value.coerceIn(0f, 1f)
            return x * x * x * (x * (x * 6f - 15f) + 10f)
        }

        /**
         * How far along its way the light is, as a share of it from above the top edge to the middle of the bottom
         * one, and how strong it is, [progress] of the way through: it speeds up, slows down for the bands to meet,
         * and dies down there
         */
        fun trace(progress: Float): Pair<Float, Float> = smootherstep(progress / 0.75f) to
            smootherstep(progress / 0.15f) * (1f - smootherstep((progress - 0.75f) / 0.25f))

        // The share of the way as the distance down from the top edge, in px, which goes on as the distance in from
        // the bottom corners past the handover
        fun distance(share: Float, width: Float, height: Float, density: Float): Float {
            val start = -height * DOWN_SPREAD * BELL_REACH
            val end = height - HANDOVER_DP * density + width / 2f
            return start + share * (end - start)
        }

        fun bell(distance: Float): Float = exp(-distance * distance / 2f)
    }
}

/** A strip of the edge's light, drawn at its own scale, and where it goes in the view, in px */
private class EdgeLightStrip(val frame: RectF, val image: Bitmap) {
    // Draws the strip in its place, under a mask that moves
    private val imageShader = BitmapShader(
        image,
        Shader.TileMode.CLAMP,
        Shader.TileMode.CLAMP
    ).apply {
        setLocalMatrix(
            Matrix().apply {
                setScale(frame.width() / image.width, frame.height() / image.height)
                postTranslate(frame.left, frame.top)
            }
        )
    }

    /** The strip under [mask], whose own matrix moves it */
    fun masked(mask: Shader): Shader = ComposeShader(imageShader, mask, PorterDuff.Mode.DST_IN)
}

/** The calm light's strips, and the wave's down the sides and along the bottom */
private class EdgeLightImages(
    val calm: List<EdgeLightStrip>,
    val down: List<EdgeLightStrip>,
    val along: List<EdgeLightStrip>
) {
    fun recycle() = (calm + down + along).forEach { it.image.recycle() }
}

/** Where the light down the sides hands over to the light along the bottom, in dp */
private class EdgeLightHandover(
    val height: Float,
    val downFadeStart: Float,
    val downFadeEnd: Float,
    val alongExtra: Float
)

/**
 * Draws the edge's light as the Agent's glow shader draws a calm edge, from iOS's `AgentEdgeGlow.metal`: a thin,
 * almost white core line along the rounded edge, a short bright bloom and a long soft haze inward, the first color at
 * the top shading into the second at the bottom
 */
private object EdgeLightPainter {
    // In dp: the light reaches 32 dp in from the rounded edge, and fades out over the last of it
    private const val DEPTH = 32f
    private const val DIAGONAL = 0.7071f

    // At most two pixels a dp: the light is soft, and only its core line is thin
    private const val MAX_SCALE = 2f

    // How much brighter the wave is than the calm light, up to the strength of the Agent's stretches
    private const val BRIGHT_BOOST = 1.6f
    private const val ALPHA_SHIFT = 24
    private const val RGB_MASK = 0xFFFFFF

    /**
     * The calm light's strips, and the bright light's as the wave shows it down the sides and along the bottom, each
     * faded over the handover between the two, for a window of [width] by [height] px. The light along the bottom keeps
     * to the rows from [alongTop] dp above the bottom.
     */
    fun paint(
        width: Int,
        height: Int,
        density: Float,
        cornerRadius: Float,
        firstColor: Int,
        secondColor: Int,
        handover: EdgeLightHandover
    ): EdgeLightImages {
        val sizeX = width / density
        val sizeY = height / density
        val radius = cornerRadius / density
        val depth = ceil(max(DEPTH, radius - max(0f, radius - DEPTH) * DIAGONAL)) + 2f
        val frames = listOf(
            RectF(0f, 0f, sizeX, depth),
            RectF(sizeX - depth, depth, sizeX, sizeY - depth),
            RectF(0f, sizeY - depth, sizeX, sizeY),
            RectF(0f, depth, depth, sizeY - depth)
        ).filter { it.width() > 0f && it.height() > 0f }
        val scale = min(density, MAX_SCALE)
        val first = floatArrayOf(
            Color.red(firstColor) / 255f,
            Color.green(firstColor) / 255f,
            Color.blue(firstColor) / 255f
        )
        val second = floatArrayOf(
            Color.red(secondColor) / 255f,
            Color.green(secondColor) / 255f,
            Color.blue(secondColor) / 255f
        )
        // Where the light down the sides fades out and the light along the bottom fades in, in dp
        val handoverY = sizeY - handover.height
        val downFadeStart = handoverY - handover.downFadeStart
        val downFadeEnd = handoverY + handover.downFadeEnd
        val alongTop = handoverY - handover.alongExtra
        val calm = ArrayList<EdgeLightStrip>(frames.size)
        val down = ArrayList<EdgeLightStrip>(frames.size)
        val along = ArrayList<EdgeLightStrip>(frames.size)
        for (frame in frames) {
            val stripWidth = ceil(frame.width() * scale).toInt()
            val stripHeight = ceil(frame.height() * scale).toInt()
            // The rows of the strip the light along the bottom reaches
            val alongFirstRow = ((alongTop - frame.top) * scale).toInt().coerceIn(0, stripHeight)
            val alongRows = stripHeight - alongFirstRow
            val calmPixels = IntArray(stripWidth * stripHeight)
            val downPixels = IntArray(stripWidth * stripHeight)
            val alongPixels = IntArray(stripWidth * alongRows)
            for (row in 0 until stripHeight) {
                val y = frame.top + (row + 0.5f) / scale
                val downFade =
                    1f - ((y - downFadeStart) / (downFadeEnd - downFadeStart)).coerceIn(0f, 1f)
                val alongFade = ((y - alongTop) / (handoverY - alongTop)).coerceIn(0f, 1f)
                for (column in 0 until stripWidth) {
                    val x = frame.left + (column + 0.5f) / scale
                    val index = row * stripWidth + column
                    calmPixels[index] = shade(x, y, sizeX, sizeY, radius, scale, 0f, first, second)
                    val bright =
                        shade(x, y, sizeX, sizeY, radius, scale, BRIGHT_BOOST, first, second)
                    downPixels[index] = withAlpha(bright, downFade)
                    if (row >= alongFirstRow) {
                        alongPixels[(row - alongFirstRow) * stripWidth + column] =
                            withAlpha(bright, alongFade)
                    }
                }
            }
            val destination = RectF(
                frame.left * density,
                frame.top * density,
                frame.right * density,
                frame.bottom * density
            )
            calm += EdgeLightStrip(
                destination,
                Bitmap.createBitmap(calmPixels, stripWidth, stripHeight, Bitmap.Config.ARGB_8888)
            )
            down += EdgeLightStrip(
                RectF(destination),
                Bitmap.createBitmap(downPixels, stripWidth, stripHeight, Bitmap.Config.ARGB_8888)
            )
            if (alongRows > 0) {
                along += EdgeLightStrip(
                    RectF(
                        destination.left,
                        (frame.top + alongFirstRow / scale) * density,
                        destination.right,
                        destination.bottom
                    ),
                    Bitmap.createBitmap(alongPixels, stripWidth, alongRows, Bitmap.Config.ARGB_8888)
                )
            }
        }
        return EdgeLightImages(calm, down, along)
    }

    private fun withAlpha(color: Int, share: Float): Int {
        val alpha = (Color.alpha(color) * share).roundToInt()
        return (alpha shl ALPHA_SHIFT) or (color and RGB_MASK)
    }

    // The color of a point [x], [y] dp from the window's top left corner, unpremultiplied, as a color int
    private fun shade(
        x: Float,
        y: Float,
        sizeX: Float,
        sizeY: Float,
        radius: Float,
        scale: Float,
        boost: Float,
        first: FloatArray,
        second: FloatArray
    ): Int {
        val localX = x - sizeX / 2f
        val localY = y - sizeY / 2f
        val edgeDistance = roundedRectDistance(localX, localY, sizeX / 2f, sizeY / 2f, radius)
        // Nothing shows past the rounded edge, which is smoothed over a pixel
        val edge = (0.5f - edgeDistance * scale).coerceIn(0f, 1f)
        val inset = max(-edgeDistance, 0f)
        if (edge <= 0f || inset >= DEPTH) return Color.TRANSPARENT
        val down = (y / sizeY).coerceIn(0f, 1f)
        val level = 0.3f + boost
        val firstShare = (1f - 0.7f * down) * level
        val secondShare = (0.3f + 0.7f * down) * level
        val stretches = firstShare + secondShare
        val fromSide = min(x, sizeX - x)
        val nearSide = exp(-max(fromSide, 0f) / 120f)
        val base = 0.3f + 0.45f * down * down + 0.175f * nearSide
        val intensity = base * (0.25f + 1.5f * stretches)
        val core = exp(-inset * inset / (2f * 0.9f * 0.9f))
        val bloom = exp(-inset / 4.5f)
        val haze = 0.4f * exp(-inset / 13f)
        val fade = 1f - smoothstep(0.6f * DEPTH, DEPTH, inset)
        val glow = (bloom + haze) * intensity
        val coreAlpha = (core * intensity).coerceIn(0f, 1f)
        val glowAlpha = (glow * fade).coerceIn(0f, 0.9f)
        // The core whitens the brighter it is, and so does the bloom at its brightest
        val coreWhite = (0.5f + 0.4f * intensity).coerceIn(0f, 0.92f)
        val glowWhite = ((glow - 0.9f) * 0.5f).coerceIn(0f, 0.5f)
        val alpha = (coreAlpha + glowAlpha * (1f - coreAlpha)) * edge
        if (alpha <= 0f) return Color.TRANSPARENT
        val light =
            Light(
                firstShare,
                secondShare,
                stretches,
                coreWhite,
                glowWhite,
                coreAlpha,
                glowAlpha,
                edge,
                alpha
            )
        return Color.argb(
            (alpha.coerceIn(0f, 1f) * 255f).roundToInt(),
            channel(first[0], second[0], light),
            channel(first[1], second[1], light),
            channel(first[2], second[2], light)
        )
    }

    // What the channels of a point share, as the shader computes it once for all three
    private class Light(
        val firstShare: Float,
        val secondShare: Float,
        val stretches: Float,
        val coreWhite: Float,
        val glowWhite: Float,
        val coreAlpha: Float,
        val glowAlpha: Float,
        val edge: Float,
        val alpha: Float
    )

    // A channel of the light, unpremultiplied, 0 to 255
    private fun channel(first: Float, second: Float, light: Light): Int {
        val mixed =
            (first * light.firstShare + second * light.secondShare + 0.06f * (first + second)) /
                (light.stretches + 0.12f)
        val coreColor = mixed + (1f - mixed) * light.coreWhite
        val glowColor = mixed + (1f - mixed) * light.glowWhite
        val premultiplied =
            (coreColor * light.coreAlpha + glowColor * light.glowAlpha * (1f - light.coreAlpha)) *
                light.edge
        return ((premultiplied / light.alpha).coerceIn(0f, 1f) * 255f).roundToInt()
    }

    private fun roundedRectDistance(
        x: Float,
        y: Float,
        halfX: Float,
        halfY: Float,
        radius: Float
    ): Float {
        val qx = abs(x) - halfX + radius
        val qy = abs(y) - halfY + radius
        val outside = hypot(max(qx, 0f), max(qy, 0f))
        return outside + min(max(qx, qy), 0f) - radius
    }

    private fun smoothstep(edge0: Float, edge1: Float, value: Float): Float {
        val x = ((value - edge0) / (edge1 - edge0)).coerceIn(0f, 1f)
        return x * x * (3f - 2f * x)
    }
}
