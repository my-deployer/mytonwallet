package io.mywallet.app_air.walletbasecontext.models

import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import java.math.BigDecimal
import java.math.RoundingMode

enum class MBaseCurrency(val currencyCode: String) {
    USD("USD"),
    EUR("EUR"),
    RUB("RUB"),
    CNY("CNY"),
    BTC("BTC"),
    TON("TON");

    val sign: String
        get() = when (this) {
            USD -> "$"
            EUR -> "€"
            RUB -> "₽"
            CNY -> "¥"
            BTC -> "BTC"
            TON -> "GRAM"
        }

    val decimalsCount: Int
        get() = when (this) {
            BTC -> 6
            else -> 2
        }

    /** How many units a dollar buys until the rates load, as Classic takes it */
    val fallbackRate: Double
        get() = when (this) {
            USD -> 1.0
            EUR -> 0.852335
            RUB -> 84.498246
            CNY -> 7.11865
            BTC -> 0.00000866
            TON -> 0.3136
        }

    // The fraction digits a balance in the currency rounds to, as a Bitcoin is worth far more
    // than a unit of the others
    val amountDecimals: Int
        get() = when (this) {
            BTC -> 4
            else -> 0
        }

    // A USD balance converted at `rate` and rounded half up to `amountDecimals`, or null below one
    // step, where rounding would lose the balance's significant digits. It multiplies the shortest
    // decimal forms of the balance and the rate, as their binary product can fall just below a half
    // step: 250 × 0.000021 gives 0.0052499999999999995 BTC rather than 0.00525.
    fun roundBalance(usd: Double, rate: Double): BigDecimal? {
        if (!usd.isFinite() || !rate.isFinite()) return null
        val balance = BigDecimal.valueOf(usd).multiply(BigDecimal.valueOf(rate))
        if (balance.abs() < BigDecimal.ONE.movePointLeft(amountDecimals)) return null
        return balance.setScale(amountDecimals, RoundingMode.HALF_UP)
    }

    val currencySymbol: String
        get() = when (this) {
            USD -> "USD"
            EUR -> "EUR"
            RUB -> "RUB"
            CNY -> "CNY"
            BTC -> "BTC"
            TON -> "GRAM"
        }

    val currencyName: String
        get() = when (this) {
            USD -> LocaleController.getString("US Dollar")
            EUR -> LocaleController.getString("Euro")
            RUB -> LocaleController.getString("Russian Ruble")
            CNY -> LocaleController.getString("Chinese Yuan")
            BTC -> LocaleController.getString("Bitcoin")
            TON -> LocaleController.getString("Gram")
        }

    companion object {
        val forcedToRight = setOf(RUB, BTC, TON).map { it.sign }

        /** Whether the sign follows the amount, as the formatters write it: "985 ₽", but "$12" */
        fun isSignAfterAmount(sign: String) = sign.length > 1 || sign in forcedToRight

        fun parse(value: String) = try {
            valueOf(value)
        } catch (_: Throwable) {
            USD
        }
    }
}
