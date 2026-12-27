package io.mywallet.uihome.yearRecap

import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class YearRecapCounterTest {
    @Test
    fun hiddenTokenAmountIsMaskedOnTheWayToo() {
        val counter = YearRecapCounter.ofToken(12.43, 9, isHidden = true)

        assertEquals("***", counter.last)
        assertEquals("***", counter.format(0.0))
        assertEquals("***", counter.format(6.2))
        assertEquals("***", counter.format(12.43))
    }

    @Test
    fun hiddenBaseCurrencyAmountIsMaskedOnTheWayToo() {
        val counter = YearRecapCounter.ofBaseCurrency(7993.4, MBaseCurrency.USD, isHidden = true)

        assertEquals("***", counter.last)
        assertEquals("***", counter.format(4000.0))
    }

    @Test
    fun shownAmountIsWritten() {
        val counter = YearRecapCounter.ofToken(12.43, 9, isHidden = false)

        assertTrue(counter.last, counter.last.startsWith("12"))
        assertTrue(counter.format(6.2), counter.format(6.2).startsWith("6"))
    }

    @Test
    fun tokenAmountIsRoundedToHundredths() {
        assertEquals("0.01", shown(0.01).last)
        assertEquals("0.01", shown(0.0149).last)
        assertEquals("0.02", shown(0.0155).last)
        assertEquals("1", shown(0.996).last)
        assertEquals("12.44", shown(12.435).last)
        assertEquals("50", shown(50.496).last)
        assertEquals("0.01", shown(0.0155).format(0.008))
    }

    @Test
    fun tokenAmountBelowHundredthIsNeverZero() {
        for (amount in listOf(0.000000001, 0.0099)) {
            val counter = shown(amount)

            assertEquals("< 0.01", counter.last)
            assertEquals("< 0.01", counter.format(0.0))
            assertEquals("< 0.01", counter.format(amount / 2))
        }
    }

    private fun shown(amount: Double) = YearRecapCounter.ofToken(amount, 9, isHidden = false)
}
