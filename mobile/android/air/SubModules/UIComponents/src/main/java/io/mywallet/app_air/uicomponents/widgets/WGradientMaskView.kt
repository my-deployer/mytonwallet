@file:Suppress("ktlint:standard:backing-property-naming")

package io.mywallet.app_air.uicomponents.widgets

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Rect
import android.graphics.Shader
import android.view.View
import android.view.ViewTreeObserver
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import io.mywallet.app_air.uicomponents.AnimationConstants

@SuppressLint("ViewConstructor")
class WGradientMaskView(child: View) : FrameLayout(child.context) {

    private var gradientColors: IntArray = intArrayOf()
    private var _width = 0
    private var _height = 0
    private var _additionalWidth = 0f
    private var segments = 3

    fun setupColors(colors: IntArray) {
        this.gradientColors = colors
        updateGradient()
    }

    fun setupLayout(width: Int? = null, height: Int? = null, parentWidth: Int? = null) {
        this._width = width ?: _width
        this._height = height ?: _height
        this._additionalWidth = parentWidth?.let {
            (parentWidth - _width).coerceAtLeast(0) / 2f
        } ?: _additionalWidth
        updateGradient()
    }

    var isLoading: Boolean = false
        set(value) {
            if (field == value) return
            field = value
            updateAnimationState(animated = true)
        }

    var isAnimationAllowed: Boolean = true
        set(value) {
            if (field == value) return
            field = value
            updateAnimationState(animated = false)
        }

    /** Keeps the shimmer as it is, neither moving nor starting nor stopping, while the view itself moves */
    var isHeld: Boolean = false
        set(value) {
            if (field == value) return
            field = value
            if (value) {
                animator.pause()
            } else {
                animator.resume()
                updateAnimationState(animated = true)
            }
        }

    // A neighbouring tab can stay attached and shown while outside the window
    private val visibleRect = Rect()
    private val visibilityListener = ViewTreeObserver.OnPreDrawListener {
        if (isLoading && isAnimationAllowed && !isHeld) updateVisibility(animated = false)
        true
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        updateAnimationState(animated = false)
    }

    override fun onDetachedFromWindow() {
        onDestroy()
        super.onDetachedFromWindow()
    }

    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility)
        if (visibility != VISIBLE) stopMasking(animated = false)
    }

    private fun updateAnimationState(animated: Boolean) {
        if (!isAttachedToWindow) return
        viewTreeObserver.removeOnPreDrawListener(visibilityListener)
        if (isHeld) return
        if (isLoading && isAnimationAllowed) {
            viewTreeObserver.addOnPreDrawListener(visibilityListener)
            updateVisibility(animated)
        } else {
            stopMasking(animated && isAnimationAllowed)
        }
    }

    private fun updateVisibility(animated: Boolean) {
        if (windowVisibility == VISIBLE && isShown && getGlobalVisibleRect(visibleRect)) {
            startMasking(animated)
        } else {
            stopMasking(animated = false)
        }
    }

    private val animator: ValueAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = AnimationConstants.SLOW_ANIMATION
        repeatMode = ValueAnimator.RESTART
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()

        addUpdateListener { animation ->
            val progress = animation.animatedValue as Float
            updateShader(progress)
        }
    }

    private var linearGradient: LinearGradient? = null
    private val gradientMatrix = Matrix()
    private val gradientPaint = Paint().apply {
        xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_IN)
    }
    private val contentFadePaint = Paint().apply {
        xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_IN)
    }
    private val addLayerPaint = Paint().apply {
        xfermode = PorterDuffXfermode(PorterDuff.Mode.ADD)
    }
    private var isAnimating = false
    private var fadeAlpha = 0f
    private var fadeAnimator: ValueAnimator? = null

    init {
        addView(child)
        clipChildren = false
        clipToPadding = false
        setWillNotDraw(false)
    }

    fun updateGradient() {
        if (!isAnimating) return
        if (_width <= 0 || _height <= 0 || gradientColors.size != segments) return

        val positions = FloatArray(segments) { i ->
            i.toFloat() / (segments - 1)
        }

        animator.duration = AnimationConstants.SLOW_ANIMATION * segments * 2

        linearGradient = LinearGradient(
            0f,
            0f,
            _width.toFloat(),
            _height.toFloat(),
            gradientColors,
            positions,
            Shader.TileMode.MIRROR
        ).apply { setLocalMatrix(gradientMatrix) }

        gradientPaint.shader = linearGradient
    }

    private fun updateShader(progress: Float) {
        gradientMatrix.setTranslate(progress * 2 * _width, progress * 2 * _height)
        linearGradient?.setLocalMatrix(gradientMatrix)
        invalidate()
    }

    private var isFadingOut = false

    private fun startMasking(animated: Boolean) {
        if (isAnimating && !isFadingOut) return
        isAnimating = true
        isFadingOut = false
        updateGradient()
        if (!animator.isRunning) animator.start()
        if (animated) {
            animateFadeTo(1f, onEnd = null)
        } else {
            cancelFade()
            fadeAlpha = 1f
            invalidate()
        }
    }

    private fun stopMasking(animated: Boolean) {
        if (!isAnimating) return
        if (!animated) {
            cancelFade()
            finishStop()
            return
        }
        if (isFadingOut) return
        isFadingOut = true
        animateFadeTo(0f) {
            finishStop()
        }
    }

    private fun finishStop() {
        isFadingOut = false
        isAnimating = false
        fadeAlpha = 0f
        animator.cancel()
        gradientPaint.shader = null
        invalidate()
    }

    private fun cancelFade() {
        fadeAnimator?.removeAllListeners()
        fadeAnimator?.cancel()
        fadeAnimator = null
    }

    private fun animateFadeTo(target: Float, onEnd: (() -> Unit)?) {
        cancelFade()
        fadeAnimator = ValueAnimator.ofFloat(fadeAlpha, target).apply {
            duration = AnimationConstants.VERY_QUICK_ANIMATION
            addUpdateListener { animation ->
                fadeAlpha = animation.animatedValue as Float
                invalidate()
            }
            if (onEnd != null) {
                addListener(object : AnimatorListenerAdapter() {
                    override fun onAnimationEnd(animation: Animator) {
                        onEnd()
                    }
                })
            }
            start()
        }
    }

    override fun dispatchDraw(canvas: Canvas) {
        if (!isAnimating || fadeAlpha <= 0f || gradientPaint.shader == null) {
            super.dispatchDraw(canvas)
            return
        }

        val child = getChildAt(0)
        val left = -_additionalWidth
        val top = -child.height.toFloat()
        val right = (width + _additionalWidth)
        val bottom = (height + child.height).toFloat()

        val gradientAlpha = (255 * fadeAlpha).toInt()
        val saveCount = canvas.saveLayer(left, top, right, bottom, null)
        try {
            super.dispatchDraw(canvas)
            if (gradientAlpha < 255) {
                // The content fades out under the gradient that fades in. The two add up: drawn over
                // each other, they would dim the content below the gradient halfway
                contentFadePaint.alpha = 255 - gradientAlpha
                canvas.drawRect(left, top, right, bottom, contentFadePaint)
                canvas.saveLayer(left, top, right, bottom, addLayerPaint)
                super.dispatchDraw(canvas)
            }
            gradientPaint.alpha = gradientAlpha
            canvas.drawRect(left, top, right, bottom, gradientPaint)
        } finally {
            canvas.restoreToCount(saveCount)
        }
    }

    fun onDestroy() {
        viewTreeObserver.removeOnPreDrawListener(visibilityListener)
        stopMasking(animated = false)
    }
}
