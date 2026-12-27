package io.mywallet.app_air.uisettings.viewControllers.debugMenu

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewOutlineProvider
import android.widget.FrameLayout
import androidx.constraintlayout.widget.ConstraintLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.CubicBezierInterpolator
import io.mywallet.app_air.walletbasecontext.DEBUG_MODE
import java.lang.ref.WeakReference
import kotlin.math.abs

/**
 * A bubble over every screen of a debug build that opens the demo menu, where the states of Futures, of long
 * operations and of the end of a confirmed action play on sample data. It can be dragged anywhere and rests at the
 * nearer side; the debug menu turns it off. E2E runs, which turn system animations off, go without it.
 */
object DemoBubble {
    private const val PREFERENCES = "debug"
    private const val ENABLED_KEY = "demoBubble"

    /** The demo menu's first screen, which Futures provides */
    var makeMenu: ((Context) -> WViewController)? = null

    private var bubbleRef: WeakReference<DemoBubbleLayer>? = null

    fun isEnabled(context: Context): Boolean =
        context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
            .getBoolean(ENABLED_KEY, true)

    fun setEnabled(context: Context, isEnabled: Boolean) {
        context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit()
            .putBoolean(ENABLED_KEY, isEnabled)
            .apply()
        bubbleRef?.get()?.visibility = if (isEnabled) View.VISIBLE else View.GONE
    }

    /** Puts the bubble over [window], once */
    fun start(window: WWindow) {
        if (!DEBUG_MODE) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !ValueAnimator.areAnimatorsEnabled()
        ) {
            return
        }
        val current = bubbleRef?.get()
        if (current != null && current.parent === window.windowView) return
        val layer = DemoBubbleLayer(window).apply {
            visibility = if (isEnabled(window)) View.VISIBLE else View.GONE
        }
        bubbleRef = WeakReference(layer)
        window.windowView.addView(
            layer,
            ConstraintLayout.LayoutParams(
                ConstraintLayout.LayoutParams.MATCH_PARENT,
                ConstraintLayout.LayoutParams.MATCH_PARENT
            )
        )
    }

    internal fun openMenu(window: WWindow) {
        if (!DEBUG_MODE) return
        val makeMenu = makeMenu ?: return
        if (window.topViewController is DemoListVC) return
        val navigation = WNavigationController(
            window,
            WNavigationController.PresentationConfig.PreferredFullScreen
        )
        navigation.setRoot(makeMenu(window))
        window.present(navigation)
    }
}

/** Covers the window, but only the bubble takes touches; the app under it takes the rest */
@SuppressLint("ViewConstructor")
private class DemoBubbleLayer(private val window: WWindow) : FrameLayout(window) {
    private val bubble = BubbleView(context)
    private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
    private var isDragging = false
    private var downX = 0f
    private var downY = 0f
    private var startX = 0f
    private var startY = 0f
    private var hasRested = false

    init {
        id = generateViewId()
        // Over the app, its sheets and the toasts, under the touch blocker of transitions
        translationZ = LAYER_Z
        outlineProvider = null
        clipChildren = false
        addView(bubble, LayoutParams(SIZE_DP.dp, SIZE_DP.dp))
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN && !isOverBubble(event)) return false
        return handleTouch(event)
    }

    private fun isOverBubble(event: MotionEvent): Boolean =
        event.x >= bubble.x && event.x <= bubble.x + bubble.width &&
            event.y >= bubble.y && event.y <= bubble.y + bubble.height

    private fun handleTouch(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                bubble.animate().cancel()
                isDragging = false
                downX = event.rawX
                downY = event.rawY
                startX = bubble.x
                startY = bubble.y
            }

            MotionEvent.ACTION_MOVE -> {
                val dx = event.rawX - downX
                val dy = event.rawY - downY
                if (!isDragging && (abs(dx) > touchSlop || abs(dy) > touchSlop)) isDragging = true
                if (isDragging) {
                    bubble.x = startX + dx
                    bubble.y = startY + dy
                }
            }

            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                if (isDragging) {
                    rest(animated = true)
                } else if (event.actionMasked == MotionEvent.ACTION_UP) {
                    DemoBubble.openMenu(window)
                }
                isDragging = false
            }
        }
        return true
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        // A turn or a resize keeps it inside the window, at its side
        if (!hasRested) {
            hasRested = true
            bubble.x = Float.MAX_VALUE
            bubble.y = height / 2f - bubble.height / 2f
        }
        if (changed) rest(animated = false)
    }

    // The nearest place at the left or the right side inside the safe area
    private fun rest(animated: Boolean) {
        val types = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        val insets = ViewCompat.getRootWindowInsets(this)?.getInsets(types)
        val margin = MARGIN_DP.dp
        val minX = (insets?.left ?: 0) + margin
        val maxX = width - (insets?.right ?: 0) - margin - bubble.width
        val minY = (insets?.top ?: 0) + margin
        val maxY = height - (insets?.bottom ?: 0) - margin - bubble.height
        if (maxX < minX || maxY < minY) return
        val x = if (bubble.x + bubble.width / 2f < width / 2f) minX else maxX
        val y = bubble.y.coerceIn(minY.toFloat(), maxY.toFloat())
        if (!animated) {
            bubble.x = x.toFloat()
            bubble.y = y
            return
        }
        bubble.animate()
            .x(x.toFloat())
            .y(y)
            .setDuration(REST_DURATION_MS)
            .setInterpolator(CubicBezierInterpolator.EASE_OUT)
            .start()
    }

    private companion object {
        const val SIZE_DP = 48
        const val MARGIN_DP = 8
        const val REST_DURATION_MS = 300L
        const val LAYER_Z = 10_000f
    }
}

/** A dark round button with the sliders of a settings glyph */
private class BubbleView(context: Context) : View(context) {
    private val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        strokeWidth = LINE_WIDTH_DP.dp.toFloat()
        strokeCap = Paint.Cap.ROUND
    }
    private val knobPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE }

    init {
        background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(Color.argb(BACKGROUND_ALPHA, 0, 0, 0))
        }
        outlineProvider = object : ViewOutlineProvider() {
            override fun getOutline(view: View, outline: Outline) {
                outline.setOval(0, 0, view.width, view.height)
            }
        }
        elevation = ELEVATION_DP.dp.toFloat()
        contentDescription = "Demo"
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
    }

    override fun onDraw(canvas: Canvas) {
        val half = LINE_HALF_LENGTH_DP.dp.toFloat()
        val spacing = LINE_SPACING_DP.dp.toFloat()
        val centerX = width / 2f
        val centerY = height / 2f
        // Three sliders, their knobs at different places
        for ((index, knob) in KNOB_POSITIONS.withIndex()) {
            val y = centerY + (index - 1) * spacing
            canvas.drawLine(centerX - half, y, centerX + half, y, linePaint)
            canvas.drawCircle(centerX + knob * half, y, KNOB_RADIUS_DP.dp, knobPaint)
        }
    }

    private companion object {
        const val BACKGROUND_ALPHA = 178
        const val ELEVATION_DP = 6
        const val LINE_WIDTH_DP = 2
        const val LINE_HALF_LENGTH_DP = 9
        const val LINE_SPACING_DP = 6
        const val KNOB_RADIUS_DP = 2.5f
        val KNOB_POSITIONS = floatArrayOf(-0.4f, 0.45f, -0.1f)
    }
}
