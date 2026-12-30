package io.mywallet.app_air.walletcore.stores

import com.squareup.moshi.JsonAdapter
import com.squareup.moshi.Types
import io.mywallet.app_air.walletbasecontext.utils.MHistoryTimePeriod
import io.mywallet.app_air.walletcontext.cacheStorage.WCacheStorage
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.MAccount
import io.mywallet.app_air.walletcore.models.PerpsRegionAccess
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsActivityHistory
import io.mywallet.app_air.walletcore.moshi.MApiPerpsAssetContext
import io.mywallet.app_air.walletcore.moshi.MApiPerpsCatalogue
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFill
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsLiveContext
import io.mywallet.app_air.walletcore.moshi.MApiPerpsMarginTopUp
import io.mywallet.app_air.walletcore.moshi.MApiPerpsMarketSection
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSnapshot
import io.mywallet.app_air.walletcore.moshi.MApiTransaction
import io.mywallet.app_air.walletcore.moshi.PERPS_BRIDGE_COMPLETED
import io.mywallet.app_air.walletcore.moshi.PERPS_BRIDGE_UNAVAILABLE
import io.mywallet.app_air.walletcore.moshi.PERPS_BRIDGE_UNTRACKED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_PARTIAL
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_RUNNING
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_UNKNOWN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_REDUCE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_WITHDRAW
import io.mywallet.app_air.walletcore.moshi.PerpsWithdrawalStop
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.moshi.isPerpsMarginChange
import java.util.WeakHashMap
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.abs
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * Perps markets and the active account's positions, fills and reviewed orders, shown from the cache
 * while they refresh. Loads when an account becomes active or the bridge connects, and again when
 * perps screens appear.
 */
object PerpsStore : IStore, WalletCore.EventObserver {
    private var isAssetsCacheRead = false
    private val snapshotsByAccountId = mutableMapOf<String, MApiPerpsSnapshot>()

    // Concurrent, as the total balance reads it off the main thread
    private val positionsEquityByAccountId = ConcurrentHashMap<String, PositionsEquity>()
    private val fillsByAccountId = mutableMapOf<String, List<MApiPerpsFill>>()
    private val operationsByAccountId = mutableMapOf<String, List<MApiPerpsOperation>>()
    private val reconciledAccountIds = mutableSetOf<String>()
    private val reconcilingOperationIds = mutableSetOf<String>()
    private val orderRuns = OrderRuns(
        object : OrderRuns.Storage {
            override fun settlePositions(accountId: String) {
                // Only an account with a Futures address is read again, which ends the wait
                if (perpsAddress(AccountStore.accountById(accountId)) != null) {
                    positionsReads.settle(accountId)
                }
            }

            override fun saveOperation(operation: MApiPerpsOperation) =
                this@PerpsStore.saveOperation(operation)
        }
    )

    // Orders that ended and left the list, kept for the quotes they were reviewed with, which their result toasts show
    private val endedOrders = mutableMapOf<String, MApiPerpsOperation>()

    // Kept until told, as the first reconciliation after a launch can answer before a screen can tell of it
    private val lateOutcomes = mutableListOf<MApiPerpsOperation>()
    private val dismissedOperationIds = mutableSetOf<String>()
    private val checkingBridgeOperationIds = mutableSetOf<String>()

    private var _assetsByCoin: Map<String, MApiPerpsListedAsset> = emptyMap()

    /**
     * How far an order may fill from its reviewed price, as a fraction of it, kept until the app
     * restarts, as the slippage of a swap is. Null asks for the SDK default.
     */
    var slippage: Double? = null
    private var _assetsById: Map<String, MApiPerpsListedAsset> = emptyMap()

    val assetsByCoin: Map<String, MApiPerpsListedAsset>
        get() {
            readAssetsCacheIfNeeded()
            return _assetsByCoin
        }

    val assetsById: Map<String, MApiPerpsListedAsset>
        get() {
            readAssetsCacheIfNeeded()
            return _assetsById
        }

    /** Backend Futures groups; `null` when the backend predates them. */
    val marketSections: List<MApiPerpsMarketSection>?
        get() {
            readAssetsCacheIfNeeded()
            return _marketSections
        }
    private var _marketSections: List<MApiPerpsMarketSection>? = null

    private val hasActivityHistoryByAccountId = mutableMapOf<String, Boolean>()

    // Completed trades the activity may not list yet
    private val tradedAccountIds = mutableSetOf<String>()

    private var snapshotRequest: CompletableDeferred<MApiPerpsSnapshot?>? = null
        set(value) {
            val previous = field
            field = value
            previous?.complete(null)
        }
    private var snapshotRequestAccountId: String? = null
    private var isSnapshotReloadQueued = false
    private val otherPositionsRequests = mutableMapOf<String, ApiMethod.Perps.GetSnapshot>()
    private val positionsReads = PositionsReads(
        object : PositionsReads.Storage {
            override fun readPendingAccountIds() =
                WCacheStorage.getPerpsPositionsPendingAccountIds()

            override fun setPending(accountId: String, isPending: Boolean) =
                WCacheStorage.setPerpsPositionsPending(accountId, isPending)

            override fun clearPending() = WCacheStorage.clearPerpsPositionsPending()
        }
    )
    private var marketRequest: ApiMethod.Perps.GetMarketSnapshot? = null
    private val snapshotErrorsByAccountId = mutableMapOf<String, String>()
    private var fillsRequest: ApiMethod.Perps.GetActivityHistory? = null
    private val failedFillsAccountIds = mutableSetOf<String>()
    private var fillsRequestAccountId: String? = null
    private var isFillsReloadQueued = false
    private val marginsByAccount = mutableMapOf<String, List<MApiPerpsMarginTopUp>>()
    private val marginCursors = mutableMapOf<String, String>()
    private val fillsCursorsByAccountId = mutableMapOf<String, String>()
    private val pagedFillsAccountIds = mutableSetOf<String>()
    private val moreFillsRequests = mutableMapOf<String, ApiMethod.Perps.GetActivityHistory>()

    // When each account's history last loaded, and when the wallet feed last asked for it
    private val fillsLoadedAtByAccountId = mutableMapOf<String, Long>()
    private val staleFillsRequestedAtByAccountId = mutableMapOf<String, Long>()

    // A row can gain an order ID or change its status without changing its ID
    private data class TradesByTimeKey(
        val accountId: String,
        val fills: List<MApiPerpsFill>,
        val rows: Map<String, MApiTransaction.Perps>
    )
    private var tradesByTimeCache: Pair<TradesByTimeKey, Map<String, MApiPerpsFill>>? = null

    private val executionScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val cacheScope =
        CoroutineScope(SupervisorJob() + Dispatchers.IO.limitedParallelism(1))
    private var catalogueWriteJob: Job? = null

    /** Language and fetch time of the persisted catalogue. */
    private var savedCatalogueVersion: Pair<String, Long>? = null

    private val catalogueAdapter: JsonAdapter<MApiPerpsCatalogue> by lazy {
        WalletCore.moshi.adapter(MApiPerpsCatalogue::class.java)
    }
    private val snapshotAdapter: JsonAdapter<MApiPerpsSnapshot> by lazy {
        WalletCore.moshi.adapter(MApiPerpsSnapshot::class.java)
    }
    private val fillsAdapter: JsonAdapter<List<MApiPerpsFill>> by lazy {
        WalletCore.moshi.adapter(
            Types.newParameterizedType(List::class.java, MApiPerpsFill::class.java)
        )
    }
    private val operationsAdapter: JsonAdapter<List<MApiPerpsOperation>> by lazy {
        WalletCore.moshi.adapter(
            Types.newParameterizedType(List::class.java, MApiPerpsOperation::class.java)
        )
    }

    /** A bridge rebuild drops observers, and a new window sends no foreground event. */
    fun onBridgeReady() {
        WalletCore.unregisterObserver(this)
        WalletCore.registerObserver(this)
        isAppActive = true
        resetPriceStream()
        if (ConfigStore.isFuturesEnabled) reconcileOperationsOnce()
        readSnapshotsCache()
        updatePositionsWatch()
        updateWatchLoop()
        updatePriceStream()
        loadOtherAccountsPositions()
    }

    /** The total balance reads positions from memory alone, so the cached ones are read here. */
    private fun readSnapshotsCache() {
        val accountIds = WGlobalStorage.accountIds().filter { accountId ->
            !snapshotsByAccountId.containsKey(accountId) &&
                (snapshotFor(accountId)?.totalEquityAmount ?: 0.0) != 0.0
        }
        if (accountIds.isNotEmpty()) notifyBalanceChanged(accountIds)
    }

    /** Hyperliquid account address of a mainnet account; perps share the Arbitrum EVM key. */
    fun perpsAddress(account: MAccount?): String? =
        account?.takeIf { it.isMainnet }?.addressByChain?.get(MBlockchain.arbitrum.name)

    fun supportsTradeForms(account: MAccount?): Boolean =
        ConfigStore.isFuturesEnabled && account?.accountType == MAccount.AccountType.MNEMONIC &&
            perpsAddress(account) != null

    fun canDeposit(accountId: String): Boolean {
        val account = AccountStore.activeAccount ?: return false
        if (account.accountId != accountId || !supportsTradeForms(account) ||
            ConfigStore.perpsRegionAccess != PerpsRegionAccess.AVAILABLE ||
            snapshotError(accountId) != null
        ) {
            return false
        }
        val snapshot = snapshotFor(accountId) ?: return false
        return snapshot.abstractionMode == "unifiedAccount" &&
            snapshot.tradingAvailability?.isAvailable == true
    }

