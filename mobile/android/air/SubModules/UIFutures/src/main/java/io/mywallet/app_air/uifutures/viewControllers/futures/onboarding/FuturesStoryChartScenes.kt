package io.mywallet.app_air.uifutures.viewControllers.futures.onboarding

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import io.mywallet.app_air.icons.R
import io.mywallet.app_air.uicomponents.extensions.GradientDrawables
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uifutures.R as FuturesR
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.localization.WLanguage
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** The width of every page's group: the card at 40 on the 402-wide boards. */
internal const val GROUP_WIDTH = 322f
internal const val CARD_RADIUS = 24f
internal const val SURFACE_GAP = 12f

private const val CHART_CARD_HEIGHT = 360f
private const val PLOT_TOP = 76f
private const val PLOT_RIGHT_INSET = 13f
private const val PLOT_HEADROOM = 12.0
private const val PLOT_BOTTOM_INSET = 4.0

// The Long/Short pill hangs over the card's bottom edge, so the line keeps half of it and 8 above
private const val SIDE_PLOT_HEIGHT = CHART_CARD_HEIGHT - PLOT_TOP - 28
private const val LIQUIDATION_PLOT_HEIGHT = CHART_CARD_HEIGHT - PLOT_TOP - 20
private const val PLOT_WIDTH = GROUP_WIDTH - PLOT_RIGHT_INSET
private const val LINE_WIDTH = 3f
private const val AREA_ALPHA = 0.2
private const val HISTORY_DIM = 0.4

private const val HEADER_PADDING = 16f
private const val LOGO_SIZE = 44f
private const val HEADER_TEXT_X = 72f
private const val PRICE_LABEL_TOP = 14f
private const val PRICE_LABEL_HEIGHT = 20f
private const val PRICE_LABEL_SIZE = 15.5f
private const val PRICE_TOP = 33f
private const val PRICE_HEIGHT = 30f
private const val PRICE_SIZE = 24.5f

// The onboarding banner's card: its plot starts under the header, ends 10 over the banner's edge
private const val PREVIEW_PLOT_TOP = 66f
private const val PREVIEW_PLOT_BOTTOM = 10f

private const val DOT_SIZE = 18f
private const val DOT_RING = 3f
private const val END_DOT_SIZE = 15f
private const val END_DOT_RING = 2.5f
private const val HALO_SIZE = 12f
private const val HALO_STROKE = 2f
private const val LEVEL_DASH = 4f
private const val LEVEL_LABEL_SIZE = 13.5f
private const val LEVEL_LABEL_HEIGHT = 17f
private const val LEVEL_LABEL_GAP = 5f
private const val LEVEL_LABEL_INSET = 16f
private const val PROJECTION_DASH = 8f
private const val PROJECTION_GAP = 7f

internal const val BUTTON_HEIGHT = 50f
internal const val BUTTON_WIDTH = 155f
private const val BUTTON_TOP = CHART_CARD_HEIGHT + SURFACE_GAP
private const val BUTTON_ICON = 20f
private const val BUTTON_ICON_GAP = 6f
private const val BUTTON_TEXT_SIZE = 16f
private const val BUTTON_LINE_HEIGHT = 21f

private const val PILL_HEIGHT = 40f
private const val PILL_TOP = CHART_CARD_HEIGHT - PILL_HEIGHT / 2
private const val PILL_PADDING = 10f
private const val PILL_END_PADDING = 14f
private const val PILL_DISC = 20f
private const val PILL_DISC_GAP = 8f
private const val PILL_AMOUNT_GAP = 8f
private const val PILL_CONTENT_SHIFT = 4f
private const val PILL_ICON_SCALE = 0.7
private const val PRESS_SCALE = 0.96
private const val PRESS_OVERLAY = 0x241C1D21
private const val WIDEN_DURATION = 0.15
private const val OTHER_BUTTON_SLIDE = 16.0
private const val OTHER_BUTTON_SCALE = 0.92

// The hand-offs: the intro's projections fade out as Long starts. As Short starts, Long's rise
// fades out, the price and the chip's amount cross to Short's, and the chip turns into Short's
private const val PROJECTIONS_FADE = 0.2
private const val RISE_FADE = 0.2
private const val OLD_AMOUNT_OUT = 0.12
private const val NEW_AMOUNT_IN = 0.08
private const val AMOUNTS_CROSSED = 0.25
private const val CHIP_TURN = 0.1

// Long's setup, from the press to the entry's dot, has settled by then; Short starts from it, so
// its run comes a second earlier
private const val SETUP_SETTLED = 2.1
private const val SHORT_LEAD = 1.0

// The liquidation word: natural size, 1 unit per dp, so English shows 344 wide
private const val WORD_SCALE = 344f / 346.8f

// The price range leaves room under the lowest price and over the highest
private const val LOW_ROOM = 0.06
private const val HIGH_ROOM = 0.05
private const val LIQUIDATION_HIGH_ROOM = 0.14

// The liquidation chart gives the day before the entry 29 % of the width
private const val PRE_ENTRY_SHARE = 0.29

// A continuation's reveal starts half a unit before the entry, so the lines join
private const val JOIN_OVERLAP = 0.5f

// The moments the tip dot starts and ends its run on each page
private const val INTRO_DRAW_START = 0.3
private const val INTRO_DRAW_END = 2.3
private const val SIDE_DRAW_START = 2.2
private const val SIDE_DRAW_END = 4.8
private const val LIQUIDATION_DRAW_START = 1.0
private const val LIQUIDATION_DRAW_END = 4.5

// The intro's buttons and both projections come together; the projections draw over 0.6 s, each
// with its end dot on the drawing head, scaling in over the first 0.15 s
private const val INTRO_CHOICE_START = 2.4
private const val INTRO_PROJECTION_DRAW = 0.6
private const val INTRO_END_DOT_GROWTH = 0.15

/** The plot of the intro, Long and Short pages: BTC up to the entry, then a rise or a fall. */
private object SideChart {
    val bottom = SIDE_PLOT_HEIGHT - PLOT_BOTTOM_INSET
    val now = PLOT_WIDTH.toDouble() * (HISTORY_PRICES.size - 1) /
        (HISTORY_PRICES.size + RISE_PRICES.size - 2)
    private val all = HISTORY_PRICES + RISE_PRICES + FALL_PRICES
    private val span = all.max() - all.min()
    private val low = all.min() - LOW_ROOM * span
    private val high = all.max() + HIGH_ROOM * span

    fun history() = line(HISTORY_PRICES, 0.0, now)

    fun rise() = line(RISE_PRICES, now, PLOT_WIDTH.toDouble())

    fun fall() = line(FALL_PRICES, now, PLOT_WIDTH.toDouble())

    private fun line(prices: DoubleArray, from: Double, to: Double) =
        StoryLine(prices, from, PLOT_HEADROOM, to - from, bottom - PLOT_HEADROOM, low, high)
}

/** A price line with its area, ready to draw. */
private class PlotSeries(val line: StoryLine, val color: Int, bottom: Double, hasArea: Boolean) {
    val path = Path()
    val area: Path?
    private val areaShader: Shader?

    init {
        val controls = DoubleArray(4)
        path.moveTo(line.xs[0].toFloat(), line.ys[0].toFloat())
        for (i in 0 until line.xs.lastIndex) {
            line.controls(i, controls)
            path.cubicTo(
                controls[0].toFloat(),
                controls[1].toFloat(),
                controls[2].toFloat(),
                controls[3].toFloat(),
                line.xs[i + 1].toFloat(),
                line.ys[i + 1].toFloat()
            )
        }
        area = if (hasArea) {
            Path(path).apply {
                lineTo(line.lastX.toFloat(), bottom.toFloat())
                lineTo(line.xs[0].toFloat(), bottom.toFloat())
                close()
            }
        } else {
            null
        }
        areaShader = if (hasArea) {
            LinearGradient(
                0f,
                line.ys.min().toFloat(),
                0f,
                bottom.toFloat(),
                fade(color, AREA_ALPHA),
                fade(color, 0.0),
                Shader.TileMode.CLAMP
            )
        } else {
            null
        }
    }

