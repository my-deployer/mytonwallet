package io.mywallet.app_air.uibrowser.search

import android.content.Context
import io.mywallet.app_air.icons.R
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.helpers.HomeToolbarActions
import io.mywallet.app_air.uisettings.viewControllers.security.SecurityVC
import io.mywallet.app_air.uisettings.viewControllers.subwallets.makeSubwalletsScreen
import io.mywallet.app_air.walletbasecontext.APP_SCHEME
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.models.MToolbarItem
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.DappsStore
import io.mywallet.app_air.walletcore.stores.NftStore

/** An action of Home or a Settings screen that the search finds. [id] stays, as search selections are stored by it. */
internal class AppSearchEntry(
    val id: String,
    val isAction: Boolean,
    val iconRes: Int,
    val gradientIndex: Int = 0,
    val route: Route,
    private val titleKey: String,
    private val subtitleKey: String? = null,
    private val aliasKeys: List<String> = emptyList(),
    private val keywords: List<String> = emptyList(),
    val isAvailable: () -> Boolean = { true }
) {
    sealed interface Route {
        class Deeplink(path: String) : Route {
            val link = "$APP_SCHEME://$path"
        }

        /** A screen no link opens, pushed inside Settings */
        class SettingsScreen(val make: (Context) -> WViewController) : Route

        /** The QR scanner of Home */
        data object Scanner : Route
    }

    val title: String get() = LocaleController.getString(titleKey)
    val subtitle: String? get() = subtitleKey?.let { LocaleController.getString(it) }

    /** The English names find an entry in every language */
    val fields: List<SearchField>
        get() = buildList {
            add(SearchField(title, SearchFieldKind.TITLE))
            for (key in listOf(titleKey) + aliasKeys) {
                add(SearchField(key, SearchFieldKind.ALIAS))
                add(SearchField(LocaleController.getString(key), SearchFieldKind.ALIAS))
            }
            keywords.forEach { add(SearchField(it, SearchFieldKind.KEYWORD)) }
            subtitle?.let { add(SearchField(it, SearchFieldKind.DESCRIPTION)) }
        }.distinct()
}

internal object AppSearchEntries {
    val all: List<AppSearchEntry> by lazy { actions + settings }

    private val actions: List<AppSearchEntry> by lazy {
        listOf(
            action(
                id = "fund",
                iconRes = R.drawable.ic_header_add_outline,
                gradientIndex = 2,
                path = "receive",
                titleKey = "Fund",
                aliasKeys = listOf("Receive", "Add Crypto"),
                keywords = listOf("deposit")
            ) { it.supportsReceiveScreen },
            action(
                id = "send",
                iconRes = R.drawable.ic_header_send_outline,
                gradientIndex = 4,
                path = "send",
                titleKey = "Send",
                keywords = listOf("transfer")
            ) { !it.isViewOnly },
            action(
                id = "swap",
                iconRes = R.drawable.ic_header_swap_outline,
                gradientIndex = 6,
                path = "swap",
                titleKey = "Trade",
                aliasKeys = listOf("Swap"),
                keywords = listOf("exchange", "convert")
            ) { it.supportsSwap },
            action(
                id = "earn",
                iconRes = R.drawable.ic_header_earn_outline,
                gradientIndex = 3,
                path = "stake",
                titleKey = "Earn",
                aliasKeys = listOf("Stake"),
                keywords = listOf("staking")
            ) { it.supportsEarn },
            action(
                id = "buyWithCard",
                iconRes = R.drawable.ic_header_buy_outline,
                gradientIndex = 1,
                path = "buy-with-card",
                titleKey = "Buy with Card",
                aliasKeys = listOf("Buy")
            ) { it.supportsBuyWithCard && it.supportsOnRamp },
            action(
                id = "sell",
                iconRes = R.drawable.ic_header_sell_outline,
                gradientIndex = 5,
                path = "sell-on-card",
                titleKey = "Sell"
            ) { HomeToolbarActions.isAvailable(MToolbarItem.SELL, it) },
            action(
                id = "scan",
                iconRes = R.drawable.ic_header_action_scan,
                gradientIndex = 0,
                route = AppSearchEntry.Route.Scanner,
                titleKey = "Scan",
                aliasKeys = listOf("Scan QR Code")
            ) { HomeToolbarActions.isAvailable(MToolbarItem.SCAN, it) }
        )
    }

