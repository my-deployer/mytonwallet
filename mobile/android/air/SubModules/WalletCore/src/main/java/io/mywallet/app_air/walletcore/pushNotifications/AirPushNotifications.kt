package io.mywallet.app_air.walletcore.pushNotifications

import android.app.NotificationManager
import android.content.Context
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.messaging.FirebaseMessaging
import io.mywallet.app_air.walletbasecontext.logger.LogMessage
import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcontext.WalletContextManager
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

object AirPushNotifications {
    const val MAX_PUSH_NOTIFICATIONS_ACCOUNT_COUNT = 3

    /**
     * Keeps FCM notifications posted by this process. `MainActivity` admits a push payload only
     * from a launch this app's own package started, and a tap on a notification delegated to Play
     * services comes from Play services. The manifest meta-data covers fresh installs; this call
     * also clears a delegate set before it. No-op below Android 10.
     */
    @JvmStatic
    fun disableNotificationDelegation(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
        val notificationManager = context.getSystemService(NotificationManager::class.java)
        if (notificationManager.notificationDelegate == "com.google.android.gms") {
            notificationManager.setNotificationDelegate(null)
        }
    }

    // FCM issued a token before the app read its storage, which the token waits for
    private var hasPendingTokenRefresh = false

    /**
     * Registers a token FCM issued, as at once as the app's storage allows: one issued before the app read it, as at a
     * cold start, goes once it has, whether or not the user allows notifications, as one issued later does.
     */
    fun onNewToken() {
        val isReady = synchronized(this) {
            WGlobalStorage.isInitialized.also { if (!it) hasPendingTokenRefresh = true }
        }
        if (isReady) register(subscribePreviousAccountsIfEmpty = false)
    }

    /**
     * Registers a token FCM issued before the app read its storage, now that it has, once the bridge can also take the
     * previous token's subscriptions away
     */
    fun onStorageReady() {
        val isPending = synchronized(this) {
            hasPendingTokenRefresh.also { hasPendingTokenRefresh = false }
        }
        if (!isPending) return
        WalletCore.doOnBridgeReady {
            register(subscribePreviousAccountsIfEmpty = false)
        }
    }

    fun register(subscribePreviousAccountsIfEmpty: Boolean) {
        notificationScope.launch {
            val token = try {
                fetchToken()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                if (WGlobalStorage.isInitialized) {
                    walletSyncFailed = true
                    updates.tryEmit(Unit)
                }
                Logger.w(
                    Logger.LogTag.AIR_APPLICATION,
                    LogMessage.Builder()
                        .append(
                            "register: Failed to fetch FCM token",
                            LogMessage.MessagePartPrivacy.PUBLIC
                        )
                        .append(error, LogMessage.MessagePartPrivacy.REDACTED)
                        .build()
                )
                return@launch
            }
            updateToken(token, subscribePreviousAccountsIfEmpty)
        }
    }

    internal suspend fun ensureToken(): String = withContext(Dispatchers.Main.immediate) {
        ensureNotificationPermission()
        val token = fetchToken()
        withQueue { updateTokenLocked(token) }
        WalletCore.doOnBridgeReady {
            resubscribeAll(subscribePreviousAccountsIfEmpty = false)
            registerSupportPushToken()
            registerOperationWakeTarget()
        }
        token
    }

    private suspend fun ensureNotificationPermission() {
        val context = ApplicationContextHolder.applicationContext
        if (NotificationManagerCompat.from(context).areNotificationsEnabled()) return
        val delegate = WalletContextManager.delegate?.get() ?: error("No permission request host")
        val isGranted = suspendCancellableCoroutine { continuation ->
            delegate.requestNotificationPermission { isGranted ->
                if (continuation.isActive) continuation.resume(isGranted)
            }
        }
        if (!isGranted || !NotificationManagerCompat.from(context).areNotificationsEnabled()) {
            throw NewsNotificationPermissionDenied()
        }
    }

