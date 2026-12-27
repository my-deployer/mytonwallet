package io.mywallet.app_air.uicomponents.commonViews.cells.activity

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import androidx.annotation.DrawableRes
import io.mywallet.app_air.icons.R
import io.mywallet.app_air.uicomponents.extensions.GradientDrawables
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.toFuturesAmountString
import io.mywallet.app_air.uicomponents.helpers.toFuturesMoneyString
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha
import io.mywallet.app_air.walletcore.moshi.MApiPerpsActivityType
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFill
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.MApiTransaction
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_LEVERAGE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN_REMOVAL
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_REDUCE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_WITHDRAW
import io.mywallet.app_air.walletcore.stores.PerpsStore
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * How a Futures trade lists, alike in the wallet's activity, the Futures history and a position's history: its icon, and
 * on the right what it put in, or the profit or loss it realized after fees, with what that amount is under it
 */
object PerpsActivityRow {
    /** What a row of Futures activity stands for, which picks its icon */
    enum class Kind { OPEN, INCREASE, REDUCE, CLOSE, LIQUIDATION, LEVERAGE, DEPOSIT, WITHDRAWAL }

    /**
     * The icon of a row of Futures activity, which this one place picks for every list, banner and screen. A trade of a
     * short position shows its chart falling, and money into Futures goes up while money out of them comes down, as on
     * iOS and Classic.
     */
    @DrawableRes
    fun icon(kind: Kind, side: MApiPerpsSide? = null): Int {
        if (side == MApiPerpsSide.SHORT) SHORT_TRADE_ICONS[kind]?.let { return it }
        return when (kind) {
            Kind.OPEN -> R.drawable.ic_act_perps_open
            Kind.INCREASE -> R.drawable.ic_act_perps_increase
            Kind.REDUCE -> R.drawable.ic_act_perps_reduce
            Kind.CLOSE -> R.drawable.ic_act_perps_close
            Kind.LIQUIDATION -> R.drawable.ic_act_perps_liquidation
            Kind.LEVERAGE -> R.drawable.ic_act_perps_leverage
            Kind.DEPOSIT -> R.drawable.ic_act_perps_withdrawal
            Kind.WITHDRAWAL -> R.drawable.ic_act_perps_deposit
        }
    }

    private val SHORT_TRADE_ICONS = mapOf(
        Kind.OPEN to R.drawable.ic_act_perps_open_short,
        Kind.INCREASE to R.drawable.ic_act_perps_increase_short,
        Kind.REDUCE to R.drawable.ic_act_perps_reduce_short,
        Kind.CLOSE to R.drawable.ic_act_perps_close_short
    )

    fun kind(type: MApiPerpsActivityType): Kind = when (type) {
        MApiPerpsActivityType.OPENED -> Kind.OPEN
        MApiPerpsActivityType.INCREASED, MApiPerpsActivityType.MARGIN -> Kind.INCREASE
        MApiPerpsActivityType.REDUCED -> Kind.REDUCE
        MApiPerpsActivityType.CLOSED -> Kind.CLOSE
        MApiPerpsActivityType.LIQUIDATED -> Kind.LIQUIDATION
    }

    fun kind(fill: MApiPerpsFill): Kind = when {
        isLiquidation(fill) -> Kind.LIQUIDATION
        fill.eventKind == PERPS_QUOTE_MARGIN_REMOVAL -> Kind.REDUCE
        else -> kind(fill.activityType)
    }

    /** The kind of an order by the kind of its quote; none for one that changes nothing */
    fun orderKind(quoteKind: String): Kind? = when (quoteKind) {
        PERPS_QUOTE_OPEN -> Kind.OPEN
        PERPS_QUOTE_INCREASE, PERPS_QUOTE_MARGIN -> Kind.INCREASE
        PERPS_QUOTE_REDUCE, PERPS_QUOTE_MARGIN_REMOVAL -> Kind.REDUCE
        PERPS_QUOTE_CLOSE -> Kind.CLOSE
        PERPS_QUOTE_LEVERAGE -> Kind.LEVERAGE
        PERPS_QUOTE_WITHDRAW -> Kind.WITHDRAWAL
        else -> null
    }

    /**
     * Red behind a liquidation, and behind a failed trade as behind a failed swap, and green behind a withdrawal to the
     * wallet, as behind a received transfer
     */
    fun iconBackground(kind: Kind, isFailed: Boolean): GradientDrawable = when {
        kind == Kind.LIQUIDATION || isFailed -> GradientDrawables.redDrawable
        kind == Kind.WITHDRAWAL -> GradientDrawables.greenDrawable
        else -> GradientDrawables.blueDrawable
    }

    /** A reduction a liquidation forced shows as a liquidation, as the whole one does */
    fun isLiquidation(fill: MApiPerpsFill): Boolean =
        fill.activityType == MApiPerpsActivityType.LIQUIDATED || fill.isPartialLiquidation == true

