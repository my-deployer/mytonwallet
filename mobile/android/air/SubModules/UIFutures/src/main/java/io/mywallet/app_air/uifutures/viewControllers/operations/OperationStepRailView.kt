package io.mywallet.app_air.uifutures.viewControllers.operations

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.view.View
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.walletbasecontext.localization.LocaleController

/**
 * The plan of an operation on its banner: a dot for each step, spread from the start of the row to its end and joined
 * by lines, which runs from the start of the line in a right-to-left language too. It is decoration: the banner reads
 * its title and status. The view reaches [OperationStepDots.HALO_ROOM] beyond the row on every side, for the halo.
 */
class OperationStepRailView(context: Context) :
    View(context),
    WThemedView {
    private val dots = OperationStepDots(this)
    private val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = LINE_WIDTH.dp.toFloat()
    }
    private var states = emptyList<OperationDisplayData.StepState>()

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    fun configure(steps: List<OperationDisplayData.Step>) {
        val states = steps.map { it.state }
        if (states == this.states) return
        this.states = states
        invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        setMeasuredDimension(
            MeasureSpec.getSize(widthMeasureSpec),
            (HEIGHT + 2 * OperationStepDots.HALO_ROOM).dp
        )
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        dots.restartHalo()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (states.size < 2) return
        val room = OperationStepDots.HALO_ROOM.dp.toFloat()
        val sizes = states.map(dots::size)
        val gap = (width - 2 * room - sizes.sum()) / (states.size - 1)
        val cy = height / 2f
        // From the start of the line, each dot's leading edge and the line before it
        var edge = room
        val centers = sizes.map { size -> (edge + size / 2).also { edge += size + gap } }
        val isRtl = LocaleController.isRTL
        fun x(offset: Float) = if (isRtl) width - offset else offset
        for (index in 1 until states.size) {
            val isReached = states[index - 1] == OperationDisplayData.StepState.DONE &&
                states[index] != OperationDisplayData.StepState.PENDING
            linePaint.color = if (isReached) dots.tint else dots.track
            canvas.drawLine(
                x(centers[index - 1] + sizes[index - 1] / 2),
                cy,
                x(centers[index] - sizes[index] / 2),
                cy,
                linePaint
            )
        }
        states.forEachIndexed { index, state -> dots.draw(canvas, state, x(centers[index]), cy) }
        dots.scheduleHalo(states)
    }

    override fun updateTheme() {
        dots.updateColors()
    }

    companion object {
        /** The row of dots, in dp, without the room for the halo */
        const val HEIGHT = 12
        private const val LINE_WIDTH = 2
    }
}
