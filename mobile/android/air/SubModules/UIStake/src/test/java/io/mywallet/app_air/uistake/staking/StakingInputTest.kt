package io.mywallet.app_air.uistake.staking

import java.math.BigInteger
import org.junit.Assert.assertEquals
import org.junit.Test

class StakingInputTest {
    @Test
    fun unstakeMaxKeepsTokensVisibleWhenFiatIsMissingOrRoundsToZero() {
        val tokens = StakingViewModel.InputState(
            tokenToStake = null,
            isInputCurrencyCrypto = true,
            amountInCrypto = BigInteger.valueOf(1_000_000),
            amountInBaseCurrency = BigInteger.ZERO
        )
        assertEquals(tokens, tokens.switchCurrency(isUnstakeMax = true))
        val unpriced = tokens.copy(amountInBaseCurrency = null)
        assertEquals(unpriced, unpriced.switchCurrency(isUnstakeMax = true))

        val priced = tokens.copy(amountInBaseCurrency = BigInteger.ONE)
        val fiat = priced.switchCurrency(isUnstakeMax = true)
        assertEquals(priced.copy(isInputCurrencyCrypto = false), fiat)
        val lostPrice = fiat.copy(amountInBaseCurrency = null)
        assertEquals(unpriced, lostPrice.switchCurrency(isUnstakeMax = true))
    }
}