    fun canTrade(account: MAccount?): Boolean = supportsTradeForms(account) &&
        snapshotFor(account?.accountId)?.tradingAvailability?.isAvailable != false

    /** Positions and totals of the account; its catalogue lives in [assetsById]. */
    fun snapshotFor(accountId: String?): MApiPerpsSnapshot? {
        accountId ?: return null
        snapshotsByAccountId[accountId]?.let { return it }
        // The demo's sample account stands in for the saved one
        if (PerpsDemo.isSampleAccountShown) return null
        return readCache(WCacheStorage.getPerpsPositions(accountId), snapshotAdapter) {
            WCacheStorage.setPerpsPositions(accountId, null)
        }?.also { storeSnapshot(accountId, it) }
    }

    /**
     * USD equity of the account's open positions, which its total balance counts while Futures is on; null after an
     * order settled until a complete read finds the positions it left, as the wallet may hold the proceeds by then.
     * Read from memory alone: a cache read off the main thread could restore a removed account's snapshot.
     */
    fun positionsEquityUsd(accountId: String): Double? {
        if (!ConfigStore.isFuturesEnabled) return 0.0
        if (positionsReads.isPending(accountId)) return null
        return positionsEquityByAccountId[accountId]?.now ?: 0.0
    }

    /**
     * [positionsEquityUsd] at the mark prices of a day ago, as the change of the total balance values
     * the tokens held now at their prices of a day ago.
     */
    fun positionsEquity24hUsd(accountId: String): Double? {
        if (!ConfigStore.isFuturesEnabled) return 0.0
        if (positionsReads.isPending(accountId)) return null
        return positionsEquityByAccountId[accountId]?.dayAgo ?: 0.0
    }

    private fun storeSnapshot(accountId: String, snapshot: MApiPerpsSnapshot) {
        snapshotsByAccountId[accountId] = snapshot
        positionsEquityByAccountId[accountId] = positionsEquity(snapshot)
    }

    /** The price of a day ago comes from the catalogue, which only the main thread reads. */
    private fun positionsEquity(snapshot: MApiPerpsSnapshot): PositionsEquity = PositionsEquity(
        now = snapshot.totalEquityAmount,
        dayAgo = snapshot.totalEquityAtDayAgoPrices { assetsById[it]?.context?.prevDayPx }
    )

    /** Totals are stale if any book is missing or the snapshot has expired. */
    fun isSnapshotStale(accountId: String?): Boolean {
        val snapshot = snapshotFor(accountId) ?: return false
        return snapshot.unavailableDexs.isNotEmpty() || isSnapshotExpired(snapshot)
    }

    fun isSnapshotExpired(snapshot: MApiPerpsSnapshot): Boolean =
        System.currentTimeMillis() - snapshot.timestamp >= SNAPSHOT_MAX_AGE_MS

    /** A balance withdrawal is not a trade. */
    fun isNewToFutures(accountId: String?): Boolean {
        accountId ?: return false
        val snapshot = snapshotFor(accountId) ?: return false
        return snapshot.unavailableDexs.isEmpty() &&
            snapshot.openPositions.isEmpty() &&
            hasActivityHistoryByAccountId[accountId] == false &&
            accountId !in tradedAccountIds &&
            pendingOperation(accountId) == null &&
            operationsFor(accountId).none {
                it.kind != PERPS_QUOTE_WITHDRAW &&
                    (it.state == PERPS_OPERATION_COMPLETED || it.state == PERPS_OPERATION_PARTIAL)
            }
    }

    fun isLoadingFills(accountId: String?): Boolean {
        accountId ?: return false
        if (fillsFor(accountId) != null || accountId in failedFillsAccountIds) return false
        return perpsAddress(AccountStore.accountById(accountId)) != null
    }

    /** Positions of the account are not known yet, and its last request has not failed. */
    fun isLoadingPositions(accountId: String?): Boolean {
        accountId ?: return false
        if (snapshotFor(accountId) != null || accountId in snapshotErrorsByAccountId) return false
        return perpsAddress(AccountStore.accountById(accountId)) != null
    }

    /** A localization key. */
    fun snapshotError(accountId: String?): String? = snapshotErrorsByAccountId[accountId]

    /** Newest first. */
    fun fillsFor(accountId: String?): List<MApiPerpsFill>? {
        accountId ?: return null
        fillsByAccountId[accountId]?.let { return it }
        if (PerpsDemo.isSampleAccountShown) return null
        return readCache(WCacheStorage.getPerpsActivities(accountId), fillsAdapter) {
            WCacheStorage.setPerpsActivities(accountId, null)
        }?.also { fillsByAccountId[accountId] = it }
    }

    /**
     * The trade of a perps row of the wallet feed, for the receipt that shows a trade of the Futures history. The
     * fill the history has loaded is taken when there is one, as it carries what the venue reported. Until then the
     * row tells what the journal knows: the market, the side, the leverage and the transfer to or from the wallet.
     * What only the venue reports (the price, the size, the P&L) stays empty until the history brings the trade itself.
     *
     * A leverage change is no trade of the history, and a bare transfer belongs to no market, so they have none.
     */
    fun fillOf(accountId: String, activity: MApiTransaction.Perps): MApiPerpsFill? {
        val operation = activity.operation ?: return null
        val eventKind = operation.fillEventKind ?: return null
        tradeOf(accountId, activity)?.let { return it }

        return MApiPerpsFill(
            activityId = activity.parsedTxId.hash,
            assetId = operation.assetId,
            // The receipt finds the market by its wire name, and names an unknown market by its ticker
            coin = assetsById[operation.assetId]?.name ?: operation.assetId.substringAfterLast(':'),
            oid = operation.orderId,
            time = activity.timestamp,
            leverage = operation.leverage,
            deposit = activity.deposit.takeIf { activity.isDeposit },
            withdrawal = activity.withdrawal.takeIf { !activity.isDeposit },
            eventKind = eventKind,
            positionSide = operation.side
        )
    }

    /**
     * Finds the wallet row's trade in Futures history by activity ID, then by order ID in the same market.
     * Without an order ID, an executed deposit or a withdrawal that hasn't failed can take the closest unclaimed
     * trade of the same kind, market and side within five minutes. A withdrawal can still be pending after the trade fills.
     */
    fun tradeOf(accountId: String, activity: MApiTransaction.Perps): MApiPerpsFill? {
        val operation = activity.operation ?: return null
        if (operation.fillEventKind == null) return null
        val fills = fillsFor(accountId) ?: return null
        namedTradeOf(activity, fills)?.let { return it }
        if (operation.orderId != null) return null
        return tradesByTime(accountId, fills, activity)[activity.id]
    }

    /**
     * How the withdrawal of the proceeds stopped for a wallet row whose close or reduce traded and brought the wallet
     * nothing, as the order of this app it comes from tells. The order is found as on iOS and Classic: by its order ID
     * in its market, or without an order ID on one side, as the order of its kind in its market placed nearest to the
     * row within five minutes. The row is that close, which tells the stop beside its trade, as Futures does.
     */
    fun withdrawalStop(accountId: String, activity: MApiTransaction.Perps): PerpsWithdrawalStop? {
        if (activity.isDeposit || activity.hasWalletLeg) return null
        return exitOrderOf(accountId, activity)?.perpsWithdrawalStop
    }

    /**
     * The quote this app reviewed the order of a wallet row's close or reduce with, its order found as for
     * [withdrawalStop], or by the order ID of the row once the order's operation is gone
     */
    fun reviewedQuote(accountId: String, activity: MApiTransaction.Perps): MApiPerpsQuote? =
        exitOrderOf(accountId, activity)?.let { reviewedQuoteOf(accountId, it.id) }
            ?: reviewedQuote(accountId, activity.operation?.orderId)

    // The long operation of this app's order of a wallet row's close or reduce, as iOS and Classic find it
    private fun exitOrderOf(accountId: String, activity: MApiTransaction.Perps): MApiOperation? {
        val trade = activity.operation ?: return null
        if (trade.kind != PERPS_QUOTE_CLOSE && trade.kind != PERPS_QUOTE_REDUCE) return null
        val orders = OperationsStore.operations(accountId).filter {
            it.order?.kind == trade.kind && it.order.assetId == trade.assetId
        }
        val distance = { order: MApiOperation -> abs(order.createdAt - activity.timestamp) }
        return trade.orderId
            ?.let { orderId -> orders.firstOrNull { it.order?.result?.orderId == orderId } }
            ?: orders
                .filter {
                    (trade.orderId == null || it.order?.result?.orderId == null) &&
                        distance(it) <= TRADE_BY_TIME_WINDOW_MS
                }
                .minByOrNull(distance)
    }

    /** The trade of an order, by the backend activity it carries or by its order within its market, as Activity finds it */
    fun tradeOfOrder(
        accountId: String,
        activityId: String?,
        orderId: Long?,
        assetId: String
    ): MApiPerpsFill? {
        if (activityId == null && orderId == null) return null
        return fillsFor(accountId)?.firstOrNull {
            (activityId != null && it.activityId == activityId) ||
                (orderId != null && it.oid == orderId && it.isInMarket(assetId))
        }
    }

