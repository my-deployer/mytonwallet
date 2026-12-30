package io.mywallet.app_air.uibrowser.search

import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

private const val TON_ADDRESS = "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs"

class SearchAddressTest {
    private val savedWallet = ChainAddress(MBlockchain.ton, TON_ADDRESS)

    private fun parse(text: String, network: MBlockchainNetwork) =
        SearchAddress.parse(text, network, listOf(MBlockchain.ton, MBlockchain.ethereum))

    @Test
    fun `a TON address of the masterchain names one wallet too`() {
        assertEquals(
            ChainAddress(MBlockchain.ton, "Ef8zMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM0vF"),
            ChainAddress(MBlockchain.ton, "Uf8zMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMxYA")
        )
    }

    @Test
    fun `every spelling of an address names one wallet`() {
        val raw = "0:b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe"
        val spellings = listOf(
            "UQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_p0p",
            raw,
            raw.uppercase(),
            "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id/sDs",
            "kQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_ntm"
        )
        spellings.forEach { assertEquals(savedWallet, ChainAddress(MBlockchain.ton, it)) }

        val evm = "0x52908400098527886E0F7030069857D2E4169EE7"
        assertEquals(
            ChainAddress(MBlockchain.ethereum, evm),
            ChainAddress(MBlockchain.ethereum, evm.lowercase())
        )
        assertEquals(
            ChainAddress(MBlockchain.ethereum, evm).walletId,
            ChainAddress(MBlockchain.base, evm.lowercase()).walletId
        )

        val cash = "qrny4xkwvwvsxertkd2nue70wmc5s98kru7m2q7vk6"
        assertEquals(
            ChainAddress(MBlockchain.bitcoincash, cash),
            ChainAddress(MBlockchain.bitcoincash, "bitcoincash:$cash".uppercase())
        )
    }

    @Test
    fun `a TON address finds its wallet in any spelling and is asked about in the usual one`() {
        val usual = "UQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_p0p"
        val spellings = mapOf(
            "0:b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe" to usual,
            "0:B113A994B5024A16719F69139328EB759596C38A25F59028B146FECDC3621DFE" to usual,
            "UQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id/p0p" to usual,
            TON_ADDRESS to TON_ADDRESS
        )
        for (network in MBlockchainNetwork.entries) {
            for ((spelling, asked) in spellings) {
                val address = parse(" $spelling ", network)
                assertEquals(asked, address?.text)
                assertEquals(listOf(savedWallet), address?.addresses)
            }
        }
    }

    @Test
    fun `an address of the TON test network leads nowhere on the main one`() {
        listOf(
            "kQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_ntm",
            "0QCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_iaj"
        ).forEach {
            val main = parse(it, MBlockchainNetwork.MAINNET)
            assertEquals(false, main?.isDomain)
            assertEquals(emptyList<ChainAddress>(), main?.addresses)

            val test = parse(it, MBlockchainNetwork.TESTNET)
            assertEquals(it, test?.text)
            assertEquals(listOf(savedWallet), test?.addresses)
        }
    }

    @Test
    fun `a Bitcoin Cash address leads somewhere only on the network of its prefix`() {
        val payload = "qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a"
        val saved = ChainAddress(MBlockchain.bitcoincash, payload)
        fun addresses(text: String, network: MBlockchainNetwork) =
            SearchAddress.parse(text, network, listOf(MBlockchain.bitcoincash))?.addresses

        val main = MBlockchainNetwork.MAINNET
        val test = MBlockchainNetwork.TESTNET
        for (spelling in listOf(payload, payload.uppercase())) {
            assertEquals(listOf(saved), addresses(spelling, main))
            assertEquals(listOf(saved), addresses("bitcoincash:$spelling", main))
            assertEquals(emptyList<ChainAddress>(), addresses("bchtest:$spelling", main))
            assertEquals(listOf(saved), addresses("bchtest:$spelling", test))
            assertEquals(emptyList<ChainAddress>(), addresses("bitcoincash:$spelling", test))
        }
        assertEquals(listOf(saved), addresses("BITCOINCASH:${payload.uppercase()}", main))
        assertEquals(emptyList<ChainAddress>(), addresses("BCHTEST:${payload.uppercase()}", main))
    }

    @Test
    fun `a TON address with a typo leads nowhere`() {
        listOf(
            // The checksum
            "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDt",
            "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDS",
            // The flags and the workchain, with the checksum of their own
            "IQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_jVn",
            "EQWxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_loC"
        ).forEach {
            assertEquals(
                emptyList<ChainAddress>(),
                parse(it, MBlockchainNetwork.MAINNET)?.addresses
            )
            assertNotEquals(it, savedWallet, ChainAddress(MBlockchain.ton, it))
        }
    }

    @Test
    fun `a domain is looked up in any case, and other text is no address`() {
        val domain = parse("Alice.TON", MBlockchainNetwork.MAINNET)
        assertEquals("alice.ton", domain?.text)
        assertEquals(true, domain?.isDomain)
        assertEquals(emptyList<ChainAddress>(), domain?.addresses)

        listOf("btc", "x.io/a+b", "0:12").forEach {
            assertNull(it, parse(it, MBlockchainNetwork.MAINNET))
        }
    }

    @Test
    fun `an ENS domain is looked up on Ethereum alone, and an EVM address on every EVM chain`() {
        val chains = listOf(MBlockchain.ton, MBlockchain.ethereum, MBlockchain.base)
        fun parse(text: String) = SearchAddress.parse(text, MBlockchainNetwork.MAINNET, chains)

        assertEquals("vitalik.eth", parse("Vitalik.ETH")?.text)
        assertEquals(listOf(MBlockchain.ethereum), parse("Vitalik.ETH")?.chains)
        assertEquals(
            listOf(MBlockchain.ethereum, MBlockchain.base),
            parse("0x52908400098527886E0F7030069857D2E4169EE7")?.chains
        )
    }

    @Test
    fun `addresses that differ by case stay apart where the case matters`() {
        val address = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"
        assertNotEquals(
            ChainAddress(MBlockchain.tron, address),
            ChainAddress(MBlockchain.tron, address.lowercase())
        )
    }
}
