package io.mywallet.app_air.uifutures.viewControllers

import android.content.SharedPreferences
import io.mywallet.app_air.walletcontext.cacheStorage.WCacheStorage
import io.mywallet.app_air.walletcontext.globalStorage.IGlobalStorageProvider
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.stores.PerpsStore
import java.lang.reflect.Proxy

// The base currency is read from the wallet's storage
internal fun initializeEmptyWalletStorage() {
    if (WGlobalStorage.isInitialized) return
    val storage = Proxy.newProxyInstance(
        IGlobalStorageProvider::class.java.classLoader,
        arrayOf(IGlobalStorageProvider::class.java)
    ) { _, method, _ ->
        when (method.name) {
            "contains" -> false

            "keysIn" -> emptyArray<String>()

            "getInt", "getString", "getBool", "getDict", "getArray",
            "incrementDoNotSynchronize", "decrementDoNotSynchronize",
            "set", "setEmptyObject", "setEmptyObjects", "remove" -> null

            else -> error("Unexpected wallet storage call: ${method.name}")
        }
    } as IGlobalStorageProvider
    WGlobalStorage.init(storage)
}

internal fun withPerpsCache(key: String, records: String, verify: () -> Unit) {
    initializeEmptyWalletStorage()
    val caches = listOf(
        "sharedPreferences",
        "perpsOperationsPreferences",
        "perpsPositionsPreferences"
    ).map { name ->
        WCacheStorage::class.java.getDeclaredField(name).apply { isAccessible = true }
    }
    val previous = caches.associateWith { runCatching { it.get(null) }.getOrNull() }
    // Clearing the store forgets the accounts whose positions were waiting to be read again, which writes nothing here
    val editor: SharedPreferences.Editor = Proxy.newProxyInstance(
        SharedPreferences.Editor::class.java.classLoader,
        arrayOf(SharedPreferences.Editor::class.java)
    ) { proxy, method, _ ->
        when (method.name) {
            "commit" -> true
            "apply" -> null
            else -> proxy
        }
    } as SharedPreferences.Editor
    val preferences = Proxy.newProxyInstance(
        SharedPreferences::class.java.classLoader,
        arrayOf(SharedPreferences::class.java)
    ) { _, method, args ->
        when (method.name) {
            "getString" -> records.takeIf { args?.first() == key }
            "getAll" -> emptyMap<String, Any>()
            "edit" -> editor
            else -> error("Unexpected cache call: ${method.name}")
        }
    }
    try {
        caches.forEach { it.set(null, preferences) }
        PerpsStore.clearCache()
        verify()
    } finally {
        PerpsStore.clearCache()
        previous.forEach { (cache, value) -> cache.set(null, value) }
    }
}
