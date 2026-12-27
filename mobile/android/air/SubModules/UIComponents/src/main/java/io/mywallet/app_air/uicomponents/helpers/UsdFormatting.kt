package io.mywallet.app_air.uicomponents.helpers

import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import io.mywallet.app_air.walletbasecontext.utils.insertGroupingSeparator
import io.mywallet.app_air.walletbasecontext.utils.toString
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode
import kotlin.math.abs

/** The decimals a dollar amount keeps before its display rounds it */
const val USD_PRECISION_DECIMALS = 6

// Hyperliquid takes an order amount in whole cents
private const val USD_CENT_DECIMALS = 2

// A rounded amount in Bitcoin keeps four fraction digits, as in Classic
private const val BTC_ROUNDED_DECIMALS = 4

fun Double.toUsdString(
    showPositiveSign: Boolean = false,
    decimals: Int = 2,
    rounding: RoundingMode = RoundingMode.HALF_UP
): String = formatSigned("$", decimals, USD_PRECISION_DECIMALS, showPositiveSign, rounding)

/**
 * The currency Futures shows its dollar amounts in, as Classic does: the base currency, at the rate the wallet values
 * tokens with, or the currency's fallback rate until that loads. Hyperliquid quotes every market and settles every
 * position in dollars, so the amounts come in dollars and are converted for display only.
 */
object FuturesCurrency {
    val currency: MBaseCurrency
        get() = WalletCore.baseCurrency

    /** How many units of the currency a dollar buys */
    val rate: Double
        get() = TokenStore.currencyRates?.get(currency.currencyCode)
            ?.takeIf { it > 0 && it.isFinite() }
            ?: currency.fallbackRate

    /** The fraction digits a rounded amount keeps: whole units, or four in Bitcoin, as in Classic */
    val roundedDecimals: Int
        get() = if (currency == MBaseCurrency.BTC) BTC_ROUNDED_DECIMALS else 0

    /** The fraction digits an amount keeps before its display rounds it: a few cents in Bitcoin need more than six */
    val precision: Int
        get() = maxOf(USD_PRECISION_DECIMALS, currency.decimalsCount + 4)

    /** The sign stands after the amount, as for every currency Home writes on the right */
    val isSignAfterAmount: Boolean
        get() = currency.sign.let { it.length > 1 || it in MBaseCurrency.forcedToRight }

    /**
     * The fraction digits the amount field takes: the fewest that still tell one cent apart at the rate, and never more
     * than the currency has, as in Classic
     */
    val inputDecimals: Int
        get() {
            val cent = BigDecimal.valueOf(rate).movePointLeft(USD_CENT_DECIMALS)
            return (0 until currency.decimalsCount)
                .firstOrNull { cent >= BigDecimal.ONE.movePointLeft(it) }
                ?: currency.decimalsCount
        }

    fun convert(usd: Double): Double = usd * rate

    fun toInput(usd: BigDecimal, rounding: RoundingMode): BigDecimal =
        usd.multiply(BigDecimal.valueOf(rate)).setScale(inputDecimals, rounding)

    /**
     * The dollars the amount field asks for in [currency], cut down to whole cents, so an order never asks for more
     * than typed
     */
    fun toDollars(amount: BigDecimal): BigDecimal =
        amount.divide(BigDecimal.valueOf(rate), USD_CENT_DECIMALS, RoundingMode.DOWN)
}

/** A dollar amount of Futures in the base currency, with the fraction digits of that currency */
fun Double.toFuturesMoneyString(
    showPositiveSign: Boolean = false,
    rounding: RoundingMode = RoundingMode.HALF_UP,
    minDecimals: Int = 0
): String {
    val currency = FuturesCurrency.currency
    return FuturesCurrency.convert(this).formatSigned(
        currency.sign,
        maxOf(currency.decimalsCount, minDecimals),
        FuturesCurrency.precision,
        showPositiveSign,
        rounding
    )
}

