package io.mywallet.app_air.uifutures.viewControllers.operations

import android.animation.ValueAnimator
import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Rect
import android.os.Build
import android.view.View
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha
import kotlin.math.PI

/**
 * The dot of each step of an operation's plan, as the rail on its banner and the list on its screen draw them, in
 * [view]: a small dot for a step done, under way or ahead, a ring for one that waits for the user, a dashed ring for one
 * whose outcome is unknown, and a red dot for one that failed. The step under way has a halo that grows and fades,
 * unless motion is reduced.
 */
internal class OperationStepDots(private val view: View) {
    private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val unknownPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = UNKNOWN_STROKE.dp.toFloat()
        // Even dashes all around the ring, whose stroke runs through its middle
        val dash = 2 * PI.toFloat() * (MARK_SIZE / 2f - UNKNOWN_STROKE / 2f).dp / UNKNOWN_DASHES
        pathEffect = DashPathEffect(floatArrayOf(dash * 0.6f, dash * 0.4f), 0f)
    }
    private val haloPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val visibleRect = Rect()
    private var haloStartNanos = System.nanoTime()

    var tint = 0
        private set

    /** The track of the status ring, which steps ahead and the lines to them take */
    var track = 0
        private set
    private var error = 0
    private var background = 0

    init {
        updateColors()
    }

    fun updateColors() {
        tint = WColor.Tint.color
        track = tint.colorWithAlpha(TRACK_ALPHA)
        error = WColor.Error.color
        background = WColor.Background.color
        view.invalidate()
    }

    /** The width the dot of [state] takes */
    fun size(state: OperationDisplayData.StepState): Float = when (state) {
        OperationDisplayData.StepState.DONE,
        OperationDisplayData.StepState.ACTIVE,
        OperationDisplayData.StepState.PENDING -> DOT_SIZE.dp.toFloat()

        else -> MARK_SIZE.dp.toFloat()
    }

    fun draw(canvas: Canvas, state: OperationDisplayData.StepState, cx: Float, cy: Float) {
        when (state) {
            OperationDisplayData.StepState.DONE,
            OperationDisplayData.StepState.ACTIVE,
            OperationDisplayData.StepState.PENDING -> {
                if (state == OperationDisplayData.StepState.ACTIVE) drawHalo(canvas, cx, cy)
                fillPaint.color =
                    if (state == OperationDisplayData.StepState.PENDING) track else tint
                canvas.drawCircle(cx, cy, DOT_SIZE.dp / 2f, fillPaint)
            }

            OperationDisplayData.StepState.NEEDS_ACTION -> {
                drawInside(canvas, cx, cy)
                ringPaint.color = tint
                ringPaint.strokeWidth = NEEDS_ACTION_STROKE.dp.toFloat()
                canvas.drawCircle(cx, cy, (MARK_SIZE - NEEDS_ACTION_STROKE).dp / 2f, ringPaint)
            }

            OperationDisplayData.StepState.UNKNOWN -> {
                drawInside(canvas, cx, cy)
                unknownPaint.color = tint
                canvas.drawCircle(cx, cy, (MARK_SIZE - UNKNOWN_STROKE).dp / 2f, unknownPaint)
            }

            OperationDisplayData.StepState.FAILED -> {
                fillPaint.color = error
                canvas.drawCircle(cx, cy, MARK_SIZE.dp / 2f, fillPaint)
            }
        }
    }

    /**
     * Asks for the next frame while a halo shows and the view is on screen, which [View.onDraw] calls once it has drawn
     * [states]
     */
    fun scheduleHalo(states: List<OperationDisplayData.StepState>) {
        if (OperationDisplayData.StepState.ACTIVE !in states || !isHaloShown ||
            !view.isAttachedToWindow || !view.isShown
        ) {
            return
        }
        if (view.getGlobalVisibleRect(visibleRect)) {
            view.postInvalidateOnAnimation()
        } else {
            view.postInvalidateDelayed(OFF_SCREEN_CHECK_MS)
        }
    }

    /** The halo starts again from its smallest when the view comes on screen */
    fun restartHalo() {
        haloStartNanos = System.nanoTime()
    }

    // The ring's inside is the background, so a line to the dot stops at its edge
    private fun drawInside(canvas: Canvas, cx: Float, cy: Float) {
        fillPaint.color = background
        canvas.drawCircle(cx, cy, MARK_SIZE.dp / 2f, fillPaint)
    }

    // A ring that grows from 0.6 to 1.4 times its size while it fades, easing out, as a CSS `ease-out` does
    private fun drawHalo(canvas: Canvas, cx: Float, cy: Float) {
        if (!isHaloShown) return
        val elapsed = (System.nanoTime() - haloStartNanos) / 1e6f
        val fraction = elapsed % HALO_PERIOD_MS / HALO_PERIOD_MS
        val eased = 1f - (1f - fraction) * (1f - fraction)
        val scale = HALO_SCALE_FROM + (HALO_SCALE_TO - HALO_SCALE_FROM) * eased
        val alpha = HALO_ALPHA_FROM * (1f - eased)
        haloPaint.color = tint.colorWithAlpha((255 * alpha).toInt())
        haloPaint.strokeWidth = HALO_STROKE.dp * scale
        canvas.drawCircle(cx, cy, (HALO_SIZE - HALO_STROKE).dp / 2f * scale, haloPaint)
    }

    companion object {
        /** How far a halo reaches beyond the row of dots, which the views keep clear */
        const val HALO_ROOM = 8

        private const val DOT_SIZE = 8
        private const val MARK_SIZE = 12
        private const val NEEDS_ACTION_STROKE = 3
        private const val UNKNOWN_STROKE = 2
        private const val UNKNOWN_DASHES = 8

        // A fifth of the tint, as the status ring's track
        private const val TRACK_ALPHA = 51
        private const val HALO_SIZE = 16
        private const val HALO_STROKE = 2
        private const val HALO_SCALE_FROM = 0.6f
        private const val HALO_SCALE_TO = 1.4f
        private const val HALO_ALPHA_FROM = 0.7f
        private const val HALO_PERIOD_MS = 1_400f
        private const val OFF_SCREEN_CHECK_MS = 500L

        /**
         * The halo runs on its own clock, so it stops under reduced motion: the system's animator scale off, or the
         * app's animations
         */
        private val isHaloShown: Boolean
            get() = isOperationMotionAllowed && (
                Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
                    ValueAnimator.areAnimatorsEnabled()
                )
    }
}
