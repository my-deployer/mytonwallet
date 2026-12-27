package io.mywallet.app_air.uifutures.viewControllers.futuresPosition.cells

import android.annotation.SuppressLint
import android.content.Context
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uifutures.R
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.setCardPadding
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toPriceString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.wrapLtrInRtl
import io.mywallet.app_air.uiswap.screens.swap.views.SwapHintView
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition

/** Warns that the price nears the liquidation price, which the lists mark with "!" */
@SuppressLint("ViewConstructor")
internal class FuturesLiquidationNoticeCell(context: Context) :
    WCell(context, RecyclerView.LayoutParams(MATCH_PARENT, WRAP_CONTENT)),
    WThemedView {

    private val noticeView = SwapHintView(context, topPadding = 10, isAlert = true) {}.apply {
        id = R.id.futures_position_liquidation_notice
    }

    init {
        addView(noticeView, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        setConstraints { allEdges(noticeView) }
    }

    fun configure(position: MApiPerpsNativePosition) {
        val price = position.liquidationPrice?.toPriceString(position.asset?.szDecimals)
        setCardPadding(ViewConstants.GAP.dp)
        noticeView.configure(
            title = LocaleController.getString("Liquidation Risk"),
            message = LocaleController.getStringWithKeyValues(
                "\$perps_near_liquidation",
                listOf(
                    "%asset%" to position.symbol,
                    "%price%" to wrapLtrInRtl(price ?: "—")
                )
            ),
            actionTitle = ""
        )
    }

    override fun updateTheme() {
        noticeView.updateTheme()
    }
}
