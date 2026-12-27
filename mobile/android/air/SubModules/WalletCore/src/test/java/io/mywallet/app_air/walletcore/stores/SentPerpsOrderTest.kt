package io.mywallet.app_air.walletcore.stores

import android.content.SharedPreferences
import io.mywallet.app_air.walletcontext.cacheStorage.WCacheStorage
import io.mywallet.app_air.walletcontext.globalStorage.IGlobalStorageProvider
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_FAILED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_RUNNING
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_UNKNOWN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_REDUCE
import java.lang.reflect.Proxy
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class SentPerpsOrderTest {
    /** The app's cache on disk, which outlives a relaunch */
    private val disk = mutableMapOf<String, String>()
    private val caches =
        listOf("sharedPreferences", "perpsOperationsPreferences", "perpsPositionsPreferences")
            .map { WCacheStorage::class.java.getDeclaredField(it).apply { isAccessible = true } }
    private val previousCaches = caches.map { it.get(null) }

    @Before
    fun openStorage() {
        val account = JSONObject("""{"type":"mnemonic","title":"Wallet","byChain":{}}""")
        WGlobalStorage.init(
            makeProxy<IGlobalStorageProvider> { name, args ->
                when (name) {
                    "contains" -> false
                    "keysIn" -> emptyArray<String>()
                    "getDict" -> account.takeIf { args.first() == "accounts.byId.$ACCOUNT_ID" }
                    else -> null
                }
            }
        )
        lateinit var editor: SharedPreferences.Editor
        editor = makeProxy { name, args ->
            when (name) {
                "putString" -> editor.also { disk[args[0] as String] = args[1] as String }
                "remove" -> editor.also { disk.remove(args[0] as String) }
                "commit" -> true
                "apply" -> null
                else -> editor
            }
        }
        val preferences = makeProxy<SharedPreferences> { name, args ->
            when (name) {
                "getString" -> disk[args[0] as String]
                "getAll" -> emptyMap<String, Any>()
                "edit" -> editor
                else -> error("Unexpected cache call: $name")
            }
        }
        caches.forEach { it.set(null, preferences) }
        relaunch()
    }

    @After
    fun restoreStorage() {
        PerpsStore.clearCache()
        caches.zip(previousCaches).forEach { (cache, previous) -> cache.set(null, previous) }
    }

    @Test
    fun aSentOrderBlocksASecondOneAfterARelaunchUntilItsFailureArrives() {
        PerpsStore.saveOperation(order(PERPS_OPERATION_RUNNING))
        relaunch()
        assertNotNull(PerpsStore.pendingOperation(ACCOUNT_ID, ASSET_ID, PERPS_QUOTE_OPEN))

        // The SDK repeats that it doesn't know the outcome yet
        PerpsStore.receiveOperationUpdate(order(PERPS_OPERATION_RUNNING))
        assertNotNull(PerpsStore.pendingOperation(ACCOUNT_ID, ASSET_ID, PERPS_QUOTE_OPEN))
        assertTrue(PerpsStore.takeLateOutcomes(ACCOUNT_ID).isEmpty())

        val failed = order(PERPS_OPERATION_FAILED)
        PerpsStore.receiveOperationUpdate(failed)
        assertNull(PerpsStore.pendingOperation(ACCOUNT_ID, ASSET_ID, PERPS_QUOTE_OPEN))
        assertTrue(PerpsStore.takeLateOutcomes("other").isEmpty())
        assertEquals(listOf(failed), PerpsStore.takeLateOutcomes(ACCOUNT_ID))
        assertTrue(PerpsStore.takeLateOutcomes(ACCOUNT_ID).isEmpty())
    }

    @Test
    fun anOrderGivenUpAsUnknownStillTakesItsOutcome() {
        PerpsStore.saveOperation(order(PERPS_OPERATION_RUNNING))
        PerpsStore.receiveOperationUpdate(order(PERPS_OPERATION_UNKNOWN))
        assertNull(PerpsStore.pendingOperation(ACCOUNT_ID, ASSET_ID, PERPS_QUOTE_OPEN))
        assertNotNull(PerpsStore.operation(ACCOUNT_ID, ORDER_ID))

        val completed = order(PERPS_OPERATION_COMPLETED)
        PerpsStore.receiveOperationUpdate(completed)
        assertNull(PerpsStore.operation(ACCOUNT_ID, ORDER_ID))
        assertEquals(listOf(completed), PerpsStore.takeLateOutcomes(ACCOUNT_ID))
    }

    @Test
    fun anOrderGivenUpAsUnknownShowsUntilSeenAndStillFindsItsOutcome() {
        PerpsStore.saveOperation(order(PERPS_OPERATION_UNKNOWN))
        relaunch()
        assertEquals(ORDER_ID, PerpsStore.visibleOperationStatus(ACCOUNT_ID)?.id)
        assertEquals(ORDER_ID, PerpsStore.unconfirmedOrder(ACCOUNT_ID, ASSET_ID)?.id)
        assertNull(PerpsStore.unconfirmedOrder(ACCOUNT_ID, OTHER_ASSET_ID))

        val blocking = order(PERPS_OPERATION_RUNNING).copy(id = "older", createdAt = 500)
        PerpsStore.saveOperation(blocking)
        assertEquals("older", PerpsStore.visibleOperationStatus(ACCOUNT_ID)?.id)
        PerpsStore.receiveOperationUpdate(
            order(PERPS_OPERATION_FAILED).copy(id = "older", createdAt = 500)
        )
        PerpsStore.takeLateOutcomes(ACCOUNT_ID)

        PerpsStore.dismissOperationStatus(ORDER_ID)
        relaunch()
        // The SDK doesn't keep that the user has seen it
        PerpsStore.saveOperation(order(PERPS_OPERATION_UNKNOWN))
        assertNull(PerpsStore.visibleOperationStatus(ACCOUNT_ID))
        assertNull(PerpsStore.unconfirmedOrder(ACCOUNT_ID, ASSET_ID))

        PerpsStore.receiveOperationUpdate(order(PERPS_OPERATION_FAILED))
        assertEquals(listOf(ORDER_ID), PerpsStore.takeLateOutcomes(ACCOUNT_ID).map { it.id })
    }

    @Test
    fun aCloseGivenUpAsUnknownShowsUntilSeenUnlessItsProceedsGoToTheWallet() {
        val close = order(PERPS_OPERATION_UNKNOWN)
            .copy(kind = PERPS_QUOTE_CLOSE, activityId = null, error = "PerpsReviewChanged")
        // The banner of its long operation tells of this one
        PerpsStore.saveOperation(close.copy(id = "to-wallet", withdrawToWallet = true))
        assertNull(PerpsStore.visibleOperationStatus(ACCOUNT_ID))

        PerpsStore.saveOperation(close.copy(withdrawToWallet = false))
        relaunch()
        assertEquals(ORDER_ID, PerpsStore.visibleOperationStatus(ACCOUNT_ID)?.id)
        assertEquals(ORDER_ID, PerpsStore.unconfirmedOrder(ACCOUNT_ID, ASSET_ID)?.id)

        PerpsStore.dismissOperationStatus(ORDER_ID)
        relaunch()
        assertNull(PerpsStore.visibleOperationStatus(ACCOUNT_ID))
        assertNull(PerpsStore.unconfirmedOrder(ACCOUNT_ID, ASSET_ID))
    }

    @Test
    fun anOrderOfUnknownOutcomeAllowsOnlyAFullCloseElsewhereThatKeepsItsProceeds() {
        val held = order(PERPS_OPERATION_RUNNING).copy(canCloseOtherMarkets = true)
        PerpsStore.saveOperation(held)
        relaunch()

        assertFalse(isBlocked(OTHER_ASSET_ID, PERPS_QUOTE_CLOSE, withdrawsToWallet = false))
        assertTrue(isBlocked(OTHER_ASSET_ID, PERPS_QUOTE_CLOSE, withdrawsToWallet = true))
        assertTrue(isBlocked(ASSET_ID, PERPS_QUOTE_CLOSE, withdrawsToWallet = false))
        listOf(PERPS_QUOTE_REDUCE, PERPS_QUOTE_INCREASE, PERPS_QUOTE_OPEN).forEach { kind ->
            assertTrue(kind, isBlocked(OTHER_ASSET_ID, kind, withdrawsToWallet = false))
        }

        PerpsStore.receiveOperationUpdate(held.copy(canCloseOtherMarkets = false))
        assertTrue(isBlocked(OTHER_ASSET_ID, PERPS_QUOTE_CLOSE, withdrawsToWallet = false))
    }

    @Test
    fun anUnknownMarginChangeStopsBlockingOnceTheSdkFinishesIt() {
        val margin = order(PERPS_OPERATION_UNKNOWN).copy(kind = PERPS_QUOTE_MARGIN)
        PerpsStore.saveOperation(margin)
        assertTrue(isBlocked(ASSET_ID, PERPS_QUOTE_CLOSE, withdrawsToWallet = false))

        PerpsStore.receiveOperationUpdate(margin.copy(stage = "finished"))
        relaunch()
        assertFalse(isBlocked(ASSET_ID, PERPS_QUOTE_CLOSE, withdrawsToWallet = false))
        assertNotNull(PerpsStore.operation(ACCOUNT_ID, ORDER_ID))
    }

    private fun isBlocked(assetId: String, kind: String, withdrawsToWallet: Boolean) =
        PerpsStore.pendingOperation(ACCOUNT_ID, assetId, kind, withdrawsToWallet) != null

    /** Forgets what the store holds in memory, and keeps the disk */
    private fun relaunch() = PerpsStore.clearCache()

    private fun order(state: String) = MApiPerpsOperation(
        id = ORDER_ID,
        accountId = ACCOUNT_ID,
        assetId = ASSET_ID,
        kind = PERPS_QUOTE_OPEN,
        state = state,
        stage = if (state == PERPS_OPERATION_RUNNING || state == PERPS_OPERATION_UNKNOWN) {
            "trade"
        } else {
            "finished"
        },
        createdAt = 1_000,
        activityId = "activity"
    )

    private inline fun <reified T> makeProxy(
        crossinline answer: (name: String, args: Array<out Any?>) -> Any?
    ): T = Proxy.newProxyInstance(
        T::class.java.classLoader,
        arrayOf(T::class.java)
    ) { _, method, args -> answer(method.name, args.orEmpty()) } as T

    private companion object {
        const val ACCOUNT_ID = "0-mainnet"
        const val ORDER_ID = "order"
        const val ASSET_ID = "hyperliquid:hl:BTC"
        const val OTHER_ASSET_ID = "hyperliquid:hl:ETH"
    }
}
