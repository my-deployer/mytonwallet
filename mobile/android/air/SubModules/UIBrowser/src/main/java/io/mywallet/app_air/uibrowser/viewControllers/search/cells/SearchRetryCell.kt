package io.mywallet.app_air.uibrowser.viewControllers.search.cells

import android.annotation.SuppressLint
import android.content.Context
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import io.mywallet.app_air.uicomponents.drawable.WRippleDrawable
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.adaptiveFontSize
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color

/** A check of the typed address that failed, with a button that repeats it */
@SuppressLint("ViewConstructor")
internal class SearchRetryCell(context: Context) :
    WCell(context, LayoutParams(MATCH_PARENT, 50.dp)),
    WThemedView {

    private val titleLabel = WLabel(context).apply {
        setStyle(adaptiveFontSize(), WFont.Regular)
        setSingleLine()
        text = LocaleController.getString("Failed to Load")
        setTextColor(WColor.SecondaryText)
    }
    private val buttonRipple = WRippleDrawable.create(16f.dp)
    private val retryButton = WLabel(context).apply {
        setStyle(14f, WFont.Medium)
        text = LocaleController.getString("Retry")
        gravity = Gravity.CENTER
        setTextColor(WColor.Tint)
        setPadding(10.dp, 0, 10.dp, 0)
        background = buttonRipple
    }

    override fun setupViews() {
        super.setupViews()
        addView(titleLabel, LayoutParams(0, WRAP_CONTENT))
        addView(retryButton, LayoutParams(WRAP_CONTENT, 28.dp))
        setConstraints {
            toStart(titleLabel, 20f)
            endToStart(titleLabel, retryButton, 10f)
            toCenterY(titleLabel)
            toEnd(retryButton, 12f)
            toCenterY(retryButton)
        }
        updateTheme()
    }

    fun configure(onRetry: () -> Unit) {
        retryButton.setOnClickListener { onRetry() }
        updateTheme()
    }

    override fun updateTheme() {
        titleLabel.updateTheme()
        retryButton.updateTheme()
        buttonRipple.backgroundColor = WColor.SecondaryBackground.color
        buttonRipple.rippleColor = WColor.BackgroundRipple.color
        setBackgroundColor(WColor.Background.color, 0f, ViewConstants.BLOCK_RADIUS.dp)
    }
}
