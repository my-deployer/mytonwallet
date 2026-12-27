package io.mywallet.app_air.uifutures.viewControllers.futures.helpers

import android.icu.text.MeasureFormat
import android.icu.util.Measure
import android.icu.util.MeasureUnit
import android.text.Spannable
import android.text.SpannableStringBuilder
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import io.mywallet.app_air.uiassets.viewControllers.token.helpers.formatCompactNumber
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.FuturesCurrency
import io.mywallet.app_air.uicomponents.helpers.futuresMoneyText
import io.mywallet.app_air.uicomponents.helpers.paymentText
import io.mywallet.app_air.uicomponents.helpers.toFuturesAmountString
import io.mywallet.app_air.uicomponents.helpers.toFuturesShownProfitLossString
import io.mywallet.app_air.uifutures.viewControllers.futures.FuturesChangeArrowDrawable
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.futuresPaymentSymbol
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.AssetPrecision
import io.mywallet.app_air.walletbasecontext.utils.insertGroupingSeparator
import io.mywallet.app_air.walletbasecontext.utils.signSpace
import io.mywallet.app_air.walletbasecontext.utils.toString
import io.mywallet.app_air.walletbasecontext.utils.withLocalizedNumbers
import io.mywallet.app_air.walletcontext.utils.VerticalImageSpan
import io.mywallet.app_air.walletcore.moshi.MApiPerpsAssetContext
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_REDUCE
import io.mywallet.app_air.walletcore.moshi.routeOrderPrice
import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode
import java.util.Locale
import kotlin.math.abs

private const val INVESTED_HINT_KEY = "\$perps_invested_hint"

// The example of the Invested hint: 100 units of the base currency at the 5x its text names
private const val INVESTED_HINT_AMOUNT = 100.0
private const val INVESTED_HINT_LEVERAGE = 5

/** The Invested hint, its example in whole units of the base currency with no rate applied */
internal fun futuresInvestedHint(): String {
    val sign = FuturesCurrency.currency.sign
    fun units(amount: Double) =
        wrapLtrInRtl(amount.toString(0, sign, 0, smartDecimals = false).orEmpty())
    return LocaleController.getStringWithKeyValues(
        INVESTED_HINT_KEY,
        listOf(
            "%amount%" to units(INVESTED_HINT_AMOUNT),
            "%size%" to units(INVESTED_HINT_AMOUNT * INVESTED_HINT_LEVERAGE)
        )
    )
}

/** The text of a Futures hint by its key */
internal fun futuresHint(key: String): String =
    if (key == INVESTED_HINT_KEY) futuresInvestedHint() else LocaleController.getString(key)

/**
 * A price in the base currency to five significant digits, and in dollars to no more fraction digits than the market
 * takes for its size of [sizeDecimals], as Hyperliquid quotes it. [currency] and [rate], the units of it a dollar buys,
 * default to the base currency.
 */
fun Double.toPriceString(
    sizeDecimals: Int? = null,
    currency: MBaseCurrency = FuturesCurrency.currency,
    rate: Double = FuturesCurrency.rate
): String {
    if (!isFinite()) return "—"
    val price = BigDecimal.valueOf(this * rate)
    val isDollars = currency == MBaseCurrency.USD
    val limit = if (isDollars && sizeDecimals != null) 6 - sizeDecimals else Int.MAX_VALUE
    val decimals = minOf(limit, 5 + price.scale() - price.precision()).coerceAtLeast(0)
    val rounded = price.setScale(decimals, RoundingMode.HALF_UP)
    val display = if (rounded.signum() == 0) {
        price.round(MathContext(5, RoundingMode.HALF_UP))
    } else {
        rounded
    }
    val number = display.stripTrailingZeros().toPlainString().insertGroupingSeparator()
    return futuresMoneyText(number, currency)
}

/** A large amount in the base currency, as in "$5.04B", or "4.6B ₽" for a currency written after the number */
internal fun Double.toCompactPriceString(): String =
    futuresMoneyText(formatCompactNumber(FuturesCurrency.convert(this)))

private val cent = BigDecimal("0.01")
private val subCentPrecision = MathContext(2, RoundingMode.HALF_UP)

private fun BigDecimal.roundedPositionAmount(): BigDecimal = if (abs() < cent && signum() != 0) {
    round(subCentPrecision).stripTrailingZeros()
} else {
    setScale(2, RoundingMode.HALF_UP)
}

