package io.mywallet.app_air.uibrowser.search

import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.models.blockchain.TonAddress

/** A query that is a whole wallet address or a bare wallet domain */
internal class SearchAddress private constructor(
    /** An address is spelled as the chains accept it */
    val text: String,
    /** The chains where it can lead somewhere, none for a wrong address and for one of another network */
    val chains: List<MBlockchain>,
    val isDomain: Boolean
) {
    /** Empty for a domain, which has to be looked up */
    val addresses: List<ChainAddress>
        get() = if (isDomain) emptyList() else chains.map { ChainAddress(it, text) }

    companion object {
        fun parse(
            query: String,
            network: MBlockchainNetwork,
            supportedChains: List<MBlockchain> = MBlockchain.supportedChains
        ): SearchAddress? {
            val trimmed = query.trim()
            val text = TonAddress.parse(trimmed)?.friendly ?: trimmed
            val addressChains = supportedChains.filter { it.isValidAddress(text) }
            if (addressChains.isNotEmpty()) {
                return SearchAddress(
                    text,
                    addressChains.filter { it.isAddressOfNetwork(text, network) },
                    isDomain = false
                )
            }

            val domain = text.lowercase()
            // The chains of one naming service share its domains, so the first of them is enough to find the wallet
            val domainChain = supportedChains.firstOrNull { it.isValidDNS(domain) } ?: return null
            return SearchAddress(domain, listOf(domainChain), isDomain = true)
        }
    }
}

/** An address of a chain, equal in every spelling, such as an EVM address in another case */
internal class ChainAddress(val chain: MBlockchain, val address: String) {
    private val key: String by lazy(LazyThreadSafetyMode.NONE) { chain.addressKey(address) }

    /** One wallet has the same address in every EVM chain */
    val walletId: String
        get() = if (MBlockchain.isEvmChain(chain.name)) "evm:$key" else "${chain.name}:$key"

    override fun equals(other: Any?): Boolean =
        other is ChainAddress && other.chain == chain && other.key == key

    override fun hashCode(): Int = 31 * chain.hashCode() + key.hashCode()
}
