package io.mywallet.app_air.uifutures.viewControllers.futures.onboarding

import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import io.mywallet.app_air.icons.R
import io.mywallet.app_air.uicomponents.extensions.GradientDrawables
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uifutures.R as FuturesR
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import kotlin.math.abs

// Exactly the shared funding timeline (v9.9 to v9.11), with its two curves only
private const val PADDING = 16f
private const val CHIP_HEIGHT = 32f
private const val CHIP_PADDING = 16f
private const val CHIP_FILL = 0.12
private const val CHIP_TEXT_SIZE = 15.5f
private const val CHIP_LINE_HEIGHT = 20f
private const val DISC_SIZE = 56f
private const val DISC_TOP = PADDING + CHIP_HEIGHT + 24
private const val DISC_INSET = 24f
private const val DISC_ICON = 31f
private const val LABEL_GAP = 4f
private const val LABEL_SIZE = 15.5f
private const val LABEL_LINE_HEIGHT = 20f
private const val CARD_HEIGHT = DISC_TOP + DISC_SIZE + LABEL_GAP + LABEL_LINE_HEIGHT + PADDING
private const val CONNECTOR_GAP = 8f
private const val CONNECTOR_WIDTH = 2f
private const val DASH = 6f
private const val DASH_GAP = 5f
private const val ARROW_LENGTH = 7f
private const val ARROW_SPREAD = 6f
private const val COIN_SIZE = 36f
private const val COIN_ARC = 28.0
private const val COIN_STOPS = 20
private const val COIN_STOP_INTERVAL = 0.05
private const val COIN_SPIN = 0.15
private const val FLOW_SPEED = 24.0
private const val FLOW_STEP = 0.001
private const val SWITCH_MARKS = 30
private const val SWITCH_MARK_INTERVAL = 0.01

private const val LEFT_CENTER = DISC_INSET + DISC_SIZE / 2
private const val RIGHT_CENTER = GROUP_WIDTH - DISC_INSET - DISC_SIZE / 2
private const val CENTER_Y = DISC_TOP + DISC_SIZE / 2
private const val SPAN_START = LEFT_CENTER + DISC_SIZE / 2 + CONNECTOR_GAP
private const val SPAN_END = RIGHT_CENTER - DISC_SIZE / 2 - CONNECTOR_GAP

// The payer's disc dips as the coin leaves; the receiver's bounces as it lands
private const val DIP_DOWN = 0.08
private const val DIP_BACK = 0.25
private const val DIP_SCALE = 0.94
private const val BOUNCE_UP = 0.12
private const val BOUNCE_BACK = 0.35
private const val BOUNCE_SCALE = 1.1

private const val SWITCH = 3.05
private const val SWITCH_STEP = 0.15
private const val FLOW_START = 0.7

// `liquidated` grows by 6 % as it leaves
private const val WORD_GROWTH = 0.06f

// The layer that turns the liquidated card's gray back to color reaches past any group
private const val LAYER_EXTENT = 2000f

private val E = StoryEase.SHARED_OUT
private val IO = StoryEase.IN_OUT
private val DASHES = floatArrayOf(DASH, DASH_GAP)

