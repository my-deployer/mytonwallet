package io.mywallet.app_air.uifutures.viewControllers.futures.onboarding

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

// The leverage sheet as `FuturesLeverageVC` draws it, on a frosted plate
private const val SHEET_RADIUS = 34f
private const val SHEET_FILL = 0.78f
private const val SHEET_PADDING = 10f
private const val TITLE_HEIGHT = 52f
private const val TITLE_SIZE = 18f
private const val TITLE_LINE_HEIGHT = 24f

private const val VALUE_TOP = 56f
private const val VALUE_WIDTH = 92f
private const val VALUE_HEIGHT = 60f
private const val VALUE_RADIUS = 22f
private const val VALUE_SIZE = 40f
private const val VALUE_LINE_HEIGHT = 44f
private const val VALUE_SUFFIX = "x"

private const val LIMIT_INSET = 32f
private const val LIMIT_WIDTH = 64f
private const val LIMIT_HEIGHT = 26f
private const val LIMIT_TOP = VALUE_TOP + 17
private const val LIMIT_SIZE = 14f
private const val LIMIT_LINE_HEIGHT = 18f
private const val LIMIT_FILL = 0.12

private const val SLIDER_TOP = VALUE_TOP + VALUE_HEIGHT + 12
private const val SLIDER_INSET = 32f
private const val TRACK_HEIGHT = 4f
private const val TRACK_FILL = 0.24
private const val THUMB_SIZE = 44f
private const val KNOB_SIZE = 24f

// The real leverage slider's scale: these leverages at these points of the track, straight between
private val PRESET_LEVERAGES = doubleArrayOf(1.0, 2.0, 5.0, 10.0, 20.0, 40.0)
private val PRESET_POSITIONS = doubleArrayOf(0.0, 0.06, 0.353, 0.647, 0.94, 1.0)
private const val MIN_LEVERAGE = 1
private const val MAX_LEVERAGE = 40

/** The amount the page puts in, in dollars, and the leverage its script ends at. */
internal const val STORY_AMOUNT = 10
internal const val STORY_LEVERAGE = 5

// The height a finger gets on Min and Max
private const val LIMIT_TARGET_HEIGHT = 44f
private const val SLIDER_ID = 1
private const val MINIMUM_ID = 2
private const val MAXIMUM_ID = 3

private const val ROWS_TOP = SLIDER_TOP + THUMB_SIZE + 12
private const val ROW_HEIGHT = 50f
private const val ROW_INSET = 20f
private const val ROW_TEXT_SIZE = 16f
private const val ROW_LINE_HEIGHT = 21f
private const val DIVIDER_INSET = 16f
private const val ROWS_WIDTH = GROUP_WIDTH - 2 * SHEET_PADDING
private const val SHEET_HEIGHT = ROWS_TOP + 2 * ROW_HEIGHT + SHEET_PADDING

private const val ROLL_DURATION = 0.18
private const val PILL_LEAVING_SCALE = 0.9f
private val STEPS = listOf("1", "2", "3", "4", "5")
private val STEP_TIMES = listOf(1.32, 1.62, 1.88, 2.29)

/**
 * Page 4: the leverage slider goes from 1x to 5x, and the $10 amount's position grows to $50. The
 * user can take the slider, Min and Max over, which stops the page.
 */
