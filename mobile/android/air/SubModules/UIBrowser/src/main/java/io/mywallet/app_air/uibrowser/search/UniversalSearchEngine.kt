package io.mywallet.app_air.uibrowser.search

/** What a search knows beyond its query and documents */
class SearchRankingContext(
    /** The section of the screen the search was opened over, null when it prefers none */
    val origin: SearchSectionKind? = null,
    val selections: Map<String, SearchSelections.Summary> = emptyMap()
)

data class UniversalSearchHit(
    val document: SearchDocument,
    val match: SearchMatch,
    val rank: SearchRank
) {
    /** Whether every word of the query matches a whole word or its beginning, and one of them in a name */
    val matchesEveryWord: Boolean
        get() = match.group >= SearchRelevanceGroup.WORD &&
            match.wordTermCount == match.totalTermCount
}

/** The kinds of results from the first, which decides between equally strong matches */
private enum class SearchTypePriority {
    EXTERNAL_WALLET,
    CONNECTED_APP,
    HELD_TOKEN,
    TRACKED_TOKEN,
    COLLECTIBLE,
    COLLECTION,
    OWN_WALLET,
    VIEW_ONLY_WALLET,
    CHAT,
    ACTION,
    SETTING,
    RECENTLY_OPENED_TOKEN,
    POPULAR_TOKEN,
    CATALOGUE_APP,
    SITE,
    RECENT_SEARCH,
    OTHER_TOKEN,
    HELD_FUTURES_MARKET,
    FUTURES_MARKET,
    UNPRICED_HELD_TOKEN,
    UNPRICED_TOKEN,
    ADDON_ITEM
}

/**
 * The place of a hit among the hits of a query, the first one smallest: its match, then the wallet's and the
 * catalogue's preferences, in the order of [compareTo]
 */
class SearchRank(
    private val match: SearchMatch,
    document: SearchDocument,
    context: SearchRankingContext
) : Comparable<SearchRank> {
    private val id = document.id
    private val signals = document.signals
    private val selection = context.selections[document.key]
    private val typePriority = typePriority(document, selection != null)

    /** Whether it is a token of no known worth that the user has not chosen, such as an airdrop */
    val isUnpricedToken = typePriority == SearchTypePriority.UNPRICED_HELD_TOKEN ||
        typePriority == SearchTypePriority.UNPRICED_TOKEN

    private val isFromOrigin = document.kind.section == context.origin && !isUnpricedToken

    // An issuer or a chain that shares its name with the query does not make the coin the one that is asked for
    private val stablecoinChainOrder =
        signals.stablecoinChainOrder.takeIf { match.field.isOwnName }

    private val trust = when {
        document.kind != SearchEntityKind.TOKEN -> 0
        SearchTrait.POPULAR in signals.traits -> 2
        SearchTrait.HAS_MARKET_PRICE in signals.traits -> 1
        else -> 0
    }

    override fun compareTo(other: SearchRank): Int {
        compareMatches(other).let { if (it != 0) return it }
        if (isFromOrigin != other.isFromOrigin) return if (isFromOrigin) -1 else 1
        if (typePriority != other.typePriority) return typePriority.compareTo(other.typePriority)
        compareSelections(other).let { if (it != 0) return it }
        val byValue = other.signals.baseCurrencyValue.compareTo(signals.baseCurrencyValue)
        if (byValue != 0) return byValue
        if (trust != other.trust) return other.trust - trust
        val byField = other.match.field.kind.priority - match.field.kind.priority
        return if (byField != 0) byField else compareCodePoints(id, other.id)
    }

    private fun compareMatches(other: SearchRank): Int {
        if (match.group != other.match.group) return other.match.group.compareTo(match.group)
        val byWords = other.match.wordTermCount - match.wordTermCount
        if (byWords != 0) return byWords
        val byTerms = other.match.matchedTermCount - match.matchedTermCount
        if (byTerms != 0) return byTerms
        val byStablecoin = compareChainOrders(stablecoinChainOrder, other.stablecoinChainOrder)
        if (byStablecoin != 0) return byStablecoin
        val byNativeCoin =
            compareChainOrders(signals.nativeCoinChainOrder, other.signals.nativeCoinChainOrder)
        if (byNativeCoin != 0) return byNativeCoin
        return other.match.kind.compareTo(match.kind)
    }

    private fun compareChainOrders(first: Int?, second: Int?): Int =
        compareValues(first ?: Int.MAX_VALUE, second ?: Int.MAX_VALUE)

    private fun compareSelections(other: SearchRank): Int {
        val byCount = compareValues(other.selection?.count ?: 0, selection?.count ?: 0)
        if (byCount != 0) return byCount
        return compareValues(other.selection?.lastSelectedAt ?: 0, selection?.lastSelectedAt ?: 0)
    }
}

