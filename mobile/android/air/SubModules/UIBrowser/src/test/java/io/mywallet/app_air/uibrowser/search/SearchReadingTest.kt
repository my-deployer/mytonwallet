package io.mywallet.app_air.uibrowser.search

import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val PRIVATE_KEY = "b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe"

class SearchReadingTest {
    private val checkedForSecret = mutableListOf<String>()
    private val checkedForLink = mutableListOf<String>()

    private fun read(text: String, hasSecret: Boolean) = runBlocking {
        SearchReading.read(
            text,
            MBlockchainNetwork.MAINNET,
            hasSecret = {
                checkedForSecret += it
                hasSecret
            },
            isAppLink = {
                checkedForLink += it
                it.startsWith("mtw://")
            },
            supportedChains = listOf(MBlockchain.ton, MBlockchain.ethereum)
        )
    }

    @Test
    fun `a private key that looks like an address of another workchain is not looked up`() {
        for (workchain in listOf("1", "-1", "12")) {
            val text = "$workchain:$PRIVATE_KEY"
            val secret = read(text, hasSecret = true)
            assertEquals(SearchIntent.Secret, secret.intent)
            assertNull(secret.address)

            // The one that the check has missed
            val words = read(text, hasSecret = false)
            assertEquals(SearchIntent.Words, words.intent)
            assertNull(words.address)
        }
        assertEquals(6, checkedForSecret.size)
        assertTrue(checkedForSecret.all { it.endsWith(":$PRIVATE_KEY") })
    }

    @Test
    fun `nothing reads a text with a secret, whatever it looks like`() {
        for (text in listOf("0:$PRIVATE_KEY", "https://x.io/$PRIVATE_KEY", "mtw://$PRIVATE_KEY")) {
            val reading = read(text, hasSecret = true)
            assertEquals(text, SearchIntent.Secret, reading.intent)
            assertNull(text, reading.address)
        }
        assertTrue(checkedForLink.isEmpty())
    }

    @Test
    fun `a text without a secret is a link, a page, an address or words`() {
        val link = "mtw://receive"
        assertEquals(SearchIntent.AppLink(link), read(link, hasSecret = false).intent)

        val page = read("https://x.io/a", hasSecret = false).intent
        assertEquals("https://x.io/a", (page as SearchIntent.Page).website.url)

        val address = read("0:$PRIVATE_KEY", hasSecret = false)
        // Nothing has checked it yet
        assertEquals(SearchIntent.Address(isPending = true), address.intent)
        assertEquals(1, address.address?.addresses?.size)

        assertEquals(SearchIntent.Words, read("usdt", hasSecret = false).intent)
    }
}
