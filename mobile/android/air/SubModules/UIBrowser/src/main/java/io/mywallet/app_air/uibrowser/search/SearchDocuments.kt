package io.mywallet.app_air.uibrowser.search

import io.mywallet.app_air.uiagent.search.AgentThreadSearchResult
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.MCollectionTabToShow
import io.mywallet.app_air.walletcore.models.MExploreHistory
import io.mywallet.app_air.walletcore.models.MExploreSite
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiNft
import io.mywallet.app_air.walletcore.moshi.IDapp
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset

/** Describes each source's results to the search: their identifiers, searchable fields and ranking signals */
internal object SearchDocuments {
    private const val MIN_ADDRESS_FRAGMENT_LENGTH = 4

    fun wallet(account: MAccount): SearchDocument = SearchDocument(
        id = account.accountId,
        kind = SearchEntityKind.WALLET,
        fields = buildList {
            add(SearchField(account.name, SearchFieldKind.TITLE))
            account.byChain.values.forEach { info ->
                // The domain may lead to another address by now, so only the found one names the wallet
                info.domain?.let {
                    add(
                        SearchField(
                            it,
                            SearchFieldKind.DOMAIN,
                            matchesText = true,
                            isExact = false
                        )
                    )
                }
                add(
                    SearchField(
                        info.address,
                        SearchFieldKind.ADDRESS,
                        minFragmentLength = MIN_ADDRESS_FRAGMENT_LENGTH
                    )
                )
            }
        },
        signals = SearchSignals(
            if (account.isViewOnly) setOf(SearchTrait.VIEW_ONLY) else emptySet()
        ),
        payload = SearchTarget.OwnWallet(account, null)
    )

    /** The wallet shows the address that the query has matched, by itself or by its domain, or else the first one */
    fun withMatchedAddress(hit: UniversalSearchHit): UniversalSearchHit {
        val account = (hit.document.payload as? SearchTarget.OwnWallet)?.account ?: return hit
        val field = hit.match.field
        val (_, info) = account.byChain.entries.firstOrNull { (_, info) ->
            when (field.kind) {
                SearchFieldKind.ADDRESS -> info.address == field.value
                SearchFieldKind.DOMAIN -> info.domain == field.value
                else -> false
            }
        } ?: account.byChain.entries.firstOrNull { it.key == account.firstChain?.name }
            ?: return hit
        val wallet = SearchTarget.OwnWallet(account, info.address)
        return hit.copy(document = hit.document.copy(payload = wallet))
    }

    fun externalWallet(wallet: SearchTarget.ExternalWallet) = SearchDocument(
        id = ChainAddress(wallet.chain, wallet.address).walletId,
        kind = SearchEntityKind.EXTERNAL_WALLET,
        fields = listOfNotNull(
            SearchField(wallet.address, SearchFieldKind.ADDRESS),
            wallet.domain?.let { SearchField(it, SearchFieldKind.DOMAIN) }
        ),
        payload = wallet
    )

    fun collectible(nft: ApiNft) = SearchDocument(
        id = "${(nft.chain ?: MBlockchain.ton).name}:${nft.address}",
        kind = SearchEntityKind.COLLECTIBLE,
        fields = listOfNotNull(
            nft.name?.let { SearchField(it, SearchFieldKind.TITLE) },
            nft.collectionName?.let { SearchField(it, SearchFieldKind.ALIAS) },
            SearchField(nft.address, SearchFieldKind.ADDRESS),
            nft.description?.let { SearchField(it, SearchFieldKind.DESCRIPTION) }
        ),
        payload = SearchTarget.Collectible(nft)
    )

    fun collection(collection: MCollectionTabToShow) = SearchDocument(
        id = "${collection.chain}:${collection.address}",
        kind = SearchEntityKind.COLLECTION,
        fields = listOf(
            SearchField(collection.name, SearchFieldKind.TITLE),
            SearchField(collection.address, SearchFieldKind.ADDRESS)
        ),
        payload = SearchTarget.Collection(collection)
    )

