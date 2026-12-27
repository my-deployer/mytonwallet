package io.mywallet.app_air.uiassets.viewControllers.token.helpers

import io.mywallet.app_air.uicomponents.helpers.CubicBezierInterpolator
import kotlin.math.abs
import kotlin.math.ln
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * One line turning into another of a different period. The series share the time axis, so the window zooms between
 * their spans (geometrically, anchored at the latest point) while the plot keeps fitting what is visible.
 *
 * A zoom across several periods passes through the same line at the resolutions in between (levels), like map tiles.
 * At any moment two neighbors of the chain show: the coarser where only it has data, and over the span both cover a
 * single line that deforms from the coarser shape into the finer one as the window narrows, so detail grows out of
 * the line instead of a second line fading in over it.
 */
class TokenChartPeriodMorph(
    source: Series,
    levels: List<Series>,
    private val target: Series,
    /** In dp */
    chartWidth: Float,
    /** The value range the chart gives a line between [lower] and [upper] at rest */
    private val fitRange: (lower: Double, upper: Double) -> Range
) {
    class Range(val lower: Double, val upper: Double)

    /** [xs] are increasing; [window] is the span the series is shown in, for a level its own before a spliced tail */
    class Series(
        val xs: DoubleArray,
        val ys: DoubleArray,
        val window: Range,
        val verticalRange: Range
    )

    /** The [alpha] of a line at [x]; between two stops it changes evenly */
    class AlphaStop(val x: Double, val alpha: Float)

    /**
     * One line of a frame. [curvature] 1 keeps the usual curves, 0 draws straight segments between the points.
     * [alphaStops] go along x, and the line keeps the first one's opacity before it and the last one's after it.
     */
    class Line(
        val xs: DoubleArray,
        val ys: DoubleArray,
        val curvature: Float,
        val alphaStops: List<AlphaStop>
    )

    class Frame(
        val window: Range,
        val verticalRange: Range,
        /** Back to front */
        val lines: List<Line>,
        /** How far the morph has eased, from 0 to 1 */
        val progress: Float
    )

    private enum class Zoom { IN, OUT, NONE }

    /** The source, the levels between, and the target, in the order the zoom meets them */
    val chain: List<Series> = listOf(source) + levels + target
    val durationMs: Long
    private val source = source
    private val chartWidth = max(chartWidth, 1f).toDouble()
    private val spans = chain.map { span(it.window) }

    /** The time between neighboring points of each series of the chain, within its own span */
    private val pointIntervals = chain.map { series ->
        val count = series.xs.count { it >= series.window.lower && it <= series.window.upper }
        span(series.window) / max(count - 1, 1)
    }

    /** For each pair of neighbors in the chain, the time span both cover, null where they do not meet */
    private val overlaps = chain.zipWithNext { first, second -> overlap(first.xs, second.xs) }
    private val zoom: Zoom
    private val rangeSamples: List<Range>
    private var sourceFitCorrection = Range(0.0, 0.0)
    private var targetFitCorrection = Range(0.0, 0.0)

    init {
        val ratio = span(target.window) / span(source.window)
        zoom = if (ratio < 0.95) {
            Zoom.IN
        } else if (ratio > 1.05) {
            Zoom.OUT
        } else {
            Zoom.NONE
        }
        val zoomFactor = max(ratio, 1 / ratio)
        // A large motion takes Material's long2; a zoom across several periods takes longer, up to extra-long4, so
        // the window never narrows too fast to follow
        durationMs = if (zoom == Zoom.NONE) {
            MaterialMotion.durationToken(500.0)
        } else {
            MaterialMotion.durationToken(min(1000.0, 500 + 45 * log2(zoomFactor)))
        }
        rangeSamples = smoothedRanges()
        // The range lands exactly on the ones the chart shows before and after the morph
        val first = rangeSamples.first()
        val last = rangeSamples.last()
        sourceFitCorrection = Range(
            source.verticalRange.lower - first.lower,
            source.verticalRange.upper - first.upper
        )
        targetFitCorrection = Range(
            target.verticalRange.lower - last.lower,
            target.verticalRange.upper - last.upper
        )
    }

    /** The morph at [time], from 0 to 1 of its duration */
    fun frame(time: Float): Frame {
        val progress = timingCurve(time.toDouble().coerceIn(0.0, 1.0))
        val window = window(progress)
        val state = state(progress, window)
        val overlap = overlaps[state.index]
        val lines = if (overlap != null) {
            listOf(joinedLine(state, overlap, window))
        } else {
            // Series that share no span crossfade over the window
            val detail = state.detail.toFloat()
            val crossfade = if (state.coarse == state.index) detail else 1 - detail
            listOf(
                state.index to 1 - crossfade,
                state.index + 1 to crossfade
            ).map { (index, alpha) ->
                Line(
                    chain[index].xs,
                    chain[index].ys,
                    if (index == state.coarse) state.coarseCurvature.toFloat() else 1f,
                    listOf(AlphaStop(window.lower, alpha))
                )
            }
        }
        return Frame(window, verticalRange(progress), lines, progress.toFloat())
    }

    /**
     * The shared span of the two neighbors between their shapes, continued on either side by the one that has data
     * there. It is a single line, so nothing parts where one series takes over from the other, and where the coarser
     * one is fainter on its own, it fades out over a short stretch rather than in a step.
     */
    private fun joinedLine(state: State, overlap: Range, window: Range): Line {
        val coarse = chain[state.coarse]
        val fine = chain[state.fine]
        val (blendXs, blendYs) = blendPoints(state, overlap, window)
        val before = listOf(coarse, fine).firstOrNull { it.xs.first() < overlap.lower }
        val after = listOf(coarse, fine).firstOrNull { it.xs.last() > overlap.upper }
        val beforeCount = before?.let { lowerBound(it.xs, overlap.lower) } ?: 0
        val afterStart = after?.let { series ->
            lowerBound(series.xs, overlap.upper).let {
                if (series.xs[it] == overlap.upper) it + 1 else it
            }
        } ?: 0
        fun joined(blend: DoubleArray, values: (Series) -> DoubleArray): DoubleArray {
            val head = before?.let { values(it).copyOfRange(0, beforeCount) } ?: DoubleArray(0)
            val tail = after?.let { values(it).copyOfRange(afterStart, it.xs.size) }
                ?: DoubleArray(0)
            return head + blend + tail
        }
        val outside = state.coarseOutside.toFloat()
        val fade = span(window) * FADE_WIDTH / chartWidth
        val alphaStops = ArrayList<AlphaStop>(4)
        if (before === coarse && outside < 1) {
            alphaStops.add(AlphaStop(overlap.lower - fade, outside))
            alphaStops.add(AlphaStop(overlap.lower, 1f))
        }
        if (after === coarse && outside < 1) {
            alphaStops.add(AlphaStop(overlap.upper, 1f))
            alphaStops.add(AlphaStop(overlap.upper + fade, outside))
        }
        if (alphaStops.isEmpty()) alphaStops.add(AlphaStop(overlap.lower, 1f))
        return Line(
            joined(blendXs) { it.xs },
            joined(blendYs) { it.ys },
            (state.coarseCurvature + (1 - state.coarseCurvature) * state.detail).toFloat(),
            alphaStops
        )
    }

    /** The line a morph that takes over at [frame] starts from: the series of the chain nearest the window's span */
    fun restartSource(frame: Frame): Series {
        val windowSpan = span(frame.window)
        val nearest = chain.minBy { abs(ln(span(it.window) / windowSpan)) }
        return Series(nearest.xs, nearest.ys, frame.window, frame.verticalRange)
    }

    private fun window(progress: Double): Range {
        val sourceSpan = span(source.window)
        val span = sourceSpan * (span(target.window) / sourceSpan).pow(progress)
        val upper = source.window.upper + (target.window.upper - source.window.upper) * progress
        return Range(upper - span, upper)
    }

    /** The two neighbors of the chain that show, and how */
    private class State(
        /** The first of the two in the chain; the second follows it */
        val index: Int,
        val coarse: Int,
        val fine: Int,
        /** 0 draws the shared span in the coarser shape, 1 in the finer */
        val detail: Double,
        val coarseOutside: Double,
        val coarseCurvature: Double
    )

    private fun state(progress: Double, window: Range): State {
        val windowSpan = span(window)
        val index = pairIndex(windowSpan)
        val coarse = if (zoom == Zoom.OUT) index + 1 else index
        val fine = if (zoom == Zoom.OUT) index else index + 1
        if (zoom == Zoom.NONE) return State(index, coarse, fine, progress, 1.0, 1.0)
        val stretch = spans[coarse] / windowSpan
        val spacing = pointIntervals[coarse] / windowSpan * chartWidth
        return State(
            index,
            coarse,
            fine,
            detailWeight(stretch, spans[coarse] / spans[fine]),
            1 - smoothstep(24.0, 48.0, spacing),
            1 - smoothstep(1.15, 2.0, stretch) * smoothstep(2.0, 5.0, spacing)
        )
    }

    /** The pair whose spans enclose the window's, the first such in the chain at a shared boundary */
    private fun pairIndex(windowSpan: Double): Int {
        for (index in 0 until chain.size - 1) {
            val lower = min(spans[index], spans[index + 1])
            val upper = max(spans[index], spans[index + 1])
            if (windowSpan >= lower * 0.9999 && windowSpan <= upper * 1.0001) return index
        }
        val isPastSource = if (zoom == Zoom.OUT) windowSpan < spans[0] else windowSpan > spans[0]
        return if (isPastSource) 0 else chain.size - 2
    }

    /**
     * The shared span as one line at the points of both series, between their shapes by `detail`. Toward an edge
     * where one of them goes on alone the blend eases into that one, so the lines join without a step; the easing
     * fades as that edge leaves the window, so the hand-over to the next pair keeps the line in place.
     */
    private fun blendPoints(
        state: State,
        overlap: Range,
        window: Range
    ): Pair<DoubleArray, DoubleArray> {
        val coarse = chain[state.coarse]
        val fine = chain[state.fine]
        if (coarse.xs.isEmpty() || fine.xs.isEmpty()) return DoubleArray(0) to DoubleArray(0)
        val lowerEdge = when {
            coarse.xs.first() < overlap.lower -> 0.0
            fine.xs.first() < overlap.lower -> 1.0
            else -> null
        }
        val upperEdge = when {
            coarse.xs.last() > overlap.upper -> 0.0
            fine.xs.last() > overlap.upper -> 1.0
            else -> null
        }
        val easing = max(min(span(window) * 28 / chartWidth, span(overlap) * 0.3), Double.MIN_VALUE)
        val lowerStrength = smoothstep(0.0, easing, overlap.lower - window.lower)
        val upperStrength = smoothstep(0.0, easing, window.upper - overlap.upper)

        val xs = ArrayList<Double>(coarse.xs.size + fine.xs.size + 2)
        var c = lowerBound(coarse.xs, overlap.lower)
        var f = lowerBound(fine.xs, overlap.lower)
        while (true) {
            val cx = if (c < coarse.xs.size && coarse.xs[c] <= overlap.upper) coarse.xs[c] else null
            val fx = if (f < fine.xs.size && fine.xs[f] <= overlap.upper) fine.xs[f] else null
            if (cx == null && fx == null) break
            val x = min(cx ?: Double.POSITIVE_INFINITY, fx ?: Double.POSITIVE_INFINITY)
            if (xs.lastOrNull() != x) xs.add(x)
            if (cx == x) c++
            if (fx == x) f++
        }
        if (xs.firstOrNull()?.let { it > overlap.lower } != false) xs.add(0, overlap.lower)
        if (xs.last() < overlap.upper) xs.add(overlap.upper)

        val coarseCursor = intArrayOf(0)
        val fineCursor = intArrayOf(0)
        val ys = DoubleArray(xs.size) { i ->
            val x = xs[i]
            var weight = state.detail
            if (lowerEdge != null) {
                val eased =
                    lowerEdge + (weight - lowerEdge) * smoothstep(0.0, easing, x - overlap.lower)
                weight += (eased - weight) * lowerStrength
            }
            if (upperEdge != null) {
                val eased =
                    upperEdge + (weight - upperEdge) * smoothstep(0.0, easing, overlap.upper - x)
                weight += (eased - weight) * upperStrength
            }
            val coarseValue = valueAt(coarse.xs, coarse.ys, x, coarseCursor)
            val fineValue = valueAt(fine.xs, fine.ys, x, fineCursor)
            coarseValue + (fineValue - coarseValue) * weight
        }
        return xs.toDoubleArray() to ys
    }

    private fun verticalRange(progress: Double): Range {
        val last = rangeSamples.lastIndex
        val position = progress.coerceIn(0.0, 1.0) * last
        val index = min(position.toInt(), last - 1)
        val offset = position - index
        val from = rangeSamples[index]
        val to = rangeSamples[index + 1]
        val fittedLower = from.lower + (to.lower - from.lower) * offset
        val fittedUpper = from.upper + (to.upper - from.upper) * offset
        val lower =
            fittedLower + sourceFitCorrection.lower * (1 - progress) +
                targetFitCorrection.lower * progress
        val upper =
            fittedUpper + sourceFitCorrection.upper * (1 - progress) +
                targetFitCorrection.upper * progress
        return if (lower < upper) Range(lower, upper) else Range(fittedLower, fittedUpper)
    }

    /**
     * The fitted range at even steps of the zoom, smoothed so the plot never resizes in a jerk: each bound takes the
     * widest fit within a short stretch of the zoom around it (so it always holds the line), and then the average of
     * those over the same stretch (so it moves smoothly). The plot makes room a little before the line needs it and
     * gives it back a little after. Steps of the zoom rather than of time keep the plot in step with the window
     * however the easing spreads the zoom over time.
     */
    private fun smoothedRanges(): List<Range> {
        val count = RANGE_SAMPLE_COUNT
        val lowers = DoubleArray(count + 1)
        val uppers = DoubleArray(count + 1)
        for (step in 0..count) {
            val progress = step.toDouble() / count
            val window = window(progress)
            val fit = fittedRange(window, state(progress, window), progress) ?: Range(
                source.verticalRange.lower +
                    (target.verticalRange.lower - source.verticalRange.lower) * progress,
                source.verticalRange.upper +
                    (target.verticalRange.upper - source.verticalRange.upper) * progress
            )
            lowers[step] = fit.lower
            uppers[step] = fit.upper
        }
        // The stretch narrows toward both ends, so the plot starts and ends on the fit itself, and the average takes
        // half of it, so every envelope it averages covers the step it is for and the plot always holds the line
        fun envelopeRadius(index: Int) = minOf(count / 5, index, count - index)
        fun neighbors(index: Int, radius: Int) = (index - radius)..(index + radius)
        fun smoothed(values: DoubleArray, widest: (Double, Double) -> Double): DoubleArray {
            val envelope = DoubleArray(values.size) { index ->
                neighbors(index, envelopeRadius(index)).fold(values[index]) { result, i ->
                    widest(result, values[i])
                }
            }
            return DoubleArray(envelope.size) { index ->
                val range = neighbors(index, envelopeRadius(index) / 2)
                range.sumOf { envelope[it] } / (range.last - range.first + 1)
            }
        }
        val smoothedLowers = smoothed(lowers, ::min)
        val smoothedUppers = smoothed(uppers, ::max)
        return smoothedLowers.indices.map { i ->
            val lower = smoothedLowers[i]
            val upper = smoothedUppers[i]
            if (lower < upper) Range(lower, upper) else Range(lower, lower + 1)
        }
    }

    /**
     * The fitted value range of what shows. A point of a line at least half shown counts in full, and one of a fainter
     * line the less the fainter it is, so all of the line stays inside the plot. The zoom moves the window's earlier
     * edge across the data, and a peak crossing it would resize the plot in one frame, so on the way the points just
     * past that edge count too, the more the closer they are: the range makes room for a peak before it slides in and
     * lets go of one gradually after it slides out.
     */
    private fun fittedRange(window: Range, state: State, progress: Double): Range? {
        val margin = span(window) * 0.15
        // The points past the edge count only on the way: the plot starts and ends on what it shows
        val marginWeight = smoothstep(0.0, 0.2, progress) * (1 - smoothstep(0.8, 1.0, progress))
        val sampled = Range(window.lower - margin, window.upper)
        var totalWeight = 0.0
        var weightedSum = 0.0
        val values = ArrayList<Double>()
        val weights = ArrayList<Double>()
        fun add(xs: DoubleArray, ys: DoubleArray, stretch: Range, weight: Double) {
            if (weight <= 0) return
            // Split at the window's edge, so the line's value where it leaves the plot counts in full
            val pieces = if (window.lower > stretch.lower && window.lower < stretch.upper) {
                listOf(Range(stretch.lower, window.lower), Range(window.lower, stretch.upper))
            } else {
                listOf(stretch)
            }
            for (piece in pieces) {
                forEachValue(xs, ys, piece) { x, value ->
                    val edgeWeight = if (x < window.lower) {
                        smoothstep(window.lower - margin, window.lower, x) * marginWeight
                    } else {
                        1.0
                    }
                    if (edgeWeight > 0) {
                        val sampleWeight = weight * edgeWeight
                        values.add(value)
                        weights.add(sampleWeight)
                        totalWeight += sampleWeight
                        weightedSum += value * sampleWeight
                    }
                }
            }
        }
        val overlap = overlaps[state.index]
        if (overlap != null) {
            for ((stretch, isInside) in split(sampled, overlap)) {
                if (isInside) {
                    val (xs, ys) = blendPoints(state, overlap, window)
                    add(xs, ys, stretch, 1.0)
                } else {
                    val coarse = chain[state.coarse]
                    val fine = chain[state.fine]
                    add(coarse.xs, coarse.ys, stretch, state.coarseOutside)
                    add(fine.xs, fine.ys, stretch, 1.0)
                }
            }
        } else {
            val crossfade = if (state.coarse == state.index) state.detail else 1 - state.detail
            add(chain[state.index].xs, chain[state.index].ys, sampled, 1 - crossfade)
            add(chain[state.index + 1].xs, chain[state.index + 1].ys, sampled, crossfade)
        }
        if (totalWeight <= 0) return null
        // A point at least half shown counts with its value, a fainter one is drawn toward the weighted middle
        val middle = weightedSum / totalWeight
        var lower = middle
        var upper = middle
        for (i in values.indices) {
            val value = middle + (values[i] - middle) * min(1.0, weights[i] * 2)
            lower = min(lower, value)
            upper = max(upper, value)
        }
        return fitRange(lower, upper)
    }

    companion object {
        private const val RANGE_SAMPLE_COUNT = 64

        /** The stretch a fainter line fades over next to the one it continues, in dp */
        private const val FADE_WIDTH = 48

        /**
         * The candidates whose spans lie between those of [source] and [target], in the order the zoom meets them.
         * A level cached a while ago ends before the others, so its tail continues with the narrower series: every
         * level reaches as far as the freshest data, and its window keeps its own span.
         */
        fun levels(
            candidates: List<Pair<DoubleArray, DoubleArray>>,
            source: Series,
            target: Series
        ): List<Series> {
            val sourceSpan = span(source.window)
            val targetSpan = span(target.window)
            val minimumSpan = min(sourceSpan, targetSpan) * 1.2
            val maximumSpan = max(sourceSpan, targetSpan) / 1.2
            class Picked(
                val xs: DoubleArray,
                val ys: DoubleArray,
                val range: Range,
                val span: Double
            )
            val picked = ArrayList<Picked>()
            for ((xs, ys) in candidates) {
                if (xs.size < 2) continue
                val range = Range(xs.first(), xs.last())
                val levelSpan = span(range)
                if (levelSpan <= minimumSpan || levelSpan >= maximumSpan) continue
                if (picked.any { max(it.span, levelSpan) / min(it.span, levelSpan) < 1.2 }) continue
                picked.add(Picked(xs, ys, range, levelSpan))
            }
            picked.sortBy { it.span }

            // From the narrowest end of the morph outward, each level takes the tails of all narrower series
            val narrowest = if (sourceSpan < targetSpan) source else target
            val narrower = mutableListOf(narrowest.xs to narrowest.ys)
            val levels = ArrayList<Series>()
            for (level in picked) {
                val xs = level.xs.toMutableList()
                val ys = level.ys.toMutableList()
                for ((tailXs, tailYs) in narrower.asReversed()) {
                    val last = xs.lastOrNull() ?: break
                    for (i in tailXs.indices) {
                        if (tailXs[i] > last) {
                            xs.add(tailXs[i])
                            ys.add(tailYs[i])
                        }
                    }
                }
                levels.add(
                    Series(
                        xs.toDoubleArray(),
                        ys.toDoubleArray(),
                        level.range,
                        target.verticalRange
                    )
                )
                narrower.add(level.xs to level.ys)
            }
            return if (targetSpan < sourceSpan) levels.asReversed() else levels
        }

        /**
         * An even ease in and out. Material's emphasized easing covers most of the way in a few frames, and a zoom,
         * which moves every point of the line, then looks like a jump.
         */
        fun timingCurve(time: Double): Double =
            CubicBezierInterpolator.EASE_BOTH.getInterpolation(time.toFloat()).toDouble()

        fun smoothstep(edge0: Double, edge1: Double, value: Double): Double {
            val x = ((value - edge0) / (edge1 - edge0)).coerceIn(0.0, 1.0)
            return x * x * (3 - 2 * x)
        }

        /**
         * How far the shared span has turned from the coarser shape into the finer one, spread over the whole zoom
         * between their spans, so detail grows at an even pace instead of in a burst. Half of it eases in and out, so
         * the pace changes gently where one pair of neighbors hands over to the next.
         */
        private fun detailWeight(stretch: Double, ratio: Double): Double {
            if (ratio <= 1.0001) return if (stretch > 1) 1.0 else 0.0
            val position = (ln(max(stretch, 1.0)) / ln(ratio)).coerceIn(0.0, 1.0)
            return (position + smoothstep(0.0, 1.0, position)) / 2
        }

        private fun span(range: Range) = max(range.upper - range.lower, 1.0)

        /** The time span both lines cover, null when they do not meet */
        private fun overlap(first: DoubleArray, second: DoubleArray): Range? {
            if (first.isEmpty() || second.isEmpty()) return null
            val lower = max(first.first(), second.first())
            val upper = min(first.last(), second.last())
            return if (lower < upper) Range(lower, upper) else null
        }

        /** The window's stretches inside and on either side of [region] */
        private fun split(window: Range, region: Range): List<Pair<Range, Boolean>> {
            val stretches = ArrayList<Pair<Range, Boolean>>(3)
            val insideLower = max(window.lower, region.lower)
            val insideUpper = min(window.upper, region.upper)
            if (insideLower <= insideUpper) stretches.add(Range(insideLower, insideUpper) to true)
            if (window.lower < region.lower) {
                stretches.add(Range(window.lower, min(window.upper, region.lower)) to false)
            }
            if (window.upper > region.upper) {
                stretches.add(Range(max(window.lower, region.upper), window.upper) to false)
            }
            return stretches
        }

        /** The line's value at [x], between its points; [cursor] carries the search along increasing x */
        private fun valueAt(xs: DoubleArray, ys: DoubleArray, x: Double, cursor: IntArray): Double {
            var index = cursor[0]
            while (index + 1 < xs.size && xs[index + 1] <= x) index++
            cursor[0] = index
            if (index + 1 >= xs.size || x <= xs[index]) return ys[index]
            return ys[index] +
                (ys[index + 1] - ys[index]) * (x - xs[index]) / (xs[index + 1] - xs[index])
        }

        /** Calls [body] with the line's values inside [stretch]: its points there, and where it crosses the edges */
        private inline fun forEachValue(
            xs: DoubleArray,
            ys: DoubleArray,
            stretch: Range,
            body: (Double, Double) -> Unit
        ) {
            if (xs.isEmpty() || xs.first() > stretch.upper || xs.last() < stretch.lower) return
            var index = lowerBound(xs, stretch.lower)
            if (index in
                1 until xs.size
            ) {
                body(stretch.lower, valueBetween(xs, ys, index, stretch.lower))
            }
            while (index < xs.size && xs[index] <= stretch.upper) {
                body(xs[index], ys[index])
                index++
            }
            if (index in
                1 until xs.size
            ) {
                body(stretch.upper, valueBetween(xs, ys, index, stretch.upper))
            }
        }

        /** The line's value at [x], between the points at [right] and the one before it */
        private fun valueBetween(xs: DoubleArray, ys: DoubleArray, right: Int, x: Double): Double {
            val left = right - 1
            if (xs[right] == xs[left]) return ys[right]
            return ys[left] + (ys[right] - ys[left]) * (x - xs[left]) / (xs[right] - xs[left])
        }

        /** The first index whose x is at least [x] */
        fun lowerBound(xs: DoubleArray, x: Double): Int {
            var low = 0
            var high = xs.size
            while (low < high) {
                val middle = (low + high) ushr 1
                if (xs[middle] < x) low = middle + 1 else high = middle
            }
            return low
        }
    }
}
