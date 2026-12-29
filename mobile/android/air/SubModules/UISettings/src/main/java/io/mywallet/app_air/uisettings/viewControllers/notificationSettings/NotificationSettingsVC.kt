package io.mywallet.app_air.uisettings.viewControllers.notificationSettings

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewTreeObserver
import androidx.core.app.NotificationManagerCompat
import androidx.recyclerview.widget.DefaultItemAnimator
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.uiagent.viewControllers.news.AgentNewsNotificationsSettingsCell
import io.mywallet.app_air.uicomponents.R as UIComponentsR
import io.mywallet.app_air.uicomponents.base.WRecyclerViewAdapter
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.commonViews.cells.SwitchCell
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingLocalized
import io.mywallet.app_air.uicomponents.helpers.LinearLayoutManagerAccurateOffset
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WRecyclerView
import io.mywallet.app_air.uisettings.R
import io.mywallet.app_air.uisettings.viewControllers.notificationSettings.cells.NotificationSettingsAccountCell
import io.mywallet.app_air.uisettings.viewControllers.notificationSettings.cells.NotificationSettingsActionCell
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.withLocalizedNumbers
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.utils.IndexPath
import io.mywallet.app_air.walletcontext.utils.WEquatable
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.pushNotifications.AirPushNotifications
import io.mywallet.app_air.walletcore.pushNotifications.WalletNotificationChannels
import io.mywallet.app_air.walletcore.pushNotifications.WalletNotificationGroup
import io.mywallet.app_air.walletcore.pushNotifications.shownNotificationGroups
import io.mywallet.app_air.walletcore.stores.AccountStore
import java.lang.ref.WeakReference
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class NotificationSettingsVC private constructor(
    context: Context,
    private val picker: Boolean,
    private val walletId: String?
) : WViewController(context),
    WRecyclerViewAdapter.WRecyclerViewDataSource,
    WalletCore.EventObserver {
    constructor(context: Context) : this(context, false, null)

    @Suppress("PropertyName")
    override val TAG = "NotificationSettings"
    override val shouldDisplayBottomBar = true

    private enum class Kind(val title: String? = null, val group: WalletNotificationGroup? = null) {
        Wallets("Wallet Notifications"),
        Transactions(group = WalletNotificationGroup.Transactions),
        Rewards(group = WalletNotificationGroup.StakingRewards),
        Futures(group = WalletNotificationGroup.Futures),
        Domains(group = WalletNotificationGroup.DomainExpiry),
        Support("Support Replies"),
        Offers("Product News & Offers"),
        Sounds("Play Sounds"),
        Wallet,
        News,
        Manage,
        Button,
        Hint,
        Gap;

        val cell = WCell.Type(ordinal + 1)
    }

    private data class Row(
        val kind: Kind,
        val id: String = "",
        val checked: Boolean = false,
        val locked: Boolean = false,
        val first: Boolean = false,
        val last: Boolean = false,
        val text: String = ""
    ) : WEquatable<Row> {
        override fun isSame(comparing: WEquatable<*>) =
            comparing is Row && kind == comparing.kind && id == comparing.id
        override fun isChanged(comparing: WEquatable<*>) = this != comparing
    }

    private val scope = MainScope()
    private val notifications = AirPushNotifications
    private val isAllowed get() = NotificationManagerCompat.from(context).areNotificationsEnabled()
    private val accounts get() = WGlobalStorage.accountIds().mapNotNull {
        AccountStore.accountById(it)
    }.filter(notifications::supportsAccount)
    private var rows = emptyList<Row>()
    private var binding = false
    private val rvAdapter =
        WRecyclerViewAdapter(WeakReference(this), Kind.entries.map { it.cell }.toTypedArray())
    private val recyclerView by lazy {
        WRecyclerView(this).apply {
            adapter = rvAdapter
            clipToPadding = false
            layoutManager =
                LinearLayoutManagerAccurateOffset(context).apply { isSmoothScrollbarEnabled = true }
            itemAnimator = DefaultItemAnimator().apply { supportsChangeAnimations = false }
            addOnScrollListener(object : RecyclerView.OnScrollListener() {
                override fun onScrolled(recyclerView: RecyclerView, dx: Int, dy: Int) {
                    if (dy != 0) updateBlurViews(recyclerView)
                }
            })
        }
    }

    override fun setupViews() {
        super.setupViews()
        setNavTitle(
            LocaleController.getString(
                when {
                    picker -> "Manage Wallets"
                    walletId != null -> "Wallet Notifications"
                    else -> "Notifications & Sounds"
                }
            )
        )
        setupNavBar(true)
        navigationBar?.titleLabel?.id = UIComponentsR.id.notifications_title
        rows = makeRows()
        view.addView(recyclerView, ViewGroup.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        scope.launch { notifications.changes.collect { refresh() } }
        WalletCore.registerObserver(this)
        updateTheme()
    }

    private val focusListener = ViewTreeObserver.OnWindowFocusChangeListener { focused ->
        if (focused) refresh()
    }

    override fun onViewAttachedToWindow() {
        super.onViewAttachedToWindow()
        view.viewTreeObserver.addOnWindowFocusChangeListener(focusListener)
    }

    override fun onViewDetachedFromWindow() {
        view.viewTreeObserver.removeOnWindowFocusChangeListener(focusListener)
        super.onViewDetachedFromWindow()
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        if (walletEvent == WalletEvent.FuturesAvailabilityChanged) refresh()
    }

    override fun onDestroy() {
        WalletCore.unregisterObserver(this)
        scope.cancel()
        super.onDestroy()
    }

    override fun viewWillAppear() {
        super.viewWillAppear()
        refresh()
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        recyclerView.setPaddingLocalized(
            ViewConstants.HORIZONTAL_PADDINGS.dp + ViewConstants.ADDITIONAL_TABLET_PADDING +
                systemBarStartInset,
            navigationBar?.calculatedMinHeight ?: 0,
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarEndInset,
            (navigationController?.bottomInset ?: 0) + ViewConstants.GAP.dp
        )
    }

    override fun updateTheme() {
        super.updateTheme()
        view.setBackgroundColor(WColor.SecondaryBackground.color)
        rvAdapter.updateTheme()
    }

    private fun makeRows(): List<Row> = buildList {
        val selected = notifications.enabledIds
        val allowed = isAllowed
        fun gap(id: String) {
            add(Row(Kind.Gap, id))
        }
        fun hint(text: String) {
            add(Row(Kind.Hint, id = text, text = text))
        }
        fun button(id: String, title: String) {
            add(Row(Kind.Button, id, text = LocaleController.getString(title)))
        }
        fun channel(id: String, title: String) {
            if (WalletNotificationChannels.isBlocked(context, id)) {
                gap(id)
                hint(
                    LocaleController.getString(title) + " · " +
                        LocaleController.getString("Notifications are disabled")
                )
                button(id, "Enable in Settings")
            }
        }

        if (picker) {
            val wallets = accounts
            val limit = notifications.MAX_PUSH_NOTIFICATIONS_ACCOUNT_COUNT
            hint(
                LocaleController.getStringWithKeyValues(
                    "Select up to %count% wallets for notifications",
                    listOf("%count%" to limit.toString().withLocalizedNumbers)
                )
            )
            wallets.forEachIndexed { index, account ->
                val enabled = account.accountId in selected
                add(
                    Row(
                        Kind.Wallet,
                        account.accountId,
                        checked = enabled,
                        locked = !allowed || (!enabled && selected.size >= limit),
                        last = index == wallets.lastIndex
                    )
                )
            }
        } else if (walletId != null) {
            val wallet = AccountStore.accountById(walletId) ?: return@buildList
            add(Row(Kind.Wallet, walletId, first = true, last = true))
            gap("categories")
            val groups = wallet.shownNotificationGroups()
            groups.forEachIndexed { index, group ->
                add(
                    Row(
                        Kind.entries.first { it.group == group },
                        checked = group.isEnabled(walletId),
                        first = index == 0,
                        last = index == groups.lastIndex
                    )
                )
            }
            groups.forEach { channel(it.channel, it.title) }
        } else {
            if (!allowed) {
                hint(LocaleController.getString("Notifications are disabled"))
                button("permission", "Enable Notifications")
                gap("permission")
            }
            val wallets = accounts
            if (wallets.isNotEmpty()) {
                val active = wallets.filter { it.accountId in selected && allowed }
                add(
                    Row(
                        Kind.Wallets,
                        checked = active.isNotEmpty(),
                        first = true,
                        last = active.isEmpty()
                    )
                )
                if (active.isNotEmpty()) {
                    active.forEach { add(Row(Kind.Wallet, it.accountId)) }
                    val title = LocaleController.getString("Manage Wallets")
                    add(Row(Kind.Manage, "manage", text = title))
                }
            }
            add(Row(Kind.News))
            gap("device")
            add(Row(Kind.Support, checked = WGlobalStorage.supportRepliesEnabled, first = true))
            add(Row(Kind.Offers, checked = WGlobalStorage.notificationOffersEnabled))
            add(
                Row(
                    Kind.Sounds,
                    checked = WGlobalStorage.getAreSoundsActive(),
                    last = Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                )
            )
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) button("system", "Open Settings")
            channel(WalletNotificationChannels.OFFERS, "Product News & Offers")
        }
        if (notifications.needsRetry) {
            gap("retry")
            hint(LocaleController.getString("Changes haven’t synced yet"))
            button("retry", "Retry")
        }
    }

    private fun refresh() {
        val before = rows
        rows = makeRows()
        if (before == rows) return
        if (!recyclerView.isLaidOut) {
            rvAdapter.reloadData()
        } else {
            rvAdapter.applyChanges(before, rows, 0, forceReloadFirstAndLast = false)
        }
    }

    override fun recyclerViewNumberOfSections(rv: RecyclerView) = 1
    override fun recyclerViewNumberOfItems(rv: RecyclerView, section: Int) = rows.size
    override fun recyclerViewCellType(rv: RecyclerView, indexPath: IndexPath) =
        rows[indexPath.row].kind.cell

    override fun recyclerViewCellView(rv: RecyclerView, cellType: WCell.Type): WCell {
        val kind = Kind.entries.first { it.cell == cellType }
        return when (kind) {
            Kind.Wallet -> NotificationSettingsAccountCell(
                context,
                if (picker) R.id.notifications_wallet_option else R.id.notifications_wallet
            ).apply {
                onTap = { account, checked ->
                    val id = account.accountId
                    if (picker) {
                        val ids = notifications.enabledIds
                        notifications.selectAccounts(if (checked) ids + id else ids - id)
                        refresh()
                    } else if (walletId == null) {
                        push(NotificationSettingsVC(context, false, id))
                    }
                }
            }

            Kind.News -> AgentNewsNotificationsSettingsCell(
                context,
                onError = { showError(MBridgeError.Type.UNEXPECTED_ERROR) },
                onOpenNotificationSettings = { openSettings() }
            )

            Kind.Manage -> NotificationSettingsActionCell(
                context,
                R.id.notifications_manage_wallets
            )

            Kind.Button, Kind.Hint -> NotificationSettingsActionCell(context)

            Kind.Gap -> WCell(context, ViewGroup.LayoutParams(MATCH_PARENT, ViewConstants.GAP.dp))

            else -> SwitchCell(
                context,
                LocaleController.getString(kind.group?.title ?: requireNotNull(kind.title)),
                false,
                switchViewId = when (kind) {
                    Kind.Offers -> R.id.notifications_marketing
                    Kind.Sounds -> R.id.notifications_play_sounds
                    Kind.Wallets -> R.id.notifications_wallets
                    Kind.Transactions -> R.id.notifications_transactions
                    Kind.Rewards -> R.id.notifications_staking_rewards
                    Kind.Futures -> R.id.notifications_futures
                    Kind.Domains -> R.id.notifications_domain_expiry
                    else -> null
                }
            ) { enabled ->
                if (!binding) change(kind, enabled)
            }.apply { layoutParams.height = 50.dp }
        }
    }

    override fun recyclerViewConfigureCell(
        rv: RecyclerView,
        cellHolder: WCell.Holder,
        indexPath: IndexPath
    ) {
        val row = rows[indexPath.row]
        when (val cell = cellHolder.cell) {
            is NotificationSettingsAccountCell -> {
                val account = AccountStore.accountById(row.id) ?: return
                cell.configure(
                    account,
                    row.checked,
                    row.locked,
                    row.first,
                    row.last,
                    picker,
                    cell.isShown
                )
            }

            is AgentNewsNotificationsSettingsCell -> cell.configure()

            is NotificationSettingsActionCell -> {
                val action = if (row.kind == Kind.Hint) {
                    null
                } else {
                    { activate(row.id) }
                }
                cell.configure(row.text, action)
            }

            is SwitchCell -> {
                binding = true
                cell.isFirst = row.first
                cell.isLast = row.last
                cell.isChecked = row.checked
                cell.updateTheme()
                binding = false
            }
        }
    }

    private fun change(kind: Kind, enabled: Boolean) {
        when (kind) {
            Kind.Wallets -> if (enabled && !isAllowed) {
                val index = rows.indexOfFirst { it.kind == Kind.Wallets }
                if (index >= 0) rvAdapter.notifyItemChanged(index)
                requestPermission()
                return
            } else {
                notifications.setWalletNotifications(enabled, accounts)
            }

            Kind.Support -> notifications.setSupportReplies(enabled)

            Kind.Offers -> notifications.setOffers(enabled)

            Kind.Sounds -> WGlobalStorage.setAreSoundsActive(enabled)

            else -> notifications.setGroup(
                requireNotNull(walletId),
                requireNotNull(kind.group),
                enabled
            )
        }
        refresh()
    }

    private fun activate(id: String) {
        when (id) {
            "permission" -> requestPermission()
            "manage" -> push(NotificationSettingsVC(context, true, null))
            "system" -> openSettings()
            "retry" -> notifications.retry()
            else -> openSettings(id)
        }
    }

    private fun requestPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            openSettings()
            return
        }
        window?.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS)) { _, results ->
            if (results.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
                if (notifications.enabledIds.isEmpty()) {
                    notifications.setWalletNotifications(true, accounts)
                } else {
                    notifications.register(subscribePreviousAccountsIfEmpty = false)
                }
                refresh()
            } else {
                openSettings()
            }
        }
    }

    private fun openSettings(channel: String? = null) {
        val details =
            Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", context.packageName, null)
            )
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val action = if (channel ==
                null
            ) {
                Settings.ACTION_APP_NOTIFICATION_SETTINGS
            } else {
                Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS
            }
            Intent(action).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName).apply {
                if (channel != null) putExtra(Settings.EXTRA_CHANNEL_ID, channel)
            }
        } else {
            details
        }
        try {
            window?.startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            window?.startActivity(details)
        }
    }
}