    fun draw(canvas: Canvas, painter: StoryPainter, isDashed: Boolean = false) {
        area?.let {
            painter.fill.shader = areaShader
            painter.fill.color = Color.WHITE
            canvas.drawPath(it, painter.fill)
            painter.fill.shader = null
        }
        painter.stroke.color = color
        painter.stroke.strokeWidth = LINE_WIDTH
        painter.stroke.strokeCap = Paint.Cap.ROUND
        painter.stroke.pathEffect = if (isDashed) PROJECTION_DASHES else null
        canvas.drawPath(path, painter.stroke)
        painter.stroke.pathEffect = null
    }
}

private val CHART_SURFACE = StorySurface(
    GROUP_WIDTH,
    CHART_CARD_HEIGHT,
    CARD_RADIUS,
    GLASS_FILL,
    1f,
    StoryShadow.CARD
)

private val PROJECTION_DASHES = DashPathEffect(floatArrayOf(PROJECTION_DASH, PROJECTION_GAP), 0f)
private val LEVEL_DASHES = DashPathEffect(floatArrayOf(LEVEL_DASH, LEVEL_DASH), 0f)

/** The moving price dot: an 18 disc with a 3 white ring and a soft shadow, and its halo. */
private fun drawTipDot(
    canvas: Canvas,
    painter: StoryPainter,
    x: Double,
    y: Double,
    color: Int,
    opacity: Double,
    scale: Double = 1.0,
    pulse: Double? = null,
    haloSize: Float = HALO_SIZE
) {
    if (opacity <= 0) return
    canvas.save()
    canvas.translate(x.toFloat(), y.toFloat())
    canvas.scale(scale.toFloat(), scale.toFloat())
    pulse?.let { drawHalo(canvas, painter, color, opacity, it, haloSize) }
    val radius = DOT_SIZE / 2
    painter.drawShadow(
        canvas,
        -radius,
        -radius,
        DOT_SIZE,
        DOT_SIZE,
        radius,
        StoryShadow.DOT,
        isOutside = false,
        opacity = opacity
    )
    painter.fill.color = fade(Color.WHITE, opacity)
    canvas.drawCircle(0f, 0f, radius, painter.fill)
    painter.fill.color = fade(color, opacity)
    canvas.drawCircle(0f, 0f, radius - DOT_RING, painter.fill)
    canvas.restore()
}

/** A halo ring at the canvas's origin, grown and faded to the pulse's eased [progress]. */
private fun drawHalo(
    canvas: Canvas,
    painter: StoryPainter,
    color: Int,
    opacity: Double,
    progress: Double,
    haloSize: Float = HALO_SIZE
) {
    val ringScale = StoryPulses.scale(progress).toFloat()
    painter.stroke.color = fade(color, StoryPulses.opacity(progress) * opacity)
    painter.stroke.strokeWidth = HALO_STROKE * ringScale
    painter.stroke.pathEffect = null
    canvas.drawCircle(0f, 0f, (haloSize / 2 - HALO_STROKE / 2) * ringScale, painter.stroke)
}

/** The entry disc or a projection's end: a 10 disc with a 2.5 white ring. */
private fun drawEndDisc(
    canvas: Canvas,
    painter: StoryPainter,
    x: Double,
    y: Double,
    color: Int,
    opacity: Double,
    scale: Double
) {
    if (opacity <= 0) return
    val radius = END_DOT_SIZE / 2 * scale.toFloat()
    painter.fill.color = fade(Color.WHITE, opacity)
    canvas.drawCircle(x.toFloat(), y.toFloat(), radius, painter.fill)
    painter.fill.color = fade(color, opacity)
    val ring = END_DOT_RING * scale.toFloat()
    canvas.drawCircle(x.toFloat(), y.toFloat(), radius - ring, painter.fill)
}

/**
 * The intro's chart card as the onboarding banner shows it, in the stories' units: the same glass,
 * header and chart, the card [layout]'s width wide, with its plot ending where the banner cuts the
 * card, so the tip, where the day's history meets the two dashed paths, stays in view.
 */
internal class IntroCardPreview(
    private val painter: StoryPainter,
    /** A copy over the banner's blue draws its glass opaque, as the glass shows over it. */
    private val backdrop: Int? = null
) {
    private val priceLabel = LocaleController.getString("Price")
    private val price = formatPrice(ENTRY_PRICE)
    private var geometry: Geometry? = null
    private var width = 0f
    private var height = 0f
    private var plotTop = 0f
    private var history: PlotSeries? = null
    private var projections = emptyList<PlotSeries>()

    /**
     * Where the card's drawing stands, in the stories' units: its size, its plot's top, and where
     * the chart's lines run down to in the plot and its area reaches.
     */
    class Geometry(
        val width: Float,
        val height: Float,
        val plotTop: Float,
        val lineTop: Float,
        val lineBottom: Float,
        val areaBottom: Float
    ) {
        fun mixed(other: Geometry, fraction: Float) = Geometry(
            mix(width, other.width, fraction),
            mix(height, other.height, fraction),
            mix(plotTop, other.plotTop, fraction),
            mix(lineTop, other.lineTop, fraction),
            mix(lineBottom, other.lineBottom, fraction),
            mix(areaBottom, other.areaBottom, fraction)
        )

        companion object {
            /** The banner's: the plot under the header, ending 10 over the banner's edge. */
            fun banner(width: Float, height: Float, visibleHeight: Float): Geometry {
                val plotHeight = max(1f, visibleHeight - PREVIEW_PLOT_TOP - PREVIEW_PLOT_BOTTOM)
                return Geometry(width, height, PREVIEW_PLOT_TOP, 0f, plotHeight, plotHeight)
            }

            /** The intro story's card. */
            val story = Geometry(
                GROUP_WIDTH,
                CHART_CARD_HEIGHT,
                PLOT_TOP,
                PLOT_HEADROOM.toFloat(),
                SideChart.bottom.toFloat(),
                SideChart.bottom.toFloat()
            )

            /**
             * The intro story's card [width] x [height] large, for another page's card: the header
             * as it is and the chart filling the rest.
             */
            fun story(width: Float, height: Float): Geometry {
                if (width <= 0f || height <= 0f) return story
                val extra = height - story.height
                return Geometry(
                    width,
                    height,
                    story.plotTop,
                    story.lineTop,
                    max(story.lineTop + 1, story.lineBottom + extra),
                    max(story.lineTop + 1, story.areaBottom + extra)
                )
            }

            private fun mix(from: Float, to: Float, fraction: Float) = from + (to - from) * fraction
        }
    }

    /** The card is [width] x [height]; the banner shows it down to [visibleHeight]. */
    fun layout(width: Float, height: Float, visibleHeight: Float) {
        val current = geometry
        if (current != null && width == current.width && height == current.height &&
            visibleHeight == lastVisibleHeight
        ) {
            return
        }
        lastVisibleHeight = visibleHeight
        layout(Geometry.banner(width, height, visibleHeight))
    }

    private var lastVisibleHeight = 0f

    /** Lays the card out at [geometry]. */
    fun layout(geometry: Geometry) {
        this.geometry = geometry
        width = geometry.width
        height = geometry.height
        plotTop = geometry.plotTop
        val plotWidth = (width - PLOT_RIGHT_INSET).toDouble()
        val lineTop = geometry.lineTop.toDouble()
        val lineHeight = max(1.0, (geometry.lineBottom - geometry.lineTop).toDouble())
        val areaBottom = geometry.areaBottom.toDouble()
        val now = plotWidth * (HISTORY_PRICES.size - 1) /
            (HISTORY_PRICES.size + RISE_PRICES.size - 2)
        val all = HISTORY_PRICES + RISE_PRICES + FALL_PRICES
        val span = all.max() - all.min()
        val low = all.min() - LOW_ROOM * span
        val high = all.max() + HIGH_ROOM * span
        fun line(prices: DoubleArray, from: Double, to: Double) =
            StoryLine(prices, from, lineTop, to - from, lineHeight, low, high)
        history = PlotSeries(
            line(HISTORY_PRICES, 0.0, now),
            StoryColors.tint,
            areaBottom,
            hasArea = true
        )
        projections = listOf(
            PlotSeries(line(RISE_PRICES, now, plotWidth), StoryColors.green, areaBottom, false),
            PlotSeries(line(FALL_PRICES, now, plotWidth), StoryColors.red, areaBottom, false)
        )
    }

    /** Whether the card casts its shadow. */
    var hasShadow = true

    /** [pulses] are the eased progresses of the halo rings running now. */
    fun draw(canvas: Canvas, pulses: List<Double>) {
        val history = history ?: return
        if (hasShadow) {
            painter.drawShadow(
                canvas,
                0f,
                0f,
                width,
                height,
                CARD_RADIUS,
                StoryShadow.CARD,
                isOutside = true
            )
        }
        backdrop?.let {
            painter.fill.shader = null
            painter.fill.color = it
            canvas.drawPath(painter.superellipse(width, height, CARD_RADIUS), painter.fill)
        }
        painter.drawGlass(canvas, 0f, 0f, width, height, CARD_RADIUS)
        canvas.save()
        canvas.clipPath(painter.superellipse(width, height, CARD_RADIUS))
        painter.drawDrawable(
            canvas,
            painter.drawable(MBlockchain.bitcoin.icon),
            painter.mirror(HEADER_PADDING, LOGO_SIZE, width),
            HEADER_PADDING,
            LOGO_SIZE,
            LOGO_SIZE
        )
        val textX = if (painter.isRtl) width - HEADER_TEXT_X else HEADER_TEXT_X
        val align = if (painter.isRtl) Paint.Align.RIGHT else Paint.Align.LEFT
        painter.setText(PRICE_LABEL_SIZE, WFont.Regular, StoryColors.secondaryText)
        painter.drawText(canvas, priceLabel, textX, PRICE_LABEL_TOP, PRICE_LABEL_HEIGHT, align)
        painter.setText(PRICE_SIZE, WFont.Medium, StoryColors.text, isTabular = true)
        painter.drawText(canvas, price, textX, PRICE_TOP, PRICE_HEIGHT, align)
        canvas.translate(0f, plotTop)
        history.draw(canvas, painter)
        for (projection in projections) {
            projection.draw(canvas, painter, isDashed = true)
            val line = projection.line
            drawEndDisc(canvas, painter, line.lastX, line.lastY, projection.color, 1.0, 1.0)
        }
        val tip = history.line
        canvas.save()
        canvas.translate(tip.lastX.toFloat(), tip.lastY.toFloat())
        for (pulse in pulses) drawHalo(canvas, painter, StoryColors.tint, 1.0, pulse)
        canvas.restore()
        drawTipDot(canvas, painter, tip.lastX, tip.lastY, StoryColors.tint, 1.0)
        canvas.restore()
    }
}

