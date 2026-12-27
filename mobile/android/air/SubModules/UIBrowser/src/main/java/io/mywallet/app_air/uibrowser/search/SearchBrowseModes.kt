package io.mywallet.app_air.uibrowser.search

import io.mywallet.app_air.walletcontext.cacheStorage.WCacheStorage
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage

/** Which list the user chose last in a section of the empty search, kept across openings and launches */
internal object SearchListChoices {
    private const val KEY_PREFIX = "searchListChoice."
    private const val RECENT = "recent"
    private const val ALTERNATIVE = "alternative"

    /** Whether the user chose the list opposite Recent, or null before any choice */
    fun prefersAlternative(section: SearchSectionKind): Boolean? = when (section) {
        SearchSectionKind.FUTURES -> WGlobalStorage.getPrefersTrendingFuturesSearch()
        else -> WCacheStorage.getAddonString(KEY_PREFIX + section.name)?.let { it == ALTERNATIVE }
    }

    fun save(section: SearchSectionKind, prefersAlternative: Boolean) = when (section) {
        SearchSectionKind.FUTURES ->
            WGlobalStorage.setPrefersTrendingFuturesSearch(prefersAlternative)

        else -> WCacheStorage.setAddonString(
            KEY_PREFIX + section.name,
            if (prefersAlternative) ALTERNATIVE else RECENT
        )
    }
}

internal enum class SearchBrowseAccessory {
    TOGGLE,
    RECENT_TEXT,
    ALTERNATIVE_TEXT,
    NONE
}

internal fun recentOrTrendingAccessory(
    hasRecent: Boolean,
    hasTrending: Boolean
): SearchBrowseAccessory = when {
    hasRecent && hasTrending -> SearchBrowseAccessory.TOGGLE
    hasRecent -> SearchBrowseAccessory.RECENT_TEXT
    hasTrending -> SearchBrowseAccessory.ALTERNATIVE_TEXT
    else -> SearchBrowseAccessory.NONE
}

internal fun selectsTrending(
    prefersTrending: Boolean,
    hasRecent: Boolean,
    hasTrending: Boolean
): Boolean = if (prefersTrending) hasTrending else !hasRecent

/** Buttons need suggestions, since Recent always has a row. */
internal fun chatsAccessory(hasChats: Boolean, hasSuggestions: Boolean): SearchBrowseAccessory =
    when {
        hasSuggestions -> SearchBrowseAccessory.TOGGLE
        hasChats -> SearchBrowseAccessory.RECENT_TEXT
        else -> SearchBrowseAccessory.NONE
    }

internal fun selectsSuggestions(
    prefersSuggestions: Boolean?,
    hasChats: Boolean,
    hasSuggestions: Boolean
): Boolean = hasSuggestions && (prefersSuggestions ?: !hasChats)
