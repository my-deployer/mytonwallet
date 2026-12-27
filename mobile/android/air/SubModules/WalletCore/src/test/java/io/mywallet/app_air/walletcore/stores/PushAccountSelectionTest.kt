package io.mywallet.app_air.walletcore.stores

import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcontext.globalStorage.IGlobalStorageProvider
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.deeplink.Deeplink
import io.mywallet.app_air.walletcore.deeplink.DeeplinkParser
import java.lang.reflect.Proxy
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

class PushAccountSelectionTest {
    private val storageField =
        WGlobalStorage::class.java.getDeclaredField("globalStorageProvider")
            .apply { isAccessible = true }
    private val contextField =
        ApplicationContextHolder::class.java.getDeclaredField("applicationContext")
            .apply { isAccessible = true }
    private val previousStorage = storageField.get(null)
    private val previousContext = contextField.get(null)
    private val stored = mutableMapOf<String, Any?>()

    @Before
    fun setUp() {
        val storage = Proxy.newProxyInstance(
            IGlobalStorageProvider::class.java.classLoader,
            arrayOf(IGlobalStorageProvider::class.java)
        ) { _, method, args ->
            when (method.name) {
                "contains" -> stored.containsKey(args!![0])

                "getDict", "getString", "getArray", "getBool" -> stored[args!![0]]

                "keysIn" -> {
                    val prefix = "${args!![0]}."
                    stored.keys.filter { it.startsWith(prefix) }
                        .map { it.removePrefix(prefix).substringBefore('.') }
                        .distinct().toTypedArray()
                }

                "remove" -> {
                    (args!![0] as? Array<*>)?.forEach { key ->
                        stored.keys.removeAll { it == key || it.startsWith("$key.") }
                    }
                    null
                }

                else -> null
            }
        } as IGlobalStorageProvider
        storageField.set(null, storage)
        contextField.set(
            null,
            object : ContextWrapper(null) {
                override fun getPackageName() = "org.mytonwallet.app"
                override fun getSharedPreferences(name: String, mode: Int) = emptyPreferences()
            }
        )
    }

    @After
    fun tearDown() {
        // The cache is dropped while the test's storage can still answer for it
        WGlobalStorage.clearCachedData()
        storageField.set(null, previousStorage)
        contextField.set(null, previousContext as Context?)
    }

    @Test
    fun lowercasedEvmAddressSelectsTheMainnetWalletBehindATestnetOne() {
        val address = "0xAbCdEf0000000000000000000000000000000001"
        storeWallets(
            "0-testnet" to mapOf("ton" to "kQtest", "base" to address),
            "1-mainnet" to mapOf("ton" to "EQmain", "base" to address)
        )

        assertEquals("1-mainnet", selectAccount("base", address.lowercase()))
    }

    @Test
    fun solanaAddressSelectsItsWalletAmongSeveral() {
        storeWallets(
            "0-mainnet" to mapOf("ton" to "EQfirst", "solana" to "SoLaNaFirst"),
            "1-mainnet" to mapOf("ton" to "EQsecond", "solana" to "SoLaNaSecond")
        )

        assertEquals("1-mainnet", selectAccount("solana", "SoLaNaSecond"))
        assertNull(selectAccount("solana", "solanasecond"))
    }

    @Test
    fun removedWalletIsNoLongerSelected() {
        storeWallets(
            "0-mainnet" to mapOf("ton" to "EQfirst", "bitcoin" to "bc1qfirst"),
            "1-mainnet" to mapOf("ton" to "EQsecond", "bitcoin" to "bc1qsecond")
        )
        assertEquals("1-mainnet", selectAccount("bitcoin", "bc1qsecond"))

        WGlobalStorage.removeAccount("1-mainnet")

        assertNull(selectAccount("bitcoin", "bc1qsecond"))
        assertEquals("0-mainnet", selectAccount("bitcoin", "bc1qfirst"))
    }

    private fun emptyPreferences() = Proxy.newProxyInstance(
        SharedPreferences::class.java.classLoader,
        arrayOf(SharedPreferences::class.java, SharedPreferences.Editor::class.java)
    ) { preferences, method, args ->
        when (method.name) {
            "getString" -> args!![1]
            "edit", "putString" -> preferences
            "commit" -> true
            else -> error("Unexpected preferences call: ${method.name}")
        }
    } as SharedPreferences

    private fun storeWallets(vararg wallets: Pair<String, Map<String, String>>) {
        for ((id, addresses) in wallets) {
            val byChain = JSONObject()
            for ((chain, address) in addresses) {
                byChain.put(chain, JSONObject().put("address", address))
            }
            stored["accounts.byId.$id"] =
                JSONObject().put("type", "mnemonic").put("title", id).put("byChain", byChain)
            stored["accounts.byId.$id.type"] = "mnemonic"
        }
        stored["settings.orderedAccountIds"] = JSONArray(wallets.map { it.first })
        WGlobalStorage.clearCachedData()
    }

    private fun selectAccount(chain: String, address: String): String? {
        val extras = mapOf(
            "action" to "nativeTx",
            "chain" to chain,
            "address" to address,
            "txId" to "transaction"
        )
        val deeplink = DeeplinkParser.parseLaunch(
            null,
            allowExtras = true,
            sdkInt = 30,
            getExtra = extras::get
        ) as Deeplink.Transaction
        return AccountStore.accountIdByAddress(deeplink.accountAddress, deeplink.chain)
    }
}
