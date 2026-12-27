package io.mywallet.app_air.walletcore.moshi.api

import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.MoshiBuilder
import org.junit.Assert.assertEquals
import org.junit.Test

class FetchNftByAddressMethodTest {
    // The SDK takes `fetchNftByAddress(chain, network, nftAddress)` and finds nothing without the chain
    @Test
    fun passesChainNetworkAndAddressInTheOrderOfTheSdk() {
        val method = ApiMethod.Nft.FetchNftByAddress(
            chain = MBlockchain.ton,
            network = MBlockchainNetwork.MAINNET,
            nftAddress = "EQAddress",
            moshi = MoshiBuilder.build()
        )

        assertEquals("fetchNftByAddress", method.name)
        assertEquals("""["ton","mainnet","EQAddress"]""", method.arguments)
    }
}
