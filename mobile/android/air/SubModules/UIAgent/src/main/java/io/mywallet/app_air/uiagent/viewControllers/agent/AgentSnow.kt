package io.mywallet.app_air.uiagent.viewControllers.agent

import android.animation.ValueAnimator
import android.os.Build
import android.os.PowerManager
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.stores.ConfigStore
import java.text.Normalizer
import java.util.Date
import java.util.Locale
import java.util.WeakHashMap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** "Let it snow ❄️", which the client offers while the snow can fall; the server doesn't know it */
internal const val AGENT_SNOW_HINT_ID = "client.snowRequest"

/**
 * The server's starter hints, then the client's own: "Let it snow ❄️" once the server's hints have come, while the
 * snow can fall, and Contact Support last
 */
internal fun appendAgentClientHints(
    hints: List<AgentHint>,
    isSupportShown: Boolean
): List<AgentHint> {
    val isSnowOffered = hints.isNotEmpty() && canAgentSnowFall
    val clientHints = listOfNotNull(
        makeAgentSnowHint().takeIf { isSnowOffered },
        makeAgentSupportHint().takeIf { isSupportShown }
    )
    if (clientHints.isEmpty()) return hints
    return hints.take(MAX_AGENT_STARTER_HINTS - clientHints.size) + clientHints
}

internal val isAgentSnowAvailable: Boolean
    get() = ConfigStore.getEffectiveSeasonalTheme() == ConfigStore.SeasonalTheme.NEW_YEAR &&
        !WGlobalStorage.getIsSeasonalThemingDisabled()

/** The snow falls with the app's animations on, the system's animations kept and Battery Saver off */
internal val canAgentSnowFall: Boolean
    get() = isAgentSnowAvailable && WGlobalStorage.getAreAnimationsActive() &&
        (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || ValueAnimator.areAnimatorsEnabled()) &&
        ApplicationContextHolder.applicationContext.getSystemService(PowerManager::class.java)
            ?.isPowerSaveMode != true

private fun makeAgentSnowHint(): AgentHint {
    val phrase = "${AgentSnowPhrase.START.text} ❄️"
    return AgentHint(id = AGENT_SNOW_HINT_ID, title = phrase, subtitle = phrase, prompt = phrase)
}

/** The phrases with which the user brings snow to a chat and takes it away, each in any of the app's languages */
internal enum class AgentSnowPhrase(val key: String) {
    START("\$agent_snow_start"),
    STOP("\$agent_snow_stop");

    val text: String
        get() = LocaleController.getString(key)
}

/**
 * Matches a message to a phrase by its [texts]: a message is a phrase in any case, with or without accents and vowel marks, and
 * with any spacing, punctuation or emoji around its words
 */
internal class AgentSnowPhraseMatcher(texts: Map<AgentSnowPhrase, Collection<String>>) {
    private val phrasesByLetters = buildMap {
        for ((phrase, phraseTexts) in texts) {
            for (text in phraseTexts) {
                extractLetters(text).takeIf { it.isNotEmpty() }?.let { put(it, phrase) }
            }
        }
    }

    // Streaming answers rescan the timeline every frame. Keep matches without retaining discarded messages.
    private val phrasesByText = WeakHashMap<String, AgentSnowPhrase?>()

    fun findPhrase(text: String): AgentSnowPhrase? {
        val cached = phrasesByText[text]
        if (cached != null || phrasesByText.containsKey(text)) return cached
        return phrasesByLetters[extractLetters(text)].also { phrasesByText[text] = it }
    }

    private companion object {
        /**
         * Letters and the ones typed in their place: Turkish "ı" as "i", as capitals and keyboards without it write it,
         * and the forms of alef, kaf and yeh that Arabic and Persian keyboards differ in. Alef with a mark above or below
         * comes apart into the bare alef and its mark.
         */
        val SAME_LETTERS = mapOf(
            'ı'.code to 'i'.code,
            'ٱ'.code to 'ا'.code,
            'ك'.code to 'ک'.code,
            'ي'.code to 'ی'.code,
            'ى'.code to 'ی'.code
        )

        /**
         * The letters of [text] alone, in lower case and without accents or vowel marks, so that "Que nieve" and
         * "¡Qué  NIEVE!" are the same and so are phrases of the languages that write their words together, with spaces
         * or without. A letter typed in more than one way is taken in one of them.
         */
        fun extractLetters(text: String): String {
            // Taken apart, a letter and its accent or vowel mark are separate characters, and the mark is no letter
            val decomposed = Normalizer.normalize(text.lowercase(Locale.ROOT), Normalizer.Form.NFD)
            val letters = StringBuilder(decomposed.length)
            var index = 0
            while (index < decomposed.length) {
                val codePoint = decomposed.codePointAt(index)
                index += Character.charCount(codePoint)
                val letter = SAME_LETTERS[codePoint] ?: codePoint
                if (Character.isLetter(letter)) letters.appendCodePoint(letter)
            }
            return letters.toString()
        }
    }
}

/** The Android locale build collects both phrases in every language into one asset. */
internal object AgentSnowPhrases {
    private val everyLanguage = lazy {
        val phrases = runCatching {
            val assets = ApplicationContextHolder.applicationContext.assets
            JSONObject(assets.open("agent-snow.json").bufferedReader().use { it.readText() })
        }.getOrNull()
        AgentSnowPhraseMatcher(
            AgentSnowPhrase.entries.associateWith { phrase ->
                phrases?.optJSONArray(phrase.key)?.let { texts ->
                    List(texts.length()) { texts.optString(it) }
                } ?: listOf(phrase.text)
            }
        )
    }

