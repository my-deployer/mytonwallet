package io.mywallet.app_air.walletcore.models.blockchain

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ChainDomainTest {

    @Test
    fun evmChainsAcceptEnsDomainsOnly() {
        for (config in listOf(EthereumConfig, BaseConfig, ArbitrumConfig)) {
            for (domain in ENS_DOMAINS) {
                assertTrue(domain, config.isValidDNS(domain))
            }
            for (text in listOf("wallet.ton", "wallet.t.me") + OTHER_TEXTS) {
                assertFalse(text, config.isValidDNS(text))
            }
        }
    }

    @Test
    fun otherChainsDoNotAcceptEnsDomains() {
        for (config in listOf(TonConfig, TronConfig, SolanaConfig, BitcoinConfig)) {
            for (domain in ENS_DOMAINS) {
                assertFalse(domain, config.isValidDNS(domain))
            }
        }
    }

    @Test
    fun tonIgnoresTheCaseOfANameButNotOfItsZone() {
        for (domain in TON_DOMAINS) {
            assertTrue(domain, TonConfig.isValidDNS(domain))
        }
        for (text in listOf("wallet.TON", "wallet.gram", "abc.ton", "wallet")) {
            assertFalse(text, TonConfig.isValidDNS(text))
        }
    }

    private companion object {
        val ENS_DOMAINS = listOf(
            "vitalik.eth",
            "Vitalik.ETH",
            "jesse.base.eth",
            "_dnslink.vitalik.eth",
            "🦇🔊.eth",
            "кошелёк.eth"
        )
        val TON_DOMAINS = listOf(
            "wallet.ton",
            "WALLET.ton",
            "a-b.grm",
            "boss777.ton.vip",
            "a_bc.t.me"
        )
        val OTHER_TEXTS = listOf(
            "eth",
            ".eth",
            "vitalik",
            "vitalik..eth",
            "vitalik.eth.ton",
            "my wallet.eth",
            "https://vitalik.eth",
            "user@vitalik.eth"
        )
    }
}
