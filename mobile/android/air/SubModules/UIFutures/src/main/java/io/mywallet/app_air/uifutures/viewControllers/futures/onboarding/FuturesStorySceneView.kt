package io.mywallet.app_air.uifutures.viewControllers.futures.onboarding

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.drawable.Drawable
import android.view.MotionEvent
import io.mywallet.app_air.uicomponents.helpers.HapticType
import io.mywallet.app_air.uicomponents.helpers.Haptics
import io.mywallet.app_air.uicomponents.widgets.stories.StorySceneView
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

// The tallest group (a chart card with the buttons under it) and the room of its entrance
private const val FIT_HEIGHT = 446f

// The pattern may rise a little above the stage, into the close button's row
private const val PATTERN_TOP_INSET = 21f

/** Every page's group comes in from 24 below and 97 % in 0.3 s, with a slight overshoot. */
private val ENTRANCE = StoryMotion(
    key(0.0, 0.0, 24.0, 0.97, ease = StoryEase.SPRING),
    key(0.3, 1.0, 0.0, 1.0)
)

/** After an automatic advance, the page turns from where the previous one ended over 0.35 s. */
internal const val HAND_OFF = 0.35

// A morphing panel's contents: the old one leaves over 0.15 s, the new one comes over the rest
internal const val CONTENT_OUT = 0.15
private const val CONTENT_IN = HAND_OFF - CONTENT_OUT

/**
 * The pages of the Futures onboarding, in order. [shift] delays a page's own timeline, so a beat
 * is left after the hand-off from the previous page.
 */
internal enum class FuturesStoryPage(
    val id: String,
    val field: StoryField,
    val icons: List<StoryIcon>,
    val iconScale: Float = 1f,
    val shift: Double = 0.0
) {
    INTRO("intro", StoryField.BLUE, listOf(StoryIcon.INFINITY, StoryIcon.UP, StoryIcon.DOWN)),
    LONG("long", StoryField.GREEN, listOf(StoryIcon.UP)),
    SHORT("short", StoryField.RED, listOf(StoryIcon.DOWN)),

    // The thin × reads lighter and the heavy ! stronger than the other icons
    LEVERAGE("leverage", StoryField.BLUE, listOf(StoryIcon.TIMES), iconScale = 1.2f, shift = 0.3),
    LIQUIDATION(
        "liquidation",
        StoryField.RED,
        listOf(StoryIcon.ALERT),
        iconScale = 0.65f,
        shift = 0.15
    ),
    FUNDING("funding", StoryField.NAVY, listOf(StoryIcon.PERCENT), shift = 0.6),
    FINALE(
        "finale",
        StoryField.BLUE,
        listOf(StoryIcon.INFINITY, StoryIcon.UP, StoryIcon.DOWN),
        shift = 0.6
    );

    fun makeScene(painter: StoryPainter): FuturesStoryScene = when (this) {
        INTRO -> IntroScene(painter)
        LONG -> SideScene(painter, isLong = true)
        SHORT -> SideScene(painter, isLong = false)
        LEVERAGE -> FuturesStoryLeverageScene(painter, shift)
        LIQUIDATION -> LiquidationScene(painter, shift)
        FUNDING -> FuturesStoryFundingScene(painter, shift)
        FINALE -> FuturesStoryFinaleScene(painter, shift)
    }
}

/** A touch on a group's controls, as the group sees it. */
internal enum class StoryTouch { DOWN, MOVE, UP, CANCEL }

/** What a group's controls ask of the page around them. */
internal interface StoryControls {
    /** The user holds a control, or let go of it: the page stands still while it is held. */
    fun holdPage(isHeld: Boolean)

    /** A control's value changed under the finger. */
    fun tick()

    /**
     * A control is pressed at [x], [y] in its [rect] with [radius] corners, in the group's units,
     * or let go with a `null` [rect]; [isThumb] is a slider's thumb, with a ripple around it.
     */
    fun press(
        rect: RectF?,
        radius: Float = 0f,
        x: Float = 0f,
        y: Float = 0f,
        isThumb: Boolean = false
    )

