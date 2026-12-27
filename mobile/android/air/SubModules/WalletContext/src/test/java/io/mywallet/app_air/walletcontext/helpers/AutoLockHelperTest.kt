package io.mywallet.app_air.walletcontext.helpers

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// A process the system froze runs its overdue lock timer late, so a woken app reads the lock from the clock
class AutoLockHelperTest {
    private val startedAt = 1_800_000_000_000L

    @Test
    fun theLockIsDueOnceNobodyUsedTheAppForTheAutoLockPeriod() {
        assertFalse(AutoLockHelper.isLockDue(startedAt, 30, startedAt + 29_999))
        assertTrue(AutoLockHelper.isLockDue(startedAt, 30, startedAt + 30_000))
        assertFalse(AutoLockHelper.isLockDue(startedAt, 3 * 60, startedAt + 2 * 60_000))
        assertTrue(AutoLockHelper.isLockDue(startedAt, 10 * 60, startedAt + 10 * 60_000))
    }

    @Test
    fun theLockIsNeverDueWithoutAutoLockOrBeforeItsTimerStarts() {
        assertFalse(AutoLockHelper.isLockDue(startedAt, null, startedAt + 24 * 60 * 60_000))
        assertFalse(AutoLockHelper.isLockDue(null, 30, startedAt))
    }
}
