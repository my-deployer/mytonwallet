package io.mywallet.app_air.uibrowser.viewControllers.search

import io.mywallet.app_air.uibrowser.search.ChainAddress
import io.mywallet.app_air.uibrowser.search.SearchAddress
import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SearchChecksTest {
    private val cash = ChainAddress(
        MBlockchain.bitcoincash,
        "qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a"
    )

    private fun checks(text: String, vararg chains: MBlockchain): SearchChecks {
        val network = MBlockchainNetwork.MAINNET
        return SearchChecks(network, SearchAddress.parse(text, network, chains.toList())!!)
    }

    @Test
    fun `a saved wallet found by another spelling of its address is no external one`() {
        val legacy = "1BpEi6DfDAUFd7GtittLSdBeYJvcoaVggu"
        val bitcoin = ChainAddress(MBlockchain.bitcoin, legacy)
        val checks = checks(legacy, MBlockchain.bitcoin, MBlockchain.bitcoincash)
        assertTrue(checks.address.addresses.none { it == cash })

        // The SDK answers with the address as the wallet keeps it
        checks.wallets[MBlockchain.bitcoincash] = SearchCheck.Found(cash)
        checks.wallets[MBlockchain.bitcoin] = SearchCheck.Found(bitcoin)

        assertTrue(cash in checks.foundAddresses)
        // The same text is an address of Bitcoin too, which nobody has saved
        assertEquals(
            listOf(mapOf(MBlockchain.bitcoin to legacy)),
            checks.externalWallets { it == cash }.map { it.addressByChain }
        )
    }

    @Test
    fun `an address saved in one chain is still an external wallet of another`() {
        val legacy = "1BpEi6DfDAUFd7GtittLSdBeYJvcoaVggu"
        val bitcoin = ChainAddress(MBlockchain.bitcoin, legacy)
        val checks = checks(legacy, MBlockchain.bitcoin, MBlockchain.bitcoincash)
        assertEquals(
            listOf(MBlockchain.bitcoincash),
            checks.unsavedWalletChains { it == bitcoin }
        )

        checks.wallets[MBlockchain.bitcoincash] = SearchCheck.Pending
        assertTrue(checks.isPending)

        checks.wallets[MBlockchain.bitcoincash] = SearchCheck.Found(cash)
        assertFalse(checks.isPending)
        assertEquals(
            listOf(mapOf(MBlockchain.bitcoincash to cash.address)),
            checks.externalWallets { it == bitcoin }.map { it.addressByChain }
        )
    }

    @Test
    fun `an EVM address saved in one chain is not looked for in the others`() {
        val address = "0x52908400098527886E0F7030069857D2E4169EE7"
        val saved = ChainAddress(MBlockchain.ethereum, address.lowercase())
        val checks = checks(address, MBlockchain.ethereum, MBlockchain.base)

        assertEquals(emptyList<MBlockchain>(), checks.unsavedWalletChains { it == saved })
        assertEquals(
            listOf(MBlockchain.ethereum, MBlockchain.base),
            checks.unsavedWalletChains { false }
        )
    }

    @Test
    fun `a domain is looked up in all its chains`() {
        val checks = checks("alice.ton", MBlockchain.ton)
        assertEquals(listOf(MBlockchain.ton), checks.unsavedWalletChains { true })
    }

    @Test
    fun `one address of several EVM chains is one external wallet`() {
        val address = "0x52908400098527886E0F7030069857D2E4169EE7"
        val chains = listOf(MBlockchain.ethereum, MBlockchain.base)
        val checks = checks(address, *chains.toTypedArray())
        chains.forEach { checks.wallets[it] = SearchCheck.Found(ChainAddress(it, address)) }

        assertEquals(
            listOf(chains.associateWith { address }),
            checks.externalWallets { false }.map { it.addressByChain }
        )
        assertTrue(checks.externalWallets { it.chain == MBlockchain.base }.isEmpty())
    }
}