/** A page whose group starts with the BTC chart card: logo, `Price` and the price, the plot. */
internal abstract class ChartScene(painter: StoryPainter, shift: Double = 0.0) :
    FuturesStoryScene(painter, shift) {
    protected abstract val prices: StoryTicker
    protected abstract val plotHeight: Float
    private val priceLabel = LocaleController.getString("Price")
    private val levelPath = Path()

    override val surface = CHART_SURFACE
    override val isCardLikeSource = true

    protected abstract fun drawPlot(canvas: Canvas, time: Double)

    /**
     * Draws the chart card, [zoom] times as large about its middle. The zoom is the card's own, inside the morph, so
     * the banner's card turns into the card as large as it shows.
     */
    protected fun drawChartCard(canvas: Canvas, time: Double, zoom: Float = 1f) {
        drawMorphCard(canvas) {
            canvas.scale(zoom, zoom, GROUP_WIDTH / 2, CHART_CARD_HEIGHT / 2)
            drawCard(canvas, time)
        }
    }

    private fun drawCard(canvas: Canvas, time: Double) {
        painter.drawShadow(
            canvas,
            0f,
            0f,
            GROUP_WIDTH,
            CHART_CARD_HEIGHT,
            CARD_RADIUS,
            StoryShadow.CARD,
            isOutside = true
        )
        painter.drawGlass(canvas, 0f, 0f, GROUP_WIDTH, CHART_CARD_HEIGHT, CARD_RADIUS)
        canvas.save()
        canvas.clipPath(painter.superellipse(GROUP_WIDTH, CHART_CARD_HEIGHT, CARD_RADIUS))
        drawCardContent(canvas, time)
        canvas.restore()
    }

    /** What the chart card shows, without the card: the header and the plot. */
    fun drawCardContent(canvas: Canvas, time: Double) {
        val logoLeft = painter.mirror(HEADER_PADDING, LOGO_SIZE, GROUP_WIDTH)
        painter.drawDrawable(
            canvas,
            painter.drawable(MBlockchain.bitcoin.icon),
            logoLeft,
            HEADER_PADDING,
            LOGO_SIZE,
            LOGO_SIZE
        )
        val textX = if (painter.isRtl) GROUP_WIDTH - HEADER_TEXT_X else HEADER_TEXT_X
        val align = if (painter.isRtl) Paint.Align.RIGHT else Paint.Align.LEFT
        painter.setText(PRICE_LABEL_SIZE, WFont.Regular, StoryColors.secondaryText)
        painter.drawText(canvas, priceLabel, textX, PRICE_LABEL_TOP, PRICE_LABEL_HEIGHT, align)
        drawPrice(canvas, time, textX, align)
        canvas.save()
        canvas.translate(0f, PLOT_TOP)
        drawPlot(canvas, time)
        canvas.restore()
    }

    protected open fun drawPrice(canvas: Canvas, time: Double, x: Float, align: Paint.Align) {
        drawPriceText(canvas, prices[time], x, align, 1.0)
    }

    protected fun drawPriceText(
        canvas: Canvas,
        text: String,
        x: Float,
        align: Paint.Align,
        opacity: Double
    ) {
        if (opacity <= 0) return
        painter.setText(PRICE_SIZE, WFont.Medium, fade(StoryColors.text, opacity), isTabular = true)
        painter.drawText(canvas, text, x, PRICE_TOP, PRICE_HEIGHT, align)
    }

    /** Draws what [draw] does, shown from [from] across [width] as the line is drawn. */
    protected fun reveal(canvas: Canvas, from: Float, width: Double, draw: () -> Unit) {
        if (width <= 0) return
        canvas.save()
        canvas.clipRect(from, 0f, from + width.toFloat(), plotHeight)
        draw()
        canvas.restore()
    }

    /** The moving price dot: an 18 disc with a 3 white ring and a soft shadow, and its halo. */
    protected fun drawDot(
        canvas: Canvas,
        x: Double,
        y: Double,
        color: Int,
        opacity: Double,
        scale: Double = 1.0,
        pulse: Double? = null,
        haloSize: Float = HALO_SIZE
    ) = drawTipDot(canvas, painter, x, y, color, opacity, scale, pulse, haloSize)

    /** The entry disc or a projection's end: a 10 disc with a 2.5 white ring. */
    protected fun drawEndDot(
        canvas: Canvas,
        x: Double,
        y: Double,
        color: Int,
        opacity: Double,
        scale: Double
    ) = drawEndDisc(canvas, painter, x, y, color, opacity, scale)

    /** A dashed level across the plot. */
    protected fun drawLevel(canvas: Canvas, y: Double, color: Int) {
        levelPath.reset()
        levelPath.moveTo(0f, y.toFloat())
        levelPath.lineTo(PLOT_WIDTH, y.toFloat())
        painter.stroke.color = color
        painter.stroke.strokeWidth = 1f
        painter.stroke.strokeCap = Paint.Cap.BUTT
        painter.stroke.pathEffect = LEVEL_DASHES
        canvas.drawPath(levelPath, painter.stroke)
        painter.stroke.pathEffect = null
        painter.stroke.strokeCap = Paint.Cap.ROUND
    }

    /** A level's caption, at the plot's right end or 16 from its left, 5 off the line. */
    protected fun drawLevelLabel(
        canvas: Canvas,
        text: String,
        color: Int,
        y: Double,
        isAtRight: Boolean,
        isAbove: Boolean,
        opacity: Double = 1.0
    ) {
        if (opacity <= 0) return
        val top = if (isAbove) {
            y - LEVEL_LABEL_GAP - LEVEL_LABEL_HEIGHT
        } else {
            y + LEVEL_LABEL_GAP
        }
        painter.setText(LEVEL_LABEL_SIZE, WFont.Medium, fade(color, opacity))
        painter.drawText(
            canvas,
            text,
            if (isAtRight) PLOT_WIDTH else LEVEL_LABEL_INSET,
            top.toFloat(),
            LEVEL_LABEL_HEIGHT,
            if (isAtRight) Paint.Align.RIGHT else Paint.Align.LEFT
        )
    }

    /** A Long or Short button as `WButton` draws it: Buy or Sell tint, the side's icon, title. */
    protected fun drawSideButton(
        canvas: Canvas,
        isLong: Boolean,
        left: Float,
        top: Float,
        opacity: Double,
        scale: Double
    ) {
        if (opacity <= 0) return
        val layer = if (opacity < 1) {
            canvas.saveLayerAlpha(
                left - BUTTON_HEIGHT,
                top - BUTTON_HEIGHT,
                left + BUTTON_WIDTH + BUTTON_HEIGHT,
                top + 2 * BUTTON_HEIGHT,
                (opacity * 255).roundToInt()
            )
        } else {
            canvas.save()
        }
        canvas.translate(left + BUTTON_WIDTH / 2, top + BUTTON_HEIGHT / 2)
        canvas.scale(scale.toFloat(), scale.toFloat())
        canvas.translate(-BUTTON_WIDTH / 2, -BUTTON_HEIGHT / 2)
        painter.fill.color = if (isLong) StoryColors.buy else StoryColors.sell
        canvas.drawRoundRect(
            0f,
            0f,
            BUTTON_WIDTH,
            BUTTON_HEIGHT,
            BUTTON_HEIGHT / 2,
            BUTTON_HEIGHT / 2,
            painter.fill
        )
        val title = sideTitle(isLong)
        painter.setText(BUTTON_TEXT_SIZE, WFont.Medium, Color.WHITE)
        val titleWidth = painter.measure(title)
        val start = (BUTTON_WIDTH - BUTTON_ICON - BUTTON_ICON_GAP - titleWidth) / 2
        val iconLeft = painter.mirror(start, BUTTON_ICON, BUTTON_WIDTH)
        val titleStart = start + BUTTON_ICON + BUTTON_ICON_GAP
        val titleLeft = painter.mirror(titleStart, titleWidth, BUTTON_WIDTH)
        painter.drawDrawable(
            canvas,
            sideIcon(isLong),
            iconLeft,
            (BUTTON_HEIGHT - BUTTON_ICON) / 2,
            BUTTON_ICON,
            BUTTON_ICON
        )
        val titleTop = (BUTTON_HEIGHT - BUTTON_LINE_HEIGHT) / 2
        painter.drawText(canvas, title, titleLeft, titleTop, BUTTON_LINE_HEIGHT)
        canvas.restoreToCount(layer)
    }

    protected fun sideIcon(isLong: Boolean) = painter.drawable(
        if (isLong) R.drawable.ic_futures_long else R.drawable.ic_futures_short,
        Color.WHITE
    )

    protected fun sideTitle(isLong: Boolean): String =
        LocaleController.getString(if (isLong) "Long" else "Short")
}

