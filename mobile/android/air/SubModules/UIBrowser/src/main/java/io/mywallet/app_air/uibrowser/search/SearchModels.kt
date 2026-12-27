package io.mywallet.app_air.uibrowser.search

/** The sections of a typed query's results, in their default order */
enum class SearchSectionKind {
    CHATS,
    TOKENS,
    COLLECTIBLES,
    APPS,
    FUTURES,
    ADDON,
    WALLETS,
    ACTIONS,
    SETTINGS,
    RECENT_SEARCHES,
    SITES
}

/** A kind of result. Search selections are stored under [idPrefix], so it never changes. */
enum class SearchEntityKind(val idPrefix: String, val section: SearchSectionKind) {
    TOKEN("token", SearchSectionKind.TOKENS),
    FUTURES_MARKET("futures", SearchSectionKind.FUTURES),
    ADDON_ITEM("addon", SearchSectionKind.ADDON),
    COLLECTIBLE("nft", SearchSectionKind.COLLECTIBLES),
    COLLECTION("collection", SearchSectionKind.COLLECTIBLES),
    APPLICATION("app", SearchSectionKind.APPS),
    WALLET("wallet", SearchSectionKind.WALLETS),
    EXTERNAL_WALLET("external-wallet", SearchSectionKind.WALLETS),
    CHAT("chat", SearchSectionKind.CHATS),
    SITE("site", SearchSectionKind.SITES),
    RECENT_SEARCH("recent-search", SearchSectionKind.RECENT_SEARCHES),
    ACTION("action", SearchSectionKind.ACTIONS),
    SETTING("setting", SearchSectionKind.SETTINGS)
}

/** What a field says about its result. A higher [priority] wins between equally strong matches. */
enum class SearchFieldKind(val priority: Int) {
    IDENTIFIER(8),
    ADDRESS(7),
    DOMAIN(6),
    SYMBOL(5),
    TITLE(5),
    ALIAS(4),
    URL(3),
    KEYWORD(2),
    DESCRIPTION(1);

    /** Whether the whole field, punctuation included, names exactly one result */
    val isIdentifier: Boolean get() = this == IDENTIFIER || this == ADDRESS || this == DOMAIN
}

data class SearchField(
    val value: String,
    val kind: SearchFieldKind,
    /** Whether words of the query match words of the field, as they do in names */
    val matchesText: Boolean = !kind.isIdentifier,
    /** Whether the whole field names its result */
    val isExact: Boolean = kind.isIdentifier,
    /** The shortest part of an identifier that matches it, null when only the whole one does */
    val minFragmentLength: Int? = null,
    /** Whether the field is a name of the asset itself, in any of its spellings, and not of its issuer */
    val isAssetName: Boolean = kind == SearchFieldKind.TITLE
) {
    /** Whether the field names the asset itself, unlike its issuer, its chain and its keywords */
    val isOwnName: Boolean get() = isAssetName || kind == SearchFieldKind.SYMBOL
}

/** The wallet's and the catalogue's facts that rank a result */
enum class SearchTrait {
    /** It is in the wallet, whatever it is worth */
    HELD,
    TRACKED,
    CONNECTED,
    VIEW_ONLY,
    POPULAR,
    HAS_MARKET_PRICE
}

data class SearchSignals(
    val traits: Set<SearchTrait> = emptySet(),
    val baseCurrencyValue: Double = 0.0,
    /** The place of the chain of a trusted stablecoin in the display order, null for anything else */
    val stablecoinChainOrder: Int? = null,
    /** The same for the native coin of a chain */
    val nativeCoinChainOrder: Int? = null
)

/**
 * One result a query can find, reduced to the fields that match and the signals that rank it. [id] is its stable
 * identifier within [kind], and [payload] what opening it needs.
 */
data class SearchDocument(
    val id: String,
    val kind: SearchEntityKind,
    val fields: List<SearchField>,
    val signals: SearchSignals = SearchSignals(),
    val payload: Any? = null
) {
    /** Tells results of different kinds with one identifier apart */
    val key: String get() = "${kind.idPrefix}:$id"
}