    fun openMarket(coin: String)

    /** The leverage the page shows changed, and its copy with it. */
    fun leverageChanged(leverage: Int)

    fun redraw()
}

/** A control of the group as accessibility services present it. */
internal class StoryAccessibleControl(
    val id: Int,
    /** In the group's units. */
    val bounds: RectF,
    val text: String,
    val range: Range? = null
) {
    /** A slider's whole-number value, from [min] to [max], read out as [text]. */
    class Range(val value: Int, val min: Int, val max: Int, val text: String)
}

internal enum class StoryAccessibleAction { CLICK, INCREASE, DECREASE, SET }

/**
 * A page's group of surfaces, drawn in design units with its top left corner at the origin. Its
 * times are its own: the page's time less [shift].
 */
internal abstract class FuturesStoryScene(
    protected val painter: StoryPainter,
    private val shift: Double = 0.0
) {
    /** The group's height at the page's end; the background's pattern frames it. */
    abstract val finalHeight: Double

    /** The scene's own time when its page ends. */
    val finalTime get() = STORY_DURATION - shift

    /** The page continues from the previous one, which already showed what an entrance shows. */
    var isContinuing = false

    open fun height(time: Double): Double = finalHeight

    /** [dim] grays the page out, from 0 to 1. */
    abstract fun draw(canvas: Canvas, time: Double, dim: Double)

    /** Draws over the group, around the stage's center, apart from the group's entrance. */
    open fun drawOverlay(canvas: Canvas, time: Double) {}

    /** How far the page is grayed out. */
    open fun dimming(time: Double): Double = 0.0

    var controls: StoryControls? = null

    /** Whether the group has controls of its own, which accessibility services then see. */
    open val hasControls = false

    /** Whether the group has a control at [x], [y], in its units from its top left, at [time]. */
    open fun hasControl(x: Float, y: Float, time: Double): Boolean = false

    /** A touch that started on one of the group's controls, at [x], [y] in its units. */
    open fun touchControl(touch: StoryTouch, x: Float, y: Float) {}

    /** The group's controls for accessibility services, once its page has settled. */
    open fun accessibleControls(): List<StoryAccessibleControl> = emptyList()

    /** Performs [action] on the control [id], setting [value] for [StoryAccessibleAction.SET]. */
    open fun performAccessibleAction(id: Int, action: StoryAccessibleAction, value: Int = 0) = false

    fun toOwnTime(pageTime: Double) = pageTime - shift

    /**
     * The first [HAND_OFF] seconds after the stories advanced from [previous] by themselves,
     * around the stage's center: it starts as [previous] ended, at its [finalTime].
     */
    open fun drawHandOff(canvas: Canvas, pageTime: Double, previous: FuturesStoryScene) {
        drawCentered(canvas, toOwnTime(pageTime))
    }

    /** Draws the group around the stage's center. */
    fun drawCentered(canvas: Canvas, time: Double) {
        canvas.save()
        canvas.translate(-GROUP_WIDTH / 2, -height(time).toFloat() / 2)
        draw(canvas, time, dimming(time))
        canvas.restore()
    }

    /** The glass the group's content stands on, at the top of the group; `null` for none. */
    open val surface: StorySurface? = null

    /** Whether the group's card looks as a source's card does, which can cover it at once. */
    open val isCardLikeSource = false

    /**
     * Writes where the group's card stands into [out], in the group's units: the card a source's
     * card turns into, its first surface, at the group's top. Tells whether it has one.
     */
    open fun findCard(out: RectF): Boolean {
        val surface = surface ?: return false
        out.set(
            (GROUP_WIDTH - surface.width) / 2,
            0f,
            (GROUP_WIDTH + surface.width) / 2,
            surface.height
        )
        return true
    }

    // Where the card stands while a source's card turns into it, in the group's units, and how
    // much of it shows
    private val cardMatrix = Matrix()
    private val cardRest = RectF()
    private var isCardMoved = false
    private var cardAlpha = 1f

    /**
     * Draws the group's card standing at [rect], in the group's units, at [alpha], or in place for
     * `null`, as a source's card turns into it; a group without one draws as ever.
     */
    fun moveCard(rect: RectF?, alpha: Float) {
        cardAlpha = alpha
        isCardMoved = rect != null && findMorphingCard(cardRest)
        if (rect != null && isCardMoved) {
            cardMatrix.setRectToRect(cardRest, rect, Matrix.ScaleToFit.FILL)
        }
    }

    // Where the panel stood, in the group's units, in the last frame of a hand-off drawn
    private var handOffCard: RectF? = null

    /**
     * Writes where the card a source's card turns into stands now into [out], in the group's
     * units: in the middle of a hand-off, the panel as it morphs from the previous page's card, or that card as it
     * leaves.
     */
    fun findMorphingCard(out: RectF): Boolean {
        val card = handOffCard ?: return findCard(out)
        out.set(card)
        return true
    }

    /** The hand-off has ended, and the card stands where [findCard] says. */
    fun endHandOff() {
        handOffCard = null
    }

    /**
     * Draws the hand-off from [previous] around the stage's center. A panel that morphs from the
     * previous page's card, or that card as it leaves, is the card a source's card turns into: it
     * draws where and as much as it shows meanwhile, as it stood in the frame before. Any other
     * hand-off draws its own card.
     */
    fun drawHandOffAsCard(canvas: Canvas, pageTime: Double, previous: FuturesStoryScene) {
        if (handOffCard == null) {
            drawHandOff(canvas, pageTime, previous)
            return
        }
        val half = height(toOwnTime(pageTime)).toFloat() / 2
        canvas.save()
        canvas.translate(-GROUP_WIDTH / 2, -half)
        drawMorphCard(canvas) {
            canvas.translate(GROUP_WIDTH / 2, half)
            drawHandOff(canvas, pageTime, previous)
        }
        canvas.restore()
    }

    /** Draws the card with [draw], where and as much as it shows while a source's turns into it. */
    protected fun drawMorphCard(canvas: Canvas, draw: () -> Unit) {
        if (cardAlpha <= 0f) return
        val count = if (cardAlpha < 1f) {
            canvas.saveLayerAlpha(null, (cardAlpha * 255).roundToInt())
        } else {
            canvas.save()
        }
        if (isCardMoved) canvas.concat(cardMatrix)
        draw()
        canvas.restoreToCount(count)
    }

    /** Writes where [surface] is at [time], around the stage's center, into [out]. */
    fun findSurfaceRect(time: Double, surface: StorySurface, out: RectF) {
        val top = -height(time).toFloat() / 2
        out.set(-surface.width / 2, top, surface.width / 2, top + surface.height)
    }

    /**
     * The panel morphs from [from] at [fromRect] to [to] at [toRect] over the hand-off, while
     * [drawOutgoing] fades out on it and [drawIncoming] comes in; both draw from the panel's top
     * left corner and are clipped to it. Returns where the panel is.
     */
    protected fun drawPanelMorph(
        canvas: Canvas,
        pageTime: Double,
        from: StorySurface,
        fromRect: RectF,
        to: StorySurface,
        toRect: RectF,
        drawOutgoing: (Canvas) -> Unit,
        drawIncoming: (Canvas) -> Unit
    ): RectF {
        val morph = StoryEase.IN_OUT.ease(pageTime / HAND_OFF).toFloat()
        panelRect.set(
            fromRect.left + (toRect.left - fromRect.left) * morph,
            fromRect.top + (toRect.top - fromRect.top) * morph,
            fromRect.right + (toRect.right - fromRect.right) * morph,
            fromRect.bottom + (toRect.bottom - fromRect.bottom) * morph
        )
        val outline = painter.drawMorphingSurface(canvas, panelRect, from, to, morph.toDouble())
        canvas.save()
        canvas.clipPath(outline)
        canvas.translate(panelRect.left, panelRect.top)
        val outgoing = 1 - StoryEase.SHARED_OUT.ease(pageTime / CONTENT_OUT)
        painter.drawFaded(canvas, outgoing) { drawOutgoing(canvas) }
        val incoming = StoryEase.SHARED_OUT.ease((pageTime - CONTENT_OUT) / CONTENT_IN)
        painter.drawFaded(canvas, incoming) { drawIncoming(canvas) }
        canvas.restore()
        setHandOffCard(panelRect, pageTime)
        return panelRect
    }

    /**
     * The hand-off shows a card at [rect], around the stage's center, which a source's card turns into meanwhile
     * instead of the page's own.
     */
    protected fun setHandOffCard(rect: RectF, pageTime: Double) {
        val half = height(toOwnTime(pageTime)).toFloat() / 2
        handOffCard = (handOffCard ?: RectF()).apply {
            set(rect)
            offset(GROUP_WIDTH / 2, half)
        }
    }

    private val panelRect = RectF()
}