// To its cents without their trailing zeros, as the lists and receipts of the wallet show amounts
internal fun BigDecimal.positionAmountText(): String =
    roundedPositionAmount().stripTrailingZeros().toPlainString().insertGroupingSeparator()

internal fun String?.budgetEstimate(symbol: String): String {
    val amount = this?.toBigDecimalOrNull() ?: return "—"
    val text = amount.roundedPositionAmount().stripTrailingZeros()
        .toPlainString().insertGroupingSeparator()
    return "$text $symbol"
}

internal fun MApiPerpsQuote.OpenPayment.Breakdown.feeEstimate(symbol: String): String {
    val total = feesUsdc?.toBigDecimalOrNull()?.paymentText() ?: return "—"
    val native = nativeFee?.let { " + " + it.amount.toFuturesTokenEstimate(it.symbol) }.orEmpty()
    return "$total $symbol$native"
}

internal fun String.toFuturesTokenEstimate(symbol: String): String {
    val amount = toBigDecimalOrNull() ?: return "—"
    val text = amount.round(MathContext(5, RoundingMode.HALF_UP))
        .stripTrailingZeros().toPlainString().insertGroupingSeparator()
    return "$text $symbol"
}

/**
 * A fee or a payment in the base currency, with up to six fraction digits, so a small one keeps its digits. [currency]
 * and [rate], the units of it a dollar buys, default to the base currency.
 */
internal fun Double.toFuturesFeeString(
    showPositiveSign: Boolean = false,
    currency: MBaseCurrency = FuturesCurrency.currency,
    rate: Double = FuturesCurrency.rate
): String {
    if (!isFinite()) return "—"
    val amount = this * rate
    val text = futuresMoneyText(BigDecimal.valueOf(abs(amount)).paymentText(), currency)
    return when {
        amount < 0 -> "-$text"
        amount > 0 && showPositiveSign -> "+$text"
        else -> text
    }
}

/**
 * An amount of a market's coin, such as a position's size, with the digits the wallet shows a token of its price with
 * (`AssetPrecision`), as iOS and Classic show it: four significant ones for a coin of $1,000 and more, such as BTC, two
 * for one of a dollar, none for a cheap one in whole coins. It is cut down to the lots the market trades, [sizeDecimals],
 * and without the price shows every digit of them.
 */
internal fun Double.toCoinAmountString(
    symbol: String,
    sizeDecimals: Int?,
    priceUsd: Double?
): String {
    val decimals = sizeDecimals ?: COIN_DECIMALS
    val precision = priceUsd?.takeIf { it > 0 }?.let(AssetPrecision::pricePrecisionFromUsdPrice)
    val amount = toString(
        decimals,
        "",
        decimals,
        smartDecimals = precision != null,
        amountPrecision = precision
    )
    return "${amount ?: "0"} $symbol".trim()
}

// The decimals of a coin amount whose market isn't read yet
private const val COIN_DECIMALS = 8

internal fun Double.toUsdcString(symbol: String, isEstimated: Boolean): String {
    if (!isFinite()) return "—"
    val amount = BigDecimal.valueOf(this)
    val text = if (isEstimated) amount.positionAmountText() else amount.paymentText()
    return if (symbol.isEmpty()) text else "$text $symbol"
}

/** A payment in a token other than USDC: to two fraction digits, or to more for a small one */
internal fun Double.toTokenPaymentText(symbol: String = ""): String {
    if (!isFinite()) return "—"
    // Fewer decimals than the amount has would cut a small one down before it is rounded
    val decimals = BigDecimal.valueOf(this).stripTrailingZeros().scale().coerceAtLeast(0)
    return toString(decimals, symbol, decimals, smartDecimals = true, forceCurrencyToRight = true)
        .orEmpty().ifEmpty { "—" }
}

/** The payment of the order form, whose USDC reads to the cent with [shouldRoundUsdc] */
internal fun Double.toFormPaymentText(tokenId: String?, shouldRoundUsdc: Boolean): String =
    if (tokenId == null || tokenId == PERPS_PAYMENT_TOKEN_ID) {
        toUsdcString(symbol = "", isEstimated = shouldRoundUsdc)
    } else {
        toTokenPaymentText()
    }

