package io.mywallet.app_air.uicomponents.widgets.sensitiveDataContainer

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.drawable.Drawable
import android.view.View
import android.view.ViewTreeObserver
import androidx.core.math.MathUtils.clamp
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.walletbasecontext.theme.ThemeManager
import kotlin.math.roundToInt
import kotlin.random.Random

@SuppressLint("ViewConstructor")
class SensitiveDataMaskView(context: Context) : View(context) {

    companion object {
        private val STEPS = arrayOf(
            0.0001f * 0.06f,
            0.0001f * 0.06f,
            0.00001f * 0.06f,
            0.0003f * 0.06f,
            0.0001f * 0.06f,
            0.0025f * 0.06f
        )
        private const val FROM = 0.07f
        private const val TO = 0.25f
        private const val CHANGE_SPEED_INTERVAL = 3000L

        private val SKIN_COLORS = mapOf(
            Skin.LIGHT_THEME to intArrayOf(120, 121, 122),
            Skin.DARK_THEME to intArrayOf(240, 241, 242),
            Skin.GREEN to intArrayOf(83, 163, 13),
            Skin.RED to intArrayOf(255, 59, 48)
        )
    }

    enum class Skin {
        LIGHT_THEME,
        DARK_THEME,
        GREEN,
        RED
    }

    var skin: Skin? = null
        set(value) {
            field = value
            invalidate()
        }

    var foregroundColor: Int? = null
        set(value) {
            field = value
            invalidate()
        }

    var centerDrawable: Drawable? = null
        set(value) {
            field?.callback = null
            field = value
            value?.callback = this
            invalidate()
        }

    var centerDrawableSize = 0
        set(value) {
            field = value
            invalidate()
        }

    private var isIntersecting: Boolean = false
    private var isBackgroundMode: Boolean = false

    private val paint = Paint()

    // Primitive rows and a reused clip: the mask redraws every frame while it animates
    private val opacityMatrix = mutableListOf<FloatArray>()
    private val stepsMatrix = mutableListOf<FloatArray>()
    private val clipPath = Path()
    private val clipRect = RectF()

    private var lastFrameTime: Long = 0
    private var lastSpeedChangeTime: Long = 0
    private var isRendered = false

    private val animator = ValueAnimator.ofFloat(0f, 1f).apply {
        repeatCount = ValueAnimator.INFINITE
        duration = 16
        addUpdateListener { invalidate() }
    }

    // Kept apart from the animator's own state: with system animations off it ends as soon as it starts
    private var isAnimating = false
    private val visibleRect = Rect()

    // A mask on a tab page laid out beside the selected one still counts as shown, so it looks again whether it is
    // on screen each time the window draws
    private val visibilityListener = ViewTreeObserver.OnPreDrawListener {
        setAnimating(isShown && getGlobalVisibleRect(visibleRect))
        true
    }

    var cols = 10
    var rows = 2
    var cellSize = 8.dp
    var cornerRadius = 16f

    init {
        initMask()
    }

    fun initMask(): Boolean {
        val isAlreadyInitialized =
            stepsMatrix.size == rows &&
                ((rows == 0 && cols == 0) || stepsMatrix.firstOrNull()?.size == cols)

        if (isAlreadyInitialized) return false

        opacityMatrix.clear()
        stepsMatrix.clear()

        repeat(rows) {
            opacityMatrix.add(
                FloatArray(cols) { FROM + Random.nextFloat() * (TO - FROM) }
            )
            stepsMatrix.add(
                FloatArray(cols) { STEPS.random() }
            )
        }

        return true
    }

