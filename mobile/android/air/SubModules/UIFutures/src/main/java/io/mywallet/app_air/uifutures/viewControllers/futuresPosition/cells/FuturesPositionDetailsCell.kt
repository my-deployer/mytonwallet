package io.mywallet.app_air.uifutures.viewControllers.futuresPosition.cells

import android.annotation.SuppressLint
import android.content.Context
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.toFuturesAmountString
import io.mywallet.app_air.uicomponents.helpers.toFuturesMoneyString
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.setCardPadding
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toCoinAmountString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toFuturesFeeString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toPriceString
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.theme.signColor
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition

@SuppressLint("ViewConstructor")
class FuturesPositionDetailsCell(
    context: Context,
    private val onShowInfo: (title: String, text: String) -> Unit
) : WCell(context, RecyclerView.LayoutParams(MATCH_PARENT, WRAP_CONTENT)),
    WThemedView {

    private val rowsView = LinearLayout(context).apply {
        id = generateViewId()
        orientation = LinearLayout.VERTICAL
    }

    init {
        addView(rowsView, LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        setConstraints {
            allEdges(rowsView)
        }
    }

    // The values change as token rows change theirs
    private val metricRows = FuturesMetricRows(rowsView, onShowInfo)
    private var coin: String? = null

    fun configure(position: MApiPerpsNativePosition) {
        setCardPadding(ViewConstants.GAP.dp)
        // Another position's rows are set at once, the same position's change in place
        val animates = isAttachedToWindow && coin == position.coin
        coin = position.coin
        metricRows.update(metrics(position), animates)
        updateTheme()
    }

    private fun metrics(position: MApiPerpsNativePosition) = listOf(
        FuturesMetric(
            "Invested",
            // With its cents, as a position's value
            position.invested.toFuturesMoneyString(),
            hintKey = "\$perps_invested_hint",
            isSensitiveData = true
        ),
        FuturesMetric(
            "Position Size",
            "${position.positionValue.toFuturesAmountString()} · ${
                position.sizeAmount.toCoinAmountString(
                    position.symbol,
                    position.asset?.szDecimals,
                    position.markPrice
                )
            }",
            hintKey = "\$perps_position_size_details_hint",
            isSensitiveData = true
        ),
        FuturesMetric(
            "Entry Price",
            position.entryPrice?.toPriceString(position.asset?.szDecimals) ?: EMPTY_VALUE,
            hintKey = "\$perps_entry_price_hint"
        ),
        FuturesMetric(
            "Current Price",
            position.markPrice?.toPriceString(position.asset?.szDecimals) ?: EMPTY_VALUE,
            hintKey = "\$perps_current_price_hint"
        ),
        FuturesMetric(
            "Liquidation Price",
            position.liquidationPrice?.toPriceString(position.asset?.szDecimals)
                ?: EMPTY_VALUE,
            hintKey = "\$perps_liquidation_price_hint"
        ),
        FuturesMetric(
            "Funding Payments",
            fundingText(position.fundingReceived),
            hintKey = "\$perps_funding_payments_hint",
            color = position.fundingReceived
                ?.takeIf { it != 0.0 }
                ?.signColor()
                ?: WColor.PrimaryText,
            isSensitiveData = true
        )
    )

    private fun fundingText(fundingReceived: Double?): String {
        val received = fundingReceived ?: return EMPTY_VALUE
        return received.toFuturesFeeString(showPositiveSign = true)
    }

    override fun updateTheme() {
        metricRows.updateTheme()
        rowsView.setBackgroundColor(
            WColor.Background.color,
            ViewConstants.BLOCK_RADIUS.dp,
            clipToBounds = true
        )
    }

    private companion object {
        const val EMPTY_VALUE = "—"
    }
}
