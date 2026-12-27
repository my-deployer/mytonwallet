package io.mywallet.app_air.uibrowser.search

/**
 * A typed text. One that is an address or a domain comes with the [addresses] it names, spelled as the results spell
 * them, and only they match an address then, as most of them differ by case. They are null for any other text.
 */
data class UniversalSearchQuery(val text: String, val addresses: Set<String>? = null) {
    internal val normalizedText: NormalizedSearchText = SearchTextNormalizer.normalize(text)

    val identifier: String = SearchTextNormalizer.normalizeIdentifier(text)

    val isEmpty: Boolean get() = identifier.isEmpty()
    val termCount: Int get() = normalizedText.terms.size

    /** Whether the query asks with several words. One without a space between them, as `foo-bar`, doesn't. */
    val isMultiword: Boolean get() = termCount > 1 && normalizedText.hasSpacedTerms

    /** A long text without spaces is an address or another identifier, whose parts say nothing as words */
    val isLongIdentifier: Boolean = text.trim().let { trimmed ->
        trimmed.codePointCount(0, trimmed.length) >= LONG_IDENTIFIER_LENGTH &&
            trimmed.none { it.isWhitespace() }
    }

    /** Whether it has words to ask the Agent and an addon about */
    val hasSearchableWords: Boolean get() = !normalizedText.isEmpty && !isLongIdentifier

    /** Such a word finds nothing by its beginning or by itself, as `a` in `what is a token` */
    fun isStopWord(term: List<String>): Boolean = isMultiword && term.first() in STOP_WORDS

    private companion object {
        const val LONG_IDENTIFIER_LENGTH = 24
        val STOP_WORDS = listOf(
            "a an are as at be by can could do does for from how i in is it of on or the to was",
            "were what when where which who why with",
            "а в во для и из как какие какой когда кто ли на о об от по почему с со такое у что это"
        ).flatMap { it.split(' ') }.mapTo(HashSet(), SearchTextNormalizer::normalizeIdentifier)
    }
}
