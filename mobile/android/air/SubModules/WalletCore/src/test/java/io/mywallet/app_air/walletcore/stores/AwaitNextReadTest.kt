package io.mywallet.app_air.walletcore.stores

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class AwaitNextReadTest {
    @Test
    fun readsUnderWayAreWaitedForAndNotReturned() = runBlocking {
        val first = CompletableDeferred<String?>()
        val second = CompletableDeferred<String?>()
        val reads = mutableListOf(first, second)
        var isStarted = false
        val answer = async(start = CoroutineStart.UNDISPATCHED) {
            awaitNext({ reads.removeFirstOrNull() }) {
                isStarted = true
                CompletableDeferred("fresh")
            }
        }
        assertFalse(isStarted)
        first.complete("stale")
        yield()
        assertFalse(isStarted)
        second.complete("stale")
        assertEquals("fresh", answer.await())
    }

    @Test
    fun withNoReadUnderWayOneStartsAtOnce() = runBlocking {
        assertEquals("fresh", awaitNext({ null }) { CompletableDeferred("fresh") })
    }
}
