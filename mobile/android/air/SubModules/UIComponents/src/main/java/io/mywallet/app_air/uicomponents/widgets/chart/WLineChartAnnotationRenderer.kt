package io.mywallet.app_air.uicomponents.widgets.chart

import android.animation.ValueAnimator
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PointF
import android.graphics.Rect
import android.graphics.RectF
import com.github.mikephil.charting.components.YAxis
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.utils.AnimUtils
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

internal class WLineChartAnnotationRenderer(private val chart: WLineChartView) {
    private enum class PinnedDirection { UP, DOWN }

    private class PlacedLevel(
        val level: WLineChartAnnotations.Level,
        val lineY: Float?,
        val labelY: Float,
        val pinnedDirection: PinnedDirection?
    )

    /**
     * Markers too close to stand apart, the oldest first, at the place of the middle one. A lone
     * marker is a cluster of its own. [places] are those of the markers.
     */
    private class Cluster(
        val markers: List<WLineChartAnnotations.Marker>,
        private val places: List<PointF>
    ) {
        val isLone = markers.size == 1

        /** The place of a marker is on the line, which a place between two markers can miss */
        val middle = markers[markers.size / 2]
        val x = places[places.size / 2].x
        val y = places[places.size / 2].y
        val start = places.first().x
        val end = places.last().x

        /** The number in a cluster, which a lone marker has not */
        val count = when {
            isLone -> null
            markers.size > MAX_CLUSTER_COUNT -> "$MAX_CLUSTER_COUNT+"
            else -> markers.size.toString()
        }

        fun with(marker: WLineChartAnnotations.Marker, place: PointF) =
            Cluster(markers + marker, places + place)
    }

    /** A lone marker is a dot, and a cluster is a larger one with the number of its markers */
    private val dotSize = 8f.dp
    private val clusterSize = 18f.dp
    private val clusterPadding = 4f.dp
    private val ringWidth = 2f.dp
    private val markerHitRadius = 10f.dp
    private val bubbleSpacing = 8f.dp
    private val bubbleInset = 8f.dp
    val markerOuterRadius = clusterSize / 2 * (1 + CLUSTER_GROWTH) + ringWidth
    private val labelHeight = 16f.dp
    private val labelSpacing = 18f.dp
    private val labelInset = 16f.dp
    private val labelPadding = 6f.dp
    private val chevronWidth = 6f.dp
    private val chevronHeight = 3.5f.dp
    private val chevronSpacing = 3f.dp