/** Use the displayed difference unless rounding hides, creates or reverses a gain or loss */
fun futuresShownProfitLoss(value: Double, invested: Double): BigDecimal {
    val decimals = FuturesCurrency.currency.decimalsCount
    val rate = FuturesCurrency.rate
    val equity = BigDecimal.valueOf(value * rate)
    val collateral = BigDecimal.valueOf(invested * rate)
    val shown = equity.setScale(decimals, RoundingMode.DOWN)
        .subtract(collateral.setScale(decimals, RoundingMode.HALF_UP))
    return if (shown.signum() == equity.compareTo(collateral)) shown else equity - collateral
}

/** A profit or loss of [futuresShownProfitLoss], already in the base currency */
fun BigDecimal.toFuturesShownProfitLossString(showPositiveSign: Boolean = false): String {
    val currency = FuturesCurrency.currency
    if (abs() < BigDecimal.ONE.movePointLeft(currency.decimalsCount)) {
        return toDouble().toFuturesAmountString(showPositiveSign, currency, rate = 1.0)
    }
    return toDouble().formatSigned(
        currency.sign,
        currency.decimalsCount,
        FuturesCurrency.precision,
        showPositiveSign,
        RoundingMode.HALF_UP
    )
}

/**
 * A Futures amount in the base currency to its cents (four fraction digits in Bitcoin), rounded half up, without their
 * trailing zeros, as the lists and receipts of the wallet show amounts. An amount below that step keeps two
 * significant digits, so it never turns into zero. [currency] and [rate], the units of it a dollar buys, default to
 * the base currency.
 */
fun Double.toFuturesAmountString(
    showPositiveSign: Boolean = false,
    currency: MBaseCurrency = FuturesCurrency.currency,
    rate: Double = FuturesCurrency.rate
): String {
    if (!isFinite()) return "—"
    val amount = BigDecimal.valueOf(abs(this * rate))
    val scale = if (currency == MBaseCurrency.BTC) BTC_ROUNDED_DECIMALS else USD_CENT_DECIMALS
    val rounded = if (amount.signum() != 0 && amount < BigDecimal.ONE.movePointLeft(scale)) {
        amount.round(MathContext(2, RoundingMode.HALF_UP)).stripTrailingZeros()
    } else {
        amount.setScale(scale, RoundingMode.HALF_UP).stripTrailingZeros()
    }
    val text = futuresMoneyText(rounded.toPlainString().insertGroupingSeparator(), currency)
    return when {
        rounded.signum() == 0 -> text
        this < 0 -> "-$text"
        showPositiveSign -> "+$text"
        else -> text
    }
}

/** A payment in USDC with up to six fraction digits, or more for a smaller one, so it keeps its digits */
fun BigDecimal.paymentText(): String {
    val decimals = maxOf(USD_PRECISION_DECIMALS, scale() - precision() + 2)
    return setScale(decimals, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()
        .insertGroupingSeparator()
}

/** A number in [currency] with its sign before or after it, as Home writes the currency */
fun futuresMoneyText(number: String, currency: MBaseCurrency = FuturesCurrency.currency): String {
    val sign = currency.sign
    return if (MBaseCurrency.isSignAfterAmount(sign)) "$number $sign" else "$sign$number"
}

/**
 * A dollar minimum in the base currency, rounded up on the precision of the amount field, so typing the shown value
 * passes the minimum, as in Classic
 */
fun Double.toFuturesMinimumString(): String =
    FuturesCurrency.toInput(BigDecimal.valueOf(this), RoundingMode.UP).toFuturesFieldString()

/** An amount of the amount field, already in the base currency and on the precision of the field */
fun BigDecimal.toFuturesFieldString(): String = toDouble().formatSigned(
    FuturesCurrency.currency.sign,
    FuturesCurrency.inputDecimals,
    FuturesCurrency.precision,
    showPositiveSign = false,
    rounding = RoundingMode.HALF_UP
)

private fun Double.formatSigned(
    currency: String,
    decimals: Int,
    precision: Int,
    showPositiveSign: Boolean,
    rounding: RoundingMode
): String {
    val formatted = abs(this).toString(
        decimals = precision,
        currency = currency,
        currencyDecimals = decimals,
        smartDecimals = false,
        rounding = rounding
    ).orEmpty()
    return when {
        formatted.none { it in '1'..'9' } -> formatted
        this < 0 -> "-$formatted"
        showPositiveSign -> "+$formatted"
        else -> formatted
    }
}
