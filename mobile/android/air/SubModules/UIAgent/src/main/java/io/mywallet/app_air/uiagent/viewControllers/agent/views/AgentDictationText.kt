package io.mywallet.app_air.uiagent.viewControllers.agent.views

import java.text.BreakIterator
import kotlin.math.max
import kotlin.math.min

/** A character the dictation brought into the field */
internal data class AgentDictationCharacter(
    val text: String,
    /** New for every character that comes in, also one in another's place */
    val key: Int,
    /** When the character comes into the field, in milliseconds */
    val dueAt: Float,
    /** Recognition may still revise it, so it shows dimmed */
    val isTentative: Boolean = false,
    /** When recognition committed it after it showed dimmed, in milliseconds */
    val confirmedAt: Float = Float.NEGATIVE_INFINITY
)

/** The field's text: what the user typed, and runs of the characters the dictation brought, which come and go */
internal sealed interface AgentDictationTextPart {
    data class Typed(val text: String) : AgentDictationTextPart

    data class Dictated(val characters: List<AgentDictationCharacter>) : AgentDictationTextPart
}

internal class AgentDictationTextView(
    val text: String,
    val parts: List<AgentDictationTextPart>,
    val selectionStart: Int,
    val selectionEnd: Int
)

/**
 * The text of a field the user dictates into while typing, as system dictation on the iPhone keeps it, and as the web
 * app's `DictationText` does: what the recording hears goes where the caret is, and the user may type, delete and
 * move the caret meanwhile. Words the recording hears differently later take the place of the earlier ones letter by
 * letter: the letters they share stay, and only the others go and come. Words recognition may still revise show
 * dimmed until it commits them. Text the user has edited or left behind by moving the caret is no longer rewritten.
 * Until the dictation ends, the text it brought stays apart from the user's, so that cancelling takes only it away.
 *
 * It starts at the caret, or at the selection's end, in [text]. With [isInstant], as without motion, what it hears
 * comes all at once.
 */
