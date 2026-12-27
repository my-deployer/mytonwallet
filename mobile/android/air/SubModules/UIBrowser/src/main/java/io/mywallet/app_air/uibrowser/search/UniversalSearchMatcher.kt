package io.mywallet.app_air.uibrowser.search

/** How strong the match is before anything else about the result counts, the strongest last */
enum class SearchRelevanceGroup {
    KEYWORD,
    PARTIAL,
    WORD,
    PHRASE_PREFIX,
    EXACT_NAME,
    EXACT_IDENTIFIER
}

/** How a field matched, the strongest last */
enum class SearchMatchKind {
    ONE_EDIT,
    SUBSTRING,
    WORD_PREFIX,
    EXACT_WORD,
    PHRASE_PREFIX,
    EXACT_PHRASE,
    EXACT_IDENTIFIER
}

data class SearchMatch(
    val group: SearchRelevanceGroup,
    val kind: SearchMatchKind,
    /** The field of the strongest match */
    val field: SearchField,
    /** The words of the query that match a whole word or its beginning in any field */
    val wordTermCount: Int,
    /** The words of the query that match in any way */
    val matchedTermCount: Int,
    val totalTermCount: Int
)

/** A field with its normalized forms, so the next queries don't build them again */
internal class PreparedSearchField(val field: SearchField) {
    val text: NormalizedSearchText? =
        if (field.matchesText) SearchTextNormalizer.normalize(field.value) else null
    val identifier: String? =
        if (field.isExact) SearchTextNormalizer.normalizeIdentifier(field.value) else null
}

/** A document whose fields are ready to match, built only once they do */
class IndexedSearchDocument internal constructor(
    val kind: SearchEntityKind,
    internal val fields: List<PreparedSearchField>,
    buildDocument: () -> SearchDocument
) {
    val document: SearchDocument by lazy(LazyThreadSafetyMode.NONE, buildDocument)

    constructor(document: SearchDocument) :
        this(document.kind, document.fields.map(::PreparedSearchField), { document })
}

/**
 * Keeps the prepared fields of the documents between two searches of one text field, as most documents stay the same
 * from one keystroke to the next
 */
internal class SearchFieldCache {
    private class Entry(val source: List<SearchField>, val fields: List<PreparedSearchField>)

    @Volatile
    private var entries: Map<String, Entry> = emptyMap()

    /** Documents left out of this call are forgotten */
    fun index(documents: List<SearchDocument>): List<IndexedSearchDocument> {
        val previous = entries
        val current = HashMap<String, Entry>(documents.size * 2)
        val indexed = documents.map { document ->
            val entry = previous[document.key]?.takeIf { it.source == document.fields }
                ?: Entry(document.fields, document.fields.map(::PreparedSearchField))
            current[document.key] = entry
            IndexedSearchDocument(document.kind, entry.fields) { document }
        }
        entries = current
        return indexed
    }
}

internal object UniversalSearchMatcher {
    private const val MIN_SUBSTRING_LENGTH = 2
    private const val MIN_EDITED_LENGTH = 4

    fun match(document: IndexedSearchDocument, query: UniversalSearchQuery): SearchMatch? {
        val fields = document.fields
        exactIdentifier(fields, query)?.let { return wholeQueryMatch(it, query) }

        val phrase = strongestPhrase(fields, query)
        if (query.isLongIdentifier) {
            val isWalletName = document.kind == SearchEntityKind.WALLET &&
                phrase?.field?.kind == SearchFieldKind.TITLE &&
                phrase.kind >= SearchMatchKind.PHRASE_PREFIX
            return if (isWalletName) wholeQueryMatch(phrase, query) else null
        }
        if (phrase != null && phrase.group >= SearchRelevanceGroup.PHRASE_PREFIX) {
            return wholeQueryMatch(phrase, query)
        }

        val words = matchWords(fields, query)
        return when {
            phrase != null && (words == null || phrase > words.strongest) ->
                wholeQueryMatch(phrase, query)

            words != null -> searchMatch(
                words.strongest,
                words.wordTermCount,
                words.matchedTermCount,
                query
            )

            else -> null
        }
    }

    private fun exactIdentifier(
        fields: List<PreparedSearchField>,
        query: UniversalSearchQuery
    ): FieldMatch? = fields
        .filter { field ->
            if (query.addresses != null && field.field.kind == SearchFieldKind.ADDRESS) {
                field.field.value in query.addresses
            } else {
                field.identifier == query.identifier
            }
        }
        .maxByOrNull { it.field.kind.priority }
        ?.let { FieldMatch(SearchMatchKind.EXACT_IDENTIFIER, it.field) }

    /** The strongest match of the query as a whole, or of the query as a part of an identifier */
    private fun strongestPhrase(
        fields: List<PreparedSearchField>,
        query: UniversalSearchQuery
    ): FieldMatch? {
        var strongest: FieldMatch? = null
        for (field in fields) {
            val kind = phraseMatchKind(field, query) ?: continue
            strongest = stronger(strongest, FieldMatch(kind, field.field))
        }
        return strongest
    }

    private fun phraseMatchKind(
        field: PreparedSearchField,
        query: UniversalSearchQuery
    ): SearchMatchKind? {
        val fieldPhrases = field.text?.phrases.orEmpty()
        val queryPhrases = query.normalizedText.phrases
        return when {
            queryPhrases.any { it in fieldPhrases } -> SearchMatchKind.EXACT_PHRASE

            queryPhrases.any { phrase -> fieldPhrases.any { it.startsWith(phrase) } } ->
                SearchMatchKind.PHRASE_PREFIX

            isIdentifierFragment(field, query) -> SearchMatchKind.SUBSTRING

            else -> null
        }
    }

