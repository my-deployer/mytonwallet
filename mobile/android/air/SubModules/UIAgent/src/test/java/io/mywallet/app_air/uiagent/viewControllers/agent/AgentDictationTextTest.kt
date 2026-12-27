package io.mywallet.app_air.uiagent.viewControllers.agent

import io.mywallet.app_air.uiagent.viewControllers.agent.views.AgentDictationText
import io.mywallet.app_air.uiagent.viewControllers.agent.views.AgentDictationTextPart
import io.mywallet.app_air.uiagent.viewControllers.agent.views.sendAgentDictationText
import org.junit.Assert.assertEquals
import org.junit.Test

class AgentDictationTextTest {
    @Test
    fun rejectedDictationSendKeepsTheQuestionInTheField() {
        var draft = "Existing draft"
        val sent = mutableListOf<String>()

        sendAgentDictationText(" Existing draft Recognized speech ", { draft = it }) { question ->
            assertEquals(question, draft)
            sent.add(question)
            false
        }

        assertEquals(listOf("Existing draft Recognized speech"), sent)
        assertEquals("Existing draft Recognized speech", draft)
    }

    @Test
    fun acceptedDictationSendClearsTheFieldAfterSendingTheQuestion() {
        var draft = "Existing draft"
        val sent = mutableListOf<String>()

        sendAgentDictationText("Existing draft Recognized speech", { draft = it }) { question ->
            assertEquals("Existing draft Recognized speech", draft)
            sent.add(question)
            true
        }

        assertEquals(listOf("Existing draft Recognized speech"), sent)
        assertEquals("", draft)
    }

    // Cancelling a recording must not take away what the user typed while it was made
    @Test
    fun cancellingKeepsWhatTheUserTypedAndTakesOnlyTheDictatedText() {
        val text = AgentDictationText("Hi", 2, 2)
        text.hear("there", 0f)
        text.edit("Hi there!", 9, 9, LATER)

        assertEquals("Hi there!", text.view(LATER).text)
        assertEquals("Hi!", text.typedText)
    }

    // What the recording hears goes at the caret, a space apart, and never rewrites a word the user corrected
    @Test
    fun dictationGoesAtTheCaretAndLeavesTheUsersCorrections() {
        val text = AgentDictationText("Buy  now", 4, 4)
        text.hear("How mach", 0f)
        assertEquals("Buy How mach now", text.view(LATER).text)

        text.edit("Buy How much now", 12, 12, LATER)
        text.hear("How match did", LATER)
        assertEquals("Buy How much did now", text.view(2 * LATER).text)

        text.select(0, 0, 2 * LATER)
        text.hear("How match did I", 2 * LATER)
        assertEquals("I Buy How much did now", text.view(3 * LATER).text)
    }

    // The caret goes wherever the user puts it in what the recording heard, inside a word too, instead of jumping to
    // the end of the dictated text
    @Test
    fun theCaretStaysWhereverTheUserPutsItInTheDictatedText() {
        val text = AgentDictationText("Hey there", 4, 4)
        text.hear("How much did", 0f)

        for (caret in listOf(10, 16)) {
            text.select(caret, caret, LATER)
            val view = text.view(LATER)
            assertEquals("Hey How much did there", view.text)
            assertEquals(caret, view.selectionStart)
            assertEquals(caret, view.selectionEnd)
        }
        text.hear("How much did I", LATER)
        assertEquals("Hey How much did I there", text.view(2 * LATER).text)
        assertEquals("Hey there", text.typedText)
    }

    // Cancelling after the user corrects one heard word keeps that word alone, a space apart from the user's text, and
    // takes away the rest of what the recording heard
    @Test
    fun cancellingKeepsOnlyTheWordsTheUserEdited() {
        val text = AgentDictationText("Hello later", 5, 5)
        text.hear("one two three", 0f)
        text.edit("Hello one too three later", 12, 12, LATER)

        assertEquals("Hello one too three later", text.view(LATER).text)
        assertEquals("Hello too later", text.typedText)
    }

    // Typing on at the end of a heard word makes it the user's, so cancelling keeps the whole word, not the letters
    // typed; and where the caret split what the recording heard, an edit keeps only the word it changes
    @Test
    fun cancellingKeepsAWordTypedOnAndOnlyTheEditedWordOfASplitText() {
        val word = AgentDictationText("", 0, 0)
        word.hear("cat", 0f)
        word.edit("cats", 4, 4, LATER)
        assertEquals("cats", word.typedText)

        val split = AgentDictationText("", 0, 0)
        split.hear("one two three", 0f)
        split.select(4, 4, LATER)
        split.edit("one too three", 6, 6, LATER)
        assertEquals("one too three", split.view(LATER).text)
        assertEquals("too", split.typedText)

        // A word the caret split goes whole as an edit takes either part
        val splitWord = AgentDictationText("", 0, 0)
        splitWord.hear("one two", 0f)
        splitWord.select(5, 5, LATER)
        splitWord.edit("one too", 6, 6, LATER)
        assertEquals("too", splitWord.typedText)
    }