    /** The phrases in every language, once [load] has read them */
    val matcher: AgentSnowPhraseMatcher?
        get() = everyLanguage.takeIf { it.isInitialized() }?.value

    suspend fun load() {
        withContext(Dispatchers.IO) { everyLanguage.value }
    }
}

/**
 * Whether a chat's snow falls, from the messages it shows. The user's "let it snow" brings the snow and "stop the snow"
 * takes it away, each once the Agent starts on the message: as its status line shows or its answer begins.
 */
internal data class AgentSnowState(
    val isFalling: Boolean = false,
    /** The Agent is still at work on the phrase that took effect last, so the snow it brought begins just now */
    val isTakingEffect: Boolean = false,
    /**
     * When the user sent the phrases that began and stopped the chat's snow, in turn from a beginning, so the snow
     * falls while there is an odd number of them
     */
    val changeDates: List<Date> = emptyList(),
    /** The phrase of the user's latest message, while the Agent hasn't started on it */
    val pendingPhrase: AgentSnowPhrase? = null,
    /** The chat shows messages of the user or the Agent, which tell whether the snow falls */
    val hasMessages: Boolean = false
) {
    companion object {
        /**
         * The state of the chat that shows [messages]. [earlierChangeDates] are the saved [changeDates] of a chat that
         * may have messages older than those it shows: the dates older than the first of them tell whether the snow
         * falls before it, and the messages decide from there.
         */
        fun of(
            messages: List<AgentMessage>,
            earlierChangeDates: List<Date>,
            matcher: AgentSnowPhraseMatcher
        ): AgentSnowState {
            val firstMessageDate = messages.firstOrNull {
                it.role == AgentMessageRole.USER || it.isAgentWork
            }?.date ?: return AgentSnowState()
            val changeDates = earlierChangeDates.filterTo(mutableListOf()) {
                it.before(firstMessageDate)
            }
            var isFalling = isFallingAfter(changeDates)
            var isTakingEffect = false
            var pendingPhrase: AgentSnowPhrase? = null
            lateinit var pendingPhraseDate: Date
            for (message in messages) {
                if (message.role == AgentMessageRole.USER) {
                    // A phrase the Agent never started on, as when it was stopped first, is gone with the next message
                    pendingPhrase = matcher.findPhrase(message.text)
                    pendingPhraseDate = message.date
                } else if (message.isAgentWork) {
                    val phrase = pendingPhrase ?: continue
                    val willFall = phrase == AgentSnowPhrase.START
                    if (willFall != isFalling) changeDates.add(pendingPhraseDate)
                    isFalling = willFall
                    isTakingEffect = message.isStreaming
                    pendingPhrase = null
                }
            }
            return AgentSnowState(
                isFalling,
                isTakingEffect,
                changeDates,
                pendingPhrase,
                hasMessages = true
            )
        }

        /** Whether the snow falls once the phrases sent at [changeDates] have taken effect */
        fun isFallingAfter(changeDates: List<Date>): Boolean = changeDates.size % 2 == 1

        // The Agent's answer, or its status line while it thinks; an answer stopped before it wrote anything does not count
        private val AgentMessage.isAgentWork: Boolean
            get() {
                val isAgents = role == AgentMessageRole.ASSISTANT && operator == null && !newsPost
                return isAgents && !isStopping && hasVisibleContent
            }
    }
}

/**
 * When the user sent the phrases that began and stopped the snow of each chat, so that a chat's snow goes on once they
 * are older than the messages the chat loads. The dates follow the storage, which removing all wallets clears.
 */
internal class AgentSnowRequests(
    private val read: () -> String? = WGlobalStorage::getAgentSnowRequests,
    private val write: (String) -> Unit = WGlobalStorage::setAgentSnowRequests
) {
    private val timesByThreadId = mutableMapOf<String, List<Long>>()
    private var storedText: String? = null
    private var isRead = false

    fun getChangeDates(threadId: String): List<Date> {
        syncWithStorage()
        return timesByThreadId[threadId].orEmpty().map(::Date)
    }

    fun setChangeDates(dates: List<Date>, threadId: String) {
        syncWithStorage()
        val times = dates.map { it.time }
        if (timesByThreadId[threadId].orEmpty() == times) return
        if (times.isEmpty()) timesByThreadId.remove(threadId) else timesByThreadId[threadId] = times
        if (timesByThreadId.size > MAX_REMEMBERED_CHATS) {
            timesByThreadId.minByOrNull { it.value.last() }?.let { timesByThreadId.remove(it.key) }
        }
        val text = JSONObject(timesByThreadId.mapValues { JSONArray(it.value) }).toString()
        write(text)
        storedText = text
    }

    private fun syncWithStorage() {
        val text = read()
        if (isRead && text == storedText) return
        isRead = true
        storedText = text
        timesByThreadId.clear()
        // Text of another shape holds no dates
        val json = text?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return
        for (threadId in json.keys()) {
            val array = json.optJSONArray(threadId) ?: continue
            val times = List(array.length()) { array.optLong(it) }
            if (times.isNotEmpty()) timesByThreadId[threadId] = times
        }
    }

    companion object {
        val shared by lazy { AgentSnowRequests() }

        // Chats beyond this many, those whose snow changed longest ago first, are forgotten
        private const val MAX_REMEMBERED_CHATS = 100
    }
}
