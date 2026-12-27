package io.mywallet.app_air.uibrowser.viewControllers.search

import io.mywallet.app_air.uibrowser.search.AppSearchEntries
import io.mywallet.app_air.uibrowser.search.AppSearchEntry
import io.mywallet.app_air.uibrowser.search.ChainAddress
import io.mywallet.app_air.uibrowser.search.FuturesSearch
import io.mywallet.app_air.uibrowser.search.IndexedSearchDocument
import io.mywallet.app_air.uibrowser.search.SearchDocument
import io.mywallet.app_air.uibrowser.search.SearchDocuments
import io.mywallet.app_air.uibrowser.search.SearchFieldCache
import io.mywallet.app_air.uibrowser.search.SearchLayoutBuilder
import io.mywallet.app_air.uibrowser.search.SearchLinks
import io.mywallet.app_air.uibrowser.search.SearchRankingContext
import io.mywallet.app_air.uibrowser.search.SearchRow
import io.mywallet.app_air.uibrowser.search.SearchSectionKind
import io.mywallet.app_air.uibrowser.search.SearchSelectionStore
import io.mywallet.app_air.uibrowser.search.SearchWebsite
import io.mywallet.app_air.uibrowser.search.TokenSearchDocuments
import io.mywallet.app_air.uibrowser.search.UniversalSearchEngine
import io.mywallet.app_air.uibrowser.search.UniversalSearchHit
import io.mywallet.app_air.uibrowser.search.UniversalSearchQuery
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.MYCOIN_TESTNET_TOKEN_ID
import io.mywallet.app_air.walletcore.MYCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.MAssetsAndActivityData
import io.mywallet.app_air.walletcore.models.MExploreHistory
import io.mywallet.app_air.walletcore.models.MExploreSite
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.models.blockchain.getStablecoinTokenIds
import io.mywallet.app_air.walletcore.moshi.ApiDapp
import io.mywallet.app_air.walletcore.moshi.ApiNft
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.BalanceStore
import io.mywallet.app_air.walletcore.stores.DappsStore
import io.mywallet.app_air.walletcore.stores.ExploreHistoryStore
import io.mywallet.app_air.walletcore.stores.NftStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.math.BigInteger

/** The futures markets the account can read, with its positions */
internal data class FuturesSnapshot(
    val assets: Map<String, MApiPerpsListedAsset>,
    val positions: Map<String, MApiPerpsNativePosition>
) {
    fun rowValues(assetIds: Collection<String>): Map<String, FuturesRowValues> =
        assetIds.associateWith { FuturesRowValues(assets[it]?.markPrice, positions[it]) }

    companion object {
        fun read(account: MAccount?): FuturesSnapshot? {
            if (account == null || !FuturesSearch.canRead(account)) return null
            val positions = PerpsStore.snapshotFor(account.accountId)?.openPositions.orEmpty()
                .associateBy { it.assetId }
            return FuturesSnapshot(
                PerpsStore.assetsById.filterValues { FuturesSearch.isListed(it, positions.keys) },
                positions
            )
        }
    }
}

