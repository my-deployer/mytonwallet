package io.mywallet.uihome.yearRecap

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.RectF
import android.graphics.SurfaceTexture
import android.graphics.drawable.ColorDrawable
import android.text.Layout as TextLayout
import android.text.StaticLayout
import android.text.TextPaint
import android.view.TextureView
import android.view.View
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.HapticBlow
import io.mywallet.app_air.uicomponents.helpers.Haptics
import io.mywallet.app_air.uicomponents.widgets.stories.StorySceneView
import io.mywallet.uihome.yearRecap.glass.GlassArtworkMaker
import io.mywallet.uihome.yearRecap.glass.GlassBoard
import io.mywallet.uihome.yearRecap.glass.GlassMoment
import io.mywallet.uihome.yearRecap.glass.GlassStudio
import io.mywallet.uihome.yearRecap.glass.GlassSwing
import io.mywallet.uihome.yearRecap.glass.GlassTap
import kotlin.math.max
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/** A page of the recap: its artwork on the sky all the pages share. */
@SuppressLint("ViewConstructor")
internal class YearRecapSceneView(
    context: Context,
    private val studio: GlassStudio,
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
    private val swing = GlassSwing()
    private var work: GlassStudio.Work? = null
    private var taps = emptyList<GlassTap>()
    private var texture: GlassStudio.Canvas? = null
    private var board: GlassBoard? = null

    // The page's time starts once its artwork shows, so none of it is missed: until then the page waits
    private var isReady = false
    private var hasFailed = false
    private var storyTime: Double? = null
    private var waited = 0.0
    private var time = 0.0

    private val cover = ColorDrawable(COVER_COLOR)
    private var coverAnimator: ValueAnimator? = null

    override val canvas: View = TextureView(context).apply {
        id = generateViewId()
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        isOpaque = true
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
        background = cover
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
        show(seconds?.let { max(0.0, it - waited) } ?: restingTime)
    }

    private fun show(time: Double) {
        if (time == this.time) return
        playTaps(time)
        swing.advance(time - this.time)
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

    override fun startPan() = swing.grab()

    override fun pan(dx: Float, dy: Float) {
        val density = resources.displayMetrics.density
        swing.drag(dx / density, dy / density)
    }

    override fun endPan(velocityX: Float, velocityY: Float) {
        val density = resources.displayMetrics.density
        swing.letGo(velocityX / density, velocityY / density)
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
        val work = work ?: return
        val board = board ?: makeBoard()?.also { board = it } ?: return
        texture.draw(work, GlassMoment(time, swing.turn), board, contentAlpha)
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
        if (isReady) return
        isReady = true
        coverAnimator = ValueAnimator.ofInt(OPAQUE, 0).apply {
            duration = COVER_DURATION
            addUpdateListener { cover.alpha = it.animatedValue as Int }
            start()
        }
    }

    private fun onFail() {
        hasFailed = true
        coverAnimator?.cancel()
        cover.alpha = OPAQUE
        invalidate()
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        coverAnimator?.cancel()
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
        /** Shows until the artwork does. */
        val COVER_COLOR = Color.rgb(0x1F, 0x55, 0xCC)
        const val COVER_DURATION = 150L
        const val OPAQUE = 255

        /**
         * The longest step of a page's time that is felt. A page that starts over or shows its last frame at once jumps
         * further.
         */
        const val LONGEST_STEP = 0.25
        const val SIDE_INSET = 24
        const val TEXT_SIZE = 24f
        const val TEXT_WEIGHT = 600
    }
}
