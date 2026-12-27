package io.mywallet.app_air.uiassets.viewControllers.token.views

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Shader
import android.text.Layout
import android.view.ViewGroup
import androidx.core.graphics.withClip
import androidx.core.graphics.withTranslation
import androidx.core.view.updateLayoutParams
import io.mywallet.app_air.uiassets.viewControllers.token.helpers.MaterialMotion
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.widgets.WLabel
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * A description of the Info card. Besides its text, it draws the two ways the text changes: typing out past a
 * preview ([revealStart], [revealedLength]), and turning over line by line into another text ([beginSwap],
 * [swapTime]). While either runs, the text may draw past the label, up to [clipBottom].
 */
@SuppressLint("ViewConstructor")
class TokenDescriptionLabel(context: Context) : WLabel(context) {

    companion object {
        /**
         * How many characters the edge of the typing fades over, about a line of a phone's description, so the text
         * comes in as a soft wave rather than in steps
         */
        const val REVEAL_FADE_LENGTH = 40f
    }

    /** The characters before it show in full whatever [revealedLength] is */
    var revealStart = 0

    /** NaN shows the whole text; otherwise the characters up to it show, the last [REVEAL_FADE_LENGTH] fading in */
    var revealedLength = Float.NaN
        set(value) {
            field = value
            invalidate()
        }

    /** The time since the text began turning over, in seconds, see [beginSwap] */
    var swapTime = 0f
        set(value) {
            field = value
            invalidate()
        }

    /** The edge the text is cut at, below the top of the text; NaN keeps the text within the label */
    private var clipBottom = Float.NaN

    /** The height above [clipBottom] over which the text fades out rather than being cut */
    private var clipFade = 0f
    private var swap: Swap? = null
    private val lineState = LineSwap.State()