    private fun namedTradeOf(
        activity: MApiTransaction.Perps,
        fills: List<MApiPerpsFill>
    ): MApiPerpsFill? {
        val operation = activity.operation ?: return null
        val activityId = activity.parsedTxId.hash
        fills.firstOrNull { it.activityId == activityId }?.let { return it }
        val orderId = operation.orderId ?: return null
        // An order ID names an order within the book of one market, so the market has to match as well
        return fills.firstOrNull { it.oid == orderId && it.isInMarket(operation.assetId) }
    }

    // The trades of the account's rows without an order ID, by row ID, oldest row first
    private fun tradesByTime(
        accountId: String,
        fills: List<MApiPerpsFill>,
        activity: MApiTransaction.Perps
    ): Map<String, MApiPerpsFill> {
        val rows = (ActivityStore.getPerpsActivities(accountId) + activity)
            .filter { it.operation?.fillEventKind != null }
            .associateBy { it.id }
        val key = TradesByTimeKey(accountId, fills, rows)
        tradesByTimeCache?.takeIf { it.first == key }?.let { return it.second }
        val taken = rows.values.mapNotNullTo(HashSet()) { namedTradeOf(it, fills)?.identity }
        val trades = mutableMapOf<String, MApiPerpsFill>()
        for (row in rows.values.sortedBy { it.timestamp }) {
            val operation = row.operation ?: continue
            if (row.isFailed || (row.isDeposit && row.stage != "executed")) continue
            if (operation.orderId != null || namedTradeOf(row, fills) != null) continue
            val trade = fills
                .filter {
                    !it.isFailed &&
                        it.identity !in taken &&
                        it.eventKind == operation.fillEventKind &&
                        it.positionSide == operation.side &&
                        it.isInMarket(operation.assetId) &&
                        abs(it.time - row.timestamp) <= TRADE_BY_TIME_WINDOW_MS
                }
                .minByOrNull { abs(it.time - row.timestamp) }
                ?: continue
            taken += trade.identity
            trades[row.id] = trade
        }
        tradesByTimeCache = key to trades
        return trades
    }

    /**
     * Loads the first page of the active account's history for perps rows of the wallet feed whose trades it lacks, once
     * the history is older than five minutes, and at most once a minute
     */
    fun loadFillsIfStale(accountId: String) {
        val account = AccountStore.activeAccount
        if (accountId != account?.accountId || !ConfigStore.isFuturesEnabled) return
        // Asking before the history can load would hold the next ask back for a minute
        if (!WalletCore.isBridgeReady || perpsAddress(account) == null) return
        val now = System.currentTimeMillis()
        val loadedAt = fillsLoadedAtByAccountId[accountId]
        if (loadedAt != null && now - loadedAt < STALE_FILLS_AGE_MS) return
        val requestedAt = staleFillsRequestedAtByAccountId[accountId]
        if (requestedAt != null && now - requestedAt < STALE_FILLS_RETRY_MS) return
        staleFillsRequestedAtByAccountId[accountId] = now
        loadFills()
    }

    fun operation(accountId: String, id: String): MApiPerpsOperation? =
        operationsFor(accountId).firstOrNull { it.id == id }

    /** How an order that left the list ended, while the app runs */
    fun endedOperation(accountId: String, id: String): MApiPerpsOperation? =
        endedOrders[id]?.takeIf { it.accountId == accountId }

    /** The account's orders that ended after their execution returned, each handed out once */
    fun takeLateOutcomes(accountId: String): List<MApiPerpsOperation> =
        lateOutcomes.filter { it.accountId == accountId }.also(lateOutcomes::removeAll)

    /** The quote that this app reviewed the order of an operation with, also once the order ended */
    fun reviewedQuoteOf(accountId: String, operationId: String): MApiPerpsQuote? {
        val order = operation(accountId, operationId) ?: endedOperation(accountId, operationId)
        return order?.reviewedQuote
    }

    /** The quote that this app reviewed an order with, while it keeps the order's operation */
    fun reviewedQuote(accountId: String?, orderId: Long?): MApiPerpsQuote? {
        accountId ?: return null
        orderId ?: return null
        return (operationsFor(accountId) + orderRuns.reportedOutcomes)
            .firstOrNull { it.accountId == accountId && it.orderId == orderId }
            ?.reviewedQuote
    }

    /**
     * Prefer the newest conflicting operation on this market, then the newest on any market.
     * The SDK flags deposits that allow opening a position on another market, and orders of unknown outcome that allow
     * closing one unless it [withdrawsToWallet].
     */
    fun pendingOperation(
        accountId: String?,
        assetId: String? = null,
        kind: String? = null,
        withdrawsToWallet: Boolean = true
    ): MApiPerpsOperation? = operationsFor(accountId ?: return null)
        .filter { operation ->
            if (!operation.blocksTrading) return@filter false
            if (assetId == null || operation.assetId == assetId) return@filter true
            if (kind == PERPS_QUOTE_INCREASE && operation.reservedBalance != null) {
                return@filter !operation.canOpenOtherMarkets
            }
            if (kind == PERPS_QUOTE_OPEN) return@filter !operation.canOpenOtherMarkets
            if (kind == PERPS_QUOTE_CLOSE && !withdrawsToWallet && operation.canCloseOtherMarkets) {
                return@filter false
            }
            !(
                operation.state == PERPS_OPERATION_PARTIAL &&
                    operation.orderStatus == "filled" &&
                    operation.orderId != null &&
                    (operation.kind == PERPS_QUOTE_CLOSE || operation.kind == PERPS_QUOTE_REDUCE) &&
                    (kind == PERPS_QUOTE_CLOSE || kind == PERPS_QUOTE_REDUCE)
                )
        }
        .maxWithOrNull(
            compareBy<MApiPerpsOperation> { it.assetId == assetId }.thenBy { it.createdAt }
        )

    /**
     * The order to surface on the home screen, first one that blocks trading; hiding it never
     * unblocks trading. A balance withdrawal has its own banner, [visibleWithdrawal].
     */
    fun visibleOperationStatus(accountId: String?): MApiPerpsOperation? =
        operationsFor(accountId ?: return null)
            .filter {
                if (it.routeOperationId != null) return@filter false
                if (it.isUnconfirmed) return@filter !it.isStatusDismissed
                it.kind != PERPS_QUOTE_WITHDRAW &&
                    (it.blocksTrading || it.isUnseenPartialFill) &&
                    it.id !in dismissedOperationIds
            }
            .maxWithOrNull(
                compareBy<MApiPerpsOperation> { it.blocksTrading }.thenBy { it.createdAt }
            )

    /** The market's latest order whose outcome stayed unknown, until the user has seen it */
    fun unconfirmedOrder(accountId: String?, assetId: String): MApiPerpsOperation? =
        operationsFor(accountId ?: return null)
            .filter {
                it.assetId == assetId && it.isUnconfirmed && !it.isStatusDismissed &&
                    it.routeOperationId == null
            }
            .maxByOrNull { it.createdAt }

    /** The latest balance withdrawal, kept after it settles until dismissed or a day old. */
    fun visibleWithdrawal(accountId: String?): MApiPerpsOperation? =
        operationsFor(accountId ?: return null)
            .filter { it.kind == PERPS_QUOTE_WITHDRAW }
            .maxByOrNull { it.createdAt }

    /** Hides a settled balance withdrawal; one still in progress stays. */
    fun dismissWithdrawal(accountId: String, id: String) {
        val operations = operationsFor(accountId)
        if (operations.none { it.id == id && it.finishedAt != null }) return
        setOperations(accountId, operations.filter { it.id != id })
        WalletCore.notifyEvent(WalletEvent.PerpsUpdated)
    }

    /** Drops a balance withdrawal that settled a day ago, the first time Futures opens after that. */
    fun expireWithdrawals(accountId: String?) {
        accountId ?: return
        val operations = operationsFor(accountId)
        val deadline = System.currentTimeMillis() - WITHDRAWAL_BANNER_LIFETIME_MS
        val kept = operations.filter { (it.finishedAt ?: Long.MAX_VALUE) > deadline }
        if (kept.size == operations.size) return
        setOperations(accountId, kept)
        WalletCore.notifyEvent(WalletEvent.PerpsUpdated)
    }

    /** Reads the bridge status of a withdrawal Hyperliquid accepted, until its USDC arrives. */
    private fun checkWithdrawalBridge(accountId: String) {
        val operation = visibleWithdrawal(accountId) ?: return
        val activityId = operation.bridgeActivityId ?: return
        if (!WalletCore.isBridgeReady ||
            operation.state != PERPS_OPERATION_COMPLETED ||
            operation.finishedAt != null ||
            !checkingBridgeOperationIds.add(operation.id)
        ) {
            return
        }
        WalletCore.call(ApiMethod.Perps.CheckBalanceWithdrawalBridge(accountId, activityId)) {
                res,
                err
            ->
            checkingBridgeOperationIds.remove(operation.id)
            val current = operation(accountId, operation.id) ?: return@call
            // A failed call checks again; an answer without a status means it is not tracked
            val status = when {
                err != null -> current.bridgeStatus
                res == null || res == PERPS_BRIDGE_UNAVAILABLE -> PERPS_BRIDGE_UNTRACKED
                else -> res
            }
            val updated = current.copy(
                bridgeStatus = status,
                finishedAt = System.currentTimeMillis().takeIf {
                    status == PERPS_BRIDGE_COMPLETED || status == PERPS_BRIDGE_UNTRACKED
                }
            )
            // Notified even when unchanged, so a withdrawal shows when it takes longer than usual
            if (updated != current) {
                setOperations(
                    accountId,
                    operationsFor(accountId).map { if (it.id == current.id) updated else it }
                )
            }
            WalletCore.notifyEvent(WalletEvent.PerpsUpdated)
        }
    }

