package io.mywallet.app_air.uifutures.viewControllers.futuresPositions

import android.annotation.SuppressLint
import android.content.Context
import android.widget.LinearLayout
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.commonViews.cells.HeaderCell
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.FuturesPositionCell
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.FuturesShowAllPositionsCell
import io.mywallet.app_air.uifutures.viewControllers.futuresPosition.FuturesPositionVC
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore

/**
 * Wallet home's My Positions card, as on iOS: the shown wallet's open Futures positions, in the
 * rows of the Futures screen, from the snapshot the store has, including one the cache restored at
 * launch. Up to five show, with Show All Positions; a tap opens a position over Home.
 */
@SuppressLint("ViewConstructor")
class FuturesPositionsHomeSectionView(
    context: Context,
    private val screen: () -> WViewController?
) : LinearLayout(context),
    WThemedView {

    // The title as Home's Activity shows its own
    private val headerCell = HeaderCell(context)
    private val rowsView = LinearLayout(context).apply { orientation = VERTICAL }
    private val showAllCell = FuturesShowAllPositionsCell(
        context,
        LocaleController.getString("Show All Positions")
    ) { screen()?.presentInNavigation(FuturesPositionsVC(context)) }
    private val rowCells = mutableListOf<FuturesPositionCell>()

    private var accountId: String? = null
    private var positions = emptyList<MApiPerpsNativePosition>()
    private var positionCount = 0
    private var isViewOnly = false
    private var isStale = false

    // The rate of the base currency the rows show their values at
    private var shownRate: Double? = null

    // When Home last read each wallet's positions, which it does again at most once a minute
    private val readTimes = mutableMapOf<String, Long>()

    init {
        orientation = VERTICAL
        // The cell sets its own height when it attaches
        addView(headerCell, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        addView(rowsView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        addView(showAllCell, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
    }

    /** Reads the wallet's open positions; returns whether there are any to show */
    fun update(accountId: String?): Boolean {
        this.accountId = accountId
        val account = AccountStore.accountById(accountId)
        // As on iOS, a wallet without Futures shows nothing, and one that can't trade still shows
        // its positions
        val snapshot = PerpsStore.snapshotFor(accountId)
            ?.takeIf { ConfigStore.isFuturesEnabled && PerpsStore.perpsAddress(account) != null }
        val openPositions = snapshot?.openPositions.orEmpty()
        positionCount = openPositions.size
        positions = openPositions.take(PREVIEW_LIMIT)
        isViewOnly = account?.isViewOnly == true
        isStale = PerpsStore.isSnapshotStale(accountId)
        if (isStale && positions.isNotEmpty()) accountId?.let(::readAgainIfOld)
        return positions.isNotEmpty()
    }

    /** Whether [event] changes what the card shows */
    fun refreshesOn(event: WalletEvent): Boolean = when (event) {
        WalletEvent.PerpsUpdated,
        WalletEvent.FuturesAvailabilityChanged,
        WalletEvent.BaseCurrencyChanged -> true

        // Values show in the base currency
        WalletEvent.TokensChanged ->
            positions.isNotEmpty() && TokenStore.baseCurrencyRate != shownRate

        else -> false
    }

    fun render() {
        headerCell.configure(
            LocaleController.getString(if (isViewOnly) "Open Positions" else "My Positions"),
            titleColor = WColor.Tint,
            topRounding = HeaderCell.TopRounding.NORMAL
        )
        while (rowCells.size < positions.size) {
            val cell = FuturesPositionCell(context, ::openPosition)
            rowCells.add(cell)
            rowsView.addView(
                cell,
                LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT)
            )
        }
        while (rowCells.size > positions.size) {
            rowsView.removeView(rowCells.removeAt(rowCells.lastIndex))
        }
        val hasMore = positionCount > positions.size
        positions.forEachIndexed { index, position ->
            rowCells[index].configure(
                position,
                isFirst = false,
                isLast = index == positions.lastIndex && !hasMore,
                isStale = isStale
            )
        }
        showAllCell.visibility = if (hasMore) VISIBLE else GONE
        if (hasMore) showAllCell.configure(positionCount)
        shownRate = TokenStore.baseCurrencyRate
        // Home's list has its own gutter, which the Futures cells would add again, and its own
        // gap under the card, which the last cell's bottom spacing would add again
        (listOf(headerCell, showAllCell) + rowCells).forEach {
            it.setPadding(0, it.paddingTop, 0, 0)
        }
    }

    override fun updateTheme() {
        headerCell.updateTheme()
        rowCells.forEach { it.updateTheme() }
        showAllCell.updateTheme()
    }

    // The position's screen shows the active wallet's position
    private fun openPosition(position: MApiPerpsNativePosition) {
        if (accountId != AccountStore.activeAccountId) return
        val screen = screen() ?: return
        val navigation = screen.navigationController?.tabBarController?.mainNavigationController
            ?: screen.navigationController
        navigation?.push(FuturesPositionVC(context, position.coin))
    }

    // Nothing pushes positions to Home, so it reads the active wallet's again once they are a
    // minute old, at most once a minute; a read ends with an update that calls this again
    private fun readAgainIfOld(accountId: String) {
        if (accountId != AccountStore.activeAccountId) return
        val now = System.currentTimeMillis()
        val lastRead = readTimes[accountId]
        if (lastRead != null && now - lastRead < READ_INTERVAL_MS) return
        readTimes[accountId] = now
        PerpsStore.loadSnapshot()
    }

    private companion object {
        const val PREVIEW_LIMIT = 5
        const val READ_INTERVAL_MS = 60_000L
    }
}
