package io.mywallet.app_air.uicomponents.widgets.chart

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Rect
import android.view.MotionEvent
import android.view.View
import com.github.mikephil.charting.charts.LineChart
import com.github.mikephil.charting.components.XAxis
import com.github.mikephil.charting.components.YAxis
import com.github.mikephil.charting.data.Entry
import com.github.mikephil.charting.data.LineData
import com.github.mikephil.charting.formatter.ValueFormatter
import com.github.mikephil.charting.highlight.ChartHighlighter
import com.github.mikephil.charting.highlight.Highlight
import com.github.mikephil.charting.interfaces.datasets.ILineDataSet
import com.github.mikephil.charting.listener.ChartTouchListener.ChartGesture
import com.github.mikephil.charting.listener.OnChartGestureListener
import com.github.mikephil.charting.listener.OnChartValueSelectedListener
import com.github.mikephil.charting.renderer.XAxisRenderer
import com.github.mikephil.charting.utils.MPPointF
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.HapticType
import io.mywallet.app_air.uicomponents.helpers.Haptics
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.WDateFormatter
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import java.util.Date
import kotlin.math.abs

@SuppressLint("ViewConstructor")
class WLineChartView(context: Context, labeled: Boolean) :
    LineChart(context),
    WThemedView,
    OnChartValueSelectedListener {

    override fun isPinchZoomEnabled(): Boolean = false

    var dateFormat = WGlobalStorage.getLangCode().let { langCode ->
        val pattern = if (WDateFormatter.isDayBeforeMonth(langCode)) "dd MMM" else "MMM dd"
        WDateFormatter.of(pattern, langCode)
    }

    var onGestureStart: (() -> Unit)? = null
    var onHighlightChange: ((h: Highlight?) -> Unit)? = null

    var annotations: WLineChartAnnotations? = null
        set(value) {
            if (field == value) return
            field = value
            if (data != null) notifyDataSetChanged()
            invalidate()
        }

    /** Activity marks and level lines fade with this, as while the line morphs into another period */
    var annotationsAlpha = 1f
        set(value) {
            if (field == value) return
            field = value
            invalidate()
        }

    /** The dates under the plot while the line morphs between periods, see [AxisFlight] */
    var axisFlight: AxisFlight? = null
        set(value) {
            field = value
            invalidate()
        }

    /**
     * The view the bubble of an activity mark can cover. It holds the chart as its last child and does not clip it.
     * Without it the bubble stays inside the chart.
     */
    var card: View? = null

    private val annotationRenderer = WLineChartAnnotationRenderer(this)

    private val drawnAnnotations: WLineChartAnnotations?
        get() = annotations?.takeIf { (data?.entryCount ?: 0) > 0 }

    private val viewPortOffsetRight = if (labeled) 20f.dp else 0f
    private val viewPortOffsetBottom = if (labeled) 16f.dp else 0f

    init {
        id = generateViewId()

        description.isEnabled = false

        setTouchEnabled(true)
        setOnChartValueSelectedListener(this)
        setDrawGridBackground(false)
        if (labeled) {
            xAxis.setLabelCount(5)
            xAxis.position = XAxis.XAxisPosition.BOTTOM
            xAxis.valueFormatter = object : ValueFormatter() {
                override fun getFormattedValue(value: Float): String {
                    val date = Date(value.toLong() * 1000)
                    return dateFormat.format(date)
                }
            }
            xAxis.textColor = WColor.SecondaryText.color
            xAxis.typeface = WFont.Regular.typeface
            xAxis.setDrawAxisLine(false)
            xAxis.setDrawGridLines(false)
            setXAxisRenderer(object : XAxisRenderer(
                viewPortHandler,
                xAxis,
                getTransformer(YAxis.AxisDependency.LEFT)
            ) {
                private val labelBounds = Rect()
                private val fadeDistance = 12f.dp
                private val point = FloatArray(2)

                override fun drawLabels(c: Canvas, pos: Float, anchor: MPPointF) {
                    val flight = axisFlight ?: return super.drawLabels(c, pos, anchor)
                    val span = mXAxis.mAxisMaximum - mXAxis.mAxisMinimum
                    val originalAlpha = mAxisLabelPaint.alpha
                    for ((marks, isArriving) in listOf(
                        flight.leaving to false,
                        flight.arriving to true
                    )) {
                        for (mark in marks) {
                            val alpha = flight.alphaOf(mark, isArriving, span)
                            if (alpha <= 0.01f) continue
                            point[0] = mark.x
                            point[1] = 0f
                            mTrans.pointValuesToPixel(point)
                            mAxisLabelPaint.alpha = (originalAlpha * alpha).toInt()
                            drawLabel(
                                c,
                                mark.text,
                                point[0],
                                pos,
                                anchor,
                                mXAxis.labelRotationAngle
                            )
                        }
                    }
                    mAxisLabelPaint.alpha = originalAlpha
                }

                override fun drawLabel(
                    c: Canvas,
                    formattedLabel: String,
                    x: Float,
                    y: Float,
                    anchor: MPPointF,
                    angleDegrees: Float
                ) {
                    mAxisLabelPaint.getTextBounds(
                        formattedLabel,
                        0,
                        formattedLabel.length,
                        labelBounds
                    )
                    val labelWidth = labelBounds.width()
                    val left = x - labelWidth * anchor.x
                    val edgeDistance = minOf(left, width - left - labelWidth)
                    if (edgeDistance <= 0f) return
                    val originalAlpha = mAxisLabelPaint.alpha
                    mAxisLabelPaint.alpha =
                        (originalAlpha * (edgeDistance / fadeDistance).coerceIn(0f, 1f)).toInt()
                    super.drawLabel(c, formattedLabel, x, y, anchor, angleDegrees)
                    mAxisLabelPaint.alpha = originalAlpha
                }
            })
        } else {
            xAxis.isEnabled = false
        }
        setViewPortOffsets(0f, 0f, viewPortOffsetRight, viewPortOffsetBottom)
        axisLeft.isEnabled = false
        axisLeft.spaceTop = 1f.dp
        axisLeft.spaceBottom = 0f
        axisRight.isEnabled = false
        legend.isEnabled = false
        isDoubleTapToZoomEnabled = false
        // Each data set offers its closest point, and the finger height must not pick a data set: otherwise the edge
        // point of one series holds the highlight while the finger moves along the other
        setHighlighter(object : ChartHighlighter<LineChart>(this) {
            override fun getDistance(x1: Float, y1: Float, x2: Float, y2: Float) = abs(x1 - x2)
        })

        onChartGestureListener = object : OnChartGestureListener {
            override fun onChartGestureStart(me: MotionEvent, lastPerformedGesture: ChartGesture) {
                onGestureStart?.invoke()
                parent.requestDisallowInterceptTouchEvent(true)
                setDrawMarkers(true)
                for (i in 0 until lineData.getDataSetCount()) {
                    val set: ILineDataSet = lineData.getDataSetByIndex(i)
                    set.isHighlightEnabled = true
                }
                // Notifies the listener, as dragging does: a finger that rests without moving selects the point too
                highlightValue(getHighlightByTouchPoint(me.x, me.y), true)
            }

            override fun onChartGestureEnd(me: MotionEvent, lastPerformedGesture: ChartGesture) {
                setDrawMarkers(false)
                for (i in 0 until lineData.getDataSetCount()) {
                    val set: ILineDataSet = lineData.getDataSetByIndex(i)
                    set.isHighlightEnabled = false
                }
                highlightValue(null)
                onHighlightChange?.invoke(null)
                invalidate()
            }

            override fun onChartLongPressed(me: MotionEvent) {
            }

            override fun onChartDoubleTapped(me: MotionEvent) {
            }

            override fun onChartSingleTapped(me: MotionEvent) {
            }

            override fun onChartFling(
                me1: MotionEvent,
                me2: MotionEvent,
                velocityX: Float,
                velocityY: Float
            ) {
            }

            override fun onChartScale(me: MotionEvent, scaleX: Float, scaleY: Float) {
            }

            override fun onChartTranslate(me: MotionEvent, dX: Float, dY: Float) {
            }
        }

        val customRenderer =
            WLineChartViewRenderer(
                this,
                animator,
                viewPortHandler
            )
        renderer = customRenderer
        setOnChartValueSelectedListener(object : OnChartValueSelectedListener {
            override fun onValueSelected(e: Entry, h: Highlight) {
                Haptics.play(this@WLineChartView, HapticType.SELECTION)
                invalidate()
                onHighlightChange?.invoke(h)
            }

            override fun onNothingSelected() {
                invalidate()
            }
        })

        val marker = WDashedLineMarker(context)
        marker.chartView = this
        setMarker(marker)

        updateTheme()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        mViewPortHandler.restrainViewPort(0f, 0f, viewPortOffsetRight, viewPortOffsetBottom)
        prepareOffsetMatrix()
        prepareValuePxMatrix()
    }

    override fun calcMinMax() {
        super.calcMinMax()
        val data = data ?: return
        val (min, max) = valueBounds(data.xMin, data.yMin, data.yMax)
        if (min != data.yMin || max != data.yMax) axisLeft.calculate(min, max)
    }

    /**
     * The values the plot spans for a line from [xMin] whose values lie in [yMin]..[yMax]: the line's own, widened so
     * the activity marks from [xMin] on fit whole. The axis adds its spacing on top.
     */
    fun valueBounds(xMin: Float, yMin: Float, yMax: Float): Pair<Float, Float> {
        val values = annotations?.markers.orEmpty()
            .filter { it.time.toFloat() >= xMin }
            .map { it.value.toFloat() }
        if (values.isEmpty()) return yMin to yMax
        val min = minOf(yMin, values.min())
        val max = maxOf(yMax, values.max())
        val markerShare = annotationRenderer.markerOuterRadius / viewPortHandler.contentHeight()
        val padding = if (markerShare in 0f..MAX_MARKER_SHARE) {
            (max - min) * markerShare / (1 - 2 * markerShare)
        } else {
            0f
        }
        return minOf(yMin, values.min() - padding) to maxOf(yMax, values.max() + padding)
    }

    override fun onDraw(canvas: Canvas) {
        drawnAnnotations?.let { annotations ->
            drawFadingAnnotations(canvas) { annotationRenderer.drawLevelLines(canvas, annotations) }
        }
        super.onDraw(canvas)
    }

    override fun setData(data: LineData?) {
        super.setData(data)
        // A selection names its data set by index, so it cannot stay on data with fewer data sets
        val dataSetCount = data?.dataSetCount ?: 0
        if (highlighted?.any { it.dataSetIndex >= dataSetCount } ==
            true
        ) {
            highlightValue(null, false)
        }
    }

    override fun drawMarkers(canvas: Canvas) {
        super.drawMarkers(canvas)
        drawnAnnotations?.let { annotations ->
            drawFadingAnnotations(canvas) {
                annotationRenderer.drawLabelsAndMarkers(canvas, annotations)
            }
        }
    }

    private inline fun drawFadingAnnotations(canvas: Canvas, draw: () -> Unit) {
        if (annotationsAlpha <= 0f) return
        if (annotationsAlpha >= 1f) return draw()
        val layer = canvas.saveLayerAlpha(null, (annotationsAlpha * 255).toInt())
        draw()
        canvas.restoreToCount(layer)
    }

    /** The dates the axis lays out between [minX] and [maxX] */
    fun axisMarks(minX: Float, maxX: Float): List<AxisMark> {
        rendererXAxis.computeAxis(minX, maxX, false)
        return (0 until xAxis.mEntryCount).map { index ->
            val x = xAxis.mEntries[index]
            AxisMark(x, xAxis.valueFormatter.getFormattedValue(x), maxX - minX, 1f)
        }
    }

    /** The dates on screen, flying or at rest, each with the opacity it has now */
    fun shownAxisMarks(): List<AxisMark> {
        val flight = axisFlight ?: return axisMarks(xAxis.mAxisMinimum, xAxis.mAxisMaximum)
        val span = xAxis.mAxisMaximum - xAxis.mAxisMinimum
        return flight.leaving.map { it.restarting(flight.alphaOf(it, false, span)) } +
            flight.arriving.map { it.restarting(flight.alphaOf(it, true, span)) }
    }

    /** A date under the plot; [restSpan] is the span of the axis that lays it out at rest */
    class AxisMark(val x: Float, val text: String, val restSpan: Float, val startAlpha: Float) {
        fun restarting(alpha: Float) = AxisMark(x, text, restSpan, alpha)
    }

    /**
     * The dates under the plot while the line morphs: the old ones leave and the new ones arrive, each placed by its
     * time in the axis of the moment, and they cross-fade as [progress] goes from 0 to 1
     */
    class AxisFlight(val leaving: List<AxisMark>, val arriving: List<AxisMark>) {
        var progress = 0f

        /**
         * The old dates are gone by mid-morph and the new ones appear over its second half. Either set shows only while
         * it has room: dates closer than about half their spacing at rest, as when a zoom across years squeezes a day's
         * dates together, stay hidden rather than pile up.
         */
        fun alphaOf(mark: AxisMark, isArriving: Boolean, span: Float): Float {
            val room = if (span > 0f) smoothstep(0.45f, 0.85f, mark.restSpan / span) else 1f
            return if (isArriving) {
                (mark.startAlpha + (1 - mark.startAlpha) * smoothstep(0.4f, 1f, progress)) * room
            } else {
                mark.startAlpha * (1 - smoothstep(0f, 0.5f, progress)) * room
            }
        }

        private fun smoothstep(edge0: Float, edge1: Float, value: Float): Float {
            val x = ((value - edge0) / (edge1 - edge0)).coerceIn(0f, 1f)
            return x * x * (3 - 2 * x)
        }
    }

    override fun updateTheme() {
        (renderer as WLineChartViewRenderer).grayColor = WColor.GroupedBackground.color
        invalidate()
    }

    override fun onValueSelected(e: Entry?, h: Highlight?) {
    }

    override fun onNothingSelected() {
    }

    private companion object {
        const val MAX_MARKER_SHARE = 0.25f
    }
}
