package io.mywallet.app_air.uiassets.viewControllers.token.views

import android.animation.ArgbEvaluator
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.text.TextPaint
import android.util.TypedValue
import android.view.View
import android.view.animation.LinearInterpolator
import androidx.core.animation.doOnEnd
import androidx.core.graphics.withSave
import io.mywallet.app_air.uiassets.viewControllers.token.helpers.MaterialMotion
import io.mywallet.app_air.walletbasecontext.utils.decimalSeparator
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/**
 * A price or a change above the token chart, or the date of a scrubbed point. An animated change of a number rolls only
 * the characters that change, in a wave from the first one: up when the value rises and down when it falls. A character
 * that comes or goes grows or shrinks at its own place while its neighbors move. The text always reads left to right,
 * as a number does in every language.
 */
@SuppressLint("ViewConstructor")
class TokenChartQuoteLabel(context: Context) : View(context) {

    private class Glyph(val slot: String, val text: String, val x: Float, val width: Float)

    private enum class Motion { STAY, ROLL_IN, ROLL_OUT, APPEAR, DISAPPEAR }

    private class AnimatedGlyph(
        val text: String,
        val fromX: Float,
        val toX: Float,
        val width: Float,
        val motion: Motion,
        val delay: Float,
        val fromColor: Int,
        val toColor: Int
    )

    private class Transition(
        val glyphs: List<AnimatedGlyph>,
        val fromWidth: Float,
        val toWidth: Float,
        /** 1 when the new characters rise from below, -1 when they drop from above */
        val direction: Float
    )

