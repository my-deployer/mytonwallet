package io.mywallet.app_air.uifutures.viewControllers.futuresAmount

import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesQuoteResult
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.PERPS_INSUFFICIENT_DEPOSIT
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FuturesRefusalPauseTest {
    private var now = 1_000L
    private val pause = FuturesRefusalPause { now }

    @Test
    fun aFormThatHearsOfEachPriceAsksARefusingProviderAFewTimesAMinute() {
        val asked = mutableListOf<Long>()
        // The account and its prices update every two seconds
        for (second in 0L..210L step 2) {
            now = second * 1_000
            if (pause.isActive) continue
            asked += second
            pause.follow(REFUSAL, isShown = true)
        }

        assertEquals(listOf(0L, 20L, 60L, 120L, 180L), asked)
    }

    @Test
    fun anotherDraftAndAnAnswerThatIsNoRefusalEndThePause() {
        pause.follow(REFUSAL, isShown = true)
        assertTrue(pause.isActive)
        pause.reset()
        assertFalse(pause.isActive)

        val answers = listOf("PerpsBookUnavailable", PERPS_INSUFFICIENT_DEPOSIT)
        for (error in answers) {
            pause.follow(REFUSAL, isShown = true)
            pause.follow(FuturesQuoteResult(null, error), isShown = true)
            assertFalse(error, pause.isActive)
            assertFalse(error, pause.isAfterRefusal)
        }
    }

    @Test
    fun aRefusalTheFormCouldNotTakeIsAskedForAgainOnce() {
        pause.follow(REFUSAL, isShown = false)
        assertFalse(pause.isActive)
        assertTrue(pause.isAfterRefusal)

        pause.follow(REFUSAL, isShown = true)
        now += 39_999
        assertTrue(pause.isActive)
        now += 1
        assertFalse(pause.isActive)
    }

    private companion object {
        val REFUSAL = FuturesQuoteResult(null, "PerpsRouteUnavailable")
    }
}
