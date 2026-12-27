package io.mywallet.app_air.uisettings.viewControllers.notificationSettings.cells

import android.content.Context
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import androidx.appcompat.widget.AppCompatImageView
import androidx.core.view.isGone
import io.mywallet.app_air.icons.R
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.adaptiveFontSize
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.getDrawableCompat

class NotificationSettingsActionCell(context: Context, viewId: Int? = null) :
    WCell(context, LayoutParams(MATCH_PARENT, WRAP_CONTENT)),
    WThemedView {

    private val label = WLabel(context)
    private val arrow = AppCompatImageView(context).apply {
        id = generateViewId()
        scaleX = if (LocaleController.isRTL) -1f else 1f
    }

    init {
        viewId?.let { id = it }
        minHeight = 50.dp
        addView(label, LayoutParams(0, WRAP_CONTENT))
        addView(arrow, LayoutParams(20.dp, 20.dp))
        setConstraints {
            toStart(label, 20f)
            endToStart(label, arrow, 6f)
            toCenterY(label, 10f)
            toEnd(arrow, 16f)
            toCenterY(arrow)
        }
    }

    fun configure(text: String, onTap: (() -> Unit)?) {
        label.text = text
        label.setStyle(if (onTap == null) 14f else adaptiveFontSize())
        setOnClickListener { onTap?.invoke() }
        isClickable = onTap != null
        arrow.isGone = !isClickable
        updateTheme()
    }

    override fun updateTheme() {
        label.setTextColor(if (isClickable) WColor.PrimaryText else WColor.Tint)
        val radius = ViewConstants.BLOCK_RADIUS.dp
        setBackgroundColor(
            WColor.Background.color,
            if (isClickable) 0f else radius,
            if (isClickable) radius else 0f
        )
        if (isClickable) addRippleEffect(WColor.SecondaryBackground.color)
        arrow.setImageDrawable(
            context.getDrawableCompat(R.drawable.ic_menu_arrow_right)?.apply {
                setTint(WColor.PrimaryLightText.color)
            }
        )
    }
}
