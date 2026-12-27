package io.mywallet.app_air.uibrowser.viewControllers.search

import io.mywallet.app_air.uibrowser.search.ChainAddress
import io.mywallet.app_air.uibrowser.search.SearchAddress
import io.mywallet.app_air.uibrowser.search.SearchSectionKind
import io.mywallet.app_air.uibrowser.search.SearchTarget
import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain

internal sealed interface SearchCheck {
    data object Pending : SearchCheck

    /** It failed, timed out or could not resolve the domain, so it can be retried */
    data object Failed : SearchCheck

    /** The address means nothing to the chain */
    data object Missing : SearchCheck
    data class Found(val address: ChainAddress, val name: String? = null) : SearchCheck
}

/** The checks of the typed address or domain: as a wallet in each chain that accepts it, and as a token's contract */
internal class SearchChecks(val network: MBlockchainNetwork, val address: SearchAddress) {
    val wallets = LinkedHashMap<MBlockchain, SearchCheck>()
    val tokens = LinkedHashMap<ChainAddress, SearchCheck>()

    val isPending: Boolean get() = SearchCheck.Pending in wallets.values + tokens.values

    val loadingSections: Set<SearchSectionKind>
        get() = sections(SearchCheck.Pending) - SearchSectionKind.WALLETS

    val failedSections: Set<SearchSectionKind> get() = sections(SearchCheck.Failed)

    val foundAddresses: List<ChainAddress>
        get() = wallets.values.filterIsInstance<SearchCheck.Found>().map { it.address }

    val failedTokens: Set<ChainAddress>
        get() = tokens.filterValues { it == SearchCheck.Failed }.keys.toSet()

    /**
     * The chains to look for the wallet in: all of a domain, and those of an address where the user has not saved it.
     * One saved in an EVM chain is known in all of them.
     */
    fun unsavedWalletChains(isOwn: (ChainAddress) -> Boolean): List<MBlockchain> {
        if (address.isDomain) return address.chains
        val ownWalletIds = address.addresses.filter(isOwn).mapTo(HashSet()) { it.walletId }
        return address.addresses.filterNot { it.walletId in ownWalletIds }.map { it.chain }
    }

    /** The found wallets except the user's own. One address found in several EVM chains is one wallet. */
    fun externalWallets(isOwn: (ChainAddress) -> Boolean): List<SearchTarget.ExternalWallet> =
        wallets.values.filterIsInstance<SearchCheck.Found>()
            .groupBy { it.address.walletId }
            .values
            .filter { found -> found.none { isOwn(it.address) } }
            .map { found ->
                SearchTarget.ExternalWallet(
                    network,
                    found.associate { it.address.chain to it.address.address },
                    name = found.firstNotNullOfOrNull { it.name },
                    domain = address.text.takeIf { address.isDomain }
                )
            }

    // The best match's place stands for a pending wallet
    private fun sections(state: SearchCheck): Set<SearchSectionKind> = setOfNotNull(
        SearchSectionKind.WALLETS.takeIf { state in wallets.values },
        SearchSectionKind.TOKENS.takeIf { state in tokens.values }
    )
}
