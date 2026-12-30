package io.mywallet.app_air.uicomponents.widgets.chart

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.text.TextPaint
import android.text.TextUtils
import androidx.annotation.ColorInt
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.WDateFormatter
import kotlin.math.max
import kotlin.math.min

/**
 * The bubble beside a selected moment of a chart: a title over rows of a label and a value, and a
 * footer. The title and the footer are notes of [noteTextSize] in lines of [noteLineHeight].
 * [bottomPadding] starts at the baseline of the last line.
 */
class WChartBubble(
    private val radius: Float = 12f.dp,
    private val sidePadding: Float = 10f.dp,
    private val topPadding: Float = 10f.dp,
    private val bottomPadding: Float = 11f.dp,
    private val noteTextSize: Float = 13f.dp,
    private val noteLineHeight: Float = 18f.dp,
    private val rowSpacing: Float = 0f,
    valueFont: WFont = WFont.Bold
) {
    class Row(
        val label: String,
        val value: String,
        @param:ColorInt val valueColor: Int,
        @param:ColorInt val dotColor: Int? = null
    )

    /** [isStacked] puts each value under its label */
    class Content(
        val title: String?,
        val rows: List<Row>,
        val footer: String? = null,
        val isStacked: Boolean = false
    )

    private val textSize = 13f.dp
    private val lineHeight = 18f.dp

    /** Four stacked rows of two lines have to fit the card of a chart */
    private val stackedLineHeight = 16f.dp
    private val offset = 12f.dp
    private val valueGap = 12f.dp
    private val dotSpace = 14f.dp
    private val dotRadius = 4f.dp
    private val backgroundPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        setShadowLayer(8f.dp, 0f, 2f.dp, SHADOW_COLOR)
    }
    private val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val notePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        textSize = noteTextSize
        typeface = WFont.Regular.typeface
    }
    private val textPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        textSize = this@WChartBubble.textSize
        typeface = WFont.Regular.typeface
    }
    private val valuePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        textSize = this@WChartBubble.textSize
        typeface = valueFont.typeface
    }
    private val rect = RectF()

    fun widthOf(content: Content): Float {
        val labelWidth = content.rows.maxOf { textPaint.measureText(it.label) }
        val valueWidth = content.rows.maxOf { valuePaint.measureText(it.value) }
        val rowWidth = if (content.isStacked) {
            max(labelWidth, valueWidth)
        } else {
            labelWidth + valueGap + valueWidth
        }
        val noteWidth = listOfNotNull(content.title, content.footer).maxOfOrNull {
            notePaint.measureText(it)
        }
        return sidePadding * 2 + max(labelLeftOf(content) + rowWidth, noteWidth ?: 0f)
    }

    fun heightOf(content: Content): Float {
        val titleHeight = if (content.title == null) 0f else noteLineHeight + rowSpacing
        val rowLineHeight = lineHeightOf(content)
        val rowHeight = rowLineHeight * (if (content.isStacked) 2 else 1) + rowSpacing
        val rowsBottom = topPadding + titleHeight + content.rows.size * rowHeight
        val lastBaseline = if (content.footer == null) {
            rowsBottom - rowSpacing - rowLineHeight + textSize
        } else {
            rowsBottom + noteTextSize
        }
        return lastBaseline + bottomPadding
    }

    /**
     * The bubble stands [gap] away from [x] inside [bounds], after it where it has room. A bubble
     * wider than [maxWidth] cuts its texts short.
     */
    fun draw(
        canvas: Canvas,
        bounds: RectF,
        x: Float,
        content: Content,
        gap: Float = offset,
        maxWidth: Float = Float.MAX_VALUE
    ) {
        val fullWidth = widthOf(content)
        val width = min(fullWidth, maxWidth)
        val left = if (bounds.right - x - gap >= width) {
            x + gap
        } else {
            max(bounds.left, x - gap - width)
        }
        rect.set(left, bounds.top, left + width, bounds.top + heightOf(content))
        backgroundPaint.color = WColor.Background.color
        canvas.drawRoundRect(rect, radius, radius, backgroundPaint)

        notePaint.color = WColor.SecondaryText.color
        var top = rect.top + topPadding
        content.title?.let {
            val title = if (width < fullWidth) {
                cutShort(it, notePaint, width - sidePadding * 2)
            } else {
                it
            }
            canvas.drawText(title, rect.left + sidePadding, top + noteTextSize, notePaint)
            top += noteLineHeight + rowSpacing
        }
        val labelLeft = rect.left + sidePadding + labelLeftOf(content)
        val rowWidth = rect.right - sidePadding - labelLeft
        val rowLineHeight = lineHeightOf(content)
        // Rounding can leave a row a hair narrower than its text, so only a narrowed bubble cuts it
        val cutsRows = content.isStacked && width < fullWidth
        textPaint.color = WColor.PrimaryText.color
        for (row in content.rows) {
            row.dotColor?.let {
                dotPaint.color = it
                canvas.drawCircle(
                    rect.left + sidePadding + dotRadius,
                    top + textSize - 4.5f.dp,
                    dotRadius,
                    dotPaint
                )
            }
            val label = if (cutsRows) cutShort(row.label, textPaint, rowWidth) else row.label
            canvas.drawText(label, labelLeft, top + textSize, textPaint)
            valuePaint.color = row.valueColor
            if (content.isStacked) {
                top += rowLineHeight
                val value = if (cutsRows) cutShort(row.value, valuePaint, rowWidth) else row.value
                canvas.drawText(value, labelLeft, top + textSize, valuePaint)
            } else {
                val valueLeft = rect.right - sidePadding - valuePaint.measureText(row.value)
                canvas.drawText(row.value, valueLeft, top + textSize, valuePaint)
            }
            top += rowLineHeight + rowSpacing
        }
        content.footer?.let {
            canvas.drawText(it, rect.left + sidePadding, top + noteTextSize, notePaint)
        }
    }

    private fun labelLeftOf(content: Content) =
        if (content.rows.any { it.dotColor != null }) dotSpace else 0f

    private fun lineHeightOf(content: Content) =
        if (content.isStacked) stackedLineHeight else lineHeight

    private fun cutShort(text: String, paint: TextPaint, width: Float) =
        TextUtils.ellipsize(text, paint, width, TextUtils.TruncateAt.END).toString()

    companion object {
        private const val SHADOW_COLOR = 0x33000000
        private const val DAY_PATTERN = "d MMM"
        private const val DAY_WITH_YEAR_PATTERN = "d MMM yyyy"
        private const val YEAR_PATTERN = "yyyy"
        private const val MINUTE_PATTERN = "d MMM yyyy HH:mm"
        private const val TIME_PATTERN = "d MMM, HH:mm"
        private const val TIME_WITH_YEAR_PATTERN = "d MMM yyyy, HH:mm"

        fun formatTime(timestamp: Long): String =
            WDateFormatter.ofActiveLanguage(TIME_PATTERN).format(timestamp)

        /**
         * When a group of activities was made: the day and the time when they share a minute, the
         * day when they share it, or the first and the last day
         */
        fun formatPeriod(start: Long, end: Long): String {
            fun format(pattern: String, timestamp: Long) =
                WDateFormatter.ofActiveLanguage(pattern).format(timestamp)

            fun isSame(pattern: String, first: Long, second: Long) =
                format(pattern, first) == format(pattern, second)

            val isThisYear = isSame(YEAR_PATTERN, end, System.currentTimeMillis())
            val endPattern = if (isThisYear) DAY_PATTERN else DAY_WITH_YEAR_PATTERN
            val endDay = format(endPattern, end)
            return when {
                isSame(MINUTE_PATTERN, start, end) ->
                    if (isThisYear) formatTime(end) else format(TIME_WITH_YEAR_PATTERN, end)

                isSame(DAY_WITH_YEAR_PATTERN, start, end) -> endDay

                isSame(YEAR_PATTERN, start, end) -> "${format(DAY_PATTERN, start)} – $endDay"

                else -> "${format(DAY_WITH_YEAR_PATTERN, start)} – $endDay"
            }
        }
    }
}
