package io.mywallet.app_air.uibrowser.search

/** What the query asks for besides matching results, which decides the best match and the rows after the sections */
internal sealed interface SearchIntent {
    data object Words : SearchIntent

    /** The query may hold a secret, so nothing offers to send it out */
    data object Secret : SearchIntent

    /** It is pending from the start, until all of its checks end */
    data class Address(val isPending: Boolean) : SearchIntent
    data class Page(val website: SearchWebsite) : SearchIntent
    data class AppLink(val link: String) : SearchIntent
}

/** A row of a section, with the key its selection is stored under */
internal data class SearchRow(val key: String, val target: SearchTarget)

internal data class SearchSection(
    val kind: SearchSectionKind,
    val rows: List<SearchRow> = emptyList(),
    /** A request that may add rows is still pending */
    val isLoading: Boolean = false,
    /** A check of the address or the domain failed and can be retried */
    val isFailed: Boolean = false
)

internal data class SearchLayout(
    val intent: SearchIntent = SearchIntent.Words,
    val bestMatch: SearchRow? = null,
    val sections: List<SearchSection> = emptyList()
) {
    /** What Enter does with these results, null until the checks of a typed address end */
    val submission: SearchSubmission?
        get() = when {
            intent is SearchIntent.Secret -> SearchSubmission.Stay
            intent is SearchIntent.Address && intent.isPending -> null
            bestMatch != null -> SearchSubmission.Open(bestMatch)
            intent is SearchIntent.Words -> SearchSubmission.SearchInGoogle
            else -> SearchSubmission.Stay
        }
}

internal sealed interface SearchSubmission {
    data class Open(val row: SearchRow) : SearchSubmission
    data object SearchInGoogle : SearchSubmission

    /** The text goes nowhere: it holds a secret, or names an address with nothing to open */
    data object Stay : SearchSubmission
}

internal object SearchLayoutBuilder {
    const val MAX_SECTION_ROWS = 9
    private const val ACTION_KEY = "query"

    /** The kinds an address or a domain opens, the first one first */
    private val ADDRESS_KINDS = listOf(
        SearchEntityKind.WALLET,
        SearchEntityKind.TOKEN,
        SearchEntityKind.EXTERNAL_WALLET
    )

    /**
     * [hits] are all the matches of the query in their order, and only they can be the best match. The sections of
     * [orderedRows] keep the order of their source instead, as the Agent's chats and an addon's results do.
     */
    fun build(
        query: UniversalSearchQuery,
        intent: SearchIntent,
        hits: List<UniversalSearchHit>,
        orderedRows: Map<SearchSectionKind, List<SearchRow>> = emptyMap(),
        origin: SearchSectionKind? = null,
        loading: Set<SearchSectionKind> = emptySet(),
        failed: Set<SearchSectionKind> = emptySet()
    ): SearchLayout {
        val bestMatch = bestMatch(query, intent, hits)
        val sections = SearchSectionKind.entries.map { kind ->
            val rows = orderedRows[kind] ?: sectionHits(kind, hits).map(::row)
            SearchSection(
                kind,
                rows.filter { it.key != bestMatch?.key }.take(MAX_SECTION_ROWS),
                isLoading = kind in loading,
                isFailed = kind in failed
            )
        }
        return SearchLayout(
            intent,
            bestMatch,
            sections.filter { it.rows.isNotEmpty() || it.isLoading || it.isFailed }
                .sortedByDescending { it.kind == origin && it.rows.isNotEmpty() }
        )
    }

    private fun bestMatch(
        query: UniversalSearchQuery,
        intent: SearchIntent,
        hits: List<UniversalSearchHit>
    ): SearchRow? = when (intent) {
        SearchIntent.Words -> bestWordMatch(query, hits)?.let(::row)
            ?: SearchRow(ACTION_KEY, SearchTarget.AskAgent).takeIf { query.isMultiword }

        SearchIntent.Secret -> bestWordMatch(query, hits)?.let(::row)

        is SearchIntent.Address ->
            if (intent.isPending) null else bestAddressMatch(hits)?.let(::row)

        is SearchIntent.Page -> hits.firstOrNull()?.let(::row)
            ?: SearchRow(ACTION_KEY, SearchTarget.Website(intent.website))

        is SearchIntent.AppLink -> SearchRow(ACTION_KEY, SearchTarget.Deeplink(intent.link))
    }

    /** Several words need a result with all of them */
    private fun bestWordMatch(
        query: UniversalSearchQuery,
        hits: List<UniversalSearchHit>
    ): UniversalSearchHit? {
        val candidates = hits.filter { !query.isMultiword || it.matchesEveryWord }
        val first = candidates.firstOrNull() ?: return null
        if (first.document.kind != SearchEntityKind.FUTURES_MARKET) return first
        return candidates.firstOrNull {
            it.document.kind == SearchEntityKind.TOKEN &&
                !it.rank.isUnpricedToken &&
                it.match.group >= SearchRelevanceGroup.WORD &&
                isSameAsset(it.document, first.document)
        } ?: first
    }

    private fun bestAddressMatch(hits: List<UniversalSearchHit>): UniversalSearchHit? {
        val exact = hits.filter {
            it.match.group == SearchRelevanceGroup.EXACT_IDENTIFIER &&
                it.document.kind in ADDRESS_KINDS
        }
        return exact.minByOrNull { ADDRESS_KINDS.indexOf(it.document.kind) }
    }

    private fun isSameAsset(token: SearchDocument, market: SearchDocument): Boolean =
        phrases(token) { it.isAssetName }.any { it in phrases(market) { it.isAssetName } } ||
            phrases(token) { it.kind == SearchFieldKind.SYMBOL }
                .any { it in phrases(market) { it.kind == SearchFieldKind.SYMBOL } }

    private fun phrases(
        document: SearchDocument,
        predicate: (SearchField) -> Boolean
    ): Set<String> = document.fields.filter(predicate)
        .flatMapTo(HashSet()) { SearchTextNormalizer.normalize(it.value).phrases }

    /**
     * A section shows a few rows at once, so a token the wallet holds, such as USDT0 for `usdt`, leads the tokens that
     * match more exactly but sit on no balance. A held token that only resembles the query, or an airdrop without a
     * market price, keeps its place.
     */
    private fun sectionHits(
        kind: SearchSectionKind,
        hits: List<UniversalSearchHit>
    ): List<UniversalSearchHit> {
        val sectionHits = hits.filter { it.document.kind.section == kind }
        if (kind != SearchSectionKind.TOKENS) return sectionHits
        return sectionHits.sortedByDescending { hit ->
            val traits = hit.document.signals.traits
            SearchTrait.HELD in traits && SearchTrait.HAS_MARKET_PRICE in traits &&
                hit.matchesEveryWord
        }
    }

    fun row(document: SearchDocument) = SearchRow(document.key, document.payload as SearchTarget)

    private fun row(hit: UniversalSearchHit) = row(hit.document)
}
