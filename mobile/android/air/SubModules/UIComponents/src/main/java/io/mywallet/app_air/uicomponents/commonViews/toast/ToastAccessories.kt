package io.mywallet.app_air.uicomponents.commonViews.toast

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Shader
import android.graphics.drawable.Drawable
import android.os.Build
import android.view.View
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.CubicBezierInterpolator
import io.mywallet.app_air.walletbasecontext.DEBUG_MODE
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage

/**
 * The chevron that ends a toast which opens details, in the white of its text, softened: iOS's `chevron.forward` at
 * 14 pt, semibold, 16 dp from the toast's end and 12 dp from the end of its text
 */
object ToastChevron {
    const val TRAILING_INSET_DP = 16
    const val SPACING_DP = 12
    private const val WIDTH_DP = 8f
    private const val HEIGHT_DP = 14f
    private const val STROKE_DP = 2.2f
    private const val OPACITY = 0.55f

    fun makeView(context: Context): View = ChevronView(context)

    private class ChevronView(context: Context) : View(context) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = STROKE_DP.dp
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
            color = Color.argb((OPACITY * 255).toInt(), 255, 255, 255)
        }
        private val path = Path()

        init {
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            setMeasuredDimension(WIDTH_DP.dp.toInt(), HEIGHT_DP.dp.toInt())
        }

        override fun onDraw(canvas: Canvas) {
            val inset = paint.strokeWidth / 2f
            val left = inset + WIDTH_DP.dp * 0.1f
            val right = width - inset
            path.reset()
            // It points toward the end of the line, to the left in a right-to-left language
            if (LocaleController.isRTL) {
                path.moveTo(right, inset)
                path.lineTo(left, height / 2f)
                path.lineTo(right, height - inset)
            } else {
                path.moveTo(left, inset)
                path.lineTo(right, height / 2f)
                path.lineTo(left, height - inset)
            }
            canvas.drawPath(path, paint)
        }
    }
}

/** A band of light that sweeps once across a toast which opens details as it comes, to show it can be tapped */
object ToastShine {
    private const val DURATION_MS = 800L
    private const val BAND_ALPHA = 0.2f
    private const val MIN_BAND_WIDTH_DP = 80
    private const val MAX_BAND_WIDTH_DP = 140
    private const val BAND_WIDTH_SHARE = 0.3f

    // A tenth of a half turn, as iOS slants it
    private const val SLANT_DEGREES = 18f

    /** Sweeps across [view], rounded by [cornerRadius] px, [delayMs] from now */
    fun play(view: View, cornerRadius: Float, delayMs: Long) {
        if (!isMotionAllowed || view.width <= 0 || view.height <= 0) return
        val shine = ShineDrawable(view.width, view.height, cornerRadius)
        view.overlay.add(shine)
        ValueAnimator.ofFloat(0f, 1f).apply {
            duration = DURATION_MS
            startDelay = delayMs
            interpolator = CubicBezierInterpolator.EASE_BOTH
            addUpdateListener { shine.progress = it.animatedValue as Float }
            addListener(object : AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: Animator) {
                    view.overlay.remove(shine)
                }
            })
            start()
        }
    }

    private val isMotionAllowed: Boolean
        get() = WGlobalStorage.getAreAnimationsActive() &&
            (
                !DEBUG_MODE || Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
                    ValueAnimator.areAnimatorsEnabled()
                )

    private class ShineDrawable(width: Int, height: Int, cornerRadius: Float) : Drawable() {
        private val bandWidth = (width * BAND_WIDTH_SHARE)
            .coerceIn(MIN_BAND_WIDTH_DP.dp.toFloat(), MAX_BAND_WIDTH_DP.dp.toFloat())
        private val clip = Path().apply {
            addRoundRect(
                0f,
                0f,
                width.toFloat(),
                height.toFloat(),
                cornerRadius,
                cornerRadius,
                Path.Direction.CW
            )
        }
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            val white = Color.argb((BAND_ALPHA * 255).toInt(), 255, 255, 255)
            shader = LinearGradient(
                -bandWidth / 2f,
                0f,
                bandWidth / 2f,
                0f,
                intArrayOf(Color.TRANSPARENT, white, Color.TRANSPARENT),
                null,
                Shader.TileMode.CLAMP
            )
        }
        private val matrix = Matrix()
        private val toastWidth = width.toFloat()
        private val toastHeight = height.toFloat()

        // From before the start of the toast to past its end, in the direction of reading
        var progress = 0f
            set(value) {
                field = value
                invalidateSelf()
            }

        init {
            setBounds(0, 0, width, height)
        }

        override fun draw(canvas: Canvas) {
            val start = -bandWidth
            val end = toastWidth + bandWidth
            val travel = start + (end - start) * progress
            val x = if (LocaleController.isRTL) toastWidth - travel else travel
            matrix.reset()
            matrix.postRotate(SLANT_DEGREES)
            matrix.postTranslate(x, toastHeight / 2f)
            paint.shader.setLocalMatrix(matrix)
            canvas.save()
            canvas.clipPath(clip)
            canvas.drawRect(0f, 0f, toastWidth, toastHeight, paint)
            canvas.restore()
        }

        override fun setAlpha(alpha: Int) = Unit

        override fun setColorFilter(colorFilter: ColorFilter?) = Unit

        @Deprecated("Deprecated in Java")
        override fun getOpacity(): Int = PixelFormat.TRANSLUCENT
    }
}