object UniversalSearchEngine {
    /** [checkActive] runs before each document and throws once the search is cancelled */
    fun search(
        query: UniversalSearchQuery,
        documents: List<IndexedSearchDocument>,
        context: SearchRankingContext = SearchRankingContext(),
        checkActive: () -> Unit = {}
    ): List<UniversalSearchHit> {
        if (query.isEmpty) return emptyList()
        return documents
            .mapNotNull { indexed ->
                checkActive()
                UniversalSearchMatcher.match(indexed, query)?.let { match ->
                    UniversalSearchHit(
                        indexed.document,
                        match,
                        SearchRank(match, indexed.document, context)
                    )
                }
            }
            .sortedBy { it.rank }
    }
}

private fun typePriority(
    document: SearchDocument,
    isRecentlySelected: Boolean
): SearchTypePriority {
    val traits = document.signals.traits
    return when (document.kind) {
        SearchEntityKind.EXTERNAL_WALLET -> SearchTypePriority.EXTERNAL_WALLET

        SearchEntityKind.APPLICATION ->
            if (SearchTrait.CONNECTED in traits) {
                SearchTypePriority.CONNECTED_APP
            } else {
                SearchTypePriority.CATALOGUE_APP
            }

        SearchEntityKind.TOKEN -> {
            val isPriced = SearchTrait.HAS_MARKET_PRICE in traits
            val isTracked = SearchTrait.TRACKED in traits
            val isPopular = SearchTrait.POPULAR in traits
            val isHeld = SearchTrait.HELD in traits
            when {
                isHeld && (isPriced || isTracked || isPopular) -> SearchTypePriority.HELD_TOKEN
                isTracked -> SearchTypePriority.TRACKED_TOKEN
                isRecentlySelected -> SearchTypePriority.RECENTLY_OPENED_TOKEN
                isPopular -> SearchTypePriority.POPULAR_TOKEN
                isPriced -> SearchTypePriority.OTHER_TOKEN
                isHeld -> SearchTypePriority.UNPRICED_HELD_TOKEN
                else -> SearchTypePriority.UNPRICED_TOKEN
            }
        }

        SearchEntityKind.COLLECTIBLE -> SearchTypePriority.COLLECTIBLE

        SearchEntityKind.COLLECTION -> SearchTypePriority.COLLECTION

        SearchEntityKind.WALLET ->
            if (SearchTrait.VIEW_ONLY in traits) {
                SearchTypePriority.VIEW_ONLY_WALLET
            } else {
                SearchTypePriority.OWN_WALLET
            }

        SearchEntityKind.CHAT -> SearchTypePriority.CHAT

        SearchEntityKind.ACTION -> SearchTypePriority.ACTION

        SearchEntityKind.SETTING -> SearchTypePriority.SETTING

        SearchEntityKind.SITE -> SearchTypePriority.SITE

        SearchEntityKind.RECENT_SEARCH -> SearchTypePriority.RECENT_SEARCH

        SearchEntityKind.FUTURES_MARKET ->
            if (SearchTrait.HELD in traits) {
                SearchTypePriority.HELD_FUTURES_MARKET
            } else {
                SearchTypePriority.FUTURES_MARKET
            }

        SearchEntityKind.ADDON_ITEM -> SearchTypePriority.ADDON_ITEM
    }
}

/** Unicode code point order, where `String.compareTo` puts the characters past U+FFFF before some below it */
internal fun compareCodePoints(first: String, second: String): Int {
    for (index in 0 until minOf(first.length, second.length)) {
        val a = first[index]
        val b = second[index]
        if (a == b) continue
        if (a.isSurrogate() != b.isSurrogate()) return if (a.isSurrogate()) 1 else -1
        return a.compareTo(b)
    }
    return first.length - second.length
}
