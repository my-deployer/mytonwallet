package io.mywallet.app_air.uicomponents.widgets.chart

import com.github.mikephil.charting.data.Entry
import com.github.mikephil.charting.data.LineDataSet

/**
 * A line on its way between two shapes: its points may stand at uneven steps, and its opacity, and that of its fill,
 * may change along it, as [alphaStops] say, in the order of x
 */
class WMorphLineDataSet(entries: List<Entry>, val alphaStops: List<AlphaStop>) :
    LineDataSet(entries, "") {

    class AlphaStop(val x: Float, val alpha: Float)
}
