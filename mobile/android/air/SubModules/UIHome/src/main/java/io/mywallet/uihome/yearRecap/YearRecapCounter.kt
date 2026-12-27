package io.mywallet.uihome.yearRecap

import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import io.mywallet.app_air.walletbasecontext.utils.NBSP
import io.mywallet.app_air.walletbasecontext.utils.decimalSeparator
import io.mywallet.app_air.walletbasecontext.utils.smartDecimalsCount
import io.mywallet.app_air.walletbasecontext.utils.thinSpace
import io.mywallet.app_air.walletbasecontext.utils.toString
import java.math.BigDecimal
import java.math.BigInteger
import java.math.RoundingMode
import kotlin.math.min

/**
 * How the pages of the recap write their amounts, and the numbers on the way to them. While the balance is hidden, a
 * mask stands for them all, as elsewhere in the app.
 */
internal class YearRecapCounter private constructor(
    amount: Double,
    private val decimals: Int,
    private val isHidden: Boolean,
    getShownDecimals: (BigInteger) -> Int,
    private val write: (units: BigInteger, shownDecimals: Int) -> String
) {
    private val total = amount.toUnits()
    private val written = write(total, getShownDecimals(total))

    /** The amount itself. */
    val last = if (isHidden) HIDDEN_AMOUNT else written
    private val lastDecimals = written.substringAfter(
        decimalSeparator,
        ""
    ).takeWhile(Char::isDigit).length

    /** Writes a number on the way to the amount with as many decimals as the amount has. */
    fun format(value: Double): String {
        if (isHidden) return HIDDEN_AMOUNT
        val units = value.toUnits()
        if (units == total) return last
        val text = write(units, lastDecimals)
        if (lastDecimals == 0) return text
        val end = text.indexOfLast(Char::isDigit) + 1
        val point = text.indexOf(decimalSeparator)
        val padding = if (point < 0) {
            decimalSeparator + "0".repeat(lastDecimals)
        } else {
            "0".repeat(lastDecimals - (end - point - 1))
        }
        return text.replaceRange(end, end, padding)
    }

    private fun Double.toUnits(): BigInteger = if (isFinite()) {
        BigDecimal.valueOf(this).setScale(decimals, RoundingMode.HALF_UP).unscaledValue()
    } else {
        BigInteger.ZERO
    }

    companion object {
        const val HIDDEN_AMOUNT = "***"
        private const val LEAST_TOKEN_AMOUNT = 0.01

        /**
         * An amount of a token without its symbol, to the hundredths at most. One below a hundredth does not count up, as
         * the numbers on the way to it would all be zeros.
         */
        fun ofToken(amount: Double, decimals: Int, isHidden: Boolean) = YearRecapCounter(
            amount,
            decimals,
            isHidden,
            { min(decimals, if (amount < 50) 2 else 0) }
        ) { units, shownDecimals ->
            if (amount < LEAST_TOKEN_AMOUNT) {
                "< $LEAST_TOKEN_AMOUNT"
            } else {
                writeUnits(units, decimals, "", shownDecimals)
            }
        }

        fun ofBaseCurrency(amount: Double, currency: MBaseCurrency, isHidden: Boolean) =
            YearRecapCounter(
                amount,
                currency.decimalsCount,
                isHidden,
                { it.smartDecimalsCount(currency.decimalsCount) }
            ) { units, shownDecimals ->
                writeUnits(units, currency.decimalsCount, currency.sign, shownDecimals)
            }

        fun formatNumber(value: Int): String =
            writeUnits(BigInteger.valueOf(value.toLong()), 0, "", 0)

        // The artwork sets the figures one after another in any language, so the groups of digits keep the thin space
        // that the app's amounts give up in right-to-left text
        private fun writeUnits(
            units: BigInteger,
            decimals: Int,
            currency: String,
            shownDecimals: Int
        ) = units.toString(
            decimals = decimals,
            currency = currency,
            currencyDecimals = shownDecimals,
            showPositiveSign = false,
            zeroCountSubscriptMinCount = null
        ).replace(NBSP, thinSpace.toString())
    }
}
