package io.mywallet.app_air.uistake.earn

import android.content.Context
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import androidx.constraintlayout.widget.ConstraintLayout.LayoutParams
import androidx.core.graphics.toColorInt
import androidx.core.view.isVisible
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.commonViews.AccountSelectorView
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.segmentedController.WSegmentedController
import io.mywallet.app_air.uicomponents.widgets.segmentedController.WSegmentedControllerItem
import io.mywallet.app_air.uistake.staking.StakingVC
import io.mywallet.app_air.uistake.staking.StakingViewModel
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcore.MYCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.STAKED_USDE_TOKEN_ID
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.USDE_TOKEN_ID
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.BalanceStore
import kotlin.math.max

class EarnRootVC(context: Context, private val tokenId: String = TONCOIN_TOKEN_ID) :
    WViewController(context),
    WalletCore.EventObserver {
    @Suppress("PropertyName")
    override val TAG = "EarnRoot"

    override var displayedAccount =
        DisplayedAccount(AccountStore.activeAccountId, AccountStore.isPushedTemporary)

    override val shouldDisplayTopBar = false

    private val onScrollListener = { recyclerView: RecyclerView ->
        updateBlurViews(recyclerView)
        segmentView.updateBlurViews(recyclerView)
    }

    private val earnVCs = mutableMapOf<String, EarnVC>()

    private fun availableTokenIds(): List<String> = listOfNotNull(
        TONCOIN_TOKEN_ID,
        MYCOIN_TOKEN_ID.takeIf {
            it in earnVCs || AccountStore.stakingData?.hasActiveStaking(it) == true
        },
        USDE_TOKEN_ID.takeIf {
            it in earnVCs ||
                BalanceStore.hasTokenInBalances(
                    AccountStore.activeAccountId,
                    USDE_TOKEN_ID,
                    STAKED_USDE_TOKEN_ID
                )
        }
    )

    private fun segmentItems(): MutableList<WSegmentedControllerItem> =
        availableTokenIds().mapTo(mutableListOf()) { itemTokenId ->
            WSegmentedControllerItem(
                earnVCs.getOrPut(itemTokenId) {
                    EarnVC(context = context, tokenId = itemTokenId, onScroll = onScrollListener)
                },
                itemTokenId,
                TAB_COLORS.getValue(itemTokenId)
            )
        }

    private val segmentView: WSegmentedController by lazy {
        val items = segmentItems()
        val segmentedController = WSegmentedController(
            navigationController!!,
            items,
            defaultSelectedIndex = max(0, items.indexOfFirst { it.identifier == tokenId }),
            applySideGutters = false,
            forceCenterTabs = true,
            pilledTabs = true
        )
        segmentedController.addCloseButton()
        segmentedController
    }

    // Earn can open before the staking data and balances arrive, so the missing tabs join later
    private fun addMissingTabs() {
        if (displayedAccount.accountId != AccountStore.activeAccountId) return
        if (availableTokenIds().size == earnVCs.size) return
        segmentView.updateItems(segmentItems(), keepSelection = true)
        titleLabel.isVisible = false
    }

    private val accountSelectorView by lazy {
        AccountSelectorView(
            context,
            accountsProvider = { switchableAccounts() },
            onAccountSelected = ::switchAccount
        )
    }

    val titleLabel: WLabel by lazy {
        val lbl = WLabel(context)
        lbl.setStyle(22F, WFont.Medium)
        lbl.gravity = Gravity.START
        lbl.text =
            LocaleController.getString("Earn")
        lbl
    }

    override fun setupViews() {
        super.setupViews()

        view.addView(segmentView, LayoutParams(0, 0))
        if (earnVCs.size == 1) {
            view.addView(
                titleLabel,
                LayoutParams(WRAP_CONTENT, WRAP_CONTENT)
            )
        }

        view.setConstraints {
            toTopPx(titleLabel, (navigationController?.getSystemBars()?.top ?: 0) + 16.dp)
            toStartPx(titleLabel, systemBarStartInset)
            toEnd(titleLabel)
            allEdges(segmentView)
        }

        if (isAccountSwitchingAllowed()) {
            AccountStore.activeAccount?.let { accountSelectorView.config(it) }
            segmentView.addLeadingView(accountSelectorView, 75.dp, 48.dp)
        }

        WalletCore.registerObserver(this)
        updateTheme()
    }

    private fun switchableAccounts(): List<MAccount> = WalletCore.getAllAccounts().filter {
        it.supportsEarn
    }

    private fun isAccountSwitchingAllowed(): Boolean = !AccountStore.isPushedTemporary &&
        navigationController?.viewControllers?.firstOrNull() == this &&
        switchableAccounts().any { it.accountId != AccountStore.activeAccountId }

    private fun switchAccount(account: MAccount) {
        accountSelectorView.setLoading(true)
        WalletCore.ensureAccountActivated(account.accountId) { accountChanged ->
            if (accountChanged) {
                WalletCore.notifyEvent(
                    WalletEvent.AccountChangedInApp(persistedAccountsModified = false)
                )
            }
            view.post { onAccountSwitched(account) }
        }
    }

    private fun onAccountSwitched(account: MAccount) {
        displayedAccount = DisplayedAccount(account.accountId, isPushedTemporary = false)
        accountSelectorView.setLoading(false)
        accountSelectorView.config(account)
        val activeStakingTokenId = AccountStore.stakingData?.activeStakingTokenId()
        val nav = navigationController ?: return
        updateWithCrossFade {
            nav.replaceRoot(
                if (activeStakingTokenId != null) {
                    EarnRootVC(context, activeStakingTokenId)
                } else {
                    StakingVC(context, TONCOIN_TOKEN_ID, StakingViewModel.Mode.STAKE)
                }
            )
        }
    }

    override fun updateTheme() {
        super.updateTheme()
        titleLabel.setTextColor(WColor.PrimaryText.color)
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        segmentView.insetsUpdated()
        if (titleLabel.parent != null) {
            view.setConstraints {
                toTopPx(titleLabel, (navigationController?.getSystemBars()?.top ?: 0) + 16.dp)
                toStartPx(titleLabel, systemBarStartInset)
                toEnd(titleLabel)
            }
        }
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            is WalletEvent.StakingDataUpdated, is WalletEvent.BalanceChanged -> addMissingTabs()
            else -> {}
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        WalletCore.unregisterObserver(this)
        segmentView.onDestroy()
    }

    private companion object {
        val TAB_COLORS = mapOf(
            TONCOIN_TOKEN_ID to "#0098EB".toColorInt(),
            MYCOIN_TOKEN_ID to "#4C84D7".toColorInt(),
            USDE_TOKEN_ID to "#606060".toColorInt()
        )
    }
}
