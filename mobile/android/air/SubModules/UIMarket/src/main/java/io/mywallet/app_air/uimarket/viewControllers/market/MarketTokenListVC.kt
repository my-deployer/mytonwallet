package io.mywallet.app_air.uimarket.viewControllers.market

import android.annotation.SuppressLint
import android.content.Context
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.uicomponents.R as UIComponentsR
import io.mywallet.app_air.uicomponents.base.IBottomBarHost
import io.mywallet.app_air.uicomponents.base.WRecyclerViewAdapter
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingLocalized
import io.mywallet.app_air.uicomponents.helpers.LastItemPaddingDecoration
import io.mywallet.app_air.uicomponents.search.ScreenSearch
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WRecyclerView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uimarket.viewControllers.market.cells.MarketTokenListCell
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.utils.IndexPath
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import java.lang.ref.WeakReference
import kotlin.math.max

@SuppressLint("ViewConstructor")
class MarketTokenListVC(
    context: Context,
    private val screenTitle: String,
    private val tokens: List<MarketToken>
) : WViewController(context),
    WRecyclerViewAdapter.WRecyclerViewDataSource,
    IBottomBarHost {
    @Suppress("PropertyName")
    override val TAG = "MarketTokenList"

    override val shouldDisplayBottomBar = true

    private val rvAdapter = WRecyclerViewAdapter(WeakReference(this), arrayOf(TOKEN_CELL))
    private val lastItemPaddingDecoration = LastItemPaddingDecoration(0)
    private val recyclerView by lazy {
        WRecyclerView(this).apply {
            adapter = rvAdapter
            layoutManager = LinearLayoutManager(context)
            itemAnimator = null
            addItemDecoration(lastItemPaddingDecoration)
            clipToPadding = false
        }
    }

    private val search = ScreenSearch(this, UIComponentsR.id.market_list_search_input)

    override val bottomBarTop: Int
        get() = search.bottomBarTop

    override val additionalBottomGradientHeight: Int
        get() = search.gradientHeight

    override fun setupViews() {
        super.setupViews()
        setupNavBar(true)
        setNavTitle(LocaleController.getString(screenTitle))
        view.addView(recyclerView, ViewGroup.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        search.setupViews()
        view.setConstraints {
            allEdges(recyclerView)
        }
        updateRecyclerViewInsets()
        updateTheme()
    }

    override fun updateTheme() {
        super.updateTheme()
        view.setBackgroundColor(WColor.SecondaryBackground.color)
        rvAdapter.updateTheme()
        search.updateTheme()
    }

    override fun insetsUpdated() {
        super.insetsUpdated()
        updateRecyclerViewInsets()
        search.insetsUpdated()
    }

    override fun onSizeChanged(w: Int, h: Int, oldW: Int, oldH: Int) {
        super.onSizeChanged(w, h, oldW, oldH)
        search.onSizeChanged(w, oldW)
    }

    private fun updateRecyclerViewInsets() {
        recyclerView.setPaddingLocalized(
            ViewConstants.HORIZONTAL_PADDINGS.dp + additionalTabletPadding + systemBarStartInset,
            navigationBar?.calculatedMinHeight ?: 0,
            ViewConstants.HORIZONTAL_PADDINGS.dp + systemBarEndInset,
            0
        )
        val bottomPadding = max(navigationController?.bottomInset ?: 0, search.contentBottomInset)
        if (lastItemPaddingDecoration.padding != bottomPadding) {
            lastItemPaddingDecoration.padding = bottomPadding
            recyclerView.invalidateItemDecorations()
        }
    }

    override fun scrollToTop() {
        recyclerView.smoothScrollToPosition(0)
    }

    override fun viewWillAppear() {
        super.viewWillAppear()
        search.searchResume.onShown()
    }

    override fun viewWillDisappear() {
        search.searchResume.onHidden()
        super.viewWillDisappear()
    }

    override fun viewDidEnterForeground() {
        super.viewDidEnterForeground()
        search.searchResume.onShown()
    }

    override fun onBackPressed(): Boolean = search.onBackPressed() && super.onBackPressed()

    override fun recyclerViewNumberOfSections(rv: RecyclerView): Int = 1

    override fun recyclerViewNumberOfItems(rv: RecyclerView, section: Int): Int = tokens.size

    override fun recyclerViewCellType(rv: RecyclerView, indexPath: IndexPath): WCell.Type =
        TOKEN_CELL

    override fun recyclerViewCellView(rv: RecyclerView, cellType: WCell.Type): WCell =
        MarketTokenListCell(context) {
            WalletCore.notifyEvent(WalletEvent.OpenToken(it.id))
        }

    override fun recyclerViewConfigureCell(
        rv: RecyclerView,
        cellHolder: WCell.Holder,
        indexPath: IndexPath
    ) {
        (cellHolder.cell as MarketTokenListCell).configure(tokens[indexPath.row])
    }

    override fun onDestroy() {
        search.onDestroy()
        super.onDestroy()
    }

    private companion object {
        val TOKEN_CELL = WCell.Type(1)
    }
}
