package io.mywallet.app_air.uiassets.viewControllers.token

import android.content.Context
import android.net.ConnectivityManager
import android.os.SystemClock
import io.mywallet.app_air.uiassets.viewControllers.token.helpers.buildTokenChartAnnotations
import io.mywallet.app_air.uicomponents.widgets.chart.WLineChartAnnotations
import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import io.mywallet.app_air.walletbasecontext.utils.MHistoryTimePeriod
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.helpers.ActivityLoader
import io.mywallet.app_air.walletcore.helpers.IActivityLoader
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.moshi.ApiPriceHistoryBackfill
import io.mywallet.app_air.walletcore.moshi.MApiTokenDetails
import io.mywallet.app_air.walletcore.moshi.MApiTransaction
import io.mywallet.app_air.walletcore.stores.OperationsStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.lang.ref.WeakReference
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class TokenVM(
    val context: Context,
    private val accountId: String,
    val token: MToken,
    private val supportsTokenChain: Boolean,
    val delegate: WeakReference<Delegate>
) : WalletCore.EventObserver,
    IActivityLoader.Delegate {

    sealed interface TokenInfoState {
        data object Loading : TokenInfoState
        data class Details(val info: MApiTokenDetails.TokenInfo) : TokenInfoState
        data object Fallback : TokenInfoState

        companion object {
            fun resolved(info: MApiTokenDetails.TokenInfo?): TokenInfoState =
                if (info?.hasPublicInformation == true) Details(info) else Fallback
        }
    }

    companion object {
        const val CHART_UPDATE_INTERVAL = 15_000L
        const val TOKEN_INFO_RETRY_INTERVAL = 5_000L
    }

    interface Delegate {
        fun dataUpdated(isUpdateEvent: Boolean)
        fun loadedAll()
        fun priceDataUpdated()
        fun tokenInfoUpdated()
        fun stateChanged()
        fun accountChanged()
        fun accountRemoved()
        fun cacheNotFound()
    }

    var selectedPeriod: MHistoryTimePeriod =
        MHistoryTimePeriod.entries
            .find { it.value == WGlobalStorage.currentTokenPeriod(accountId) }
            ?: MHistoryTimePeriod.DAY
        set(value) {
            field = value
            WGlobalStorage.setCurrentTokenPeriod(accountId, value.value)
            historyData = null
            backfill = null
            isHistoryRestored = false
            updateChartAnnotations()
            delegate.get()?.priceDataUpdated()
            loadPriceHistoryChart(value)
        }

    var historyData: Array<Array<Double>>? = null
        private set

    /** [historyData] is the saved copy, shown until the period's fresh history arrives */
    var isHistoryRestored = false
        private set

    var backfill: ApiPriceHistoryBackfill? = null
    var activityLoader: IActivityLoader? = null
    val showingTransactions: List<MApiTransaction>?
        get() = if (supportsTokenChain) activityLoader?.showingTransactions else emptyList()
    var tokenInfoState: TokenInfoState = initialTokenInfoState()
        private set

    var chartAnnotations: WLineChartAnnotations? = null
        private set

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var tokenInfoJob: Job? = null

    // The transfers that started long operations, which follow them
    private var operationStatuses = OperationsStore.activityStatuses(accountId)

    // How the closes of the perps rows stopped at sending their proceeds, which the rows tell
    private var perpsWithdrawalStops = OperationsStore.perpsWithdrawalStops(accountId)

    // The Futures history whose trades the perps rows show
    private var perpsFills = PerpsStore.fillsFor(accountId)

    /** A period loaded in advance, and the load of that period waiting for it */
    private class PriceHistoryPrefetch {
        var isDone = false
        var data: Array<Array<Double>>? = null
        var backfill: ApiPriceHistoryBackfill? = null
        var loadedAt = 0L
        var onDone: (() -> Unit)? = null
    }

    private val priceHistoryPrefetches = HashMap<MHistoryTimePeriod, PriceHistoryPrefetch>()
    private var prefetchedCurrency: MBaseCurrency? = null

    init {
        WalletCore.registerObserver(this)
    }

    fun onDestroy() {
        scope.cancel()
        priceHistoryPrefetches.clear()
        WalletCore.unregisterObserver(this)
    }

    fun refreshTransactions() {
        activityLoader?.clean()
        activityLoader = null
        if (supportsTokenChain) {
            activityLoader = ActivityLoader(
                context,
                accountId,
                token.tokenId,
                WeakReference(this)
            )
            activityLoader?.askForActivities()
        } else {
            delegate.get()?.dataUpdated(isUpdateEvent = false)
        }
        loadPriceHistoryChart(selectedPeriod)
        loadTokenInfo()
    }

    private fun initialTokenInfoState(): TokenInfoState =
        TokenStore.cachedTokenDetails(token.tokenId)?.let {
            TokenInfoState.resolved(it.tokenInfo)
        } ?: TokenInfoState.Loading

    private fun loadTokenInfo() {
        tokenInfoJob?.cancel()
        tokenInfoJob = scope.launch {
            val cachedDetails = TokenStore.awaitCachedTokenDetails(accountId, token.tokenId)
            cachedDetails?.let {
                withContext(Dispatchers.Main) {
                    setTokenInfoState(TokenInfoState.resolved(it.tokenInfo))
                }
            }
            while (isActive) {
                val state = try {
                    val refreshedDetails = TokenStore.refreshTokenDetails(accountId, token)
                    refreshedDetails?.let {
                        TokenInfoState.resolved(it.tokenInfo)
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Throwable) {
                    null
                }
                if (state != null) {
                    withContext(Dispatchers.Main) {
                        setTokenInfoState(state)
                    }
                    break
                }
                delay(TOKEN_INFO_RETRY_INTERVAL)
            }
        }
    }

    private fun setTokenInfoState(state: TokenInfoState) {
        if (tokenInfoState == state) return
        tokenInfoState = state
        delegate.get()?.tokenInfoUpdated()
    }

    /**
     * Loads the periods the chart can switch to that have no fresh cache, once per base currency, so that switching
     * does not wait for the network. Skipped while Data Saver is on.
     */
    fun prefetchPriceHistory() {
        val currency = WalletCore.baseCurrency
        if (prefetchedCurrency == currency || token.isLpToken || isDataSaverOn()) return
        prefetchedCurrency = currency
        for (period in MHistoryTimePeriod.allPeriods) {
            if (period == selectedPeriod ||
                TokenStore.cachedPriceHistory(token.tokenId, period) != null
            ) {
                continue
            }
            val prefetch = PriceHistoryPrefetch()
            priceHistoryPrefetches[period] = prefetch
            TokenStore.updatePriceHistory(token, period) { data, backfill, _, err ->
                prefetch.isDone = true
                if (data != null && err == null) {
                    prefetch.data = data
                    prefetch.backfill = backfill
                    prefetch.loadedAt = SystemClock.elapsedRealtime()
                }
                prefetch.onDone?.invoke()
            }
        }
    }

    /** The cached history of a period, for the chart to pass through when it morphs between distant periods */
    fun cachedPriceHistory(period: MHistoryTimePeriod): Array<Array<Double>>? =
        TokenStore.cachedPriceHistory(token.tokenId, period)

    private fun isDataSaverOn(): Boolean {
        val connectivityManager =
            context.getSystemService(ConnectivityManager::class.java) ?: return false
        return connectivityManager.restrictBackgroundStatus ==
            ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED
    }

    private var chartRefreshJob: Job? = null
    private fun loadPriceHistoryChart(period: MHistoryTimePeriod, useCache: Boolean = true) {
        // LP tokens have no chart
        if (token.isLpToken) return
        fun onLoad(
            res: Array<Array<Double>>?,
            backfill: ApiPriceHistoryBackfill?,
            isFromCache: Boolean,
            isFailed: Boolean
        ) {
            if (period != selectedPeriod) return
            if (!isFromCache) scheduleChartRefresh(period)
            // A failed load leaves the saved history for the period; the same history again, such as the cached copy
            // of a prefetch, keeps the line on screen
            if (res == null || isFailed ||
                (historyData?.contentDeepEquals(res) == true && this.backfill == backfill)
            ) {
                if (!isFromCache && isHistoryRestored) {
                    isHistoryRestored = false
                    delegate.get()?.priceDataUpdated()
                }
                return
            }
            historyData = res
            this.backfill = backfill
            isHistoryRestored = isFromCache
            updateChartAnnotations()
            delegate.get()?.priceDataUpdated()
        }
        if (useCache) {
            TokenStore.cachedPriceHistory(token.tokenId, period)?.let {
                onLoad(it, null, isFromCache = true, isFailed = false)
            }
        }
        // A prefetch of this period replaces the first request: a running one is awaited, a recent one is used as is
        val prefetch = priceHistoryPrefetches.remove(period)
        if (prefetch == null) {
            TokenStore.updatePriceHistory(token, period) { res, backfill, _, err ->
                onLoad(res, backfill, isFromCache = false, isFailed = err != null)
            }
            return
        }
        prefetch.onDone = {
            val data = prefetch.data
            if (data != null &&
                SystemClock.elapsedRealtime() - prefetch.loadedAt < CHART_UPDATE_INTERVAL
            ) {
                onLoad(data, prefetch.backfill, isFromCache = false, isFailed = false)
            } else {
                TokenStore.updatePriceHistory(token, period) { res, backfill, _, err ->
                    onLoad(res, backfill, isFromCache = false, isFailed = err != null)
                }
            }
        }
        if (prefetch.isDone) prefetch.onDone?.invoke()
    }

    private fun updateChartAnnotations() {
        val history = historyData
        val activities = showingTransactions
        chartAnnotations = if (history == null || activities == null) {
            null
        } else {
            buildTokenChartAnnotations(
                history,
                activities,
                TokenStore.getToken(token.tokenId) ?: token
            )
        }
    }

    private fun scheduleChartRefresh(period: MHistoryTimePeriod) {
        chartRefreshJob?.cancel()
        chartRefreshJob = scope.launch(Dispatchers.Main) {
            delay(CHART_UPDATE_INTERVAL.milliseconds)
            if (period == selectedPeriod) loadPriceHistoryChart(period, useCache = false)
        }
    }

    override fun activityLoaderDataLoaded(isUpdateEvent: Boolean) {
        updateChartAnnotations()
        delegate.get()?.dataUpdated(isUpdateEvent)
    }

    override fun activityLoaderCacheNotFound() {
        delegate.get()?.cacheNotFound()
    }

    override fun activityLoaderLoadedAll() {
        delegate.get()?.loadedAll()
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            // Rows name transfers to and from addons while they're on
            WalletEvent.HideTinyTransfersChanged,
            WalletEvent.ActivityNamesChanged,
            WalletEvent.AddonsChanged -> {
                updateChartAnnotations()
                delegate.get()?.dataUpdated(false)
            }

            WalletEvent.BalanceChanged -> {
                delegate.get()?.priceDataUpdated()
                delegate.get()?.dataUpdated(false)
            }

            WalletEvent.TokensChanged -> {
                updateChartAnnotations()
                delegate.get()?.priceDataUpdated()
                delegate.get()?.dataUpdated(false)
            }

            WalletEvent.BaseCurrencyChanged -> {
                priceHistoryPrefetches.clear()
                prefetchedCurrency = null
                historyData = null
                backfill = null
                isHistoryRestored = false
                updateChartAnnotations()
                delegate.get()?.priceDataUpdated()
                loadPriceHistoryChart(selectedPeriod)
                delegate.get()?.dataUpdated(false)
            }

            is WalletEvent.AccountChanged -> {
                delegate.get()?.accountChanged()
            }

            is WalletEvent.AccountRemoved -> {
                if (walletEvent.accountId == accountId) delegate.get()?.accountRemoved()
            }

            is WalletEvent.AccountSavedAddressesChanged -> {
                delegate.get()?.dataUpdated(false)
            }

            WalletEvent.NetworkDisconnected -> {
                delegate.get()?.stateChanged()
            }

            WalletEvent.OperationsUpdated -> {
                val statuses = OperationsStore.activityStatuses(accountId)
                val stops = OperationsStore.perpsWithdrawalStops(accountId)
                if (statuses != operationStatuses || stops != perpsWithdrawalStops) {
                    operationStatuses = statuses
                    perpsWithdrawalStops = stops
                    delegate.get()?.dataUpdated(false)
                }
            }

            // Perps rows show their trades as the Futures history loads them
            WalletEvent.PerpsUpdated -> {
                val fills = PerpsStore.fillsFor(accountId)
                if (fills != perpsFills) {
                    perpsFills = fills
                    delegate.get()?.dataUpdated(false)
                }
            }

            else -> {}
        }
    }
}