/** Page 6: a gold coin flies from payer to receiver; at 3.2 s the rate flips and so do they. */
internal class FuturesStoryFundingScene(painter: StoryPainter, shift: Double) :
    FuturesStoryScene(painter, shift) {
    private val chips = listOf(
        Chip(LocaleController.getString("Positive Rate"), StoryColors.green),
        Chip(LocaleController.getString("Negative Rate"), StoryColors.red)
    )
    private val chipRoller = StoryRoller(listOf(3.075), 0.25, IO)
    private val chipAppearance = StoryMotion(key(0.6, 0.0, 0.9, ease = E), key(0.85, 1.0, 1.0))
    private val draw = StoryMotion(key(0.4, 0.0, ease = E), key(0.7, 1.0))
    private val shortArrow = StoryMotion(
        key(0.7, 0.0, 0.6, ease = E),
        key(0.85, 1.0, 1.0),
        key(3.05, 1.0, 1.0, ease = E),
        key(3.2, 0.0, 0.6)
    )
    private val longArrow = StoryMotion(key(3.2, 0.0, 0.6, ease = E), key(3.35, 1.0, 1.0))
    private val trips = listOf(Trip(isLongPaying = true, 1.0), Trip(isLongPaying = false, 3.5))
    private val longDisc = discMotion(isLong = true)
    private val shortDisc = discMotion(isLong = false)
    private val flow = makeFlow()
    private val coin = painter.drawable(FuturesR.drawable.ic_futures_story_coin)
    private val longGradient = GradientDrawables.greenDrawable
    private val shortGradient = GradientDrawables.redDrawable
    private val connector = Path()
    private val arrow = Path()
    private val longTitle = LocaleController.getString("Long")
    private val shortTitle = LocaleController.getString("Short")

    private val fromRect = RectF()
    private val toRect = RectF()

    override val finalHeight = CARD_HEIGHT.toDouble()
    override val surface = StorySurface(
        GROUP_WIDTH,
        CARD_HEIGHT,
        CARD_RADIUS,
        GLASS_FILL,
        1f,
        StoryShadow.CARD
    )

    private class Chip(val title: String, val color: Int)

    /** A coin's flight, 1 s on an arc from the payer's disc into the receiver's. */
    private class Trip(val isLongPaying: Boolean, val start: Double) {
        val appearance = StoryMotion(
            key(start, 0.0, 0.6, ease = E),
            key(start + 0.15, 1.0, 1.0),
            key(start + 0.85, 1.0, 1.0, ease = E),
            key(start + 1.0, 0.0, 0.6)
        )
        val spin = StoryMotion(
            key(start, 1.0, ease = IO),
            key(start + 0.25, COIN_SPIN, ease = IO),
            key(start + 0.5, 1.0, ease = IO),
            key(start + 0.75, COIN_SPIN, ease = IO),
            key(start + 1.0, 1.0)
        )

        /** Progress along the flight (0 at the payer, 1 at the receiver) and the arc's height. */
        val path = StoryMotion(
            *Array(COIN_STOPS + 1) {
                val progress = IO.ease(it.toDouble() / COIN_STOPS)
                key(start + COIN_STOP_INTERVAL * it, progress, 4 * progress * (1 - progress))
            }
        )
    }

    /** The payer's disc dips at a launch, the receiver's bounces at a landing. */
    private fun discMotion(isLong: Boolean): StoryMotion {
        val keys = mutableListOf(key(0.0, 1.0))
        for (trip in trips) {
            val start = trip.start
            if (trip.isLongPaying == isLong) {
                keys += key(start, 1.0, ease = E)
                keys += key(start + DIP_DOWN, DIP_SCALE, ease = E)
                keys += key(start + DIP_BACK, 1.0)
            } else {
                val landing = start + 1
                keys += key(landing, 1.0, ease = E)
                keys += key(landing + BOUNCE_UP, BOUNCE_SCALE, ease = IO)
                keys += key(landing + BOUNCE_BACK, 1.0)
            }
        }
        return StoryMotion(*keys.sortedBy { it.time }.toTypedArray())
    }

    /**
     * The dashes' offset: still until 0.7, then 24 per second toward Short, easing to a stop and
     * back up toward Long around the switch. Integrated in 1 ms steps, kept at the moments the
     * speed changes and every 10 ms through the switch, straight between them.
     */
    private fun makeFlow(): StoryMotion {
        val marks = sortedSetOf(0.0, FLOW_START, roundTime(SWITCH + 2 * SWITCH_STEP))
        for (step in 0..SWITCH_MARKS) marks.add(roundTime(SWITCH + SWITCH_MARK_INTERVAL * step))
        val keys = mutableListOf<StoryKey>()
        var offset = 0.0
        var time = 0.0
        while (time < STORY_DURATION - 1e-9) {
            if (roundTime(time) in marks) keys += key(roundTime(time), offset)
            offset += flowSpeed(time + FLOW_STEP / 2) * FLOW_STEP
            time = Math.round((time + FLOW_STEP) * 1e6) / 1e6
        }
        keys += key(STORY_DURATION, offset)
        return StoryMotion(*keys.toTypedArray())
    }

    private fun roundTime(time: Double) = Math.round(time * 1000) / 1000.0

    /** Negative runs toward Short, as the connector runs from Long to Short. */
    private fun flowSpeed(time: Double): Double = when {
        time < FLOW_START -> 0.0

        time < SWITCH -> -FLOW_SPEED

        time < SWITCH + SWITCH_STEP -> -FLOW_SPEED * (1 - IO.ease((time - SWITCH) / SWITCH_STEP))

        time < SWITCH + 2 * SWITCH_STEP ->
            FLOW_SPEED * IO.ease((time - SWITCH - SWITCH_STEP) / SWITCH_STEP)

        else -> FLOW_SPEED
    }

    /** An x of the boards, mirrored for right-to-left: Long stays first in reading order. */
    private fun mirror(value: Float) = if (painter.isRtl) GROUP_WIDTH - value else value

    /**
     * Comes in from the liquidated chart card, zoomed in and gray, which turns into this card as
     * the color comes back; `liquidated` fades out and grows meanwhile.
     */
    override fun drawHandOff(canvas: Canvas, pageTime: Double, previous: FuturesStoryScene) {
        val liquidation = previous as? LiquidationScene
        if (liquidation == null) {
            super.drawHandOff(canvas, pageTime, previous)
            return
        }
        val time = toOwnTime(pageTime)
        val zoom = liquidation.zoom(liquidation.finalTime)
        val from = liquidation.surface.scaled(zoom)
        liquidation.findSurfaceRect(liquidation.finalTime, liquidation.surface, fromRect)
        fromRect.set(
            fromRect.left * zoom,
            fromRect.top * zoom,
            fromRect.right * zoom,
            fromRect.bottom * zoom
        )
        findSurfaceRect(time, surface, toRect)
        val dim = 1 - StoryEase.IN_OUT.ease(pageTime / HAND_OFF)
        val layer = canvas.saveLayer(
            -LAYER_EXTENT,
            -LAYER_EXTENT,
            LAYER_EXTENT,
            LAYER_EXTENT,
            painter.dimPaint(dim)
        )
        drawPanelMorph(
            canvas,
            pageTime,
            from,
            fromRect,
            surface,
            toRect,
            {
                it.scale(zoom, zoom)
                liquidation.drawCardContent(it, liquidation.finalTime)
            },
            { drawContent(it, time) }
        )
        canvas.restoreToCount(layer)
        val leaving = StoryEase.SHARED_OUT.ease(pageTime / CONTENT_OUT)
        liquidation.drawWord(canvas, 1 - leaving, 1 + WORD_GROWTH * leaving.toFloat())
    }

    override fun draw(canvas: Canvas, time: Double, dim: Double) {
        drawMorphCard(canvas) {
            painter.drawShadow(
                canvas,
                0f,
                0f,
                GROUP_WIDTH,
                CARD_HEIGHT,
                CARD_RADIUS,
                StoryShadow.CARD,
                isOutside = true
            )
            painter.drawGlass(canvas, 0f, 0f, GROUP_WIDTH, CARD_HEIGHT, CARD_RADIUS)
            drawContent(canvas, time)
        }
    }

    /** What the card shows, without the card. */
    fun drawContent(canvas: Canvas, time: Double) {
        drawChip(canvas, time)
        drawConnector(canvas, time)
        drawArrow(canvas, SPAN_END, isTowardLong = false, shortArrow, time)
        drawArrow(canvas, SPAN_START, isTowardLong = true, longArrow, time)
        for (trip in trips) drawCoin(canvas, trip, time)
        drawDisc(canvas, isLong = true, longDisc[time])
        drawDisc(canvas, isLong = false, shortDisc[time])
    }

    private fun drawChip(canvas: Canvas, time: Double) {
        val opacity = chipAppearance.value(time, 0)
        if (opacity <= 0) return
        val scale = chipAppearance.value(time, 1).toFloat()
        painter.setText(CHIP_TEXT_SIZE, WFont.Medium, StoryColors.text)
        val widths = chips.map { painter.measure(it.title) + 2 * CHIP_PADDING }
        val cellWidth = widths.max()
        val centerX = GROUP_WIDTH / 2
        canvas.save()
        canvas.scale(scale, scale, centerX, PADDING + CHIP_HEIGHT / 2)
        canvas.clipRect(
            centerX - cellWidth / 2,
            PADDING,
            centerX + cellWidth / 2,
            PADDING + CHIP_HEIGHT
        )
        chips.forEachIndexed { index, chip ->
            val offset = chipRoller.offset(index, time)
            if (abs(offset) >= 1) return@forEachIndexed
            val chipOpacity = opacity * (1 - abs(offset))
            val top = PADDING + offset.toFloat() * CHIP_HEIGHT
            val left = centerX - widths[index] / 2
            painter.fill.color = fade(fade(chip.color, CHIP_FILL), chipOpacity)
            canvas.drawRoundRect(
                left,
                top,
                left + widths[index],
                top + CHIP_HEIGHT,
                CHIP_HEIGHT / 2,
                CHIP_HEIGHT / 2,
                painter.fill
            )
            painter.setText(CHIP_TEXT_SIZE, WFont.Medium, fade(chip.color, chipOpacity))
            painter.drawText(
                canvas,
                chip.title,
                centerX,
                top + (CHIP_HEIGHT - CHIP_LINE_HEIGHT) / 2,
                CHIP_LINE_HEIGHT,
                Paint.Align.CENTER
            )
        }
        canvas.restore()
    }

    /** The dashes, clipped to exactly the span; they flow toward whoever receives. */
    private fun drawConnector(canvas: Canvas, time: Double) {
        val drawn = draw[time].toFloat()
        if (drawn <= 0) return
        val reach = SPAN_START + (SPAN_END - SPAN_START) * drawn
        val start = mirror(SPAN_START)
        val end = mirror(reach)
        canvas.save()
        canvas.clipRect(minOf(start, end), 0f, maxOf(start, end), CARD_HEIGHT)
        connector.reset()
        connector.moveTo(mirror(SPAN_START), CENTER_Y)
        connector.lineTo(mirror(SPAN_END), CENTER_Y)
        val period = DASH + DASH_GAP
        val phase = ((flow[time] % period + period) % period).toFloat()
        painter.stroke.color = StoryColors.connector
        painter.stroke.strokeWidth = CONNECTOR_WIDTH
        painter.stroke.strokeCap = Paint.Cap.BUTT
        painter.stroke.pathEffect = DashPathEffect(DASHES, phase)
        canvas.drawPath(connector, painter.stroke)
        painter.stroke.pathEffect = null
        painter.stroke.strokeCap = Paint.Cap.ROUND
        canvas.restore()
    }

    /** An open chevron whose vertex sits on the span's end, growing around the vertex. */
    private fun drawArrow(
        canvas: Canvas,
        vertex: Float,
        isTowardLong: Boolean,
        motion: StoryMotion,
        time: Double
    ) {
        val opacity = motion.value(time, 0)
        if (opacity <= 0) return
        val scale = motion.value(time, 1).toFloat()
        val tipX = mirror(vertex)
        val pointsRight = isTowardLong == painter.isRtl
        val armX = tipX + if (pointsRight) -ARROW_LENGTH else ARROW_LENGTH
        arrow.reset()
        arrow.moveTo(armX, CENTER_Y - ARROW_SPREAD)
        arrow.lineTo(tipX, CENTER_Y)
        arrow.lineTo(armX, CENTER_Y + ARROW_SPREAD)
        canvas.save()
        canvas.scale(scale, scale, tipX, CENTER_Y)
        painter.stroke.color = fade(StoryColors.connector, opacity)
        painter.stroke.strokeWidth = CONNECTOR_WIDTH
        painter.stroke.strokeCap = Paint.Cap.ROUND
        canvas.drawPath(arrow, painter.stroke)
        canvas.restore()
    }

    private fun drawCoin(canvas: Canvas, trip: Trip, time: Double) {
        val opacity = trip.appearance.value(time, 0)
        if (opacity <= 0) return
        val payer = mirror(if (trip.isLongPaying) LEFT_CENTER else RIGHT_CENTER)
        val receiver = mirror(if (trip.isLongPaying) RIGHT_CENTER else LEFT_CENTER)
        val centerX = payer + (receiver - payer) * trip.path.value(time, 0).toFloat()
        val centerY = CENTER_Y - (COIN_ARC * trip.path.value(time, 1)).toFloat()
        val scale = trip.appearance.value(time, 1).toFloat()
        canvas.save()
        canvas.scale(scale * trip.spin[time].toFloat(), scale, centerX, centerY)
        painter.drawDrawable(
            canvas,
            coin,
            centerX - COIN_SIZE / 2,
            centerY - COIN_SIZE / 2,
            COIN_SIZE,
            COIN_SIZE,
            opacity
        )
        canvas.restore()
    }

    private fun drawDisc(canvas: Canvas, isLong: Boolean, scale: Double) {
        val centerX = mirror(if (isLong) LEFT_CENTER else RIGHT_CENTER)
        val left = centerX - DISC_SIZE / 2
        canvas.save()
        canvas.scale(scale.toFloat(), scale.toFloat(), centerX, CENTER_Y)
        val gradient = if (isLong) longGradient else shortGradient
        painter.drawDrawable(canvas, gradient, left, DISC_TOP, DISC_SIZE, DISC_SIZE)
        val icon = painter.drawable(
            if (isLong) R.drawable.ic_futures_long else R.drawable.ic_futures_short,
            StoryColors.background
        )
        painter.drawDrawable(
            canvas,
            icon,
            centerX - DISC_ICON / 2,
            CENTER_Y - DISC_ICON / 2,
            DISC_ICON,
            DISC_ICON
        )
        canvas.restore()
        painter.setText(LABEL_SIZE, WFont.Medium, StoryColors.text)
        painter.drawText(
            canvas,
            if (isLong) longTitle else shortTitle,
            centerX,
            DISC_TOP + DISC_SIZE + LABEL_GAP,
            LABEL_LINE_HEIGHT,
            Paint.Align.CENTER
        )
    }
}