internal class AgentDictationText(
    text: String,
    selectionStart: Int,
    selectionEnd: Int,
    private val isInstant: Boolean = false
) {
    private class Word(val token: String, val characters: List<AgentDictationCharacter>) {
        // Recognition may still revise the word
        var isTentative = false

        // The parts of a word the caret split share it: an edit to either part makes the whole word the user's
        var splitId: Int? = null
    }

    private sealed class Piece

    private class TypedPiece(var text: String) : Piece()

    private class DictatedPiece : Piece() {
        var words: List<Word> = emptyList()

        // The spaces that keep the dictated text apart from the text around it, decided as its first word shows
        var leading: String? = null
        var trailing: String? = null
    }

    // A place in the text that keeps to its piece as the text around it changes, or to the end of the live piece
    private class Locator(val piece: Piece, val offset: Int, val isLiveEnd: Boolean = false)

    private class Span(val start: Int, val end: Int, val text: String)

    private class Layout(val text: String, val spans: Map<Piece, Span>)

    private enum class Kind { KEEP, DELETE, INSERT }

    private data class Operation(val kind: Kind, val token: String)

    private var pieces: MutableList<Piece>
    private var live: DictatedPiece?

    // The recording's transcript as last heard, as words and the spaces between them
    private var transcript: List<String> = emptyList()

    // How many of the transcript's tokens are no longer the live piece's: the user moved on from them
    private var frozenCount = 0

    private var selectionStartLocator: Locator
    private var selectionEndLocator: Locator
    private var nextKey = 0

    // The keys of the characters that show dimmed, and when recognition committed those it no longer revises
    private val tentativeKeys = HashSet<Int>()
    private val confirmedAt = HashMap<Int, Float>()

    init {
        val end = max(selectionStart, selectionEnd).coerceIn(0, text.length)
        val start = min(selectionStart, selectionEnd).coerceIn(0, end)
        val before = TypedPiece(text.substring(0, end))
        val after = TypedPiece(text.substring(end))
        val live = DictatedPiece()
        this.live = live
        pieces = mutableListOf(before, live, after)
        selectionEndLocator =
            if (start == end) Locator(live, 0, isLiveEnd = true) else Locator(before, end)
        selectionStartLocator = if (start == end) selectionEndLocator else Locator(before, start)
    }

    /**
     * Puts the recording's whole [transcript] as heard into the field in place of what it heard before. Recognition may
     * still revise the words after its first [stableLength] characters.
     */
    fun hear(transcript: String, now: Float, stableLength: Int = transcript.length) {
        val tokens = tokenize(transcript)
        val boundary = findFrozenBoundary(diffTokens(this.transcript, tokens), frozenCount)
        // Recognition may take back the last of the user's words for a while, as "one two" heard as "one" before
        // "one two three": they stay the user's, so that they don't come in again when it hears them once more
        val frozen = this.transcript.subList(0, frozenCount)
        val isWithdrawn = boundary < frozen.size &&
            tokens.subList(0, boundary) == frozen.subList(0, boundary)
        if (isWithdrawn) {
            this.transcript = frozen + tokens.subList(boundary, tokens.size)
            frozenCount = frozen.size
        } else {
            this.transcript = tokens
            frozenCount = boundary
        }
        val live = live ?: return

        var first = boundary
        var last = tokens.size
        while (first < last && isSeparator(tokens[first])) first++
        while (last > first && isSeparator(tokens[last - 1])) last--
        // The first word that starts past the committed text, and every one after it, may still change
        var offset = 0
        var tentativeFrom = last
        for ((index, token) in tokens.withIndex()) {
            if (index >= first && offset >= stableLength) {
                tentativeFrom = index
                break
            }
            offset += token.length
        }
        updateWords(live, tokens.subList(first, last), now)
        live.words.forEachIndexed { index, word ->
            word.isTentative = first + index >= tentativeFrom
        }
        noteTentative(live, now)
    }

    /** The user changed the field's text to [text], and the selection to [selectionStart]–[selectionEnd] */
    fun edit(text: String, selectionStart: Int, selectionEnd: Int, now: Float) {
        val before = layout(now)
        val shortest = min(before.text.length, text.length)
        // The change ends where the caret is after it, which tells repeated text apart: deleting the first "one " of
        // "one one" leaves the caret before the second
        val suffixLimit = min(shortest, text.length - selectionEnd.coerceIn(0, text.length))
        var suffix = 0
        while (
            suffix < suffixLimit &&
            before.text[before.text.length - 1 - suffix] == text[text.length - 1 - suffix]
        ) {
            suffix++
        }
        var start = 0
        while (start < shortest - suffix && before.text[start] == text[start]) start++
        val end = before.text.length - suffix
        val inserted = text.substring(start, text.length - suffix)
        // The characters on either side of the edit once made
        val previous = inserted.lastCodePoint() ?: before.text.take(start).lastCodePoint()
        val next = inserted.firstCodePoint() ?: before.text.drop(end).firstCodePoint()

        // An edit inside dictated text makes the words it changes the user's, as does a word typed on at its edge
        var edited: List<Piece> = ArrayList()
        val takenSplitIds = HashSet<Int>()
        for ((index, piece) in pieces.withIndex()) {
            val span = before.spans.getValue(piece)
            val isInside = if (start == end) {
                (start > span.start && start < span.end) || continuesWord(span, start, inserted)
            } else {
                start < span.end && end > span.start
            }
            if (piece !is DictatedPiece || !isInside) {
                edited += piece
                continue
            }
            if (piece === live) freezeLive(now)
            edited += takeEditedWords(
                piece,
                start - span.start,
                end - span.start,
                previous = previous,
                next = next,
                keptBefore = getTypedText(edited),
                keptAfter = getTypedText(pieces.subList(index + 1, pieces.size)),
                takenSplitIds = takenSplitIds,
                now = now
            )
        }
        // The other part of a word the caret split goes with the part the user edited
        if (takenSplitIds.isNotEmpty()) {
            edited = edited.flatMap { piece ->
                if (piece !is DictatedPiece) return@flatMap listOf(piece)
                takeSplitParts(piece, takenSplitIds, now)
            }
        }
        pieces = edited.toMutableList()
        pieces = applyEdit(layout(now), start, end, inserted)
        select(selectionStart, selectionEnd, now)
    }

    /**
     * The user moved the caret: what the recording hears next goes there, and what it heard before stays where it
     * is. While text is selected, the recording goes on where it was.
     */
    fun select(selectionStart: Int, selectionEnd: Int, now: Float) {
        val layout = layout(now)
        val start = selectionStart.coerceIn(0, layout.text.length)
        val end = selectionEnd.coerceIn(0, layout.text.length)
        val isCaret = start == end
        val live = live
        if (live != null && (!isCaret || end == layout.spans.getValue(live).end)) {
            selectionStartLocator =
                if (isCaret) Locator(live, 0, isLiveEnd = true) else locate(start, now)
            selectionEndLocator = if (isCaret) selectionStartLocator else locate(end, now)
            return
        }

        if (live != null) {
            if (live.words.isEmpty()) pieces.removeAll { it === live }
            freezeLive(now)
        }
        val newLive = DictatedPiece()
        pieces = insertAt(locate(end, now), newLive, now)
        this.live = newLive
        selectionEndLocator = Locator(newLive, 0, isLiveEnd = true)
        selectionStartLocator = if (isCaret) selectionEndLocator else locate(start, now)
    }

    /** The text without what the dictation brought, as cancelling leaves it */
    val typedText: String
        get() = getTypedText(pieces)

    /** Whether characters still come in after [now] */
    fun isMoving(now: Float): Boolean = pieces.any { piece ->
        piece is DictatedPiece && piece.words.any { word -> word.characters.any { it.dueAt > now } }
    }

    /** When the last character that has come or will come settles, [settleMs] after it came */
    fun getSettledAt(settleMs: Float): Float {
        var last = Float.NEGATIVE_INFINITY
        for (piece in pieces) {
            if (piece !is DictatedPiece) continue
            for (word in piece.words) {
                for (character in word.characters) last = max(last, character.dueAt + settleMs)
            }
        }
        return last
    }

    /** The field's text at [now], with the dictated characters that show then and the selection */
    fun view(now: Float): AgentDictationTextView {
        val layout = layout(now)
        val parts = ArrayList<AgentDictationTextPart>()
        for (piece in pieces) {
            if (layout.spans.getValue(piece).text.isEmpty()) continue
            when (piece) {
                is TypedPiece -> parts.add(AgentDictationTextPart.Typed(piece.text))

                is DictatedPiece -> {
                    piece.leading?.takeIf {
                        it.isNotEmpty()
                    }?.let { parts.add(AgentDictationTextPart.Typed(it)) }
                    parts.add(AgentDictationTextPart.Dictated(getViewCharacters(piece, now)))
                    piece.trailing?.takeIf {
                        it.isNotEmpty()
                    }?.let { parts.add(AgentDictationTextPart.Typed(it)) }
                }
            }
        }
        return AgentDictationTextView(
            text = layout.text,
            parts = parts,
            selectionStart = resolve(selectionStartLocator, layout),
            selectionEnd = resolve(selectionEndLocator, layout)
        )
    }

    // The words of a dictated piece that an edit from [start] to [end] in its text changes become the user's, as do
    // those it reaches at their end or start where it joins them with the [previous] or [next] character around it
    // once made, or carries them on; the rest stays the dictation's, to go if it is cancelled. The space before those
    // words goes with them where the user's text before would otherwise run into them, and the space after them where
    // the user's text after would.
    private fun takeEditedWords(
        piece: DictatedPiece,
        start: Int,
        end: Int,
        previous: Int?,
        next: Int?,
        keptBefore: String,
        keptAfter: String,
        takenSplitIds: MutableSet<Int>,
        now: Float
    ): List<Piece> {
        fun toSeparator(separator: String?) = if (separator.isNullOrEmpty()) {
            emptyList()
        } else {
            val characters = splitCharacters(separator).map {
                AgentDictationCharacter(it, nextKey++, Float.NEGATIVE_INFINITY)
            }
            listOf(Word(separator, characters))
        }
        val pieceWords = toSeparator(piece.leading) + piece.words + toSeparator(piece.trailing)
        var offset = 0
        val shownWords = pieceWords.map { word ->
            val text = word.characters.filter { it.dueAt <= now }.joinToString("") { it.text }
            Span(offset, offset + text.length, text).also { offset += text.length }
        }
        fun isTouched(word: Span): Boolean {
            if (word.text.isEmpty()) return false
            val isOverlapped = if (start == end) {
                word.start < start && start < word.end
            } else {
                word.start < end && word.end > start
            }
            if (isOverlapped || isSpace(word.text)) return isOverlapped
            if (isUnspaced(word.text.firstCodePoint())) return false
            return (word.end == start && isWordCharacter(next) && !isUnspaced(next)) ||
                (word.start == end && isWordCharacter(previous) && !isUnspaced(previous))
        }
        fun toDictated(part: List<Word>) = if (part.any { it.characters.isNotEmpty() }) {
            listOf(
                DictatedPiece().apply {
                    leading = ""
                    trailing = ""
                    words = part
                }
            )
        } else {
            emptyList()
        }
        var first = shownWords.indexOfFirst { isTouched(it) }
        if (first < 0) {
            // A space or a mark typed between heard words changes none of them: it goes between them as the user's
            val index = shownWords.count { it.text.isNotEmpty() && it.end <= start }
            return toDictated(pieceWords.subList(0, index)) + TypedPiece("") +
                toDictated(pieceWords.subList(index, pieceWords.size))
        }
        var last = shownWords.indexOfLast { isTouched(it) }
        if (first > 0 && isSpace(shownWords[first - 1].text) &&
            keptBefore.lastOrNull()?.isWhitespace() == false
        ) {
            first--
        }
        val following = keptAfter.firstOrNull()
        if (last < pieceWords.lastIndex && isSpace(shownWords[last + 1].text) &&
            following != null && !following.isWhitespace() && following !in CLOSING_PUNCTUATION
        ) {
            last++
        }

        pieceWords.subList(first, last + 1).mapNotNullTo(takenSplitIds) { it.splitId }
        return toDictated(pieceWords.subList(0, first)) +
            TypedPiece(shownWords.subList(first, last + 1).joinToString("") { it.text }) +
            toDictated(pieceWords.subList(last + 1, pieceWords.size))
    }

    // The words the user moved on from are no longer revised
    private fun freezeLive(now: Float) {
        live?.let { piece ->
            piece.words.forEach { it.isTentative = false }
            noteTentative(piece, now)
        }
        live = null
        frozenCount = transcript.size
    }

    // Characters that showed dimmed and that recognition has now committed brighten from [now]
    private fun noteTentative(piece: DictatedPiece, now: Float) {
        for (word in piece.words) {
            for (character in word.characters) {
                if (word.isTentative) {
                    tentativeKeys.add(character.key)
                    confirmedAt.remove(character.key)
                } else if (tentativeKeys.remove(character.key)) {
                    confirmedAt[character.key] = now
                }
            }
        }
    }

    private fun getViewCharacters(piece: DictatedPiece, now: Float) = piece.words.flatMap { word ->
        word.characters.filter { it.dueAt <= now }.map { character ->
            val confirmed = confirmedAt[character.key]
            if (word.isTentative || confirmed != null) {
                character.copy(
                    isTentative = word.isTentative,
                    confirmedAt = confirmed ?: Float.NEGATIVE_INFINITY
                )
            } else {
                character
            }
        }
    }

    // A run of words the transcript took back, the words it heard in their place, and for each letter of those the
    // index of the letter it keeps from the run, or -1 for one that comes in
    private class Block(
        val kept: Word? = null,
        val removed: List<AgentDictationCharacter> = emptyList(),
        val inserted: List<List<String>> = emptyList(),
        val matches: IntArray = IntArray(0)
    )

    // Words the transcript keeps keep their characters. Where it hears words differently, the letters the old and new
    // words share stay, the other old ones go at once, and the new ones come in one after another, so a correction
    // shows only in the letters it changes: "muc" becoming "much" or "здесь." becoming "здесь," brings in one letter.
    private fun updateWords(piece: DictatedPiece, heard: List<String>, now: Float) {
        val blocks = ArrayList<Block>()
        var removed = ArrayList<AgentDictationCharacter>()
        var inserted = ArrayList<List<String>>()
        var addedCount = 0
        fun closeBlock() {
            if (inserted.isNotEmpty()) {
                val matches = matchCharacters(removed.map { it.text }, inserted.flatten())
                addedCount += matches.count { it < 0 }
                blocks.add(Block(removed = removed, inserted = inserted, matches = matches))
            }
            removed = ArrayList()
            inserted = ArrayList()
        }
        var oldIndex = 0
        for ((kind, token) in diffTokens(piece.words.map { it.token }, heard)) {
            when (kind) {
                Kind.KEEP -> {
                    closeBlock()
                    blocks.add(Block(kept = piece.words[oldIndex++]))
                }

                Kind.DELETE -> removed.addAll(piece.words[oldIndex++].characters)

                Kind.INSERT -> inserted.add(splitCharacters(token))
            }
        }
        closeBlock()

        val step = when {
            isInstant -> 0f
            addedCount > 1 -> min(CHARACTER_STEP_MS, BATCH_MAX_MS / (addedCount - 1))
            else -> CHARACTER_STEP_MS
        }
        var nextDueAt = now
        piece.words = blocks.flatMap { block ->
            block.kept?.let { return@flatMap listOf(it) }
            var index = 0
            block.inserted.map { texts ->
                val characters = texts.map { text ->
                    val match = block.matches[index++]
                    if (match >= 0) {
                        block.removed[match]
                    } else {
                        AgentDictationCharacter(text, nextKey++, nextDueAt).also {
                            nextDueAt += step
                        }
                    }
                }
                Word(texts.joinToString(""), characters)
            }
        }
    }

    private fun layout(now: Float): Layout {
        val spans = HashMap<Piece, Span>()
        val text = StringBuilder()
        for ((index, piece) in pieces.withIndex()) {
            when (piece) {
                is TypedPiece -> {
                    spans[piece] = Span(text.length, text.length + piece.text.length, piece.text)
                    text.append(piece.text)
                }

                is DictatedPiece -> {
                    val shown = getShownCharacters(piece, now).joinToString("") { it.text }
                    if (shown.isEmpty()) {
                        spans[piece] = Span(text.length, text.length, "")
                        continue
                    }
                    if (piece.leading == null) {
                        val previous = text.lastOrNull()
                        val after = getTextAfter(index, now)
                        val next = after.firstOrNull()
                        // No space keeps it apart from text in a script written without spaces
                        val previousCodePoint = if (text.isEmpty()) {
                            null
                        } else {
                            Character.codePointBefore(text, text.length)
                        }
                        val isUnspacedBefore =
                            isUnspaced(previousCodePoint) || isUnspaced(shown.firstCodePoint())
                        val isUnspacedAfter =
                            isUnspaced(shown.lastCodePoint()) || isUnspaced(after.firstCodePoint())
                        val canSpaceBefore =
                            previous != null && !previous.isWhitespace() && !isUnspacedBefore
                        piece.leading = if (canSpaceBefore) " " else ""
                        piece.trailing =
                            if (next != null && next !in CLOSING_PUNCTUATION &&
                                !next.isWhitespace() && !isUnspacedAfter
                            ) {
                                " "
                            } else {
                                ""
                            }
                    }
                    val pieceText = "${piece.leading}$shown${piece.trailing}"
                    spans[piece] = Span(text.length, text.length + pieceText.length, pieceText)
                    text.append(pieceText)
                }
            }
        }
        return Layout(text.toString(), spans)
    }

    private fun getShownCharacters(piece: DictatedPiece, now: Float) =
        piece.words.flatMap { it.characters }.filter { it.dueAt <= now }

    private fun getTextAfter(index: Int, now: Float): String {
        for (piece in pieces.subList(index + 1, pieces.size)) {
            when (piece) {
                is TypedPiece -> if (piece.text.isNotEmpty()) return piece.text

                is DictatedPiece -> {
                    val shown = getShownCharacters(piece, now)
                    if (shown.isNotEmpty()) return "${piece.leading.orEmpty()}${shown.first().text}"
                }
            }
        }
        return ""
    }

    private fun locate(position: Int, now: Float): Locator {
        val layout = layout(now)
        var fallback: Locator? = null
        for (piece in pieces) {
            val span = layout.spans.getValue(piece)
            if (position < span.start || position > span.end) continue
            // A place between two pieces belongs to the typed one, where typing goes
            if (piece is TypedPiece) return Locator(piece, position - span.start)
            if (fallback == null) fallback = Locator(piece, position - span.start)
        }
        val last = pieces.last()
        return fallback ?: Locator(last, layout.spans.getValue(last).text.length)
    }

    private fun resolve(locator: Locator, layout: Layout): Int {
        val span = layout.spans[locator.piece] ?: return layout.text.length
        // The caret at the end of the piece the recording speaks into stays at its end
        if (locator.isLiveEnd) return span.end
        return span.start + min(locator.offset, span.text.length)
    }

    // Replaces the text from [start] to [end] with [inserted], in typed pieces only: the edit has made the dictated
    // words it reaches typed, and an edit at the edge of dictated text goes into the typed text beside it
    private fun applyEdit(
        layout: Layout,
        start: Int,
        end: Int,
        inserted: String
    ): MutableList<Piece> {
        val result = ArrayList<Piece>()
        var isInserted = false
        for (piece in pieces) {
            val span = layout.spans.getValue(piece)
            if (piece is DictatedPiece) {
                val isEmptyHere = start == span.start && span.start == span.end
                if (!isInserted && isEmptyHere && result.lastOrNull() !is TypedPiece) {
                    result.add(TypedPiece(inserted))
                    isInserted = true
                }
                result.add(piece)
                continue
            }
            var text = (piece as TypedPiece).text
            if (start <= span.end && end >= span.start) {
                val from = max(start, span.start) - span.start
                val to = min(end, span.end) - span.start
                text =
                    text.substring(0, from) + (if (isInserted) "" else inserted) +
                    text.substring(max(to, from))
                isInserted = true
            }
            val last = result.lastOrNull()
            if (last is TypedPiece) {
                last.text += text
            } else {
                result.add(TypedPiece(text))
            }
        }
        return result
    }

    // Puts [inserted] at the locator's offset in its piece's text, which may be anywhere, inside a word too. A dictated
    // piece splits there, and the spaces that kept it apart from the text around it become its characters, which the
    // halves share.
    private fun insertAt(
        locator: Locator,
        inserted: DictatedPiece,
        now: Float
    ): MutableList<Piece> = pieces.flatMapTo(ArrayList<Piece>()) { current ->
        when {
            current !== locator.piece -> listOf(current)

            current is TypedPiece -> {
                val offset = locator.offset.coerceIn(0, current.text.length)
                listOf(
                    TypedPiece(current.text.substring(0, offset)),
                    inserted,
                    TypedPiece(current.text.substring(offset))
                )
            }

            else -> split(current as DictatedPiece, locator.offset, inserted, now)
        }
    }

    private fun split(
        piece: DictatedPiece,
        offset: Int,
        inserted: DictatedPiece,
        now: Float
    ): List<Piece> {
        if (offset <= 0 || getShownCharacters(piece, now).isEmpty()) return listOf(inserted, piece)
        fun toCharacters(separator: String?) = splitCharacters(separator.orEmpty()).map {
            AgentDictationCharacter(it, nextKey++, Float.NEGATIVE_INFINITY)
        }
        val characters = toCharacters(piece.leading) +
            piece.words.flatMap { it.characters } +
            toCharacters(piece.trailing)
        // The split goes after the characters that show up to [offset], with any still to come among them
        var length = 0
        var index = characters.size
        for ((i, character) in characters.withIndex()) {
            if (length >= offset) {
                index = i
                break
            }
            if (character.dueAt <= now) length += character.text.length
        }
        if (index >= characters.size) return listOf(piece, inserted)
        val splitIds = HashMap<Int, Int>()
        for (word in piece.words) {
            val splitId = word.splitId ?: continue
            for (character in word.characters) splitIds[character.key] = splitId
        }
        val before = dictatedOf(characters.subList(0, index), splitIds)
        val after = dictatedOf(characters.subList(index, characters.size), splitIds)
        // A word the caret splits stays one word, which an edit to either part takes whole
        val head = before.words.lastOrNull()
        val tail = after.words.firstOrNull()
        if (head != null && tail != null && !isSpace(head.token) && !isSpace(tail.token) &&
            !isUnspaced(head.token.firstCodePoint()) && !isUnspaced(tail.token.firstCodePoint())
        ) {
            val splitId = head.splitId ?: tail.splitId ?: nextKey++
            head.splitId = splitId
            tail.splitId = splitId
        }
        return listOf(before, inserted, after)
    }

    // A piece of [characters] as its words and the spaces between them, as [tokenize] has them, which an edit takes
    // one by one, each word keeping the [splitIds] of its characters' word. The recording no longer rewrites a piece
    // the user has split.
    private fun dictatedOf(characters: List<AgentDictationCharacter>, splitIds: Map<Int, Int>) =
        DictatedPiece().apply {
            leading = ""
            trailing = ""
            val runs = ArrayList<MutableList<AgentDictationCharacter>>()
            for (character in characters) {
                val last = runs.lastOrNull()
                if (last != null && isSpace(last.first().text) == isSpace(character.text) &&
                    !isUnspaced(last.first().text.firstCodePoint()) &&
                    !isUnspaced(character.text.firstCodePoint())
                ) {
                    last.add(character)
                } else {
                    runs.add(mutableListOf(character))
                }
            }
            words = runs.map { run ->
                val word = Word(run.joinToString("") { it.text }, run)
                word.splitId = splitIds[run.first().key]
                word
            }
        }

    // The parts of a dictated [piece] that belong to a word the user edited another part of, with [splitIds], become
    // the user's typed text, and the rest stays the dictation's
    private fun takeSplitParts(piece: DictatedPiece, splitIds: Set<Int>, now: Float): List<Piece> {
        if (piece.words.none { it.splitId in splitIds }) return listOf(piece)
        val result = ArrayList<Piece>()
        for ((index, word) in piece.words.withIndex()) {
            val last = result.lastOrNull()
            if (word.splitId in splitIds) {
                val text = word.characters.filter { it.dueAt <= now }.joinToString("") { it.text }
                if (last is TypedPiece) {
                    result[result.lastIndex] = TypedPiece(last.text + text)
                } else {
                    result += TypedPiece(text)
                }
            } else if (last is DictatedPiece) {
                last.words += word
            } else {
                result += DictatedPiece().apply {
                    leading = if (index == 0) piece.leading else ""
                    trailing = ""
                    words = listOf(word)
                }
            }
        }
        (result.lastOrNull() as? DictatedPiece)?.trailing = piece.trailing
        return result
    }

    internal companion object {
        /** Characters of a batch come this far apart, closer for a long batch, whose last one comes within the cap */
        const val CHARACTER_STEP_MS = 6f
        const val BATCH_MAX_MS = 800f

        // A dictated text needs no space before such a character after it
        private const val CLOSING_PUNCTUATION = ".,!?;:…)]}»\"'"
        private val TOKEN = Regex("""\S+|\s+""")

        private fun isSeparator(token: String) = token.first().isWhitespace()

        private fun isSpace(text: String) = text.isNotEmpty() && text.all { it.isWhitespace() }

        // Letters or digits typed right at the end of dictated text that ends in one, as "s" after "cat", or at its
        // start, carry on its word rather than start one. In a script written without spaces each character is a
        // word of its own.
        private fun continuesWord(span: Span, position: Int, inserted: String): Boolean {
            val isAtEnd = position == span.end &&
                joinsWord(span.text.lastCodePoint(), inserted.firstCodePoint())
            val isAtStart = position == span.start &&
                joinsWord(inserted.lastCodePoint(), span.text.firstCodePoint())
            return isAtEnd || isAtStart
        }

        private fun joinsWord(previous: Int?, next: Int?) = isWordCharacter(previous) &&
            isWordCharacter(next) && !isUnspaced(previous) && !isUnspaced(next)

        // Scripts written without spaces between words, whose characters are a word each
        private val UNSPACED_SCRIPTS = setOf(
            Character.UnicodeScript.HAN,
            Character.UnicodeScript.HIRAGANA,
            Character.UnicodeScript.KATAKANA,
            Character.UnicodeScript.THAI,
            Character.UnicodeScript.LAO,
            Character.UnicodeScript.KHMER,
            Character.UnicodeScript.MYANMAR
        )

        private fun isUnspaced(codePoint: Int?) =
            codePoint != null && Character.UnicodeScript.of(codePoint) in UNSPACED_SCRIPTS

        private fun String.firstCodePoint() = if (isEmpty()) null else codePointAt(0)

        private fun String.lastCodePoint() = if (isEmpty()) null else codePointBefore(length)

        private fun isWordCharacter(codePoint: Int?): Boolean {
            if (codePoint == null) return false
            val type = Character.getType(codePoint).toByte()
            return Character.isLetterOrDigit(codePoint) || type in WORD_MARKS
        }

        // Marks over a letter, as a combining accent, belong to its word
        private val WORD_MARKS = setOf(
            Character.NON_SPACING_MARK,
            Character.COMBINING_SPACING_MARK,
            Character.ENCLOSING_MARK
        )

        private fun getTypedText(pieces: List<Piece>) =
            pieces.joinToString("") { (it as? TypedPiece)?.text.orEmpty() }

        // Words and the spaces between them. A character of a script written without spaces is a word of its own,
        // so that what recognition hears on after the user's words in such a script still comes in
        private fun tokenize(text: String) = TOKEN.findAll(text).flatMap { match ->
            val token = match.value
            if (token.codePoints().anyMatch { isUnspaced(it) }) {
                splitUnspaced(token)
            } else {
                sequenceOf(token)
            }
        }.toList()

        private fun splitUnspaced(token: String): Sequence<String> {
            val words = ArrayList<String>()
            for (character in splitCharacters(token)) {
                val last = words.lastOrNull()
                if (last != null && !isUnspaced(last.firstCodePoint()) &&
                    !isUnspaced(character.firstCodePoint())
                ) {
                    words[words.lastIndex] = last + character
                } else {
                    words += character
                }
            }
            return words.asSequence()
        }

        // Where the live text starts in the new tokens, given the operations from the tokens before: the first
        // [frozenCount] of those are the user's, and what recognition hears in their place stays as the user has it
        private fun findFrozenBoundary(operations: List<Operation>, frozenCount: Int): Int {
            var oldIndex = 0
            var newIndex = 0
            var index = 0
            while (index < operations.size) {
                if (operations[index].kind == Kind.KEEP) {
                    if (oldIndex >= frozenCount) break
                    oldIndex++
                    newIndex++
                    index++
                    continue
                }
                if (oldIndex >= frozenCount) break

                // The words recognition took back and those it heard in their place, with the spaces it kept among
                // them, as a space kept between "May" and "Wallet" heard as "MyWallet please"
                val removed = ArrayList<String>()
                val heard = ArrayList<String>()
                while (index < operations.size &&
                    (operations[index].kind != Kind.KEEP || isSpace(operations[index].token))
                ) {
                    val (kind, token) = operations[index++]
                    if (kind != Kind.INSERT) removed.add(token)
                    if (kind != Kind.DELETE) heard.add(token)
                }
                val frozenRemovedCount = frozenCount - oldIndex
                oldIndex += removed.size
                if (oldIndex < frozenCount) {
                    newIndex += heard.size
                    continue
                }
                return newIndex + countUsersTokens(
                    removed.subList(0, frozenRemovedCount),
                    removed.subList(frozenRemovedCount, removed.size),
                    heard
                )
            }
            return newIndex
        }

        // How many of the [heard] tokens are the user's, heard in place of the user's [usersTokens] and of
        // [liveTokens] after them: those up to the last word that keeps at least half its letters from the user's
        // tokens and none from a live one, so that "MyWallet" heard for the user's "May Wallet" is theirs, and
        // "please" after it is not. Where the first word keeps fewer, as "two three" heard for the user's "one", the
        // heard tokens take the place of the user's one for one, unless that word keeps a live one's letters.
        private fun countUsersTokens(
            usersTokens: List<String>,
            liveTokens: List<String>,
            heard: List<String>
        ): Int {
            val usersLetters = usersTokens.flatMap { splitCharacters(it) }
            val heardLetters = heard.map { splitCharacters(it) }
            val matches = matchCharacters(
                usersLetters + liveTokens.flatMap { splitCharacters(it) },
                heardLetters.flatten()
            )
            var count = 0
            var offset = 0
            for ((index, letters) in heardLetters.withIndex()) {
                val kept = matches.copyOfRange(offset, offset + letters.size).filter { it >= 0 }
                offset += letters.size
                if (isSpace(heard[index])) continue
                val usersKept = kept.count { it < usersLetters.size }
                val keepsLive = usersKept < kept.size
                if (usersKept == 0 || usersKept * 2 < letters.size || keepsLive) {
                    if (count == 0 && !keepsLive) return min(usersTokens.size, heard.size)
                    break
                }
                count = index + 1
            }
            return count
        }

        // The longest common subsequence of two token lists, as the operations that turn [before] into [after]
        private fun diffTokens(before: List<String>, after: List<String>): List<Operation> {
            val lengths = Array(before.size + 1) { IntArray(after.size + 1) }
            for (i in before.indices.reversed()) {
                for (j in after.indices.reversed()) {
                    lengths[i][j] = if (before[i] == after[j]) {
                        lengths[i + 1][j + 1] + 1
                    } else {
                        max(lengths[i + 1][j], lengths[i][j + 1])
                    }
                }
            }

            val operations = ArrayList<Operation>()
            var i = 0
            var j = 0
            while (i < before.size || j < after.size) {
                if (i < before.size && j < after.size && before[i] == after[j]) {
                    operations.add(Operation(Kind.KEEP, before[i++]))
                    j++
                } else if (j >= after.size ||
                    (i < before.size && lengths[i + 1][j] >= lengths[i][j + 1])
                ) {
                    // A word heard differently goes before the one that takes its place
                    operations.add(Operation(Kind.DELETE, before[i++]))
                } else {
                    operations.add(Operation(Kind.INSERT, after[j++]))
                }
            }
            return operations
        }

        // The longest common subsequence of two runs of letters, as the index in [before] of each letter of [after]
        // that stays, or -1 for one that comes in
        private fun matchCharacters(before: List<String>, after: List<String>): IntArray {
            val matches = IntArray(after.size) { -1 }
            if (before.isEmpty()) return matches
            val lengths = Array(before.size + 1) { IntArray(after.size + 1) }
            for (i in before.indices.reversed()) {
                for (j in after.indices.reversed()) {
                    lengths[i][j] = if (before[i] == after[j]) {
                        lengths[i + 1][j + 1] + 1
                    } else {
                        max(lengths[i + 1][j], lengths[i][j + 1])
                    }
                }
            }
            var i = 0
            var j = 0
            while (i < before.size && j < after.size) {
                when {
                    before[i] == after[j] -> {
                        matches[j++] = i++
                    }

                    lengths[i + 1][j] >= lengths[i][j + 1] -> i++

                    else -> j++
                }
            }
            return matches
        }

        fun splitCharacters(text: String): List<String> {
            val characters = BreakIterator.getCharacterInstance()
            characters.setText(text)
            val result = ArrayList<String>()
            var start = characters.first()
            var end = characters.next()
            while (end != BreakIterator.DONE) {
                result.add(text.substring(start, end))
                start = end
                end = characters.next()
            }
            return result
        }
    }
}
