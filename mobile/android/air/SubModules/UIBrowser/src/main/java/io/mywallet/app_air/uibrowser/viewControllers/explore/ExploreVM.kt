package io.mywallet.app_air.uibrowser.viewControllers.explore

import android.os.Handler
import android.os.Looper
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.api.loadExploreSites
import io.mywallet.app_air.walletcore.models.MExploreCategory
import io.mywallet.app_air.walletcore.models.MExploreSite
import io.mywallet.app_air.walletcore.moshi.ApiDapp
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.DappsStore
import java.lang.ref.WeakReference

class ExploreVM(
    delegate: Delegate,
    private val featuredCardProvider: ExploreFeaturedCardProvider? = null
) : WalletCore.EventObserver {
    interface Delegate {
        fun updateEmptyView()
        fun sitesUpdated()
        fun accountChanged()
    }

    private val delegate: WeakReference<Delegate> = WeakReference(delegate)

    private var waitingForNetwork = false

    internal var connectedSites: Array<ApiDapp>? =
        DappsStore.dApps[AccountStore.activeAccountId]?.toTypedArray()
    var allSites: List<MExploreSite>? = null
        private set
    private var allExploreCategories: List<MExploreCategory>? = null

    internal var showingExploreCategories: List<MExploreCategory>? = null
    private var showingTrendingSites = listOf<MExploreSite>()
    private var featuredCard: ExploreFeaturedCard? = null
    internal val featuredItems: List<ExploreFeaturedItem>
        get() = listOfNotNull(featuredCard?.let(ExploreFeaturedItem::Card)) +
            showingTrendingSites.map(ExploreFeaturedItem::Site)

    fun delegateIsReady() {
        WalletCore.registerObserver(this)
        if (!WalletCore.isConnected()) {
            waitingForNetwork = true
        }
        featuredCardProvider?.start()
        refresh()
    }

    fun onDestroy() {
        WalletCore.unregisterObserver(this)
    }

    private fun refresh() {
        WalletCore.loadExploreSites { categories, sites, error ->
            if (error != null) {
                if (!waitingForNetwork) {
                    Handler(Looper.getMainLooper()).postDelayed({
                        refresh()
                    }, 3000)
                }
            } else {
                updateSites(categories, sites)
            }
        }
    }

    internal fun updateSites(categories: List<MExploreCategory>?, sites: List<MExploreSite>?) {
        this.allSites = sites
        allExploreCategories = categories
        filterAndShowSites()
    }

    private fun filterAndShowSites() {
        showingExploreCategories = allExploreCategories?.filter {
            it.sites.any { it.canBeShown }
        }
        showingTrendingSites =
            allSites?.filter { it.isFeatured && it.canBeShown } ?: emptyList()
        featuredCard = featuredCardProvider?.getCard()
        delegate.get()?.updateEmptyView()
        delegate.get()?.sitesUpdated()
    }

    private fun updateFeaturedCard() {
        val card = featuredCardProvider?.getCard()
        if (card == featuredCard) return
        featuredCard = card
        delegate.get()?.updateEmptyView()
        delegate.get()?.sitesUpdated()
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            WalletEvent.NetworkConnected -> {
                refresh()
            }

            WalletEvent.NetworkDisconnected -> {
                waitingForNetwork = true
            }

            WalletEvent.DappsCountUpdated -> {
                connectedSites = DappsStore.dApps[AccountStore.activeAccountId]?.toTypedArray()
                delegate.get()?.updateEmptyView()
                delegate.get()?.sitesUpdated()
            }

            // The config decides which sites show, so the lists are filtered again
            WalletEvent.ConfigReceived -> filterAndShowSites()

            is WalletEvent.AccountChangedInApp -> delegate.get()?.accountChanged()

            is WalletEvent.AccountChanged, is WalletEvent.ByChainUpdated -> updateFeaturedCard()

            else -> Unit
        }
    }
}
