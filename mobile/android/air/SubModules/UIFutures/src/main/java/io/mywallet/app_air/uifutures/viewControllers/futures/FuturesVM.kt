package io.mywallet.app_air.uifutures.viewControllers.futures

import io.mywallet.app_air.uifutures.viewControllers.futures.cells.forActivityCard
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.FuturesOnboarding
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.FuturesWalletRestriction
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesActivityEntry
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesOperationActivity
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.PerpsRegionAccess
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsMarketSection
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSnapshot
import io.mywallet.app_air.walletcore.moshi.PERPS_LAYOUT_ROWS
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.OperationsStore
import io.mywallet.app_air.walletcore.stores.PerpsDemo
import io.mywallet.app_air.walletcore.stores.PerpsStore
import java.lang.ref.WeakReference

class FuturesVM(delegate: Delegate) : WalletCore.EventObserver {
    interface Delegate {
        fun futuresUpdated()

        /** Only [markets] and [marketGroups] changed, with streamed prices. */
        fun marketPricesUpdated() = futuresUpdated()
    }

    private val delegate = WeakReference(delegate)
    private var observingWalletCore = false

    var snapshot: MApiPerpsSnapshot? = null
        private set

    var positions: List<MApiPerpsNativePosition> = emptyList()
        private set

    /**
     * The latest trades, with the orders and withdrawals that run as long operations or stopped among them by time, as
     * many as the card shows
     */
    var activities: List<FuturesActivityEntry> = emptyList()
        private set

    var isLoading = false
        private set

    /** Why positions could not be loaded. */
    var positionsStatus: String? = null
        private set

    internal var walletRestriction: FuturesWalletRestriction? = null
        private set

    var isPositionsStatusRetryable = false
        private set

    /** Not refreshed since this account was shown, or kept after failed reads as [savedAt] says. */
    var isStale = false
        private set

    /** When the positions shown were saved, while reads have failed to update them for a minute. */
    var savedAt: Long? = null
        private set

    /** A Retry of the reads is running. */
    var isRetrying = false
        private set

    var isLoadingActivities = false
        private set

    private var shownAccountId: String? = null
    private var hasFreshSnapshot = false

    /** More activities than the card shows; it ends with Show All. */
    var hasMoreActivities = false
        private set

    /** Default-book markets, the most traded first. */
    var markets: List<MApiPerpsListedAsset> = emptyList()
        private set

    var showsOnboarding = false
        private set

    /** What the user's region leaves, when it limits an account that could otherwise trade. */
    var regionAccess: PerpsRegionAccess? = null
        private set

    /** Backend Futures sections, or all [markets] in one group when the backend has none. */
    var marketGroups: List<MApiPerpsMarketSection> = emptyList()
        private set

    fun start() {
        if (observingWalletCore) return
        observingWalletCore = true
        WalletCore.registerObserver(this)
        rebuild()
        refresh()
    }

    fun stop() {
        if (!observingWalletCore) return
        observingWalletCore = false
        WalletCore.unregisterObserver(this)
        isShown = false
    }

    /** While shown, markets follow the SDK's catalogue refreshes. */
    var isShown = false
        set(value) {
            field = value
            if (value) PerpsStore.watch(this) else PerpsStore.unwatch(this)
        }

    fun refresh() {
        if (!observingWalletCore) return
        PerpsStore.refresh()
    }