/** Page 1: BTC's day draws in, projections show both ways, Long and Short come in below. */
internal class IntroScene(painter: StoryPainter) : ChartScene(painter) {
    private val history =
        PlotSeries(SideChart.history(), StoryColors.tint, SideChart.bottom, hasArea = true)
    private val projections = listOf(
        Projection(
            PlotSeries(SideChart.rise(), StoryColors.green, SideChart.bottom, hasArea = false)
        ),
        Projection(
            PlotSeries(SideChart.fall(), StoryColors.red, SideChart.bottom, hasArea = false)
        )
    )
    private val historyReveal = StoryMotion(
        key(INTRO_DRAW_START, 0.0, ease = StoryEase.DRAW),
        key(INTRO_DRAW_END, SideChart.now + 2)
    )
    private val tip = StoryTip(history.line, 0.0, SideChart.now, INTRO_DRAW_START, INTRO_DRAW_END)
    private val tipOpacity = StoryMotion(
        key(INTRO_DRAW_START, 0.0, ease = StoryEase.OUT),
        key(INTRO_DRAW_START + 0.15, 1.0)
    )
    private val halo = StoryPulses(listOf(2.35, 3.85, 5.35), 1.2)
    private val buttons = listOf(
        IntroButton(isLong = true, 0f, appearance = INTRO_CHOICE_START, pulse = 4.4),
        IntroButton(
            isLong = false,
            BUTTON_WIDTH + SURFACE_GAP,
            appearance = INTRO_CHOICE_START,
            pulse = 4.55
        )
    )
    private val groupHeight = StoryMotion(
        key(0.0, CHART_CARD_HEIGHT.toDouble()),
        key(2.4, CHART_CARD_HEIGHT.toDouble(), ease = StoryEase.OUT),
        key(2.85, (BUTTON_TOP + BUTTON_HEIGHT).toDouble())
    )

    override val prices =
        makeTicker(HISTORY_PRICES, 6, INTRO_DRAW_START, INTRO_DRAW_END, ::formatPrice)
    override val plotHeight = SIDE_PLOT_HEIGHT
    override val finalHeight = (BUTTON_TOP + BUTTON_HEIGHT).toDouble()

    private class Projection(val series: PlotSeries) {
        val reveal = StoryMotion(
            key(INTRO_CHOICE_START, 0.0, ease = StoryEase.OUT),
            key(INTRO_CHOICE_START + INTRO_PROJECTION_DRAW, PLOT_WIDTH + 4 - SideChart.now)
        )

        // The end dot's opacity and scale
        val end = StoryMotion(
            key(INTRO_CHOICE_START, 0.0, 0.0, ease = StoryEase.OUT),
            key(INTRO_CHOICE_START + INTRO_END_DOT_GROWTH, 1.0, 1.0)
        )
    }

    private class IntroButton(
        val isLong: Boolean,
        val left: Float,
        appearance: Double,
        pulse: Double
    ) {
        val motion = StoryMotion(
            key(appearance, 0.0, 12.0, 0.94, ease = StoryEase.SPRING),
            key(appearance + 0.5, 1.0, 0.0, 1.0),
            key(pulse, 1.0, 0.0, 1.0, ease = StoryEase.IN_OUT),
            key(pulse + 0.3, 1.0, 0.0, 1.05, ease = StoryEase.IN_OUT),
            key(pulse + 0.6, 1.0, 0.0, 1.0)
        )
    }

    override fun height(time: Double) = groupHeight[time]