    /** Room for a line to lift above the text, and for the typed characters past the text's sides */
    private val overflow = 12f.dp
    private val shaderMatrix = Matrix()
    private var revealShader: LinearGradient? = null
    private var revealShaderColor = 0
    private val fadeShader =
        LinearGradient(0f, 0f, 0f, 1f, Color.BLACK, Color.TRANSPARENT, Shader.TileMode.CLAMP)
    private val fadePaint = Paint().apply {
        shader = fadeShader
        xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_IN)
    }

    private class Swap(val oldLayout: Layout) {
        var newLayout: Layout? = null
    }

    /** The number of lines the text had before it began turning over */
    val swappedLineCount: Int
        get() = swap?.oldLayout?.lineCount ?: 0

    /** Cuts the text at [bottom] with a fade of [fade] above it, or with NaN keeps it within the label */
    fun setClip(bottom: Float, fade: Float = 0f) {
        if (clipBottom == bottom && clipFade == fade) return
        clipBottom = bottom
        clipFade = fade
        invalidate()
    }

    /**
     * A label draws only within its bounds, so while a transition runs it reaches past its text without moving it:
     * by the room a line takes to lift above and to the sides, and below down to [textHeight] from the top
     * of the text. Null takes the room back.
     */
    fun setTransitionRoom(textHeight: Int?) {
        val room = if (textHeight == null) 0 else overflow.roundToInt()
        if (paddingTop != room) setPadding(room, room, room, 0)
        updateLayoutParams<ViewGroup.MarginLayoutParams> {
            marginStart = -room
            marginEnd = -room
            topMargin = -room
            height = textHeight?.let { it + room } ?: ViewGroup.LayoutParams.WRAP_CONTENT
        }
    }

    /** Starts turning the text on screen over into the one set next, as [swapTime] runs */
    fun beginSwap() {
        endSwap()
        swap = layout?.let(::Swap)
    }

    fun endSwap() {
        swap ?: return
        swap = null
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        val layout = layout
        val swap = swap
        if (layout == null || (swap == null && revealedLength.isNaN() && clipBottom.isNaN())) {
            super.onDraw(canvas)
            return
        }
        val bottom = if (clipBottom.isNaN()) height.toFloat() else totalPaddingTop + clipBottom
        val fadeTop = bottom - clipFade
        val right = width.toFloat()
        canvas.withClip(0f, 0f, right, fadeTop) {
            drawText(this, layout, swap)
        }
        if (clipFade <= 0f) return
        val layer = canvas.saveLayer(0f, fadeTop, right, bottom, null)
        canvas.clipRect(0f, fadeTop, right, bottom)
        drawText(canvas, layout, swap)
        shaderMatrix.setScale(1f, clipFade)
        shaderMatrix.postTranslate(0f, fadeTop)
        fadeShader.setLocalMatrix(shaderMatrix)
        canvas.drawRect(0f, fadeTop, right, bottom, fadePaint)
        canvas.restoreToCount(layer)
    }

    private fun drawText(canvas: Canvas, layout: Layout, swap: Swap?) {
        when {
            swap != null -> drawSwap(canvas, layout, swap)
            !revealedLength.isNaN() -> drawReveal(canvas, layout)
            else -> super.onDraw(canvas)
        }
    }

    private fun drawSwap(canvas: Canvas, layout: Layout, swap: Swap) {
        swap.newLayout = layout
        canvas.withTranslation(totalPaddingLeft.toFloat(), totalPaddingTop.toFloat()) {
            drawSwapLines(this, swap, isIncoming = false)
            drawSwapLines(this, swap, isIncoming = true)
        }
    }

    private fun drawSwapLines(canvas: Canvas, swap: Swap, isIncoming: Boolean) {
        val layout = (if (isIncoming) swap.newLayout else swap.oldLayout) ?: return
        for (line in 0 until layout.lineCount) {
            val lineTime = swapTime - LineSwap.STAGGER * line
            if (isIncoming) {
                LineSwap.incoming(
                    lineTime,
                    lineState
                )
            } else {
                LineSwap.outgoing(lineTime, lineState)
            }
            if (lineState.alpha <= 0f) continue
            drawLine(canvas, layout, line, lineState.offset.dp, lineState.alpha)
        }
    }

    /** Draws one line of [layout], in its coordinates, [offset] below its place */
    private fun drawLine(canvas: Canvas, layout: Layout, line: Int, offset: Float, alpha: Float) {
        canvas.withTranslation(0f, offset) {
            clipRect(
                -overflow,
                layout.getLineTop(line).toFloat(),
                width + overflow,
                layout.getLineBottom(line).toFloat()
            )
            paint.color = currentTextColor
            paint.alpha = (Color.alpha(currentTextColor) * alpha).roundToInt()
            layout.draw(this)
        }
    }

    private fun drawReveal(canvas: Canvas, layout: Layout) {
        val revealed = revealedLength
        val shader = revealShader.takeIf { revealShaderColor == currentTextColor }
            ?: LinearGradient(
                0f,
                0f,
                1f,
                0f,
                currentTextColor,
                currentTextColor and 0x00FFFFFF,
                Shader.TileMode.CLAMP
            ).also {
                revealShader = it
                revealShaderColor = currentTextColor
            }
        canvas.withTranslation(totalPaddingLeft.toFloat(), totalPaddingTop.toFloat()) {
            for (line in 0 until layout.lineCount) {
                val start = layout.getLineStart(line)
                val end = layout.getLineEnd(line)
                val fullEnd = max(
                    revealStart,
                    (revealed - REVEAL_FADE_LENGTH).toInt()
                ).coerceIn(start, end)
                val shownEnd = ceil(revealed).toInt().coerceIn(fullEnd, end)
                if (shownEnd == start) break
                val top = layout.getLineTop(line).toFloat()
                val bottom = layout.getLineBottom(line).toFloat()
                paint.color = currentTextColor
                if (fullEnd == end) {
                    withClip(-overflow, top, width + overflow, bottom) { layout.draw(this) }
                    continue
                }
                val isRtl = layout.getParagraphDirection(line) == Layout.DIR_RIGHT_TO_LEFT
                val fullX = horizontal(layout, line, fullEnd)
                val shownX = horizontal(layout, line, shownEnd)
                if (fullEnd > start) {
                    val left = if (isRtl) fullX else -overflow
                    val right = if (isRtl) width + overflow else fullX
                    withClip(left, top, right, bottom) { layout.draw(this) }
                }
                val fullAlpha = revealAlpha(fullEnd, revealed)
                val shownAlpha = revealAlpha(shownEnd, revealed)
                if (shownX == fullX || fullAlpha <= shownAlpha) continue
                // The unit gradient runs from the text color at 0 to clear at 1: its 1 - alpha lands on each edge
                val scale = (shownX - fullX) / (fullAlpha - shownAlpha)
                shaderMatrix.setScale(scale, 1f)
                shaderMatrix.postTranslate(fullX - (1 - fullAlpha) * scale, 0f)
                shader.setLocalMatrix(shaderMatrix)
                paint.shader = shader
                withClip(min(fullX, shownX), top, max(fullX, shownX), bottom) { layout.draw(this) }
                paint.shader = null
            }
        }
    }

    private fun revealAlpha(offset: Int, revealed: Float) = if (offset <
        revealStart
    ) {
        1f
    } else {
        ((revealed - offset) / REVEAL_FADE_LENGTH).coerceIn(0f, 1f)
    }

    /** Where the character at [offset] starts on [line], or for the line's end offset, where the line ends */
    private fun horizontal(layout: Layout, line: Int, offset: Int): Float {
        if (offset < layout.getLineEnd(line) || line == layout.lineCount - 1) {
            return layout.getPrimaryHorizontal(offset)
        }
        return if (layout.getParagraphDirection(line) == Layout.DIR_RIGHT_TO_LEFT) {
            layout.getLineLeft(line)
        } else {
            layout.getLineRight(line)
        }
    }
}

