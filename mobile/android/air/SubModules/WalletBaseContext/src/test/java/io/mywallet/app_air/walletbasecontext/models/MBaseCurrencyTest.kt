package io.mywallet.app_air.walletbasecontext.models

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MBaseCurrencyTest {
    private fun roundedBalance(usd: Double, rate: Double, currency: MBaseCurrency): String? =
        currency.roundBalance(usd = usd, rate = rate)?.toPlainString()

    @Test
    fun roundsBalanceHalfUpToWholeUnits() {
        assertEquals("5433", roundedBalance(5_433.43, 1.0, MBaseCurrency.USD))
        assertEquals("3", roundedBalance(2.5, 1.0, MBaseCurrency.USD))
        // 5 433.43 × 82.74 = 449 561.9982
        assertEquals("449562", roundedBalance(5_433.43, 82.74, MBaseCurrency.RUB))
        // 1 442.66 × 5 = 7 213.3
        assertEquals("7213", roundedBalance(1_442.66, 5.0, MBaseCurrency.TON))
    }

    @Test
    fun roundsBitcoinBalanceHalfUpToFourFractionDigits() {
        // 11 249 × 0.00001 = 0.11249
        assertEquals("0.1125", roundedBalance(11_249.0, 0.00001, MBaseCurrency.BTC))
        // 1.5 × 0.0001 = 0.00015
        assertEquals("0.0002", roundedBalance(1.5, 0.0001, MBaseCurrency.BTC))
        // 10 × 0.00001 = 0.0001
        assertEquals("0.0001", roundedBalance(10.0, 0.00001, MBaseCurrency.BTC))
    }

    @Test
    fun roundsExactHalfStepUpWhereDoubleProductFallsBelowIt() {
        // 250 × 0.000021 = 0.00525, which `Double` multiplies to 0.0052499999999999995
        assertEquals("0.0053", roundedBalance(250.0, 0.000021, MBaseCurrency.BTC))
        // 0.70 × 85 = 59.5, which `Double` multiplies to 59.49999999999999
        assertEquals("60", roundedBalance(0.70, 85.0, MBaseCurrency.RUB))
    }

    @Test
    fun leavesBalanceBelowOneStepUnrounded() {
        assertNull(roundedBalance(0.4, 1.0, MBaseCurrency.USD))
        assertNull(roundedBalance(9.0, 0.00001, MBaseCurrency.BTC))
        assertNull(roundedBalance(0.0, 0.9, MBaseCurrency.EUR))
    }
}
