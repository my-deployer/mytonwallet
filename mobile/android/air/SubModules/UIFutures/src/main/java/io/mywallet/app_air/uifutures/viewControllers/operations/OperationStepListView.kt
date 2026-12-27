package io.mywallet.app_air.uifutures.viewControllers.operations

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import androidx.core.view.isGone
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color

/**
 * The plan of an operation on its screen: a row for each step the kind names, with the dot its banner's rail shows,
 * what the kind tells of the step under its name, and the operation's status under the step where it stands. A line
 * joins the dots, in the tint below a step done.
 */
class OperationStepListView(context: Context) :
    LinearLayout(context),
    WThemedView {
    private val dots = OperationStepDots(this)
    private val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = LINE_WIDTH.dp.toFloat()
    }
    private var steps = emptyList<OperationDisplayData.Step>()
    private var shownPhase: OperationDisplayData.Phase? = null
    private val rows = mutableListOf<Row>()

    private class Row(context: Context) : LinearLayout(context) {
        val titleLabel = WLabel(context).apply { setStyle(16f) }
        val detailLabel = WLabel(context).apply { setStyle(14f) }
        val statusLabel = WLabel(context).apply { setStyle(14f) }

        init {
            orientation = VERTICAL
            addView(titleLabel, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            addView(
                detailLabel,
                LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = STATUS_GAP.dp }
            )
            addView(
                statusLabel,
                LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = STATUS_GAP.dp }
            )
        }

        // The middle of the title's first line, which the dot stands beside
        val dotCenterY: Float
            get() {
                val layout = titleLabel.layout ?: return top + titleLabel.height / 2f
                return top + titleLabel.top + titleLabel.paddingTop +
                    (layout.getLineTop(0) + layout.getLineBottom(0)) / 2f
            }
    }

    init {
        orientation = VERTICAL
        setWillNotDraw(false)
    }

    /** The steps without a name stay out of the list */
    fun configure(data: OperationDisplayData) {
        steps = data.steps.filter { it.title.isNotEmpty() }
        shownPhase = data.shownPhase
        // The status shows under the step where the operation stands, the first one not done
        val stop = data.steps.firstOrNull { it.state != OperationDisplayData.StepState.DONE }
        while (rows.size > steps.size) removeView(rows.removeAt(rows.lastIndex))
        while (rows.size < steps.size) {
            val row = Row(context)
            rows.add(row)
            addView(
                row,
                LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                    marginStart = (COLUMN_WIDTH + TEXT_GAP).dp
                    if (rows.size > 1) topMargin = ROW_GAP.dp
                }
            )
        }
        steps.forEachIndexed { index, step ->
            val row = rows[index]
            row.titleLabel.text = step.title
            row.detailLabel.text = step.detail
            row.detailLabel.isGone = step.detail == null
            row.statusLabel.text = data.status
            row.statusLabel.isGone = step.id != stop?.id
        }
        updateTheme()
        requestLayout()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        dots.restartHalo()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (rows.size < steps.size) return
        val column = COLUMN_WIDTH.dp / 2f
        // On the side the rows leave for it
        val cx = if (layoutDirection == LAYOUT_DIRECTION_RTL) width - column else column
        val centers = rows.take(steps.size).map { it.dotCenterY }
        for (index in 1 until steps.size) {
            val isReached = steps[index - 1].state == OperationDisplayData.StepState.DONE
            linePaint.color = if (isReached) dots.tint else dots.track
            canvas.drawLine(cx, centers[index - 1], cx, centers[index], linePaint)
        }
        steps.forEachIndexed { index, step -> dots.draw(canvas, step.state, cx, centers[index]) }
        dots.scheduleHalo(steps.map { it.state })
    }

    override fun updateTheme() {
        dots.updateColors()
        val statusColor = operationStatusColor(shownPhase)
        rows.forEach {
            it.titleLabel.setTextColor(WColor.PrimaryText.color)
            it.detailLabel.setTextColor(WColor.SecondaryText.color)
            it.statusLabel.setTextColor(statusColor)
        }
    }

    // In dp
    private companion object {
        const val COLUMN_WIDTH = 22
        const val TEXT_GAP = 12
        const val ROW_GAP = 18
        const val STATUS_GAP = 2
        const val LINE_WIDTH = 2
    }
}
