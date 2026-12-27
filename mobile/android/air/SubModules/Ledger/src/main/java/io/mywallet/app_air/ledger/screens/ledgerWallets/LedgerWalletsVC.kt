package io.mywallet.app_air.ledger.screens.ledgerWallets

import android.content.Context
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import androidx.constraintlayout.widget.ConstraintLayout
import androidx.constraintlayout.widget.ConstraintLayout.LayoutParams.MATCH_CONSTRAINT
import androidx.core.view.isGone
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.ledger.LedgerManager
import io.mywallet.app_air.ledger.screens.ledgerAddNetworks.LedgerAddNetworksVC
import io.mywallet.app_air.ledger.screens.ledgerWallets.cells.LedgerLoadMoreCell
import io.mywallet.app_air.ledger.screens.ledgerWallets.cells.LedgerWalletCell
import io.mywallet.app_air.uicomponents.R as UIComponentsR
import io.mywallet.app_air.uicomponents.base.WRecyclerViewAdapter
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.drawable.GradientShaderDrawable
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingLocalized
import io.mywallet.app_air.uicomponents.helpers.LinearLayoutManagerAccurateOffset
import io.mywallet.app_air.uicomponents.helpers.ToastHelper
import io.mywallet.app_air.uicomponents.widgets.WButton
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WRecyclerView
import io.mywallet.app_air.uicomponents.widgets.lockView
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.WalletContextManager
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.models.MBlockchainNetwork
import io.mywallet.app_air.walletcontext.utils.IndexPath
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.ledger.MLedgerWalletInfo
import io.mywallet.app_air.walletcore.stores.AccountStore
import java.lang.ref.WeakReference
import java.math.BigInteger

