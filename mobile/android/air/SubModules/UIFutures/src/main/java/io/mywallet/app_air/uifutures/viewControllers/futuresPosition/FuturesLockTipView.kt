package io.mywallet.app_air.uifutures.viewControllers.futuresPosition

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import androidx.core.view.isVisible
import io.mywallet.app_air.uicomponents.AnimationConstants
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingDp
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import kotlin.math.hypot
import kotlin.math.min

/**
 * Explains a locked button in a bubble above it, with an arrow pointing at the button: straight sides to a point rounded
 * only slightly, as Telegram's tips point
 */
@SuppressLint("ViewConstructor")
internal class FuturesLockTipView(context: Context) :
    FrameLayout(context),
    WThemedView {

    private val label = WLabel(context).apply {
        setStyle(14f)
        setLineHeight(20f)
        setPaddingDp(14, 10, 14, 10)
        maxWidth = MAX_WIDTH.dp
    }

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val bubbleRect = RectF()
    private val arrowPath = Path()
    private var anchor: View? = null

    init {
        id = generateViewId()
        setWillNotDraw(false)
        isVisible = false
        addView(
            label,
            LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.LEFT or Gravity.TOP).apply {
                bottomMargin = ARROW_HEIGHT.dp
            }
        )
        updateTheme()
    }

    fun show(text: String, anchor: View) {
        label.text = text
        this.anchor = anchor
        animate().cancel()
        isVisible = true
        requestLayout()
        if (WGlobalStorage.getAreAnimationsActive()) {
            alpha = 0f
            animate().alpha(1f).setDuration(AnimationConstants.VERY_QUICK_ANIMATION).start()
        } else {
            alpha = 1f
        }
        announceForAccessibility(text)
    }

    fun hide() {
        if (anchor == null) return
        anchor = null
        animate().cancel()
        if (WGlobalStorage.getAreAnimationsActive()) {
            animate().alpha(0f).setDuration(AnimationConstants.VERY_QUICK_ANIMATION)
                .withEndAction { isVisible = false }
                .start()
        } else {
            isVisible = false
        }
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        val anchor = anchor ?: return
        val location = IntArray(2)
        anchor.getLocationInWindow(location)
        val anchorCenter = location[0] + anchor.width / 2f
        getLocationInWindow(location)
        val arrowCenter = anchorCenter - location[0]
        val maxLeft = (width - label.width).coerceAtLeast(0).toFloat()
        label.translationX = (arrowCenter - label.width / 2f).coerceIn(0f, maxLeft)
        bubbleRect.set(
            label.translationX,
            label.top.toFloat(),
            label.translationX + label.width,
            label.bottom.toFloat()
        )
        val arrowHalf = ARROW_WIDTH.dp / 2f
        val arrowX = arrowCenter.coerceIn(
            bubbleRect.left + RADIUS.dp + arrowHalf,
            bubbleRect.right - RADIUS.dp - arrowHalf
        )
        val arrowHeight = ARROW_HEIGHT.dp.toFloat()
        val pointY = bubbleRect.bottom + arrowHeight
        // How far toward the base the rounding of the point reaches along each side
        val rounding = min(ARROW_TIP_ROUNDING.dp / hypot(arrowHalf, arrowHeight), 1f)
        arrowPath.reset()
        arrowPath.moveTo(arrowX - arrowHalf, bubbleRect.bottom)
        arrowPath.lineTo(arrowX - arrowHalf * rounding, pointY - arrowHeight * rounding)
        arrowPath.quadTo(
            arrowX,
            pointY,
            arrowX + arrowHalf * rounding,
            pointY - arrowHeight * rounding
        )
        arrowPath.lineTo(arrowX + arrowHalf, bubbleRect.bottom)
        arrowPath.close()
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        canvas.drawRoundRect(bubbleRect, RADIUS.dp.toFloat(), RADIUS.dp.toFloat(), paint)
        canvas.drawPath(arrowPath, paint)
        super.onDraw(canvas)
    }

    override fun updateTheme() {
        // Inverted against the screen, so it reads as a tip over the content in both themes
        paint.color = WColor.PrimaryText.color
        label.setTextColor(WColor.Background.color)
        invalidate()
    }

    private companion object {
        const val MAX_WIDTH = 300
        const val RADIUS = 12
        const val ARROW_WIDTH = 16
        const val ARROW_HEIGHT = 8
        const val ARROW_TIP_ROUNDING = 2.5f
    }
}
