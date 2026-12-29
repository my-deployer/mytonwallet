package io.mywallet.uihome.yearRecap

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.RectF
import android.graphics.SurfaceTexture
import android.text.Layout as TextLayout
import android.text.StaticLayout
import android.text.TextPaint
import android.view.TextureView
import android.view.View
import android.view.animation.AnimationUtils
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.HapticBlow
import io.mywallet.app_air.uicomponents.helpers.Haptics
import io.mywallet.app_air.uicomponents.widgets.stories.StorySceneView
import io.mywallet.uihome.yearRecap.glass.GlassArtworkMaker
import io.mywallet.uihome.yearRecap.glass.GlassBoard
import io.mywallet.uihome.yearRecap.glass.GlassMoment
import io.mywallet.uihome.yearRecap.glass.GlassStudio
import io.mywallet.uihome.yearRecap.glass.GlassTap
import kotlin.math.max
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * The longest step of a page's time that is felt. A page that starts over or shows its last frame at once jumps further.
 */
private const val LONGEST_STEP = 0.25

/** The time in the sky that all the pages share, so that the snow falls on as one page gives way to another. */
internal class YearRecapSkyClock {
    /** In seconds. */
    var time = 0.0
        private set
    private var lastStep = 0L
    private var page: YearRecapSceneView? = null
    private var previousPage: YearRecapSceneView? = null

    /** Moves the time on by one more frame of [page], unless the stories were held before it. */
    fun step(page: YearRecapSceneView) {
        val now = AnimationUtils.currentAnimationTimeMillis()
        val step = (now - lastStep) / 1000.0
        if (step < LONGEST_STEP) time += step
        lastStep = now
        if (page !== this.page) {
            previousPage = this.page
            this.page = page
        }
        // It still shows through until the sweep to the page is over
        previousPage?.showSky()
    }
}

