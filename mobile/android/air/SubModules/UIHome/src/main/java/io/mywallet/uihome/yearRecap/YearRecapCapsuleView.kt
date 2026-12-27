package io.mywallet.uihome.yearRecap

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.text.TextUtils
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import io.mywallet.app_air.uicomponents.drawable.WRippleDrawable
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uicomponents.widgets.stories.StoriesPresentationSource
import io.mywallet.app_air.uifutures.R as UIFuturesR
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha

/** Stays on Home in place of the closed banner and opens the same stories. */
@SuppressLint("ViewConstructor")
internal class YearRecapCapsuleView(
    context: Context,
    private val onOpen: (StoriesPresentationSource) -> Unit
) : FrameLayout(context),
    WThemedView {

    private val icon = ImageView(context).apply {
        setImageResource(UIFuturesR.drawable.ic_futures_onboarding_play)
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    private val label = WLabel(context).apply {
        setStyle(14f, WFont.Bold)
        includeFontPadding = false
        setSingleLine()
        ellipsize = TextUtils.TruncateAt.END
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    private val ripple = WRippleDrawable.create(RADIUS.dp)
    private val pill = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPaddingRelative(PILL_INSET.dp, 0, PILL_INSET.dp, 0)
        foreground = ripple
        addView(icon, LinearLayout.LayoutParams(9.dp, 10.dp))
        addView(
            label,
            LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginStart = 5.dp }
        )
    }

    // Taller than the pill, down to the block below, to be easy to tap
    private val button = object : FrameLayout(context) {
        override fun getAccessibilityClassName(): CharSequence = "android.widget.Button"
    }.apply {
        minimumHeight = TAP_HEIGHT.dp
        addView(
            pill,
            LayoutParams(WRAP_CONTENT, PILL_HEIGHT.dp, Gravity.BOTTOM).apply {
                bottomMargin = ViewConstants.GAP.dp
            }
        )
        setOnClickListener { onOpen(makeStoriesSource()) }
    }

    init {
        addView(button, LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER_HORIZONTAL))
        updateTheme()
    }

    fun setTitle(title: String) {
        if (label.text == title) return
        label.text = title
        button.contentDescription = title
    }

    private fun makeStoriesSource(): StoriesPresentationSource = StoriesPresentationSource(
        pill,
        cornerRadius = RADIUS.dp,
        // The stories take its picture at rest, without the tap's ripple
        prepareForPresentation = {
            button.isPressed = false
            pill.jumpDrawablesToCurrentState()
        },
        isValid = { pill.isAttachedToWindow }
    )

    override fun updateTheme() {
        val tint = WColor.Tint.color
        pill.setBackgroundColor(tint.colorWithAlpha(TINT_ALPHA), RADIUS.dp)
        ripple.rippleColor = WColor.TintRipple.color
        icon.imageTintList = ColorStateList.valueOf(tint)
        label.setTextColor(tint)
    }

    private companion object {
        const val PILL_HEIGHT = 30
        const val RADIUS = PILL_HEIGHT / 2f
        const val PILL_INSET = 12
        const val TAP_HEIGHT = 44

        // 10%
        const val TINT_ALPHA = 26
    }
}
