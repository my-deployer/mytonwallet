package io.mywallet.app_air.walletcore.pushNotifications

import io.mywallet.app_air.walletcore.moshi.MApiOperationWakeResult
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

// A silent push must not let a locked app sign the step the user authorized before it locked
class OperationWakeTest {
    private val signable =
        OperationWakeConditions(isWalletReady = true, isAppUnlocked = true, isAutoLockDue = false)

    /** The SDK's calls about a woken operation, as the app made them */
    private class SdkCalls {
        val wokenIds = mutableListOf<String>()
        val deadlines = mutableListOf<Long>()
        val reportedIds = mutableListOf<String>()
        val waker = OperationWaker(
            wake = { operationId, deadlineAt ->
                wokenIds += operationId
                deadlines += deadlineAt
                MApiOperationWakeResult(isRunning = true, hasAuthorization = true)
            },
            reportUnable = { operationId, _ -> reportedIds += operationId }
        )
    }

    @Test
    fun aWakeTheAppMayNotTakeTellsTheBackendAtOnceAndTakesNoStep() {
        val conditions = listOf(
            signable.copy(isWalletReady = false),
            signable.copy(isAppUnlocked = false),
            signable.copy(isAutoLockDue = true)
        )
        for (condition in conditions) {
            val sdk = SdkCalls()
            runBlocking {
                assertNull(sdk.waker.run("op-1", condition, DEADLINE_AT, now = DEADLINE_AT - 1))
            }
            assertEquals(listOf("op-1"), sdk.reportedIds)
            assertEquals(emptyList<String>(), sdk.wokenIds)
        }
    }

    @Test
    fun aWakeTheAppMayTakeGoesToTheSdkWhichTellsTheBackendItself() {
        val sdk = SdkCalls()
        runBlocking {
            assertEquals(
                MApiOperationWakeResult(isRunning = true, hasAuthorization = true),
                sdk.waker.run("op-1", signable, DEADLINE_AT, now = DEADLINE_AT - 1)
            )
        }
        assertEquals(listOf("op-1"), sdk.wokenIds)
        assertEquals(emptyList<String>(), sdk.reportedIds)
    }

    // The timeout of the wake cannot stop a call the bridge has made, so the SDK is told when the window ends
    @Test
    fun aWakeHandsTheSdkTheEndOfItsWindow() {
        val sdk = SdkCalls()
        runBlocking { sdk.waker.run("op-1", signable, DEADLINE_AT, now = DEADLINE_AT - 1) }
        assertEquals(listOf(DEADLINE_AT), sdk.deadlines)
    }

    // The system may start the work long after the push, without the quota for expedited work
    @Test
    fun theWindowRunsFromThePushReceiptWhateverTheWorkStarts() {
        val receivedAt = 1_793_700_000_000L
        val input = OperationWakeWorker.inputData(
            "op-1",
            isDeprioritized = false,
            deadlineAt = OperationWakeWorker.windowEnd(receivedAt)
        )

        assertEquals(
            receivedAt + 25_000L,
            OperationWakeWorker.windowEnd(input, startedAt = receivedAt + 90_000L)
        )
    }

    @Test
    fun aWakeStartedOnceItsWindowEndedTakesNoStepAndTellsTheBackendNothing() {
        for (conditions in listOf(signable, signable.copy(isAppUnlocked = false))) {
            val sdk = SdkCalls()
            runBlocking {
                assertNull(sdk.waker.run("op-1", conditions, DEADLINE_AT, now = DEADLINE_AT))
            }
            assertEquals(emptyList<String>(), sdk.wokenIds)
            assertEquals(emptyList<String>(), sdk.reportedIds)
        }
    }

    private companion object {
        const val DEADLINE_AT = 1_793_700_025_000L
    }
}