class LedgerWalletsVC(
    context: Context,
    private val network: MBlockchainNetwork,
    private val chain: MBlockchain,
    discoveredWallets: List<MLedgerWalletInfo>,
    private val addChainTarget: AddChainTarget? = null
) : WViewController(context),
    WRecyclerViewAdapter.WRecyclerViewDataSource,
    LedgerWalletsVM.Delegate {
    @Suppress("ktlint:standard:property-naming")
    override val TAG = "LedgerWallets"

    override val shouldDisplayBottomBar = !WGlobalStorage.isGradientNavigationBarActive()
    override val isContentWidthCapped = true

    /**
     * Makes the screen pick one wallet for a Ledger account that lacks the chain, instead of importing wallets as
     * accounts. A wallet with the account's Ledger index, when known, is picked at first.
     */
    class AddChainTarget(val accountId: String, val ledgerIndex: Int?, val onDone: () -> Unit)

    data class Item(val chain: MBlockchain, val wallet: MLedgerWalletInfo, var isSelected: Boolean)

    var items = mutableListOf<Item>()
    private var animatedBatchStart = Int.MAX_VALUE
    private var isLoadingMore = false
    private val ledgerWalletsVM by lazy {
        LedgerWalletsVM(this)
    }

    private val prevAccountsCount = WGlobalStorage.accountIds().size

    companion object {
        val WALLET_CELL = WCell.Type(1)
        val LOAD_MORE_CELL = WCell.Type(2)

        const val WALLETS_BATCH_SIZE = 5

        private fun finishImport(
            viewController: WViewController,
            isFirstImport: Boolean,
            importedAccountsCount: Int
        ) {
            if (isFirstImport) {
                val walletAddedVC = WalletContextManager.delegate?.get()?.getWalletAddedVC(
                    false,
                    importedAccountsCount
                ) as? WViewController ?: return
                viewController.push(walletAddedVC) {
                    viewController.navigationController?.removePrevViewControllers()
                }
            } else {
                WalletCore.notifyEvent(WalletEvent.AddNewWalletCompletion)
                if (importedAccountsCount == 1) {
                    ToastHelper.notifyWalletImported(
                        viewController = viewController,
                        account = AccountStore.activeAccount
                    )
                }
                viewController.window?.dismissLastNav()
            }
        }
    }

    val selectedItems: List<Item>
        get() = items.filter { it.isSelected }

    private val continueButton by lazy {
        WButton(context).apply {
            id = UIComponentsR.id.ledger_wallets_continue
        }.apply {
            isEnabled = false
            text = LocaleController.getString("Continue")
            setOnClickListener {
                lockView()
                this@apply.isLoading = true
                this@apply.isEnabled = true
                addChainTarget?.let { target ->
                    ledgerWalletsVM.addChain(
                        target.accountId,
                        chain,
                        selectedItems.first().wallet,
                        target.onDone
                    )
                } ?: ledgerWalletsVM.finalizeImport(
                    network,
                    chain,
                    selectedItems.map { it.wallet }
                )
            }
        }
    }

    private val rvAdapter =
        WRecyclerViewAdapter(WeakReference(this), arrayOf(WALLET_CELL, LOAD_MORE_CELL))

    init {
        loaded(discoveredWallets)
    }

    private val recyclerView: WRecyclerView by lazy {
        val rv = WRecyclerView(this)
        rv.adapter = rvAdapter
        val layoutManager = LinearLayoutManagerAccurateOffset(context)
        layoutManager.isSmoothScrollbarEnabled = true
        rv.setLayoutManager(layoutManager)
        rv.setItemAnimator(null)
        rv.addOnScrollListener(object : RecyclerView.OnScrollListener() {
            override fun onScrolled(recyclerView: RecyclerView, dx: Int, dy: Int) {
                super.onScrolled(recyclerView, dx, dy)
                if (dx == 0 && dy == 0) return
                updateBlurViews(recyclerView)
            }

            override fun onScrollStateChanged(recyclerView: RecyclerView, newState: Int) {
                super.onScrollStateChanged(recyclerView, newState)
                if (recyclerView.scrollState != RecyclerView.SCROLL_STATE_IDLE) {
                    updateBlurViews(recyclerView)
                }
            }
        })
        rv
    }

    private val bottomGradientView = View(context).apply {
        id = View.generateViewId()
    }

    override fun setupViews() {
        super.setupViews()

        setNavTitle(
            LocaleController.getString(
                if (addChainTarget != null) "Choose Wallet" else "Select Ledger Wallets"
            )
        )
        setupNavBar(true)
        addChainTarget?.let { target ->
            val accountName = AccountStore.accountById(target.accountId)?.name
            navigationBar?.setSubtitle(
                listOfNotNull(chain.displayName, accountName).joinToString(" · "),
                false
            )
        }

        view.addView(
            recyclerView,
            ConstraintLayout.LayoutParams(0, 0).apply {
                matchConstraintMaxWidth = WWindow.WIDE_LAYOUT_INNER_WIDTH_DP.dp
            }
        )
        view.addView(
            bottomGradientView,
            ConstraintLayout.LayoutParams(
                MATCH_PARENT,
                MATCH_CONSTRAINT
            )
        )
        view.addView(
            continueButton,
            ConstraintLayout.LayoutParams(0, 0).apply {
                matchConstraintMaxWidth = WWindow.WIDE_LAYOUT_INNER_WIDTH_DP.dp - 40.dp
            }
        )
        recyclerView.setPaddingLocalized(
            ViewConstants.HORIZONTAL_PADDINGS.dp + additionalTabletPadding + systemBarStartInset,
            navigationBar?.calculatedMinHeight ?: 0,
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarEndInset,
            20.dp +
                continueButton.buttonHeight +
                20.dp +
                (navigationController?.getSystemBars()?.bottom ?: 0)
        )
        recyclerView.clipToPadding = false
        view.setConstraints {
            toTop(recyclerView)
            toCenterX(recyclerView)
            toBottom(recyclerView)
            toCenterX(continueButton, 20f)
            toBottomPx(
                continueButton,
                20.dp +
                    (navigationController?.getSystemBars()?.bottom ?: 0)
            )
            toStart(bottomGradientView)
            toEnd(bottomGradientView)
            toBottom(bottomGradientView)
            topToTop(
                bottomGradientView,
                continueButton,
                -ViewConstants.GAP - ViewConstants.BLOCK_RADIUS
            )
        }

        updateTheme()
        selectionsUpdated()
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        recyclerView.setPaddingLocalized(
            ViewConstants.HORIZONTAL_PADDINGS.dp + additionalTabletPadding + systemBarStartInset,
            navigationBar?.calculatedMinHeight ?: 0,
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarEndInset,
            20.dp +
                continueButton.buttonHeight +
                20.dp +
                (navigationController?.getSystemBars()?.bottom ?: 0)
        )
        view.setConstraints {
            toBottomPx(
                continueButton,
                20.dp +
                    (navigationController?.getSystemBars()?.bottom ?: 0)
            )
        }
    }

    override fun updateTheme() {
        super.updateTheme()
        view.setBackgroundColor(WColor.SecondaryBackground.color)
        if (WGlobalStorage.isGradientNavigationBarActive()) {
            bottomGradientView.isGone = false
            val bgColor = WColor.SecondaryBackground.color
            val bgColor80 = bgColor.colorWithAlpha(204)
            val bgColor90 = bgColor.colorWithAlpha(230)
            bottomGradientView.background = GradientShaderDrawable(
                intArrayOf(bgColor90 and 0x00FFFFFF, bgColor80, bgColor90),
                floatArrayOf(0f, 0.1f, 1f)
            )
        } else {
            bottomGradientView.isGone = true
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        LedgerManager.stopConnection()
    }

    override fun finalizedWallets(accountIds: List<String>) {
        val isFirstImport = prevAccountsCount == 0
        val finish = { viewController: WViewController ->
            finishImport(viewController, isFirstImport, accountIds.size)
        }
        if (MBlockchain.ledgerChains.none { it != chain }) {
            finish(this)
            return
        }
        push(LedgerAddNetworksVC(context, chain, accountIds, finish)) {
            navigationController?.removePrevViewControllers()
        }
    }

    override fun loaded(wallets: List<MLedgerWalletInfo>) {
        animatedBatchStart = if (isLoadingMore) items.size else Int.MAX_VALUE
        items.addAll(
            wallets.map { discoveredWallet ->
                Item(chain = chain, wallet = discoveredWallet, isSelected = false)
            }
        )
        if (!isLoadingMore) addChainTarget?.ledgerIndex?.let(::pickWalletsOfIndex)
        isLoadingMore = false
        rvAdapter.reloadData()
    }

    override fun loadMoreFailed() {
        isLoadingMore = false
        rvAdapter.reloadRange(rvAdapter.indexPathToPosition(IndexPath(1, 0)), 1)
        showError(MBridgeError.Type.UNKNOWN)
    }

    /** Of the wallets with the index (e.g. Bitcoin address types), picks the first holding coins */
    private fun pickWalletsOfIndex(ledgerIndex: Int) {
        val candidates = items.filter { it.wallet.wallet.index == ledgerIndex }
        val picked =
            candidates.firstOrNull { it.wallet.balance > BigInteger.ZERO }
                ?: candidates.firstOrNull()
        picked?.isSelected = true
    }

    override fun finalizeFailed() {
        showError(MBridgeError.Type.UNKNOWN)
        continueButton.isLoading = false
        continueButton.isEnabled = selectedItems.isNotEmpty()
    }

    override fun recyclerViewNumberOfSections(rv: RecyclerView): Int = 2

    override fun recyclerViewNumberOfItems(rv: RecyclerView, section: Int): Int {
        if (section == 1) return 1
        return items.size
    }

    override fun recyclerViewCellType(rv: RecyclerView, indexPath: IndexPath): WCell.Type =
        when (indexPath.section) {
            0 -> WALLET_CELL
            else -> LOAD_MORE_CELL
        }

    override fun recyclerViewCellView(rv: RecyclerView, cellType: WCell.Type): WCell =
        when (cellType) {
            WALLET_CELL -> {
                LedgerWalletCell(context).apply {
                    onTap = { item ->
                        if (addChainTarget != null && !item.isSelected) unpickOtherWallet(item)
                        item.isSelected = !item.isSelected
                        selectionsUpdated()
                    }
                }
            }

            else -> {
                LedgerLoadMoreCell(context).apply {
                    onTap = {
                        if (!isLoadingMore) {
                            isLoadingMore = true
                            // An index may have several wallets of the chain, so rows don't count indices
                            val nextIndex = (items.maxOfOrNull { it.wallet.wallet.index } ?: -1) + 1
                            ledgerWalletsVM.loadMore(network, chain, nextIndex)
                        }
                    }
                }
            }
        }

    override fun recyclerViewConfigureCell(
        rv: RecyclerView,
        cellHolder: WCell.Holder,
        indexPath: IndexPath
    ) {
        if (indexPath.section == 0) {
            val item = items[indexPath.row]
            val isAdded = indexPath.row >= animatedBatchStart
            (cellHolder.cell as LedgerWalletCell).configure(
                item,
                isAdded = isAdded,
                animationDelay = if (isAdded) 40L * (indexPath.row - animatedBatchStart) else 0L
            )
        } else {
            (cellHolder.cell as LedgerLoadMoreCell).configure(isLoading = isLoadingMore)
        }
    }

    /** The screen picks one wallet for an account, so picking a wallet unpicks the other */
    private fun unpickOtherWallet(item: Item) {
        val row = items.indexOfFirst { it !== item && it.isSelected }
        if (row < 0) return
        items[row].isSelected = false
        rvAdapter.reloadRange(rvAdapter.indexPathToPosition(IndexPath(0, row)), 1)
    }

    private fun selectionsUpdated() {
        val selectedItems = selectedItems
        if (addChainTarget != null) {
            continueButton.isEnabled = selectedItems.isNotEmpty()
            return
        }
        navigationBar?.setSubtitle(
            if (selectedItems.isNotEmpty()) {
                LocaleController.getPlural(
                    selectedItems.size,
                    "\$n_wallets_selected"
                )
            } else {
                null
            },
            false
        )
        continueButton.isEnabled = selectedItems.isNotEmpty()
    }
}