    private fun isIdentifierFragment(
        field: PreparedSearchField,
        query: UniversalSearchQuery
    ): Boolean {
        val minLength = field.field.minFragmentLength ?: return false
        val fragment = query.identifier
        return codePointLength(fragment) >= minLength &&
            field.identifier?.contains(fragment) == true
    }

    private class WordsMatch(
        val strongest: FieldMatch,
        val wordTermCount: Int,
        val matchedTermCount: Int
    )

    /** Null without a word that means something on its own */
    private fun matchWords(
        fields: List<PreparedSearchField>,
        query: UniversalSearchQuery
    ): WordsMatch? {
        var strongest: FieldMatch? = null
        var wordTermCount = 0
        var matchedTermCount = 0
        var hasMeaningfulTerm = false
        for (term in query.normalizedText.terms) {
            val isStopWord = query.isStopWord(term)
            var termMatch: FieldMatch? = null
            var isWordMatched = false
            for (field in fields) {
                val kind = termMatchKind(term, field.text ?: continue, isStopWord) ?: continue
                isWordMatched = isWordMatched || kind >= SearchMatchKind.WORD_PREFIX
                termMatch = stronger(termMatch, FieldMatch(kind, field.field))
            }
            if (termMatch == null) continue

            matchedTermCount++
            if (isWordMatched) wordTermCount++
            hasMeaningfulTerm = hasMeaningfulTerm || !isStopWord
            strongest = stronger(strongest, termMatch)
        }
        return strongest?.takeIf { hasMeaningfulTerm }
            ?.let { WordsMatch(it, wordTermCount, matchedTermCount) }
    }

    private fun termMatchKind(
        term: List<String>,
        text: NormalizedSearchText,
        isStopWord: Boolean
    ): SearchMatchKind? {
        var strongest: SearchMatchKind? = null
        for (spelling in term) {
            for (word in text.terms) {
                for (wordSpelling in word) {
                    val kind = wordMatchKind(spelling, wordSpelling, isStopWord) ?: continue
                    if (kind == SearchMatchKind.EXACT_WORD) return kind
                    if (strongest == null || kind > strongest) strongest = kind
                }
            }
        }
        return strongest
    }

    private fun wordMatchKind(
        term: String,
        word: String,
        isWholeWordRequired: Boolean
    ): SearchMatchKind? = when {
        word == term -> SearchMatchKind.EXACT_WORD
        isWholeWordRequired -> null
        word.startsWith(term) -> SearchMatchKind.WORD_PREFIX
        codePointLength(term) < MIN_SUBSTRING_LENGTH -> null
        word.contains(term) -> SearchMatchKind.SUBSTRING
        isOneEditAway(term, word) -> SearchMatchKind.ONE_EDIT
        else -> null
    }

    /** Whether one insertion, deletion or substitution turns one word into the other */
    private fun isOneEditAway(first: String, second: String): Boolean {
        // An edited character takes one or two chars
        if (first.length < MIN_EDITED_LENGTH || second.length < MIN_EDITED_LENGTH ||
            first.length - second.length !in -2..2
        ) {
            return false
        }
        val shorterLength = minOf(first.length, second.length)
        var start = 0
        while (start < shorterLength && first[start] == second[start]) start++
        if (start > 0 && first[start - 1].isHighSurrogate()) start--
        var end = 0
        while (end < shorterLength - start &&
            first[first.length - 1 - end] == second[second.length - 1 - end]
        ) {
            end++
        }
        if (end > 0 && first[first.length - end].isLowSurrogate()) end--
        return first.codePointCount(start, first.length - end) <= 1 &&
            second.codePointCount(start, second.length - end) <= 1 &&
            codePointLength(first) >= MIN_EDITED_LENGTH &&
            codePointLength(second) >= MIN_EDITED_LENGTH
    }

    private fun codePointLength(text: String): Int = text.codePointCount(0, text.length)

    private fun wholeQueryMatch(match: FieldMatch, query: UniversalSearchQuery) = searchMatch(
        match,
        wordTermCount = if (match.kind >= SearchMatchKind.WORD_PREFIX) query.termCount else 0,
        matchedTermCount = query.termCount,
        query
    )

    private fun searchMatch(
        match: FieldMatch,
        wordTermCount: Int,
        matchedTermCount: Int,
        query: UniversalSearchQuery
    ) = SearchMatch(
        group = match.group,
        kind = match.kind,
        field = match.field,
        wordTermCount = wordTermCount,
        matchedTermCount = matchedTermCount,
        totalTermCount = query.termCount
    )

    private fun stronger(current: FieldMatch?, other: FieldMatch): FieldMatch =
        if (current == null || other > current) other else current
}

private class FieldMatch(val kind: SearchMatchKind, val field: SearchField) :
    Comparable<FieldMatch> {
    /** A keyword or a description describes a result rather than names it, so its match stays weak */
    val group: SearchRelevanceGroup = when {
        kind == SearchMatchKind.EXACT_IDENTIFIER -> SearchRelevanceGroup.EXACT_IDENTIFIER

        field.kind == SearchFieldKind.KEYWORD || field.kind == SearchFieldKind.DESCRIPTION ->
            SearchRelevanceGroup.KEYWORD

        kind == SearchMatchKind.EXACT_PHRASE -> SearchRelevanceGroup.EXACT_NAME

        kind == SearchMatchKind.PHRASE_PREFIX -> SearchRelevanceGroup.PHRASE_PREFIX

        kind >= SearchMatchKind.WORD_PREFIX -> SearchRelevanceGroup.WORD

        else -> SearchRelevanceGroup.PARTIAL
    }

    override fun compareTo(other: FieldMatch): Int = compareValuesBy(
        this,
        other,
        FieldMatch::group,
        FieldMatch::kind,
        { it.field.kind.priority },
        { it.field.isOwnName }
    )
}
