package io.mywallet.app_air.walletcore.pushNotifications

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcontext.helpers.LaunchConfig
import io.mywallet.app_air.walletcontext.installationStorage.WInstallationStorage
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod.Notifications.ReportNewsExperimentEvents
import java.security.MessageDigest
import kotlin.coroutines.resume
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal data class NewsInstallation(
    val key: String,
    val isNew: Boolean,
    val appEnabled: Boolean,
    val channelEnabled: Boolean,
    val supportsChannel: Boolean
) {
    val canEnroll get() = isNew && appEnabled && channelEnabled
}

/** Notification taps and system broadcasts can precede the wallet, the JS bridge and even unlock. */
object NewsExperiment {
    internal const val CHANNEL = "mypulse_news"
    private const val UNTIL = "until"
    private val sending = Mutex()
    private val deliveryPattern =
        Regex("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")
    private val digestPattern = Regex("[!-~]{1,128}")

    private fun preferences(context: Context) =
        context.getSharedPreferences("mypulse-digest-v1", Context.MODE_PRIVATE)

    fun channelEnabled(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
        val manager = context.getSystemService(NotificationManager::class.java)
        val channel = manager.getNotificationChannel(CHANNEL) ?: return false
        return channel.importance != NotificationManager.IMPORTANCE_NONE
    }

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val name = "MyPulse · ${LocaleController.getString("News")}"
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, name, NotificationManager.IMPORTANCE_DEFAULT)
        )
    }

    fun openChannelSettings(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        ensureChannel(context)
        context.startActivity(
            Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                .putExtra(Settings.EXTRA_CHANNEL_ID, CHANNEL)
        )
    }

    internal suspend fun installation(): NewsInstallation? {
        val context = ApplicationContextHolder.applicationContext
        if (ApplicationContextHolder.isGramWallet) return null
        val isNew = LaunchConfig.isNewsExperimentInstall(context)
        if (!isNew) return null
        val id = suspendCancellableCoroutine<String?> { continuation ->
            val queued = WInstallationStorage.enqueue {
                continuation.resume(
                    runCatching {
                        WInstallationStorage.ensureOpen(context)
                        WInstallationStorage.installationId()
                    }.getOrNull()
                )
            }
            if (!queued) continuation.resume(null)
        } ?: return null
        val key = MessageDigest.getInstance("SHA-256")
            .digest("mypulse-digest-v1:$id".toByteArray()).toHexString()
        return NewsInstallation(
            key,
            isNew,
            NotificationManagerCompat.from(context).areNotificationsEnabled(),
            channelEnabled(context),
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
        )
    }

    @Synchronized
    internal fun setWindow(until: Long?) {
        val prefs = preferences(ApplicationContextHolder.applicationContext)
        if (until == null) {
            // The server excluded this installation. Nothing from the tentative window can be sent.
            prefs.edit().clear().apply()
        } else if (prefs.getLong(UNTIL, 0) != until) {
            prefs.edit().putLong(UNTIL, until).apply()
        }
    }

    internal fun observe(context: Context) {
        val kind = when {
            !NotificationManagerCompat.from(context).areNotificationsEnabled() -> "app_blocked"
            !channelEnabled(context) -> "channel_blocked"
            else -> "enabled"
        }
        record(context, kind)
    }

    internal fun disabled(observedAt: Long) {
        val context = ApplicationContextHolder.applicationContext
        if (NotificationManagerCompat.from(context).areNotificationsEnabled()) {
            record(context, "news_disabled", observedAt)
        }
    }

    @JvmStatic
    fun opened(context: Context, deliveryId: String) {
        if (deliveryPattern.matches(deliveryId)) record(context, "digest_push_opened:$deliveryId")
    }

    fun viewed(context: Context, digestId: String): Boolean =
        digestPattern.matches(digestId) && record(context, "digest_viewed:$digestId") &&
            AgentNewsNotificationSettings.shared.isEnrolled

    // The same natural keys deduplicate on the server. Keep pending observations until a successful response.
    @Synchronized
    private fun record(
        context: Context,
        event: String,
        observedAt: Long = System.currentTimeMillis()
    ): Boolean {
        val prefs = preferences(context)
        if (observedAt >= prefs.getLong(UNTIL, 0)) return false
        if (!prefs.contains(event)) {
            prefs.edit().putLong(event, observedAt).apply()
            AirPushNotifications.flushNewsEvents()
        }
        return true
    }

    internal suspend fun flush(key: String, token: String) = sending.withLock {
        val prefs = preferences(ApplicationContextHolder.applicationContext)
        val pending = prefs.all.filter { (name, value) ->
            name != UNTIL && value is Long &&
                value > 0L
        }
        for (batch in pending.entries.chunked(64)) {
            val events = batch.map { (name, time) ->
                val kind = name.substringBefore(':')
                val id = name.substringAfter(':')
                ReportNewsExperimentEvents.Event(
                    kind,
                    time as Long,
                    deliveryId = id.takeIf { kind == "digest_push_opened" },
                    digestId = id.takeIf { kind == "digest_viewed" }
                )
            }
            val props = ReportNewsExperimentEvents.Props(key, token, events)
            val result = try {
                WalletCore.call(ReportNewsExperimentEvents(props))
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                break
            }
            val accepted = result.optJSONArray("accepted")
            if (!result.optBoolean("ok") && accepted == null) break
            val editor = prefs.edit()
            if (accepted == null) {
                for ((name, _) in batch) editor.putLong(name, 0L)
            } else {
                for (i in 0 until accepted.length()) {
                    val entry = batch.getOrNull(accepted.optInt(i, -1)) ?: continue
                    editor.putLong(entry.key, 0L)
                }
                result.optJSONArray("rejected")?.let { rejected ->
                    for (i in 0 until rejected.length()) {
                        val entry = batch.getOrNull(rejected.optInt(i, -1)) ?: continue
                        editor.remove(entry.key)
                    }
                }
            }
            editor.apply()
        }
    }
}

class NewsNotificationReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
        when (intent.action) {
            NotificationManager.ACTION_APP_BLOCK_STATE_CHANGED -> Unit

            NotificationManager.ACTION_NOTIFICATION_CHANNEL_BLOCK_STATE_CHANGED ->
                if (intent.getStringExtra(NotificationManager.EXTRA_NOTIFICATION_CHANNEL_ID) !=
                    NewsExperiment.CHANNEL
                ) {
                    return
                }

            else -> return
        }
        NewsExperiment.observe(context)
    }
}