    /**
     * As on iOS: an opening or an increase shows what it put in where the journal tells it, or else what it traded, and a
     * reduce, a close or a liquidation the profit or loss it realized. A failed trade shows what it was to trade, as on
     * Classic, since its subtitle tells that it failed. Margin transfers show the amount in the base currency.
     */
    fun amount(fill: MApiPerpsFill): String {
        if (fill.activityType == MApiPerpsActivityType.MARGIN) {
            return fill.marginAmount?.toDoubleOrNull()?.toFuturesAmountString() ?: "—"
        }
        if (fill.isFailed) return fill.tradeNotional.toFuturesAmountString()
        return when (fill.activityType) {
            MApiPerpsActivityType.OPENED,
            MApiPerpsActivityType.INCREASED ->
                // Invested keeps its cents, as on the position
                fill.invested?.toFuturesMoneyString() ?: fill.tradeNotional.toFuturesAmountString()

            MApiPerpsActivityType.REDUCED,
            MApiPerpsActivityType.CLOSED ->
                fill.realizedPnl?.let(::profitLossText) ?: "—"

            // With the sign of the loss, as on iOS and Classic
            MApiPerpsActivityType.LIQUIDATED ->
                fill.realizedPnl?.let(::profitLossText) ?: abs(fill.amount).toFuturesAmountString()

            MApiPerpsActivityType.MARGIN -> "—"
        }
    }

    /** A profit is green, and a loss reads in the text color, as a sent transfer does */
    fun amountColor(fill: MApiPerpsFill): WColor {
        val pnl = fill.realizedPnl?.takeIf { !fill.isFailed && fill.realizesProfitLoss }
        return pnl?.let(::profitLossColor) ?: WColor.PrimaryText
    }

    /** What the amount is */
    fun captionKey(fill: MApiPerpsFill): String? = when {
        fill.isFailed || fill.activityType == MApiPerpsActivityType.MARGIN -> null

        fill.realizesProfitLoss ->
            fill.realizedPnl?.let(::profitLossCaptionKey) ?: "Profit and Loss"

        isOpening(fill) && fill.invested != null -> "Invested"

        else -> "Trade Size"
    }

    /** A swap deposit's wallet amount is in the origin token. Only its credit and the reviewed margin are in USDC. */
    fun transferUsd(perps: MApiTransaction.Perps): Double? {
        if (!perps.hasWalletLeg) return null
        return when {
            perps.tokenId == PERPS_PAYMENT_TOKEN_ID -> perps.amount.toDoubleOrNull()
            perps.isDeposit -> perps.deposit?.creditedAmount?.toDoubleOrNull()
            else -> null
        }
    }

    /** Once the order ends, only the fill can tell how much went into the position. */
    fun expectedInvested(perps: MApiTransaction.Perps, accountId: String): Double? {
        val type = perps.operation?.tradeType
        val isInvesting = type == MApiPerpsActivityType.OPENED ||
            type == MApiPerpsActivityType.INCREASED
        if (!isInvesting || !perps.isUnderWay) return null
        return PerpsStore.reviewedQuote(accountId, perps.operation?.orderId)?.expectedInvested
            ?: perps.deposit?.creditedAmount?.toDoubleOrNull()
            ?: transferUsd(perps)
    }

    /** The result a trade realized or a pending close expects */
    fun profitLossText(value: Double): String = value.toFuturesAmountString(showPositiveSign = true)

    /** A profit is green, and a loss reads in the text color, as a sent transfer does */
    fun profitLossColor(value: Double): WColor = if (value > 0) WColor.Green else WColor.PrimaryText

    fun profitLossCaptionKey(value: Double): String = if (value < 0) "Loss" else "Profit"

    /** A profit or a loss the review expects, until the trade tells the real one, so it never reads as the result */
    fun expectedProfitLossCaptionKey(value: Double): String =
        if (value < 0) "Est. Loss" else "Est. Profit"

    /**
     * The width of the bar that hides the caption of a row ([seed]) while balances are hidden. It does not follow the
     * caption, so the bar does not tell a profit from a loss.
     */
    fun captionMaskCols(seed: String): Int = 4 + abs(seed.hashCode() % 4)

    private fun isOpening(fill: MApiPerpsFill) =
        fill.activityType == MApiPerpsActivityType.OPENED ||
            fill.activityType == MApiPerpsActivityType.INCREASED
}

/** The side and the leverage of a Futures trade beside its title, as "10x Long", alike in every list of trades */
@SuppressLint("ViewConstructor")
class PerpsBadgeLabel(context: Context) : WLabel(context) {
    init {
        setStyle(11f, WFont.Medium)
        setPadding(3.5f.dp.roundToInt(), 0, 3.5f.dp.roundToInt(), 0)
        gravity = Gravity.CENTER_VERTICAL
        setSingleLine()
    }

    override fun updateTheme() {
        setTextColor(WColor.SecondaryText.color)
        setBackgroundColor(WColor.SecondaryText.color.colorWithAlpha(26), 4f.dp)
    }

    companion object {
        const val HEIGHT = 16
    }
}
