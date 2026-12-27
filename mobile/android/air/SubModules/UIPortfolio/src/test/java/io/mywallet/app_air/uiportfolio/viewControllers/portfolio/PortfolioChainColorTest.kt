package io.mywallet.app_air.uiportfolio.viewControllers.portfolio

import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import org.junit.Assert.assertEquals
import org.junit.Test

class PortfolioChainColorTest {

    @Test
    fun bitcoinIsDrawnInBitcoinOrangeInByChain() {
        assertEquals(
            Integer.toHexString(BITCOIN_ORANGE),
            Integer.toHexString(PortfolioVM.barrelChainColor(MBlockchain.bitcoin))
        )
    }

    @Test
    fun everySupportedChainHasAByChainColorOfItsOwn() {
        val chainsSharingAColor = MBlockchain.entries
            .filter { it.isSupported }
            .groupBy { Integer.toHexString(PortfolioVM.barrelChainColor(it)) }
            .filterValues { it.size > 1 }
            .mapValues { (_, chains) -> chains.map { it.name } }

        assertEquals(emptyMap<String, List<String>>(), chainsSharingAColor)
    }

    private companion object {
        const val BITCOIN_ORANGE = 0xFFF7931A.toInt()
    }
}