/**
 * What the user set on the stories' pages, which the page that continues from one shows as it
 * ended.
 */
internal class FuturesStoryChoices {
    /** The leverage the user set on the leverage page, `null` while its script sets it. */
    var leverage: Int? = null
}

/**
 * One page of the Futures onboarding, drawn natively from the approved Android boards. The scene is
 * laid out in the boards' design units and scaled to the screen's width, or down to fit the stage.
 */
@SuppressLint("ViewConstructor")
internal class FuturesStorySceneView(
    context: Context,
    private val page: FuturesStoryPage,
    private val choices: FuturesStoryChoices = FuturesStoryChoices(),
    private val onOpenMarket: (coin: String) -> Unit = {}
) : StorySceneView(context) {
    private val painter = StoryPainter(context, LocaleController.isRTL)
    private val scene = page.makeScene(painter)

    // The finale's markets, redrawn as their prices update while the page is on screen, and read
    // out anew by accessibility services, as their tiles come with the data
    private val markets = (scene as? FuturesStoryFinaleScene)?.let { finale ->
        FuturesStoryMarkets {
            invalidate()
            accessibility?.invalidateRoot()
        }.also { finale.changeOf = it::change }
    }

    // Controls drawn on the picture, for accessibility services
    private val accessibility = if (scene.hasControls) FuturesStoryAccessibility(this) else null

    // The pressed control's ripple and where it is, in the group's units
    private var ripple: Drawable? = null
    private var isThumbRipple = false
    private val rippleRect = RectF()
    private var rippleRadius = 0f
    private val touchPoint = FloatArray(2)
    private var isTouchingControl = false
    private val background = FuturesStoryBackground(page)
    private val visibleRect = Rect()
    private val card = RectF()
    private var time = 0.0

    // Seconds the background's icons have flowed, on the stories' clock
    private var flow = 0.0
    private var isLastFrame = false
    private var unit = 1f
    private var scale = 1f
    private var stageCenter = 0f

    // What the previous page ended with, which a continuing page starts from
    private var previousScene: FuturesStoryScene? = null
    private var previousBackground: FuturesStoryBackground? = null
    private var previousScale = 1f
    private var previousCenter = 0f

    init {
        // The leverage page shown anew starts on its script
        if (page == FuturesStoryPage.LEVERAGE) choices.leverage = null
        importantForAccessibility = if (accessibility != null) {
            IMPORTANT_FOR_ACCESSIBILITY_YES
        } else {
            IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        scene.controls = object : StoryControls {
            override fun holdPage(isHeld: Boolean) = this@FuturesStorySceneView.holdPage(isHeld)

            override fun tick() = Haptics.play(this@FuturesStorySceneView, HapticType.SELECTION)

            override fun press(rect: RectF?, radius: Float, x: Float, y: Float, isThumb: Boolean) =
                pressControl(rect, radius, x, y, isThumb)

            override fun openMarket(coin: String) = closeStories { onOpenMarket(coin) }

            override fun leverageChanged(leverage: Int) {
                choices.leverage = leverage
                setBody(leverageStoryBody(leverage))
            }

            override fun redraw() {
                invalidate()
                accessibility?.invalidateRoot()
            }
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        markets?.start()
    }

    override fun onDetachedFromWindow() {
        markets?.stop()
        super.onDetachedFromWindow()
    }

    /** The group's controls work once the page has settled, not while it comes in or turns. */
    private val isSettled get() = hasStage && (isLastFrame || time >= HAND_OFF)

    override fun isControl(x: Float, y: Float): Boolean {
        if (!isSettled) return false
        val ownTime = scene.toOwnTime(time)
        toGroup(x, y, ownTime)
        return scene.hasControl(touchPoint[0], touchPoint[1], ownTime)
    }

    override fun dispatchHoverEvent(event: MotionEvent): Boolean =
        accessibility?.dispatchHoverEvent(event) == true || super.dispatchHoverEvent(event)

    internal fun accessibleControls(): List<StoryAccessibleControl> =
        if (isSettled) scene.accessibleControls() else emptyList()

    internal fun accessibleControlAt(x: Float, y: Float): Int? {
        val controls = accessibleControls()
        toGroup(x, y, scene.toOwnTime(time))
        return controls.firstOrNull { it.bounds.contains(touchPoint[0], touchPoint[1]) }?.id
    }

    internal fun performAccessibleAction(id: Int, action: StoryAccessibleAction, value: Int) =
        isSettled && scene.performAccessibleAction(id, action, value)

    /** Where [bounds], in the group's units, are in this view, as the page draws the group. */
    internal fun findViewBounds(bounds: RectF, out: Rect) {
        val groupHeight = scene.height(scene.toOwnTime(time)).toFloat()
        fun x(value: Float) = (value - GROUP_WIDTH / 2) * scale + width / 2f
        fun y(value: Float) = (value - groupHeight / 2) * scale + stageCenter
        out.set(
            x(bounds.left).toInt(),
            y(bounds.top).toInt(),
            ceil(x(bounds.right)).toInt(),
            ceil(y(bounds.bottom)).toInt()
        )
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        val touch = when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                isTouchingControl = isControl(event.x, event.y)
                StoryTouch.DOWN
            }

            MotionEvent.ACTION_MOVE -> StoryTouch.MOVE

            MotionEvent.ACTION_UP -> StoryTouch.UP

            MotionEvent.ACTION_CANCEL -> StoryTouch.CANCEL

            else -> return isTouchingControl
        }
        if (!isTouchingControl) return false
        toGroup(event.x, event.y, scene.toOwnTime(time))
        scene.touchControl(touch, touchPoint[0], touchPoint[1])
        if (touch == StoryTouch.UP || touch == StoryTouch.CANCEL) isTouchingControl = false
        return true
    }

    // Where a point of this view is in the group's units, as the page draws the group at rest
    private fun toGroup(x: Float, y: Float, ownTime: Double) {
        touchPoint[0] = (x - width / 2f) / scale + GROUP_WIDTH / 2
        touchPoint[1] = (y - stageCenter) / scale + scene.height(ownTime).toFloat() / 2
    }

    private fun pressControl(rect: RectF?, radius: Float, x: Float, y: Float, isThumb: Boolean) {
        if (rect == null) {
            ripple?.setState(intArrayOf(android.R.attr.state_enabled))
            return
        }
        // A thumb's ripple spreads around it, as on a seek bar; a tile's stays within the tile
        if (ripple == null || isThumbRipple != isThumb) {
            ripple?.callback = null
            ripple = (if (isThumb) makeThumbRipple() else makeControlRipple()).also {
                it.callback = this
            }
            isThumbRipple = isThumb
        }
        val ripple = ripple ?: return
        rippleRect.set(rect)
        rippleRadius = radius
        ripple.setBounds(0, 0, rect.width().roundToInt(), rect.height().roundToInt())
        ripple.setHotspot(x - rect.left, y - rect.top)
        ripple.setState(intArrayOf(android.R.attr.state_pressed, android.R.attr.state_enabled))
    }

    override fun verifyDrawable(who: Drawable): Boolean =
        who === ripple || super.verifyDrawable(who)

    // The ripple over the pressed control, in its shape
    private fun drawRipple(canvas: Canvas, ownTime: Double) {
        val ripple = ripple ?: return
        canvas.save()
        canvas.translate(width / 2f, stageCenter)
        canvas.scale(scale, scale)
        canvas.translate(-GROUP_WIDTH / 2, -scene.height(ownTime).toFloat() / 2)
        canvas.translate(rippleRect.left, rippleRect.top)
        if (!isThumbRipple) {
            canvas.clipPath(
                painter.superellipse(rippleRect.width(), rippleRect.height(), rippleRadius)
            )
        }
        ripple.draw(canvas)
        canvas.restore()
    }

    // The surfaces stand in place from the page's first frame, as the banner's parts turn into them
    private var isEntranceSkipped = false
    private val morphCard = RectF()

    override val isMorphCardLikeSource get() = scene.isCardLikeSource

    override val morphCardUnitScale get() = if (hasStage) drawnScale() else 0f

    override fun findMorphCard(out: RectF): Boolean {
        if (!hasStage || !scene.findMorphingCard(out)) return false
        // From the group's units into this view, as the group is drawn
        val scale = drawnScale()
        val groupTop = drawnCenter() - scene.height(scene.toOwnTime(time)).toFloat() / 2 * scale
        val groupLeft = width / 2f - GROUP_WIDTH / 2 * scale
        out.set(
            groupLeft + out.left * scale,
            groupTop + out.top * scale,
            groupLeft + out.right * scale,
            groupTop + out.bottom * scale
        )
        return true
    }

    override fun moveMorphCard(rect: RectF?, alpha: Float) {
        // The background's columns of icons beside the card go along with it, from where it rests
        // to where it stands
        isPatternMoved = rect != null && findMorphCard(patternRest)
        if (rect != null && isPatternMoved) {
            patternMove.setRectToRect(patternRest, rect, Matrix.ScaleToFit.FILL)
        }
        if (rect == null) {
            scene.moveCard(null, alpha)
        } else {
            // From this view into the group's units, as the group is drawn
            val scale = drawnScale()
            val groupTop = drawnCenter() - scene.height(scene.toOwnTime(time)).toFloat() / 2 * scale
            val groupLeft = width / 2f - GROUP_WIDTH / 2 * scale
            morphCard.set(
                (rect.left - groupLeft) / scale,
                (rect.top - groupTop) / scale,
                (rect.right - groupLeft) / scale,
                (rect.bottom - groupTop) / scale
            )
            scene.moveCard(morphCard, alpha)
        }
        invalidate()
    }

    private val patternMove = Matrix()
    private val patternRest = RectF()
    private var isPatternMoved = false

    override fun skipEntrance() {
        isEntranceSkipped = true
        invalidate()
    }

    override fun setTime(seconds: Double?) {
        val newTime = seconds ?: STORY_DURATION
        if (newTime == time && (seconds == null) == isLastFrame) return
        time = newTime
        isLastFrame = seconds == null
        // Off screen it waits: the next draw shows the current moment
        if (getGlobalVisibleRect(visibleRect)) invalidate()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        updateLayout()
    }

    override fun onStageChanged() {
        updateLayout()
        invalidate()
    }

    override fun onContinuingChanged() {
        scene.isContinuing = isContinuing
        val previousPage = FuturesStoryPage.entries.getOrNull(page.ordinal - 1)
        if (isContinuing && previousPage != null) {
            previousScene = previousPage.makeScene(painter).also {
                (it as? FuturesStoryLeverageScene)?.leverage = choices.leverage
            }
            previousBackground = FuturesStoryBackground(previousPage)
        } else {
            previousScene = null
            previousBackground = null
        }
        updateLayout()
        invalidate()
    }

    private val hasStage get() = width > 0 && height > 0 && stageBottom > stageTop

    private fun updateLayout() {
        if (!hasStage) return
        unit = width / BOARD_WIDTH
        scale = fitScale(stageTop, stageBottom)
        stageCenter = (stageTop + stageBottom) / 2f
        painter.scale = scale
        layoutBackground(background, scene, scale, stageCenter, stageTop, stageBottom)
        val previous = previousScene ?: return
        val previousBackground = previousBackground ?: return
        previousScale = fitScale(previousStageTop, previousStageBottom)
        previousCenter = (previousStageTop + previousStageBottom) / 2f
        layoutBackground(
            previousBackground,
            previous,
            previousScale,
            previousCenter,
            previousStageTop,
            previousStageBottom
        )
    }

    private fun fitScale(top: Int, bottom: Int) = min(unit, max(1, bottom - top) / FIT_HEIGHT)

    private fun layoutBackground(
        background: FuturesStoryBackground,
        scene: FuturesStoryScene,
        scale: Float,
        center: Float,
        top: Int,
        bottom: Int
    ) {
        val groupWidth = GROUP_WIDTH * scale
        val groupHeight = scene.finalHeight.toFloat() * scale
        card.set(
            (width - groupWidth) / 2,
            center - groupHeight / 2,
            (width + groupWidth) / 2,
            center + groupHeight / 2
        )
        background.layout(
            width,
            height,
            unit,
            card,
            top - PATTERN_TOP_INSET * unit,
            bottom.toFloat()
        )
    }

    override fun onDraw(canvas: Canvas) {
        if (!hasStage) return
        val isFlowing = !isLastFrame && areAnimatorsEnabled
        flow = if (isFlowing) storiesTime else 0.0
        drawFrame(canvas)
        // The icons flow on while the page holds, as long as it is on screen
        if (isFlowing && getGlobalVisibleRect(visibleRect)) postInvalidateOnAnimation()
    }

    private fun drawFrame(canvas: Canvas) {
        val time = time
        val ownTime = scene.toOwnTime(time)
        val dim = scene.dimming(ownTime)
        drawBackground(
            canvas,
            background,
            time.takeIf { !isLastFrame },
            dim,
            1.0,
            patternMove.takeIf { isPatternMoved }
        )
        val previous = handingOffFrom()
        if (previous == null) scene.endHandOff()
        previous?.let { drawPreviousBackground(canvas, time, it) }
        // Everything over the background shows as much as the stories let it
        val content = saveLayer(canvas, contentAlpha.toDouble())
        if (previous != null) {
            drawHandOff(canvas, time, previous)
        } else {
            drawGroup(canvas, time, ownTime, dim)
        }
        canvas.restoreToCount(content)
    }

    private fun drawGroup(canvas: Canvas, time: Double, ownTime: Double, dim: Double) {
        val opacity = if (hasEntrance) ENTRANCE.value(time, 0).coerceIn(0.0, 1.0) else 1.0
        if (opacity > 0) {
            val layer = saveLayer(canvas, opacity)
            canvas.translate(width / 2f, drawnCenter())
            val groupScale = drawnScale()
            canvas.scale(groupScale, groupScale)
            canvas.translate(-GROUP_WIDTH / 2, -scene.height(ownTime).toFloat() / 2)
            scene.draw(canvas, ownTime, dim)
            canvas.restoreToCount(layer)
        }
        canvas.save()
        canvas.translate(width / 2f, stageCenter)
        canvas.scale(scale, scale)
        scene.drawOverlay(canvas, ownTime)
        canvas.restore()
        drawRipple(canvas, ownTime)
    }

    /** The previous page's background, as it ended, fades out over the new one. */
    private fun drawPreviousBackground(canvas: Canvas, time: Double, previous: FuturesStoryScene) {
        val background = previousBackground ?: return
        val fade = 1 - StoryEase.IN_OUT.ease(time / HAND_OFF)
        drawBackground(
            canvas,
            background,
            STORY_DURATION + time,
            previous.dimming(previous.finalTime) * fade,
            fade,
            patternMove.takeIf { isPatternMoved }
        )
    }

    /** The group moves from the previous stage's center to its own as the scene turns. */
    private fun drawHandOff(canvas: Canvas, time: Double, previous: FuturesStoryScene) {
        canvas.save()
        canvas.translate(width / 2f, drawnCenter())
        val handOffScale = drawnScale()
        canvas.scale(handOffScale, handOffScale)
        if (time <= 0) {
            // The first frame is the previous page's last one, drawn the way that page drew it
            previous.drawCentered(canvas, previous.finalTime)
            previous.drawOverlay(canvas, previous.finalTime)
        } else {
            scene.drawHandOffAsCard(canvas, time, previous)
        }
        canvas.restore()
    }

    /** The page the stories advanced from by themselves while it still hands off to this one. */
    private fun handingOffFrom() = previousScene?.takeIf { !isLastFrame && time < HAND_OFF }

    /** Whether the page comes in by an entrance of its own, moving up and growing into its place. */
    private val hasEntrance get() = !isContinuing && !isEntranceSkipped

    /**
     * Where the group's middle is drawn now: on its way from the previous page's in a hand-off, or
     * into its place in the page's entrance.
     */
    private fun drawnCenter(): Float {
        if (hasEntrance) return stageCenter + ENTRANCE.value(time, 1).toFloat() * scale
        if (handingOffFrom() == null) return stageCenter
        val progress = StoryEase.IN_OUT.ease(time / HAND_OFF).toFloat()
        return previousCenter + (stageCenter - previousCenter) * progress
    }

    /**
     * How large the group is drawn now: on its way from the previous page's in a hand-off, or to
     * its size in the page's entrance.
     */
    private fun drawnScale(): Float {
        if (hasEntrance) return scale * ENTRANCE.value(time, 2).toFloat()
        if (handingOffFrom() == null) return scale
        val progress = StoryEase.IN_OUT.ease(time / HAND_OFF).toFloat()
        return previousScale + (scale - previousScale) * progress
    }

    /**
     * [time] is `null` for the last frame, which stands still; [columnsMove] carries the columns
     * of icons along with the card.
     */
    private fun drawBackground(
        canvas: Canvas,
        background: FuturesStoryBackground,
        time: Double?,
        dim: Double,
        opacity: Double,
        columnsMove: Matrix? = null
    ) {
        val layer = when {
            dim > 0 -> {
                val paint = painter.dimPaint(dim)
                paint.alpha = (opacity.coerceIn(0.0, 1.0) * 255).roundToInt()
                canvas.saveLayer(0f, 0f, width.toFloat(), height.toFloat(), paint)
            }

            opacity < 1 -> saveLayer(canvas, opacity)

            else -> canvas.save()
        }
        background.draw(canvas, time, flow, columnsMove)
        canvas.restoreToCount(layer)
    }

    private fun saveLayer(canvas: Canvas, opacity: Double): Int = if (opacity < 1) {
        val alpha = (opacity * 255).roundToInt()
        canvas.saveLayerAlpha(0f, 0f, width.toFloat(), height.toFloat(), max(alpha, 0))
    } else {
        canvas.save()
    }
}