/** A page of the recap: its artwork on the sky all the pages share. */
@SuppressLint("ViewConstructor")
internal class YearRecapSceneView(
    context: Context,
    private val studio: GlassStudio,
    private val skyClock: YearRecapSkyClock,
    makeArtwork: GlassArtworkMaker,
    /** What the artwork shows, for screen readers and for a device that cannot draw it. */
    private val value: String,
    private val layout: Layout,
    /** The page shows this moment while motion is off, in seconds. */
    private val restingTime: Double
) : StorySceneView(context) {
    /** How large everything but the number and the titles is, and how many dp higher than in the middle of its room. */
    class Layout(val share: Float = 1f, val lift: Float = 0f)

    private val scope = MainScope()
    private var work: GlassStudio.Work? = null
    private var taps = emptyList<GlassTap>()
    private var texture: GlassStudio.Canvas? = null
    private var board: GlassBoard? = null

    // The page's time starts once its artwork can show, so none of it is missed: until then the page waits
    private val isReady get() = work != null && hasDrawn
    private var hasDrawn = false
    private var hasFailed = false
    private var storyTime: Double? = null
    private var waited = 0.0
    private var time = 0.0
    private var skyTime = 0.0

    private var isCovering = false
    private val coveringActions = ArrayList<() -> Unit>()

    override val sharesBackground get() = true

    override val canvas: View = TextureView(context).apply {
        id = generateViewId()
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        isOpaque = true
        alpha = 0f
        surfaceTextureListener = object : TextureView.SurfaceTextureListener {
            override fun onSurfaceTextureAvailable(
                surface: SurfaceTexture,
                width: Int,
                height: Int
            ) {
                texture =
                    studio.Canvas(
                        surface,
                        width,
                        height,
                        resources.displayMetrics.density,
                        ::onDrawn,
                        ::onFail
                    )
                redraw()
            }

            override fun onSurfaceTextureSizeChanged(
                surface: SurfaceTexture,
                width: Int,
                height: Int
            ) {
                texture?.resize(width, height)
                redraw()
            }

            override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
                texture?.release()
                texture = null
                return false
            }

            override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {}
        }
    }

    init {
        id = generateViewId()
        contentDescription = value
        studio.build(makeArtwork) { work ->
            if (work == null) {
                onFail()
            } else {
                this.work = work
                taps = work.artwork.taps
                redraw()
                scope.launch {
                    work.artwork.load()
                    redraw()
                }
            }
        }
    }

    override fun setTime(seconds: Double?) {
        val step = storyTime?.let { (seconds ?: it) - it } ?: 0.0
        if (!isReady && step > 0 && step < LONGEST_STEP) waited += step
        storyTime = seconds
        if (step > 0) skyClock.step(this)
        show(seconds?.let { max(0.0, it - waited) } ?: restingTime)
        showSky()
    }

    /** Brings the sky up to the time that all the pages share. */
    fun showSky() {
        if (skyTime != skyClock.time) redraw()
    }

    /** What is under the page shows until its first frame has come in. */
    override fun doOnCovering(action: () -> Unit) {
        if (isCovering) action() else coveringActions += action
    }

    private fun show(time: Double) {
        if (time == this.time) return
        playTaps(time)
        this.time = time
        redraw()
    }

    /** Two at once would blur into one, so the strongest one stands for all of them. */
    private fun playTaps(end: Double) {
        if (end - time >= LONGEST_STEP) return
        var strongest: GlassTap? = null
        for (tap in taps) {
            if (tap.time > time && tap.time <= end && tap.strength > (strongest?.strength ?: 0f)) {
                strongest = tap
            }
        }
        val tap = strongest ?: return
        val blow = when (tap.feel) {
            GlassTap.Feel.TICK -> HapticBlow.TICK
            GlassTap.Feel.THUMP -> HapticBlow.THUMP
            GlassTap.Feel.LANDING -> HapticBlow.LANDING
        }
        Haptics.play(this, blow, tap.strength)
    }

    override fun onStageChanged() {
        board = null
        redraw()
    }

    override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
        super.onSizeChanged(width, height, oldWidth, oldHeight)
        board = null
        redraw()
    }

    /** The sky is the background, which stays as the stories open and close. */
    override fun onContentAlphaChanged() = redraw()

    override fun onContinuingChanged() {}

    private fun redraw() {
        val texture = texture ?: return
        val board = board ?: makeBoard()?.also { board = it } ?: return
        skyTime = skyClock.time
        texture.draw(work, GlassMoment.makeTurning(time, skyTime), board, contentAlpha)
    }

    private fun makeBoard(): GlassBoard? {
        val area = RectF(
            stageLeftInset.toFloat(),
            stageTop.toFloat(),
            (width - stageRightInset).toFloat(),
            stageBottom.toFloat()
        )
        if (area.isEmpty) return null
        return GlassBoard.fit(
            area,
            width.toFloat(),
            height.toFloat(),
            hasCopy = true,
            share = layout.share,
            lift = layout.lift.dp
        )
    }

    private fun onDrawn() {
        if (hasDrawn) return
        hasDrawn = true
        canvas.animate().alpha(1f).setDuration(ENTRANCE_DURATION).withEndAction(::cover)
    }

    private fun onFail() {
        hasFailed = true
        setBackgroundColor(BACKGROUND_COLOR)
        cover()
    }

    private fun cover() {
        isCovering = true
        coveringActions.forEach { it() }
        coveringActions.clear()
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        coveringActions.clear()
        canvas.animate().cancel()
        scope.cancel()
    }

    /** The text alone, where the artwork cannot be drawn. */
    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val textWidth = width - stageLeftInset - stageRightInset - 2 * SIDE_INSET.dp
        if (!hasFailed || textWidth <= 0) return
        val paint = TextPaint(TextPaint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            alpha = (OPAQUE * contentAlpha).toInt()
            textSize = TEXT_SIZE.dp
            typeface = YearRecapFont.getTypeface(context, TEXT_WEIGHT)
        }
        val text = StaticLayout.Builder.obtain(value, 0, value.length, paint, textWidth)
            .setAlignment(TextLayout.Alignment.ALIGN_CENTER)
            .build()
        canvas.save()
        canvas.translate(
            (stageLeftInset + SIDE_INSET.dp).toFloat(),
            (stageTop + stageBottom - text.height) / 2f
        )
        text.draw(canvas)
        canvas.restore()
    }

    private companion object {
        /** Shows where the artwork cannot be drawn. */
        val BACKGROUND_COLOR = Color.rgb(0x1F, 0x55, 0xCC)
        const val ENTRANCE_DURATION = 150L
        const val OPAQUE = 255
        const val SIDE_INSET = 24
        const val TEXT_SIZE = 24f
        const val TEXT_WEIGHT = 600
    }
}
