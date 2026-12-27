package io.mywallet.app_air.uifutures.viewControllers.futuresMarkets

import android.annotation.SuppressLint
import android.content.Context
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import io.mywallet.app_air.uicomponents.base.IBottomBarHost
import io.mywallet.app_air.uicomponents.base.WRecyclerViewAdapter
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.extensions.setPaddingLocalized
import io.mywallet.app_air.uicomponents.helpers.SelectiveItemAnimator
import io.mywallet.app_air.uicomponents.search.ScreenSearch
import io.mywallet.app_air.uicomponents.widgets.WCell
import io.mywallet.app_air.uicomponents.widgets.WRecyclerView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uifutures.FuturesScreen
import io.mywallet.app_air.uifutures.R
import io.mywallet.app_air.uifutures.viewControllers.futures.FuturesVM
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.FuturesMarketRowCell
import io.mywallet.app_air.uifutures.viewControllers.futuresPosition.FuturesPositionVC
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcontext.utils.IndexPath
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsMarketSection
import java.lang.ref.WeakReference
import kotlin.math.max

/** The markets of one Futures group, or every market by trading volume; opened from Show All. */
@SuppressLint("ViewConstructor")
class FuturesMarketsVC(context: Context, private val groupId: String) :
    WViewController(context),
    FuturesScreen,
    IBottomBarHost,
    WRecyclerViewAdapter.WRecyclerViewDataSource,
    FuturesVM.Delegate {
    @Suppress("PropertyName")
    override val TAG = "FuturesMarkets"

    override val shouldDisplayBottomBar = true

    private val futuresVM by lazy { FuturesVM(this) }
    private var markets: List<MApiPerpsListedAsset> = emptyList()

    private val search = ScreenSearch(this, R.id.futures_list_search_input)

    override val bottomBarTop: Int
        get() = search.bottomBarTop

    override val additionalBottomGradientHeight: Int
        get() = search.gradientHeight

    private val rvAdapter = WRecyclerViewAdapter(WeakReference(this), arrayOf(MARKET_CELL)).apply {
        setHasStableIds(true)
    }

    private val scrollListener = object : RecyclerView.OnScrollListener() {
        override fun onScrolled(recyclerView: RecyclerView, dx: Int, dy: Int) {
            if (dy != 0) updateBlurViews(recyclerView)
        }
    }

    private val recyclerView by lazy {
        WRecyclerView(this).apply {
            adapter = rvAdapter
            layoutManager = LinearLayoutManager(context)
            clipToPadding = false
            itemAnimator = SelectiveItemAnimator().apply {
                setAll(WGlobalStorage.getAreAnimationsActive())
            }
            addOnScrollListener(scrollListener)
        }
    }

    override fun setupViews() {
        super.setupViews()
        setupNavBar(true)
        setNavTitle(group?.title ?: LocaleController.getString("Futures Market"))
        view.addView(recyclerView, ViewGroup.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        search.setupViews()
        view.setConstraints {
            allEdges(recyclerView)
        }
        futuresVM.start()
        insetsUpdated()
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
        recyclerView.setPaddingLocalized(
            additionalTabletPadding + systemBarStartInset,
            navigationBar?.calculatedMinHeight ?: 0,
            systemBarEndInset,
            max(navigationController?.bottomInset ?: 0, search.contentBottomInset)
        )
        search.insetsUpdated()
    }

    override fun onSizeChanged(w: Int, h: Int, oldW: Int, oldH: Int) {
        super.onSizeChanged(w, h, oldW, oldH)
        search.onSizeChanged(w, oldW)
    }

    override fun scrollToTop() {
        recyclerView.smoothScrollToPosition(0)
    }

    override fun futuresUpdated() {
        updateMarkets()
    }

    override fun marketPricesUpdated() {
        updateMarkets(isPriceUpdate = true)
    }

    private val group: MApiPerpsMarketSection?
        get() = futuresVM.marketGroups.firstOrNull { it.id == groupId }

    /** A price update rebinds only the rows whose markets changed, unless the list itself changed. */
    private fun updateMarkets(isPriceUpdate: Boolean = false) {
        val oldMarkets = markets
        setNavTitle(group?.title ?: LocaleController.getString("Futures Market"), animated = false)
        markets = group?.assets ?: futuresVM.markets
        val isSameList = markets.map { it.id } == oldMarkets.map { it.id }
        if (!isPriceUpdate || !isSameList) return rvAdapter.reloadData()
        markets.forEachIndexed { index, market ->
            if (market != oldMarkets[index]) rvAdapter.notifyItemChanged(index, REBIND_PAYLOAD)
        }
    }

    override fun viewWillAppear() {
        super.viewWillAppear()
        futuresVM.isShown = true
        search.searchResume.onShown()
    }

    override fun viewWillDisappear() {
        search.searchResume.onHidden()
        super.viewWillDisappear()
        futuresVM.isShown = false
    }

    override fun viewDidEnterForeground() {
        super.viewDidEnterForeground()
        search.searchResume.onShown()
    }

    override fun onBackPressed(): Boolean = search.onBackPressed() && super.onBackPressed()

    override fun onDestroy() {
        search.onDestroy()
        futuresVM.stop()
        recyclerView.removeOnScrollListener(scrollListener)
        recyclerView.adapter = null
        recyclerView.layoutManager = null
        super.onDestroy()
    }

    private fun openMarket(market: MApiPerpsListedAsset) {
        navigationController?.push(FuturesPositionVC(context, market.name))
    }

    override fun recyclerViewNumberOfSections(rv: RecyclerView): Int = 1

    override fun recyclerViewNumberOfItems(rv: RecyclerView, section: Int): Int = markets.size

    override fun recyclerViewCellItemId(rv: RecyclerView, indexPath: IndexPath): String =
        markets[indexPath.row].name

    override fun recyclerViewCellType(rv: RecyclerView, indexPath: IndexPath): WCell.Type =
        MARKET_CELL

    override fun recyclerViewCellView(rv: RecyclerView, cellType: WCell.Type): WCell =
        FuturesMarketRowCell(context, ::openMarket)

    override fun recyclerViewConfigureCell(
        rv: RecyclerView,
        cellHolder: WCell.Holder,
        indexPath: IndexPath
    ) {
        val index = indexPath.row
        (cellHolder.cell as? FuturesMarketRowCell)?.configure(
            markets[index],
            isFirst = index == 0,
            isLast = index == markets.lastIndex
        )
    }

    private companion object {
        val MARKET_CELL = WCell.Type(1)

        // A payload rebinds without a crossfade
        const val REBIND_PAYLOAD = "rebind"
    }
}
