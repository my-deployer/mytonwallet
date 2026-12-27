package io.mywallet.app_air.walletcore.pushNotifications

import android.os.Build
import androidx.core.app.NotificationManagerCompat
import com.squareup.moshi.JsonClass
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.moshi.MoshiBuilder
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod.Notifications.EnrollNewsExperiment
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod.Notifications.SetNewsNotifications.Props
import java.util.TimeZone
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject

@JsonClass(generateAdapter = false)
enum class AgentNewsNotificationMode { Off, Digest, News }
enum class AgentNewsNotificationOutcome { Ok, PermissionDenied, Failed }

enum class AgentNewsFeedView(val value: String) { All("all"), Digests("digests") }

/** The minutes of the hour the digest can come at */
val AGENT_NEWS_DIGEST_MINUTES = listOf(0, 15, 30, 45)

@JsonClass(generateAdapter = true)
data class AgentNewsNotificationState(
    val mode: AgentNewsNotificationMode = AgentNewsNotificationMode.Off,
    val digestHour: Int = 21,
    val digestMinute: Int = 0,
    val lastEnabledMode: AgentNewsNotificationMode = AgentNewsNotificationMode.Digest
)

class AgentNewsNotificationSettings internal constructor(
    private val read: () -> String? = WGlobalStorage::getAgentNewsNotificationSettings,
    private val write: (String) -> Unit = WGlobalStorage::setAgentNewsNotificationSettings,
    private val ensurePushToken: suspend () -> String = AirPushNotifications::ensureToken,
    private val getToken: () -> String? = WGlobalStorage::getPushNotificationsToken,
    private val language: () -> String = WGlobalStorage::getLangCode,
    private val timeZone: () -> String = { TimeZone.getDefault().id },
    private val installation: suspend () -> NewsInstallation? = { null },
    private val supportsChannel: Boolean = false,
    private val canRenew: () -> Boolean = {
        val context = ApplicationContextHolder.applicationContext
        NotificationManagerCompat.from(context).areNotificationsEnabled() &&
            (!supportsChannel || NewsExperiment.channelEnabled(context))
    },
    private val now: () -> Long = System::currentTimeMillis,
    private val setWindow: (Long?) -> Unit = {},
    private val onDisabled: (Long) -> Unit = {},
    private val enroll: suspend (EnrollNewsExperiment.Props) -> JSONObject = {
        WalletCore.call(EnrollNewsExperiment(it))
    },
    private val apply: suspend (Props) -> Boolean = {
        WalletCore.call(ApiMethod.Notifications.SetNewsNotifications(it)).optBoolean("ok")
    }
) {
    companion object {
        val shared by lazy {
            val supportsChannel =
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                    !ApplicationContextHolder.isGramWallet
            AgentNewsNotificationSettings(
                installation = NewsExperiment::installation,
                supportsChannel = supportsChannel,
                setWindow = NewsExperiment::setWindow,
                onDisabled = NewsExperiment::disabled
            )
        }
    }

    private val mutex = Mutex()
    private val stateLock = Any()
    private var currentModeOperation: Any? = null
    private val adapter = MoshiBuilder.build().adapter(AgentNewsNotificationPreferences::class.java)
    private val stored = read()?.let(adapter::fromJson)
    private val mutableState = MutableStateFlow(stored?.state ?: AgentNewsNotificationState())
    val state = mutableState.asStateFlow()
    val mode: AgentNewsNotificationMode get() = state.value.mode
    val digestHour: Int get() = state.value.digestHour
    val digestMinute: Int get() = state.value.digestMinute
    private var lastApplied = stored?.lastApplied
    private var lastAppliedAt = stored?.lastAppliedAt
    private var hasExplicitChoice = stored?.hasExplicitChoice ?: (stored != null)
    private var installationKey = stored?.installationKey
    private var enrollmentToken = stored?.enrollmentToken
    private var pendingToken = stored?.pendingToken
    private var pendingOffAt = stored?.pendingOffAt

    @Volatile
    internal var isEnrolled = stored?.isEnrolled == true
        private set

    suspend fun setMode(mode: AgentNewsNotificationMode): AgentNewsNotificationOutcome {
        val operation = Any()
        mutex.withLock { currentModeOperation = operation }
        return try {
            val preparedToken = when (mode) {
                AgentNewsNotificationMode.Off -> null
                else -> ensurePushToken()
            }
            mutex.withLock {
                if (currentModeOperation !== operation) {
                    return@withLock AgentNewsNotificationOutcome.Failed
                }
                val token = preparedToken ?: tokenForUnsubscribe()
                    ?: return@withLock AgentNewsNotificationOutcome.Failed
                // A keyed opt-out already covers both tokens, even when a transfer is refused.
                if (mode != AgentNewsNotificationMode.Off && !syncRotatedToken(token)) {
                    return@withLock AgentNewsNotificationOutcome.Failed
                }
                if (mode == AgentNewsNotificationMode.Off && isEnrolled &&
                    this.mode != AgentNewsNotificationMode.Off && pendingOffAt == null
                ) {
                    // A lost reply must not turn a manual off into a silent mode update on launch.
                    pendingOffAt = System.currentTimeMillis()
                    save()
                }
                applyRequest(buildRequest(mode, token), mode)
            }
        } catch (error: CancellationException) {
            throw error
        } catch (_: NewsNotificationPermissionDenied) {
            AgentNewsNotificationOutcome.PermissionDenied
        } catch (_: Exception) {
            AgentNewsNotificationOutcome.Failed
        } finally {
            withContext(NonCancellable) {
                mutex.withLock {
                    if (currentModeOperation === operation) currentModeOperation = null
                }
            }
        }
    }

    suspend fun setDigestTime(hour: Int, minute: Int): AgentNewsNotificationOutcome {
        require(hour in 0..23) { "Digest hour must be between 0 and 23" }
        require(minute in AGENT_NEWS_DIGEST_MINUTES) { "Digest minute must be 0, 15, 30 or 45" }
        return mutex.withLock {
            hasExplicitChoice = true
            save { it.copy(digestHour = hour, digestMinute = minute) }
            if (pendingOffAt != null) return@withLock unsubscribe()
            if (mode != AgentNewsNotificationMode.Digest) {
                return@withLock AgentNewsNotificationOutcome.Ok
            }
            val token = getToken() ?: return@withLock AgentNewsNotificationOutcome.Failed
            if (!syncRotatedToken(token)) return@withLock AgentNewsNotificationOutcome.Failed
            applyRequest(buildRequest(mode, token))
        }
    }

    suspend fun reapplyIfNeeded(): AgentNewsNotificationOutcome = mutex.withLock {
        if (currentModeOperation != null) return@withLock AgentNewsNotificationOutcome.Ok
        if (pendingOffAt != null) return@withLock unsubscribe()
        // A server-assigned digest has an enrollment token but no manual request in lastApplied.
        if (mode == AgentNewsNotificationMode.Off && hasExplicitChoice &&
            lastApplied?.mode != "off" && (lastApplied != null || enrollmentToken != null)
        ) {
            return@withLock unsubscribe()
        }
        val token = getToken()
        if (token != null && !hasExplicitChoice) {
            val device = installation()
            if (device != null && (enrollmentToken != null || device.canEnroll)) {
                // A launch must never turn a default digest into a manual subscription, even after an error.
                return@withLock syncEnrollment(device, token)
            }
            if (isEnrolled) return@withLock AgentNewsNotificationOutcome.Failed
        } else if (token != null && !syncRotatedToken(token)) {
            return@withLock AgentNewsNotificationOutcome.Failed
        }
        if (!hasExplicitChoice || mode == AgentNewsNotificationMode.Off) {
            return@withLock AgentNewsNotificationOutcome.Ok
        }
        if (token == null) return@withLock AgentNewsNotificationOutcome.Failed
        val request = buildRequest(mode, token)
        // The backend expires subscriptions 30 days after the last successful registration
        val appliedAt = lastAppliedAt
        if (request == lastApplied && appliedAt != null &&
            now() - appliedAt in 0L until TimeUnit.DAYS.toMillis(1)
        ) {
            return@withLock AgentNewsNotificationOutcome.Ok
        }
        if (!canRenew()) return@withLock AgentNewsNotificationOutcome.PermissionDenied
        applyRequest(request)
    }

    private suspend fun syncRotatedToken(token: String): Boolean {
        if (enrollmentToken == null ||
            (isEnrolled && enrollmentToken == token && pendingToken == null)
        ) {
            return true
        }
        val device = installation() ?: return false
        return syncEnrollment(device, token) == AgentNewsNotificationOutcome.Ok
    }

    private suspend fun syncEnrollment(
        device: NewsInstallation,
        token: String
    ): AgentNewsNotificationOutcome {
        fun request(current: String, previous: String?, explicit: Boolean) =
            EnrollNewsExperiment.Props(
                installationKey = device.key,
                userToken = current,
                previousUserToken = previous,
                langCode = language(),
                digestHour = digestHour,
                digestMinute = digestMinute,
                timeZone = timeZone(),
                isNewInstallation = device.isNew,
                hasExplicitChoice = explicit,
                permissionStatus = if (device.appEnabled) "granted" else "denied",
                newsChannelEnabled = device.channelEnabled,
                supportsNewsChannel = device.supportsChannel
            )
        val result = try {
            val pending = pendingToken
            if (pending != null && pending != token) {
                // Without a predecessor or permission to enroll, this only succeeds if the move committed.
                val probe = enroll(request(pending, previous = null, explicit = true))
                if (!probe.optBoolean("ok")) return AgentNewsNotificationOutcome.Failed
                if (probe.optBoolean("enrolled")) {
                    probe.optLong("observeUntil").takeIf { it > 0 }?.let(setWindow)
                    enrollmentToken = pending
                    isEnrolled = true
                }
                pendingToken = null
                save()
            }
            val previous = enrollmentToken
            if (previous == null) {
                // Buffer taps while the first request is in flight, even if its reply never arrives.
                setWindow(System.currentTimeMillis() + TimeUnit.DAYS.toMillis(14))
                installationKey = device.key
                enrollmentToken = token
                save()
            } else if (previous != token && pendingToken != token) {
                pendingToken = token
                save()
            }
            // A manual selection may recover a lost reply, but it must never start a new assignment.
            val explicit = hasExplicitChoice || currentModeOperation != null
            enroll(request(token, previous?.takeIf { it != token }, explicit))
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            return AgentNewsNotificationOutcome.Failed
        }
        if (!result.optBoolean("ok")) return AgentNewsNotificationOutcome.Failed
        if (!result.optBoolean("enrolled")) {
            pendingToken = null
            if (isEnrolled) {
                save()
                return AgentNewsNotificationOutcome.Failed
            }
            setWindow(null)
            enrollmentToken = null
            save()
            return AgentNewsNotificationOutcome.Ok
        }
        val assigned = AgentNewsNotificationMode.entries.firstOrNull {
            it.name.lowercase() == result.optString("mode")
        } ?: return AgentNewsNotificationOutcome.Failed
        result.optLong("observeUntil").takeIf { it > 0 }?.let(setWindow)
        isEnrolled = true
        pendingToken = null
        enrollmentToken = token
        save { if (hasExplicitChoice) it else it.copy(mode = assigned) }
        return AgentNewsNotificationOutcome.Ok
    }

    internal suspend fun flushObservations() {
        val credentials = mutex.withLock {
            if (!isEnrolled) return
            (installationKey ?: return) to (enrollmentToken ?: return)
        }
        NewsExperiment.flush(credentials.first, credentials.second)
    }

    internal suspend fun reset(): AgentNewsNotificationOutcome = mutex.withLock {
        if (currentModeOperation == null && !hasExplicitChoice && enrollmentToken == null) {
            return@withLock AgentNewsNotificationOutcome.Ok
        }
        currentModeOperation = null
        pendingOffAt = null
        hasExplicitChoice = true
        save {
            it.copy(
                mode = AgentNewsNotificationMode.Off,
                lastEnabledMode = AgentNewsNotificationMode.Digest
            )
        }
        unsubscribe()
    }

    private fun tokenForUnsubscribe() = getToken() ?: enrollmentToken ?: lastApplied?.userToken

    private suspend fun unsubscribe(): AgentNewsNotificationOutcome {
        val token = tokenForUnsubscribe() ?: return AgentNewsNotificationOutcome.Ok
        return applyRequest(
            buildRequest(AgentNewsNotificationMode.Off, token),
            AgentNewsNotificationMode.Off
        )
    }

    private suspend fun applyRequest(
        request: Props,
        selectedMode: AgentNewsNotificationMode = mode
    ): AgentNewsNotificationOutcome = try {
        if (apply(request)) {
            if (selectedMode == AgentNewsNotificationMode.Off) pendingOffAt?.let(onDisabled)
            pendingOffAt = null
            lastApplied = request
            lastAppliedAt = if (selectedMode == AgentNewsNotificationMode.Off) null else now()
            hasExplicitChoice = true
            save {
                val lastEnabled = if (selectedMode == AgentNewsNotificationMode.Off) {
                    it.mode.takeUnless { previous -> previous == AgentNewsNotificationMode.Off }
                        ?: it.lastEnabledMode
                } else {
                    selectedMode
                }
                it.copy(mode = selectedMode, lastEnabledMode = lastEnabled)
            }
            AgentNewsNotificationOutcome.Ok
        } else {
            AgentNewsNotificationOutcome.Failed
        }
    } catch (error: CancellationException) {
        throw error
    } catch (_: Exception) {
        AgentNewsNotificationOutcome.Failed
    }

    private fun buildRequest(mode: AgentNewsNotificationMode, token: String) = Props(
        mode = mode.name.lowercase(),
        userToken = token,
        langCode = language(),
        digestHour = digestHour,
        digestMinute = digestMinute,
        timeZone = timeZone(),
        installationKey = installationKey,
        supportsNewsChannel = supportsChannel
    )

    private fun save(update: (AgentNewsNotificationState) -> AgentNewsNotificationState = { it }) {
        synchronized(stateLock) {
            val value = update(state.value)
            val preferences = AgentNewsNotificationPreferences(
                value,
                lastApplied,
                hasExplicitChoice,
                installationKey,
                enrollmentToken,
                isEnrolled,
                pendingToken,
                pendingOffAt,
                lastAppliedAt
            )
            write(adapter.toJson(preferences))
            mutableState.value = value
        }
    }
}

@JsonClass(generateAdapter = true)
internal data class AgentNewsNotificationPreferences(
    val state: AgentNewsNotificationState,
    val lastApplied: Props? = null,
    val hasExplicitChoice: Boolean? = null,
    val installationKey: String? = null,
    val enrollmentToken: String? = null,
    val isEnrolled: Boolean = false,
    val pendingToken: String? = null,
    val pendingOffAt: Long? = null,
    val lastAppliedAt: Long? = null
)

internal class NewsNotificationPermissionDenied : Exception()