    // In a script written without spaces each character is a word: what recognition hears on after the user moves
    // the caret still comes in, no space keeps it apart from such text, and an edit makes only its characters the
    // user's
    @Test
    fun aScriptWithoutSpacesTakesEachCharacterAsAWord() {
        for ((heard, heardOn, shown) in listOf(
            Triple("你好", "你好世界", "世界你好"),
            Triple("สวัสดี", "สวัสดีครับ", "ครับสวัสดี"),
            Triple("iPhone很好", "iPhone很好用", "用iPhone很好")
        )) {
            val text = AgentDictationText("", 0, 0)
            text.hear(heard, 0f)
            text.select(0, 0, LATER)
            text.hear(heardOn, LATER)
            assertEquals(shown, text.view(2 * LATER).text)
        }

        val draft = AgentDictationText("我想", 2, 2)
        draft.hear("你好", 0f)
        assertEquals("我想你好", draft.view(LATER).text)

        val edited = AgentDictationText("", 0, 0)
        edited.hear("你号世界", 0f)
        edited.edit("你好世界", 2, 2, LATER)
        edited.hear("你号世界", LATER)
        assertEquals("你好世界", edited.view(2 * LATER).text)
        assertEquals("好", edited.typedText)

        val typedOn = AgentDictationText("", 0, 0)
        typedOn.hear("你好", 0f)
        typedOn.edit("你好吗", 3, 3, LATER)
        assertEquals("吗", typedOn.typedText)
    }

    // Deleting a heard word leaves the words beside it as heard, so cancelling takes them away
    @Test
    fun cancellingTakesTheWordsBesideADeletedOne() {
        val text = AgentDictationText("", 0, 0)
        text.hear("one two six", 0f)
        text.edit("one six", 4, 4, LATER)
        assertEquals("one six", text.view(LATER).text)
        assertEquals("", text.typedText)
    }

    // The edit is where the caret shows it, also among repeated words: deleting the draft's "one " before the heard
    // "one" leaves the heard one, which cancelling takes away
    @Test
    fun anEditAmongRepeatedWordsIsWhereTheCaretShowsIt() {
        val text = AgentDictationText("one ", 4, 4)
        text.hear("one", 0f)
        text.edit("one", 0, 0, LATER)
        assertEquals("one", text.view(LATER).text)
        assertEquals("", text.typedText)
    }

    // A word the user edited stays theirs while recognition takes it back for a while, so it doesn't come in again as
    // recognition hears it once more
    @Test
    fun aWordTheUserEditedDoesNotComeInAgainAfterRecognitionTakesItBack() {
        val text = AgentDictationText("", 0, 0)
        text.hear("one two", 0f)
        text.edit("one too", 7, 7, LATER)
        text.hear("one", LATER)
        text.hear("one two three", 2 * LATER)
        assertEquals("one too three", text.view(3 * LATER).text)
    }

    // Words recognition hears in place of the user's that keep few of their letters, as "two three" for "one", take
    // their place one for one, so the words after them still come in
    @Test
    fun wordsHeardAfterARewriteOfTheUsersWordsStillComeIn() {
        val text = AgentDictationText("", 0, 0)
        text.hear("one", 0f)
        text.select(0, 0, LATER)
        text.hear("two three", LATER)
        assertEquals("three one", text.view(2 * LATER).text)
    }

    // Words recognition joins or splits right after the caret moved away from them must not swallow the words heard
    // after them, which go where the caret now is
    @Test
    fun wordsHeardAfterJoinedOrSplitOnesStillComeIn() {
        val joined = AgentDictationText("", 0, 0)
        joined.hear("May Wallet", 0f)
        joined.select(0, 0, LATER)
        joined.hear("MyWallet please", LATER)
        assertEquals("please May Wallet", joined.view(2 * LATER).text)

        val split = AgentDictationText("", 0, 0)
        split.hear("MyWallet", 0f)
        split.select(0, 0, LATER)
        split.hear("My Wallet please", LATER)
        assertEquals("please MyWallet", split.view(2 * LATER).text)
    }

    // Words recognition may still revise show dimmed, and brighten from the moment it commits them, keeping their keys
    @Test
    fun wordsRecognitionMayReviseShowDimmedUntilItCommitsThem() {
        val text = AgentDictationText("", 0, 0)
        // "How much" is committed, "did I" not yet
        text.hear("How much did I", 0f, 8)
        val heard = text.view(LATER).parts.filterIsInstance<AgentDictationTextPart.Dictated>()
            .flatMap { it.characters }
        assertEquals(" did I", heard.filter { it.isTentative }.joinToString("") { it.text })

        text.hear("How much did I spend", LATER, 14)
        val after = text.view(2 * LATER).parts.filterIsInstance<AgentDictationTextPart.Dictated>()
            .flatMap { it.characters }
        assertEquals(" spend", after.filter { it.isTentative }.joinToString("") { it.text })
        assertEquals(heard.map { it.key }, after.take(14).map { it.key })
        assertEquals(
            listOf(LATER),
            after.subList(8, 14).map { it.confirmedAt }.distinct()
        )
        assertEquals(
            listOf(Float.NEGATIVE_INFINITY),
            after.take(8).map { it.confirmedAt }.distinct()
        )
    }

    private companion object {
        // Long enough for any batch of characters to have come in and any word to have faded out
        const val LATER = 1000f
    }
}
