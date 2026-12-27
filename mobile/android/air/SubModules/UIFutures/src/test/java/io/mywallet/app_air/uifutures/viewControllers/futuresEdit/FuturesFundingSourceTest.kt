package io.mywallet.app_air.uifutures.viewControllers.futuresEdit

import io.mywallet.app_air.walletcore.moshi.MApiPerpsDepositAsset
import java.math.BigDecimal
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FuturesFundingSourceTest {
    @Test
    fun usdcThatCoversTheChangeStays() {
        assertNull(fromBalance(50).next(balance = 50, wallet = 500, largest = gram(900)))
        assertNull(fromWallet(50).next(balance = 500, wallet = 50, largest = gram(900)))
    }

    @Test
    fun usdcThatHasComeInTakesOverOnceItCoversTheChangeAndItsFees() {
        // $50 with 5% and $1 for the fees are $53.50
        assertNull(gram(90).next(balance = 53, largest = gram(90)))
        assertEquals(fromBalance(54), gram(90).next(balance = 54, largest = gram(90)))
        assertEquals(fromWallet(54), gram(90).next(wallet = 54, largest = gram(90)))
        assertEquals(fromBalance(60), gram(90).next(balance = 60, wallet = 70, largest = gram(90)))
        assertEquals(
            fromWallet(60),
            fromBalance(3).next(balance = 3, wallet = 60, largest = gram(90))
        )
    }

    @Test
    fun usdcThatWasThereDoesNotTakeOver() {
        for (picked in listOf(60, 80)) {
            assertNull(gram(90).next(wallet = 60, pickedWallet = picked, largest = gram(90)))
        }
    }

    @Test
    fun aSourceThatHoldsTooLittleGivesWayToTheLargestThatCoversTheChange() {
        assertEquals(gram(90), fromWallet(30).next(wallet = 30, largest = gram(90)))
        assertEquals(
            fromWallet(60),
            gram(30).next(wallet = 60, pickedWallet = 60, largest = fromWallet(60))
        )
        assertNull(fromWallet(30).next(wallet = 30, largest = gram(45)))
    }

    /** What takes over once an edit adds $50 */
    private fun FuturesFundingSource.next(
        balance: Int = 0,
        wallet: Int = 0,
        pickedWallet: Int = 0,
        largest: FuturesFundingSource
    ) = sourceForIncrease(
        BigDecimal(50),
        FuturesUsdc(BigDecimal(balance), BigDecimal(wallet)),
        FuturesUsdc(BigDecimal.ZERO, BigDecimal(pickedWallet)),
        largest
    )

    private fun fromBalance(value: Int) =
        FuturesFundingSource(BigDecimal(value), isFromBalance = true)

    private fun fromWallet(value: Int) = FuturesFundingSource(BigDecimal(value))

    private fun gram(value: Int) = FuturesFundingSource(BigDecimal(value), GRAM)

    private companion object {
        val GRAM = MApiPerpsDepositAsset("ton:native", "GRAM", "Gram", 9, "ton", priceUsd = 0.75)
    }
}
