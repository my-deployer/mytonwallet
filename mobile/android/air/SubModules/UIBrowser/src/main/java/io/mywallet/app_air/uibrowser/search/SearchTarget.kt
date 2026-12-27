package io.mywallet.app_air.uibrowser.search

import io.mywallet.app_air.uiagent.search.AgentThreadSearchResult
import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.MCollectionTabToShow
import io.mywallet.app_air.walletcore.models.MExploreHistory
import io.mywallet.app_air.walletcore.models.MTokenBalance
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiNft
import io.mywallet.app_air.walletcore.moshi.IDapp

internal sealed interface SearchTarget {
    /** Whether opening it counts as a search selection, which the ways to send the query elsewhere are not */
    val isRemembered: Boolean
        get() = this !is Website && this !is Deeplink && this !is AskAgent

    /**
     * The saved text that opening it sends out of the app, which may hold a secret since an older version. A typed text
     * has results only once it is known to hold none.
     */
    val savedText: String?
        get() = when (this) {
            is Dapp -> dapp.url.takeIf { page == null }
            is Site -> site.url
            is RecentSearch -> search.title
            else -> null
        }

    /** One of the user's wallets, with the address its row shows */
    data class OwnWallet(val account: MAccount, val address: String?) : SearchTarget

    /** Somebody's wallet found by its typed address or domain, in every chain that has it */
    data class ExternalWallet(
        val network: MBlockchainNetwork,
        val addressByChain: Map<MBlockchain, String>,
        val name: String?,
        val domain: String?
    ) : SearchTarget {
        val chain: MBlockchain get() = addressByChain.keys.first()
        val address: String get() = addressByChain.values.first()
    }

    data class Token(val tokenBalance: MTokenBalance) : SearchTarget
    data class FuturesMarket(val accountId: String, val assetId: String) : SearchTarget
    data class Collectible(val nft: ApiNft) : SearchTarget
    data class Collection(val collection: MCollectionTabToShow) : SearchTarget

    /** An app, opened at [page] when the query names one */
    data class Dapp(val dapp: IDapp, val page: String? = null) : SearchTarget
    data class Site(val site: MExploreHistory.VisitedSite) : SearchTarget
    data class RecentSearch(val search: MExploreHistory.HistoryItem) : SearchTarget
    data class Chat(val chat: AgentThreadSearchResult) : SearchTarget
    data class App(val entry: AppSearchEntry) : SearchTarget

    /** A result of the addon's own kind, which its rows know how to show and open */
    data class AddonMatch(val match: Any) : SearchTarget
    data class Website(val website: SearchWebsite) : SearchTarget
    data class Deeplink(val link: String) : SearchTarget
    data object AskAgent : SearchTarget
}