    val calculatedWidth: Int
        get() {
            return cols * cellSize
        }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val width = calculatedWidth
        val height = rows * cellSize
        setMeasuredDimension(width, height)
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)

        if ((!isIntersecting && isRendered) || isBackgroundMode) {
            return
        }

        canvas.save()

        clipRect.set(0f, 0f, width.toFloat(), height.toFloat())
        clipPath.rewind()
        clipPath.addRoundRect(clipRect, cornerRadius, cornerRadius, Path.Direction.CW)

        canvas.clipPath(clipPath)

        val currentTime = System.currentTimeMillis()
        val frameDuration = if (lastFrameTime > 0) currentTime - lastFrameTime else 0
        val shouldChangeSpeed = currentTime - lastSpeedChangeTime >= CHANGE_SPEED_INTERVAL

        if (shouldChangeSpeed || lastSpeedChangeTime == 0L) {
            lastSpeedChangeTime = currentTime
        }

        val currentSkin =
            skin ?: if (ThemeManager.isDark) Skin.DARK_THEME else Skin.LIGHT_THEME
        val colorArray = SKIN_COLORS[currentSkin] ?: SKIN_COLORS.getValue(Skin.LIGHT_THEME)
        val maskColor = foregroundColor
        val maskRed = maskColor?.let { Color.red(it) } ?: colorArray[0]
        val maskGreen = maskColor?.let { Color.green(it) } ?: colorArray[1]
        val maskBlue = maskColor?.let { Color.blue(it) } ?: colorArray[2]

        for (row in 0 until rows) {
            for (col in 0 until cols) {
                if (shouldChangeSpeed) {
                    val step = STEPS.random() * if (stepsMatrix[row][col] < 0) -1 else 1
                    stepsMatrix[row][col] = step
                }

                var nextOpacity = opacityMatrix[row][col]
                nextOpacity += stepsMatrix[row][col] * frameDuration

                if (nextOpacity > TO || nextOpacity < FROM) {
                    stepsMatrix[row][col] = -stepsMatrix[row][col]
                    nextOpacity = clamp(nextOpacity, FROM, TO)
                }

                opacityMatrix[row][col] = nextOpacity

                paint.color = Color.argb(
                    (nextOpacity * 255).roundToInt(),
                    maskRed,
                    maskGreen,
                    maskBlue
                )

                canvas.drawRect(
                    col * cellSize.toFloat(),
                    row * cellSize.toFloat(),
                    (col + 1) * cellSize.toFloat(),
                    (row + 1) * cellSize.toFloat(),
                    paint
                )

                isRendered = true
            }
        }

        centerDrawable?.let { drawable ->
            val size = centerDrawableSize.coerceAtMost(width).coerceAtMost(height)
            if (size > 0) {
                val left = (width - size) / 2
                val top = (height - size) / 2
                drawable.setBounds(left, top, left + size, top + size)
                drawable.draw(canvas)
            }
        }

        canvas.restore()

        lastFrameTime = currentTime
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (isIntersecting) viewTreeObserver.addOnPreDrawListener(visibilityListener)
    }

    override fun onDetachedFromWindow() {
        viewTreeObserver.removeOnPreDrawListener(visibilityListener)
        setAnimating(false)
        super.onDetachedFromWindow()
    }

    /* TODO:: override fun onResume(owner: LifecycleOwner) {
        isBackgroundMode = false
        if (isAttachedToWindow) {
            animator.resume()
        }
    }

    TODO:: override fun onPause(owner: LifecycleOwner) {
        isBackgroundMode = true
        animator.pause()
    }*/

    fun setIntersecting(intersecting: Boolean) {
        if (isIntersecting == intersecting) return
        isIntersecting = intersecting
        if (!isAttachedToWindow) return
        if (intersecting) {
            viewTreeObserver.addOnPreDrawListener(visibilityListener)
        } else {
            viewTreeObserver.removeOnPreDrawListener(visibilityListener)
            setAnimating(false)
        }
    }

    private fun setAnimating(animating: Boolean) {
        if (isAnimating == animating) return
        isAnimating = animating
        if (animating) {
            // The time off screen is no part of the animation, or every cell would jump to its limit
            lastFrameTime = 0
            animator.start()
        } else {
            animator.cancel()
        }
    }
}
