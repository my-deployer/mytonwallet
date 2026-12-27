package io.mywallet.app_air.walletcore.pushNotifications

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.stores.ConfigStore

/** One wallet switch can control several delivery keys, with one Android channel across wallets. */
enum class WalletNotificationGroup(
    val title: String,
    val channel: String,
    vararg val keys: String
) {
    Transactions(
        "Transactions",
        "wallet_transactions",
        "incomingTransfers",
        "outgoingTransfers",
        "swaps",
        "nfts",
        "stakingActivity",
        "otherActivity"
    ),
    StakingRewards("Staking Rewards", "wallet_staking_rewards", "stakingRewards"),
    Futures("Futures", "wallet_futures", "liquidationWarnings", "liquidations"),
    DomainExpiry("Domain Expiry", "wallet_domain_expiry", "domainExpiry");

    fun isEnabled(accountId: String): Boolean =
        WGlobalStorage.isWalletNotificationEnabled(accountId, channel)
}

val MAccount.notificationGroups: List<WalletNotificationGroup>
    get() {
        if (isTemporary) return emptyList()
        val supported = byChain.keys.mapNotNull(MBlockchain::valueOfOrNull)
            .filter { network in it.pushNotificationNetworks }
            .flatMap { it.config?.notificationGroups.orEmpty() }
        return WalletNotificationGroup.entries.filter { it in supported }
    }

/** The switches to offer: a wallet supports Futures by its networks, but the backend decides who gets the feature. */
fun MAccount.shownNotificationGroups(
    isFuturesEnabled: Boolean = ConfigStore.isFuturesEnabled
): List<WalletNotificationGroup> =
    notificationGroups.filter { it != WalletNotificationGroup.Futures || isFuturesEnabled }

internal fun walletNotificationPreferences(accountId: String): Map<String, Boolean> = buildMap {
    for (group in WalletNotificationGroup.entries) {
        val enabled = group.isEnabled(accountId)
        for (key in group.keys) put(key, enabled)
    }
}

object WalletNotificationChannels {
    const val OFFERS = "wallet_offers"

    fun ensure(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java)
        // Do not turn notifications back on when splitting the original FCM channel.
        val legacy = manager.getNotificationChannel("fcm_fallback_notification_channel")
        val importance = legacy?.importance ?: NotificationManager.IMPORTANCE_DEFAULT
        fun register(id: String, title: String) {
            val name = LocaleController.getString(title)
            val existing = manager.getNotificationChannel(id)
            if (existing != null) {
                if (existing.name != name) {
                    existing.name = name
                    manager.createNotificationChannel(existing)
                }
                return
            }
            val channel = NotificationChannel(id, name, importance)
            if (legacy != null) {
                channel.setSound(legacy.sound, legacy.audioAttributes)
                channel.enableVibration(legacy.shouldVibrate())
            }
            manager.createNotificationChannel(channel)
        }
        for (group in WalletNotificationGroup.entries) {
            // The system settings list every channel for good, so Futures gets one only once the feature is on
            val isShown = group != WalletNotificationGroup.Futures ||
                ConfigStore.isFuturesEnabled ||
                manager.getNotificationChannel(group.channel) != null
            if (isShown) register(group.channel, group.title)
        }
        register(OFFERS, "Product News & Offers")
    }

    fun isBlocked(context: Context, channel: String): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
        val manager = context.getSystemService(NotificationManager::class.java)
        return manager.getNotificationChannel(channel)?.importance ==
            NotificationManager.IMPORTANCE_NONE
    }
}