    fun retry() {
        if (isRetrying) return
        // The demo's saved state goes at once, whether or not the read that follows gets through
        PerpsDemo.isDataOutdatedForced = false
        isRetrying = true
        PerpsStore.loadSnapshot(force = true)
        delegate.get()?.futuresUpdated()
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            // Each read ends with this event, whether it succeeds or fails
            WalletEvent.PerpsUpdated -> {
                isRetrying = false
                rebuild()
            }

            WalletEvent.PerpsPricesUpdated -> {
                readMarkets()
                val updated = PerpsStore.displayedPositions(shownAccountId)
                if (positions != updated) {
                    positions = updated
                    delegate.get()?.futuresUpdated()
                } else {
                    delegate.get()?.marketPricesUpdated()
                }
            }

            is WalletEvent.AccountChanged,
            WalletEvent.OperationsUpdated,
            WalletEvent.FuturesAvailabilityChanged,
            WalletEvent.FuturesActivitiesLimitChanged,
            WalletEvent.BaseCurrencyChanged -> rebuild()

            WalletEvent.PerpsAssetsUpdated -> if (isShown) PerpsStore.onAssetsUpdated()

            WalletEvent.SideGuttersChanged -> delegate.get()?.futuresUpdated()

            else -> {}
        }
    }

    private fun rebuild() {
        val accountId = AccountStore.activeAccountId
        // Futures orders that move funds show as operations
        accountId?.let(OperationsStore::load)
        isLoading = PerpsStore.isLoadingPositions(accountId)
        val fills = PerpsStore.activitiesFor(accountId).orEmpty()
        // The card's limit counts the orders too, as on iOS
        val (shownActivities, hasMoreShown) =
            FuturesActivityEntry.merge(FuturesOperationActivity.make(accountId), fills)
                .forActivityCard(WGlobalStorage.getFuturesActivitiesTopLimit(accountId.orEmpty()))
        hasMoreActivities = hasMoreShown || PerpsStore.hasMoreFills(accountId)
        snapshot = PerpsStore.snapshotFor(accountId)
        val account = AccountStore.activeAccount
        walletRestriction = FuturesWalletRestriction.forAccount(account)
        val unsupportedKey = "PerpsUnsupportedAccount".takeIf { account?.isMainnet == false }
        val errorKey = PerpsStore.snapshotError(accountId)?.takeIf { snapshot == null }
        positionsStatus = (unsupportedKey ?: errorKey)?.let(LocaleController::getString)
        isPositionsStatusRetryable = unsupportedKey == null && errorKey != null
        if (accountId != shownAccountId) {
            shownAccountId = accountId
            hasFreshSnapshot = false
        }
        val isSnapshotStale = PerpsStore.isSnapshotStale(accountId)
        if (snapshot != null && !isSnapshotStale) hasFreshSnapshot = true
        // Positions that reads have failed to update for a minute stay faded under a row that says
        // when they were saved
        savedAt = snapshot?.timestamp?.takeIf {
            it > 0 && (
                PerpsDemo.isDataOutdatedForced ||
                    (isSnapshotStale && PerpsStore.snapshotError(accountId) != null)
                )
        }
        isStale = (isSnapshotStale && !hasFreshSnapshot) || savedAt != null
        regionAccess = ConfigStore.perpsRegionAccess.takeIf {
            it != PerpsRegionAccess.AVAILABLE && walletRestriction == null && unsupportedKey == null
        }
        // The onboarding invites a first trade, which the region doesn't allow
        showsOnboarding =
            walletRestriction == null && unsupportedKey == null && accountId != null &&
            regionAccess == null &&
            PerpsStore.isNewToFutures(accountId) &&
            FuturesOnboarding.BANNER_ID !in WGlobalStorage.getDismissedHomeBannerIds(accountId)
        positions = PerpsStore.displayedPositions(accountId)
        activities = shownActivities
        isLoadingActivities = fills.isEmpty() && PerpsStore.isLoadingFills(accountId)
        readMarkets()
        delegate.get()?.futuresUpdated()
    }

    private fun readMarkets() {
        markets = PerpsStore.assetsById.values
            .filter { it.dex.isEmpty() && it.isDelisted != true }
            .sortedByDescending { it.volume24h }
        val groups = PerpsStore.marketSections?.mapNotNull { section ->
            val sectionMarkets = section.assets
                .filter { it.isDelisted != true }
                .takeIf { it.isNotEmpty() }
                ?: return@mapNotNull null
            section.copy(assets = sectionMarkets)
        } ?: listOf(
            MApiPerpsMarketSection(
                id = ALL_MARKETS_GROUP_ID,
                title = LocaleController.getString("Futures Market"),
                layout = PERPS_LAYOUT_ROWS,
                mobileLimit = VISIBLE_MARKETS,
                assets = markets
            )
        ).filter { it.assets.isNotEmpty() }
        marketGroups = groups
    }

    fun dismissOnboarding() {
        val accountId = AccountStore.activeAccountId ?: return
        WGlobalStorage.dismissHomeBanner(accountId, FuturesOnboarding.BANNER_ID)
        rebuild()
    }

    companion object {
        const val ALL_MARKETS_GROUP_ID = "app:allMarkets"

        private const val VISIBLE_MARKETS = 10
    }
}
