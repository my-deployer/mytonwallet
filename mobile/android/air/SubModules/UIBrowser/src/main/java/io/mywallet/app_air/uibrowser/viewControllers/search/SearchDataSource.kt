package io.mywallet.app_air.uibrowser.viewControllers.search

import androidx.core.net.toUri
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.uiagent.search.MAX_RECENT_AGENT_THREADS
import io.mywallet.app_air.uiassets.viewControllers.tokens.cells.TokenCell
import io.mywallet.app_air.uibrowser.search.SearchBrowseAccessory
import io.mywallet.app_air.uibrowser.search.SearchIntent
import io.mywallet.app_air.uibrowser.search.SearchListChoices
import io.mywallet.app_air.uibrowser.search.SearchRow
import io.mywallet.app_air.uibrowser.search.SearchSection
import io.mywallet.app_air.uibrowser.search.SearchSectionKind
import io.mywallet.app_air.uibrowser.search.SearchSubmission
import io.mywallet.app_air.uibrowser.search.SearchTarget
import io.mywallet.app_air.uibrowser.search.SearchTextNormalizer
import io.mywallet.app_air.uibrowser.search.SearchWebIntent
import io.mywallet.app_air.uibrowser.search.chatsAccessory
import io.mywallet.app_air.uibrowser.search.recentOrTrendingAccessory
import io.mywallet.app_air.uibrowser.search.selectsSuggestions
import io.mywallet.app_air.uibrowser.search.selectsTrending
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.GapCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchAppItemCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchBestMatchCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchChatHintCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchCollectibleCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchDappCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchHistoryCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchItemCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchLoadingCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchNoteCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchRecentChatCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchRetryCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchSectionCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchSelectorHeaderCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchWalletCell
import io.mywallet.app_air.uicomponents.addons.UiAddon
import io.mywallet.app_air.uicomponents.base.WRecyclerViewAdapter
import io.mywallet.app_air.uicomponents.commonViews.cells.HeaderCell
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.toFuturesMoneyString
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toPriceString
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.utils.formatStartEndAddress
import io.mywallet.app_air.walletcontext.utils.IndexPath
import io.mywallet.app_air.walletcore.deeplink.DeeplinkParser
import io.mywallet.app_air.walletcore.helpers.SearchSecret
import io.mywallet.app_air.walletcore.helpers.TokenNameHelper
import io.mywallet.app_air.walletcore.models.MExploreHistory
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.math.RoundingMode
import org.json.JSONArray
import org.json.JSONObject

