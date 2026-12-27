package io.mywallet.app_air.uicomponents.widgets.clearSegmentedControl

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.view.ViewGroup
import android.widget.FrameLayout
import io.mywallet.app_air.uicomponents.base.WNavigationBar
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.glass.GlassProviders
import io.mywallet.app_air.uicomponents.glass.WGlassView
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha

/** The glass tabs at the top of the home screen, as every screen that shows tabs in its header shows them */
object HeaderTabs {
    const val HEIGHT = 44
    private const val THUMB_HEIGHT = 36f
    private const val INSET = 4f
    private const val ITEM_HORIZONTAL_PADDING = 20
    private const val MIN_ITEM_HORIZONTAL_PADDING = 10
    private const val THUMB_ALPHA = 31

    /**
     * Tabs keep the design's padding and scroll when they don't fit, rather than narrowing. Tabs
     * that [fitRoom], the room a header leaves between its buttons, narrow to stay whole in it.
     */
    fun create(context: Context, fitRoom: Boolean = false) = WClearSegmentedControl(
        context,
        horizontalPaddingDp = INSET,
        thumbHeightDp = THUMB_HEIGHT,
        itemHorizontalPaddingDp = ITEM_HORIZONTAL_PADDING,
        minItemHorizontalPaddingDp =
            if (fitRoom) MIN_ITEM_HORIZONTAL_PADDING else ITEM_HORIZONTAL_PADDING,
        itemSpacingDp = 0,
        stretchesFilledItems = !fitRoom
    ).apply {
        centersThumb = true
        fillAvailableWidth = fitRoom
        applyColors(this)
    }

    /** The glass under [tabs], which already stand in their parent; [root] is what the glass blurs */
    fun attachGlass(tabs: WClearSegmentedControl, root: ViewGroup?) = WGlassView.attachTo(
        tabs,
        HEIGHT.dp / 2f,
        GlassProviders.pill(WColor.Background),
        root
    )

    fun updateTheme(tabs: WClearSegmentedControl) {
        tabs.setBackgroundColor(Color.TRANSPARENT, HEIGHT.dp / 2f, clipToBounds = true)
        applyColors(tabs)
        tabs.updateTheme()
        tabs.secondaryTextColor = WColor.SecondaryText.color
        tabs.invalidate()
    }

    /**
     * The glass tabs as the title of a navigation bar, which holds one view of their size. Nothing
     * scrolls under them there, so the glass has nothing to blur.
     */
    @SuppressLint("ViewConstructor")
    class TitleView(private val tabs: WClearSegmentedControl) :
        FrameLayout(tabs.context),
        WThemedView {
        private val glass: WGlassView

        init {
            clipChildren = false
            addView(tabs, LayoutParams(LayoutParams.WRAP_CONTENT, HEIGHT.dp))
            glass = attachGlass(tabs, null)
            updateTheme()
        }

        // The glass is larger than the tabs by the rim and the shadow, which stand outside
        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            super.onMeasure(widthMeasureSpec, heightMeasureSpec)
            setMeasuredDimension(tabs.measuredWidth, tabs.measuredHeight)
        }

        override fun onAttachedToWindow() {
            super.onAttachedToWindow()
            generateSequence(parent) { it.parent }
                .takeWhile { it !is WNavigationBar }
                .forEach { (it as? ViewGroup)?.clipChildren = false }
        }

        override fun updateTheme() {
            HeaderTabs.updateTheme(tabs)
            glass.updateTheme()
        }
    }

    private fun applyColors(tabs: WClearSegmentedControl) {
        tabs.paintColor = WColor.Tint.color.colorWithAlpha(THUMB_ALPHA)
        tabs.primaryTextColorOverride = WColor.Tint.color
    }
}