/** What the device knows about the wallet and the catalogues at the time of a query, read on the main thread */
internal class SearchData private constructor(
    private val account: MAccount,
    private val balances: Map<String, BigInteger>,
    private val nfts: List<ApiNft>,
    private val catalogueApps: List<MExploreSite>,
    private val connectedApps: List<ApiDapp>,
    private val visitedSites: List<MExploreHistory.VisitedSite>,
    private val recentSearches: List<MExploreHistory.HistoryItem>,
    private val recentTokenIds: List<String>,
    private val recentFuturesMarketIds: List<String>,
    private val appEntries: List<AppSearchEntry>,
    val futures: FuturesSnapshot?
) {
    private val wallets: List<MAccount> by lazy {
        WGlobalStorage.accountIds().mapNotNull(AccountStore::accountById)
            .filter { it.network == account.network && !it.isTemporary }
    }

    companion object {
        fun read(catalogueSites: List<MExploreSite>): SearchData? {
            val account = AccountStore.activeAccount ?: return null
            val accountId = account.accountId
            val history = ExploreHistoryStore.historyFor(accountId)
            return SearchData(
                account = account,
                balances = BalanceStore.getBalances(accountId)?.toMap().orEmpty(),
                nfts = NftStore.nftData?.takeIf { it.accountId == accountId }?.cachedNfts?.toList()
                    .orEmpty(),
                catalogueApps = catalogueSites.filter { it.canBeShown },
                connectedApps = DappsStore.dApps[accountId]?.toList().orEmpty(),
                visitedSites = history?.visitedSites?.toList().orEmpty(),
                recentSearches = history?.searchHistory?.toList().orEmpty(),
                recentTokenIds = history?.recentTokenIds().orEmpty(),
                recentFuturesMarketIds = history?.recentFuturesMarketIds().orEmpty(),
                appEntries = AppSearchEntries.all.filter { it.isAvailable() },
                futures = FuturesSnapshot.read(account)
            )
        }
    }

    private val catalogueAppsById: Map<String?, MExploreSite> by lazy {
        catalogueApps.asReversed().associateBy { SearchLinks.appId(it.url) }
    }

    /**
     * The matches of [query] on the device. [addresses] are those that an address or a domain names, however it spells
     * them, null for other text. [unconfirmedTokens] are left out, as their checks failed.
     */
    fun matches(
        query: UniversalSearchQuery,
        addresses: List<ChainAddress>?,
        unconfirmedTokens: Set<ChainAddress>,
        context: SearchRankingContext,
        fieldCache: SearchFieldCache,
        checkActive: () -> Unit
    ): List<UniversalSearchHit> {
        val tokens = tokens().filterNot { tokenAddress(it) in unconfirmedTokens }
        val spellings = addresses?.let { addressSpellings(tokens, it) }
        val otherDocuments = wallets.map(SearchDocuments::wallet) +
            collectibleDocuments() +
            SearchDocuments.apps(catalogueApps, connectedApps) +
            visitedSites.map(::siteDocument) +
            recentSearches.map(SearchDocuments::recentSearch) +
            appEntries.map(SearchDocuments::appEntry) +
            futuresDocuments()
        checkActive()
        val documents =
            tokenDocuments(tokens) + fieldCache.index(otherDocuments.distinctBy { it.key })
        checkActive()
        return UniversalSearchEngine.search(
            query.copy(addresses = spellings),
            documents,
            context,
            checkActive
        ).map(SearchDocuments::withMatchedAddress)
    }

    /** The apps and the visited sites that open the page of [website] */
    fun pageMatches(
        website: SearchWebsite,
        context: SearchRankingContext
    ): List<UniversalSearchHit> {
        val page = SearchLinks.pageId(website.url)
        val documents = SearchDocuments.apps(catalogueApps, connectedApps, website.url) +
            visitedSites.map(::siteDocument).filter { it.id == page }.take(1)
        return UniversalSearchEngine.search(
            UniversalSearchQuery(page),
            documents.map(::IndexedSearchDocument),
            context
        )
    }

    fun hasWallet(address: ChainAddress): Boolean = wallets.any { wallet ->
        wallet.byChain[address.chain.name]
            ?.let { ChainAddress(address.chain, it.address) == address } == true
    }

    fun hasToken(address: ChainAddress): Boolean = tokens().any { tokenAddress(it) == address }

    fun supportsChain(chain: MBlockchain): Boolean = account.isChainSupported(chain.name)

    fun recentAndTrendingTokens(): RecentAndTrending {
        val network = account.network
        val stablecoins = getStablecoinTokenIds(network).sortedBy {
            MBlockchain.supportedChainIndexes[TokenStore.getToken(it)?.chain] ?: Int.MAX_VALUE
        }
        val trending = listOfNotNull(MYCOIN_TOKEN_ID.takeIf { network.isMainnet }) +
            MBlockchain.supportedChains.map { it.nativeTokenId } + stablecoins
        return RecentAndTrending(tokenRows(recentTokenIds), tokenRows(trending))
    }

    fun recentAndTrendingApps(): RecentAndTrending {
        val documents = SearchDocuments.apps(catalogueApps, connectedApps)
        val documentsById = documents.associateBy { it.id }
        val featuredIds = catalogueApps.filter { it.isFeatured }.map { SearchLinks.appId(it.url) }
        return RecentAndTrending(
            // The history has the latest visit first
            rows(visitedSites.mapNotNull { documentsById[SearchLinks.appId(it.url)] }),
            rows(featuredIds.mapNotNull(documentsById::get))
        )
    }

    fun recentAndTrendingFutures(): RecentAndTrending {
        val documentsById = futuresDocuments().associateBy { it.id }
        val trendingIds = FuturesSearch.trending(
            futures?.assets?.values.orEmpty(),
            SearchLayoutBuilder.MAX_SECTION_ROWS
        )
        return RecentAndTrending(
            rows(recentFuturesMarketIds.mapNotNull(documentsById::get)),
            rows(trendingIds.mapNotNull(documentsById::get))
        )
    }

    /** The catalogue keeps the configured tokens of the main and the test networks together */
    private val otherNetworkTokenIds: Set<String> by lazy {
        val otherCoinId =
            if (account.network.isMainnet) MYCOIN_TESTNET_TOKEN_ID else MYCOIN_TOKEN_ID
        getStablecoinTokenIds() - getStablecoinTokenIds(account.network) + otherCoinId
    }

    private fun tokens(): List<MToken> {
        val catalogue = TokenStore.tokens
        val swapTokens = TokenStore.swapAssets.orEmpty()
            .filterNot { catalogue.containsKey(it.tokenId) }
            .mapNotNull { TokenStore.getToken(it.tokenId) }
        return (catalogue.values + swapTokens)
            .filter { account.isChainSupported(it.chain) && it.tokenId !in otherNetworkTokenIds }
            .distinctBy { it.tokenId }
    }

    private fun tokenDocuments(tokens: List<MToken>): List<IndexedSearchDocument> {
        val assetsData = MAssetsAndActivityData(account.accountId)
        val trackedTokenIds = (assetsData.addedTokens + assetsData.visibleTokens).toSet()
        val stablecoinTokenIds = getStablecoinTokenIds(account.network)
        val usesLocalizedNames = WGlobalStorage.getUseLocalizedTokenNames()
        return tokens.map { token ->
            TokenSearchDocuments.document(
                token,
                TokenStore.swapAssetsMap?.get(token.tokenId),
                balances[token.tokenId] ?: BigInteger.ZERO,
                isTracked = token.tokenId in trackedTokenIds,
                stablecoinTokenIds,
                usesLocalizedNames
            )
        }
    }

    private fun tokenRows(tokenIds: List<String>): List<SearchRow> {
        val tokens = tokenIds.mapNotNull(TokenStore::getToken)
            .filter { account.isChainSupported(it.chain) }
        return rows(tokenDocuments(tokens).map { it.document })
    }

    private fun collectibleDocuments(): List<SearchDocument> {
        val visibleNfts = nfts.filterNot { NftStore.shouldHide(account.accountId, it) }
        return visibleNfts.map(SearchDocuments::collectible) +
            NftStore.getCollectionsFromNfts(visibleNfts).map(SearchDocuments::collection)
    }

    private fun futuresDocuments(): List<SearchDocument> {
        val futures = futures ?: return emptyList()
        return futures.assets.values.map {
            SearchDocuments.futuresMarket(account.accountId, it, it.id in futures.positions)
        }
    }

    private fun siteDocument(site: MExploreHistory.VisitedSite): SearchDocument {
        val catalogueApp = catalogueAppsById[SearchLinks.appId(site.url)]
        return SearchDocuments.site(
            site.copy(
                favicon = catalogueApp?.iconUrl?.takeIf { it.isNotEmpty() } ?: site.favicon
            ),
            name = catalogueApp?.name?.takeIf { it.isNotEmpty() } ?: SearchLinks.host(site.url)
        )
    }

    /** The addresses as the results spell them, which the query may do in another way */
    private fun addressSpellings(tokens: List<MToken>, addresses: List<ChainAddress>): Set<String> {
        if (addresses.isEmpty()) return emptySet()
        val known = wallets.flatMap { wallet ->
            wallet.byChain.mapNotNull { (chain, info) ->
                MBlockchain.valueOfOrNull(chain)?.let { ChainAddress(it, info.address) }
            }
        } + tokens.mapNotNull(::tokenAddress) +
            nfts.flatMap { nft ->
                listOfNotNull(nft.address, nft.collectionAddress)
                    .map { ChainAddress(nft.chain ?: MBlockchain.ton, it) }
            }
        return known.filter { it in addresses }.mapTo(HashSet()) { it.address } +
            addresses.map { it.address }
    }

    private fun tokenAddress(token: MToken): ChainAddress? {
        val chain = token.mBlockchain ?: return null
        return token.tokenAddress?.let { ChainAddress(chain, it) }
    }

    private fun rows(documents: List<SearchDocument>): List<SearchRow> = documents
        .distinctBy { it.id }
        .take(SearchLayoutBuilder.MAX_SECTION_ROWS)
        .map(SearchLayoutBuilder::row)
}

/** Reads what ranks the matches of one query beside themselves */
internal fun readRankingContext(origin: SearchSectionKind?): SearchRankingContext {
    val accountId = AccountStore.activeAccountId ?: return SearchRankingContext(origin)
    return SearchRankingContext(
        origin,
        SearchSelectionStore.selections(accountId).summaries(System.currentTimeMillis())
    )
}