internal class SearchDataSource(private val searchVC: SearchVC) :
    WRecyclerViewAdapter.WRecyclerViewDataSource {

    /** One card of the list, with the cells it is made of from its header to the gap below it */
    private class Card(val content: Content, val cellTypes: List<WCell.Type>)

    private sealed interface Content {
        data object BestMatch : Content
        data class Results(val section: SearchSection) : Content
        data class Browse(val kind: SearchSectionKind) : Content
        data object AskAgent : Content
        data object Google : Content
        data object SecretNote : Content
    }

    private val context get() = searchVC.context
    private val searchResult get() = searchVC.searchResult
    private val searchQuery get() = searchVC.searchQuery
    private val rvAdapter get() = searchVC.rvAdapter

    private var cards: List<Card> = emptyList()

    /**
     * The typed result whose rows show. It lags the field, so the rows of the last text stay until those of the next
     * one land, rather than blank the list on every keystroke.
     */
    private var displayedResult: SearchResult? = null

    private val intent: SearchIntent? get() = displayedResult?.layout?.intent
    private val bestMatch: SearchRow? get() = displayedResult?.layout?.bestMatch
    private val isAddressPending: Boolean
        get() = (intent as? SearchIntent.Address)?.isPending == true

    private val isUpToDate: Boolean get() = searchResult?.keyword == searchQuery.trim()

    private val hasSecret: Boolean
        get() = SearchSecret.canBeIn(searchQuery) && intent is SearchIntent.Secret

    /**
     * What the Agent and Google are offered. A text long enough to hold a secret first waits for its result, which tells
     * whether it does, and the previous one stays until then.
     */
    private val outgoingQuery: String?
        get() = when {
            searchQuery.isBlank() || hasSecret -> null
            isUpToDate || !SearchSecret.canBeIn(searchQuery) -> searchQuery.trim()
            else -> displayedResult?.keyword
        }

    private val browse: SearchBrowse
        get() = searchResult?.takeIf { it.keyword.isBlank() }?.browse ?: SearchBrowse()

    fun onSearchStateChanged() {
        displayedResult = searchResult
            ?.takeIf { searchQuery.isNotBlank() && it.keyword.isNotBlank() }
        cards = makeCards()
    }

    /** Tells the list whether its cells still stand where they did, each under the id the list knows it by */
    fun layoutSignature(): List<String> = cards.flatMap { card ->
        card.cellTypes.map { itemId(card, it) }
    }

    /**
     * No card has two cells of one type. A row that opens what is typed is another item once that
     * changes, as a tap must not open what has replaced the row under the finger.
     */
    private fun itemId(card: Card, cellType: WCell.Type): String {
        val identity = when (val content = card.content) {
            is Content.Results -> content.section.kind
            else -> content
        }
        val opened = when (cellType) {
            SearchVC.GAP_CELL -> null

            SearchVC.SEARCH_AGENT_CELL, SearchVC.SEARCH_GOOGLE_CELL,
            SearchVC.SEARCH_ALL_ADDON_MATCHES_CELL -> outgoingQuery

            else -> if (card.content == Content.BestMatch) bestMatch?.let(::openedBy) else null
        }
        return "$identity:${cellType.value}:$opened"
    }

    /** What a tap on the row opens, which its key does not tell for a typed text and for an app with several links */
    private fun openedBy(row: SearchRow): String? = when (val target = row.target) {
        is SearchTarget.Website -> target.website.displayText
        is SearchTarget.Deeplink -> target.link
        is SearchTarget.Dapp -> target.page ?: target.dapp.url
        SearchTarget.AskAgent -> outgoingQuery
        else -> row.key
    }

    /** The key of the shown row that opens [target], under which its selection is stored */
    fun keyOf(target: SearchTarget): String? {
        val rows = displayedResult?.layout
            ?.let { layout ->
                listOfNotNull(layout.bestMatch) + layout.sections.flatMap { it.rows }
            }
            ?: BROWSE_KINDS.flatMap(::browseRows)
        return rows.firstOrNull { it.target == target }?.key
    }

    private fun makeCards(): List<Card> {
        if (searchQuery.isBlank()) return BROWSE_KINDS.mapNotNull(::browseCard)
        return buildList {
            if (bestMatch != null || isAddressPending) {
                add(Card(Content.BestMatch, listOf(bestMatchCellType(), SearchVC.GAP_CELL)))
            }
            // A failed check of a wallet keeps the place it was waited for in
            displayedResult?.layout?.sections.orEmpty()
                .sortedByDescending { bestMatch == null && it.isFailed && it.rows.isEmpty() }
                .forEach { add(resultsCard(it)) }
            if (outgoingQuery != null) {
                if (bestMatch?.target != SearchTarget.AskAgent) {
                    add(itemCard(Content.AskAgent, SearchVC.SEARCH_AGENT_CELL))
                }
                if (intent !is SearchIntent.AppLink) {
                    add(itemCard(Content.Google, SearchVC.SEARCH_GOOGLE_CELL))
                }
            }
            if (hasSecret) {
                add(
                    Card(Content.SecretNote, listOf(SearchVC.SEARCH_NOTE_CELL, SearchVC.GAP_CELL))
                )
            }
        }
    }

    private fun itemCard(content: Content, cellType: WCell.Type) =
        Card(content, listOf(SearchVC.SEARCH_TITLE_CELL, cellType, SearchVC.GAP_CELL))

    private fun resultsCard(section: SearchSection) = Card(
        Content.Results(section),
        buildList {
            add(
                if (section.kind == SearchSectionKind.RECENT_SEARCHES) {
                    SearchVC.RECENT_SEARCH_TITLE_CELL
                } else {
                    SearchVC.SEARCH_TITLE_CELL
                }
            )
            if (section.rows.isNotEmpty()) add(SearchVC.SEARCH_SECTION_CELL)
            if (section.isLoading) add(SearchVC.SEARCH_LOADING_CELL)
            if (section.isFailed) add(SearchVC.SEARCH_RETRY_CELL)
            if (showsAllAddonMatches(section)) add(SearchVC.SEARCH_ALL_ADDON_MATCHES_CELL)
            add(SearchVC.GAP_CELL)
        }
    )

    /** Under the addon's matches, a row that searches all of the addon for the query */
    private fun showsAllAddonMatches(section: SearchSection): Boolean =
        section.kind == SearchSectionKind.ADDON && section.rows.isNotEmpty() && !hasSecret

    private fun browseCard(kind: SearchSectionKind): Card? {
        val isShown = if (kind == SearchSectionKind.CHATS) {
            searchResult?.keyword?.isBlank() == true
        } else {
            browseRows(kind).isNotEmpty()
        }
        if (!isShown) return null
        return Card(
            Content.Browse(kind),
            listOf(
                SearchVC.SEARCH_SELECTOR_TITLE_CELL,
                SearchVC.SEARCH_SECTION_CELL,
                SearchVC.GAP_CELL
            )
        )
    }

    private fun bestMatchCellType(): WCell.Type {
        if (isAddressPending) return SearchVC.SEARCH_BEST_LOADING_CELL
        return when (bestMatch?.target) {
            is SearchTarget.ExternalWallet, is SearchTarget.OwnWallet ->
                SearchVC.SEARCH_BEST_WALLET_CELL

            is SearchTarget.Site -> SearchVC.SEARCH_MATCH_CELL

            is SearchTarget.RecentSearch -> SearchVC.SEARCH_BEST_RECENT_SEARCH_CELL

            is SearchTarget.FuturesMarket -> SearchVC.SEARCH_BEST_FUTURES_MARKET_CELL

            is SearchTarget.Dapp -> SearchVC.SEARCH_BEST_DAPP_CELL

            is SearchTarget.Collectible, is SearchTarget.Collection ->
                SearchVC.SEARCH_BEST_NFT_CELL

            is SearchTarget.App -> SearchVC.SEARCH_BEST_APP_ITEM_CELL

            is SearchTarget.Chat -> SearchVC.SEARCH_BEST_CHAT_CELL

            is SearchTarget.Website, is SearchTarget.Deeplink -> SearchVC.SEARCH_BEST_WEBSITE_CELL

            SearchTarget.AskAgent -> SearchVC.SEARCH_BEST_AGENT_CELL

            is SearchTarget.Token, is SearchTarget.AddonMatch, null ->
                SearchVC.SEARCH_BEST_TOKEN_CELL
        }
    }

    private fun lists(kind: SearchSectionKind): RecentAndTrending = when (kind) {
        SearchSectionKind.TOKENS -> browse.tokens
        SearchSectionKind.APPS -> browse.apps
        SearchSectionKind.FUTURES -> browse.futures
        SearchSectionKind.ADDON -> RecentAndTrending(trending = browse.addonMatches)
        SearchSectionKind.CHATS -> RecentAndTrending(browse.recentChats)
        else -> RecentAndTrending()
    }

    /** Whether the section shows the list opposite Recent */
    private fun showsAlternative(kind: SearchSectionKind): Boolean {
        val lists = lists(kind)
        val choice = SearchListChoices.prefersAlternative(kind)
        if (kind == SearchSectionKind.CHATS) {
            return selectsSuggestions(
                choice,
                hasChats = lists.recent.isNotEmpty(),
                hasSuggestions = browse.suggestedChats.isNotEmpty()
            )
        }
        return selectsTrending(
            choice == true,
            hasRecent = lists.recent.isNotEmpty(),
            hasTrending = lists.trending.isNotEmpty()
        )
    }

    private fun browseRows(kind: SearchSectionKind): List<SearchRow> {
        val lists = lists(kind)
        val rows = if (showsAlternative(kind)) lists.trending else lists.recent
        return if (kind == SearchSectionKind.CHATS) rows.take(MAX_RECENT_AGENT_THREADS) else rows
    }

    private fun selectList(kind: SearchSectionKind, mode: SearchSelectorHeaderCell.Mode) {
        val prefersAlternative = mode != SearchSelectorHeaderCell.Mode.RECENT
        if (searchQuery.isNotBlank() || prefersAlternative == showsAlternative(kind)) return
        searchVC.switchSectionMode {
            SearchListChoices.save(kind, prefersAlternative)
            cards = makeCards()
        }
    }

    /** What Enter does now, null while the results of the text are not there yet */
    val submission: SearchSubmission?
        get() = displayedResult?.takeIf { isUpToDate }?.layout?.submission

    fun bestMatchAction(): SearchBestMatchAction? {
        val typed = searchQuery
        if (typed.isBlank() || isAddressPending) return null
        return when (val target = bestMatch?.target) {
            is SearchTarget.Website -> SearchWebIntent.website(typed)?.let {
                SearchBestMatchAction(typed, LocaleController.getString("Open Website"))
            }

            is SearchTarget.Deeplink -> DeeplinkParser.parse(typed.toUri())?.let {
                SearchBestMatchAction(typed, LocaleController.getString("Open in App"))
            }

            SearchTarget.AskAgent ->
                SearchBestMatchAction(
                    typed,
                    LocaleController.getString("Ask Agent"),
                    isAgent = true
                )

            is SearchTarget.Token -> standardAction(
                typed,
                target.tokenBalance.token?.let { TokenStore.getToken(it) }?.displayName,
                "Open Token"
            )

            is SearchTarget.FuturesMarket -> {
                val asset = PerpsStore.assetsById[target.assetId]
                standardAction(typed, asset?.let(::futuresMarketTitle), "Open")
            }

            is SearchTarget.Dapp -> standardAction(typed, target.dapp.name, "Open App")

            is SearchTarget.OwnWallet -> standardAction(
                typed,
                target.account.name.takeIf { it.isNotEmpty() }
                    ?: target.address?.formatStartEndAddress(),
                "Open Wallet"
            )

            is SearchTarget.ExternalWallet -> standardAction(
                typed,
                target.name?.takeIf { it.isNotEmpty() } ?: target.address.formatStartEndAddress(),
                "Open Wallet"
            )

            is SearchTarget.Collectible ->
                standardAction(typed, target.nft.name, "Open Collectible")

            is SearchTarget.Collection ->
                standardAction(typed, target.collection.name, "Open Collection")

            is SearchTarget.App -> standardAction(typed, target.entry.title, "Open")

            is SearchTarget.Chat -> standardAction(typed, target.chat.title, "Open")

            is SearchTarget.RecentSearch ->
                standardAction(typed, target.search.title, "Search in Google")

            is SearchTarget.Site -> siteAction(typed, target.site)

            is SearchTarget.AddonMatch, null -> null
        }
    }

    private fun standardAction(
        typed: String,
        suggestion: String?,
        titleKey: String
    ): SearchBestMatchAction? {
        if (suggestion.isNullOrEmpty() || !SearchTextNormalizer.hasPrefix(suggestion, typed)) {
            return null
        }
        return SearchBestMatchAction(suggestion, LocaleController.getString(titleKey))
    }

    private fun siteAction(
        typed: String,
        site: MExploreHistory.VisitedSite
    ): SearchBestMatchAction? {
        val uri = site.url.toUri()
        val host = uri.host ?: return null
        val suggestion =
            if (SearchTextNormalizer.hasPrefix(host, typed)) host else "${uri.scheme}://$host"
        if (!SearchTextNormalizer.hasPrefix(suggestion, typed)) return null
        return SearchBestMatchAction(suggestion, site.title)
    }

    fun openBestLink() {
        bestMatch?.target?.let { searchVC.open(it) }
    }

    override fun recyclerViewCellView(rv: RecyclerView, cellType: WCell.Type): WCell =
        searchVC.createCell(cellType)

    override fun recyclerViewNumberOfSections(rv: RecyclerView): Int = cards.size

    override fun recyclerViewNumberOfItems(rv: RecyclerView, section: Int): Int =
        cards[section].cellTypes.size

    override fun recyclerViewCellType(rv: RecyclerView, indexPath: IndexPath): WCell.Type =
        cards[indexPath.section].cellTypes[indexPath.row]

    override fun recyclerViewCellItemId(rv: RecyclerView, indexPath: IndexPath): String? =
        cards.getOrNull(indexPath.section)?.let { itemId(it, it.cellTypes[indexPath.row]) }

    override fun recyclerViewConfigureCell(
        rv: RecyclerView,
        cellHolder: WCell.Holder,
        indexPath: IndexPath
    ) {
        val card = cards.getOrNull(indexPath.section) ?: return
        val cell = cellHolder.cell
        if (cell is GapCell) {
            cell.configure(indexPath.section == cards.lastIndex)
            return
        }

        val isHeader = indexPath.row == 0
        when (val content = card.content) {
            Content.BestMatch -> configureBestMatch(cell as SearchBestMatchCell)

            is Content.Results -> if (isHeader) {
                configureHeader(cell, indexPath, resultsTitle(content.section))
            } else {
                configureResults(cell, content.section, isLast = isLastRow(card, indexPath))
            }

            is Content.Browse -> if (isHeader) {
                configureBrowseHeader(cell as SearchSelectorHeaderCell, content.kind, indexPath)
            } else {
                configureBrowseRows(cell as SearchSectionCell, content.kind)
            }

            Content.AskAgent -> configureItem(cell, indexPath, "Ask Agent")

            Content.Google -> configureItem(cell, indexPath, "Search in Google")

            Content.SecretNote -> (cell as SearchNoteCell).configure(
                LocaleController.getString("\$search_request_blocked_by_security_policy"),
                isFirst = topRounding(indexPath) == HeaderCell.TopRounding.FIRST_ITEM
            )
        }
    }

    // The gap follows the last row
    private fun isLastRow(card: Card, indexPath: IndexPath): Boolean =
        indexPath.row == card.cellTypes.lastIndex - 1

    private fun topRounding(indexPath: IndexPath): HeaderCell.TopRounding =
        if (rvAdapter.indexPathToPosition(indexPath) == 0) {
            HeaderCell.TopRounding.FIRST_ITEM
        } else {
            HeaderCell.TopRounding.NORMAL
        }

    private fun configureHeader(cell: WCell, indexPath: IndexPath, title: String) {
        (cell as HeaderCell).configure(
            title,
            titleColor = WColor.Tint,
            topRounding = topRounding(indexPath)
        )
    }

    private fun configureItem(cell: WCell, indexPath: IndexPath, titleKey: String) {
        if (indexPath.row == 0) {
            configureHeader(cell, indexPath, LocaleController.getString(titleKey))
        } else {
            (cell as SearchItemCell).configure(outgoingQuery.orEmpty(), isLastItem = true)
        }
    }

    private fun resultsTitle(section: SearchSection): String = LocaleController.getString(
        when (section.kind) {
            SearchSectionKind.WALLETS ->
                if (section.rows.any { it.target is SearchTarget.OwnWallet }) {
                    "Wallets"
                } else {
                    "View Wallet"
                }

            else -> titleKey(section.kind)
        }
    )

    private fun titleKey(kind: SearchSectionKind): String = when (kind) {
        SearchSectionKind.CHATS -> "Chats"
        SearchSectionKind.TOKENS -> "Tokens and Stocks"
        SearchSectionKind.COLLECTIBLES -> "Collectibles"
        SearchSectionKind.APPS -> "Apps"
        SearchSectionKind.FUTURES -> "Futures"
        SearchSectionKind.ADDON -> UiAddon.searchAddon?.searchRows?.titleKey.orEmpty()
        SearchSectionKind.WALLETS -> "Wallets"
        SearchSectionKind.ACTIONS -> "Actions"
        SearchSectionKind.SETTINGS -> "Settings"
        SearchSectionKind.RECENT_SEARCHES -> "Recent Searches"
        SearchSectionKind.SITES -> "Sites"
    }

    private fun configureResults(cell: WCell, section: SearchSection, isLast: Boolean) {
        when (cell) {
            is SearchSectionCell -> configureRows(cell, section.kind, section.rows, isLast)

            is SearchLoadingCell -> cell.configure(
                resultsTitle(section),
                isLastItem = isLast,
                hasOpaqueBackground = true
            )

            is SearchRetryCell -> cell.configure { searchVC.onRetryChecks?.invoke(section.kind) }

            is SearchItemCell -> cell.configure(
                LocaleController.getString(
                    UiAddon.searchAddon?.searchRows?.showAllKey ?: return
                ),
                isLastItem = true
            )
        }
    }

    private fun configureBrowseHeader(
        cell: SearchSelectorHeaderCell,
        kind: SearchSectionKind,
        indexPath: IndexPath
    ) {
        val lists = lists(kind)
        val alternativeMode = if (kind == SearchSectionKind.CHATS) {
            SearchSelectorHeaderCell.Mode.SUGGEST
        } else {
            SearchSelectorHeaderCell.Mode.TRENDING
        }
        val accessory = if (kind == SearchSectionKind.CHATS) {
            chatsAccessory(lists.recent.isNotEmpty(), browse.suggestedChats.isNotEmpty())
        } else {
            recentOrTrendingAccessory(lists.recent.isNotEmpty(), lists.trending.isNotEmpty())
        }
        cell.configure(
            title = LocaleController.getString(titleKey(kind)),
            showsSelector = accessory == SearchBrowseAccessory.TOGGLE,
            selectedMode = if (showsAlternative(kind)) {
                alternativeMode
            } else {
                SearchSelectorHeaderCell.Mode.RECENT
            },
            alternativeMode = alternativeMode,
            topRounding = topRounding(indexPath),
            accessoryText = when (accessory) {
                SearchBrowseAccessory.RECENT_TEXT -> SearchSelectorHeaderCell.Mode.RECENT.titleKey
                SearchBrowseAccessory.ALTERNATIVE_TEXT -> alternativeMode.titleKey
                SearchBrowseAccessory.TOGGLE, SearchBrowseAccessory.NONE -> null
            }?.let(LocaleController::getString),
            animated = searchVC.isSwitchingSectionMode,
            onModeSelected = { mode -> selectList(kind, mode) }
        )
    }

    private fun configureBrowseRows(cell: SearchSectionCell, kind: SearchSectionKind) {
        val rows = browseRows(kind)
        when {
            kind != SearchSectionKind.CHATS || (rows.isNotEmpty() && !showsAlternative(kind)) ->
                configureRows(cell, kind, rows, isLast = true)

            showsAlternative(kind) -> configureSuggestedChats(cell)

            else -> cell.configure(
                1,
                60.dp,
                SearchVC.SEARCH_RECENT_CHAT_CELL,
                contentIdentity = START_CHAT_ROW,
                animated = searchVC.isSwitchingSectionMode,
                createCell = { searchVC.createCell(SearchVC.SEARCH_RECENT_CHAT_CELL) },
                configureCell = { chatCell, _, isLastItem ->
                    (chatCell as SearchRecentChatCell).configureStart(isLastItem)
                }
            )
        }
    }

    private fun configureSuggestedChats(cell: SearchSectionCell) {
        val suggestedChats = browse.suggestedChats
        cell.configure(
            suggestedChats.size,
            44.dp,
            SearchVC.SEARCH_CHAT_HINT_CELL,
            contentIdentity = suggestedChats.map { it.id },
            maximumItemWidths = SearchChatHintCell.hintCellWidths(context, suggestedChats),
            rowSpacing = 12.dp,
            verticalPadding = 12.dp,
            horizontalEndSpacing = SearchChatHintCell.SECTION_END_SPACING.dp,
            animated = searchVC.isSwitchingSectionMode,
            createCell = { searchVC.createCell(SearchVC.SEARCH_CHAT_HINT_CELL) },
            configureCell = { hintCell, itemIndex, _ ->
                (hintCell as SearchChatHintCell).configure(suggestedChats[itemIndex])
            }
        )
    }

    private fun configureRows(
        cell: SearchSectionCell,
        kind: SearchSectionKind,
        rows: List<SearchRow>,
        isLast: Boolean
    ) {
        val cellType = when (kind) {
            SearchSectionKind.CHATS -> SearchVC.SEARCH_RECENT_CHAT_CELL

            SearchSectionKind.TOKENS -> SearchVC.SEARCH_TOKEN_CELL

            SearchSectionKind.COLLECTIBLES -> SearchVC.SEARCH_COLLECTIBLE_CELL

            SearchSectionKind.APPS -> SearchVC.SEARCH_DAPP_CELL

            SearchSectionKind.FUTURES -> SearchVC.SEARCH_FUTURES_MARKET_CELL

            SearchSectionKind.ADDON -> SearchVC.SEARCH_ADDON_MATCH_CELL

            SearchSectionKind.WALLETS -> SearchVC.SEARCH_WALLET_CELL

            SearchSectionKind.ACTIONS, SearchSectionKind.SETTINGS -> SearchVC.SEARCH_APP_ITEM_CELL

            SearchSectionKind.RECENT_SEARCHES, SearchSectionKind.SITES ->
                SearchVC.SEARCH_HISTORY_CELL
        }
        val rowHeight = if (kind == SearchSectionKind.ADDON) {
            UiAddon.searchAddon?.searchRows?.rowHeight ?: return
        } else {
            ROW_HEIGHT
        }
        cell.configure(
            rows.size,
            rowHeight.dp,
            cellType,
            contentIdentity = rows.map(::openedBy),
            bottomRadius = if (isLast) ViewConstants.BLOCK_RADIUS.dp else 0f,
            animated = searchVC.isSwitchingSectionMode,
            createCell = { searchVC.createCell(cellType) },
            configureCell = { rowCell, itemIndex, isLastItem ->
                configureRow(rowCell, rows[itemIndex].target, isLastItem && isLast)
            }
        )
    }

    private fun configureBestMatch(cell: SearchBestMatchCell) {
        if (isAddressPending) {
            val title = LocaleController.getString("View Wallet")
            cell.configure(title)
            (cell.contentCell as SearchLoadingCell).configure(title)
            return
        }

        val target = bestMatch?.target ?: return
        val titleKey = when (target) {
            is SearchTarget.ExternalWallet -> "View Wallet"
            is SearchTarget.OwnWallet -> "Wallet"
            is SearchTarget.Token -> "Token"
            is SearchTarget.FuturesMarket -> "Futures"
            is SearchTarget.Collectible -> "Collectible"
            is SearchTarget.Collection -> "Collection"
            is SearchTarget.Dapp -> "App"
            is SearchTarget.Site -> "Site"
            is SearchTarget.RecentSearch -> "Recent Search"
            is SearchTarget.Chat -> "Chats"
            is SearchTarget.App -> if (target.entry.isAction) "Action" else "Settings"
            is SearchTarget.Website -> "Open Website"
            is SearchTarget.Deeplink -> "Open in App"
            SearchTarget.AskAgent -> "Ask Agent"
            is SearchTarget.AddonMatch -> return
        }
        cell.configure(LocaleController.getString(titleKey))
        configureRow(cell.contentCell, target, isLastItem = true)
    }

    private fun configureRow(cell: WCell, target: SearchTarget, isLastItem: Boolean) {
        when (target) {
            is SearchTarget.OwnWallet ->
                (cell as SearchWalletCell).configure(target, isLastItem, false)

            is SearchTarget.ExternalWallet ->
                (cell as SearchWalletCell).configure(target, isLastItem, false)

            is SearchTarget.Token -> {
                val account = AccountStore.activeAccount ?: return
                (cell as TokenCell).configure(
                    account.accountId,
                    account.isMultichain,
                    target.tokenBalance,
                    isPinned = false,
                    isFirst = false,
                    isLast = isLastItem
                )
            }

            is SearchTarget.FuturesMarket ->
                configureFuturesMarket(cell as TokenCell, target, isLastItem)

            is SearchTarget.Collectible, is SearchTarget.Collection ->
                (cell as SearchCollectibleCell).configure(target, isLastItem, false)

            is SearchTarget.Dapp -> (cell as SearchDappCell).configure(target, isLastItem, false)

            is SearchTarget.Site -> (cell as SearchHistoryCell).configure(
                target.site,
                isLastItem,
                hasOpaqueBackground = false
            ) { searchVC.open(target) }

            is SearchTarget.RecentSearch -> (cell as SearchHistoryCell).configure(
                target.search,
                isLastItem,
                hasOpaqueBackground = false
            ) { searchVC.open(target) }

            is SearchTarget.Chat ->
                (cell as SearchRecentChatCell).configure(target.chat, isLastItem)

            is SearchTarget.App ->
                (cell as SearchAppItemCell).configure(target.entry, isLastItem, false)

            is SearchTarget.Website -> (cell as SearchItemCell).configure(
                target.website.displayText,
                isLastItem,
                hasOpaqueBackground = false
            )

            is SearchTarget.Deeplink ->
                (cell as SearchItemCell).configure(target.link, isLastItem, false)

            SearchTarget.AskAgent ->
                (cell as SearchItemCell).configure(outgoingQuery.orEmpty(), isLastItem, false)

            is SearchTarget.AddonMatch ->
                UiAddon.searchAddon?.searchRows?.configureCell(cell, target.match)
        }
    }

    private fun futuresMarketTitle(asset: MApiPerpsListedAsset): String {
        val name = asset.displayName ?: asset.symbol
        return if (asset.isRwaStock) TokenNameHelper.strippingRwaLabel(name, asset.label) else name
    }

    private fun configureFuturesMarket(
        cell: TokenCell,
        target: SearchTarget.FuturesMarket,
        isLast: Boolean
    ) {
        val asset = PerpsStore.assetsById[target.assetId]
        val values = searchResult?.futuresRows?.get(target.assetId)
        val position = values?.position
        val token = asset?.let {
            MToken(
                JSONObject().apply {
                    put("tokenId", "perps/${it.id}")
                    put("symbol", it.symbol)
                    put("name", it.displayName ?: it.symbol)
                    put("image", it.image)
                    if (it.isRwaStock) put("label", it.label)
                    it.keywords?.let { keywords -> put("keywords", JSONArray(keywords)) }
                }
            )
        }
        val amount = position?.let {
            val side = "${it.side.title} ${it.leverage}x"
            if (LocaleController.isRTL) "\u2068$side\u2069" else side
        } ?: asset?.symbol
        cell.configureMarketSearchResult(
            token = token,
            price = values?.markPrice?.takeIf { it.isFinite() }?.toPriceString()
                ?: "—".takeIf { asset != null },
            amount = amount,
            // The value of the position as its screen shows it
            positionValue = position?.equity?.toDoubleOrNull()?.takeIf { it.isFinite() }
                ?.toFuturesMoneyString(rounding = RoundingMode.DOWN)
                ?: "—".takeIf { position != null },
            isLast = isLast,
            onClick = if (asset == null) null else ({ searchVC.open(target) })
        )
    }

    private companion object {
        const val START_CHAT_ROW = "start-chat"
        const val ROW_HEIGHT = 60

        /** The sections of the empty field, in their order */
        val BROWSE_KINDS = listOf(
            SearchSectionKind.CHATS,
            SearchSectionKind.TOKENS,
            SearchSectionKind.APPS,
            SearchSectionKind.FUTURES,
            SearchSectionKind.ADDON
        )
    }
}
