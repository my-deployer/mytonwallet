package io.mywallet.app_air.uifutures.viewControllers.futuresActivity

import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.moshi.MApiPerpsActivityHistory
import io.mywallet.app_air.walletcore.moshi.MApiPerpsAssetDescription
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFill
import io.mywallet.app_air.walletcore.moshi.MApiPerpsMarginTopUp
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The account's trades of one market, over all its positions, and the margin added to them: the market's pages of the
 * account's history, loaded from the newest and refreshed every 20 s while polled, with the account's whole history in
 * place of their copies, so a trade just made shows at once. [onUpdate] follows each page that comes.
 */
internal class FuturesMarketTrades(
    private val scope: CoroutineScope,
    private val onUpdate: () -> Unit
) {
    private var accountId: String? = null
    private var assetId: String? = null
    private var pages: List<MApiPerpsFill> = emptyList()
    private var cursor: String? = null
    private var margins: List<MApiPerpsMarginTopUp> = emptyList()
    private var marginCursor: String? = null
    private var newestJob: Job? = null
    private var moreJob: Job? = null
    private var pollJob: Job? = null

    /** The newest page of the market followed has come */
    var hasLoaded = false
        private set

    /** The market's description, which comes with the newest page */
    var description: MApiPerpsAssetDescription? = null
        private set

    /** Older pages of the market's trades or added margin to load */
    val hasMore: Boolean
        get() = cursor != null || marginCursor != null

    /** The trades alone, newest first, which the chart marks */
    fun trades(): List<MApiPerpsFill> {
        val assetId = assetId ?: return emptyList()
        val own = PerpsStore.fillsFor(accountId).orEmpty().filter { it.isInMarket(assetId) }
        val ownIds = own.mapTo(HashSet()) { it.identity }
        return (own + pages.filter { it.identity !in ownIds }).sortedByDescending { it.time }
    }

    /** The trades and the added margin, newest first, as Activity lists them */
    fun activities(): List<MApiPerpsFill> {
        val assetId = assetId ?: return emptyList()
        val added = PerpsStore.marginActivities(accountId, margins)
            .filter { it.isInMarket(assetId) }
        if (added.isEmpty()) return trades()
        return (trades() + added).sortedByDescending { it.time }
    }

    /**
     * Follows the trades of [accountId] in the market of [assetId], from scratch when either is another, and reads their
     * newest page unless one has come
     */
    fun follow(accountId: String?, assetId: String?) {
        if (accountId != this.accountId || assetId != this.assetId) {
            this.accountId = accountId
            this.assetId = assetId
            pages = emptyList()
            cursor = null
            margins = emptyList()
            marginCursor = null
            hasLoaded = false
            description = null
            newestJob?.cancel()
            newestJob = null
            moreJob?.cancel()
        }
        if (newestJob == null) loadPage(isNextPage = false)
    }

    /** Reads the newest page again */
    fun refresh() {
        if (newestJob?.isActive != true) loadPage(isNextPage = false)
    }

    fun loadMore() {
        if (moreJob?.isActive == true || newestJob?.isActive == true) return
        loadPage(isNextPage = true)
    }

    fun startPolling() {
        pollJob?.cancel()
        pollJob = scope.launch {
            while (true) {
                delay(REFRESH_INTERVAL_MS)
                refresh()
            }
        }
    }

    fun stopPolling() {
        pollJob?.cancel()
        pollJob = null
    }

    // The newest page replaces the loaded ones when it doesn't reach them, since a gap would stay between them
    private fun loadPage(isNextPage: Boolean) {
        val accountId = accountId ?: return
        val assetId = assetId ?: return
        // A wallet with no Futures address has no history to read
        if (PerpsStore.perpsAddress(AccountStore.accountById(accountId)) == null) return
        val pageCursor = if (isNextPage) cursor else null
        val pageMarginCursor = if (isNextPage) marginCursor else null
        if (isNextPage && pageCursor == null && pageMarginCursor == null) return
        // Once the trades end, the account's history pages the market's added margin on
        val isMarginPage = isNextPage && pageCursor == null
        val job = scope.launch {
            val page = try {
                if (isMarginPage) {
                    WalletCore.call(
                        ApiMethod.Perps.GetActivityHistory(
                            accountId,
                            marginCursor = pageMarginCursor,
                            marginAsset = assetId
                        )
                    )
                } else {
                    val detail = WalletCore.call(
                        ApiMethod.Perps.GetAssetDetail(
                            accountId,
                            assetId,
                            pageCursor,
                            pageMarginCursor
                        )
                    )
                    if (!isNextPage && accountId == this@FuturesMarketTrades.accountId &&
                        assetId == this@FuturesMarketTrades.assetId
                    ) {
                        description = detail.asset?.takeIf { it.description != null } ?: description
                    }
                    detail.history
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                if (!isNextPage && newestJob === coroutineContext[Job]) newestJob = null
                return@launch
            }
            if (accountId != this@FuturesMarketTrades.accountId) return@launch
            merge(page, isNextPage, isMarginPage)
            if (!isNextPage) hasLoaded = true
            onUpdate()
        }
        if (isNextPage) moreJob = job else newestJob = job
    }

    // A page tells the latest state of the added margin it holds
    private fun merge(page: MApiPerpsActivityHistory, isNextPage: Boolean, isMarginPage: Boolean) {
        val pageMargins = page.marginTopUps
        // A page of added margin alone carries the account's newest trades, not the market's
        if (!isMarginPage) {
            val loadedIds = pages.mapTo(HashSet()) { it.identity }
            if (!isNextPage && page.fills.none { it.identity in loadedIds }) {
                moreJob?.cancel()
                pages = page.fills
                cursor = page.nextCursor
                margins = pageMargins.orEmpty()
                marginCursor = page.nextMarginTopUpCursor
                return
            }
            pages = (page.fills + pages).distinctBy { it.identity }
            if (isNextPage) cursor = page.nextCursor?.takeIf { it != cursor }
        }
        margins = (pageMargins.orEmpty() + margins).distinctBy { it.activityId }
        if (isNextPage && pageMargins != null) {
            marginCursor = page.nextMarginTopUpCursor?.takeIf { it != marginCursor }
        }
    }

    private companion object {
        // As on Classic
        const val REFRESH_INTERVAL_MS = 20_000L
    }
}
