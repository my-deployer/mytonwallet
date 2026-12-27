package io.mywallet.uihome.home

import io.mywallet.app_air.uicomponents.R as UIComponentsR
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.commonViews.InfoBannerStackView.TestViewIds
import io.mywallet.app_air.uicomponents.widgets.stories.StoriesPresentationSource
import io.mywallet.app_air.uisettings.viewControllers.mfa.MfaRecoveryVC
import io.mywallet.app_air.uisettings.viewControllers.mfa.buildMfaRecoveryWarning
import io.mywallet.app_air.uisettings.viewControllers.mintCard.MintCardHelpers
import io.mywallet.app_air.uisettings.viewControllers.mintCard.MintCardVC
import io.mywallet.app_air.uisettings.viewControllers.quantumProtection.QuantumProtectionVC
import io.mywallet.app_air.uisettings.viewControllers.quantumProtection.settleReserveKeySubmission
import io.mywallet.app_air.uistake.staking.StakingVC
import io.mywallet.app_air.uistake.staking.StakingViewModel
import io.mywallet.app_air.walletbasecontext.R as BaseR
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.InAppBrowserConfig
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.moshi.ApiMyWalletCardType
import io.mywallet.app_air.walletcore.moshi.ApiPromotion
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.BalanceStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.RestrictedFeature
import io.mywallet.uihome.yearRecap.YEAR_RECAP_ACTION
import io.mywallet.uihome.yearRecap.YearRecapStore
import io.mywallet.uihome.yearRecap.YearRecapStories
import io.mywallet.uihome.yearRecap.buildYearRecapInvitation
import io.mywallet.uihome.yearRecap.closeYearRecapForGood
import io.mywallet.uihome.yearRecap.yearRecap
import java.math.BigInteger
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val QUANTUM_PROTECTION_ACTION = "quantumProtection"
private const val QUANTUM_PROTECTION_BANNER_ID = "quantum-protection"
private val QUANTUM_PROTECTION_MIN_BALANCE = BigInteger.valueOf(10_000_000)

private const val RESERVE_KEY_LOOKUP_INTERVAL_MS = 15_000L

private val reserveKeyLookupScope = CoroutineScope(Dispatchers.Main + SupervisorJob())
private val walletsWithoutRecord = mutableSetOf<String>()
private val walletsBeingLookedUp = mutableSetOf<String>()
private val lastReserveKeyLookups = mutableMapOf<String, Long>()

/** [storiesSource] is the banner, which the stories it opens grow out of */
internal fun presentHomeInfoBannerAction(
    window: WWindow,
    promotion: ApiPromotion,
    accountId: String,
    isGeneralDataAvailable: Boolean,
    storiesSource: StoriesPresentationSource?
) {
    val button = promotion.infoBanner?.actionButton ?: return
    val action = button.onClickAction
    if (button.isOfficeAction) {
        if (accountId != AccountStore.activeAccountId ||
            getHomeInfoBanners(accountId).firstOrNull() != promotion
        ) {
            return
        }
        when (action) {
            "openAppStore" -> {
                val storeUrl = window.getString(BaseR.string.app_install_url).substringBefore('?')
                WalletCore.notifyEvent(WalletEvent.OpenUrl(storeUrl, isExternal = true))
            }

            "openMintCardModal" -> window.navigationControllers.lastOrNull()?.let {
                MintCardVC.present(it, accountId)
            }

            "openInAppBrowser" -> {
                val config =
                    InAppBrowserConfig(button.browserUrl ?: return, injectDappConnect = false)
                WalletCore.notifyEvent(WalletEvent.OpenUrlWithConfig(config))
            }
        }
        return
    }
    if (action == "mfaRecovery") {
        val account = AccountStore.accountById(accountId) ?: return
        if (account.accountType !=
            MAccount.AccountType.MNEMONIC
        ) {
            return
        }
        val nav =
            WNavigationController(
                window,
                WNavigationController.PresentationConfig.PreferredFullScreen
            )
        nav.setRoot(
            MfaRecoveryVC(
                window,
                account.accountId
            )
        )
        window.present(nav)
        return
    }
    if (action == QUANTUM_PROTECTION_ACTION) {
        val nav =
            WNavigationController(
                window,
                WNavigationController.PresentationConfig.PreferredFullScreen
            )
        nav.setRoot(QuantumProtectionVC(window, accountId))
        window.present(nav)
        return
    }
    if (action == YEAR_RECAP_ACTION) {
        AccountStore.accountById(accountId)?.let { openYearRecap(window, it, storiesSource) }
        return
    }
    if (action != "openEarn" && action != "unstakeForeign") return
    if (!isGeneralDataAvailable && AccountStore.activeAccount?.isNew != true) return
    val navVC = WNavigationController(
        window,
        WNavigationController.PresentationConfig.PreferredFullScreen
    )
    navVC.setRoot(StakingVC(window, TONCOIN_TOKEN_ID, StakingViewModel.Mode.STAKE))
    window.present(navVC)
}