    override fun draw(canvas: Canvas, time: Double, dim: Double) {
        drawChartCard(canvas, time)
        for (button in buttons) {
            drawSideButton(
                canvas,
                button.isLong,
                painter.mirror(button.left, BUTTON_WIDTH, GROUP_WIDTH),
                BUTTON_TOP + button.motion.value(time, 1).toFloat(),
                button.motion.value(time, 0),
                button.motion.value(time, 2)
            )
        }
    }

    override fun drawPlot(canvas: Canvas, time: Double) {
        reveal(canvas, 0f, historyReveal[time]) { history.draw(canvas, painter) }
        for (projection in projections) drawProjection(canvas, projection, time)
        drawDot(
            canvas,
            tip.x(time),
            tip.y(time),
            StoryColors.tint,
            tipOpacity[time],
            pulse = halo.progress(time)
        )
    }

    /** Both projections as the page ends them, at [opacity], in the plot's units. */
    fun drawProjections(canvas: Canvas, opacity: Double) {
        painter.drawFaded(canvas, opacity) {
            for (projection in projections) drawProjection(canvas, projection, finalTime)
        }
    }

    private fun drawProjection(canvas: Canvas, projection: Projection, time: Double) {
        val revealed = projection.reveal[time]
        reveal(canvas, SideChart.now.toFloat(), revealed) {
            projection.series.draw(canvas, painter, isDashed = true)
        }
        // The end dot rides on the drawing head and arrives with the line
        val line = projection.series.line
        val headX = min(SideChart.now + revealed, line.lastX)
        drawEndDot(
            canvas,
            headX,
            line.yAt(headX),
            projection.series.color,
            projection.end.value(time, 0),
            projection.end.value(time, 1)
        )
    }
}

/**
 * Page 2: the Long button is pressed and turns into the white `Long $0.00` chip over the card's
 * bottom edge (Material container transform), then the price rises. Page 3: the same card with the
 * `Short $0.00` chip from the start, then the price falls.
 */
