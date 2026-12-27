package io.mywallet.app_air.walletcore

import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcontext.globalStorage.IGlobalStorageProvider
import io.mywallet.app_air.walletcontext.globalStorage.TOKEN_IDENTITY_MIGRATION_PREFS
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.api.ApiUpdate
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.BalanceStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import java.math.BigInteger
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class UpdatingStatusRoutingTest {
    @Test
    fun inactiveAccountUpdateDoesNotChangeActiveAccountStatus() {
        ApplicationContextHolder.update(InstrumentationRegistry.getInstrumentation().targetContext)
        WGlobalStorage.init(EmptyGlobalStorageProvider())

        val activeId = "active"
        val inactiveId = "inactive"
        var statusEvents = 0
        val observer = object : WalletCore.EventObserver {
            override fun onWalletEvent(walletEvent: WalletEvent) {
                if (walletEvent != WalletEvent.UpdatingStatusChanged) return
                statusEvents++
                assertFalse(AccountStore.updatingActivities)
                AccountStore.updateActiveAccount(inactiveId)
                assertTrue(AccountStore.updatingActivities)
                AccountStore.updateActiveAccount(activeId)
            }
        }

        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            AccountStore.updateActiveAccount(activeId)
            WalletCore.registerObserver(observer)
            try {
                WalletCore.notifyApiUpdate(
                    ApiUpdate.ApiUpdateUpdatingStatus("activities", inactiveId, true)
                )
                assertFalse(AccountStore.updatingActivities)
                assertEquals(1, statusEvents)
            } finally {
                WalletCore.unregisterObserver(observer)
                AccountStore.setUpdatingActivities(inactiveId, false)
                AccountStore.updateActiveAccount(null)
            }
        }
    }

    @Test
    fun repeatedConfigOnlyNotifiesFuturesObserversOnTransitions() {
        ApplicationContextHolder.update(InstrumentationRegistry.getInstrumentation().targetContext)
        WGlobalStorage.init(EmptyGlobalStorageProvider())
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            val disabled = ApiUpdate.ApiUpdateConfig()
            val enabled = ApiUpdate.ApiUpdateConfig(isFuturesEnabled = true)
            ConfigStore.init(disabled)
            val changes = mutableListOf<Boolean>()
            val observer = object : WalletCore.EventObserver {
                override fun onWalletEvent(walletEvent: WalletEvent) {
                    if (walletEvent == WalletEvent.FuturesAvailabilityChanged) {
                        changes.add(ConfigStore.isFuturesEnabled)
                    }
                }
            }
            WalletCore.registerObserver(observer)
            try {
                repeat(100) { ConfigStore.init(enabled) }
                ConfigStore.init(disabled)
                assertEquals(listOf(true, false), changes)
            } finally {
                WalletCore.unregisterObserver(observer)
                ConfigStore.init(disabled)
            }
        }
    }

    @Test
    fun chainRefreshDoesNotCountCachedLegacyBalancesTwice() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        ApplicationContextHolder.update(context)
        val journal = context.getSharedPreferences(
            TOKEN_IDENTITY_MIGRATION_PREFS,
            Context.MODE_PRIVATE
        )
        val previousAliases = journal.getString("aliases", null)
        val accountId = "0-mainnet"
        val balanceKey = "byAccountId.$accountId.balances.byTokenId"
        val cached = JSONObject()
            .put("ton:native", "bigint:0")
            .put("toncoin", "bigint:3")
            .put("sol", "bigint:5")
            .put("solana:native", "bigint:2")
            .put("trx", "bigint:4")
            .put("unknown", "bigint:1")
        val writes = mutableListOf<JSONObject>()
        val storage = object : IGlobalStorageProvider by EmptyGlobalStorageProvider() {
            override fun keysIn(key: String) =
                if (key == "accounts.byId") arrayOf(accountId) else emptyArray()

            override fun getDict(key: String) =
                if (key == balanceKey) writes.lastOrNull() ?: cached else null

            override fun set(key: String, value: Any?, persistInstantly: Int) {
                if (key == balanceKey) writes.add(value as JSONObject)
            }
        }

        fun refreshTron(amount: Long) {
            val refreshed = CountDownLatch(1)
            BalanceStore.setBalances(
                accountId,
                mapOf("tron:native" to BigInteger.valueOf(amount)),
                MBlockchain.tron
            ) { refreshed.countDown() }
            assertTrue(refreshed.await(5, TimeUnit.SECONDS))
        }

        WGlobalStorage.init(storage)
        journal.edit().putString(
            "aliases",
            """{"toncoin":"ton:native","sol":"solana:native","trx":"tron:native"}"""
        ).apply()
        try {
            BalanceStore.loadFromCache()
            refreshTron(4)
            assertTrue(writes.isEmpty())
            assertEquals(
                mapOf(
                    "ton:native" to BigInteger.ZERO,
                    "solana:native" to BigInteger.valueOf(2),
                    "tron:native" to BigInteger.valueOf(4),
                    "unknown" to BigInteger.ONE
                ),
                BalanceStore.getBalances(accountId)
            )

            refreshTron(7)
            val saved = writes.single()
            assertEquals(4, saved.length())
            assertEquals("bigint:0", saved.getString("ton:native"))
            assertEquals("bigint:2", saved.getString("solana:native"))
            assertEquals("bigint:7", saved.getString("tron:native"))
            assertEquals("bigint:1", saved.getString("unknown"))
        } finally {
            BalanceStore.clearCache()
            WGlobalStorage.init(EmptyGlobalStorageProvider())
            journal.edit().putString("aliases", previousAliases).apply()
        }
    }

    private class EmptyGlobalStorageProvider : IGlobalStorageProvider {
        override fun incrementDoNotSynchronize() = Unit
        override fun decrementDoNotSynchronize() = Unit
        override fun contains(key: String) = false
        override fun getInt(key: String): Int? = if (key == "stateVersion") Int.MAX_VALUE else null
        override fun getString(key: String): String? = null
        override fun getBool(key: String): Boolean? = null
        override fun getDict(key: String): JSONObject? = null
        override fun getArray(key: String): JSONArray? = null
        override fun set(key: String, value: Any?, persistInstantly: Int) = Unit
        override fun set(items: Map<String, Any?>, persistInstantly: Int) = Unit
        override fun setEmptyObject(key: String, persistInstantly: Int) = Unit
        override fun setEmptyObjects(keys: Array<String>, persistInstantly: Int) = Unit
        override fun remove(key: String, persistInstantly: Int) = Unit
        override fun remove(keys: Array<String>, persistInstantly: Int) = Unit
        override fun keysIn(key: String): Array<String> = emptyArray()
    }
}
