package io.mywallet.app_air.uibrowser.viewControllers.search

import io.mywallet.app_air.uiagent.viewControllers.agent.AgentHint
import io.mywallet.app_air.uibrowser.search.SearchLayout
import io.mywallet.app_air.uibrowser.search.SearchRow
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition

/** What the search shows for [keyword], the trimmed text of its field: [browse] for an empty one, [layout] for a typed one */
internal data class SearchResult(
    val keyword: String,
    val browse: SearchBrowse = SearchBrowse(),
    val layout: SearchLayout = SearchLayout(),
    /** What futures rows show, by asset id, so a price or position change publishes a new result */
    val futuresRows: Map<String, FuturesRowValues> = emptyMap()
)

/** The lists of the empty field. A section with two of them shows the one the user chose. */
internal data class SearchBrowse(
    val recentChats: List<SearchRow> = emptyList(),
    val suggestedChats: List<AgentHint> = emptyList(),
    val tokens: RecentAndTrending = RecentAndTrending(),
    val apps: RecentAndTrending = RecentAndTrending(),
    val futures: RecentAndTrending = RecentAndTrending(),
    val addonMatches: List<SearchRow> = emptyList()
)

internal data class RecentAndTrending(
    val recent: List<SearchRow> = emptyList(),
    val trending: List<SearchRow> = emptyList()
)

internal data class FuturesRowValues(val markPrice: Double?, val position: MApiPerpsNativePosition?)
