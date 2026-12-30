package io.mywallet.app_air.uibrowser.viewControllers.search

import android.content.Context
import android.content.Intent
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import androidx.constraintlayout.widget.ConstraintLayout
import androidx.core.net.toUri
import androidx.core.view.setPadding
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.icons.R
import io.mywallet.app_air.uiagent.search.AgentThreadSearchResult
import io.mywallet.app_air.uiagent.viewControllers.agent.AgentHint
import io.mywallet.app_air.uiagent.viewControllers.agent.AgentNavigation
import io.mywallet.app_air.uiagent.viewControllers.agent.AgentVC
import io.mywallet.app_air.uiassets.viewControllers.assets.AssetsVC
import io.mywallet.app_air.uiassets.viewControllers.nft.NftVC
import io.mywallet.app_air.uiassets.viewControllers.token.TokenVC
import io.mywallet.app_air.uiassets.viewControllers.tokens.TokensVC
import io.mywallet.app_air.uiassets.viewControllers.tokens.cells.TokenCell
import io.mywallet.app_air.uibrowser.search.AppSearchEntry
import io.mywallet.app_air.uibrowser.search.FuturesSearch
import io.mywallet.app_air.uibrowser.search.SearchEntityKind
import io.mywallet.app_air.uibrowser.search.SearchIntent
import io.mywallet.app_air.uibrowser.search.SearchSectionKind
import io.mywallet.app_air.uibrowser.search.SearchSelectionStore
import io.mywallet.app_air.uibrowser.search.SearchSubmission
import io.mywallet.app_air.uibrowser.search.SearchTarget
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.GapCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchAppItemCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchBestMatchCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchChatHintCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchCollectibleCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchDappCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchHistoryCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchItemCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchLoadingCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchNoteCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchRecentChatCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchRetryCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchSectionCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchSelectorHeaderCell
import io.mywallet.app_air.uibrowser.viewControllers.search.cells.SearchWalletCell
import io.mywallet.app_air.uicomponents.addons.AddonSearchRows
import io.mywallet.app_air.uicomponents.addons.UiAddon
import io.mywallet.app_air.uicomponents.base.WNavigationBar
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WRecyclerViewAdapter
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.commonViews.cells.HeaderCell
import io.mywallet.app_air.uicomponents.drawable.WRippleDrawable
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.search.SearchResume
import io.mywallet.app_air.uicomponents.search.SearchResumeHost
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WImageButton
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WRecyclerView
import io.mywallet.app_air.uifutures.viewControllers.futuresPosition.FuturesPositionVC
import io.mywallet.app_air.uiinappbrowser.InAppBrowserVC
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.getDrawableCompat
import io.mywallet.app_air.walletcontext.DeeplinkOpenSource
import io.mywallet.app_air.walletcontext.WalletContextManager
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.api.activateAccount
import io.mywallet.app_air.walletcore.helpers.SearchSecret
import io.mywallet.app_air.walletcore.models.InAppBrowserConfig
import io.mywallet.app_air.walletcore.models.MCollectionTabToShow
import io.mywallet.app_air.walletcore.models.MExploreSite
import io.mywallet.app_air.walletcore.models.MTokenBalance
import io.mywallet.app_air.walletcore.moshi.ApiDapp
import io.mywallet.app_air.walletcore.moshi.ApiNft
import io.mywallet.app_air.walletcore.moshi.agentV2.AgentV2EntryPoint
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.ExploreHistoryStore
import io.mywallet.app_air.walletcore.stores.NftStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.lang.ref.WeakReference
import java.net.URLEncoder
import kotlinx.coroutines.launch

data class SearchBestMatchAction(
    val suggestion: String,
    val title: String,
    val isAgent: Boolean = false
)