internal class SideScene(painter: StoryPainter, private val isLong: Boolean) :
    ChartScene(painter) {
    // Short starts with its chip in place, so its run comes a second earlier than Long's
    private val drawStart = if (isLong) SIDE_DRAW_START else SIDE_DRAW_START - SHORT_LEAD
    private val drawEnd = if (isLong) SIDE_DRAW_END else SIDE_DRAW_END - SHORT_LEAD

    private val history =
        PlotSeries(SideChart.history(), StoryColors.tint, SideChart.bottom, hasArea = true)
    private val lineColor = if (isLong) StoryColors.green else StoryColors.red
    private val continuation = PlotSeries(
        if (isLong) SideChart.rise() else SideChart.fall(),
        lineColor,
        SideChart.bottom,
        hasArea = true
    )
    private val entryLabel = LocaleController.getString("\$perps_chart_entry")

    // Long's setup, before its run: the press, the chip, the entry and the dimmed history
    private val historyOpacity =
        StoryMotion(key(1.35, 1.0, ease = StoryEase.OUT), key(1.85, HISTORY_DIM))
    private val entryReveal =
        StoryMotion(key(1.35, 0.0, ease = StoryEase.OUT), key(1.95, PLOT_WIDTH.toDouble()))
    private val entryLabelOpacity =
        StoryMotion(key(1.5, 0.0, ease = StoryEase.OUT), key(1.85, 1.0))
    private val nowDotOpacity = StoryMotion(key(1.6, 1.0), key(1.65, 0.0))
    private val nowHalo = StoryPulses(listOf(0.6), 1.2)
    private val entryDot =
        StoryMotion(key(1.6, 0.0, 0.2, ease = StoryEase.SPRING), key(2.0, 1.0, 1.0))
    private val otherButton = StoryMotion(
        key(1.2, 1.0, 0.0, 1.0, ease = StoryEase.EMPHASIZED),
        key(1.45, 0.0, OTHER_BUTTON_SLIDE, OTHER_BUTTON_SCALE)
    )
    private val press = StoryMotion(
        key(1.0, 1.0, 0.0, ease = StoryEase.OUT),
        key(1.12, PRESS_SCALE, 1.0),
        key(1.36, PRESS_SCALE, 1.0, ease = StoryEase.OUT),
        key(1.6, 1.0, 0.0)
    )

    // The amount comes in with the chip and its dark title
    private val morph = StoryMotion(key(1.2, 0.0, ease = StoryEase.EMPHASIZED), key(1.8, 1.0))
    private val groupHeight = StoryMotion(
        key(0.0, (BUTTON_TOP + BUTTON_HEIGHT).toDouble()),
        key(1.2, (BUTTON_TOP + BUTTON_HEIGHT).toDouble(), ease = StoryEase.EMPHASIZED),
        key(1.8, (CHART_CARD_HEIGHT + PILL_HEIGHT / 2).toDouble())
    )

    // The run: the line, its dot and the tickers
    private val continuationReveal = StoryMotion(
        key(drawStart, 0.0, ease = StoryEase.DRAW),
        key(drawEnd, PLOT_WIDTH + 1 + JOIN_OVERLAP - SideChart.now)
    )
    private val tip = StoryTip(
        continuation.line,
        SideChart.now,
        PLOT_WIDTH.toDouble(),
        drawStart,
        drawEnd
    )
    private val tipAppearance = StoryMotion(
        key(drawStart, 0.0, 0.2, ease = StoryEase.OUT),
        key(drawStart + 0.2, 1.0, 1.0)
    )
    private val tipHalo = StoryPulses(listOf(drawEnd + 0.05, drawEnd + 1.4), 1.2)
    private val profits = makeTicker(
        if (isLong) RISE_PRICES else FALL_PRICES,
        3,
        drawStart,
        drawEnd
    ) { formatProfit(it, isLong) }

    // The intro's projections, fading out while Long continues from the intro
    private var handOffIntro: IntroScene? = null
    private var handOffOpacity = 0.0

    // Seconds into Short's hand-off from Long, which it draws over
    private var turnTime: Double? = null
    private var turnFrom: SideScene? = null

    private val title = sideTitle(isLong)
    private val disc =
        if (isLong) GradientDrawables.greenDrawable else GradientDrawables.redDrawable
    private val titleWidth: Float
    private val profitWidths: List<Float>
    private val box: StoryMotion
    private val amountSlot: StoryMotion
    private val pillRect = RectF()
    private val pillPath = Path()

    override val prices = makeTicker(
        if (isLong) RISE_PRICES else FALL_PRICES,
        3,
        drawStart,
        drawEnd,
        ::formatPrice
    )
    override val plotHeight = SIDE_PLOT_HEIGHT
    override val finalHeight = (CHART_CARD_HEIGHT + PILL_HEIGHT / 2).toDouble()

    init {
        painter.setText(BUTTON_TEXT_SIZE, WFont.Medium, Color.WHITE)
        titleWidth = painter.measure(title)
        painter.setText(BUTTON_TEXT_SIZE, WFont.Regular, Color.WHITE, isTabular = true)
        profitWidths = profits.values.map { painter.measure(it) }
        val compact = PILL_PADDING + PILL_DISC + PILL_DISC_GAP + titleWidth + PILL_END_PADDING
        val gap = PILL_AMOUNT_GAP.toDouble()
        val boxKeys = mutableListOf<StoryKey>()
        val slotKeys = mutableListOf<StoryKey>()
        if (isLong) {
            // The pressed button turns straight into the chip with its amount
            val slot = buttonSlot(isLong = true).toDouble()
            val top = BUTTON_TOP.toDouble()
            val buttonWidth = BUTTON_WIDTH.toDouble()
            val buttonHeight = BUTTON_HEIGHT.toDouble()
            boxKeys += key(0.0, slot, top, buttonWidth, buttonHeight, 0.0)
            boxKeys +=
                key(1.2, slot, top, buttonWidth, buttonHeight, 0.0, ease = StoryEase.EMPHASIZED)
            slotKeys += key(1.2, 0.0, 0.0, ease = StoryEase.EMPHASIZED)
        }
        val start = if (isLong) 1.8 else 0.0
        boxKeys += pillKey(start, compact + PILL_AMOUNT_GAP + profitWidths[0])
        slotKeys += key(start, profitWidths[0].toDouble(), gap)
        // The chip widens before a longer amount shows, so the amount never clips
        var width = profitWidths[0]
        for (i in 1 until profits.values.size) {
            if (profits.values[i].length == profits.values[i - 1].length) continue
            val moment = profits.times[i - 1]
            val widening = moment - WIDEN_DURATION
            boxKeys.add(pillKey(widening, compact + PILL_AMOUNT_GAP + width, StoryEase.SHARED_OUT))
            slotKeys.add(key(widening, width.toDouble(), gap, ease = StoryEase.SHARED_OUT))
            width = profitWidths[i]
            boxKeys.add(pillKey(moment, compact + PILL_AMOUNT_GAP + width))
            slotKeys.add(key(moment, width.toDouble(), gap))
        }
        box = StoryMotion(*boxKeys.toTypedArray())
        amountSlot = StoryMotion(*slotKeys.toTypedArray())
    }

    private fun pillKey(time: Double, width: Float, ease: StoryEase = StoryEase.LINEAR) = key(
        time,
        ((GROUP_WIDTH - width) / 2).toDouble(),
        PILL_TOP.toDouble(),
        width.toDouble(),
        PILL_HEIGHT.toDouble(),
        1.0,
        ease = ease
    )

    /** The moment Long's setup shows: Short has none of its own and starts from Long's end. */
    private fun setupTime(time: Double) = if (isLong) time else SETUP_SETTLED

    override fun height(time: Double) = groupHeight[setupTime(time)]

    private fun buttonSlot(isLong: Boolean) = painter.mirror(
        if (isLong) 0f else BUTTON_WIDTH + SURFACE_GAP,
        BUTTON_WIDTH,
        GROUP_WIDTH
    )

    override fun drawHandOff(canvas: Canvas, pageTime: Double, previous: FuturesStoryScene) {
        if (isLong && previous is IntroScene) {
            handOffIntro = previous
            handOffOpacity = 1 - StoryEase.SHARED_OUT.ease(pageTime / PROJECTIONS_FADE)
            drawCentered(canvas, toOwnTime(pageTime))
            handOffIntro = null
            return
        }
        if (!isLong && previous is SideScene) {
            // Long's rise fades out and its chip turns into this one in place; nothing runs back
            turnTime = pageTime
            turnFrom = previous
            drawCentered(canvas, toOwnTime(pageTime))
            turnTime = null
            turnFrom = null
            return
        }
        super.drawHandOff(canvas, pageTime, previous)
    }

    override fun draw(canvas: Canvas, time: Double, dim: Double) {
        drawChartCard(canvas, time)
        val setup = setupTime(time)
        val otherSlot = buttonSlot(!isLong)
        // The other button slides out toward its screen edge
        val direction = if (otherSlot > 0) 1 else -1
        canvas.save()
        canvas.translate((otherButton.value(setup, 1) * direction).toFloat(), 0f)
        drawSideButton(
            canvas,
            !isLong,
            otherSlot,
            BUTTON_TOP,
            otherButton[setup],
            otherButton.value(setup, 2)
        )
        canvas.restore()
        // The chip stands on the card and goes along with it
        drawMorphCard(canvas) { drawPill(canvas, time) }
    }

    // How far the chip has turned from Long's into Short's, as Short starts
    private fun chipTurn(time: Double) =
        StoryEase.IN_OUT.ease((time - CHIP_TURN) / (HAND_OFF - CHIP_TURN))

    override fun drawPrice(canvas: Canvas, time: Double, x: Float, align: Paint.Align) {
        val from = turnFrom
        val turnTime = turnTime
        if (from == null || turnTime == null) {
            super.drawPrice(canvas, time, x, align)
            return
        }
        drawPriceText(canvas, from.prices[from.finalTime], x, align, oldAmountOpacity(turnTime))
        drawPriceText(canvas, prices[time], x, align, newAmountOpacity(turnTime))
    }

    private fun oldAmountOpacity(time: Double) = 1 - (time / OLD_AMOUNT_OUT).coerceIn(0.0, 1.0)

    private fun newAmountOpacity(time: Double) =
        ((time - NEW_AMOUNT_IN) / (AMOUNTS_CROSSED - NEW_AMOUNT_IN)).coerceIn(0.0, 1.0)

    /** The run as it ended: the line, the area under it and its dot, at [opacity]. */
    private fun drawRise(canvas: Canvas, opacity: Double) {
        if (opacity <= 0) return
        painter.drawFaded(canvas, opacity) {
            reveal(canvas, SideChart.now.toFloat() - JOIN_OVERLAP, continuationReveal[finalTime]) {
                continuation.draw(canvas, painter)
            }
            drawDot(canvas, tip.x(finalTime), tip.y(finalTime), lineColor, 1.0)
        }
    }

    override fun drawPlot(canvas: Canvas, time: Double) {
        val setup = setupTime(time)
        val turnTime = turnTime
        val from = turnFrom
        val turn = turnTime?.let(::chipTurn)
        painter.drawFaded(canvas, historyOpacity[setup]) { history.draw(canvas, painter) }
        val entryY = history.line.lastY
        reveal(canvas, 0f, entryReveal[setup]) {
            drawLevel(canvas, entryY, StoryColors.secondaryText)
        }
        // The caption sits over the entry, on Long and Short alike
        drawEntryLabel(canvas, entryY, entryLabelOpacity[setup])
        val now = SideChart.now.toFloat()
        reveal(canvas, now - JOIN_OVERLAP, continuationReveal[time]) {
            continuation.draw(canvas, painter)
        }
        if (from != null && turnTime != null) {
            from.drawRise(canvas, 1 - StoryEase.SHARED_OUT.ease(turnTime / RISE_FADE))
        }
        handOffIntro?.drawProjections(canvas, handOffOpacity)
        val nowX = history.line.lastX
        drawDot(
            canvas,
            nowX,
            entryY,
            StoryColors.tint,
            nowDotOpacity[setup],
            pulse = nowHalo.progress(setup)
        )
        val entryColor = if (turn != null && from != null) {
            mix(from.lineColor, lineColor, turn)
        } else {
            lineColor
        }
        drawEndDot(
            canvas,
            nowX,
            entryY,
            entryColor,
            entryDot.value(setup, 0),
            entryDot.value(setup, 1)
        )
        drawDot(
            canvas,
            tip.x(time),
            tip.y(time),
            lineColor,
            tipAppearance.value(time, 0),
            tipAppearance.value(time, 1),
            tipHalo.progress(time)
        )
    }

    private fun drawEntryLabel(canvas: Canvas, y: Double, opacity: Double) {
        drawLevelLabel(
            canvas,
            entryLabel,
            StoryColors.secondaryText,
            y,
            isAtRight = true,
            isAbove = true,
            opacity = opacity
        )
    }

    /**
     * The pressed button turning into the P&L chip, which hangs on the card's bottom edge; as
     * Short starts, Long's chip turning into Short's.
     */
    fun drawPill(canvas: Canvas, time: Double) {
        val setup = setupTime(time)
        val turnTime = turnTime
        val from = turnFrom?.takeIf { turnTime != null }
        val turn = turnTime?.let(::chipTurn) ?: 1.0
        val top = box.value(time, 1).toFloat()
        val height = box.value(time, 3).toFloat()
        var width = box.value(time, 2).toFloat()
        var left = box.value(time, 0).toFloat()
        var faceWidth = titleWidth
        var slotWidth = amountSlot.value(time, 0).toFloat()
        val slotGap = amountSlot.value(time, 1).toFloat()
        if (from != null && turnTime != null) {
            // The width follows the amounts as they cross, then the titles
            val amounts = StoryEase.IN_OUT.ease(turnTime / AMOUNTS_CROSSED).toFloat()
            val fromSlot = from.amountSlot.value(from.finalTime, 0).toFloat()
            slotWidth = fromSlot + (slotWidth - fromSlot) * amounts
            faceWidth = from.titleWidth + (titleWidth - from.titleWidth) * turn.toFloat()
            width = PILL_PADDING + PILL_DISC + PILL_DISC_GAP + faceWidth + PILL_END_PADDING +
                slotGap + slotWidth
            left = (GROUP_WIDTH - width) / 2
        }
        pillRect.set(left, top, left + width, top + height)
        val progress = morph[setup]
        painter.drawCapsuleShadow(canvas, pillRect, StoryShadow.CHIP, progress)
        val tint = if (isLong) StoryColors.buy else StoryColors.sell
        painter.fill.color = mix(tint, StoryColors.background, box.value(time, 4))
        val radius = height / 2
        canvas.drawRoundRect(pillRect, radius, radius, painter.fill)

        canvas.save()
        pillPath.reset()
        pillPath.addRoundRect(pillRect, radius, radius, Path.Direction.CW)
        canvas.clipPath(pillPath)
        val squeeze = press[setup].toFloat()
        canvas.scale(squeeze, squeeze, pillRect.centerX(), pillRect.centerY())
        val overlay = press.value(setup, 1)
        if (overlay > 0) {
            painter.fill.color = fade(PRESS_OVERLAY, overlay)
            canvas.drawRect(pillRect, painter.fill)
        }
        // Laid out as the button lays out its icon and title, then as the chip does
        val discGap = BUTTON_ICON_GAP + (PILL_DISC_GAP - BUTTON_ICON_GAP) * progress.toFloat()
        val contentShift = PILL_CONTENT_SHIFT * progress.toFloat()
        val contentWidth = PILL_DISC + discGap + faceWidth + slotGap + slotWidth
        val start = (width - contentShift - contentWidth) / 2
        val face = PillFace(left, width, start, discGap, pillRect.centerY(), progress)
        drawFace(canvas, face, turn)
        from?.drawFace(canvas, face, 1 - turn)

        // The amount comes in whole with the title's switch to dark, as the chip makes room for it
        if (slotWidth > 0 && progress > 0) {
            val slotLeft = left + painter.mirror(
                start + PILL_DISC + discGap + faceWidth + slotGap,
                slotWidth,
                width
            )
            val amountTop = face.centerY - BUTTON_LINE_HEIGHT / 2
            if (from != null && turnTime != null) {
                val old = from.profits[from.finalTime]
                from.drawAmount(
                    canvas,
                    old,
                    slotLeft,
                    slotWidth,
                    amountTop,
                    oldAmountOpacity(turnTime)
                )
                drawAmount(
                    canvas,
                    profits[time],
                    slotLeft,
                    slotWidth,
                    amountTop,
                    newAmountOpacity(turnTime)
                )
            } else {
                drawAmount(canvas, profits[time], slotLeft, slotWidth, amountTop, progress)
            }
        }
        canvas.restore()
    }

    // An amount of this side's P&L, gray at zero, at the start of its slot
    private fun drawAmount(
        canvas: Canvas,
        amount: String,
        slotLeft: Float,
        slotWidth: Float,
        top: Float,
        opacity: Double
    ) {
        if (opacity <= 0) return
        val color = when {
            amount == profits.values[0] -> StoryColors.secondaryText
            isLoss(amount) -> StoryColors.red
            else -> StoryColors.green
        }
        painter.setText(BUTTON_TEXT_SIZE, WFont.Regular, fade(color, opacity), isTabular = true)
        val left = if (painter.isRtl) slotLeft + slotWidth - painter.measure(amount) else slotLeft
        painter.drawText(canvas, amount, left, top, BUTTON_LINE_HEIGHT)
    }

    /** Where the chip's disc, arrow and title go, whichever side's they are. */
    private class PillFace(
        val left: Float,
        val width: Float,
        val start: Float,
        val discGap: Float,
        val centerY: Float,
        val progress: Double
    )

    /** This side's disc, arrow and title in [face], at [opacity]. */
    private fun drawFace(canvas: Canvas, face: PillFace, opacity: Double) {
        if (opacity <= 0) return
        val centerY = face.centerY
        val discLeft = face.left + painter.mirror(face.start, PILL_DISC, face.width)
        val discScale = face.progress.toFloat()
        painter.drawFaded(canvas, opacity) {
            if (discScale > 0) {
                canvas.save()
                canvas.scale(discScale, discScale, discLeft + PILL_DISC / 2, centerY)
                painter.drawDrawable(
                    canvas,
                    disc,
                    discLeft,
                    centerY - PILL_DISC / 2,
                    PILL_DISC,
                    PILL_DISC
                )
                canvas.restore()
            }
            val iconScale = (1 - (1 - PILL_ICON_SCALE) * face.progress).toFloat()
            canvas.save()
            canvas.scale(iconScale, iconScale, discLeft + PILL_DISC / 2, centerY)
            val icon = sideIcon(isLong)
            painter.drawDrawable(
                canvas,
                icon,
                discLeft,
                centerY - PILL_DISC / 2,
                PILL_DISC,
                PILL_DISC
            )
            canvas.restore()
        }
        val titleStart = face.start + PILL_DISC + face.discGap
        val titleLeft = face.left + painter.mirror(titleStart, titleWidth, face.width)
        val titleColor = mix(Color.WHITE, StoryColors.text, face.progress)
        painter.setText(BUTTON_TEXT_SIZE, WFont.Medium, fade(titleColor, opacity))
        painter.drawText(
            canvas,
            title,
            titleLeft,
            centerY - BUTTON_LINE_HEIGHT / 2,
            BUTTON_LINE_HEIGHT
        )
    }
}

