package io.mywallet.app_air.walletcore.models

import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.IApiToken

enum class SwapType {
    ON_CHAIN,
    CROSS_CHAIN_FROM_WALLET,
    CROSS_CHAIN_TO_WALLET;

    companion object {
        fun from(
            tokenToSend: IApiToken,
            tokenToReceive: IApiToken,
            walletAddressByChain: Map<String, String>
        ): SwapType = fromChains(tokenToSend.chain, tokenToReceive.chain, walletAddressByChain.keys)

        /**
         * Mirrors the SDK's `getSwapType`: the type follows from the chains of the two tokens and the chains the
         * wallet holds, so a swap's type is known before its tokens load
         */
        fun fromChains(
            sendChain: String?,
            receiveChain: String?,
            walletChains: Set<String>
        ): SwapType {
            val sendBlockchain = sendChain?.let { MBlockchain.valueOfOrNull(it) }
            if (sendBlockchain != null &&
                sendBlockchain == receiveChain?.let { MBlockchain.valueOfOrNull(it) } &&
                sendBlockchain.isOnchainSwapSupported
            ) {
                return ON_CHAIN
            }

            if (sendChain in walletChains) {
                return CROSS_CHAIN_FROM_WALLET
            }

            return CROSS_CHAIN_TO_WALLET
        }
    }
}