internal fun getHomeInfoBanners(accountId: String): List<ApiPromotion> {
    val account = AccountStore.accountById(accountId)
    val recovery = account?.byChain?.get("ton")?.mfaRecovery
    val warning = if (account?.accountType ==
        MAccount.AccountType.MNEMONIC &&
        recovery?.isRunning == true
    ) {
        buildMfaRecoveryWarning(recovery)
    } else {
        null
    }
    // The recap is around for a few weeks a year, so it goes before what can wait
    return listOfNotNull(
        warning,
        account?.let(::buildYearRecapInvitation),
        buildQuantumProtectionInvitation(account)
    ) + AccountStore.getVisibleHomeBanners(accountId).filter { it.isSupportedOnHome(account) }
}

/**
 * A wallet sees the stories of its recap once: it is noted as shown as they open, after which it neither asks the
 * backend for its year nor is invited again, and its banner goes when they close.
 */
internal fun openYearRecap(
    window: WWindow,
    account: MAccount,
    storiesSource: StoriesPresentationSource?
) {
    val entry = account.yearRecap ?: return
    val accountId = account.accountId
    if (YearRecapStore.isShowing(accountId)) return
    YearRecapStore.show(accountId)
    account.closeYearRecapForGood()
    YearRecapStories.present(
        window,
        entry.recap,
        entry.baseCurrency,
        storiesSource,
        onClosed = { YearRecapStore.close(accountId) }
    )
}

private fun ApiPromotion.isSupportedOnHome(account: MAccount?): Boolean {
    val button = infoBanner?.actionButton ?: return false
    if (!button.isOfficeAction) return !id.startsWith("office-")
    if (account == null || ApplicationContextHolder.isGramWallet ||
        kind != "infoBanner" || !id.startsWith("office-")
    ) {
        return false
    }
    return when (button.onClickAction) {
        "openAppStore" -> button.url == null

        "openMintCardModal" ->
            button.url == null &&
                !ConfigStore.isRestricted(RestrictedFeature.NFT_PURCHASE) &&
                account.supportsSend && account.tonAddress != null &&
                MintCardHelpers.cardsInfo(account.accountId)?.let { cards ->
                    ApiMyWalletCardType.entries.any { cards[it]?.isSoldOut == false }
                } == true

        "openInAppBrowser" -> button.browserUrl != null

        else -> false
    }
}

internal fun getHomeInfoBannerTestViewIds(promotion: ApiPromotion): TestViewIds? =
    if (promotion.id == QUANTUM_PROTECTION_BANNER_ID) {
        TestViewIds(
            UIComponentsR.id.home_quantum_banner,
            UIComponentsR.id.home_quantum_banner_action,
            UIComponentsR.id.home_quantum_banner_close
        )
    } else {
        null
    }

