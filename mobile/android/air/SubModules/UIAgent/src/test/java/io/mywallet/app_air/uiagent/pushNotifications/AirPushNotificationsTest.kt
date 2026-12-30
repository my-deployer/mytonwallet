package io.mywallet.app_air.uiagent.pushNotifications

import io.mywallet.app_air.walletcontext.globalStorage.IGlobalStorageProvider
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.pushNotifications.AirPushNotifications
import io.mywallet.app_air.walletcore.pushNotifications.WalletNotificationGroup
import io.mywallet.app_air.walletcore.pushNotifications.notificationGroups
import io.mywallet.app_air.walletcore.pushNotifications.shownNotificationGroups
import java.lang.reflect.Proxy
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AirPushNotificationsTest {
    private fun withStore(block: suspend (MutableMap<String, Any>) -> Unit) = runBlocking {
        val providerField = WGlobalStorage::class.java.getDeclaredField("globalStorageProvider")
            .apply { isAccessible = true }
        val languageField = WGlobalStorage::class.java.getDeclaredField("cachedLangCode")
            .apply { isAccessible = true }
        val previousProvider = providerField.get(null)
        val previousLanguage = languageField.get(null)
        val values = ConcurrentHashMap<String, Any>()
        val provider = Proxy.newProxyInstance(
            IGlobalStorageProvider::class.java.classLoader,
            arrayOf(IGlobalStorageProvider::class.java)
        ) { _, method, args ->
            when (method.name) {
                "getString", "getDict", "getArray", "getBool", "getInt" -> values[args!![0]]

                "set" -> {
                    fun store(key: String, value: Any?) {
                        if (value == null) values.remove(key) else values[key] = value
                    }
                    val key = args!![0]
                    if (key is Map<*, *>) {
                        key.forEach { (name, value) ->
                            store(name as String, value)
                        }
                    } else {
                        store(key as String, args[1])
                    }
                    null
                }

                "keysIn" -> emptyArray<String>()

                else -> error("Unexpected storage call: ${method.name}")
            }
        } as IGlobalStorageProvider
        providerField.set(null, provider)
        languageField.set(null, "en")
        val previousResponder = WalletCore.demoResponder
        try {
            block(values)
        } finally {
            WalletCore.demoResponder = previousResponder
            providerField.set(null, previousProvider)
            languageField.set(null, previousLanguage)
        }
    }

    @Test
    fun categoriesFollowWalletNetworksAndCombineSharedFuturesAddresses() {
        fun account(id: String, vararg chains: String) = MAccount(
            id,
            chains.associateWith { MAccount.AccountChain("address") },
            "Wallet",
            MAccount.AccountType.VIEW,
            null,
            false
        )

        val futures = listOf(WalletNotificationGroup.Transactions, WalletNotificationGroup.Futures)
        assertEquals(futures, account("0-mainnet", "arbitrum").notificationGroups)
        assertEquals(futures, account("1-mainnet", "hyperliquid").notificationGroups)
        assertEquals(
            WalletNotificationGroup.entries,
            account("2-mainnet", "ton", "arbitrum", "hyperliquid").notificationGroups
        )
        val wallet = account("5-mainnet", "arbitrum")
        assertEquals(futures, wallet.shownNotificationGroups(isFuturesEnabled = true))
        assertEquals(
            listOf(WalletNotificationGroup.Transactions),
            wallet.shownNotificationGroups(isFuturesEnabled = false)
        )
        assertTrue(account("3-testnet", "arbitrum", "hyperliquid").notificationGroups.isEmpty())
        val temporary = account("4-mainnet", "ton").apply { isTemporary = true }
        assertFalse(AirPushNotifications.supportsAccount(temporary))
    }

    @Test
    fun walletChoicesSurvivePauseAndStaySeparateInTheSubscription() = withStore { values ->
        val ids = listOf("0-mainnet", "1-mainnet")
        values["pushNotifications.userToken"] = "device-token"
        values["pushNotifications.enabledAccounts"] = JSONArray(ids)
        val accounts = ids.mapIndexed { index, id ->
            val wallet = JSONObject().put("type", "view").put("title", "Wallet $index")
                .put(
                    "byChain",
                    JSONObject().put("ton", JSONObject().put("address", "EQwallet$index"))
                )
            values["accounts.byId.$id"] = wallet
            MAccount(id, wallet)
        }
        val notifications = AirPushNotifications
        suspend fun subscriptionAfter(applied: Boolean = true, change: () -> Unit): JSONObject =
            withTimeout(5000) {
                val request = CompletableDeferred<JSONObject>()
                WalletCore.demoResponder = { method ->
                    check(method.name == "subscribeNotifications")
                    val props = JSONArray(method.arguments).getJSONObject(0)
                    request.complete(props)
                    WalletCore.DemoAnswer(
                        JSONObject().put("ok", true).put("arePreferencesApplied", applied)
                            .put("accountIds", props.getJSONArray("accountIds"))
                    )
                }
                val done =
                    async(start = CoroutineStart.UNDISPATCHED) { notifications.changes.first() }
                change()
                done.await()
                request.await()
            }

        val rewardsOff = subscriptionAfter {
            notifications.setGroup(ids.first(), WalletNotificationGroup.StakingRewards, false)
        }
        assertTrue(rewardsOff.getBoolean("replaceAll"))
        assertTrue(rewardsOff.getBoolean("isMarketingEnabled"))
        val prefs = rewardsOff.getJSONObject("preferencesByAccountId")
        assertFalse(prefs.getJSONObject(ids.first()).getBoolean("stakingRewards"))
        assertTrue(prefs.getJSONObject(ids.first()).getBoolean("stakingActivity"))
        assertTrue(prefs.getJSONObject(ids.last()).getBoolean("stakingRewards"))

        subscriptionAfter {
            notifications.setGroup(ids.last(), WalletNotificationGroup.Transactions, false)
        }
        val paused = subscriptionAfter(applied = false) {
            notifications.setWalletNotifications(false, accounts)
        }
        assertTrue(paused.getBoolean("replaceAll"))
        assertTrue(paused.getBoolean("isMarketingEnabled"))
        assertEquals(0, paused.getJSONArray("accountIds").length())

        // The JVM bridge has no OS context. Restore the permission confirmed before the failed pause.
        WGlobalStorage.confirmedNotificationPermission = true
        val retriedPause = subscriptionAfter { notifications.syncPreferencesIfNeeded { true } }
        assertEquals(0, retriedPause.getJSONArray("accountIds").length())
        assertTrue(retriedPause.getBoolean("isMarketingEnabled"))
        assertFalse(notifications.needsRetry)

        val offersOff = subscriptionAfter { notifications.setOffers(false) }
        assertFalse(offersOff.getBoolean("isMarketingEnabled"))
        assertEquals(0, offersOff.getJSONArray("accountIds").length())

        val resumed = subscriptionAfter { notifications.setWalletNotifications(true, accounts) }
        val restored = resumed.getJSONObject("preferencesByAccountId")
        assertFalse(restored.getJSONObject(ids.first()).getBoolean("stakingRewards"))
        assertTrue(restored.getJSONObject(ids.first()).getBoolean("incomingTransfers"))
        val second = restored.getJSONObject(ids.last())
        for (key in listOf(
            "incomingTransfers",
            "outgoingTransfers",
            "swaps",
            "nfts",
            "stakingActivity",
            "otherActivity"
        )) {
            assertFalse(second.getBoolean(key))
        }
        assertTrue(second.getBoolean("stakingRewards"))
        assertTrue(second.getBoolean("domainExpiry"))
        assertFalse(resumed.getBoolean("isMarketingEnabled"))

        val blocked = subscriptionAfter(applied = false) {
            notifications.syncPreferencesIfNeeded { false }
        }
        assertEquals(0, blocked.getJSONArray("accountIds").length())
        assertEquals(ids, notifications.enabledIds)
        subscriptionAfter { notifications.syncPreferencesIfNeeded { false } }
        assertEquals(ids, notifications.enabledIds)
        val granted = subscriptionAfter { notifications.syncPreferencesIfNeeded { true } }
        assertEquals(ids.size, granted.getJSONArray("accountIds").length())
        assertFalse(granted.getBoolean("isMarketingEnabled"))

        subscriptionAfter { notifications.setOffers(true) }
        subscriptionAfter(applied = false) { notifications.setOffers(false) }
        assertTrue(WGlobalStorage.isNotificationResetPending)
        val optOut = subscriptionAfter { notifications.syncPreferencesIfNeeded() }
        assertFalse(optOut.getBoolean("isMarketingEnabled"))
        assertEquals(ids.size, optOut.getJSONArray("accountIds").length())
        assertFalse(WGlobalStorage.isNotificationResetPending)

        subscriptionAfter { notifications.setOffers(true) }
        val reset = subscriptionAfter(applied = false) {
            notifications.clearAccounts(shouldResetOffers = true)
        }
        assertEquals(0, reset.getJSONArray("accountIds").length())
        assertFalse(reset.getBoolean("isMarketingEnabled"))
        assertFalse(WGlobalStorage.notificationOffersEnabled)
        assertTrue(WGlobalStorage.isNotificationResetPending)

        val added = subscriptionAfter(applied = false) { notifications.selectAccounts(ids) }
        assertFalse(added.getBoolean("isMarketingEnabled"))
        assertTrue(WGlobalStorage.isNotificationResetPending)
        val retry = subscriptionAfter { notifications.syncPreferencesIfNeeded() }
        assertEquals(ids.size, retry.getJSONArray("accountIds").length())
        assertFalse(retry.getBoolean("isMarketingEnabled"))
        assertFalse(WGlobalStorage.isNotificationResetPending)
        assertEquals("device-token", WGlobalStorage.getPushNotificationsToken())

        subscriptionAfter(applied = false) { notifications.clearAccounts(shouldResetOffers = true) }
        subscriptionAfter(applied = false) { notifications.setOffers(true) }
        assertTrue(WGlobalStorage.isNotificationResetPending)
        val latest = subscriptionAfter { notifications.syncPreferencesIfNeeded() }
        assertEquals(0, latest.getJSONArray("accountIds").length())
        assertTrue(latest.getBoolean("isMarketingEnabled"))
        assertFalse(WGlobalStorage.isNotificationResetPending)
    }

    @Test
    fun permissionChangesRetryUntilConfirmedWithoutSendingOnEveryResume() = withStore { values ->
        values["pushNotifications.userToken"] = "device-token"
        val statuses = mutableListOf<String>()
        WalletCore.demoResponder = { method ->
            val props = JSONArray(method.arguments).getJSONObject(0)
            statuses.add(props.getString("permissionStatus"))
            WalletCore.DemoAnswer(
                JSONObject().put("ok", true).put(
                    "arePreferencesApplied",
                    statuses.size !in setOf(2, 5)
                )
                    .put("accountIds", JSONArray())
            )
        }

        suspend fun resume(granted: Boolean) {
            val read = CompletableDeferred<Unit>()
            AirPushNotifications.syncPreferencesIfNeeded {
                read.complete(Unit)
                granted
            }
            withTimeout(5000) { read.await() }
        }

        resume(true)
        resume(false) // Server did not confirm the permission change.
        resume(false)
        resume(false)
        resume(true)
        resume(false) // The server might have applied this change despite a lost reply.
        resume(true)
        awaitQueue()
        assertEquals(
            listOf("granted", "denied", "denied", "granted", "denied", "granted"),
            statuses
        )

        WGlobalStorage.setPushNotificationsToken("replacement")
        resume(true)
        awaitQueue()
        assertEquals(7, statuses.size)
    }

    @Test
    fun lateOfferConfirmationDoesNotClearAPendingRefusal() = withStore { values ->
        values["pushNotifications.userToken"] = "device-token"
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val refused = CompletableDeferred<Unit>()
        WalletCore.demoResponder = { method ->
            val offers = JSONArray(
                method.arguments
            ).getJSONObject(0).getBoolean("isMarketingEnabled")
            if (offers) {
                entered.complete(Unit)
                release.await()
            } else {
                refused.complete(Unit)
            }
            WalletCore.DemoAnswer(
                JSONObject().put("ok", true).put("arePreferencesApplied", offers)
                    .put("accountIds", JSONArray())
            )
        }

        AirPushNotifications.setOffers(true)
        withTimeout(5000) { entered.await() }
        AirPushNotifications.setOffers(false)
        release.complete(Unit)
        withTimeout(5000) { refused.await() }
        awaitQueue()

        assertFalse(WGlobalStorage.notificationOffersEnabled)
        assertTrue(WGlobalStorage.isNotificationResetPending)
    }

    @Test
    fun lateSubscribeDoesNotRestoreAnAccountAfterRemovalOrReset() = withStore { values ->
        val account = MAccount(
            "0-mainnet",
            mapOf("ton" to MAccount.AccountChain("EQwallet")),
            "Wallet",
            MAccount.AccountType.VIEW,
            null,
            false
        )
        for (reset in listOf(false, true)) {
            values.clear()
            values["pushNotifications.userToken"] = "device-token"
            values["pushNotifications.enabledAccounts"] = JSONArray()
            values["accounts.byId.${account.accountId}"] = JSONObject()
            val entered = CompletableDeferred<Unit>()
            val release = CompletableDeferred<Unit>()
            val response = JSONObject().put("ok", true).put("arePreferencesApplied", true)
                .put("accountIds", JSONArray(listOf(account.accountId)))
            WalletCore.demoResponder = { method ->
                check(method.name == "subscribeNotifications")
                entered.complete(Unit)
                release.await()
                WalletCore.DemoAnswer(response)
            }
            AirPushNotifications.subscribe(account, ignoreIfLimitReached = false)
            withTimeout(5000) { entered.await() }
            values.remove("accounts.byId.${account.accountId}")
            if (reset) {
                AirPushNotifications.clearAccounts()
            } else {
                WGlobalStorage.removePushNotificationAccount(account.accountId)
            }

            release.complete(Unit)
            awaitQueue()
            assertTrue(WGlobalStorage.getPushNotificationsEnabledAccounts().isNullOrEmpty())
        }
    }

    // The unsupported wallet's queued callback is a barrier and sends no SDK request.
    private suspend fun awaitQueue() {
        val unsupported = MAccount(
            "1-mainnet",
            emptyMap(),
            "Unsupported",
            MAccount.AccountType.VIEW,
            null,
            false
        )
        val drained = CompletableDeferred<Unit>()
        AirPushNotifications.unsubscribe(unsupported) { drained.complete(Unit) }
        withTimeout(5000) { drained.await() }
    }
}
