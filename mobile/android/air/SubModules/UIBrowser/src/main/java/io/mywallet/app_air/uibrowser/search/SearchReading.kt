package io.mywallet.app_air.uibrowser.search

import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain

/** What a typed text asks for, with the address or the domain when it is one */
internal class SearchReading private constructor(
    val intent: SearchIntent,
    val address: SearchAddress? = null
) {
    companion object {
        /** The secret is looked for first and in the text as it was typed, so nothing else reads a text with one */
        suspend fun read(
            text: String,
            network: MBlockchainNetwork?,
            hasSecret: suspend (text: String) -> Boolean,
            isAppLink: (text: String) -> Boolean,
            supportedChains: List<MBlockchain> = MBlockchain.supportedChains
        ): SearchReading {
            if (hasSecret(text)) return SearchReading(SearchIntent.Secret)
            if (isAppLink(text)) return SearchReading(SearchIntent.AppLink(text))
            SearchWebIntent.website(text, supportedChains)
                ?.let { return SearchReading(SearchIntent.Page(it)) }
            val address = network?.let { SearchAddress.parse(text, it, supportedChains) }
                ?: return SearchReading(SearchIntent.Words)
            return SearchReading(SearchIntent.Address(isPending = true), address)
        }
    }
}