internal class SearchVC(context: Context, private val onDestroyed: ((SearchVC) -> Unit)? = null) :
    WViewController(context) {
    @Suppress("PropertyName")
    override val TAG = "Search"

    override val isSwipeBackAllowed = false

    companion object {
        val RECENT_SEARCH_TITLE_CELL = WCell.Type(1)
        val SEARCH_TITLE_CELL = WCell.Type(2)
        val SEARCH_HISTORY_CELL = WCell.Type(4)
        val SEARCH_DAPP_CELL = WCell.Type(5)
        val SEARCH_MATCH_CELL = WCell.Type(6)
        val GAP_CELL = WCell.Type(7)
        val SEARCH_WALLET_CELL = WCell.Type(8)
        val SEARCH_SECTION_CELL = WCell.Type(9)
        val SEARCH_COLLECTIBLE_CELL = WCell.Type(10)
        val SEARCH_TOKEN_CELL = WCell.Type(11)
        val SEARCH_AGENT_CELL = WCell.Type(12)
        val SEARCH_GOOGLE_CELL = WCell.Type(13)
        val SEARCH_BEST_TOKEN_CELL = WCell.Type(14)
        val SEARCH_BEST_WALLET_CELL = WCell.Type(15)
        val SEARCH_SELECTOR_TITLE_CELL = WCell.Type(16)
        val SEARCH_CHAT_HINT_CELL = WCell.Type(17)
        val SEARCH_RECENT_CHAT_CELL = WCell.Type(18)
        val SEARCH_BEST_DAPP_CELL = WCell.Type(19)
        val SEARCH_BEST_NFT_CELL = WCell.Type(20)
        val SEARCH_APP_ITEM_CELL = WCell.Type(21)
        val SEARCH_BEST_APP_ITEM_CELL = WCell.Type(22)
        val SEARCH_BEST_AGENT_CELL = WCell.Type(23)
        val SEARCH_BEST_WEBSITE_CELL = WCell.Type(24)
        val SEARCH_BEST_LOADING_CELL = WCell.Type(25)
        val SEARCH_FUTURES_MARKET_CELL = WCell.Type(26)
        val SEARCH_BEST_FUTURES_MARKET_CELL = WCell.Type(27)
        val SEARCH_ADDON_MATCH_CELL = WCell.Type(28)
        val SEARCH_ALL_ADDON_MATCHES_CELL = WCell.Type(29)
        val SEARCH_NOTE_CELL = WCell.Type(30)
        val SEARCH_LOADING_CELL = WCell.Type(31)
        val SEARCH_RETRY_CELL = WCell.Type(32)
        val SEARCH_BEST_CHAT_CELL = WCell.Type(33)
        val SEARCH_BEST_RECENT_SEARCH_CELL = WCell.Type(34)
    }

    override var title: String?
        get() = LocaleController.getString("Search")
        set(_) {
        }

    override val shouldDisplayTopBar = true
    override val shouldDisplayBottomBar: Boolean
        get() {
            return window?.isWideLayout == true
        }

    private val searchDataSource: SearchDataSource = SearchDataSource(this)

    internal val rvAdapter =
        WRecyclerViewAdapter(
            WeakReference<WRecyclerViewAdapter.WRecyclerViewDataSource>(searchDataSource),
            arrayOf(
                RECENT_SEARCH_TITLE_CELL,
                SEARCH_TITLE_CELL,
                SEARCH_HISTORY_CELL,
                SEARCH_DAPP_CELL,
                SEARCH_MATCH_CELL,
                SEARCH_WALLET_CELL,
                SEARCH_SECTION_CELL,
                SEARCH_COLLECTIBLE_CELL,
                SEARCH_TOKEN_CELL,
                SEARCH_AGENT_CELL,
                SEARCH_GOOGLE_CELL,
                SEARCH_BEST_TOKEN_CELL,
                SEARCH_BEST_WALLET_CELL,
                SEARCH_BEST_DAPP_CELL,
                SEARCH_BEST_NFT_CELL,
                SEARCH_APP_ITEM_CELL,
                SEARCH_BEST_APP_ITEM_CELL,
                SEARCH_BEST_AGENT_CELL,
                SEARCH_BEST_WEBSITE_CELL,
                SEARCH_BEST_LOADING_CELL,
                SEARCH_BEST_CHAT_CELL,
                SEARCH_BEST_RECENT_SEARCH_CELL,
                SEARCH_LOADING_CELL,
                SEARCH_RETRY_CELL,
                SEARCH_BEST_FUTURES_MARKET_CELL,
                SEARCH_ALL_ADDON_MATCHES_CELL,
                SEARCH_NOTE_CELL,
                SEARCH_SELECTOR_TITLE_CELL,
                SEARCH_CHAT_HINT_CELL,
                SEARCH_RECENT_CHAT_CELL,
                GAP_CELL
            )
        ).apply {
            // Without stable ids a late answer removes the row under the finger, and the tap is lost
            setHasStableIds(true)
        }

    private val recyclerView: WRecyclerView by lazy {
        val rv = WRecyclerView(this)
        rv.adapter = rvAdapter
        rv.itemAnimator = null
        rv.layoutManager = LinearLayoutManager(context, RecyclerView.VERTICAL, false)
        rv.addOnScrollListener(object : RecyclerView.OnScrollListener() {
            override fun onScrollStateChanged(recyclerView: RecyclerView, newState: Int) {
                super.onScrollStateChanged(recyclerView, newState)
                if (recyclerView.computeVerticalScrollOffset() == 0) updateBlurViews(recyclerView)
            }

            override fun onScrolled(recyclerView: RecyclerView, dx: Int, dy: Int) {
                super.onScrolled(recyclerView, dx, dy)
                if (dx == 0 && dy == 0) return
                updateBlurViews(recyclerView)
            }
        })
        rv.clipToPadding = false
        rv
    }

    override fun setupViews() {
        super.setupViews()

        setupNavBar(
            true,
            navigationBarHeight,
            navigationController?.searchOverlayHost?.searchNavigationBarContentMarginTop ?: 0
        )

        if (!isRootTopGradientEnabled) {
            navigationBar?.addLeadingView(
                WImageButton(context).apply {
                    setPadding(8.dp)
                    setImageDrawable(context.getDrawableCompat(R.drawable.ic_nav_back))
                    updateColors(WColor.SecondaryText, WColor.BackgroundRipple)
                    setOnClickListener {
                        navigationController?.searchOverlayHost?.clearSearchFocus()
                    }
                },
                ConstraintLayout.LayoutParams(40.dp, 40.dp)
            )
        }

        view.addView(recyclerView, ViewGroup.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        view.setConstraints {
            allEdges(recyclerView)
        }

        updateTheme()
    }

    override fun updateTheme() {
        super.updateTheme()
        view.setBackgroundColor(WColor.SecondaryBackground.color)
    }

    override fun insetsUpdated() {
        super.insetsUpdated()

        recyclerView.setPaddingRelative(
            ViewConstants.HORIZONTAL_PADDINGS.dp + additionalTabletPadding + systemBarStartInset,
            (navigationController?.getSystemBars()?.top ?: 0) +
                if (isRootTopGradientEnabled) 0 else navigationBarHeight.dp,
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarEndInset,
            if (shouldDisplayBottomBar) {
                // Clears the wide-layout bottom fade.
                (navigationController?.bottomInset ?: 0) +
                    if (isRootTopGradientEnabled) ViewConstants.GAP.dp else 0
            } else {
                // The overlay stack sits outside the tab container, so its own bottomInset would
                // miss the keyboard and the floating search field. Ask the host for the same
                // reserved height the tab stacks get.
                navigationController?.searchOverlayHost?.getBottomNavigationHeight()
                    ?: navigationController?.getSystemBars()?.bottom
                    ?: 0
            }
        )
    }

    private val navigationBarHeight: Int
        get() = navigationController?.searchOverlayHost?.searchNavigationBarHeight
            ?: WNavigationBar.DEFAULT_HEIGHT

    var keepKeyboardOpenOnDismiss = false
    override val shouldHideKeyboardOnDisappear: Boolean
        get() = !keepKeyboardOpenOnDismiss

    override fun onDestroy() {
        super.onDestroy()
        navigationController?.let {
            (it.searchOverlayHost ?: it.tabBarController)?.clearSearchFocus()
        }
        onDestroyed?.invoke(this)
    }

    internal var onRetryChecks: ((SearchSectionKind) -> Unit)? = null

    internal var onRecentSearchesCleared: (() -> Unit)? = null

    internal var onScan: (() -> Unit)? = null

    internal var searchResult: SearchResult? = null
    internal var searchQuery = ""

    var onBestMatchActionChanged: ((query: String, action: SearchBestMatchAction?) -> Unit)? = null
    private var lastBestMatchAction: Pair<String, SearchBestMatchAction?>? = null

    fun updateSearchQuery(query: String) {
        val isSameText = query.trim() == searchQuery.trim()
        applyStateChange {
            searchQuery = query
        }
        if (!isSameText) recyclerView.scrollToPosition(0)
    }

    fun updateSearchResult(searchResult: SearchResult?) {
        applyStateChange {
            this.searchResult = searchResult
        }
    }

    private fun applyStateChange(mutate: () -> Unit) {
        updateRows {
            mutate()
            searchDataSource.onSearchStateChanged()
        }
        notifyBestMatchAction()
    }

    /** Rebinds the cells in place while they stand where they did, as the adapter caches where that is */
    private fun updateRows(mutate: () -> Unit) {
        val previousLayout = searchDataSource.layoutSignature()
        mutate()
        if (searchDataSource.layoutSignature() == previousLayout) {
            rvAdapter.updateVisibleCells()
        } else {
            rvAdapter.reloadData()
        }
    }

    internal var isSwitchingSectionMode = false
        private set

    internal fun switchSectionMode(mutate: () -> Unit) {
        isSwitchingSectionMode = true
        try {
            updateRows(mutate)
        } finally {
            isSwitchingSectionMode = false
        }
    }

    private fun notifyBestMatchAction() {
        // Follows the displayed best match, which lags the query like the rows do.
        val action = searchDataSource.bestMatchAction()
        val current = searchQuery to action
        if (current == lastBestMatchAction) return
        lastBestMatchAction = current
        onBestMatchActionChanged?.invoke(searchQuery, action)
    }

    private fun clearRecentSearches() {
        ExploreHistoryStore.clearSearchHistory()
        AccountStore.activeAccountId?.let {
            SearchSelectionStore.remove(it, SearchEntityKind.RECENT_SEARCH)
        }
        onRecentSearchesCleared?.invoke()
    }

    /** Follows Enter in the search field. Returns false while there are no results of the text to act on. */
    fun submit(): Boolean {
        when (val submission = searchDataSource.submission ?: return false) {
            is SearchSubmission.Open -> open(submission.row.target)
            SearchSubmission.SearchInGoogle -> searchInGoogle(searchQuery)
            SearchSubmission.Stay -> Unit
        }
        return true
    }

    /** The host of the search field, which keeps the search under what it opens */
    private val searchResume: SearchResume?
        get() = navigationController?.let { it.searchOverlayHost ?: it.tabBarController }
            ?.let { it as? SearchResumeHost }?.searchResume

    /**
     * Opens what a row stands for and remembers it as a search selection of the wallet, which ranks it higher in the
     * next searches
     */
    internal fun open(target: SearchTarget) {
        // Opening another wallet changes the current one
        val accountId = AccountStore.activeAccountId
        val key = searchDataSource.keyOf(target).takeIf {
            target.isRemembered && searchResult?.layout?.intent !is SearchIntent.Secret
        }
        val opener = SearchResultOpener(SearchSecret::isIn, ::showResult) {
            if (accountId != null) SearchSelectionStore.save(accountId, it)
        }
        window?.lifecycleScope?.launch { opener.open(target, key) }
    }

    private fun showResult(target: SearchTarget, onOpened: () -> Unit): Boolean {
        searchResume?.onResultOpened()
        if (target is SearchTarget.OwnWallet) {
            openOwnWallet(target.account.accountId, onOpened)
            return true
        }
        return showScreen(target).also { if (it) onOpened() }
    }

    private fun showScreen(target: SearchTarget): Boolean {
        when (target) {
            is SearchTarget.OwnWallet -> return false

            is SearchTarget.ExternalWallet -> openExternalWallet(target)

            is SearchTarget.Token -> return openToken(target.tokenBalance)

            is SearchTarget.FuturesMarket -> return openFuturesMarket(target)

            is SearchTarget.Collectible -> return openCollectible(target.nft)

            is SearchTarget.Collection -> return openCollection(target.collection)

            is SearchTarget.Dapp -> return openDapp(target)

            is SearchTarget.Site -> openWebsite(target.site.url)

            is SearchTarget.RecentSearch -> searchInGoogle(target.search.title)

            is SearchTarget.Chat -> openRecentChat(target.chat)

            is SearchTarget.App -> return openAppEntry(target.entry)

            is SearchTarget.AddonMatch -> {
                val navigation = resultNavigationController ?: return false
                searchAddonRows.open(target.match, this, navigation)
            }

            is SearchTarget.Website -> openWebsite(target.website.url)

            is SearchTarget.Deeplink -> openDeeplink(target.link)

            SearchTarget.AskAgent -> openAgent(searchQuery.trim())
        }
        return true
    }

    private fun openAppEntry(entry: AppSearchEntry): Boolean {
        if (!entry.isAvailable()) return false
        when (val route = entry.route) {
            is AppSearchEntry.Route.Deeplink ->
                return WalletContextManager.delegate?.get()
                    ?.handleDeeplink(route.link, DeeplinkOpenSource.INTERNAL_UI) == true

            is AppSearchEntry.Route.SettingsScreen ->
                navigationController?.tabBarController?.switchToSettings(route.make(context))

            AppSearchEntry.Route.Scanner -> onScan?.invoke() ?: return false
        }
        return true
    }

    /** Returns false when no app of the device opens the link */
    private fun openDapp(target: SearchTarget.Dapp): Boolean {
        val app = target.dapp
        val url = target.page ?: app.url
        val webUrl = url?.takeIf {
            it.startsWith("http://") || it.startsWith("https://")
        }
        // A connection through an outside browser goes on there
        val isOpenedOutside = when (app) {
            is MExploreSite -> app.isExternal || app.isTelegram
            is ApiDapp -> app.sse != null
            else -> true
        }
        if (webUrl == null || isOpenedOutside) {
            val intent = Intent(Intent.ACTION_VIEW)
            intent.setData(url?.toUri())
            return try {
                window?.startActivity(intent) != null
            } catch (_: Exception) {
                false
            }
        }
        openInAppBrowser(
            InAppBrowserConfig(
                url = webUrl,
                title = app.name,
                thumbnail = app.iconUrl,
                injectDappConnect = true,
                saveInVisitedHistory = true
            )
        )
        return true
    }

    private fun openOwnWallet(accountId: String, onOpened: () -> Unit) {
        val returnToWalletHome = makeReturnToWalletHome()
        if (accountId == AccountStore.activeAccountId) {
            returnToWalletHome {}
            onOpened()
            return
        }
        WalletCore.activateAccount(
            accountId,
            notifySDK = true,
            willPopTemporaryPushedWallets = true
        ) { res, err ->
            if (res == null || err != null) return@activateAccount
            returnToWalletHome {
                WalletCore.notifyEvent(
                    WalletEvent.AccountChangedInApp(persistedAccountsModified = false)
                )
            }
            onOpened()
        }
    }

    /**
     * Closes the search and shows Home of the current wallet. What runs between them hears of no open search. Made
     * ahead, as closing detaches the search from all of this.
     */
    private fun makeReturnToWalletHome(): (onSearchClosed: () -> Unit) -> Unit {
        val searchResume = searchResume
        val tabs = navigationController?.tabBarController
        val window = window
        val isOverScreen =
            navigationController?.searchOverlayHost?.searchResultNavigationController != null
        return { onSearchClosed ->
            searchResume?.close()
            onSearchClosed()
            tabs?.switchToWallet()
            if (isOverScreen) {
                window?.dismissToRoot()
                tabs?.mainNavigationController?.popToRoot(false)
            }
        }
    }

    private fun openExternalWallet(wallet: SearchTarget.ExternalWallet) {
        navigationController?.popToRoot(false)
        WalletContextManager.delegate?.get()?.openASingleWallet(
            wallet.network,
            // With its domain the wallet keeps it
            wallet.addressByChain.entries.associate { (chain, address) ->
                chain.name to (wallet.domain ?: address)
            },
            null
        )
    }

    // The search stack itself is torn down once the search loses focus, so results never go there.
    private val resultNavigationController: WNavigationController?
        get() = navigationController?.searchOverlayHost?.searchResultNavigationController
            ?: navigationController?.tabBarController?.mainNavigationController
            ?: navigationController

    // Switching to the Agent tab pops the main stack, so a chat opened from a host screen's search
    // (the token screen) is pushed onto that screen's stack instead, and Back returns to it.
    private val hostResultNavigationController: WNavigationController?
        get() = navigationController?.searchOverlayHost?.searchResultNavigationController
            ?.takeIf { window?.isWideLayout != true }

    private fun openCollectible(nft: ApiNft): Boolean {
        val accountId = AccountStore.activeAccountId ?: return false
        val navigation = resultNavigationController ?: return false
        val visibleNfts = NftStore.nftData
            ?.takeIf { it.accountId == accountId }
            ?.cachedNfts
            ?.filterNot { NftStore.shouldHide(accountId, it) }
            ?.takeIf { nfts -> nfts.any { it.address == nft.address } }
            ?: listOf(nft)
        navigation.push(NftVC(context, accountId, nft, visibleNfts))
        return true
    }

    private fun openCollection(collection: MCollectionTabToShow): Boolean {
        val accountId = AccountStore.activeAccountId ?: return false
        val navigation = resultNavigationController ?: return false
        navigation.push(
            AssetsVC(
                context,
                accountId,
                AssetsVC.ViewMode.COMPLETE,
                collectionMode = AssetsVC.CollectionMode.SingleCollection(collection),
                isShowingSingleCollection = true
            )
        )
        return true
    }

    private fun openToken(tokenBalance: MTokenBalance): Boolean {
        val account = AccountStore.activeAccount ?: return false
        val token = TokenStore.getToken(tokenBalance.token) ?: return false
        val navigation = resultNavigationController ?: return false
        navigation.push(TokenVC(context, account, token))
        return true
    }

    private fun openFuturesMarket(target: SearchTarget.FuturesMarket): Boolean {
        val account = AccountStore.activeAccount ?: return false
        if (account.accountId != target.accountId || !FuturesSearch.canRead(account)) return false
        val asset = PerpsStore.assetsById[target.assetId] ?: return false
        val navigation = resultNavigationController ?: return false
        navigation.push(FuturesPositionVC(context, asset.name))
        return true
    }

    private fun showAllAddonMatches(tabId: String) {
        navigationController?.tabBarController?.openAddonSearch(tabId, searchQuery.trim())
    }

    // Its cells exist only while an addon has matches to show
    private val searchAddonRows: AddonSearchRows
        get() = UiAddon.searchAddon?.searchRows ?: error("No addon search rows")

    private fun openAgent(prompt: String) {
        openAgent(prompt, AgentV2EntryPoint())
    }

    private fun openAgent(hint: AgentHint) {
        if (hint.isSupportRequest) {
            val presenter = resultNavigationController?.viewControllers?.lastOrNull() ?: return
            AgentNavigation.openSupportRequest(presenter) { presenter.showError(null) }
            return
        }
        val entryPoint = AgentV2EntryPoint(
            kind = "emptyState",
            surface = "agentTab",
            hintId = hint.id,
            catalogVersion = hint.catalogVersion
        )
        openAgent(hint.prompt, entryPoint)
    }

    private fun openAgent(prompt: String, entryPoint: AgentV2EntryPoint) {
        hostResultNavigationController?.let {
            it.push(AgentNavigation.newChatViewController(context, prompt, entryPoint))
            return
        }
        openInAgentTab { navigationController ->
            AgentNavigation.openNewChat(
                context,
                navigationController,
                prompt,
                entryPoint,
                fallbackNavigationController = resultNavigationController
            )
        }
    }

    private fun openRecentChat(result: AgentThreadSearchResult) {
        hostResultNavigationController?.let {
            it.push(AgentVC(context, result.thread))
            return
        }
        openInAgentTab { navigationController ->
            AgentNavigation.openThread(
                context,
                navigationController,
                result.thread,
                fallbackNavigationController = resultNavigationController
            )
        }
    }

    private fun openInAgentTab(open: (WNavigationController) -> Boolean) {
        val navigationController = navigationController ?: return
        if (!open(navigationController)) return
        (navigationController.searchOverlayHost ?: navigationController.tabBarController)
            ?.clearSearchFocus()
        navigationController.tabBarController?.searchExplore(
            query = null,
            focused = false,
            targetNavigationController = navigationController
        )
        navigationController.searchOverlayHost?.hideSearchOverlay()
    }

    /**
     * Runs [open], which takes [text] out of the app, unless the text may hold a secret. The rows of
     * the last result stay while the next one loads, so a tap can come before the text is checked.
     */
    private fun sendOut(text: String, open: () -> Unit) {
        window?.lifecycleScope?.launch {
            if (!SearchSecret.isIn(text)) open()
        }
    }

    /** Opens the Google search of the query, without the spaces around it, and lists it under Recent Searches */
    fun searchInGoogle(query: String) {
        val keyword = query.trim()
        val url = InAppBrowserVC.GOOGLE_SEARCH_URL + URLEncoder.encode(keyword, "UTF-8")
        openInAppBrowser(
            InAppBrowserConfig(
                url = url,
                injectDappConnect = true,
                saveInVisitedHistory = false
            )
        )
        ExploreHistoryStore.saveSearchHistory(keyword)
    }

    private fun openDeeplink(link: String) {
        WalletContextManager.delegate?.get()?.handleDeeplink(link, DeeplinkOpenSource.SEARCH)
    }

    private fun openWebsite(url: String) {
        openInAppBrowser(
            InAppBrowserConfig(
                url = url,
                injectDappConnect = true,
                saveInVisitedHistory = true
            )
        )
    }

    /** Call with a link known to hold no secret */
    private fun openInAppBrowser(config: InAppBrowserConfig) {
        val window = window ?: return
        val nav = WNavigationController(window)
        nav.setRoot(InAppBrowserVC(context, config))
        window.present(nav)
    }

    internal fun createCell(cellType: WCell.Type): WCell = when (cellType) {
        SEARCH_MATCH_CELL -> SearchBestMatchCell(context, SearchHistoryCell(context))

        SEARCH_BEST_RECENT_SEARCH_CELL ->
            SearchBestMatchCell(context, SearchHistoryCell(context)).apply {
                addClearAllButton(titleLabel)
            }

        SEARCH_SECTION_CELL -> SearchSectionCell(context)

        SEARCH_CHAT_HINT_CELL ->
            SearchChatHintCell(context, onTap = { hint -> openAgent(hint) })

        SEARCH_RECENT_CHAT_CELL ->
            SearchRecentChatCell(
                context,
                onTap = { open(SearchTarget.Chat(it)) },
                onStart = { openAgent("") }
            )

        SEARCH_BEST_CHAT_CELL ->
            SearchBestMatchCell(context, createCell(SEARCH_RECENT_CHAT_CELL))

        SEARCH_LOADING_CELL -> SearchLoadingCell(context)

        SEARCH_RETRY_CELL -> SearchRetryCell(context)

        SEARCH_COLLECTIBLE_CELL -> SearchCollectibleCell(context, onTap = ::open)

        SEARCH_TOKEN_CELL -> TokenCell(context, TokensVC.Mode.HOME, compact = true).apply {
            onTap = { tokenBalance -> open(SearchTarget.Token(tokenBalance)) }
        }

        SEARCH_FUTURES_MARKET_CELL -> TokenCell(context, TokensVC.Mode.HOME, compact = true)

        SEARCH_BEST_FUTURES_MARKET_CELL -> SearchBestMatchCell(
            context,
            createCell(SEARCH_FUTURES_MARKET_CELL)
        )

        SEARCH_ADDON_MATCH_CELL -> searchAddonRows.makeCell(context) { match ->
            open(SearchTarget.AddonMatch(match))
        }

        SEARCH_ALL_ADDON_MATCHES_CELL -> SearchItemCell(
            context,
            iconRes = searchAddonRows.showAllIconRes,
            iconColor = WColor.PrimaryText,
            onTap = { showAllAddonMatches(searchAddonRows.tabId) }
        )

        SEARCH_AGENT_CELL -> SearchItemCell(
            context,
            iconRes = io.mywallet.app_air.icons.R.drawable.ic_agent_search,
            iconColor = WColor.PrimaryText,
            onTap = { prompt -> sendOut(prompt) { openAgent(prompt) } }
        )

        SEARCH_GOOGLE_CELL -> SearchItemCell(
            context,
            iconColor = WColor.PrimaryText,
            onTap = { keyword -> sendOut(keyword) { searchInGoogle(keyword) } }
        )

        SEARCH_BEST_TOKEN_CELL -> SearchBestMatchCell(
            context,
            TokenCell(context, TokensVC.Mode.HOME, compact = true).apply {
                onTap = { tokenBalance -> open(SearchTarget.Token(tokenBalance)) }
            }
        )

        SEARCH_BEST_WALLET_CELL -> SearchBestMatchCell(
            context,
            SearchWalletCell(
                context,
                onTapOwnWallet = ::open,
                onTapExternalWallet = ::open
            )
        )

        SEARCH_BEST_LOADING_CELL -> SearchBestMatchCell(context, SearchLoadingCell(context))

        SEARCH_BEST_DAPP_CELL -> SearchBestMatchCell(
            context,
            SearchDappCell(context, onTap = ::open)
        )

        SEARCH_BEST_NFT_CELL -> SearchBestMatchCell(
            context,
            SearchCollectibleCell(context, onTap = ::open)
        )

        SEARCH_APP_ITEM_CELL -> SearchAppItemCell(context, onTap = { open(SearchTarget.App(it)) })

        SEARCH_BEST_APP_ITEM_CELL -> SearchBestMatchCell(
            context,
            SearchAppItemCell(context, onTap = { open(SearchTarget.App(it)) })
        )

        SEARCH_BEST_AGENT_CELL -> SearchBestMatchCell(
            context,
            SearchItemCell(
                context,
                iconRes = R.drawable.ic_agent_search,
                iconColor = WColor.PrimaryText,
                onTap = { prompt -> sendOut(prompt) { openAgent(prompt) } }
            )
        )

        SEARCH_BEST_WEBSITE_CELL -> SearchBestMatchCell(
            context,
            SearchItemCell(
                context,
                iconRes = R.drawable.ic_explore,
                iconColor = WColor.PrimaryText,
                onTap = { searchDataSource.openBestLink() }
            )
        )

        SEARCH_SELECTOR_TITLE_CELL -> SearchSelectorHeaderCell(context)

        else -> createSharedCell(cellType)
    }

    private fun createSharedCell(cellType: WCell.Type): WCell = when (cellType) {
        GAP_CELL -> GapCell(context)

        SEARCH_WALLET_CELL -> SearchWalletCell(
            context,
            onTapOwnWallet = ::open,
            onTapExternalWallet = ::open
        )

        RECENT_SEARCH_TITLE_CELL -> HeaderCell(context).apply {
            titleLabel.setStyle(14f, WFont.Medium)
            addClearAllButton(titleLabel)
        }

        SEARCH_TITLE_CELL -> HeaderCell(context)

        SEARCH_DAPP_CELL -> SearchDappCell(context, onTap = ::open)

        SEARCH_NOTE_CELL -> SearchNoteCell(context)

        SEARCH_HISTORY_CELL -> SearchHistoryCell(context)

        else -> throw IllegalStateException("Unexpected search cell type: $cellType")
    }

    /** Puts "Clear All", which removes every past search, at the end of the header with [titleLabel] */
    private fun WCell.addClearAllButton(titleLabel: WLabel) {
        val clearAllButton = object : WLabel(context) {
            private val ripple = WRippleDrawable.create(20f.dp)

            init {
                background = ripple
            }

            override fun updateTheme() {
                super.updateTheme()
                ripple.rippleColor = WColor.TintRipple.color
            }
        }.apply {
            text = LocaleController.getString("Clear All")
            setStyle(14f, WFont.Regular)
            setTextColor(WColor.Tint)
            setPadding(12.dp, 4.dp, 12.dp, 4.dp)
            setOnClickListener { clearRecentSearches() }
            updateTheme()
        }
        addView(clearAllButton)
        setConstraints {
            toEnd(clearAllButton, 8f)
            centerYToCenterY(clearAllButton, titleLabel)
        }
    }
}
