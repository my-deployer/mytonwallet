package io.mywallet.app_air.uifutures.viewControllers.futures.onboarding

import java.math.BigDecimal
import java.math.RoundingMode
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.util.Locale
import kotlin.math.max
import kotlin.math.min

/** The entry of every position in the stories. */
internal const val ENTRY_PRICE = 96420.0
internal const val LIQUIDATION_PRICE = 78340.0

/** The size of the Long and Short positions, so a 2.48 % move ends at `+$12.40`. */
private const val POSITION_SIZE = 500.0
private const val TIP_STOPS = 40
private const val MINUS = '−'

private val US_SYMBOLS = DecimalFormatSymbols(Locale.US)
private val WHOLE_DOLLARS = DecimalFormat("#,##0", US_SYMBOLS)
private val CENTS = DecimalFormat("#,##0.00", US_SYMBOLS)

/** Prices laid out in a plot box, with a smooth curve through them (Catmull-Rom, tension 0.5). */
internal class StoryLine(
    prices: DoubleArray,
    left: Double,
    top: Double,
    width: Double,
    height: Double,
    low: Double,
    high: Double
) {
    val xs = DoubleArray(prices.size) { left + width * it / (prices.size - 1) }
    val ys = DoubleArray(prices.size) { top + height * (1 - (prices[it] - low) / (high - low)) }

    val lastX get() = xs.last()
    val lastY get() = ys.last()

    /** Straight between the points, as the tip dot rides. */
    fun yAt(x: Double): Double {
        if (x <= xs.first()) return ys.first()
        for (i in 1 until xs.size) {
            if (x <= xs[i]) {
                val span = xs[i] - xs[i - 1]
                val progress = if (span > 0) (x - xs[i - 1]) / span else 0.0
                return ys[i - 1] + (ys[i] - ys[i - 1]) * progress
            }
        }
        return ys.last()
    }

    /** Writes the two control points of the curve from point [index] to the next into [out]. */
    fun controls(index: Int, out: DoubleArray) {
        val previous = max(index - 1, 0)
        val next = index + 1
        val afterNext = min(index + 2, xs.lastIndex)
        out[0] = xs[index] + (xs[next] - xs[previous]) / 6
        out[1] = ys[index] + (ys[next] - ys[previous]) / 6
        out[2] = xs[next] - (xs[afterNext] - xs[index]) / 6
        out[3] = ys[next] - (ys[afterNext] - ys[index]) / 6
    }
}

/** The tip dot: 40 equal-time stops on the eased reveal from [from] to [to], straight between. */
internal class StoryTip(
    line: StoryLine,
    from: Double,
    to: Double,
    private val start: Double,
    private val end: Double
) {
    private val xs = DoubleArray(TIP_STOPS + 1) {
        from + (to - from) * StoryEase.DRAW.ease(it.toDouble() / TIP_STOPS)
    }
    private val ys = DoubleArray(TIP_STOPS + 1) { line.yAt(xs[it]) }

    fun x(time: Double) = interpolate(xs, time)

    fun y(time: Double) = interpolate(ys, time)

    private fun interpolate(values: DoubleArray, time: Double): Double {
        val position = ((time - start) / (end - start)).coerceIn(0.0, 1.0) * TIP_STOPS
        val index = min(position.toInt(), TIP_STOPS - 1)
        return values[index] + (values[index + 1] - values[index]) * (position - index)
    }
}

/** Every [step]th sample and the last, at the moments the eased tip reaches them, no repeats. */
internal fun makeTicker(
    samples: DoubleArray,
    step: Int,
    start: Double,
    end: Double,
    format: (Double) -> String
): StoryTicker {
    val last = samples.lastIndex
    val indices = (0..last step step).toMutableList()
    if (indices.last() != last) indices.add(last)
    val values = mutableListOf(format(samples[0]))
    val times = mutableListOf<Double>()
    for (index in indices.drop(1)) {
        val value = format(samples[index])
        if (value == values.last()) continue
        values.add(value)
        times.add(start + (end - start) * StoryEase.DRAW.invert(index.toDouble() / last))
    }
    return StoryTicker(values, times)
}

