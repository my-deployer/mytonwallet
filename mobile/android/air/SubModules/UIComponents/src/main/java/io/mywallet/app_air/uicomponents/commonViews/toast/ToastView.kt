package io.mywallet.app_air.uicomponents.commonViews.toast

import android.content.Context
import android.graphics.Color
import android.text.TextUtils
import android.view.Gravity
import android.view.ViewGroup
import android.widget.ImageView
import androidx.constraintlayout.widget.ConstraintSet
import androidx.core.view.isVisible
import io.mywallet.app_air.uicomponents.drawable.WRippleDrawable
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingDp
import io.mywallet.app_air.uicomponents.glass.GlassFlavor
import io.mywallet.app_air.uicomponents.glass.GlassProviders
import io.mywallet.app_air.uicomponents.glass.WGlassView
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.utils.getDrawableCompat

/**
 * iOS's overlay toast, as Telegram's undo overlay and the toast after a confirmed action: white content on the dark
 * glass, the icon in the middle of the first 50 dp and the text after them on up to two lines, or 16 dp in without an
 * icon
 */
class ToastView(context: Context) :
    WView(context),
    WThemedView {

    companion object {
        /**
         * How far a toast rests above a field or a bar at the bottom of a screen, the Agent's field and the toolbar of the
         * main screens alike, as on iOS
         */
        const val SPACING_ABOVE_BAR_DP = 15

        /** How far a toast rests above the system bar of a screen without a bar at the bottom */
        const val SPACING_ABOVE_SYSTEM_BAR_DP = 8

        private const val CORNER_RADIUS_DP = 25
        private const val MINIMUM_HEIGHT_DP = 50
        private const val ICON_SIZE_DP = 24
        private const val ICON_INSET_DP = (50 - ICON_SIZE_DP) / 2f
        private const val TEXT_START_DP = 16f
        private const val TEXT_END_DP = 24f
        private const val TEXT_VERTICAL_PADDING_DP = 8f
        private const val TEXT_SIZE = 14f

        // iOS's toast action, a light blue that reads on the dark glass whatever the accent is
        private const val ACTION_COLOR = 0xFF66B8FF.toInt()
        private const val ACTION_RIPPLE_COLOR = 0x20FFFFFF
    }

    private val iconView = ImageView(context).apply {
        id = generateViewId()
        scaleType = ImageView.ScaleType.CENTER_INSIDE
    }

    private val textLabel = WLabel(context).apply {
        setStyle(TEXT_SIZE, WFont.Regular)
        setTextColor(WColor.White)
        gravity = Gravity.CENTER_VERTICAL
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
        useCustomEmoji = true
    }

    private val actionRipple = WRippleDrawable.create(16f.dp)

    private val actionLabel = WLabel(context).apply {
        setStyle(16f, WFont.Medium)
        setTextColor(ACTION_COLOR)
        gravity = Gravity.CENTER
        setPaddingDp(8)
        background = actionRipple
    }

    private var glassView: WGlassView? = null
    private var blurRootView: ViewGroup? = null
    private var actionListener: (() -> Unit)? = null

    init {
        isClickable = true
        isFocusable = true
        minHeight = MINIMUM_HEIGHT_DP.dp
        setOnClickListener {}

        addView(iconView, LayoutParams(ICON_SIZE_DP.dp, ICON_SIZE_DP.dp))
        addView(
            actionLabel,
            LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
        )
        addView(
            textLabel,
            LayoutParams(LayoutParams.MATCH_CONSTRAINT, LayoutParams.WRAP_CONTENT)
        )

        setConstraints {
            toCenterY(iconView)
            toStart(iconView, ICON_INSET_DP)

            toCenterY(actionLabel)
            toEnd(actionLabel, 16f)

            toCenterY(textLabel, TEXT_VERTICAL_PADDING_DP)
            startToEnd(textLabel, iconView, ICON_INSET_DP)
            setGoneMargin(textLabel.id, ConstraintSet.START, TEXT_START_DP.dp.toInt())
            toEnd(textLabel, TEXT_END_DP)
        }

        actionLabel.setOnClickListener {
            actionListener?.invoke()
        }

        updateTheme()
    }

    fun configure(toast: ToastManager.Toast, onAction: (() -> Unit)?) {
        with(iconView) {
            isVisible = toast.iconResId != null
            setImageDrawable(
                toast.iconResId?.let { context.getDrawableCompat(it)?.mutate() }
            )
        }
        textLabel.text = toast.text
        with(actionLabel) {
            isVisible = toast.actionTitle != null
            text = toast.actionTitle
        }
        setConstraints {
            clear(textLabel.id, ConstraintSet.END)
            if (toast.actionTitle == null) {
                toEnd(textLabel, TEXT_END_DP)
            } else {
                endToStart(textLabel, actionLabel, 8f)
            }
        }
        actionListener = onAction
        updateTheme()
    }

    fun attachBlurRoot(blurRootView: ViewGroup?) {
        if (this.blurRootView === blurRootView) {
            return
        }
        this.blurRootView = blurRootView
        glassView?.setupWith(blurRootView)
        updateTheme()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (glassView == null) {
            glassView = WGlassView.attachTo(
                this,
                CORNER_RADIUS_DP.dp.toFloat(),
                GlassProviders.overlayToast(),
                blurRootView,
                flavor = GlassFlavor.FROSTED
            ).apply {
                liquidGlass = false
                // The halo copies the toast's wrap-content size, which an empty view takes as all
                // the room the host offers, so the host would grow to the screen and lift the first
                // toast above its top. It starts empty and takes the toast's size once laid out.
                layoutParams = layoutParams.apply {
                    width = 0
                    height = 0
                }
            }
        }
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
    }

    override fun updateTheme() {
        iconView.drawable?.setTint(Color.WHITE)
        textLabel.updateTheme()
        actionRipple.rippleColor = ACTION_RIPPLE_COLOR

        setBackgroundColor(Color.TRANSPARENT, CORNER_RADIUS_DP.dp.toFloat(), clipToBounds = true)
        glassView?.updateTheme()
    }
}
