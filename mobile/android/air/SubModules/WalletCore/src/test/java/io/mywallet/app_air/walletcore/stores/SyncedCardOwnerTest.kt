package io.mywallet.app_air.walletcore.stores

import io.mywallet.app_air.walletcontext.globalStorage.IGlobalStorageProvider
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.MYWALLET_CARDS_COLLECTION
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ApiNft
import io.mywallet.app_air.walletcore.moshi.ApiNftMetadata
import io.mywallet.app_air.walletcore.moshi.api.ApiUpdate
import java.lang.reflect.Proxy
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

class SyncedCardOwnerTest {
    private val stored = mutableMapOf<String, Any?>()

    @Before
    fun initializeStorage() {
        NftStore.clearCache()
        val storage = Proxy.newProxyInstance(
            IGlobalStorageProvider::class.java.classLoader,
            arrayOf(IGlobalStorageProvider::class.java)
        ) { _, method, args ->
            when (method.name) {
                "contains" -> stored.containsKey(args!![0])

                "keysIn" -> emptyArray<String>()

                "getDict", "getString", "getArray" -> stored[args!![0]]

                "set" -> {
                    (args?.firstOrNull() as? String)?.let { stored[it] = args[1] }
                    null
                }

                else -> null
            }
        } as IGlobalStorageProvider
        WGlobalStorage.init(storage)
        stored["accounts.byId.account"] =
            JSONObject("""{"type":"mnemonic","byChain":{"ton":{"address":"owner"}}}""")
    }

    @Test
    fun aReceiptCannotStartTheFirstInventory() {
        NftStore.applyIncomingMyWalletCard("account", card())
        assertNull(NftStore.cardBackground("account"))
        assertEquals(false, WGlobalStorage.hasMyWalletCardInventory("account"))
    }

    @Test
    fun aReceivedCardLeavesTheSyncedResetOfThisAddress() {
        NftStore.syncOwnedMyWalletCardAddresses("account", emptyList())
        NftStore.applyWalletCard(update(revision = 0))
        assertNull(stored[OWNER_KEY])
        NftStore.applyWalletCard(update(revision = 2))
        assertEquals("owner", stored[OWNER_KEY])

        // What a restart forgets
        NftStore.clearCache()
        NftStore.applyIncomingMyWalletCard("account", card())

        assertNull(stored["settings.byAccountId.account.cardBackgroundNft"])
    }

    @Test
    fun viewWalletRestoresOnlyThePublishedCardUntilHidden() {
        stored["accounts.byId.account"] =
            JSONObject("""{"type":"view","byChain":{"ton":{"address":"owner"}}}""")
        NftStore.syncOwnedMyWalletCardAddresses("account", emptyList())
        NftStore.applyIncomingMyWalletCard("account", card())
        assertNull(NftStore.cardBackground("account"))

        val publication = update(
            0
        ).copy(status = "active", nft = card().copy(ownerAddress = "owner"))
        NftStore.applyWalletCard(publication)
        assertEquals("card", NftStore.cardBackground("account")?.address)
        assertNull(stored["settings.byAccountId.account.cardBackgroundNft"])
        NftStore.setInstalledCard("account", null)
        NftStore.clearCache()
        assertEquals("card", NftStore.cardBackground("account")?.address)

        val refreshed = publication.nft!!.copy(metadata = ApiNftMetadata(mtwCardId = 5))
        NftStore.applyWalletCard(publication.copy(nft = refreshed))
        NftStore.clearCache()
        assertEquals(5, NftStore.cardBackground("account")?.metadata?.mtwCardId)

        NftStore.applyWalletCard(update(0))
        NftStore.clearCache()
        assertNull(NftStore.cardBackground("account"))
    }

    @Test
    fun hidingTheCardDoesNotRemoveItFromTheOwner() {
        val equipped = update(1).copy(status = "active", nft = card(), isPublic = true)
        NftStore.applyWalletCard(equipped)
        NftStore.applyWalletCard(equipped.copy(revision = 2, isPublic = false))
        assertEquals("card", NftStore.cardBackground("account")?.address)
        assertEquals(false, NftStore.walletCard("account")?.isPublic)
        NftStore.applyWalletCard(update(3).copy(isPublic = false))
        assertNull(NftStore.cardBackground("account"))
        assertEquals(false, NftStore.walletCard("account")?.isPublic)
    }

    private fun update(revision: Long) = ApiUpdate.ApiUpdateWalletCard(
        accountId = "account",
        ownerAddress = "owner",
        revision = revision,
        status = "none",
        nft = null
    )

    private fun card() = ApiNft(
        chain = MBlockchain.ton,
        address = "card",
        thumbnail = null,
        image = null,
        isOnSale = false,
        collectionAddress = MYWALLET_CARDS_COLLECTION
    )

    private companion object {
        const val OWNER_KEY = "settings.byAccountId.account.syncedCardOwner"
    }
}