/** Whole dollars, as the chart header shows a BTC price. */
internal fun formatPrice(price: Double): String =
    "$" + WHOLE_DOLLARS.format(BigDecimal(price).setScale(0, RoundingMode.HALF_EVEN))

/** The profit of the $500 position, in cents with its sign: `$0.00`, `+$12.40`. */
internal fun formatProfit(price: Double, isLong: Boolean): String {
    val change = if (isLong) price / ENTRY_PRICE - 1 else 1 - price / ENTRY_PRICE
    val amount = BigDecimal(POSITION_SIZE * change).setScale(2, RoundingMode.HALF_EVEN)
    if (amount.signum() == 0) return "$0.00"
    return (if (amount.signum() > 0) "+" else "$MINUS") + "$" + CENTS.format(amount.abs())
}

internal fun isLoss(text: String) = text.startsWith(MINUS)

/** A calm day of BTC up to the entry; then the rise, the fall and the slide to liquidation. */
internal val HISTORY_PRICES = doubleArrayOf(
    94105.92, 94130.11, 94152.26, 94173.32, 94194.24, 94215.97, 94239.47, 94265.68, 94295.57,
    94330.08, 94375.03, 94450.7, 94551.88, 94670.03, 94796.63, 94923.15, 95041.07, 95141.86,
    95217.0, 95257.95, 95261.25, 95249.91, 95230.57, 95206.29, 95180.17, 95155.28, 95134.71,
    95121.52, 95120.31, 95158.73, 95236.65, 95341.55, 95460.91, 95582.22, 95692.94, 95780.56,
    95832.57, 95840.37, 95829.7, 95809.96, 95783.89, 95754.24, 95723.77, 95695.22, 95671.35,
    95654.91, 95648.64, 95670.18, 95728.97, 95813.34, 95911.64, 96012.21, 96103.4, 96173.54,
    96223.19, 96266.66, 96306.09, 96343.46, 96380.77, 96420.0
)

internal val RISE_PRICES = doubleArrayOf(
    96420.0, 96506.76, 96605.45, 96709.66, 96812.96, 96908.96, 96991.23, 97053.38, 97088.98,
    97093.75, 97082.65, 97063.17, 97039.31, 97015.09, 96994.53, 96981.63, 96984.02, 97033.6,
    97126.42, 97249.37, 97389.34, 97533.22, 97667.9, 97780.27, 97857.22, 97899.85, 97931.71,
    97957.14, 97979.89, 98003.72, 98032.38, 98069.62, 98122.25, 98195.74, 98285.53, 98386.83,
    98494.84, 98604.78, 98711.83, 98811.22
)

internal val FALL_PRICES = doubleArrayOf(
    96420.0, 96333.24, 96234.55, 96130.34, 96027.04, 95931.04, 95848.77, 95786.62, 95751.02,
    95746.25, 95757.35, 95776.83, 95800.69, 95824.91, 95845.47, 95858.37, 95855.98, 95806.4,
    95713.58, 95590.63, 95450.66, 95306.78, 95172.1, 95059.73, 94982.78, 94940.15, 94908.29,
    94882.86, 94860.11, 94836.28, 94807.62, 94770.38, 94717.75, 94644.26, 94554.47, 94453.17,
    94345.16, 94235.22, 94128.17, 94028.78
)

internal val LIQUIDATION_PRICES = doubleArrayOf(
    96420.0, 95940.08, 95430.38, 94901.1, 94362.46, 93824.67, 93297.95, 92792.5, 92318.54, 91886.29,
    91505.95, 91187.74, 90940.81, 90746.73, 90587.55, 90452.96, 90332.65, 90216.29, 90093.57,
    89954.16, 89787.75, 89584.02, 89311.67, 88939.4, 88483.18, 87959.74, 87385.8, 86778.11,
    86153.39, 85528.38, 84919.8, 84344.39, 83818.87, 83359.67, 82942.74, 82543.15, 82158.81,
    81787.62, 81427.51, 81076.37, 80732.13, 80392.7, 80055.98, 79719.88, 79382.33, 79041.22,
    78694.47, 78340.0
)