    private val levelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1f.dp
        pathEffect = DashPathEffect(floatArrayOf(4f.dp, 4f.dp), 0f)
    }
    private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        textSize = 11f.dp
        typeface = WFont.Medium.typeface
    }
    private val countPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        typeface = WFont.Bold.typeface
        textAlign = Paint.Align.CENTER
        color = Color.WHITE
    }
    private val chevronPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 1.5f.dp
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val bubble = WChartBubble(
        radius = 16f.dp,
        sidePadding = 14f.dp,
        topPadding = 12f.dp,
        bottomPadding = 15f.dp,
        noteTextSize = 11f.dp,
        noteLineHeight = 16f.dp,
        rowSpacing = 4f.dp,
        valueFont = WFont.Medium
    )
    private val levelPath = Path()
    private val chevronPath = Path()
    private val labelRect = RectF()
    private val markerRect = RectF()
    private val bubbleBounds = RectF()
    private val textBounds = Rect()
    private val point = FloatArray(2)

    private var titledPeriod: Pair<Long, Long>? = null
    private var periodTitle = ""
    private var grownMarker: WLineChartAnnotations.Marker? = null

    /** Where the growth of each cluster not at rest starts and ends, by its middle marker */
    private var growths = emptyMap<WLineChartAnnotations.Marker, Pair<Float, Float>>()
    private var growthProgress = 1f
    private val growthAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = GROWTH_DURATION
        addUpdateListener {
            growthProgress = it.animatedValue as Float
            chart.invalidate()
        }
    }

    fun drawLevelLines(canvas: Canvas, annotations: WLineChartAnnotations) {
        val content = chart.viewPortHandler.contentRect
        for (placed in placeLevels(annotations.levels)) {
            val lineY = placed.lineY ?: continue
            levelPaint.color = placed.level.color.color
            levelPath.rewind()
            levelPath.moveTo(content.left, lineY)
            levelPath.lineTo(content.right, lineY)
            canvas.drawPath(levelPath, levelPaint)
        }
    }

    fun drawLabelsAndMarkers(canvas: Canvas, annotations: WLineChartAnnotations) {
        for (placed in placeLevels(annotations.levels)) drawLabel(canvas, placed)
        val highlightedX = chart.highlighted?.firstOrNull()?.x?.takeIf {
            chart.isDrawMarkersEnabled
        }
        val clusters = placeClusters(annotations.markers)
        val selected = highlightedX?.let { findClusterNear(clusters, it) }
        grow(selected?.middle)
        drawMarkers(canvas, clusters, selected)
        if (selected != null) drawDetails(canvas, selected)
    }

    private fun placeClusters(markers: List<WLineChartAnnotations.Marker>): List<Cluster> {
        val data = chart.data ?: return emptyList()
        val clusters = ArrayList<Cluster>()
        for (marker in markers.sortedBy { it.time }) {
            val time = marker.time.toFloat()
            if (time < data.xMin) continue
            val (x, y) = toPixels(min(time, data.xMax), marker.value.toFloat())
            val place = PointF(x, y)
            val last = clusters.lastOrNull()
            if (last != null && x - last.x < clusterSize) {
                clusters[clusters.lastIndex] = last.with(marker, place)
            } else {
                clusters.add(Cluster(listOf(marker), listOf(place)))
            }
        }
        return clusters
    }

    /** The nearest of the clusters whose markers stand next to the selected point */
    private fun findClusterNear(clusters: List<Cluster>, highlightedX: Float): Cluster? {
        val data = chart.data ?: return null
        val highlightedPx = toPixels(highlightedX, 0f)[0]
        val entryCount = data.maxEntryCountSet?.entryCount ?: 0
        val radius = max(
            markerHitRadius,
            chart.viewPortHandler.contentWidth() / max(1, entryCount - 1) / 2
        )
        return clusters
            .filter { cluster ->
                cluster.markers.any { it.details != null } &&
                    highlightedPx in cluster.start - radius..cluster.end + radius
            }
            .minByOrNull { abs(it.x - highlightedPx) }
    }

    private fun drawDetails(canvas: Canvas, cluster: Cluster) {
        val details = cluster.markers.mapNotNull { it.details }.asReversed()
        val bounds = bubbleBounds
        placeBubbleBounds()
        placeMarker(cluster, 1f)
        val x = markerRect.centerX()
        val gap = markerRect.width() / 2 + ringWidth + bubbleSpacing
        val room = max(bounds.right - x, x - bounds.left) - gap
        // The number of the rest takes a row of its own, so it never stands for a single one
        var shownCount = if (details.size > MAX_DETAIL_ROWS) MAX_DETAIL_ROWS - 1 else details.size
        var content = bubbleContentOf(details, shownCount, room)
        while (shownCount > 1 && bubble.heightOf(content) > bounds.height()) {
            shownCount--
            content = bubbleContentOf(details, shownCount, room)
        }
        // It starts at the top of the chart and goes higher only where it would not fit below
        bounds.top = max(bounds.top, min(0f, bounds.bottom - bubble.heightOf(content)))
        // The bubble belongs to its cluster, so it holds still while the finger moves next to it
        bubble.draw(canvas, bounds, x, content, gap, maxWidth = room)
    }

    /** Sets [bubbleBounds] to the part of the chart's card that the bubble can cover */
    private fun placeBubbleBounds() {
        val card = chart.card
        val top = if (card == null) 0f else -chart.y
        bubbleBounds.set(0f, top, chart.width.toFloat(), top + (card ?: chart).height)
        bubbleBounds.inset(bubbleInset, bubbleInset)
    }

    private fun bubbleContentOf(
        details: List<WLineChartAnnotations.Details>,
        shownCount: Int,
        room: Float
    ): WChartBubble.Content {
        val isMasked = WGlobalStorage.getIsSensitiveDataProtectionOn()
        val rows = details.take(shownCount).map {
            WChartBubble.Row(
                it.title,
                if (isMasked) SENSITIVE_DATA_MASK else it.value,
                if (isMasked) WColor.SecondaryText.color else it.valueColor.color
            )
        }
        val title = periodTitleOf(details.last().timestamp, details.first().timestamp)
        val footer = "+${details.size - shownCount}".takeIf { details.size > shownCount }
        val content = WChartBubble.Content(title, rows, footer)
        if (bubble.widthOf(content) <= room) return content
        // The amounts go under their titles where the two don't fit on one line beside the cluster
        return WChartBubble.Content(title, rows, footer, isStacked = true)
    }

    /** Keeps the last title, as each one formats several dates and the chart draws every move */
    private fun periodTitleOf(start: Long, end: Long): String {
        val period = start to end
        if (period != titledPeriod) {
            titledPeriod = period
            periodTitle = WChartBubble.formatPeriod(start, end)
        }
        return periodTitle
    }

    private fun placeLevels(levels: List<WLineChartAnnotations.Level>): List<PlacedLevel> {
        val content = chart.viewPortHandler.contentRect
        if (levels.isEmpty() || content.height() < labelHeight) return emptyList()
        val middle = content.centerY()
        val placed = ArrayList<PlacedLevel>(levels.size)
        val byDistance = levels.map { it to toPixels(0f, it.value.toFloat())[1] }
            .sortedByDescending { (_, y) -> abs(y - middle) }
        for ((level, y) in byDistance) {
            var labelY = y.coerceIn(content.top + labelHeight / 2, content.bottom - labelHeight / 2)
            for (other in placed) {
                if (abs(other.labelY - labelY) < labelSpacing) {
                    labelY = if (labelY > middle) {
                        other.labelY - labelSpacing
                    } else {
                        other.labelY + labelSpacing
                    }
                }
            }
            val pinnedDirection = when {
                y < content.top -> PinnedDirection.UP
                y > content.bottom -> PinnedDirection.DOWN
                else -> null
            }
            placed.add(
                PlacedLevel(level, y.takeIf { pinnedDirection == null }, labelY, pinnedDirection)
            )
        }
        placed.reverse()
        return placed
    }

    private fun drawLabel(canvas: Canvas, placed: PlacedLevel) {
        val color = placed.level.color.color
        val chevronSpace = if (placed.pinnedDirection == null) 0f else chevronWidth + chevronSpacing
        val left = chart.viewPortHandler.contentLeft() + labelInset
        labelRect.set(
            left,
            placed.labelY - labelHeight / 2,
            left + labelPadding * 2 + chevronSpace + labelPaint.measureText(placed.level.label),
            placed.labelY + labelHeight / 2
        )
        val radius = labelHeight / 2
        fillPaint.color = WColor.Background.color
        canvas.drawRoundRect(labelRect, radius, radius, fillPaint)
        fillPaint.color = color.colorWithAlpha(placed.level.labelBackgroundAlpha)
        canvas.drawRoundRect(labelRect, radius, radius, fillPaint)

        var textX = labelRect.left + labelPadding
        placed.pinnedDirection?.let { direction ->
            drawChevron(canvas, textX + chevronWidth / 2, placed.labelY, direction, color)
            textX += chevronSpace
        }
        labelPaint.color = color
        val baseline = placed.labelY - (labelPaint.ascent() + labelPaint.descent()) / 2
        canvas.drawText(placed.level.label, textX, baseline, labelPaint)
    }

    private fun drawChevron(
        canvas: Canvas,
        centerX: Float,
        centerY: Float,
        direction: PinnedDirection,
        color: Int
    ) {
        val halfWidth = chevronWidth / 2
        val halfHeight = if (direction ==
            PinnedDirection.UP
        ) {
            -chevronHeight / 2
        } else {
            chevronHeight / 2
        }
        chevronPath.rewind()
        chevronPath.moveTo(centerX - halfWidth, centerY - halfHeight)
        chevronPath.lineTo(centerX, centerY + halfHeight)
        chevronPath.lineTo(centerX + halfWidth, centerY - halfHeight)
        chevronPaint.color = color
        canvas.drawPath(chevronPath, chevronPaint)
    }

    private fun drawMarkers(canvas: Canvas, clusters: List<Cluster>, selected: Cluster?) {
        val highlightedX = chart.highlighted?.firstOrNull()?.x
        // The grown one lies over those next to it
        for (cluster in clusters.sortedBy { growthOf(it.middle) }) {
            placeMarker(cluster, growthOf(cluster.middle))
            val halfHeight = markerRect.height() / 2
            val isDimmed = highlightedX != null &&
                cluster.middle.time.toFloat() > highlightedX &&
                cluster !== selected

            // The ring parts the marker from the line, also while the marker is dimmed
            markerRect.inset(-ringWidth, -ringWidth)
            fillPaint.color = WColor.Background.color
            val ringRadius = halfHeight + ringWidth
            canvas.drawRoundRect(markerRect, ringRadius, ringRadius, fillPaint)
            markerRect.inset(ringWidth, ringWidth)
            val color = colorOf(cluster).color
            fillPaint.color = if (isDimmed) color.colorWithAlpha(DIMMED_ALPHA) else color
            canvas.drawRoundRect(markerRect, halfHeight, halfHeight, fillPaint)
            cluster.count?.let {
                countPaint.getTextBounds(DIGIT, 0, 1, textBounds)
                val baseline = cluster.y - textBounds.exactCenterY()
                canvas.drawText(it, markerRect.centerX(), baseline, countPaint)
            }
        }
    }

    /**
     * Sets [markerRect] to where [cluster] is drawn without its ring, inside the chart's sides, and
     * [countPaint] to the size of its number. [growth] goes from 0 at rest to 1.
     */
    private fun placeMarker(cluster: Cluster, growth: Float) {
        val scale = 1 + growth * if (cluster.isLone) DOT_GROWTH else CLUSTER_GROWTH
        countPaint.textSize = 11f.dp * scale
        val halfHeight = (if (cluster.isLone) dotSize else clusterSize) / 2 * scale
        val halfWidth = cluster.count?.let {
            max(halfHeight, countPaint.measureText(it) / 2 + clusterPadding * scale)
        } ?: halfHeight
        val sideInset = halfWidth + ringWidth
        val centerX = cluster.x.coerceIn(sideInset, max(sideInset, chart.width - sideInset))
        markerRect.set(
            centerX - halfWidth,
            cluster.y - halfHeight,
            centerX + halfWidth,
            cluster.y + halfHeight
        )
    }

    /** The accent color stands for a cluster whose markers differ in their colors */
    private fun colorOf(cluster: Cluster): WColor =
        cluster.markers.map { it.color }.distinct().singleOrNull() ?: WColor.Tint

    /** Grows the cluster with [marker] in its middle and shrinks the one that was grown */
    private fun grow(marker: WLineChartAnnotations.Marker?) {
        if (marker == grownMarker) return
        growths = listOfNotNull(grownMarker, marker).associateWith {
            growthOf(it) to if (it == marker) 1f else 0f
        }
        grownMarker = marker
        growthAnimator.cancel()
        if (WGlobalStorage.getAreAnimationsActive()) {
            growthProgress = 0f
            growthAnimator.start()
        } else {
            growthProgress = 1f
        }
    }

    /** How far the cluster with [marker] in its middle has grown, from 0 at rest to 1 */
    private fun growthOf(marker: WLineChartAnnotations.Marker): Float {
        val (from, to) = growths[marker] ?: return 0f
        return AnimUtils.lerp(from, to, growthProgress)
    }

    private fun toPixels(x: Float, value: Float): FloatArray {
        point[0] = x
        point[1] = value
        chart.getTransformer(YAxis.AxisDependency.LEFT).pointValuesToPixel(point)
        return point
    }

    private companion object {
        const val DIMMED_ALPHA = 90
        const val GROWTH_DURATION = 200L
        const val MAX_DETAIL_ROWS = 4
        const val MAX_CLUSTER_COUNT = 99

        /** How much larger the selected dot or cluster is */
        const val DOT_GROWTH = 0.375f
        const val CLUSTER_GROWTH = 0.2f

        /** All digits are as high, so any of them centers the number */
        const val DIGIT = "0"
        const val SENSITIVE_DATA_MASK = "***"
    }
}