    private suspend fun fetchToken(): String {
        FirebaseMessaging.getInstance().isAutoInitEnabled = true
        return suspendCancellableCoroutine { continuation ->
            FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                if (!continuation.isActive) return@addOnCompleteListener
                val token = if (task.isSuccessful) task.result else null
                if (token != null) {
                    continuation.resume(token)
                } else {
                    continuation.resumeWithException(
                        task.exception ?: IllegalStateException("No push token")
                    )
                }
            }
        }
    }

    fun refreshNewsSubscription() {
        WalletCore.doOnBridgeReady {
            notificationScope.launch {
                val settings = AgentNewsNotificationSettings.shared
                if (settings.isEnrolled) {
                    NewsExperiment.observe(
                        ApplicationContextHolder.applicationContext
                    )
                }
                settings.reapplyIfNeeded()
                settings.flushObservations()
            }
        }
    }

    internal fun flushNewsEvents() {
        if (!WGlobalStorage.isInitialized || !WalletCore.isBridgeReady) return
        notificationScope.launch {
            AgentNewsNotificationSettings.shared.flushObservations()
        }
    }

    private val notificationScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutex = Mutex()

    // Helper function to ensure sequential execution
    private suspend fun <T> withQueue(block: suspend () -> T): T = mutex.withLock {
        block()
    }

    private suspend fun updateToken(newToken: String, subscribePreviousAccountsIfEmpty: Boolean) {
        withQueue { updateTokenLocked(newToken) }
        withContext(Dispatchers.Main.immediate) {
            WalletCore.doOnBridgeReady {
                resubscribeAll(subscribePreviousAccountsIfEmpty)
                refreshNewsSubscription()
                registerSupportPushToken()
                registerOperationWakeTarget()
            }
        }
    }

    // The SDK keeps the token and gives it to support once a support request of the user is open. Called on the main
    // thread, as the bridge is, so the SDK gets the tokens in the order they were stored and the newest goes last.
    private fun registerSupportPushToken() {
        val token = if (WGlobalStorage.supportRepliesEnabled) {
            WGlobalStorage.getPushNotificationsToken() ?: return
        } else {
            null
        }
        WalletCore.call(ApiMethod.AgentV2.SetSupportPushToken(token)) { _, error ->
            if (WGlobalStorage.supportRepliesEnabled == (token != null) &&
                (token == null || token == WGlobalStorage.getPushNotificationsToken())
            ) {
                supportSyncFailed = error != null
                updates.tryEmit(Unit)
            }
        }
    }

    fun setSupportReplies(enabled: Boolean) {
        WGlobalStorage.supportRepliesEnabled = enabled
        if (enabled && WGlobalStorage.getPushNotificationsToken() == null) {
            register(subscribePreviousAccountsIfEmpty = false)
        } else {
            registerSupportPushToken()
        }
    }

    /** The SDK holds the wake target in memory only, so every bridge gets it once it is ready */
    fun onBridgeReady() {
        registerOperationWakeTarget()
        syncPreferencesIfNeeded()
    }

    // Where the backend wakes the app when a step of an operation it started stalls. Called on the main thread, as
    // `registerSupportPushToken` is, so the newest token goes last.
    private fun registerOperationWakeTarget() {
        val token = WGlobalStorage.getPushNotificationsToken() ?: return
        WalletCore.call(ApiMethod.Operations.SetWakeTarget(token)) { _, _ -> }
    }

    private suspend fun updateTokenLocked(newToken: String) {
        val prevToken = WGlobalStorage.getPushNotificationsToken()
        if (newToken == prevToken) return
        WGlobalStorage.setPushNotificationsToken(newToken)

        val prevAccounts = WGlobalStorage.getPushNotificationsEnabledAccounts()
        val prevAccountIds = prevAccounts.orEmpty()
        if (!prevToken.isNullOrEmpty() && prevAccountIds.isNotEmpty()) {
            try {
                WalletCore.call(
                    ApiMethod.Notifications.UnsubscribeNotifications(
                        ApiMethod.Notifications.UnsubscribeNotifications.Props(
                            prevToken,
                            prevAccountIds
                        )
                    )
                )
            } catch (_: Throwable) {
            }
        }
    }

    private val updates = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    val changes = updates.asSharedFlow()

    @Volatile private var walletSyncFailed = false

    @Volatile private var supportSyncFailed = false
    val needsRetry get() = walletSyncFailed || supportSyncFailed

    val enabledIds: List<String>
        get() = WGlobalStorage.getPushNotificationsEnabledAccounts().orEmpty()

    fun setWalletNotifications(enabled: Boolean, accounts: List<MAccount>) {
        val ids = accounts.filter(::supportsAccount).map { it.accountId }
        val paused = WGlobalStorage.pausedNotificationAccounts.filter { it in ids }
        selectAccounts(
            if (enabled) {
                paused.ifEmpty {
                    ids.take(MAX_PUSH_NOTIFICATIONS_ACCOUNT_COUNT)
                }
            } else {
                emptyList()
            }
        )
    }

    @Synchronized
    fun selectAccounts(ids: List<String>) {
        val selected = ids.distinct().take(MAX_PUSH_NOTIFICATIONS_ACCOUNT_COUNT)
        if (selected == enabledIds) return
        WGlobalStorage.pausedNotificationAccounts =
            if (selected.isEmpty()) enabledIds else emptyList()
        WGlobalStorage.setPushNotificationAccounts(selected)
        refreshSubscriptions()
    }

    fun setGroup(accountId: String, group: WalletNotificationGroup, enabled: Boolean) {
        if (accountId !in enabledIds) return
        WGlobalStorage.setWalletNotificationEnabled(accountId, group.channel, enabled)
        refreshSubscriptions()
    }

    @Synchronized
    fun setOffers(enabled: Boolean) {
        saveOffers(enabled)
        refreshSubscriptions()
    }

    private fun saveOffers(enabled: Boolean) {
        // A later choice replaces the pending one only when the server confirms it.
        val isPending = WGlobalStorage.isNotificationResetPending ||
            (!enabled && WGlobalStorage.getPushNotificationsToken() != null)
        WGlobalStorage.setNotificationOffers(enabled, isPending)
    }

    fun retry() {
        if (WGlobalStorage.getPushNotificationsToken() == null) {
            register(subscribePreviousAccountsIfEmpty = false)
            return
        }
        refreshSubscriptions()
        registerSupportPushToken()
    }

    fun refreshSubscriptions() {
        if (WGlobalStorage.getPushNotificationsToken() == null) {
            register(subscribePreviousAccountsIfEmpty = false)
        } else {
            resubscribeAll(subscribePreviousAccountsIfEmpty = false)
        }
    }

    @Synchronized
    private fun selectDefaultsIfNeeded() {
        if (enabledIds.isNotEmpty() ||
            WGlobalStorage.pausedNotificationAccounts.isNotEmpty()
        ) {
            return
        }
        val accounts = WalletCore.getAllAccounts().filter(::supportsAccount)
        val active = accounts.find { it.accountId == WGlobalStorage.getActiveAccountId() }
        val first = accounts.take(MAX_PUSH_NOTIFICATIONS_ACCOUNT_COUNT)
        val selected = if (active == null || active in first) first else first.dropLast(1) + active
        WGlobalStorage.setPushNotificationAccounts(selected.map { it.accountId })
    }

    private fun readPermission(): Boolean? = WalletCore.bridge?.context?.let {
        NotificationManagerCompat.from(it).areNotificationsEnabled()
    }

    fun syncPreferencesIfNeeded(checkPermission: () -> Boolean? = ::readPermission) {
        resubscribeAll(subscribePreviousAccountsIfEmpty = false, checkPermission = checkPermission)
    }

    private fun resubscribeAll(
        subscribePreviousAccountsIfEmpty: Boolean,
        added: MAccount? = null,
        checkPermission: (() -> Boolean?)? = null
    ) {
        notificationScope.launch {
            withQueue {
                val token = WGlobalStorage.getPushNotificationsToken() ?: return@withQueue
                try {
                    val permission = (checkPermission ?: ::readPermission)()
                    if (checkPermission != null && !WGlobalStorage.isNotificationResetPending) {
                        val confirmed = WGlobalStorage.confirmedNotificationPermission
                        if (permission == null) return@withQueue
                        if (permission == confirmed && !walletSyncFailed) return@withQueue
                    }

                    if (subscribePreviousAccountsIfEmpty) selectDefaultsIfNeeded()
                    walletSyncFailed = !sendSelection(token, added, permission)
                } catch (error: CancellationException) {
                    throw error
                } catch (_: Exception) {
                    walletSyncFailed = true
                }
                updates.tryEmit(Unit)
            }
        }
    }

    // Read the latest choices inside the token queue. A reply for a previous selection cannot
    // restore an account the user has since cleared, removed or reset.
    private suspend fun sendSelection(
        token: String,
        added: MAccount?,
        permission: Boolean? = readPermission()
    ): Boolean {
        val selected = enabledIds
        val offers = WGlobalStorage.notificationOffersEnabled
        val accounts = if (permission == false) {
            emptyList()
        } else {
            selected.map { id ->
                added?.takeIf { it.accountId == id } ?: storedAccount(id) ?: return false
            }.filter(::supportsAccount)
        }
        val ids = accounts.map { it.accountId }

        // The server might apply the change even if the reply is lost.
        val confirmed = WGlobalStorage.confirmedNotificationPermission
        if (confirmed != null && permission != confirmed) {
            WGlobalStorage.confirmedNotificationPermission = null
        }

        val response = WalletCore.call(
            ApiMethod.Notifications.SubscribeNotifications(
                ApiMethod.Notifications.SubscribeNotifications.Props(
                    userToken = token,
                    accountIds = ids,
                    langCode = WGlobalStorage.getLangCode(),
                    accountTitles = accounts.associate { it.accountId to it.name },
                    preferencesByAccountId = ids.associateWith(::walletNotificationPreferences),
                    isMarketingEnabled = offers,
                    permissionStatus = permission?.let { if (it) "granted" else "denied" }
                )
            )
        )
        if (!response.optBoolean("ok") ||
            !response.optBoolean("arePreferencesApplied")
        ) {
            return false
        }
        val accepted = response.optJSONArray("accountIds") ?: return false
        val acceptedIds = List(accepted.length()) { accepted.getString(it) }.toSet()
        synchronized(this) {
            if (selected == enabledIds && token == WGlobalStorage.getPushNotificationsToken() &&
                offers == WGlobalStorage.notificationOffersEnabled
            ) {
                if (WGlobalStorage.isNotificationResetPending) {
                    WGlobalStorage.setNotificationOffers(offers, isResetPending = false)
                }
                if (permission != null && permission != confirmed) {
                    WGlobalStorage.confirmedNotificationPermission = permission
                }
                if (permission != false) {
                    WGlobalStorage.setPushNotificationAccounts(
                        ids.filter { it in acceptedIds && WGlobalStorage.getAccount(it) != null }
                    )
                }
            }
        }
        return true
    }

    fun subscribe(accountId: String, ignoreIfLimitReached: Boolean) {
        storedAccount(accountId)?.let { subscribe(it, ignoreIfLimitReached) }
    }

    @Synchronized
    fun subscribe(account: MAccount, ignoreIfLimitReached: Boolean) {
        if (!supportsAccount(account) || WGlobalStorage.getPushNotificationsToken() == null) return
        val selected = enabledIds
        if (account.accountId in selected ||
            WGlobalStorage.pausedNotificationAccounts.isNotEmpty()
        ) {
            return
        }
        if (selected.size >= MAX_PUSH_NOTIFICATIONS_ACCOUNT_COUNT && ignoreIfLimitReached) return
        WGlobalStorage.setPushNotificationAccounts(
            selected.take(MAX_PUSH_NOTIFICATIONS_ACCOUNT_COUNT - 1) + account.accountId
        )
        resubscribeAll(subscribePreviousAccountsIfEmpty = false, added = account)
    }

    fun accountNameChanged(account: MAccount) {
        if (account.accountId in
            enabledIds
        ) {
            resubscribeAll(subscribePreviousAccountsIfEmpty = false, added = account)
        }
    }

    fun unsubscribe(account: MAccount, onCompletion: ((success: Boolean) -> Unit)? = null) {
        notificationScope.launch {
            withQueue {
                if (account.accountId !in enabledIds) {
                    onCompletion?.invoke(true)
                    return@withQueue
                }
                WGlobalStorage.removePushNotificationAccount(account.accountId)
                val token = WGlobalStorage.getPushNotificationsToken()
                walletSyncFailed =
                    token == null || !runCatching { sendSelection(token, null) }.getOrDefault(false)
                updates.tryEmit(Unit)
                onCompletion?.invoke(!walletSyncFailed)
            }
        }
    }

    @Synchronized
    fun clearAccounts(shouldResetNews: Boolean = false, shouldResetOffers: Boolean = false) {
        WGlobalStorage.setPushNotificationAccounts(emptyList())
        WGlobalStorage.pausedNotificationAccounts = emptyList()
        if (shouldResetOffers) {
            saveOffers(false)
            syncPreferencesIfNeeded()
        }
        if (shouldResetNews) {
            notificationScope.launch {
                AgentNewsNotificationSettings.shared.reset()
            }
        }
    }

    fun supportsAccount(account: MAccount): Boolean = account.notificationGroups.isNotEmpty()

    private fun storedAccount(accountId: String): MAccount? =
        WGlobalStorage.getAccount(accountId)?.let { MAccount(accountId, it) }
}
