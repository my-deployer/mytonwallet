package io.mywallet.app_air.uifutures.viewControllers.futuresPosition

import io.mywallet.app_air.uicomponents.widgets.chart.WLineChartAnnotations
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesActivityEntry
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesMarketTrades
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesOperationActivity
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesQuoteResult
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.PERPS_QUOTE_FAILED
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.prepareFuturesQuote
import io.mywallet.app_air.walletbasecontext.utils.MHistoryTimePeriod
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDraftRequest
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import io.mywallet.app_air.walletcore.moshi.PERPS_UNIT_CURRENCY
import io.mywallet.app_air.walletcore.stores.OperationsStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import java.lang.ref.WeakReference
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

internal fun MApiPerpsNativePosition.closeDraft() = MApiPerpsDraftRequest(
    assetId = assetId,
    side = side,
    amount = "0",
    unit = PERPS_UNIT_CURRENCY,
    leverage = leverage,
    editing = true,
    close = true,
    withdrawToWallet = false,
    slippage = PerpsStore.slippage
)

class FuturesPositionVM(private val coin: String, accountId: String?, delegate: Delegate) :
    WalletCore.EventObserver {
    interface Delegate {
        fun positionUpdated()
        fun priceDataUpdated()
    }

    private val delegate = WeakReference(delegate)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    /** The period whose chart was last requested; `null` until the asset is known. */
    private var historyPeriod: MHistoryTimePeriod? = null
    private var isDestroyed = false
    private var chartRefreshJob: Job? = null
    private var closeEstimateJob: Job? = null
    private val marketTrades = FuturesMarketTrades(scope) {
        updateActivities()
        this.delegate.get()?.positionUpdated()
    }

    var accountId = accountId
        private set

    var asset: MApiPerpsListedAsset? = null
        private set

    /** The open position in this market, or `null` once the account's positions show there is none. */
    var position: MApiPerpsNativePosition? = null
        private set

    /**
     * The account's trades in this market loaded so far, over all its positions, newest first, with the market's orders
     * that run as long operations or stopped among them by time, as on iOS and Classic
     */
    var activities: List<FuturesActivityEntry> = emptyList()
        private set

    /** The newest trades of the market are still to come, or older ones are left to load */
    val hasMoreActivities: Boolean
        get() = !marketTrades.hasLoaded || marketTrades.hasMore

    var historyData: Array<Array<Double>>? = null
        private set

    /** [historyData] is the saved copy, shown until the period's fresh history arrives */
    var isHistoryRestored = false
        private set

    val chartAnnotations: WLineChartAnnotations?
        get() = position?.let { buildPositionChartAnnotations(it, marketTrades.trades()) }

    /** Remembered per account, as the token screen remembers its period. */
    var selectedPeriod: MHistoryTimePeriod = accountId
        ?.let(WGlobalStorage::currentFuturesPeriod)
        ?.let { value -> MHistoryTimePeriod.entries.find { it.value == value } }
        ?: MHistoryTimePeriod.DAY
        set(value) {
            if (field == value) return
            field = value
            accountId?.let {
                WGlobalStorage.setCurrentFuturesPeriod(it, value.value)
            }
            historyData = null
            isHistoryRestored = false
            delegate.get()?.priceDataUpdated()
            loadPriceHistory()
        }

    val displayName: String
        get() = asset?.displayName ?: asset?.symbol ?: coin

    val description: String?
        get() = marketTrades.description?.description ?: asset?.description

    /** The English text that [description] translates */
    val originalDescription: String?
        get() = marketTrades.description?.originalDescription

    /** Stand-in token for the price chart, which shows its USD price. */
    val chartToken: MToken?
        get() {
            val asset = asset ?: return null
            val context = asset.context
            val markPrice = context?.markPx?.toDoubleOrNull() ?: return null
            val percentChange24h = context.percentChange24h ?: context.prevDayPx
                ?.toDoubleOrNull()
                ?.takeIf { it > 0 }
                ?.let { (markPrice / it - 1) * 100 }
            return MToken(
                JSONObject().apply {
                    put("tokenId", "$CHART_TOKEN_ID_PREFIX$coin")
                    put("symbol", asset.symbol)
                    put("name", displayName)
                    put("decimals", CHART_DECIMALS)
                    put("priceUsd", markPrice)
                    asset.image?.let { put("image", it) }
                    percentChange24h?.let { put("percentChange24h", it) }
                }
            )
        }

    fun start() {
        WalletCore.registerObserver(this)
        rebuild()
        refresh()
    }

    fun switchAccount(accountId: String) {
        if (this.accountId == accountId) return
        this.accountId = accountId
        position = null
        activities = emptyList()
        rebuild()
    }

    fun onDestroy() {
        isDestroyed = true
        scope.cancel()
        WalletCore.unregisterObserver(this)
    }

    /** Quotes closing the whole position, for review. */
    fun prepareClose(onResult: (FuturesQuoteResult) -> Unit) {
        val position = position
        val asset = position?.asset?.id
        val accountId = accountId
        if (position == null || asset == null || accountId == null) {
            return onResult(FuturesQuoteResult(null, PERPS_QUOTE_FAILED))
        }
        closeEstimateJob?.cancel()
        closeEstimateJob = scope.launch {
            onResult(
                prepareFuturesQuote(accountId, position.closeDraft(), loadsFunding = false)
            )
        }
    }

    fun refresh() {
        PerpsStore.refresh()
        marketTrades.refresh()
    }

    /** Keeps the mark price, P&L, liquidation and the market's trades live while the screen is shown. */
    fun startPolling() {
        PerpsStore.watch(this)
        marketTrades.startPolling()
    }

    fun stopPolling() {
        PerpsStore.unwatch(this)
        marketTrades.stopPolling()
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            WalletEvent.PerpsUpdated, WalletEvent.OperationsUpdated -> rebuild()

            // Every amount and the chart's prices are in the base currency
            WalletEvent.BaseCurrencyChanged -> {
                rebuild()
                delegate.get()?.priceDataUpdated()
            }

            // Prices arrive every second, so they redraw the screen without reading its history again
            WalletEvent.PerpsPricesUpdated -> {
                val asset = PerpsStore.assetsByCoin[coin]
                val current = PerpsStore.displayedPositions(accountId).firstOrNull {
                    it.coin == coin
                }
                if (asset == this.asset && current == position) return
                this.asset = asset
                position = current
                delegate.get()?.positionUpdated()
            }

            WalletEvent.SideGuttersChanged -> delegate.get()?.positionUpdated()

            else -> {}
        }
    }

    private fun rebuild() {
        val asset = PerpsStore.assetsByCoin[coin]
        this.asset = asset
        position = PerpsStore.displayedPositions(accountId).firstOrNull { it.coin == coin }
        accountId?.let(OperationsStore::load)
        marketTrades.follow(accountId, position?.assetId ?: asset?.id)
        updateActivities()
        delegate.get()?.positionUpdated()
        if (historyPeriod == null) loadPriceHistory()
    }

    private fun updateActivities() {
        // The market's trades include the account's, so an order's trade listed in either replaces it
        val trades = marketTrades.activities()
        val orders = (position?.assetId ?: asset?.id)
            ?.let { FuturesOperationActivity.make(accountId, it, trades) }
            .orEmpty()
        activities = FuturesActivityEntry.merge(orders, trades)
    }

    /** Loads the market's older trades, as the screen scrolls near the end of those it lists */
    fun loadMoreActivities() = marketTrades.loadMore()

    /** As TokenVM does: a network result schedules the next refresh, which skips the cache. */
    private fun loadPriceHistory(useCache: Boolean = true) {
        val asset = asset?.id ?: return
        val period = selectedPeriod
        historyPeriod = period
        PerpsStore.loadPriceHistory(asset, period) { data, isFromCache ->
            if (isDestroyed || period != selectedPeriod || asset != this.asset?.id) {
                return@loadPriceHistory
            }
            if (!useCache && isFromCache) return@loadPriceHistory
            if (!isFromCache) scheduleChartRefresh(period)
            if (data == null) {
                // Without a fresh history the saved one stands for the period
                if (isHistoryRestored) {
                    isHistoryRestored = false
                    delegate.get()?.priceDataUpdated()
                }
                return@loadPriceHistory
            }
            historyData = data
            isHistoryRestored = isFromCache
            delegate.get()?.priceDataUpdated()
        }
    }

    private fun scheduleChartRefresh(period: MHistoryTimePeriod) {
        chartRefreshJob?.cancel()
        chartRefreshJob = scope.launch {
            delay(CHART_UPDATE_INTERVAL_MS)
            if (period == selectedPeriod) loadPriceHistory(useCache = false)
        }
    }

    private companion object {
        const val CHART_UPDATE_INTERVAL_MS = 15_000L
        const val CHART_TOKEN_ID_PREFIX = "perps:"
        const val CHART_DECIMALS = 9
    }
}