// The invitation is for a wallet that can pay for the record and has neither sent nor published one
private fun buildQuantumProtectionInvitation(account: MAccount?): ApiPromotion? {
    val accountId = account?.accountId ?: return null
    settleReserveKeySubmission(accountId)
    if (account.supportsReserveKeys != true) return null
    val status = WGlobalStorage.getReserveKeyStatus(accountId)
    if (status != WGlobalStorage.ReserveKeyStatus.NOT_PREPARED) return null
    if (QUANTUM_PROTECTION_BANNER_ID in WGlobalStorage.getDismissedHomeBannerIds(accountId)) {
        return null
    }
    val balance = BalanceStore.getBalances(accountId)?.get(TONCOIN_TOKEN_ID)
    if (balance == null || balance < QUANTUM_PROTECTION_MIN_BALANCE) return null
    val wallet = AccountStore.reserveKeyWalletKey(account)
    if (wallet !in walletsWithoutRecord) {
        startInvitationLookup(account, wallet)
        return null
    }
    return ApiPromotion(
        id = QUANTUM_PROTECTION_BANNER_ID,
        kind = "infoBanner",
        infoBanner = ApiPromotion.InfoBanner(
            title = LocaleController.getString("\$qp_banner_title"),
            description = LocaleController.getString("\$qp_banner_text"),
            actionButton = ApiPromotion.InfoBanner.ActionButton(
                LocaleController.getString("Prepare Wallet"),
                QUANTUM_PROTECTION_ACTION
            )
        )
    )
}

// Either answer can take the invitation away, so it waits for both
private fun startInvitationLookup(account: MAccount, wallet: String) {
    if (wallet in walletsBeingLookedUp || !startReserveKeyLookup(wallet)) return
    walletsBeingLookedUp.add(wallet)
    reserveKeyLookupScope.launch {
        try {
            while (!lookUpInvitationAnswers(account, wallet)) {
                delay(RESERVE_KEY_LOOKUP_INTERVAL_MS)
                val isActive = account.accountId == AccountStore.activeAccountId
                if (!isActive || !isSameWallet(account)) break
            }
        } finally {
            walletsBeingLookedUp.remove(wallet)
        }
    }
}

/** Answers `false` only when a call failed, so the lookup is tried again */
private suspend fun lookUpInvitationAnswers(account: MAccount, wallet: String): Boolean {
    val accountId = account.accountId
    try {
        val isSupported = WalletCore.call(ApiMethod.ReserveKeys.CheckSupport(accountId))
        if (!isSameWallet(account)) return true
        if (AccountStore.setReserveKeySupport(account, isSupported)) {
            WalletCore.notifyEvent(WalletEvent.ByChainUpdated(accountId))
        }
        if (!isSupported) return true
        // A record found this way has unverified keys, so it only ends the invitation
        val hasRecord = WalletCore.call(ApiMethod.ReserveKeys.HasRecord(accountId))
        if (!isSameWallet(account)) return true
        if (hasRecord) {
            WGlobalStorage.dismissHomeBanner(accountId, QUANTUM_PROTECTION_BANNER_ID)
        } else {
            walletsWithoutRecord.add(wallet)
            WalletCore.notifyEvent(WalletEvent.ByChainUpdated(accountId))
        }
        return true
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        return false
    }
}

// An account id can come back for another wallet, so an answer counts only while the asked wallet holds it
private fun isSameWallet(account: MAccount) =
    AccountStore.accountById(account.accountId)?.tonAddress == account.tonAddress

// Home renders often, so a wallet without a final answer is looked up again only after a pause
private fun startReserveKeyLookup(wallet: String): Boolean {
    if (!WalletCore.isBridgeReady) return false
    val now = System.currentTimeMillis()
    val last = lastReserveKeyLookups[wallet]
    if (last != null && now - last < RESERVE_KEY_LOOKUP_INTERVAL_MS) return false
    lastReserveKeyLookups[wallet] = now
    return true
}