    // Each is offered where Settings offers its item
    private val settings: List<AppSearchEntry> by lazy {
        listOf(
            setting(
                id = "appearance",
                iconRes = R.drawable.ic_appearance,
                titleKey = "Appearance",
                subtitleKey = "Night Mode, Palette, Card",
                aliasKeys = listOf("Theme", "Palette"),
                keywords = listOf("night mode", "dark mode")
            ),
            setting(
                id = "notifications",
                iconRes = R.drawable.ic_notifications,
                titleKey = "Notifications & Sounds",
                subtitleKey = "Wallets, Sounds",
                aliasKeys = listOf("Notifications", "Sounds")
            ),
            setting(
                id = "assets",
                iconRes = R.drawable.ic_assets_activities,
                titleKey = "Assets & Activity",
                subtitleKey = "Base Currency, Token Order, Hidden NFTs",
                aliasKeys = listOf("Base Currency"),
                keywords = listOf("token order")
            ),
            setting(
                id = "dapps",
                iconRes = R.drawable.ic_apps,
                titleKey = "Connected Apps",
                aliasKeys = listOf("Connected Sites"),
                keywords = listOf("dapps", "disconnect")
            ) { DappsStore.dApps[AccountStore.activeAccountId]?.isNotEmpty() == true },
            setting(
                id = "language",
                iconRes = R.drawable.ic_language,
                titleKey = "Language"
            ),
            setting(
                id = "wallet-versions",
                iconRes = R.drawable.ic_versions,
                titleKey = "Wallet Versions",
                subtitleKey = "Your assets on other TON contracts"
            ) { AccountStore.walletVersionsData?.versions?.isNotEmpty() == true },
            setting(
                id = "security",
                iconRes = R.drawable.ic_backup,
                titleKey = "Security",
                route = AppSearchEntry.Route.SettingsScreen { SecurityVC(it) }
            ) { WGlobalStorage.isPasscodeSet() },
            setting(
                id = "subwallets",
                iconRes = R.drawable.ic_subwallets,
                titleKey = "Subwallets",
                subtitleKey = "Other addresses for this wallet",
                route = AppSearchEntry.Route.SettingsScreen(::makeSubwalletsScreen)
            ) { AccountStore.currentAccountSupportsSubWallets() },
            setting(
                id = "hidden-nfts",
                iconRes = R.drawable.ic_assets_activities,
                titleKey = "Hidden NFTs"
            ) { AccountStore.activeAccountId?.let(NftStore::getHasHiddenNft) == true },
            setting(
                id = "disclaimer",
                iconRes = R.drawable.ic_responsibility,
                titleKey = "Use Responsibly"
            ),
            setting(
                id = "about",
                iconRes = R.drawable.ic_about,
                titleKey = "About"
            )
        )
    }

    private fun action(
        id: String,
        iconRes: Int,
        gradientIndex: Int,
        path: String = id,
        route: AppSearchEntry.Route = AppSearchEntry.Route.Deeplink(path),
        titleKey: String,
        aliasKeys: List<String> = emptyList(),
        keywords: List<String> = emptyList(),
        isAvailable: (MAccount) -> Boolean
    ) = AppSearchEntry(
        id = id,
        isAction = true,
        iconRes = iconRes,
        gradientIndex = gradientIndex,
        route = route,
        titleKey = titleKey,
        aliasKeys = aliasKeys,
        keywords = keywords,
        isAvailable = { AccountStore.activeAccount?.let(isAvailable) == true }
    )

    private fun setting(
        id: String,
        iconRes: Int,
        titleKey: String,
        subtitleKey: String? = null,
        aliasKeys: List<String> = emptyList(),
        keywords: List<String> = emptyList(),
        route: AppSearchEntry.Route = AppSearchEntry.Route.Deeplink("settings/$id"),
        isAvailable: () -> Boolean = { true }
    ) = AppSearchEntry(
        id = id,
        isAction = false,
        iconRes = iconRes,
        route = route,
        titleKey = titleKey,
        subtitleKey = subtitleKey,
        aliasKeys = aliasKeys,
        keywords = keywords,
        isAvailable = isAvailable
    )
}