internal class FuturesStoryLeverageScene(painter: StoryPainter, shift: Double) :
    FuturesStoryScene(painter, shift) {
    private val title = LocaleController.getString("Leverage")
    private val minimum = LocaleController.getString("Min")
    private val maximum = LocaleController.getString("Max")
    private val amount = LocaleController.getString("Amount")
    override val hasControls = true
    private val positionSize = LocaleController.getString("Position Size")
    private val roller = StoryRoller(STEP_TIMES, ROLL_DURATION, StoryEase.OUT)
    private val trackWidth = GROUP_WIDTH - 2 * SLIDER_INSET
    private val travel = trackWidth * positionOf(STORY_LEVERAGE.toDouble()).toFloat()
    private val drag = StoryMotion(key(0.9, 0.0, ease = StoryEase.DRAW), key(3.1, 1.0))

    private val fromRect = RectF()
    private val toRect = RectF()
    private val limitRect = RectF()
    private val thumbRect = RectF()

    private enum class Control { SLIDER, MINIMUM, MAXIMUM }

    /**
     * The leverage the user set, which replaces the script's from then on, and which the page that
     * continues from this one starts from.
     */
    var leverage: Int? = null
    private var activeControl: Control? = null

    override val finalHeight = SHEET_HEIGHT.toDouble()
    override val surface = StorySurface(
        GROUP_WIDTH,
        SHEET_HEIGHT,
        SHEET_RADIUS,
        SHEET_FILL,
        0f,
        StoryShadow.SHEET
    )

    /**
     * Comes in from Short's chart card, which turns into the sheet; the P&L chip on its edge fades
     * out and shrinks meanwhile.
     */
    override fun drawHandOff(canvas: Canvas, pageTime: Double, previous: FuturesStoryScene) {
        val side = previous as? SideScene
        if (side == null) {
            super.drawHandOff(canvas, pageTime, previous)
            return
        }
        val time = toOwnTime(pageTime)
        side.findSurfaceRect(side.finalTime, side.surface, fromRect)
        findSurfaceRect(time, surface, toRect)
        val panel = drawPanelMorph(
            canvas,
            pageTime,
            side.surface,
            fromRect,
            surface,
            toRect,
            { side.drawCardContent(it, side.finalTime) },
            { drawContent(it, time) }
        )
        val leaving = StoryEase.SHARED_OUT.ease(pageTime / CONTENT_OUT)
        val pillScale = 1 - (1 - PILL_LEAVING_SCALE) * leaving.toFloat()
        canvas.save()
        // The chip stays on the panel's bottom edge
        canvas.translate(panel.left, panel.bottom - side.surface.height)
        canvas.scale(pillScale, pillScale, GROUP_WIDTH / 2, side.surface.height)
        painter.drawFaded(canvas, 1 - leaving) { side.drawPill(canvas, side.finalTime) }
        canvas.restore()
    }

    override fun hasControl(x: Float, y: Float, time: Double) = controlAt(x, y) != null

    override fun touchControl(touch: StoryTouch, x: Float, y: Float) {
        when (touch) {
            StoryTouch.DOWN -> {
                val control = controlAt(x, y) ?: return
                activeControl = control
                controls?.holdPage(true)
                if (control == Control.SLIDER) slide(x)
            }

            StoryTouch.MOVE -> when (val control = activeControl) {
                Control.SLIDER -> slide(x)
                null -> {}
                else -> if (!isInLimit(control, x, y)) release()
            }

            StoryTouch.UP -> {
                val control = activeControl ?: return
                release()
                if (control != Control.SLIDER && isInLimit(control, x, y)) {
                    // As the real Min and Max, with a tick even when the value stays
                    setLeverage(if (control == Control.MINIMUM) MIN_LEVERAGE else MAX_LEVERAGE)
                    controls?.tick()
                }
            }

            StoryTouch.CANCEL -> release()
        }
    }

    private fun release() {
        val control = activeControl ?: return
        if (control == Control.SLIDER) controls?.press(null)
        activeControl = null
        controls?.holdPage(false)
        controls?.redraw()
    }

    // The value follows the finger along the track, in whole steps, with a tick at each
    private fun slide(x: Float) {
        val offset = if (painter.isRtl) GROUP_WIDTH - SLIDER_INSET - x else x - SLIDER_INSET
        val value = leverageAt((offset / trackWidth).toDouble())
        if (value != leverage) {
            setLeverage(value)
            controls?.tick()
        }
        // The thumb's ripple follows it, as the real slider's does
        val centerX = thumbCenterX(value)
        val centerY = SLIDER_TOP + THUMB_SIZE / 2
        thumbRect.set(
            centerX - KNOB_SIZE / 2,
            centerY - KNOB_SIZE / 2,
            centerX + KNOB_SIZE / 2,
            centerY + KNOB_SIZE / 2
        )
        controls?.press(thumbRect, x = centerX, y = centerY, isThumb = true)
        controls?.redraw()
    }

    private fun thumbCenterX(value: Int) = painter.mirror(
        SLIDER_INSET + trackWidth * positionOf(value.toDouble()).toFloat(),
        0f,
        GROUP_WIDTH
    )

    private fun setLeverage(value: Int) {
        leverage = value
        controls?.leverageChanged(value)
        controls?.redraw()
    }

    override fun accessibleControls(): List<StoryAccessibleControl> {
        val value = leverage ?: STORY_LEVERAGE
        val slider = RectF(
            SLIDER_INSET - THUMB_SIZE / 2,
            SLIDER_TOP,
            GROUP_WIDTH - SLIDER_INSET + THUMB_SIZE / 2,
            SLIDER_TOP + THUMB_SIZE
        )
        val range = StoryAccessibleControl.Range(
            value,
            MIN_LEVERAGE,
            MAX_LEVERAGE,
            "$value$VALUE_SUFFIX"
        )
        return listOf(
            StoryAccessibleControl(SLIDER_ID, slider, title, range),
            StoryAccessibleControl(MINIMUM_ID, limitBounds(Control.MINIMUM), minimum),
            StoryAccessibleControl(MAXIMUM_ID, limitBounds(Control.MAXIMUM), maximum)
        )
    }

    // The slider steps through the real slider's presets; Min and Max as a tap
    override fun performAccessibleAction(
        id: Int,
        action: StoryAccessibleAction,
        value: Int
    ): Boolean {
        val current = leverage ?: STORY_LEVERAGE
        val next = when (id) {
            SLIDER_ID -> when (action) {
                StoryAccessibleAction.INCREASE ->
                    PRESET_LEVERAGES.firstOrNull { it > current }?.toInt() ?: return false

                StoryAccessibleAction.DECREASE ->
                    PRESET_LEVERAGES.lastOrNull { it < current }?.toInt() ?: return false

                StoryAccessibleAction.SET -> value.coerceIn(MIN_LEVERAGE, MAX_LEVERAGE)

                StoryAccessibleAction.CLICK -> return false
            }

            MINIMUM_ID -> MIN_LEVERAGE.takeIf { action == StoryAccessibleAction.CLICK }

            MAXIMUM_ID -> MAX_LEVERAGE.takeIf { action == StoryAccessibleAction.CLICK }

            else -> null
        } ?: return false
        // A screen reader's step changes the value without holding the page
        setLeverage(next)
        return true
    }

    private fun limitBounds(control: Control) = RectF().also {
        findLimitRect(control, it, LIMIT_TARGET_HEIGHT)
    }

    private fun controlAt(x: Float, y: Float): Control? {
        if (y in SLIDER_TOP..SLIDER_TOP + THUMB_SIZE &&
            x in SLIDER_INSET - THUMB_SIZE / 2..GROUP_WIDTH - SLIDER_INSET + THUMB_SIZE / 2
        ) {
            return Control.SLIDER
        }
        return listOf(Control.MINIMUM, Control.MAXIMUM).firstOrNull { isInLimit(it, x, y) }
    }

    private fun isInLimit(control: Control, x: Float, y: Float): Boolean {
        findLimitRect(control, limitRect, LIMIT_TARGET_HEIGHT)
        return limitRect.contains(x, y)
    }

    private fun findLimitRect(control: Control, out: RectF, height: Float) {
        val start = if (control == Control.MINIMUM) {
            LIMIT_INSET
        } else {
            GROUP_WIDTH - LIMIT_INSET - LIMIT_WIDTH
        }
        val left = painter.mirror(start, LIMIT_WIDTH, GROUP_WIDTH)
        val centerY = LIMIT_TOP + LIMIT_HEIGHT / 2
        out.set(left, centerY - height / 2, left + LIMIT_WIDTH, centerY + height / 2)
    }

    override fun draw(canvas: Canvas, time: Double, dim: Double) {
        drawMorphCard(canvas) {
            painter.drawShadow(
                canvas,
                0f,
                0f,
                GROUP_WIDTH,
                SHEET_HEIGHT,
                SHEET_RADIUS,
                StoryShadow.SHEET,
                isOutside = true
            )
            painter.drawGlass(
                canvas,
                0f,
                0f,
                GROUP_WIDTH,
                SHEET_HEIGHT,
                SHEET_RADIUS,
                fillAlpha = SHEET_FILL,
                hasRim = false
            )
            drawContent(canvas, time)
        }
    }

    /** What the sheet shows, without the sheet. */
    fun drawContent(canvas: Canvas, time: Double) {
        painter.setText(TITLE_SIZE, WFont.Medium, StoryColors.text)
        painter.drawText(
            canvas,
            title,
            GROUP_WIDTH / 2,
            (TITLE_HEIGHT - TITLE_LINE_HEIGHT) / 2,
            TITLE_LINE_HEIGHT,
            Paint.Align.CENTER
        )
        drawLimit(canvas, minimum, painter.mirror(LIMIT_INSET, LIMIT_WIDTH, GROUP_WIDTH))
        drawLimit(
            canvas,
            maximum,
            painter.mirror(GROUP_WIDTH - LIMIT_INSET - LIMIT_WIDTH, LIMIT_WIDTH, GROUP_WIDTH)
        )
        drawValue(canvas, time)
        drawSlider(canvas, time)
        drawRows(canvas, time)
    }

    private fun drawLimit(canvas: Canvas, text: String, left: Float) {
        painter.fill.color = fade(StoryColors.secondaryText, LIMIT_FILL)
        canvas.drawRoundRect(
            left,
            LIMIT_TOP,
            left + LIMIT_WIDTH,
            LIMIT_TOP + LIMIT_HEIGHT,
            LIMIT_HEIGHT / 2,
            LIMIT_HEIGHT / 2,
            painter.fill
        )
        painter.setText(LIMIT_SIZE, WFont.Medium, StoryColors.text)
        painter.drawText(
            canvas,
            text,
            left + LIMIT_WIDTH / 2,
            LIMIT_TOP + (LIMIT_HEIGHT - LIMIT_LINE_HEIGHT) / 2,
            LIMIT_LINE_HEIGHT,
            Paint.Align.CENTER
        )
    }

    /** `5x` in the rounded balance font, its digit rolling up at each step, or the user's value. */
    private fun drawValue(canvas: Canvas, time: Double) {
        val left = (GROUP_WIDTH - VALUE_WIDTH) / 2
        canvas.save()
        canvas.translate(left, VALUE_TOP)
        painter.fill.color = StoryColors.background
        canvas.drawPath(painter.superellipse(VALUE_WIDTH, VALUE_HEIGHT, VALUE_RADIUS), painter.fill)
        canvas.restore()
        painter.setText(VALUE_SIZE, WFont.Balance, StoryColors.secondaryText)
        val suffixWidth = painter.measure(VALUE_SUFFIX)
        painter.setText(VALUE_SIZE, WFont.Balance, StoryColors.text, isTabular = true)
        val top = VALUE_TOP + (VALUE_HEIGHT - VALUE_LINE_HEIGHT) / 2
        leverage?.let {
            val text = it.toString()
            val start = left + (VALUE_WIDTH - painter.measure(text) - suffixWidth) / 2
            painter.drawText(canvas, text, start, top, VALUE_LINE_HEIGHT)
            painter.setText(VALUE_SIZE, WFont.Balance, StoryColors.secondaryText)
            painter.drawText(
                canvas,
                VALUE_SUFFIX,
                start + painter.measure(text),
                top,
                VALUE_LINE_HEIGHT
            )
            return
        }
        val digitWidth = STEPS.maxOf { painter.measure(it) }
        val start = left + (VALUE_WIDTH - digitWidth - suffixWidth) / 2
        drawRoller(
            canvas,
            time,
            start,
            top,
            digitWidth,
            VALUE_LINE_HEIGHT,
            WFont.Balance,
            VALUE_SIZE
        )
        painter.setText(VALUE_SIZE, WFont.Balance, StoryColors.secondaryText)
        painter.drawText(canvas, VALUE_SUFFIX, start + digitWidth, top, VALUE_LINE_HEIGHT)
    }

    /** The leverage's digit rolling up in a cell that clips it. */
    private fun drawRoller(
        canvas: Canvas,
        time: Double,
        left: Float,
        top: Float,
        width: Float,
        lineHeight: Float,
        font: WFont,
        size: Float
    ) {
        canvas.save()
        canvas.clipRect(left, top, left + width, top + lineHeight)
        for (index in STEPS.indices) {
            val offset = roller.offset(index, time)
            if (abs(offset) >= 1) continue
            painter.setText(size, font, fade(StoryColors.text, 1 - abs(offset)), isTabular = true)
            painter.drawText(
                canvas,
                STEPS[index],
                left + width / 2,
                top + offset.toFloat() * lineHeight,
                lineHeight,
                Paint.Align.CENTER
            )
        }
        canvas.restore()
    }

    private fun drawSlider(canvas: Canvas, time: Double) {
        val trackLeft = SLIDER_INSET
        val trackTop = SLIDER_TOP + (THUMB_SIZE - TRACK_HEIGHT) / 2
        painter.fill.color = fade(StoryColors.secondaryText, TRACK_FILL)
        canvas.drawRoundRect(
            trackLeft,
            trackTop,
            trackLeft + trackWidth,
            trackTop + TRACK_HEIGHT,
            TRACK_HEIGHT / 2,
            TRACK_HEIGHT / 2,
            painter.fill
        )
        val progress = leverage?.let { trackWidth * positionOf(it.toDouble()).toFloat() }
            ?: (travel * drag[time].toFloat())
        if (progress > 0) {
            val fillLeft = painter.mirror(trackLeft, progress, GROUP_WIDTH)
            painter.fill.color = StoryColors.tint
            canvas.drawRoundRect(
                fillLeft,
                trackTop,
                fillLeft + progress,
                trackTop + TRACK_HEIGHT,
                TRACK_HEIGHT / 2,
                TRACK_HEIGHT / 2,
                painter.fill
            )
        }
        // The script only moves the value; a press shows the real slider's ripple
        val centerX = painter.mirror(trackLeft + progress, 0f, GROUP_WIDTH)
        val centerY = SLIDER_TOP + THUMB_SIZE / 2
        painter.fill.color = StoryColors.tint
        canvas.drawCircle(centerX, centerY, KNOB_SIZE / 2, painter.fill)
    }

    /** The `Amount` and `Position Size` rows on a glass card; the size grows with the leverage. */
    private fun drawRows(canvas: Canvas, time: Double) {
        canvas.save()
        canvas.translate(SHEET_PADDING, ROWS_TOP)
        painter.drawGlass(canvas, 0f, 0f, ROWS_WIDTH, 2 * ROW_HEIGHT, CARD_RADIUS)
        painter.fill.color = StoryColors.separator
        canvas.drawRect(
            DIVIDER_INSET,
            ROW_HEIGHT - 1,
            ROWS_WIDTH - DIVIDER_INSET,
            ROW_HEIGHT,
            painter.fill
        )
        val keyX = if (painter.isRtl) ROWS_WIDTH - ROW_INSET else ROW_INSET
        val keyAlign = if (painter.isRtl) Paint.Align.RIGHT else Paint.Align.LEFT
        val textTop = (ROW_HEIGHT - ROW_LINE_HEIGHT) / 2
        painter.setText(ROW_TEXT_SIZE, WFont.Regular, StoryColors.secondaryText)
        painter.drawText(canvas, amount, keyX, textTop, ROW_LINE_HEIGHT, keyAlign)
        painter.drawText(
            canvas,
            positionSize,
            keyX,
            ROW_HEIGHT + textTop,
            ROW_LINE_HEIGHT,
            keyAlign
        )

        painter.setText(ROW_TEXT_SIZE, WFont.Regular, StoryColors.text)
        val valueX = if (painter.isRtl) ROW_INSET else ROWS_WIDTH - ROW_INSET
        val valueAlign = if (painter.isRtl) Paint.Align.LEFT else Paint.Align.RIGHT
        painter.drawText(canvas, "\$$STORY_AMOUNT", valueX, textTop, ROW_LINE_HEIGHT, valueAlign)
        leverage?.let {
            val size = "$" + STORY_AMOUNT * it
            painter.drawText(
                canvas,
                size,
                valueX,
                ROW_HEIGHT + textTop,
                ROW_LINE_HEIGHT,
                valueAlign
            )
            canvas.restore()
            return
        }

        // `$` and `0` around the rolling digit, laid out from the row's end
        val dollarWidth = painter.measure("$")
        val zeroWidth = painter.measure("0")
        painter.setText(ROW_TEXT_SIZE, WFont.Regular, StoryColors.text, isTabular = true)
        val digitWidth = STEPS.maxOf { painter.measure(it) }
        val total = dollarWidth + digitWidth + zeroWidth
        val start = if (painter.isRtl) ROW_INSET else ROWS_WIDTH - ROW_INSET - total
        val top = ROW_HEIGHT + textTop
        painter.setText(ROW_TEXT_SIZE, WFont.Regular, StoryColors.text)
        painter.drawText(canvas, "$", start, top, ROW_LINE_HEIGHT)
        painter.drawText(canvas, "0", start + dollarWidth + digitWidth, top, ROW_LINE_HEIGHT)
        drawRoller(
            canvas,
            time,
            start + dollarWidth,
            top,
            max(digitWidth, 1f),
            ROW_LINE_HEIGHT,
            WFont.Regular,
            ROW_TEXT_SIZE
        )
        canvas.restore()
    }
}

/** The leverage at [position] of the track, from 0 to 1, in whole steps, as the slider maps it. */
private fun leverageAt(position: Double): Int {
    val point = position.coerceIn(0.0, 1.0)
    val index = (1 until PRESET_POSITIONS.size).first { point <= PRESET_POSITIONS[it] }
    val from = PRESET_POSITIONS[index - 1]
    val progress = (point - from) / (PRESET_POSITIONS[index] - from)
    val low = PRESET_LEVERAGES[index - 1]
    val value = low + (PRESET_LEVERAGES[index] - low) * progress
    return value.roundToInt().coerceIn(MIN_LEVERAGE, MAX_LEVERAGE)
}

/** Where [leverage] sits on the track, from 0 to 1. */
private fun positionOf(leverage: Double): Double {
    val value = leverage.coerceIn(PRESET_LEVERAGES.first(), PRESET_LEVERAGES.last())
    val index = (1 until PRESET_LEVERAGES.size).first { value <= PRESET_LEVERAGES[it] }
    val from = PRESET_LEVERAGES[index - 1]
    val progress = (value - from) / (PRESET_LEVERAGES[index] - from)
    val low = PRESET_POSITIONS[index - 1]
    return low + (PRESET_POSITIONS[index] - low) * progress
}