    /** Hides an unconfirmed order for good; deletes a seen partial fill; hides others until relaunch. */
    fun dismissOperationStatus(id: String) {
        operationsByAccountId.values.flatten().firstOrNull {
            it.id == id && it.isUnconfirmed
        }?.let {
            saveOperation(it.copy(isStatusDismissed = true))
            return
        }
        operationsByAccountId.entries
            .firstOrNull { (_, operations) ->
                operations.any { it.id == id && it.isUnseenPartialFill }
            }
            ?.let { (accountId, operations) ->
                setOperations(accountId, operations.filter { it.id != id })
            }
        if (dismissedOperationIds.add(id)) WalletCore.notifyEvent(WalletEvent.PerpsUpdated)
    }

    /** Runs the order outside its screen, so closing it doesn't stop it settling. */
    fun execute(
        initial: MApiPerpsOperation,
        submit: suspend () -> MApiPerpsOperation,
        resolveFailure: (current: MApiPerpsOperation, error: Throwable) -> MApiPerpsOperation
    ): Deferred<MApiPerpsOperation> {
        // Not reconciled while running here
        val run = orderRuns.start(initial)
        return executionScope.async {
            val returned = try {
                submit().also { check(it.isSameOperation(initial)) }
            } catch (e: Throwable) {
                // The bridge reports an operation that carries an `error` as a failed call
                ((e as? JSWebViewBridge.ApiError)?.parsedResult as? MApiPerpsOperation)
                    ?.takeIf { it.isSameOperation(initial) }
                    ?: (
                        orderRuns.outcome(initial.id)
                            ?: operation(initial.accountId, initial.id)
                            ?: initial
                        ).let { current ->
                        if (current.state ==
                            PERPS_OPERATION_RUNNING
                        ) {
                            resolveFailure(current, e)
                        } else {
                            current
                        }
                    }
            }
            // The SDK goes on following an order that is still running, so an outcome settled meanwhile is newer
            val result = if (returned.state == PERPS_OPERATION_RUNNING) {
                orderRuns.outcome(initial.id) ?: returned
            } else {
                returned
            }
            // Given up when the account is removed, the wallet reset or the order run again
            if (orderRuns.finish(run, result)) {
                // The order's account, which another may have replaced as the active one meanwhile
                reloadPositions(initial.accountId)
                loadFills(force = true)
                // The SDK that sent the order may be gone, and a new one follows it only once told of it
                if (result.state == PERPS_OPERATION_RUNNING && result.isSentFromBalance) {
                    reconcileOperations(initial.accountId)
                }
            }
            result
        }
    }

    private fun MApiPerpsOperation.isSameOperation(other: MApiPerpsOperation) =
        id == other.id && accountId == other.accountId && assetId == other.assetId &&
            kind == other.kind

    /** Saves the operation for recovery after a restart; settled ones are forgotten once seen. */
    fun saveOperation(operation: MApiPerpsOperation) {
        val accountId = operation.accountId
        if (WGlobalStorage.getAccount(accountId) == null) return
        if (operation.kind != PERPS_QUOTE_WITHDRAW &&
            operation.state == PERPS_OPERATION_COMPLETED
        ) {
            tradedAccountIds += accountId
        }
        val current = operationsFor(accountId)
        val previous = current.firstOrNull { it.id == operation.id }
        // A withdrawal that failed before sending was shown in its review
        val isWithdrawal = operation.kind == PERPS_QUOTE_WITHDRAW && (
            operation.stage == "withdrawal" || previous?.stage == "withdrawal" ||
                previous?.isUnresolved == false
            )
        val saved = operation.copy(
            reviewedQuote = operation.reviewedQuote ?: previous?.reviewedQuote,
            isStatusDismissed = operation.isStatusDismissed || previous?.isStatusDismissed == true,
            bridgeStatus = operation.bridgeStatus ?: previous?.bridgeStatus,
            finishedAt = operation.finishedAt ?: previous?.finishedAt
                ?: System.currentTimeMillis().takeIf {
                    // Only a rejection proves a failure; any other stays open until a newer withdrawal
                    isWithdrawal && (
                        operation.isRejectedWithdrawal ||
                            (
                                operation.state == PERPS_OPERATION_COMPLETED &&
                                    operation.bridgeActivityId == null
                                )
                        )
                }
        )
        val isKept = saved.isUnresolved || saved.isUnseenPartialFill || isWithdrawal
        if (!isKept && saved.reviewedQuote != null) endedOrders[saved.id] = saved
        // A settled balance withdrawal stays for its banner; only the latest one is shown
        val operations = current.filter {
            it.id != operation.id &&
                !(isWithdrawal && it.kind == PERPS_QUOTE_WITHDRAW && !it.isUnresolved)
        } +
            listOfNotNull(saved.takeIf { isKept })
        setOperations(accountId, operations)
        WalletCore.notifyEvent(WalletEvent.PerpsUpdated)
    }

    /**
     * The SDK goes on following an order after its execution returned, and after a restart, so an
     * update applies to a running operation whenever it comes. One sent from the balance can also get its outcome
     * after it became unknown.
     */
    fun receiveOperationUpdate(operation: MApiPerpsOperation) {
        val previous = operation(operation.accountId, operation.id) ?: return
        if (!previous.isSameOperation(operation)) return
        val isPendingMargin = isPerpsMarginChange(previous.kind) && previous.isUnresolved
        val settlesUnknown = previous.state == PERPS_OPERATION_UNKNOWN &&
            previous.isSentFromBalance && operation.state != PERPS_OPERATION_UNKNOWN
        if (previous.state != PERPS_OPERATION_RUNNING && !isPendingMargin && !settlesUnknown) return
        val isExecuting = orderRuns.isRunning(operation.id)
        if (!isExecuting && previous.isSentFromBalance && !operation.isUnresolved) {
            lateOutcomes += operation.copy(
                reviewedQuote = operation.reviewedQuote ?: previous.reviewedQuote
            )
        }
        // A close settles before the withdrawal of its proceeds, which its execution still waits for
        if (!orderRuns.receive(operation)) return
        reloadPositions(operation.accountId)
        // An execution reloads the fills when it ends, and an order settling outside one has
        // nothing else to
        if (!isExecuting &&
            operation.accountId == AccountStore.activeAccountId
        ) {
            loadFills(force = true)
        }
    }

    /**
     * Reads again the positions of an account whose order settled, which [OrderRuns] marked on disk. Its total balance
     * waits for them, as a close can bring the wallet its proceeds before a read finds the position gone.
     */
    private fun reloadPositions(accountId: String) {
        if (!positionsReads.isPending(accountId)) return
        notifyBalanceChanged(listOf(accountId))
        if (accountId == AccountStore.activeAccountId) {
            updatePositionsWatch()
            loadSnapshot(force = true)
        } else {
            loadOtherAccountPositions(accountId)
        }
    }

    private fun positionsAnswer(res: MApiPerpsSnapshot?): PositionsReads.Answer {
        val isComplete = res?.unavailableDexs?.isEmpty() == true
        return if (isComplete) PositionsReads.Answer.COMPLETE else PositionsReads.Answer.INCOMPLETE
    }

    private fun readPositionsAgain(accountId: String) {
        val isActive = accountId == AccountStore.activeAccountId
        if (isActive) loadSnapshot() else loadOtherAccountPositions(accountId)
    }

    /** Returns whether the account's positions have to be read again. */
    private fun endPositionsRead(
        read: PositionsReads.Read,
        answer: PositionsReads.Answer
    ): Boolean {
        val end = positionsReads.end(read, answer)
        if (end.isSettled) notifyBalanceChanged(listOf(read.accountId))
        return end.readsAgain
    }

    /** Reconciles the active account's operations again, for a screen showing their status. */
    fun refreshOperations() {
        AccountStore.activeAccountId?.let(reconciledAccountIds::remove)
        refresh(forceHistory = true)
    }

    /**
     * Forgets the accounts' positions and activity read so far, in debug builds, as the demo's sample account comes in
     * place of every account's own or leaves, and reads the active account's again
     */
    fun reloadAccounts() {
        streamExpiresAt = 0L
        snapshotsByAccountId.clear()
        positionsEquityByAccountId.clear()
        otherPositionsRequests.clear()
        fillsByAccountId.clear()
        tradesByTimeCache = null
        snapshotErrorsByAccountId.clear()
        failedFillsAccountIds.clear()
        fillsCursorsByAccountId.clear()
        pagedFillsAccountIds.clear()
        hasActivityHistoryByAccountId.clear()
        fillsLoadedAtByAccountId.clear()
        staleFillsRequestedAtByAccountId.clear()
        snapshotRequest = null
        fillsRequest = null
        WalletCore.notifyEvent(WalletEvent.PerpsUpdated)
        notifyBalanceChanged(WGlobalStorage.accountIds().toList())
        loadSnapshot(force = true)
        loadFills(force = true)
        loadOtherAccountsPositions()
    }

