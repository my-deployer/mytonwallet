package io.mywallet.app_air.uiassets.viewControllers.token.helpers

import io.mywallet.app_air.uicomponents.widgets.chart.WLineChartAnnotations
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.utils.negative
import io.mywallet.app_air.walletbasecontext.utils.toBigInteger
import io.mywallet.app_air.walletbasecontext.utils.toString
import io.mywallet.app_air.walletcore.balanceDecimalsCount
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.moshi.ApiTransactionStatus
import io.mywallet.app_air.walletcore.moshi.ApiTransactionType
import io.mywallet.app_air.walletcore.moshi.MApiTransaction
import java.math.BigInteger
import java.math.RoundingMode
import kotlin.math.abs

private val FAILED_SWAP_STATUSES =
    setOf(MApiTransaction.UIStatus.FAILED, MApiTransaction.UIStatus.EXPIRED)

/** How far the chart bends its line between two points, the default of its data sets */
private const val CUBIC_INTENSITY = 0.2

/** Halving a curve this many times finds a place on it far more precisely than a pixel */
private const val CURVE_SEARCH_STEPS = 20

internal fun buildTokenChartAnnotations(
    history: Array<Array<Double>>,
    activities: List<MApiTransaction>,
    token: MToken
): WLineChartAnnotations? {
    val firstTime = history.firstOrNull()?.get(0) ?: return null
    val markers = activities.mapNotNull { activity ->
        val time = activity.timestamp / 1000.0
        if (time < firstTime) return@mapNotNull null
        val isIncoming = activity.isIncomingFor(token.tokenId) ?: return@mapNotNull null
        WLineChartAnnotations.Marker(
            time,
            lineValueAt(history, time),
            if (isIncoming) WColor.Green else WColor.Red,
            activity.chartDetails(token, isIncoming)
        )
    }
    return if (markers.isEmpty()) null else WLineChartAnnotations(markers, emptyList())
}

/**
 * The value of the drawn line at [time]. The chart bends the line between the points of [history],
 * as `WLineChartViewRenderer.drawCubicBezier` does, so straight lines between them would miss it.
 */
private fun lineValueAt(history: Array<Array<Double>>, time: Double): Double {
    // The chart keeps times as floats, which stand about two minutes apart
    val x = time.toFloat()
    val end = history.indexOfFirst { it[0].toFloat() >= x }
    if (end == -1) return history.last()[1]
    if (end == 0) return history.first()[1]

    fun at(index: Int, axis: Int) = history[index.coerceIn(0, history.lastIndex)][axis].toFloat()

    fun curve(axis: Int): DoubleArray {
        val startValue = at(end - 1, axis).toDouble()
        val endValue = at(end, axis).toDouble()
        return doubleArrayOf(
            startValue,
            startValue + (endValue - at(end - 2, axis)) * CUBIC_INTENSITY,
            endValue - (at(end + 1, axis) - startValue) * CUBIC_INTENSITY,
            endValue
        )
    }

    val times = curve(0)
    val values = curve(1)
    val minValue = history.minOf { it[1] }
    val maxValue = history.maxOf { it[1] }
    values[1] = values[1].coerceIn(minValue, maxValue)
    values[2] = values[2].coerceIn(minValue, maxValue)

    var low = 0.0
    var high = 1.0
    repeat(CURVE_SEARCH_STEPS) {
        val middle = (low + high) / 2
        if (curvePoint(times, middle) < x) low = middle else high = middle
    }
    return curvePoint(values, low)
}

private fun curvePoint(curve: DoubleArray, progress: Double): Double {
    val rest = 1 - progress
    return rest * rest * rest * curve[0] +
        3 * rest * rest * progress * curve[1] +
        3 * rest * progress * progress * curve[2] +
        progress * progress * progress * curve[3]
}

/** Whether the activity adds the token, or null for one that the chart does not mark */
private fun MApiTransaction.isIncomingFor(tokenId: String): Boolean? = when (this) {
    is MApiTransaction.Swap -> {
        val status = cex?.status?.uiStatus ?: status.uiStatus
        when {
            status in FAILED_SWAP_STATUSES || isCanceled == true || from == to -> null
            to == tokenId -> true
            from == tokenId -> false
            else -> null
        }
    }

    is MApiTransaction.Transaction -> {
        val isTransfer = type == null
        when {
            status == ApiTransactionStatus.FAILED ||
                nft != null ||
                amount.signum() == 0 ||
                this.tokenId != tokenId ||
                (!isTransfer && !isStaking) -> null

            else -> isIncoming
        }
    }

    // A perps operation is no trade of the token: the Futures screens show it
    is MApiTransaction.Perps -> null
}

private fun MApiTransaction.chartDetails(
    token: MToken,
    isIncoming: Boolean
): WLineChartAnnotations.Details {
    val (amount, showsSign) = when (this) {
        is MApiTransaction.Swap -> {
            val decimalAmount = if (isIncoming) abs(toAmount) else fromAmount.negative()
            Pair(decimalAmount.toBigInteger(token.decimals) ?: BigInteger.ZERO, true)
        }

        is MApiTransaction.Transaction -> {
            val isStake = type == ApiTransactionType.STAKE
            Pair(if (isStake) amount.abs() else amount, !isStake)
        }

        // Never marked ([markerAppearance])
        is MApiTransaction.Perps -> Pair(BigInteger.ZERO, false)
    }
    return WLineChartAnnotations.Details(
        timestamp,
        title,
        amount.toString(
            decimals = token.decimals,
            currency = token.symbol,
            currencyDecimals = amount.balanceDecimalsCount(token),
            showPositiveSign = showsSign,
            forceCurrencyToRight = true,
            rounding = RoundingMode.DOWN
        ),
        if (isIncoming) WColor.Green else WColor.PrimaryText
    )
}
