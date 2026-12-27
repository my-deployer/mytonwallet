package io.mywallet.app_air.uifutures.viewControllers.futuresPosition.cells

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.uicomponents.drawable.WRippleDrawable
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uicomponents.widgets.stories.StoriesPresentationSource
import io.mywallet.app_air.uifutures.R
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ThemeManager
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha

/** The onboarding stays one tap away at the end of a market, a position and Futures home. */
@SuppressLint("ViewConstructor")
internal class FuturesMarketOnboardingCell(
    context: Context,
    onOpen: (StoriesPresentationSource) -> Unit
) : WCell(context, RecyclerView.LayoutParams(MATCH_PARENT, WRAP_CONTENT)),
    WThemedView {

    private val icon = ImageView(context).apply {
        setImageResource(R.drawable.ic_futures_onboarding_play)
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    private val label = WLabel(context).apply {
        setStyle(15f, WFont.Medium)
        includeFontPadding = false
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        text = LocaleController.getString("How Futures Work")
    }
    private val ripple = WRippleDrawable.create((PILL_HEIGHT / 2f).dp)

    // The same visible space on both sides: before the tip of the triangle and after the text
    private val pill = LinearLayout(context).apply {
        id = R.id.futures_market_onboarding
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPaddingRelative(PILL_INSET.dp, 0, PILL_INSET.dp, 0)
        foreground = ripple
        contentDescription = label.text
        setOnClickListener {
            onOpen(
                StoriesPresentationSource(
                    this,
                    cornerRadius = (PILL_HEIGHT / 2f).dp,
                    // The stories take its picture at rest, without the tap's ripple
                    prepareForPresentation = {
                        isPressed = false
                        jumpDrawablesToCurrentState()
                    },
                    isValid = { isAttachedToWindow }
                )
            )
        }
        addView(icon, LinearLayout.LayoutParams(9.dp, 10.dp))
        addView(
            label,
            LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginStart = 6.dp }
        )
    }

    init {
        addView(pill, LayoutParams(WRAP_CONTENT, PILL_HEIGHT.dp))
        setConstraints {
            toTop(pill)
            toBottom(pill)
            toCenterX(pill)
        }
        configure()
    }

    fun configure(bottomSpacing: Int = 0) {
        setPadding(0, 0, 0, bottomSpacing.dp)
        updateTheme()
    }

    override fun updateTheme() {
        val tint = WColor.Tint.color
        // Twice as strong in the dark theme, where a faint tint barely shows on the black
        val tintAlpha = if (ThemeManager.isDark) DARK_TINT_ALPHA else LIGHT_TINT_ALPHA
        pill.setBackgroundColor(tint.colorWithAlpha(tintAlpha), (PILL_HEIGHT / 2f).dp)
        ripple.rippleColor = tint.colorWithAlpha(31)
        icon.imageTintList = ColorStateList.valueOf(tint)
        label.setTextColor(tint)
    }

    private companion object {
        const val PILL_HEIGHT = 32

        // 20% of the tint in the dark theme and 10% in the light one, out of 255
        const val DARK_TINT_ALPHA = 51
        const val LIGHT_TINT_ALPHA = 26
        const val PILL_INSET = 14
    }
}
