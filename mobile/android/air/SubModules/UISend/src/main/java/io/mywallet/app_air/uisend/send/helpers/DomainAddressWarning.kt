package io.mywallet.app_air.uisend.send.helpers

import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain

/**
 * The warning that the recipient's [domain] has no address on [chain], so the transfer goes to its address of
 * [addressChain]. Returns `null` when the address belongs to the chain of the transfer.
 */
fun buildDomainAddressWarning(domain: String?, chain: MBlockchain, addressChain: String?): String? {
    val addressChainTitle = addressChain?.let { MBlockchain.valueOfOrNull(it) }?.displayName
        ?: return null

    return LocaleController.getStringWithKeyValues(
        "\$domain_other_chain_address_warning",
        listOf(
            "%domain%" to domain.orEmpty(),
            "%chain%" to chain.displayName,
            "%address_chain%" to addressChainTitle
        )
    )
}