internal fun Double.toWithdrawalUsdcText(): String =
    toUsdcString(futuresPaymentSymbol, isEstimated = false)

/** A ratio from the SDK, such as `returnOnEquity`, as a percent to two fraction digits without their trailing zeros */
internal fun String.toReturnPercentString(): String? {
    val percent = toBigDecimalOrNull()?.abs()?.movePointRight(2) ?: return null
    val text = if (percent.signum() != 0 && percent < cent) {
        "<0.01"
    } else {
        percent.setScale(2, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()
    }
    return "$text%"
}

fun Double.toPercentString(shouldUseLatinDigits: Boolean = false): String {
    val value = abs(this).toString(1, "", 1, smartDecimals = true).orEmpty()
    return "${value.withLocalizedNumbers(!shouldUseLatinDigits)}%"
}

/** A change in percent with the sign it shows and its colour: grey with no sign when it shows as 0% */
internal fun Double.toChangeText(): Pair<String, WColor> {
    val percent = abs(this).toPercentString(shouldUseLatinDigits = true)
    return when {
        percent.none { it in '1'..'9' } -> percent to WColor.SecondaryText
        this < 0 -> "-$percent" to WColor.Red
        else -> "+$percent" to WColor.Green
    }
}

fun formatPnlChange(pnl: Double, pnlPercent: Double): String =
    formatPnlChange(pnl, pnlPercent.toPercentString(), abs(pnl).toFuturesAmountString())

/**
 * A profit or loss of `futuresShownProfitLoss` with the return of [ratio] to two fraction digits, as
 * [formatPnlChange] shows one
 */
fun formatPnlChange(shownPnl: BigDecimal, ratio: String?): String = formatPnlChange(
    shownPnl.signum().toDouble(),
    ratio?.toReturnPercentString()?.withLocalizedNumbers,
    shownPnl.abs().toFuturesShownProfitLossString()
)

private fun formatPnlChange(pnl: Double, percent: String?, amount: String): String {
    val sign = when {
        pnl > 0 -> "+$signSpace"
        pnl < 0 -> "-$signSpace"
        else -> ""
    }
    val change = if (percent == null) amount else "$percent · $amount"
    return "\u202D$sign$change"
}

fun wrapLtrInRtl(text: String): String =
    if (LocaleController.isRTL) "\u200F\u202D$text\u202C\u200F" else text

/** Keeps the spans of the text */
internal fun wrapLtrInRtl(text: CharSequence): CharSequence = if (LocaleController.isRTL) {
    TextUtils.concat("\u200F\u202D", text, "\u202C\u200F")
} else {
    text
}

/** Unlike [wrapLtrInRtl], keeps the direction of the text's own letters, for a token symbol that may not be Latin. */
internal fun isolateInRtl(text: String): String =
    if (LocaleController.isRTL) "\u200F\u2068$text\u2069" else text

/** `isAfterKnown` is false where the SDK may not estimate the new value, shown as unknown. */
internal fun formatFuturesChange(
    before: String?,
    after: String?,
    isAfterKnown: Boolean = true,
    isPrice: Boolean = false,
    sizeDecimals: Int? = null,
    isAfterMinimum: Boolean = false
): CharSequence {
    val format = { value: Double ->
        if (isPrice) value.toPriceString(sizeDecimals) else value.toFuturesAmountString()
    }
    val formattedAfter = after?.toDoubleOrNull()?.let(format)
        ?.let { if (isAfterMinimum) "≥ $it" else it }
    val beforeText = before?.toDoubleOrNull()?.let(format)
        ?: return formattedAfter?.let { if (isAfterMinimum) wrapLtrInRtl(it) else it } ?: "—"
    val afterText = formattedAfter ?: if (isAfterKnown) return beforeText else "—"
    if (afterText == beforeText) return afterText
    val arrow = FuturesChangeArrowDrawable().apply {
        setBounds(0, 0, intrinsicWidth, intrinsicHeight)
    }
    // Each value is wrapped, or a symbol such as BTC turns the line left to right while the arrow stays mirrored
    return SpannableStringBuilder(wrapLtrInRtl(beforeText)).apply {
        setSpan(
            ForegroundColorSpan(WColor.SecondaryText.color),
            0,
            length,
            Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
        )
        append(
            "→",
            VerticalImageSpan(arrow, 6.dp, 4.dp),
            Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
        )
        append(wrapLtrInRtl(afterText))
    }
}

/** The slippages a review offers, as fractions of the price */
val FUTURES_SLIPPAGE_OPTIONS = listOf(0.005, 0.01, 0.02, 0.05)

/** A trade closer to the reviewed price than this shows no slippage, as in the SDK's receipt */
private val FILL_SLIPPAGE_SHOWN_FROM = BigDecimal("0.0005")

// The decimals the SDK divides prices to and rounds the receipt's slippage to
private const val FILL_SLIPPAGE_DIVISION_SCALE = 20
private const val FILL_SLIPPAGE_SCALE = 6

/** A slippage a review offers, a fraction of the price, as "0.5%" */
fun Double.toSlippageString(): String =
    "${BigDecimal.valueOf(this).movePointRight(2).stripTrailingZeros().toPlainString()}%"

/**
 * How far a trade went from its reviewed price, as "−0.12%", where a minus is a worse price for the
 * user
 */
fun Double.toFillSlippageString(): String {
    val percent = BigDecimal.valueOf(this).movePointRight(2).setScale(2, RoundingMode.HALF_UP)
    val sign = when (percent.signum()) {
        1 -> "+"
        -1 -> "−"
        else -> ""
    }
    return "$sign${percent.abs().stripTrailingZeros().toPlainString()}%"
}

/**
 * The price Review shows. A close shows the mark, which its profit is counted from, and an order paid through a route
 * the price it is held to.
 */
val MApiPerpsQuote.reviewedPrice: String
    get() = if (route != null) {
        routeOrderPrice
    } else {
        referencePrice?.takeIf { kind == PERPS_QUOTE_OPEN } ?: markPrice
    }

/**
 * How far a trade at [price] went from the price this order was reviewed at, as a fraction with a
 * minus for a worse price, the way the SDK's receipt reports it. Null for a review without
 * slippage, or a difference too small to show.
 */
fun MApiPerpsQuote.fillSlippage(price: Double?): Double? {
    if (slippage == null) return null
    val reviewed = reviewedPrice.toBigDecimalOrNull()?.takeIf { it.signum() > 0 } ?: return null
    val filled = price?.takeIf { it > 0 }?.let(BigDecimal::valueOf) ?: return null
    // In decimals, as the SDK works it out, so a trade exactly at the threshold, such as 100.05 for 100, shows it
    val change =
        filled.divide(reviewed, FILL_SLIPPAGE_DIVISION_SCALE, RoundingMode.HALF_UP) - BigDecimal.ONE
    if (change.abs() < FILL_SLIPPAGE_SHOWN_FROM) return null
    val isReducing = kind == PERPS_QUOTE_REDUCE || kind == PERPS_QUOTE_CLOSE
    val isBuying = if (isReducing) side == MApiPerpsSide.SHORT else side == MApiPerpsSide.LONG
    val fillSlippage = if (isBuying) change.negate() else change
    return fillSlippage.setScale(FILL_SLIPPAGE_SCALE, RoundingMode.HALF_UP).toDouble()
}

internal fun MApiPerpsAssetContext.fundingText(): String? {
    val percent = fundingPercent?.toDoubleOrNull() ?: return null
    val rate = "${percent.toString(6, "", 6, smartDecimals = true).orEmpty()}%"
    val hours = fundingIntervalHours ?: return rate
    return "$rate · ${formatFuturesDuration(hours = hours.toLong(), shouldUseLatinDigits = true)}"
}

internal fun formatFuturesDuration(
    days: Long = 0,
    hours: Long = 0,
    minutes: Long = 0,
    shouldUseLatinDigits: Boolean = false
): String {
    val measures = listOf(
        days to MeasureUnit.DAY,
        hours to MeasureUnit.HOUR,
        minutes to MeasureUnit.MINUTE
    ).filter { it.first > 0 }.map { Measure(it.first, it.second) }
    return MeasureFormat.getInstance(
        Locale.forLanguageTag(
            LocaleController.activeLanguage.langCode +
                if (shouldUseLatinDigits) "-u-nu-latn" else ""
        ),
        MeasureFormat.FormatWidth.NARROW
    ).formatMeasures(*measures.toTypedArray())
}