    private val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        // Tabular digits keep a number as wide whatever its digits, so a rolling digit never pushes its neighbors
        fontFeatureSettings = "tnum"
    }
    private val argbEvaluator = ArgbEvaluator()

    var text: String = ""
        private set
    private var value: Double? = null
    private var color = 0
    private var glyphs: List<Glyph> = emptyList()
    private var textWidth = 0f
    private var transition: Transition? = null
    private var animator: ValueAnimator? = null
    private var elapsed = 0f

    fun setStyle(sizeSp: Float, typeface: Typeface?) {
        paint.textSize = TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_SP,
            sizeSp,
            resources.displayMetrics
        )
        paint.typeface = typeface
        glyphs = layout(text)
        textWidth = paint.measureText(text)
        requestLayout()
        invalidate()
    }

    fun setTextColor(color: Int) {
        if (this.color == color) return
        this.color = color
        invalidate()
    }

    /**
     * [value] is the number the text shows, or null for a text that is not a number, which an animated change replaces
     * as a whole
     */
    fun setText(text: String, value: Double?, color: Int, animated: Boolean) {
        if (text == this.text && color == this.color) return
        finishTransition()
        val oldGlyphs = glyphs
        val oldWidth = textWidth
        val oldValue = this.value
        val oldColor = this.color
        val wasNumber = this.value != null && this.text.isNotEmpty()
        this.text = text
        this.value = value
        this.color = color
        glyphs = layout(text)
        textWidth = paint.measureText(text)
        contentDescription = text
        if (animated && isLaidOut && oldGlyphs.isNotEmpty() && glyphs.isNotEmpty()) {
            val isNumber = value != null
            val direction = if (oldValue != null && value != null && value < oldValue) -1f else 1f
            val glyphs = if (isNumber && wasNumber) {
                rollGlyphs(oldGlyphs, oldColor)
            } else {
                replaceGlyphs(oldGlyphs, oldColor)
            }
            startTransition(Transition(glyphs, oldWidth, textWidth, direction))
        } else if (oldWidth != textWidth) {
            requestLayout()
        }
        invalidate()
    }

    /** The characters keep their places from the decimal separator, so a digit keeps its slot when the number grows */
    private fun rollGlyphs(oldGlyphs: List<Glyph>, oldColor: Int): List<AnimatedGlyph> {
        val oldBySlot = oldGlyphs.associateBy { it.slot }
        val newSlots = glyphs.mapTo(HashSet()) { it.slot }
        val firstChange = glyphs.indexOfFirst {
            oldBySlot[it.slot]?.text != it.text
        }.coerceAtLeast(0)
        val animated = ArrayList<AnimatedGlyph>(oldGlyphs.size + glyphs.size)
        glyphs.forEachIndexed { index, glyph ->
            val old = oldBySlot[glyph.slot]
            val delay = max(0, index - firstChange) * STAGGER_MS
            when {
                old == null -> animated.add(
                    AnimatedGlyph(
                        glyph.text,
                        glyph.x,
                        glyph.x,
                        glyph.width,
                        Motion.APPEAR,
                        0f,
                        color,
                        color
                    )
                )

                old.text == glyph.text -> animated.add(
                    AnimatedGlyph(
                        glyph.text,
                        old.x,
                        glyph.x,
                        glyph.width,
                        Motion.STAY,
                        0f,
                        oldColor,
                        color
                    )
                )

                else -> {
                    animated.add(
                        AnimatedGlyph(
                            old.text,
                            old.x,
                            glyph.x,
                            old.width,
                            Motion.ROLL_OUT,
                            delay,
                            oldColor,
                            oldColor
                        )
                    )
                    animated.add(
                        AnimatedGlyph(
                            glyph.text,
                            old.x,
                            glyph.x,
                            glyph.width,
                            Motion.ROLL_IN,
                            delay,
                            color,
                            color
                        )
                    )
                }
            }
        }
        for (old in oldGlyphs) {
            if (old.slot in newSlots) continue
            animated.add(
                AnimatedGlyph(
                    old.text,
                    old.x,
                    old.x,
                    old.width,
                    Motion.DISAPPEAR,
                    0f,
                    oldColor,
                    oldColor
                )
            )
        }
        return animated
    }

    /** A date and a percent are different kinds of text, so one fades out as the other fades in */
    private fun replaceGlyphs(oldGlyphs: List<Glyph>, oldColor: Int): List<AnimatedGlyph> =
        oldGlyphs.map {
            AnimatedGlyph(it.text, it.x, it.x, it.width, Motion.ROLL_OUT, 0f, oldColor, oldColor)
        } +
            glyphs.map {
                AnimatedGlyph(it.text, it.x, it.x, it.width, Motion.ROLL_IN, 0f, color, color)
            }

    private fun startTransition(transition: Transition) {
        this.transition = transition
        elapsed = 0f
        val total = DURATION_MS + (transition.glyphs.maxOfOrNull { it.delay } ?: 0f)
        animator = ValueAnimator.ofFloat(0f, total).apply {
            duration = total.toLong()
            interpolator = LinearInterpolator()
            addUpdateListener {
                elapsed = it.animatedValue as Float
                requestLayoutIfWidthChanges()
                invalidate()
            }
            doOnEnd {
                if (animator !== it) return@doOnEnd
                animator = null
                this@TokenChartQuoteLabel.transition = null
                requestLayout()
                invalidate()
            }
            start()
        }
    }

    private fun finishTransition() {
        val animator = animator ?: return
        this.animator = null
        transition = null
        animator.cancel()
    }

    private var lastMeasuredWidth = -1

    private fun requestLayoutIfWidthChanges() {
        if (contentWidth() != lastMeasuredWidth) requestLayout()
    }

    private fun contentWidth(): Int {
        val transition = transition ?: return ceil(textWidth).toInt()
        val progress = EASE.getInterpolation(min(1f, elapsed / DURATION_MS))
        return ceil(
            transition.fromWidth + (transition.toWidth - transition.fromWidth) * progress
        ).toInt()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val metrics = paint.fontMetrics
        lastMeasuredWidth = contentWidth()
        setMeasuredDimension(
            lastMeasuredWidth + paddingLeft + paddingRight,
            ceil(metrics.bottom - metrics.top).toInt() + paddingTop + paddingBottom
        )
    }

    override fun onDraw(canvas: Canvas) {
        val baseline = paddingTop - paint.fontMetrics.top
        val transition = transition
        if (transition == null) {
            paint.color = color
            canvas.drawText(text, paddingLeft.toFloat(), baseline, paint)
            return
        }
        val rollDistance = paint.fontMetrics.run { descent - ascent } * ROLL_DISTANCE
        val moveProgress = EASE.getInterpolation(min(1f, elapsed / DURATION_MS))
        for (glyph in transition.glyphs) {
            val progress = EASE.getInterpolation(
                ((elapsed - glyph.delay) / DURATION_MS).coerceIn(0f, 1f)
            )
            val x = paddingLeft + glyph.fromX + (glyph.toX - glyph.fromX) * moveProgress
            var offset = 0f
            var alpha = 1f
            var scale = 1f
            when (glyph.motion) {
                Motion.STAY -> {}

                Motion.ROLL_OUT -> {
                    offset = -transition.direction * rollDistance * progress
                    alpha = 1f - min(1f, progress * 1.6f)
                }

                Motion.ROLL_IN -> {
                    offset = transition.direction * rollDistance * (1f - progress)
                    alpha = progress
                }

                Motion.APPEAR -> {
                    scale = moveProgress
                    alpha = moveProgress
                }

                Motion.DISAPPEAR -> {
                    scale = 1f - moveProgress
                    alpha = 1f - moveProgress
                }
            }
            if (alpha <= 0f || scale <= 0f) continue
            val glyphColor = if (glyph.fromColor == glyph.toColor) {
                glyph.toColor
            } else {
                argbEvaluator.evaluate(moveProgress, glyph.fromColor, glyph.toColor) as Int
            }
            paint.color = glyphColor
            paint.alpha = (android.graphics.Color.alpha(glyphColor) * alpha).toInt()
            canvas.withSave {
                // A character that comes or goes scales about its leading edge
                scale(scale, scale, x, baseline)
                drawText(glyph.text, x, baseline + offset, paint)
            }
        }
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        finishTransition()
    }

    private fun layout(text: String): List<Glyph> {
        val firstDigit = text.indexOfFirst { it.isDigit() }
        val lastDigit = text.indexOfLast { it.isDigit() }
        val decimal = (firstDigit..lastDigit).lastOrNull { text.getOrNull(it) == decimalSeparator }
        val glyphs = ArrayList<Glyph>(text.length)
        var index = 0
        while (index < text.length) {
            val end = text.offsetByCodePoints(index, 1)
            val slot = when {
                firstDigit >= 0 && index in firstDigit..lastDigit -> when {
                    index == decimal -> "decimal"
                    decimal != null && index > decimal -> "fraction${index - decimal}"
                    else -> "integer${(decimal ?: (lastDigit + 1)) - index}"
                }

                firstDigit >= 0 && index > lastDigit -> "suffix${index - lastDigit}"

                else -> "prefix$index"
            }
            val x = paint.measureText(text, 0, index)
            glyphs.add(
                Glyph(
                    slot,
                    text.substring(index, end),
                    x,
                    paint.measureText(text, 0, end) - x
                )
            )
            index = end
        }
        return glyphs
    }

    private companion object {
        const val DURATION_MS = 400f

        /** The delay between neighboring characters of the wave */
        const val STAGGER_MS = 30f

        /** How far a rolling character travels, in line heights */
        const val ROLL_DISTANCE = 0.6f
        val EASE = MaterialMotion.STANDARD_EASING
    }
}
