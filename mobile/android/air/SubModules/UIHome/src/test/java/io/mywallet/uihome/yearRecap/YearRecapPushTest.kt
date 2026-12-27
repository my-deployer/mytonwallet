package io.mywallet.uihome.yearRecap

import org.junit.Assert.assertEquals
import org.junit.Test

class YearRecapPushTest {
    @Test
    fun pushOfTheActiveWalletOpensStoriesOverTheScreen() {
        assertEquals(YearRecapPushRoute.OVER_SCREEN, getYearRecapPushRoute("0-mainnet", null))
    }

    @Test
    fun pushThatSwitchedTheWalletLeadsHome() {
        assertEquals(YearRecapPushRoute.HOME, getYearRecapPushRoute("1-mainnet", "1-mainnet"))
    }

    @Test
    fun storiesOpenOnceTheRecapIsCountedAndTheScreenIsFree() {
        assertEquals(YearRecapPushStep.WAIT, step(isCounted = false))
        assertEquals(YearRecapPushStep.WAIT, step(isScreenFree = false))
        assertEquals(YearRecapPushStep.OPEN, step())
    }

    @Test
    fun secondPushOpensNoSecondStories() {
        assertEquals(YearRecapPushStep.DROP, step(isDue = false))
    }

    @Test
    fun lateStoriesDoNotComeOverTheScreenInUse() {
        assertEquals(YearRecapPushStep.OPEN, step(elapsed = 14_000))
        assertEquals(YearRecapPushStep.DROP, step(elapsed = 16_000))
    }

    private fun step(
        isDue: Boolean = true,
        isCounted: Boolean = true,
        isScreenFree: Boolean = true,
        elapsed: Long = 500
    ) = getYearRecapPushStep(isDue, isCounted, isScreenFree, elapsed)
}
