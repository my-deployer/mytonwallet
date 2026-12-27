package io.mywallet.app_air.uicomponents.widgets.stories

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Shader
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.widget.FrameLayout

@SuppressLint("ViewConstructor")
internal class StoryPageView(context: Context, page: StoryPage) : FrameLayout(context) {
    val scene: StorySceneView? = page.makeScene?.invoke(context)

    /** `null` shows the whole view. */
    var sweepOffset: Float? = null
        set(value) {
            field = value
            invalidate()
        }
    var isSweepRTL = false

    /** Only the current page's picture is open to accessibility services. */
    var isCurrent = false
        set(value) {
            field = value
            importantForAccessibility = if (value) {
                IMPORTANT_FOR_ACCESSIBILITY_NO
            } else {
                IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            }
        }
    private val sweepPaint = Paint().apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_IN) }
    private val sweepMatrix = Matrix()
    private var sweepShader: LinearGradient? = null

    init {
        isClickable = false
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        scene?.let { scene ->
            scene.canvas?.let { addView(it, LayoutParams(MATCH_PARENT, MATCH_PARENT)) }
            addView(scene, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        }
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        if (changed) sweepShader = null
    }

    override fun dispatchDraw(canvas: Canvas) {
        val offset = sweepOffset
        if (offset == null || width == 0) {
            super.dispatchDraw(canvas)
            return
        }
        val layer = canvas.saveLayer(0f, 0f, width.toFloat(), height.toFloat(), null)
        super.dispatchDraw(canvas)
        val shader = sweepShader ?: makeSweepShader().also { sweepShader = it }
        sweepMatrix.setTranslate(offset, 0f)
        shader.setLocalMatrix(sweepMatrix)
        sweepPaint.shader = shader
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), sweepPaint)
        canvas.restoreToCount(layer)
    }

    private fun makeSweepShader(): LinearGradient {
        val length = width * 4f
        val colors = intArrayOf(Color.TRANSPARENT, Color.WHITE, Color.WHITE)
        val positions = floatArrayOf(0f, 0.75f, 1f)
        return if (isSweepRTL) {
            LinearGradient(length, 0f, 0f, 0f, colors, positions, Shader.TileMode.CLAMP)
        } else {
            LinearGradient(0f, 0f, length, 0f, colors, positions, Shader.TileMode.CLAMP)
        }
    }
}