    /**
     * One document for each app, whichever of its links the catalogue and the connections use. A [page] keeps only the
     * apps with a link to it, which then open it as it was requested.
     */
    fun apps(
        catalogue: List<IDapp>,
        connected: List<IDapp>,
        page: String? = null
    ): List<SearchDocument> {
        val connectedInOrder = connected.sortedWith { a, b ->
            compareCodePoints(a.url.orEmpty(), b.url.orEmpty())
        }
        val connectedIds = connected.mapNotNullTo(HashSet()) { SearchLinks.appId(it.url) }
        val pageId = page?.let(SearchLinks::pageId)
        return (catalogue + connectedInOrder)
            .groupBy { SearchLinks.appId(it.url) }
            .mapNotNull { (id, links) ->
                if (id == null) return@mapNotNull null
                if (pageId != null &&
                    links.none { SearchLinks.pageId(it.url.orEmpty()) == pageId }
                ) {
                    return@mapNotNull null
                }
                SearchDocument(
                    id = id,
                    kind = SearchEntityKind.APPLICATION,
                    fields = links.flatMap(::appFields).distinct() +
                        listOfNotNull(pageId?.let { SearchField(it, SearchFieldKind.IDENTIFIER) }),
                    signals = SearchSignals(
                        if (id in connectedIds) setOf(SearchTrait.CONNECTED) else emptySet()
                    ),
                    payload = SearchTarget.Dapp(links.first(), page)
                )
            }
    }

    private fun appFields(app: IDapp): List<SearchField> = listOfNotNull(
        app.name?.let { SearchField(it, SearchFieldKind.TITLE) },
        (app as? MExploreSite)?.description?.let { SearchField(it, SearchFieldKind.DESCRIPTION) },
        app.url?.let { SearchField(it, SearchFieldKind.URL) },
        SearchLinks.host(app.url)?.let { SearchField(it, SearchFieldKind.DOMAIN) }
    )

    /** [name] is what the catalogue calls the site, or else its host */
    fun site(site: MExploreHistory.VisitedSite, name: String?): SearchDocument {
        val page = SearchLinks.pageId(site.url)
        val title = site.title.trim().ifEmpty { name.orEmpty() }
        return SearchDocument(
            id = page,
            kind = SearchEntityKind.SITE,
            fields = listOf(title, name.orEmpty()).filter { it.isNotEmpty() }.distinct()
                .map { SearchField(it, SearchFieldKind.TITLE) } +
                SearchField(site.url, SearchFieldKind.URL) +
                SearchField(page, SearchFieldKind.IDENTIFIER),
            payload = SearchTarget.Site(site.copy(title = title))
        )
    }

    fun recentSearch(search: MExploreHistory.HistoryItem) = SearchDocument(
        id = search.title.lowercase(),
        kind = SearchEntityKind.RECENT_SEARCH,
        fields = listOf(SearchField(search.title, SearchFieldKind.TITLE)),
        payload = SearchTarget.RecentSearch(search)
    )

    fun chat(chat: AgentThreadSearchResult) = SearchDocument(
        id = chat.thread.id,
        kind = SearchEntityKind.CHAT,
        fields = listOf(
            SearchField(chat.title, SearchFieldKind.TITLE),
            SearchField(chat.subtitle, SearchFieldKind.DESCRIPTION)
        ),
        payload = SearchTarget.Chat(chat)
    )

    fun futuresMarket(accountId: String, asset: MApiPerpsListedAsset, isHeld: Boolean) =
        SearchDocument(
            id = asset.id,
            kind = SearchEntityKind.FUTURES_MARKET,
            fields = buildList {
                asset.displayName?.let { add(SearchField(it, SearchFieldKind.TITLE)) }
                add(SearchField(asset.symbol, SearchFieldKind.SYMBOL))
                asset.label?.let { add(SearchField(it, SearchFieldKind.ALIAS)) }
                asset.keywords?.forEach { add(SearchField(it, SearchFieldKind.KEYWORD)) }
            },
            signals = SearchSignals(if (isHeld) setOf(SearchTrait.HELD) else emptySet()),
            payload = SearchTarget.FuturesMarket(accountId, asset.id)
        )

    fun appEntry(entry: AppSearchEntry) = SearchDocument(
        id = entry.id,
        kind = if (entry.isAction) SearchEntityKind.ACTION else SearchEntityKind.SETTING,
        fields = entry.fields,
        payload = SearchTarget.App(entry)
    )
}