/**
 * How the lines turn over when a text changes to another one, one after another from the top, on the springs of
 * Material 3 Expressive: the old line lifts on the fast spatial spring and fades on the default effects spring, and
 * once the old lines in its way are mostly gone the new one rises from below on the fast spatial spring, which lands it
 * with a slight overshoot, and fades in on the fast effects spring, so a ripple runs down the paragraph. Offsets are in
 * dp.
 */
object LineSwap {
    class State {
        var offset = 0f
        var alpha = 1f

        fun set(offset: Float, alpha: Float) {
            this.offset = offset
            this.alpha = alpha
        }
    }

    /** The delay between neighboring lines */
    const val STAGGER = 0.035f

    /** The time an old line is nine tenths gone at */
    const val EXIT_TIME = 0.1f

    /**
     * A new line rises once the old line it rises over is mostly gone, as in Material's fade through, so the old and the
     * new text never show on top of each other
     */
    private const val ENTRY_DELAY = STAGGER + EXIT_TIME

    /** The time the fast spatial spring takes to settle within a few hundredths of a dp of the rise */
    private const val SETTLE_DURATION = 0.35f
    private const val LIFT = 6f
    private const val RISE = 10f

    /** The old line at [time] since its own turn began */
    fun outgoing(time: Float, state: State) {
        if (time <= 0f) return state.set(0f, 1f)
        val alpha = 1 - MaterialMotion.Expressive.DEFAULT_EFFECTS.step(time)
        // The spring only nears 0, and a line too faint to see is not drawn at all
        if (alpha < 1f / 255) return state.set(-LIFT, 0f)
        state.set(-LIFT * MaterialMotion.Expressive.FAST_SPATIAL.step(time), alpha)
    }

    /** The new line at [time] since its old one began to leave */
    fun incoming(time: Float, state: State) {
        val entryTime = time - ENTRY_DELAY
        if (entryTime <= 0f) return state.set(RISE, 0f)
        if (entryTime >= SETTLE_DURATION) return state.set(0f, 1f)
        state.set(
            RISE * (1 - MaterialMotion.Expressive.FAST_SPATIAL.step(entryTime)),
            MaterialMotion.Expressive.FAST_EFFECTS.step(entryTime).coerceIn(0f, 1f)
        )
    }

    /** The time a text of [lineCount] lines takes to turn over */
    fun duration(lineCount: Int) = STAGGER * max(lineCount - 1, 0) + ENTRY_DELAY + SETTLE_DURATION
}
