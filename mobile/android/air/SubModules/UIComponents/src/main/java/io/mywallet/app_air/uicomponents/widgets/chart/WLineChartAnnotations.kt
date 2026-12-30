package io.mywallet.app_air.uicomponents.widgets.chart

import io.mywallet.app_air.walletbasecontext.theme.WColor

data class WLineChartAnnotations(val markers: List<Marker>, val levels: List<Level>) {
    /** [time] is in seconds, as the chart entries. */
    data class Marker(
        val time: Double,
        val value: Double,
        val color: WColor,
        val details: Details? = null
    )

    /**
     * A row of the bubble that a touch next to the marker opens. [timestamp] is in milliseconds.
     * [value] is an amount, hidden while sensitive data is.
     */
    data class Details(
        val timestamp: Long,
        val title: String,
        val value: String,
        val valueColor: WColor
    )

    data class Level(
        val value: Double,
        val label: String,
        val color: WColor,
        val labelBackgroundAlpha: Int
    )
}
