package io.mywallet.app_air.uiagent.viewControllers.agent

import java.util.Date
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AgentSnowRequestsTest {
    private var stored: String? = null
    private val requests = AgentSnowRequests(read = { stored }, write = { stored = it })
    private val matcher = AgentSnowPhraseMatcher(
        mapOf(
            AgentSnowPhrase.START to listOf("Let it snow"),
            AgentSnowPhrase.STOP to listOf("Stop the snow")
        )
    )

    @Test
    fun snowOfALongChatGoesOnWhileItsRequestIsOlderThanTheLoadedMessages() {
        val request = listOf(1 to "Let it snow", 2 to "A little winter magic!")
        assertTrue(isSnowFalling(request))
        // Many questions later, older messages than the latest are still to load
        val latest = listOf(50 to "What's new?", 51 to "Nothing much.")
        assertTrue(
            "The snow goes on while its request is beyond the loaded messages",
            isSnowFalling(latest, hasOlderMessages = true)
        )

        // The request is edited into another question
        val edited = listOf(1 to "What's new?", 2 to "Nothing much.")
        assertFalse(isSnowFalling(edited, hasOlderMessages = true))
        assertFalse(isSnowFalling(latest, hasOlderMessages = true))
    }

    @Test
    fun editingARepeatedRequestKeepsTheSnowOfALongChat() {
        val request = listOf(1 to "Let it snow", 2 to "A little winter magic!")
        isSnowFalling(request)
        val latest = listOf(50 to "What's new?", 51 to "Nothing much.")
        val repeated = latest + listOf(52 to "Let it snow", 53 to "Still snowing!")
        assertTrue(isSnowFalling(repeated, hasOlderMessages = true))
        val later = listOf(56 to "Any news?", 57 to "Not yet.")
        assertTrue(
            "The repeated request changes nothing",
            isSnowFalling(later, hasOlderMessages = true)
        )

        // The repeated request is edited into another question
        val edited = latest + listOf(52 to "What's the TON price?", 54 to "$5")
        assertTrue(
            "The first request still stands",
            isSnowFalling(edited, hasOlderMessages = true)
        )
        assertTrue(isSnowFalling(request + edited))
    }

    @Test
    fun editingTheStopOfALongChatBringsItsSnowBack() {
        isSnowFalling(listOf(1 to "Let it snow", 2 to "A little winter magic!"))
        val latest = listOf(50 to "What's new?", 51 to "Nothing much.")
        val stop = latest + listOf(52 to "Stop the snow", 53 to "Done!")
        assertFalse(isSnowFalling(stop, hasOlderMessages = true))
        val later = listOf(56 to "Any news?", 57 to "Not yet.")
        assertFalse(
            "The stop still holds beyond the loaded messages",
            isSnowFalling(later, hasOlderMessages = true)
        )

        // The stop is edited into another question
        val edited = latest + listOf(52 to "Any news?", 54 to "Not yet.")
        assertTrue("The request stands again", isSnowFalling(edited, hasOlderMessages = true))
    }

    @Test
    fun forgetsTheDatesOnceSignOutClearsTheStorage() {
        requests.setChangeDates(listOf(Date(1_000)), "old")

        // Removing all wallets removes the saved dates from the storage
        stored = null

        assertEquals(emptyList<Date>(), requests.getChangeDates("old"))
        requests.setChangeDates(listOf(Date(2_000), Date(3_000)), "new")
        assertEquals("{\"new\":[2000,3000]}", stored)
    }

    @Test
    fun readsTheOneDateOfAnEarlierBuildAsNoSnow() {
        stored = "old\t1000"

        assertEquals(emptyList<Date>(), requests.getChangeDates("old"))
    }

    /**
     * Whether the snow falls in the chat as it shows [messages], the user's and the Agent's in turn at the given
     * seconds, with older ones left to load on scrolling up while [hasOlderMessages]. The chat then saves its snow.
     */
    private fun isSnowFalling(
        messages: List<Pair<Int, String>>,
        hasOlderMessages: Boolean = false
    ): Boolean {
        val timeline = messages.mapIndexed { index, (second, text) ->
            val role = if (index % 2 == 0) AgentMessageRole.USER else AgentMessageRole.ASSISTANT
            AgentMessage(role = role, text = text, date = Date(second * 1_000L))
        }
        val earlierDates = requests.getChangeDates(THREAD_ID).takeIf { hasOlderMessages }.orEmpty()
        val state = AgentSnowState.of(timeline, earlierDates, matcher)
        requests.setChangeDates(state.changeDates, THREAD_ID)
        return state.isFalling
    }

    private companion object {
        const val THREAD_ID = "snow-long-chat"
    }
}
