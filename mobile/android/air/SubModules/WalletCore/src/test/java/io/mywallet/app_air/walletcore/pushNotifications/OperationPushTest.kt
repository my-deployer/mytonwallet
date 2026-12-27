package io.mywallet.app_air.walletcore.pushNotifications

import com.google.firebase.messaging.RemoteMessage
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MoshiBuilder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OperationPushTest {
    private val moshi = MoshiBuilder.build()

    @Test
    fun handlesOnlyTheDataMessagesAboutAnOperation() {
        assertEquals(
            OperationPush.Wake("op-1"),
            OperationPush.parse(mapOf("type" to "operationWake", "operationId" to "op-1"))
        )
        assertEquals(
            OperationPush.Action("op-1", "Buy 10 shares"),
            OperationPush.parse(
                mapOf(
                    "type" to "operationAction",
                    "operationId" to "op-1",
                    "title" to "Buy 10 shares"
                )
            )
        )
        assertEquals(
            OperationPush.Action("op-1", null),
            OperationPush.parse(
                mapOf(
                    "type" to "operationAction",
                    "operationId" to "op-1",
                    "title" to " "
                )
            )
        )
        assertEquals(
            OperationPush.Action("op-1", null),
            OperationPush.parse(mapOf("type" to "operationAction", "operationId" to "op-1"))
        )

        for (data in listOf(
            emptyMap(),
            mapOf("type" to "operationWake"),
            mapOf("type" to "operationAction", "operationId" to ""),
            mapOf("type" to "agentSupportReply", "threadId" to "thread-1", "operationId" to "op-1"),
            mapOf("action" to "nativeTx", "address" to "EQwallet", "txId" to "tx-1"),
            mapOf("operationId" to "op-1")
        )) {
            assertNull(data.toString(), OperationPush.parse(data))
        }
    }

    @Test
    fun aWakeSentHighAndDeliveredNormalIsDeprioritized() {
        assertTrue(
            OperationPush.isDeprioritized(
                priority = RemoteMessage.PRIORITY_NORMAL,
                originalPriority = RemoteMessage.PRIORITY_HIGH
            )
        )
        for ((priority, originalPriority) in listOf(
            RemoteMessage.PRIORITY_HIGH to RemoteMessage.PRIORITY_HIGH,
            RemoteMessage.PRIORITY_NORMAL to RemoteMessage.PRIORITY_NORMAL,
            RemoteMessage.PRIORITY_HIGH to RemoteMessage.PRIORITY_NORMAL,
            RemoteMessage.PRIORITY_UNKNOWN to RemoteMessage.PRIORITY_HIGH,
            RemoteMessage.PRIORITY_NORMAL to RemoteMessage.PRIORITY_UNKNOWN
        )) {
            assertFalse(
                "$priority of $originalPriority",
                OperationPush.isDeprioritized(priority, originalPriority)
            )
        }
    }

    @Test
    fun anOperationNeedsActionUntilItsWakeStepIsDone() {
        assertTrue(decode("needsAuthorization", buyStep = "running").needsWakeAction)
        assertTrue(decode("running", buyStep = "pending").needsWakeAction)
        assertTrue(decode("running", buyStep = "running").needsWakeAction)

        assertFalse(decode("running", buyStep = "done").needsWakeAction)
        for (state in listOf("completed", "failed", "cancelled", "needsAttention")) {
            assertFalse(state, decode(state, buyStep = "running").needsWakeAction)
        }
        assertFalse(
            decode("needsAuthorization", buyStep = "running", hasWake = false).needsWakeAction
        )
    }

    // A warning shows it stopped while the backend still looks for the fill, so it ends only with the backend
    @Test
    fun anOperationWhoseOutcomeIsPendingHasNotStopped() {
        val pending = decode("needsAttention", buyStep = "running", isOutcomePending = true)
        assertTrue(pending.isOutcomePending)
        assertFalse(pending.isStopped)
        assertFalse(pending.isFinished)

        assertTrue(decode("needsAttention", buyStep = "failed").isStopped)
        assertTrue(decode("failed", buyStep = "failed").isStopped)
        assertFalse(decode("running", buyStep = "running").isStopped)
        assertFalse(decode("completed", buyStep = "done").isStopped)
    }

    // An operation the backend follows, as the SDK sends it, with the step its wake is for
    private fun decode(
        state: String,
        buyStep: String,
        hasWake: Boolean = true,
        isOutcomePending: Boolean = false
    ): MApiOperation {
        val steps = listOf(
            """{"id":"deposit","state":"done"}""",
            """{"id":"arrival","state":"done"}""",
            """{"id":"buy","state":"$buyStep"}""",
            """{"id":"settlement","state":"pending"}"""
        ).joinToString(",")
        val wake = if (hasWake) ""","wake":{"step":"buy"}""" else ""
        val pending = if (isOutcomePending) ""","isOutcomePending":true""" else ""
        return moshi.adapter(MApiOperation::class.java).fromJson(
            """{"id":"op-1","kind":"addonOperation","accountId":"0-mainnet","state":"$state",
                "steps":[$steps],"createdAt":1,"updatedAt":2$wake$pending}"""
        )!!
    }
}
