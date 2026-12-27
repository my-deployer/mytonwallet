package io.mywallet.app_air.uiswap.screens.tokenTrade.views

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Matrix
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.core.animation.doOnEnd
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import io.mywallet.app_air.uicomponents.AnimationConstants
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.CubicBezierInterpolator
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.widgets.WGradientMaskView
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha
import kotlin.math.ceil

/**
 * The pill above a large amount that shows it in the other unit and switches the input to that
 * unit. On a switch the old conversion rolls up out of the pill, the new one rolls in from below,
 * and the pill's width follows. While the conversion loads, its amount, unit and icon shine as
 * Home's balance does while it updates.
 */
@SuppressLint("ViewConstructor")
class TokenTradeConversionPill(context: Context, onToggle: () -> Unit) :
    LinearLayout(context),
    WThemedView {

    private val label = WLabel(context).apply {
        setStyle(14f, WFont.Medium)
        setSingleLine()
    }
    private val icon = ImageView(context).apply {
        setImageResource(io.mywallet.app_air.icons.R.drawable.ic_switch_24)
        scaleType = ImageView.ScaleType.MATRIX
        imageMatrix = Matrix().apply {
            setScale(17f.dp / drawable.intrinsicWidth, 19.5f.dp / drawable.intrinsicHeight)
            postTranslate((-2.5f).dp, (-1.75f).dp)
        }
    }

    // Weighted so that the icon keeps its place while the pill's width animates
    private val content = LinearLayout(context).apply {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        addView(label, LayoutParams(WRAP_CONTENT, WRAP_CONTENT, 1f))
        addView(icon, LayoutParams(12.dp, 16.dp).apply { marginStart = 4.dp })
    }
    private val shine = WGradientMaskView(content).apply {
        addOnLayoutChangeListener { view, _, _, _, _, oldLeft, oldTop, oldRight, oldBottom ->
            if (view.width != oldRight - oldLeft || view.height != oldBottom - oldTop) {
                setupLayout(width = view.width, height = view.height)
            }
        }
    }
    private var text: CharSequence? = null
    private var isRolling = false
    private var widthAnimator: ValueAnimator? = null

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(8.dp, 0, 8.dp, 0)
        clipToOutline = true
        addView(shine, LayoutParams(WRAP_CONTENT, WRAP_CONTENT, 1f))
        setOnClickListener { onToggle() }
        // TalkBack reads the amount, and then what a tap does
        ViewCompat.replaceAccessibilityAction(
            this,
            AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_CLICK,
            LocaleController.getString("Switch Amount Currency"),
            null
        )
    }

    /**
     * Shows [text], shining while [isStale]; [rollsIn] rolls it in, as when the amount has just
     * switched to the other unit
     */
    fun configure(text: CharSequence?, rollsIn: Boolean, isStale: Boolean = false) {
        contentDescription = text
        this.text = text
        if (rollsIn && isLaidOut && WGlobalStorage.getAreAnimationsActive()) {
            roll()
        } else if (!isRolling) {
            label.text = text
        }
        shine.isLoading = isStale
    }

    override fun updateTheme() {
        background = GradientDrawable().apply {
            cornerRadius = 13f.dp
            setColor(WColor.SecondaryText.color.colorWithAlpha(31))
        }
        label.setTextColor(WColor.SecondaryText.color)
        icon.setColorFilter(WColor.SecondaryText.color)
        // Home's balance shine, in the pill's color
        shine.setupColors(
            intArrayOf(
                WColor.SecondaryText.color.colorWithAlpha(77),
                WColor.SecondaryText.color.colorWithAlpha(179),
                WColor.SecondaryText.color.colorWithAlpha(77)
            )
        )
    }

    private fun roll() {
        val distance = height.toFloat()
        isRolling = true
        animateWidth(text)
        label.animate().cancel()
        label.animate()
            .translationY(-distance)
            .setDuration(AnimationConstants.SUPER_QUICK_ANIMATION)
            .setInterpolator(CubicBezierInterpolator.EASE_IN)
            .withEndAction {
                isRolling = false
                label.text = text
                label.translationY = distance
                label.animate()
                    .translationY(0f)
                    .setDuration(AnimationConstants.VERY_VERY_QUICK_ANIMATION)
                    .setInterpolator(CubicBezierInterpolator.EASE_OUT_QUINT)
                    .withEndAction(null)
                    .start()
            }
            .start()
    }

    private fun animateWidth(text: CharSequence?) {
        val targetWidth = paddingStart + paddingEnd +
            ceil(label.paint.measureText(text?.toString() ?: "")).toInt() +
            (icon.layoutParams as LayoutParams).let { it.width + it.marginStart }
        val layoutParams = layoutParams
        widthAnimator?.cancel()
        widthAnimator = ValueAnimator.ofInt(width, targetWidth).apply {
            duration = AnimationConstants.SUPER_QUICK_ANIMATION +
                AnimationConstants.VERY_VERY_QUICK_ANIMATION
            interpolator = CubicBezierInterpolator.EASE_BOTH
            addUpdateListener {
                layoutParams.width = it.animatedValue as Int
                this@TokenTradeConversionPill.layoutParams = layoutParams
            }
            doOnEnd {
                if (widthAnimator !== it) return@doOnEnd
                widthAnimator = null
                layoutParams.width = WRAP_CONTENT
                this@TokenTradeConversionPill.layoutParams = layoutParams
            }
            start()
        }
    }
}