    /** Refreshes everything the perps screens show for the active account. */
    fun refresh(forceHistory: Boolean = false) {
        if (!ConfigStore.isFuturesEnabled) return
        loadSnapshot()
        loadFills(force = forceHistory)
        reconcileOperationsOnce()
        AccountStore.activeAccountId?.let(::checkWithdrawalBridge)
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            is WalletEvent.AccountChanged -> {
                streamExpiresAt = 0L
                // Reloads from the skeleton, not the last failure
                walletEvent.accountId?.let {
                    snapshotErrorsByAccountId.remove(it)
                    failedFillsAccountIds.remove(it)
                    otherPositionsRequests.remove(it)
                }
                updatePositionsWatch()
                refresh()
                // Wallets added together become active one by one, the last of them alone
                loadOtherAccountsPositions()
            }

            is WalletEvent.AccountRemoved -> forgetAccount(walletEvent.accountId)

            WalletEvent.FuturesAvailabilityChanged -> {
                updateWatchLoop()
                updatePriceStream()
                notifyBalanceChanged(WGlobalStorage.accountIds().toList())
                if (ConfigStore.isFuturesEnabled) {
                    refresh()
                    loadOtherAccountsPositions()
                } else {
                    snapshotRequest = null
                    marketRequest = null
                    fillsRequest = null
                    moreFillsRequests.clear()
                }
            }

            WalletEvent.BridgeDestroyed -> {
                resetPriceStream()
                // The next SDK knows none of the orders
                reconciledAccountIds.clear()
            }

            WalletEvent.NetworkConnected -> {
                refresh()
                loadOtherAccountsPositions()
            }

            WalletEvent.AppForeground -> {
                isAppActive = true
                updatePriceStream()
                // The total counts the open positions, which may have moved or opened elsewhere meanwhile,
                // even after a fresh read found none and so stopped the positions' watch
                if (perpsAddress(AccountStore.activeAccount) != null) loadSnapshot()
                loadOtherAccountsPositions()
            }

            WalletEvent.AppBackground -> {
                isAppActive = false
                updatePriceStream()
            }

            else -> {}
        }
    }

    private var isAppActive = true

    // Weak, so a destroyed screen stops counting
    private val watchers = WeakHashMap<Any, Boolean>()
    private var watchJob: Job? = null
    private var watchIntervalMs: Long? = null

    /** An operation screen needs the latest fill and polls more often than the account. */
    fun watch(owner: Any, isWatchingOperation: Boolean = false) {
        watchers[owner] = isWatchingOperation
        updateWatchLoop()
        updatePriceStream()
    }

    fun unwatch(owner: Any) {
        if (watchers.remove(owner) != null) {
            updateWatchLoop()
            updatePriceStream()
        }
    }

    private var streamExpiresAt = 0L
    private var isStreamingPrices = false
    private var priceStreamStopJob: Job? = null

    /**
     * Market prices stream while a Futures screen is shown in the foreground. The stream stops a moment after the last
     * screen leaves, so moving between Futures screens keeps the socket. The total balance's own watch of the
     * positions is no screen.
     */
    private fun updatePriceStream() {
        if (ConfigStore.isFuturesEnabled && watchers.keys.any { it !== this } && isAppActive) {
            priceStreamStopJob?.cancel()
            priceStreamStopJob = null
            if (isStreamingPrices) return
            startPriceStream()
        } else if (isStreamingPrices && priceStreamStopJob == null) {
            priceStreamStopJob = executionScope.launch {
                delay(PRICE_STREAM_STOP_DELAY_MS)
                priceStreamStopJob = null
                isStreamingPrices = false
                WalletCore.call(ApiMethod.Perps.WatchPrices(false)) { _, _ -> }
                dropLiveContexts()
            }
        }
    }

    private var priceStreamStart = 0

    /** A start the SDK refuses clears the state, so the next screen change asks again. */
    private fun startPriceStream() {
        isStreamingPrices = true
        val start = ++priceStreamStart
        WalletCore.call(ApiMethod.Perps.WatchPrices(true)) { _, error ->
            if (error == null) return@call
            executionScope.launch {
                if (start == priceStreamStart && isStreamingPrices) resetPriceStream()
            }
        }
    }

    /** A pending stop and the last marks belong to the SDK that started the stream. */
    private fun resetPriceStream() {
        priceStreamStopJob?.cancel()
        priceStreamStopJob = null
        isStreamingPrices = false
        dropLiveContexts()
    }

    /** The streamed contexts, kept over every catalogue read until the stream stops. */
    private val liveContextById = mutableMapOf<String, MApiPerpsLiveContext>()

    /** Never combine a saved position from an outdated book with a new market price. */
    fun displayedPositions(accountId: String?): List<MApiPerpsNativePosition> {
        val snapshot = snapshotFor(accountId) ?: return emptyList()
        val positions = snapshot.openPositions
        if (isSnapshotStale(accountId)) return positions
        return positions.map { it.withLiveMark(liveContextById[it.assetId]) }
    }

    /** The catalogue as read, under the streamed contexts. */
    private var catalogue = MApiPerpsCatalogue()

    /**
     * The catalogue's data replaces the streamed one, as the SDK publishes its fallback data when the stream stops,
     * which arrives after the stop and is not taken.
     */
    private fun dropLiveContexts() {
        streamExpiresAt = 0L
        if (liveContextById.isEmpty()) return
        liveContextById.clear()
        setCatalogue(catalogue)
        WalletCore.notifyEvent(WalletEvent.PerpsPricesUpdated)
    }

    /**
     * Puts streamed contexts into the markets they changed; the saved catalogue keeps its own. A market the
     * catalogue doesn't list yet gets its context once it does.
     */
    fun applyPrices(prices: Map<String, MApiPerpsLiveContext>) {
        readAssetsCacheIfNeeded()
        if (!isStreamingPrices) return
        liveContextById.putAll(prices)
        val updated = prices.keys
            .mapNotNull { _assetsById[it]?.withLiveContext() }
            .associateBy { it.id }
        if (updated.isEmpty()) return
        _assetsById = _assetsById + updated
        _assetsByCoin = _assetsByCoin + updated.values.associateBy { it.name }
        _marketSections = _marketSections?.map { section ->
            if (section.assets.none { it.id in updated }) return@map section
            section.copy(assets = section.assets.map { updated[it.id] ?: it })
        }
        WalletCore.notifyEvent(WalletEvent.PerpsPricesUpdated)
    }

    private fun MApiPerpsListedAsset.withLiveContext(): MApiPerpsListedAsset {
        val live = liveContextById[id] ?: return this
        val context = (context ?: MApiPerpsAssetContext()).let {
            it.copy(
                markPx = live.markPx,
                midPx = live.midPx,
                percentChange24h = live.percentChange24h,
                openInterestUsd = live.openInterestUsd ?: it.openInterestUsd,
                fundingPercent = live.fundingPercent ?: it.fundingPercent,
                fundingIntervalHours = live.fundingIntervalHours ?: it.fundingIntervalHours,
                dayNtlVlm = live.dayNtlVlm ?: it.dayNtlVlm
            )
        }
        return copy(context = context, sparkline = live.sparkline ?: sparkline)
    }

    private fun updateWatchLoop() {
        val intervalMs = when {
            !ConfigStore.isFuturesEnabled || watchers.isEmpty() -> null
            watchers.containsValue(true) -> OPERATION_POLL_INTERVAL_MS
            else -> POLL_INTERVAL_MS
        }
        if (intervalMs == watchIntervalMs) return
        watchIntervalMs = intervalMs
        watchJob?.cancel()
        watchJob = intervalMs?.let {
            executionScope.launch {
                while (true) {
                    delay(it)
                    if (watchers.isEmpty()) break
                    poll()
                }
                watchIntervalMs = null
                watchJob = null
            }
        }
    }

    /**
     * Keeps the active account's open positions current while the total balance counts them, as the
     * SDK polls them on iOS, until a complete read finds none: an absent, failed or incomplete one may
     * miss some, even when it leaves an earlier empty snapshot in place.
     */
    private fun updatePositionsWatch() {
        val account = AccountStore.activeAccount
        val accountId = account?.accountId
        val snapshot = snapshotFor(accountId)
        val mayHavePositions = snapshot == null || snapshot.unavailableDexs.isNotEmpty() ||
            snapshot.openPositions.isNotEmpty() || accountId in snapshotErrorsByAccountId ||
            accountId?.let(positionsReads::isPending) == true
        if (perpsAddress(account) != null && mayHavePositions) {
            watch(this)
        } else {
            unwatch(this)
        }
    }

    fun applyStreamedPositions(accountId: String, snapshot: MApiPerpsSnapshot, expiresAt: Long?) {
        if (!isStreamingPrices || !ConfigStore.isFuturesEnabled || PerpsDemo.isSampleAccountShown ||
            accountId != AccountStore.activeAccountId ||
            perpsAddress(AccountStore.activeAccount) == null
        ) {
            return
        }
        if (expiresAt == null || expiresAt <= System.currentTimeMillis()) return
        streamExpiresAt = expiresAt
        applySnapshot(accountId, snapshot)
        updatePositionsWatch()
        WalletCore.notifyEvent(WalletEvent.PerpsUpdated)
    }

    /** A shown screen's periodic refresh of positions, activity and orders; skipped in the background. */
    private fun poll() {
        if (!isAppActive) return
        if (!hasStreamedPositions()) {
            loadSnapshot()
        } else if (savedCatalogueVersion == null || isCatalogueOutdated) {
            loadMarket(force = isCatalogueOutdated)
        }
        // The total balance needs only the positions
        if (watchers.keys.all { it === this }) return
        loadFills()
        AccountStore.activeAccountId?.let {
            reconcileOperations(it)
            checkWithdrawalBridge(it)
        }
    }

    /**
     * Chart prices of an asset in USD, as every Futures amount is: a fresh cached copy first,
     * then the network. Kept with token histories.
     */
    fun loadPriceHistory(
        assetId: String,
        period: MHistoryTimePeriod,
        callback: (data: Array<Array<Double>>?, fromCache: Boolean) -> Unit
    ) {
        if (!ConfigStore.isFuturesEnabled) return
        val cacheKey = PRICE_HISTORY_PREFIX + assetId
        WGlobalStorage.getPriceHistory(cacheKey, period.value)
            ?.takeIf { isPriceHistoryFresh(it, period) }
            ?.let { callback(it, true) }
        WalletCore.call(ApiMethod.Perps.GetCandles(assetId, period.value)) { res, _ ->
            if (!ConfigStore.isFuturesEnabled) return@call
            if (res == null) {
                callback(null, false)
                return@call
            }
            val data = res.mapNotNull { point ->
                val time = point.getOrNull(0) ?: return@mapNotNull null
                val price = point.getOrNull(1) ?: return@mapNotNull null
                arrayOf(time, price)
            }.toTypedArray()
            WGlobalStorage.setPriceHistory(cacheKey, period.value, data)
            callback(data, false)
        }
    }

    /** The same ages as token histories; candle timestamps are in seconds. */
    private fun isPriceHistoryFresh(
        data: Array<Array<Double>>,
        period: MHistoryTimePeriod
    ): Boolean {
        val lastTimestamp = data.lastOrNull()?.firstOrNull() ?: return true
        val maxAgeHours = when (period) {
            MHistoryTimePeriod.DAY -> 3
            MHistoryTimePeriod.WEEK -> 24
            MHistoryTimePeriod.MONTH -> 4 * 24
            MHistoryTimePeriod.THREE_MONTHS -> 12 * 24
            MHistoryTimePeriod.YEAR, MHistoryTimePeriod.ALL -> 45 * 24
        }
        return System.currentTimeMillis() / 1000 - lastTimestamp <= maxAgeHours * 3600
    }

    /** Reuses a request in flight for the account; [force] reads again after it. */
    fun loadSnapshot(
        force: Boolean = false,
        isFresh: Boolean = false
    ): Deferred<MApiPerpsSnapshot?>? {
        if (!ConfigStore.isFuturesEnabled) return null
        val account = AccountStore.activeAccount
        // The answer for an account that is no longer active is dropped, and may have been read after its order settled
        val supersededAccountId = snapshotRequestAccountId
            .takeIf { snapshotRequest != null && it != account?.accountId }
        if (!WalletCore.isBridgeReady) {
            snapshotRequest = null
            return null
        }
        if (account == null || perpsAddress(account) == null) {
            snapshotRequest = null
            supersededAccountId?.let(::loadOtherAccountPositions)
            loadMarket()
            return null
        }
        val accountId = account.accountId
        if (snapshotRequest != null && snapshotRequestAccountId == accountId) {
            if (force) isSnapshotReloadQueued = true
            return snapshotRequest
        }
        val langCode = WGlobalStorage.getLangCode()
        val previous = snapshotFor(accountId)
        val read = positionsReads.start(accountId)
        val readsFresh = isFresh || read.isFresh
        val request = ApiMethod.Perps.GetSnapshot(
            accountId,
            langCode,
            forceAssets = isCatalogueOutdated,
            isFresh = readsFresh
        )
        val result = CompletableDeferred<MApiPerpsSnapshot?>()
        snapshotRequest = result
        snapshotRequestAccountId = accountId
        isSnapshotReloadQueued = false
        supersededAccountId?.let(::loadOtherAccountPositions)
        WalletCore.call(request) { res, _ ->
            if (snapshotRequest !== result) {
                val readsAgain = endPositionsRead(read, PositionsReads.Answer.DROPPED)
                if (readsAgain) readPositionsAgain(accountId)
                return@call
            }
            // A snapshot pushed meanwhile may have been built before the order a fresh read follows
            val pushed = snapshotsByAccountId[accountId]?.takeIf {
                it !== previous && !readsFresh
            }
            if (res == null && pushed == null) {
                snapshotErrorsByAccountId[accountId] = SNAPSHOT_UNAVAILABLE_ERROR
            } else if (res != null) {
                applyCatalogue(
                    langCode,
                    MApiPerpsCatalogue(res.assets, res.marketSections),
                    res.assetsFetchedAt
                )
                if (pushed == null && WGlobalStorage.getAccount(accountId) != null) {
                    applySnapshot(accountId, res)
                }
            }
            result.complete(pushed ?: res)
            if (snapshotRequest === result) snapshotRequest = null
            val readsAgain = endPositionsRead(read, positionsAnswer(res))
            if (accountId == AccountStore.activeAccountId) updatePositionsWatch()
            WalletCore.notifyEvent(WalletEvent.PerpsUpdated)
            when {
                isSnapshotReloadQueued -> loadSnapshot()
                readsAgain -> readPositionsAgain(accountId)
            }
        }
        return result
    }

    /** The active account's positions as the venue has them after this call, not as a read under way or a push had them */
    suspend fun readSnapshotAnew(): MApiPerpsSnapshot? = awaitNext(
        underWay = {
            snapshotRequest?.takeIf { snapshotRequestAccountId == AccountStore.activeAccountId }
        },
        start = { loadSnapshot(isFresh = true) }
    )

    // An incomplete read replaces only an absent portfolio, as its totals would understate it
    private fun applySnapshot(accountId: String, res: MApiPerpsSnapshot) {
        val isComplete = res.unavailableDexs.isEmpty()
        if (isComplete || snapshotFor(accountId) == null) {
            val previousEquity = positionsEquityByAccountId[accountId]
            val snapshot = res.copy(assets = emptyList(), marketSections = null)
            storeSnapshot(accountId, snapshot)
            if (!PerpsDemo.isSampleAccountShown) {
                WCacheStorage.setPerpsPositions(accountId, snapshotAdapter.toJson(snapshot))
            }
            if (positionsEquityByAccountId[accountId] != previousEquity) {
                notifyBalanceChanged(listOf(accountId))
            }
        }
        if (isComplete) {
            snapshotErrorsByAccountId.remove(accountId)
        } else {
            snapshotErrorsByAccountId[accountId] = SNAPSHOT_INCOMPLETE_ERROR
        }
    }

    /**
     * Reads once the open positions of the other accounts, which their total balances count, as only
     * the active account's positions are kept current. An account without cached positions may have
     * opened some elsewhere; a complete read younger than the SDK's idle polling interval is kept.
     */
    private fun loadOtherAccountsPositions() {
        if (!ConfigStore.isFuturesEnabled || !WalletCore.isBridgeReady) return
        val now = System.currentTimeMillis()
        WGlobalStorage.accountIds().filter { accountId ->
            accountId != AccountStore.activeAccountId &&
                accountId !in otherPositionsRequests &&
                perpsAddress(AccountStore.accountById(accountId)) != null &&
                snapshotFor(accountId).let {
                    it == null || it.unavailableDexs.isNotEmpty() ||
                        accountId in snapshotErrorsByAccountId ||
                        positionsReads.isPending(accountId) ||
                        now - it.timestamp >= OTHER_SNAPSHOT_MAX_AGE_MS
                }
        }.forEach(::loadOtherAccountPositions)
    }

    /**
     * Reads the positions of an account other than the active one, whatever their age. A read in flight for the
     * account is kept, and reads again when it ends if an order settled meanwhile.
     */
    private fun loadOtherAccountPositions(accountId: String) {
        if (!ConfigStore.isFuturesEnabled || !WalletCore.isBridgeReady ||
            accountId == AccountStore.activeAccountId ||
            accountId in otherPositionsRequests ||
            perpsAddress(AccountStore.accountById(accountId)) == null
        ) {
            return
        }
        val read = positionsReads.start(accountId)
        val request =
            ApiMethod.Perps.GetSnapshot(
                accountId,
                WGlobalStorage.getLangCode(),
                isFresh = read.isFresh
            )
        otherPositionsRequests[accountId] = request
        WalletCore.call(request) { res, _ ->
            val isCurrent = otherPositionsRequests[accountId] === request
            if (isCurrent) otherPositionsRequests.remove(accountId)
            val isApplied = isCurrent && ConfigStore.isFuturesEnabled &&
                WGlobalStorage.getAccount(accountId) != null
            if (isApplied) {
                if (res == null) {
                    snapshotErrorsByAccountId[accountId] = SNAPSHOT_UNAVAILABLE_ERROR
                } else {
                    applySnapshot(accountId, res)
                }
            }
            val answer = if (isApplied) positionsAnswer(res) else PositionsReads.Answer.DROPPED
            if (endPositionsRead(read, answer)) readPositionsAgain(accountId)
        }
    }

    /** The total balance counts the positions. */
    private fun notifyBalanceChanged(accountIds: List<String>) {
        val activeAccountId = AccountStore.activeAccountId
        if (activeAccountId in accountIds) WalletCore.notifyEvent(WalletEvent.BalanceChanged)
        if (accountIds.any { it != activeAccountId }) {
            WalletCore.notifyEvent(WalletEvent.NotActiveAccountBalanceChanged)
        }
    }

    private fun hasStreamedPositions(): Boolean {
        val accountId = AccountStore.activeAccountId ?: return false
        // A push does not tell whether it follows a settled order, which the total balance waits for
        return System.currentTimeMillis() < streamExpiresAt && !PerpsDemo.isSampleAccountShown &&
            snapshotsByAccountId[accountId] != null && snapshotError(accountId) == null &&
            !positionsReads.isPending(accountId)
    }

    /**
     * Applies the catalogue the SDK has just read. An account read here would loop without a pause while such reads
     * fail, as each asks for a new catalogue and a failed one leaves the known one outdated.
     */
    fun onAssetsUpdated() = loadMarket()

    private fun loadMarket(force: Boolean = false) {
        if (marketRequest != null) return
        val langCode = WGlobalStorage.getLangCode()
        val request = ApiMethod.Perps.GetMarketSnapshot(langCode, force)
        marketRequest = request
        WalletCore.call(request) { res, _ ->
            if (marketRequest !== request) return@call
            marketRequest = null
            res ?: return@call
            applyCatalogue(
                langCode,
                MApiPerpsCatalogue(res.assets, res.marketSections),
                res.assetsFetchedAt
            )
            WalletCore.notifyEvent(WalletEvent.PerpsUpdated)
        }
    }

    /**
     * The SDK keeps the catalogue, with its mark prices, until asked for a new one, as Classic asks.
     * One of unknown age counts as outdated.
     */
    private val isCatalogueOutdated: Boolean
        get() = savedCatalogueVersion?.let { (_, fetchedAt) ->
            System.currentTimeMillis() - fetchedAt >= CATALOGUE_MAX_AGE_MS
        } == true

    private fun applyCatalogue(langCode: String, catalogue: MApiPerpsCatalogue, fetchedAt: Long) {
        isAssetsCacheRead = true
        val version = langCode to fetchedAt
        if (fetchedAt == 0L || version != savedCatalogueVersion) {
            savedCatalogueVersion = version
            saveCatalogue(catalogue)
        } else {
            setCatalogue(catalogue)
        }
        // Its prices of a day ago value the positions read before it, such as those cached from an older session
        val changedAccountIds = snapshotsByAccountId.mapNotNull { (accountId, snapshot) ->
            val equity = positionsEquity(snapshot)
            accountId.takeIf { positionsEquityByAccountId.put(accountId, equity) != equity }
        }
        if (changedAccountIds.isNotEmpty()) notifyBalanceChanged(changedAccountIds)
    }

    private fun mergeMargins(
        accountId: String,
        page: MApiPerpsActivityHistory,
        cursor: String? = null
    ) {
        val entries = page.marginTopUps ?: return
        val merged = marginsByAccount[accountId].orEmpty().associateBy {
            it.activityId
        }.toMutableMap()
        // A refresh that no longer overlaps the loaded journal opens a gap to page through.
        val shouldAdvance = if (cursor == null) {
            entries.none { it.activityId in merged }
        } else {
            marginCursors[accountId] == cursor
        }
        if (shouldAdvance) {
            page.nextMarginTopUpCursor?.takeIf { it != cursor }
                ?.let { marginCursors[accountId] = it }
                ?: marginCursors.remove(accountId)
        }
        for (entry in entries) {
            val previous = merged[entry.activityId]
            if (previous != null && previous.status != "pending" &&
                entry.status == "pending"
            ) {
                continue
            }
            merged[entry.activityId] = entry
        }
        marginsByAccount[accountId] = merged.values.toList()
    }

    fun marginActivities(
        accountId: String?,
        market: List<MApiPerpsMarginTopUp>? = null
    ): List<MApiPerpsFill> {
        accountId ?: return emptyList()
        val entries = (market.orEmpty() + marginsByAccount[accountId].orEmpty())
            .sortedBy { it.status == "pending" }
            .distinctBy { it.activityId }
        val ids = entries.filter { it.status != "pending" }.mapTo(mutableSetOf()) { it.activityId }
        val local = OperationsStore.operations(accountId).mapNotNull { operation ->
            val order = operation.order ?: return@mapNotNull null
            if (!isPerpsMarginChange(order.kind) || order.activityId in ids) return@mapNotNull null
            MApiPerpsMarginTopUp(
                kind = order.kind,
                activityId = order.activityId ?: operation.id,
                assetId = order.assetId,
                side = order.side ?: return@mapNotNull null,
                marginAmount = order.amount,
                leverage = order.leverage ?: return@mapNotNull null,
                // One that stopped reads as failed, as on iOS and Classic
                status = when (operation.state) {
                    "completed" -> "completed"
                    "failed", "cancelled", "needsAttention" -> "failed"
                    else -> "pending"
                },
                timestamp = operation.createdAt
            )
        }
        val settled = local.filter {
            it.status != "pending"
        }.mapTo(mutableSetOf()) { it.activityId }
        return (entries.filterNot { it.activityId in settled } + local)
            .distinctBy { it.activityId }
            .map { it.activity() }
    }

    fun activitiesFor(accountId: String?): List<MApiPerpsFill>? {
        val fills = fillsFor(accountId)
        val margins = marginActivities(accountId)
        if (margins.isEmpty()) return fills
        return (fills.orEmpty() + margins).sortedByDescending { it.time }
    }

    /** Older activity is available beyond what [fillsFor] returns. */
    fun hasMoreFills(accountId: String?): Boolean =
        accountId in fillsCursorsByAccountId || accountId in marginCursors

    /** Appends the next page of the account's activity; a failure retries on the next call. */
    fun loadMoreFills(accountId: String) {
        if (!ConfigStore.isFuturesEnabled) return
        val cursor = fillsCursorsByAccountId[accountId]
        val marginCursor = marginCursors[accountId]
        if (cursor == null && marginCursor == null) return
        if (!WalletCore.isBridgeReady || accountId in moreFillsRequests) return
        val request = ApiMethod.Perps.GetActivityHistory(
            accountId,
            cursor,
            marginCursor = marginCursor
        )
        moreFillsRequests[accountId] = request
        WalletCore.call(request) { res, _ ->
            if (moreFillsRequests[accountId] !== request) return@call
            moreFillsRequests.remove(accountId)
            val history = res ?: return@call
            if (WGlobalStorage.getAccount(accountId) == null) return@call
            if (marginCursor != null) mergeMargins(accountId, history, marginCursor)
            if (history.hasActivity) hasActivityHistoryByAccountId[accountId] = true
            if (cursor != null && fillsCursorsByAccountId[accountId] == cursor) {
                mergeFills(accountId, history.fills)
                pagedFillsAccountIds += accountId
                history.nextCursor?.takeIf { it != cursor }
                    ?.let { fillsCursorsByAccountId[accountId] = it }
                    ?: fillsCursorsByAccountId.remove(accountId)
            }
            WalletCore.notifyEvent(WalletEvent.PerpsUpdated)
        }
    }

    private fun mergeFills(accountId: String, fills: List<MApiPerpsFill>) {
        val merged = (fills + fillsFor(accountId).orEmpty())
            .distinctBy { it.identity }
            .sortedByDescending { it.time }
        fillsByAccountId[accountId] = merged
        if (PerpsDemo.isSampleAccountShown) return
        WCacheStorage.setPerpsActivities(
            accountId,
            fillsAdapter.toJson(merged.take(CACHED_FILLS_COUNT))
        )
    }

    /** Reuses a request in flight like [loadSnapshot]. */
    fun loadFills(force: Boolean = false) {
        if (!ConfigStore.isFuturesEnabled) return
        val account = AccountStore.activeAccount
        if (!WalletCore.isBridgeReady || account == null || perpsAddress(account) == null) {
            fillsRequest = null
            return
        }
        val accountId = account.accountId
        if (fillsRequest != null && fillsRequestAccountId == accountId) {
            if (force) isFillsReloadQueued = true
            return
        }
        val request = ApiMethod.Perps.GetActivityHistory(
            accountId,
            usePublicApi = force || watchers.containsValue(true)
        )
        fillsRequest = request
        fillsRequestAccountId = accountId
        isFillsReloadQueued = false
        WalletCore.call(request) { res, _ ->
            if (fillsRequest !== request) return@call
            fillsRequest = null
            if (isFillsReloadQueued) loadFills(force = true)
            if (res == null) {
                failedFillsAccountIds.add(accountId)
                WalletCore.notifyEvent(WalletEvent.PerpsUpdated)
                return@call
            }
            if (WGlobalStorage.getAccount(accountId) == null) return@call
            failedFillsAccountIds.remove(accountId)
            fillsLoadedAtByAccountId[accountId] = System.currentTimeMillis()
            // A page that doesn't reach the stored activity replaces it, so no gap stays unloadable
            if (res.nextCursor != null && !isContiguousWithStoredFills(accountId, res.fills)) {
                fillsByAccountId[accountId] = emptyList()
                pagedFillsAccountIds.remove(accountId)
                moreFillsRequests.remove(accountId)
            }
            mergeFills(accountId, res.fills)
            mergeMargins(accountId, res)
            hasActivityHistoryByAccountId[accountId] =
                hasActivityHistoryByAccountId[accountId] == true || res.hasActivity
            // Older pages already loaded keep their own continuation
            if (accountId !in pagedFillsAccountIds) {
                res.nextCursor?.let { fillsCursorsByAccountId[accountId] = it }
                    ?: fillsCursorsByAccountId.remove(accountId)
            }
            WalletCore.notifyEvent(WalletEvent.PerpsUpdated)
        }
    }

    private fun isContiguousWithStoredFills(
        accountId: String,
        fills: List<MApiPerpsFill>
    ): Boolean {
        val stored = fillsFor(accountId).orEmpty()
        if (stored.isEmpty() || fills.isEmpty()) return true
        val storedIdentities = stored.mapTo(HashSet()) { it.identity }
        return fills.any { it.identity in storedIdentities }
    }

    /** Restores saved operations of the active account once per launch, before it can order again. */
    private fun reconcileOperationsOnce() {
        val accountId = AccountStore.activeAccountId ?: return
        if (!WalletCore.isBridgeReady || !reconciledAccountIds.add(accountId)) return
        reconcileOperations(accountId)
    }

    /** Copies the SDK's records, which can change without an execution reporting it. */
    private fun reconcileOperations(accountId: String) {
        if (!WalletCore.isBridgeReady) return
        for (operation in operationsFor(accountId)) {
            if (!operation.isUnresolved ||
                orderRuns.isRunning(operation.id) ||
                !reconcilingOperationIds.add(operation.id)
            ) {
                continue
            }
            WalletCore.call(ApiMethod.Perps.ReconcileOperation(accountId, operation)) { res, err ->
                reconcilingOperationIds.remove(operation.id)
                // The bridge reports an operation that carries an `error` as a failed call
                val reconciled = (res ?: err?.parsedResult as? MApiPerpsOperation)
                    ?.copy(
                        reviewedQuote = operation.reviewedQuote,
                        isStatusDismissed = operation.isStatusDismissed
                    )
                if (reconciled == null) {
                    reconciledAccountIds.remove(accountId)
                    return@call
                }
                // The user can dismiss its status meanwhile
                val current = operation(accountId, operation.id)
                    ?.copy(isStatusDismissed = operation.isStatusDismissed)
                if (reconciled.isSameOperation(operation) && reconciled != operation &&
                    !orderRuns.isRunning(operation.id) && current == operation
                ) {
                    // A running order that settled while the app was closed settles as an update would settle it
                    val canSettleLate =
                        isPerpsMarginChange(operation.kind) || operation.isSentFromBalance
                    if (operation.state == PERPS_OPERATION_RUNNING ||
                        (canSettleLate && !reconciled.isUnresolved)
                    ) {
                        receiveOperationUpdate(reconciled)
                    } else {
                        saveOperation(reconciled)
                    }
                }
            }
        }
    }

    fun operationsFor(accountId: String): List<MApiPerpsOperation> {
        operationsByAccountId[accountId]?.let { return it }
        return (
            readCache(WCacheStorage.getPerpsOperations(accountId), operationsAdapter) {
                WCacheStorage.setPerpsOperations(accountId, null)
            } ?: emptyList()
            ).also { operationsByAccountId[accountId] = it }
    }

    private fun setOperations(accountId: String, operations: List<MApiPerpsOperation>) {
        operationsByAccountId[accountId] = operations
        if (PerpsDemo.isSampleAccountShown) return
        WCacheStorage.setPerpsOperations(
            accountId,
            operations.takeIf { it.isNotEmpty() }?.let(operationsAdapter::toJson)
        )
    }

    // A new account can reuse the ID
    private fun forgetAccount(accountId: String) {
        snapshotsByAccountId.remove(accountId)
        positionsEquityByAccountId.remove(accountId)
        positionsReads.forget(accountId)
        otherPositionsRequests.remove(accountId)
        marginsByAccount.remove(accountId)
        marginCursors.remove(accountId)
        fillsByAccountId.remove(accountId)
        if (tradesByTimeCache?.first?.accountId == accountId) tradesByTimeCache = null
        operationsByAccountId.remove(accountId)
        lateOutcomes.removeAll { it.accountId == accountId }
        reconciledAccountIds.remove(accountId)
        snapshotErrorsByAccountId.remove(accountId)
        failedFillsAccountIds.remove(accountId)
        fillsCursorsByAccountId.remove(accountId)
        pagedFillsAccountIds.remove(accountId)
        moreFillsRequests.remove(accountId)
        hasActivityHistoryByAccountId.remove(accountId)
        fillsLoadedAtByAccountId.remove(accountId)
        staleFillsRequestedAtByAccountId.remove(accountId)
        tradedAccountIds.remove(accountId)
        if (snapshotRequestAccountId == accountId) snapshotRequest = null
        if (fillsRequestAccountId == accountId) fillsRequest = null
        orderRuns.forget(accountId)
        updatePositionsWatch()
    }

    override fun wipeData() {
        clearCache()
    }

    override fun clearCache() {
        streamExpiresAt = 0L
        catalogueWriteJob?.cancel()
        catalogueWriteJob = null
        savedCatalogueVersion = null
        isAssetsCacheRead = false
        liveContextById.clear()
        setCatalogue(MApiPerpsCatalogue())
        snapshotsByAccountId.clear()
        positionsEquityByAccountId.clear()
        positionsReads.clear()
        otherPositionsRequests.clear()
        orderRuns.clear()
        marginsByAccount.clear()
        marginCursors.clear()
        fillsByAccountId.clear()
        tradesByTimeCache = null
        operationsByAccountId.clear()
        endedOrders.clear()
        lateOutcomes.clear()
        reconciledAccountIds.clear()
        dismissedOperationIds.clear()
        snapshotRequest = null
        snapshotRequestAccountId = null
        isSnapshotReloadQueued = false
        marketRequest = null
        snapshotErrorsByAccountId.clear()
        fillsRequest = null
        fillsRequestAccountId = null
        isFillsReloadQueued = false
        fillsCursorsByAccountId.clear()
        pagedFillsAccountIds.clear()
        failedFillsAccountIds.clear()
        moreFillsRequests.clear()
        hasActivityHistoryByAccountId.clear()
        tradedAccountIds.clear()
        unwatch(this)
    }

    private fun readAssetsCacheIfNeeded() {
        if (isAssetsCacheRead) return
        isAssetsCacheRead = true
        readCache(WCacheStorage.getPerpsAssets(), catalogueAdapter) {
            WCacheStorage.setPerpsAssets(null)
        }?.let(::setCatalogue)
    }

    private fun saveCatalogue(catalogue: MApiPerpsCatalogue) {
        setCatalogue(catalogue)
        catalogueWriteJob?.cancel()
        catalogueWriteJob = cacheScope.launch {
            val json = catalogueAdapter.toJson(catalogue)
            ensureActive()
            WCacheStorage.setPerpsAssets(json)
        }
    }

    /** Streamed contexts replace the catalogue's, which can be older. */
    private fun setCatalogue(catalogue: MApiPerpsCatalogue) {
        this.catalogue = catalogue
        val assets = catalogue.assets.map { it.withLiveContext() }
        _assetsByCoin = assets.associateBy { it.name }
        _assetsById = assets.associateBy { it.id }
        _marketSections = catalogue.marketSections?.map { section ->
            section.copy(assets = section.assets.map { it.withLiveContext() })
        }
    }

    private fun <T> readCache(json: String?, adapter: JsonAdapter<T>, onInvalid: () -> Unit): T? {
        json ?: return null
        return try {
            adapter.fromJson(json)
        } catch (_: Exception) {
            onInvalid()
            null
        }
    }

    /** USD equity of the open positions, now and at the mark prices of a day ago. */
    private data class PositionsEquity(val now: Double, val dayAgo: Double)

    private const val POLL_INTERVAL_MS = 20_000L
    private const val PRICE_STREAM_STOP_DELAY_MS = 2_000L
    private const val OPERATION_POLL_INTERVAL_MS = 5_000L
    private const val WITHDRAWAL_BANNER_LIFETIME_MS = 24 * 60 * 60 * 1000L
    private const val CACHED_FILLS_COUNT = 50
    private const val STALE_FILLS_AGE_MS = 5 * 60_000L
    private const val STALE_FILLS_RETRY_MS = 60_000L
    private const val TRADE_BY_TIME_WINDOW_MS = 5 * 60_000L
    private const val SNAPSHOT_MAX_AGE_MS = 60_000L
    private const val OTHER_SNAPSHOT_MAX_AGE_MS = 5 * 60_000L
    private const val CATALOGUE_MAX_AGE_MS = 60_000L
    private const val SNAPSHOT_UNAVAILABLE_ERROR = "PerpsUnavailable"
    private const val SNAPSHOT_INCOMPLETE_ERROR = "PerpsIncompleteData"
    private const val PRICE_HISTORY_PREFIX = "perpsUsd:"
}

/** What [start] reads once no read is [underWay], as it would join one; a read may follow another at once */
internal suspend fun <T> awaitNext(underWay: () -> Deferred<T?>?, start: () -> Deferred<T?>?): T? {
    while (true) (underWay() ?: break).await()
    return start()?.await()
}