/**
 * Page 5: the price slides to the liquidation line, then, as GTA's "wasted" screen, the page goes
 * gray and darker, the card slowly zooms in and `liquidated` lands over it.
 */
internal class LiquidationScene(painter: StoryPainter, shift: Double) :
    ChartScene(painter, shift) {
    // The card turns gray and darker at the page's end, unlike the banner's, which turns into it
    override val isCardLikeSource = false
    private val history: PlotSeries
    private val slide: PlotSeries
    private val liquidationY: Double
    private val entryLabel = LocaleController.getString("\$perps_chart_entry")
    private val liquidationLabel = LocaleController.getString("Liquidation")
    private val slideReveal: StoryMotion
    private val tip: StoryTip
    private val tipOpacity = StoryMotion(
        key(LIQUIDATION_DRAW_START - 0.15, 0.0, ease = StoryEase.OUT),
        key(LIQUIDATION_DRAW_START, 1.0)
    )
    private val halo = StoryPulses(listOf(LIQUIDATION_DRAW_END), 0.45)
    private val word = painter.drawable(liquidatedArt())
    private val fromRect = RectF()
    private val toRect = RectF()

    override val prices = makeTicker(
        LIQUIDATION_PRICES,
        3,
        LIQUIDATION_DRAW_START,
        LIQUIDATION_DRAW_END,
        ::formatPrice
    )
    override val plotHeight = LIQUIDATION_PLOT_HEIGHT
    override val finalHeight = CHART_CARD_HEIGHT.toDouble()

    init {
        // Every third price of the day, ending at the entry
        val slideSteps = LIQUIDATION_PRICES.size - 1
        val preSize = (PRE_ENTRY_SHARE * slideSteps / (1 - PRE_ENTRY_SHARE)).roundToInt() + 1
        val every3 = HISTORY_PRICES.filterIndexed { index, _ -> index % 3 == 0 }.takeLast(preSize)
        val pre = DoubleArray(every3.size) { every3[it] * ENTRY_PRICE / every3.last() }
        val bottom = LIQUIDATION_PLOT_HEIGHT - PLOT_BOTTOM_INSET
        val entryX = PLOT_WIDTH.toDouble() * (pre.size - 1) / (pre.size - 1 + slideSteps)
        val low = LIQUIDATION_LOW
        val high = maxOf(pre.max(), LIQUIDATION_PRICES.max()).let {
            it + LIQUIDATION_HIGH_ROOM * (it - low)
        }
        val height = bottom - PLOT_HEADROOM
        history = PlotSeries(
            StoryLine(pre, 0.0, PLOT_HEADROOM, entryX, height, low, high),
            StoryColors.tint,
            bottom,
            hasArea = false
        )
        slide = PlotSeries(
            StoryLine(
                LIQUIDATION_PRICES,
                entryX,
                PLOT_HEADROOM,
                PLOT_WIDTH - entryX,
                height,
                low,
                high
            ),
            StoryColors.red,
            bottom,
            hasArea = true
        )
        liquidationY = PLOT_HEADROOM + height * (1 - (LIQUIDATION_PRICE - low) / (high - low))
        slideReveal = StoryMotion(
            key(LIQUIDATION_DRAW_START, 0.0, ease = StoryEase.DRAW),
            key(LIQUIDATION_DRAW_END, PLOT_WIDTH + 1 + JOIN_OVERLAP - entryX)
        )
        tip = StoryTip(
            slide.line,
            entryX,
            PLOT_WIDTH.toDouble(),
            LIQUIDATION_DRAW_START,
            LIQUIDATION_DRAW_END
        )
    }

    override fun dimming(time: Double) = DIM[time]

    fun zoom(time: Double) = ZOOM[time].toFloat()

    /** Comes in from the leverage sheet, which turns into the chart card. */
    override fun drawHandOff(canvas: Canvas, pageTime: Double, previous: FuturesStoryScene) {
        val leverage = previous as? FuturesStoryLeverageScene
        if (leverage == null) {
            super.drawHandOff(canvas, pageTime, previous)
            return
        }
        val time = toOwnTime(pageTime)
        leverage.findSurfaceRect(leverage.finalTime, leverage.surface, fromRect)
        findSurfaceRect(time, surface, toRect)
        drawPanelMorph(
            canvas,
            pageTime,
            leverage.surface,
            fromRect,
            surface,
            toRect,
            { leverage.drawContent(it, leverage.finalTime) },
            { drawCardContent(it, time) }
        )
    }

    // How large the card last showed, which the banner's card turns into as it shows
    private var shownZoom = 1f

    override fun findCard(out: RectF): Boolean {
        if (!super.findCard(out)) return false
        val centerX = GROUP_WIDTH / 2
        val centerY = CHART_CARD_HEIGHT / 2
        out.set(
            centerX + (out.left - centerX) * shownZoom,
            centerY + (out.top - centerY) * shownZoom,
            centerX + (out.right - centerX) * shownZoom,
            centerY + (out.bottom - centerY) * shownZoom
        )
        return true
    }

    override fun draw(canvas: Canvas, time: Double, dim: Double) {
        val zoom = zoom(time)
        shownZoom = zoom
        canvas.save()
        val layer = if (dim > 0) {
            canvas.saveLayer(
                -CHART_CARD_HEIGHT,
                -CHART_CARD_HEIGHT,
                GROUP_WIDTH + CHART_CARD_HEIGHT,
                2 * CHART_CARD_HEIGHT,
                painter.dimPaint(dim)
            )
        } else {
            canvas.save()
        }
        drawChartCard(canvas, time, zoom)
        canvas.restoreToCount(layer)
        canvas.restore()
    }

    override fun drawPlot(canvas: Canvas, time: Double) {
        painter.drawFaded(canvas, HISTORY_DIM) { history.draw(canvas, painter) }
        val entryY = history.line.lastY
        drawLevel(canvas, entryY, StoryColors.secondaryText)
        drawLevel(canvas, liquidationY, StoryColors.red)
        val entryX = history.line.lastX.toFloat()
        reveal(canvas, entryX - JOIN_OVERLAP, slideReveal[time]) { slide.draw(canvas, painter) }
        drawLevelLabel(
            canvas,
            entryLabel,
            StoryColors.secondaryText,
            entryY,
            isAtRight = true,
            isAbove = true
        )
        drawLevelLabel(
            canvas,
            liquidationLabel,
            StoryColors.red,
            liquidationY,
            isAtRight = false,
            isAbove = true
        )
        drawEndDot(canvas, history.line.lastX, entryY, StoryColors.red, 1.0, 1.0)
        drawDot(
            canvas,
            tip.x(time),
            tip.y(time),
            StoryColors.red,
            tipOpacity[time],
            pulse = halo.progress(time),
            haloSize = LIQUIDATION_HALO_SIZE
        )
    }

    override fun drawOverlay(canvas: Canvas, time: Double) {
        drawWord(canvas, WORD[time], WORD.value(time, 1).toFloat())
    }

    /** `liquidated`, around the stage's center. */
    fun drawWord(canvas: Canvas, opacity: Double, scale: Float) {
        if (opacity <= 0) return
        val density = painter.density
        val width = word.intrinsicWidth / density * WORD_SCALE
        val height = word.intrinsicHeight / density * WORD_SCALE
        canvas.save()
        canvas.scale(scale, scale)
        painter.drawDrawable(canvas, word, -width / 2, -height / 2, width, height, opacity)
        canvas.restore()
    }

    private companion object {
        const val LIQUIDATION_LOW = 77000.0
        const val LIQUIDATION_HALO_SIZE = 22f

        /** Gray from 0.1 s after the touch to the end. */
        val DIM = StoryMotion(key(4.6, 0.0, ease = StoryEase.OUT), key(5.4, 1.0))
        val ZOOM = StoryMotion(key(4.6, 1.0, ease = StoryEase.OUT), key(7.1, 1.04))
        val WORD = StoryMotion(key(5.05, 0.0, 1.3, ease = StoryEase.OUT), key(5.55, 1.0, 1.0))

        /** The word as GTA writes "wasted", drawn per app language; English where none is. */
        fun liquidatedArt() = when (LocaleController.activeLanguage) {
            WLanguage.ARABIC -> FuturesR.drawable.ic_futures_liquidated_ar
            WLanguage.CHINESE_SIMPLIFIED -> FuturesR.drawable.ic_futures_liquidated_zh_hans
            WLanguage.CHINESE_TRADITIONAL -> FuturesR.drawable.ic_futures_liquidated_zh_hant
            WLanguage.ENGLISH -> FuturesR.drawable.ic_futures_liquidated_en
            WLanguage.GERMAN -> FuturesR.drawable.ic_futures_liquidated_de
            WLanguage.ITALIAN -> FuturesR.drawable.ic_futures_liquidated_it
            WLanguage.PERSIAN -> FuturesR.drawable.ic_futures_liquidated_fa
            WLanguage.POLISH -> FuturesR.drawable.ic_futures_liquidated_pl
            WLanguage.RUSSIAN -> FuturesR.drawable.ic_futures_liquidated_ru
            WLanguage.SPANISH -> FuturesR.drawable.ic_futures_liquidated_es
            WLanguage.THAI -> FuturesR.drawable.ic_futures_liquidated_th
            WLanguage.TURKISH -> FuturesR.drawable.ic_futures_liquidated_tr
            WLanguage.UKRAINIAN -> FuturesR.drawable.ic_futures_liquidated_uk
        }
    }
}
