package io.mywallet.app_air.uifutures.viewControllers.futuresOperation

import android.content.Context
import android.graphics.Color
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import io.mywallet.app_air.uicomponents.AnimationConstants
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.exactly
import io.mywallet.app_air.uicomponents.extensions.setPaddingLocalized
import io.mywallet.app_air.uicomponents.glass.GlassFlavor
import io.mywallet.app_air.uicomponents.glass.GlassProviders
import io.mywallet.app_air.uicomponents.glass.WGlassView
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uifutures.R
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color

/**
 * The toast of how an order ended on the dark glass of iOS's overlay toast: its icon in the middle of the first 50 dp
 * and the text in white after them. A tap opens what the toast tells of.
 */
internal class FuturesOrderToastView(context: Context) : FrameLayout(context) {
    private val glass = WGlassView(context).apply {
        flavor = GlassFlavor.FROSTED
        liquidGlass = false
        setRadius(CORNER_RADIUS.dp.toFloat())
        setProvider(GlassProviders.overlayToast())
    }
    private val content = LinearLayout(context).apply {
        gravity = Gravity.CENTER_VERTICAL
        orientation = LinearLayout.HORIZONTAL
    }
    private val icon = ImageView(context)
    private val label = WLabel(context).apply {
        setStyle(14f)
        setTextColor(WColor.White)
        accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
    }

    init {
        id = generateViewId()
        minimumHeight = MINIMUM_HEIGHT.dp
        elevation = 10.dp.toFloat()
        isClickable = true
        setBackgroundColor(Color.TRANSPARENT, CORNER_RADIUS.dp.toFloat(), clipToBounds = true)
        val iconInset = (ICON_BOX - ICON_SIZE) / 2
        content.setPaddingLocalized(iconInset.dp, 10.dp, END_PADDING.dp, 10.dp)
        content.addView(icon, LinearLayout.LayoutParams(ICON_SIZE.dp, ICON_SIZE.dp))
        content.addView(
            label,
            LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply {
                marginStart = (ICON_BOX - iconInset - ICON_SIZE).dp
            }
        )
        addView(glass, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        addView(content, LayoutParams(MATCH_PARENT, WRAP_CONTENT, Gravity.CENTER_VERTICAL))
    }

    fun bind(text: String, isFailure: Boolean) {
        animate().cancel()
        alpha = 1f
        scaleX = 1f
        scaleY = 1f
        translationY = 0f
        updateText(text)
        if (isFailure) {
            // Its own white cross on red
            icon.setImageResource(R.drawable.ic_futures_order_failure)
            icon.clearColorFilter()
        } else {
            icon.setImageResource(R.drawable.ic_futures_order_success)
            icon.setColorFilter(WColor.Green.color)
        }
    }

    fun updateText(text: String) {
        if (label.text.toString() != text) label.text = text
    }

    // It rises from the bottom, as the app's other toasts do
    fun playEntrance() {
        if (!animatesOrderFeedback()) return
        alpha = 0f
        scaleX = 0.9f
        scaleY = 0.9f
        translationY = 10f.dp
        animate().alpha(1f).scaleX(1f).scaleY(1f).translationY(0f)
            .setDuration(AnimationConstants.VERY_QUICK_ANIMATION).start()
    }

    fun playExit(onFinished: () -> Unit) {
        if (!animatesOrderFeedback()) {
            onFinished()
            return
        }
        animate().alpha(0f).translationY(8f.dp)
            .setDuration(AnimationConstants.VERY_QUICK_ANIMATION)
            .withEndAction(onFinished).start()
    }

    // The glass would fill all the height offered, so the content sets it
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        measureChild(content, widthMeasureSpec, heightMeasureSpec)
        super.onMeasure(widthMeasureSpec, maxOf(content.measuredHeight, minimumHeight).exactly)
    }

    override fun onDetachedFromWindow() {
        animate().cancel()
        super.onDetachedFromWindow()
    }

    private companion object {
        const val CORNER_RADIUS = 25
        const val MINIMUM_HEIGHT = 50
        const val ICON_BOX = 50
        const val ICON_SIZE = 20
        const val END_PADDING = 24
    }
}
