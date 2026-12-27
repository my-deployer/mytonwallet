package io.mywallet.app_air.uifutures.viewControllers.futuresPosition.cells

import android.annotation.SuppressLint
import android.content.Context
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.futuresShownProfitLoss
import io.mywallet.app_air.uicomponents.helpers.typeface
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.image.WCustomImageView
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WEvaporateLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.balance.WBalanceView
import io.mywallet.app_air.uicomponents.widgets.sensitiveDataContainer.WSensitiveDataContainer
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.BALANCE_CURRENCY_SIZE
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.BALANCE_DECIMALS_SIZE
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.BALANCE_PRIMARY_SIZE
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.balanceChangeColor
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.formatPnlChange
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.futuresBalanceConfig
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.setAnimatedText
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import java.math.RoundingMode

@SuppressLint("ViewConstructor")
class FuturesPositionHeaderCell(context: Context) :
    WCell(context, RecyclerView.LayoutParams(MATCH_PARENT, WRAP_CONTENT)),
    WThemedView {

    private var position: MApiPerpsNativePosition? = null

    private val iconView = WCustomImageView(context)

    // The value rolls to a new amount as the Home balance does, and the P&L as token rows change
    private val valueLabel = WBalanceView(context).apply {
        primarySize = BALANCE_PRIMARY_SIZE
        currencySize = BALANCE_CURRENCY_SIZE
        decimalsSize = BALANCE_DECIMALS_SIZE
        typeface = WFont.Balance.typeface
        defaultHeight = VALUE_HEIGHT.dp
        clipChildren = false
        clipToPadding = false
        setOnClickListener { WGlobalStorage.toggleSensitiveDataHidden() }
    }

    private val pnlLabel = WEvaporateLabel(context).apply {
        setStyle(16f, WFont.Medium)
        setSingleLine()
    }

    // Whether the values being set replace the ones of the same position, which they then animate to
    private var animatesValues = false

    private val valueView = WSensitiveDataContainer(
        valueLabel,
        WSensitiveDataContainer.MaskConfig(
            16,
            4,
            Gravity.CENTER,
            protectContentLayoutSize = false,
            hero = WSensitiveDataContainer.HeroConfig(
                196f,
                30f,
                globalReveal = true,
                softwareSnapshot = true
            )
        )
    ).apply {
        id = generateViewId()
        clipChildren = false
        clipToPadding = false
    }

    private val pnlView = WSensitiveDataContainer(
        pnlLabel,
        WSensitiveDataContainer.MaskConfig(
            16,
            3,
            Gravity.CENTER,
            protectContentLayoutSize = false,
            hero = WSensitiveDataContainer.HeroConfig(130f, 26f, softwareSnapshot = true)
        )
    ).apply {
        id = generateViewId()
        clipChildren = false
        clipToPadding = false
    }

    init {
        clipChildren = false
        clipToPadding = false
        addView(iconView, LayoutParams(ICON_SIZE.dp, ICON_SIZE.dp))
        addView(valueView, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        addView(pnlView, LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        setConstraints {
            toTop(iconView, 4f)
            toCenterX(iconView)
            topToBottom(valueView, iconView, 12f)
            toCenterX(valueView)
            topToBottom(pnlView, valueView, 4f)
            toCenterX(pnlView)
            toBottom(pnlView, 24f)
        }
    }

    fun configure(position: MApiPerpsNativePosition) {
        animatesValues = isAttachedToWindow && this.position?.coin == position.coin
        this.position = position
        position.image?.let {
            iconView.set(Content.ofIcon(it, position.asset?.isRwaStock == true))
        } ?: iconView.clear()
        showValues()
        animatesValues = false
    }

    override fun updateTheme() {
        // The drawn amount and the animated label take their colors when their values are set
        valueLabel.updateTheme()
        showValues()
    }

    private fun showValues() {
        val position = position ?: return
        // Cents cut down, as the balance on Home shows them
        valueLabel.animateText(
            futuresBalanceConfig(position.value, animatesValues, RoundingMode.DOWN)
        )
        val pnl = futuresShownProfitLoss(position.value, position.invested)
        pnlLabel.setTextColor(balanceChangeColor(pnl.toDouble()))
        val pnlText = formatPnlChange(pnl, position.returnOnEquity)
        if (animatesValues) {
            pnlLabel.setAnimatedText(pnlText, true)
        } else {
            pnlLabel.animateText(pnlText, false)
        }
        valueView.setHeroColors(WColor.PrimaryText.color)
        // Hidden, the P&L is masked in a neutral color, which can't tell a profit from a loss
        pnlView.setHeroColors(WColor.SecondaryText.color)
    }

    private companion object {
        const val ICON_SIZE = 80
        const val VALUE_HEIGHT = 48
    }
}
