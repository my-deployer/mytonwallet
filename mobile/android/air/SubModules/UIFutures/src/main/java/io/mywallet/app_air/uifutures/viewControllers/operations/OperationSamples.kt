package io.mywallet.app_air.uifutures.viewControllers.operations

import io.mywallet.app_air.walletbasecontext.DEBUG_MODE
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.TON_USDT_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.MApiFuturesRouteOrderRequest
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.MApiTransaction
import io.mywallet.app_air.walletcore.moshi.OPERATION_KIND_FUTURES_ROUTE_ORDER
import io.mywallet.app_air.walletcore.moshi.OPERATION_KIND_PERPS_ORDER
import io.mywallet.app_air.walletcore.moshi.OPERATION_KIND_SWAP_ROUTE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.moshi.api.ApiUpdate
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.ActivityStore
import io.mywallet.app_air.walletcore.stores.OperationsStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Sample Futures orders for debug builds, and the store the addons' samples go through, which show the banners,
 * Activity and the result toasts without moving funds. They live only in the app's store, so the SDK can't resume or
 * finish them, and a banner clears them here.
 */
object OperationSamples {
    private const val SAMPLE_PREFIX = "sample-"
    private const val LATEST_ACTIVITIES = 30
    private val LEFT_ORDER_IDS = listOf("perps-waiting", "perps-authorize", "perps-stopped")

    // The leverage of the Long that the samples of a close that stops close
    private const val CLOSED_LONG_LEVERAGE = 2
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var stepping: Job? = null

    // What these samples and the sample positions' orders put in the store, which `clear` takes out
    private val publishedIds = mutableSetOf<String>()

    /** The pause between a sample's steps */
    const val STEP_DELAY_MS = 1_700L

    /** A sample's state and the states of its steps, in order */
    data class SampleState(val state: String, val steps: List<String>, val error: String? = null)

    /** A new sample's id, or the id of the sample [name], which stays one */
    fun makeId(name: String = UUID.randomUUID().toString()): String = SAMPLE_PREFIX + name

    /** Runs [steps] in place of the sample stepping until now, which stops */
    fun step(steps: suspend CoroutineScope.() -> Unit) {
        stepping?.cancel()
        stepping = scope.launch(block = steps)
    }

    /** Runs a Futures order paid with TON, or a close whose proceeds go to the wallet, a step every few seconds */
    fun startPerpsOrder(isClose: Boolean, isFailing: Boolean) {
        playPerpsOrder(
            if (isClose) PERPS_QUOTE_CLOSE else PERPS_QUOTE_OPEN,
            listOf(
                SampleState("running", listOf("running", "pending")),
                SampleState("running", listOf("done", "running")),
                when {
                    !isFailing -> SampleState("completed", listOf("done", "done"))
                    isClose -> SampleState("needsAuthorization", listOf("done", "pending"))
                    else -> SampleState("needsAttention", listOf("done", "failed"), "order_failed")
                }
            )
        )
    }

    enum class PerpsCloseEnd {
        ORDER_NOT_CONFIRMED,
        WITHDRAWAL_NOT_CONFIRMED,
        WITHDRAWAL_FAILED,
        NEEDS_CONFIRMATION
    }

    /**
     * A close of a 2x Long in Bitcoin, a step every few seconds, which stops where it isn't known whether its order or
     * its withdrawal went through, where its withdrawal failed after the trade, or where its withdrawal waits for the
     * user's confirmation, which then completes it
     */
    fun runPerpsClose(end: PerpsCloseEnd) {
        val trading = SampleState("running", listOf("running", "pending"))
        val withdrawing = SampleState("running", listOf("done", "running"))
        val states = when (end) {
            PerpsCloseEnd.ORDER_NOT_CONFIRMED -> listOf(
                trading,
                SampleState("needsAttention", listOf("failed", "pending"), "order_uncertain")
            )

            PerpsCloseEnd.WITHDRAWAL_NOT_CONFIRMED -> listOf(
                trading,
                withdrawing,
                SampleState("needsAttention", listOf("done", "failed"), "withdrawal_uncertain")
            )

            PerpsCloseEnd.WITHDRAWAL_FAILED -> listOf(
                trading,
                withdrawing,
                SampleState("needsAttention", listOf("done", "failed"), "withdrawal_failed")
            )

            PerpsCloseEnd.NEEDS_CONFIRMATION -> listOf(
                trading,
                withdrawing,
                SampleState("needsAuthorization", listOf("done", "pending"))
            )
        }
        playPerpsOrder(PERPS_QUOTE_CLOSE, states, CLOSED_LONG_LEVERAGE)
    }

    /**
     * Plays the rest of a sample that waits for the user's confirmation, as the SDK resumes an operation: its next step
     * runs, and then it completes. False for any other operation.
     */
    fun resume(operation: MApiOperation): Boolean {
        if (!isSample(operation.id)) return false
        val next = operation.steps.indexOfFirst { it.state == "pending" }
        val running = operation.copy(
            state = "running",
            steps = operation.steps.mapIndexed { index, step ->
                if (index == next) step.copy(state = "running") else step
            },
            updatedAt = System.currentTimeMillis()
        )
        publish(running)
        step {
            delay(STEP_DELAY_MS)
            publish(
                running.copy(
                    state = "completed",
                    steps = running.steps.map { it.copy(state = "done") },
                    updatedAt = System.currentTimeMillis()
                )
            )
        }
        return true
    }

    /**
     * A Futures order paid by the wallet's latest transfer out, whose activity then shows it in progress, and which stops
     * or completes a while later, so its banners, its Activity row and its result toast show.
     */
    fun runPerpsOrderOnLatestTransfer(isFailing: Boolean) {
        val accountId = AccountStore.activeAccountId ?: return
        stepping?.cancel()
        val transfer = ActivityStore.getAllTransactions(accountId, null).orEmpty().asSequence()
            .take(LATEST_ACTIVITIES)
            .mapNotNull {
                ActivityStore.getTransaction(accountId, it) as? MApiTransaction.Transaction
            }
            .filter { !it.isIncoming }
            .maxByOrNull { it.timestamp }
            ?: return
        val deposit = MApiOperation.Order.Deposit(
            transfer.tokenId,
            transfer.token?.symbol.orEmpty(),
            "6.5",
            transfer.externalMsgHashNorm ?: transfer.parsedTxId.hash
        )
        val id = SAMPLE_PREFIX + UUID.randomUUID()
        val createdAt = System.currentTimeMillis()
        val states = listOf(
            SampleState("running", listOf("done", "running")),
            if (isFailing) {
                SampleState("needsAttention", listOf("done", "failed"), "order_failed")
            } else {
                SampleState("completed", listOf("done", "done"))
            }
        )
        stepping = scope.launch {
            states.forEachIndexed { index, state ->
                if (index > 0) delay(STEP_DELAY_MS * 2)
                publish(
                    makePerpsOperation(id, accountId, PERPS_QUOTE_OPEN, createdAt, state, deposit)
                )
            }
        }
    }

    enum class PerpsLeftOrder { WAITING, NEEDS_CONFIRMATION, STOPPED }

    /** A Futures order that stays in one state, alone, as its banner and its row in Activity show it */
    fun leavePerpsOrder(order: PerpsLeftOrder) {
        val accountId = AccountStore.activeAccountId ?: return
        stepping?.cancel()
        // One on a position trades the wallet's first, and the increase that stops is an open without any, as
        // nothing is there to add to
        val position = PerpsStore.snapshotFor(accountId)?.positions?.firstOrNull()
        val (id, kind, state) = when (order) {
            PerpsLeftOrder.WAITING -> Triple(
                "perps-waiting",
                PERPS_QUOTE_OPEN,
                SampleState("waiting", listOf("done", "running"))
            )

            PerpsLeftOrder.NEEDS_CONFIRMATION -> Triple(
                "perps-authorize",
                PERPS_QUOTE_CLOSE,
                SampleState("needsAuthorization", listOf("done", "pending"))
            )

            PerpsLeftOrder.STOPPED -> Triple(
                "perps-stopped",
                if (position == null) PERPS_QUOTE_OPEN else PERPS_QUOTE_INCREASE,
                SampleState("needsAttention", listOf("done", "failed"), "order_failed")
            )
        }
        // The other states go, so the one played shows alone
        LEFT_ORDER_IDS.filter { it != id }.forEach { forget(SAMPLE_PREFIX + it) }
        publish(
            makePerpsOperation(
                SAMPLE_PREFIX + id,
                accountId,
                kind,
                System.currentTimeMillis(),
                state,
                position = position.takeIf { kind != PERPS_QUOTE_OPEN }
            )
        )
    }

    /** A completed Futures order for a sample toast to open, as its row in Activity opens it; its id */
    fun publishCompletedPerpsOrder(kind: String): String? {
        val accountId = AccountStore.activeAccountId ?: return null
        val id = SAMPLE_PREFIX + UUID.randomUUID()
        publish(
            makePerpsOperation(
                id,
                accountId,
                kind,
                System.currentTimeMillis(),
                SampleState("completed", listOf("done", "done"))
            )
        )
        return id
    }

    /** The samples by their titles, for the debug menu: Futures orders, then each addon's */
    val debugMenuEntries: List<Pair<String, () -> Unit>>
        get() = listOf<Pair<String, () -> Unit>>(
            "Follow a Futures Deposit and Open" to {
                startPerpsOrder(isClose = false, isFailing = false)
            },
            "Follow a Futures Deposit and Open that stops" to {
                startPerpsOrder(isClose = false, isFailing = true)
            },
            "Follow a Futures Close and Withdraw" to {
                startPerpsOrder(isClose = true, isFailing = false)
            },
            "Order not confirmed" to {
                runPerpsClose(PerpsCloseEnd.ORDER_NOT_CONFIRMED)
            },
            "Withdrawal not confirmed" to {
                runPerpsClose(PerpsCloseEnd.WITHDRAWAL_NOT_CONFIRMED)
            },
            "Withdrawal failed" to {
                runPerpsClose(PerpsCloseEnd.WITHDRAWAL_FAILED)
            },
            "Needs confirmation" to {
                runPerpsClose(PerpsCloseEnd.NEEDS_CONFIRMATION)
            },
            "Leave a Futures order waiting for its deposit" to {
                leavePerpsOrder(PerpsLeftOrder.WAITING)
            },
            "Run a Futures order on the latest transfer" to {
                runPerpsOrderOnLatestTransfer(isFailing = false)
            },
            "Run a Futures order on the latest transfer that stops" to {
                runPerpsOrderOnLatestTransfer(isFailing = true)
            },
            "Follow a Futures order paid through a route" to {
                playFuturesRouteOrder(FuturesRouteEnd.COMPLETED)
            },
            "Futures order through a route that waits for confirmation" to {
                playFuturesRouteOrder(FuturesRouteEnd.NEEDS_CONFIRMATION)
            },
            "Futures order through a route that stops after its swap" to {
                playFuturesRouteOrder(FuturesRouteEnd.STOPPED)
            },
            "Follow a swap route" to { playSwapRoute(SwapRouteEnd.COMPLETED) },
            "Swap route that waits for confirmation" to {
                playSwapRoute(SwapRouteEnd.NEEDS_CONFIRMATION)
            },
            "Swap route that stops after a hop" to { playSwapRoute(SwapRouteEnd.STOPPED) },
            "Swap route that sends nothing" to { playSwapRoute(SwapRouteEnd.NOT_SENT) }
        ) + OperationKindAddon.all.flatMap { addon ->
            val samples = addon.samples ?: return@flatMap emptyList()
            samples.entries.map { (title, play) -> "${samples.title}: $title" to play }
        } + ("Clear sample operations" to { clear() })

    /** Whether [operationId] is one of these samples, which the SDK doesn't know */
    fun isSample(operationId: String): Boolean = operationId.startsWith(SAMPLE_PREFIX)

    /** Removes a sample, which the SDK can't clear; false for any other operation */
    fun forget(operationId: String): Boolean {
        if (!operationId.startsWith(SAMPLE_PREFIX)) return false
        val operation = OperationsStore.operation(operationId) ?: return true
        send(
            operation.accountId,
            OperationsStore.operations(operation.accountId).filter { it.id != operationId }
        )
        return true
    }

    /** Removes every sample and the sample positions' orders */
    fun clear() {
        stepping?.cancel()
        for (accountId in OperationsStore.allOperations().map { it.accountId }.toSet()) {
            send(
                accountId,
                OperationsStore.operations(accountId).filter {
                    !it.id.startsWith(SAMPLE_PREFIX) && it.id !in publishedIds
                }
            )
        }
        publishedIds.clear()
    }

    /** Puts [operation] in the app's store as the SDK's newest, or in place of its earlier state, in debug builds */
    fun publish(operation: MApiOperation) {
        if (!DEBUG_MODE) return
        publishedIds.add(operation.id)
        val list = OperationsStore.operations(operation.accountId).filter { it.id != operation.id }
        send(operation.accountId, listOf(operation) + list)
    }

    private fun send(accountId: String, operations: List<MApiOperation>) {
        OperationsStore.receive(ApiUpdate.ApiUpdateOperations(accountId, operations))
    }

    // Publishes a new order in the first of [states], then in each of the others, a step every few seconds
    private fun playPerpsOrder(kind: String, states: List<SampleState>, leverage: Int? = null) {
        val accountId = AccountStore.activeAccountId ?: return
        stepping?.cancel()
        val id = SAMPLE_PREFIX + UUID.randomUUID()
        val createdAt = System.currentTimeMillis()
        publish(
            makePerpsOperation(id, accountId, kind, createdAt, states.first(), leverage = leverage)
        )
        stepping = scope.launch {
            for (state in states.drop(1)) {
                delay(STEP_DELAY_MS)
                publish(
                    makePerpsOperation(id, accountId, kind, createdAt, state, leverage = leverage)
                )
            }
        }
    }

    /** How a sample Futures order paid through a route ends */
    enum class FuturesRouteEnd { COMPLETED, NEEDS_CONFIRMATION, STOPPED }

    /**
     * Runs a Futures order paid with USDT on TON through TON, a step every few seconds: it completes, waits for the user
     * before its deposit, or stops there with TON in the wallet. Returns its first state.
     */
    fun playFuturesRouteOrder(
        end: FuturesRouteEnd,
        order: MApiFuturesRouteOrderRequest? = null,
        fromAmount: String = "50"
    ): MApiOperation? {
        val accountId = AccountStore.activeAccountId ?: return null
        val assetId = order?.assetId
            ?: (PerpsStore.assetsByCoin["BTC"] ?: PerpsStore.assetsById.values.firstOrNull())?.id
            ?: return null
        val id = makeId()
        val createdAt = System.currentTimeMillis()
        val states = listOf(
            SampleState("running", listOf("running", "pending", "pending"))
        ) + when (end) {
            FuturesRouteEnd.COMPLETED -> listOf(
                SampleState("running", listOf("done", "running", "pending")),
                SampleState("running", listOf("done", "done", "running")),
                SampleState("completed", listOf("done", "done", "done"))
            )

            FuturesRouteEnd.NEEDS_CONFIRMATION -> listOf(
                SampleState("needsAuthorization", listOf("done", "pending", "pending"))
            )

            FuturesRouteEnd.STOPPED -> listOf(
                SampleState("needsAttention", listOf("done", "failed", "pending"), "price_moved")
            )
        }
        val operations = states.map { state ->
            val isSwapped = state.steps.first() == "done"
            MApiOperation(
                id = id,
                kind = OPERATION_KIND_FUTURES_ROUTE_ORDER,
                accountId = accountId,
                state = state.state,
                steps = listOf("swap", "deposit", "trade").zip(state.steps)
                    .map { (step, stepState) -> MApiOperation.Step(step, stepState) },
                createdAt = createdAt,
                updatedAt = createdAt,
                error = state.error?.let { MApiOperation.Failure(it, it) },
                fields = mapOf(
                    "route" to mapOf(
                        "from" to mapOf("tokenId" to TON_USDT_TOKEN_ID, "symbol" to "USDT"),
                        "to" to mapOf("tokenId" to TONCOIN_TOKEN_ID, "symbol" to "TON"),
                        "fromAmount" to fromAmount,
                        "toAmount" to "16.4",
                        "toMinAmount" to "16.1"
                    ) + (if (isSwapped) mapOf("receivedAmount" to "16.38") else emptyMap()),
                    "order" to mapOf(
                        "kind" to (order?.kind ?: PERPS_QUOTE_OPEN),
                        "assetId" to assetId,
                        "side" to if (order?.side == MApiPerpsSide.SHORT) "short" else "long",
                        "leverage" to (order?.leverage ?: 5).toDouble()
                    ) + (
                        if (isSwapped) {
                            mapOf("fromAmount" to "16.2", "amount" to "48.5")
                        } else {
                            emptyMap()
                        }
                        )
                )
            )
        }
        publish(operations.first())
        step {
            for (operation in operations.drop(1)) {
                delay(STEP_DELAY_MS)
                publish(operation.copy(updatedAt = System.currentTimeMillis()))
            }
        }
        return operations.first()
    }

    /** How a sample swap route ends */
    enum class SwapRouteEnd { COMPLETED, NEEDS_CONFIRMATION, STOPPED, NOT_SENT }

    /**
     * Runs a route from USDT on TON through TON and SOL to USDC on Solana, a hop every few seconds, which ends as [end]
     * says: it completes, waits for the user before its second hop, stops at its second hop with TON in the wallet, or
     * sends nothing
     */
    private fun playSwapRoute(end: SwapRouteEnd) {
        val accountId = AccountStore.activeAccountId ?: return
        val id = SAMPLE_PREFIX + UUID.randomUUID()
        val createdAt = System.currentTimeMillis()
        val running = SampleState("running", listOf("running", "pending", "pending"))
        val states = when (end) {
            SwapRouteEnd.COMPLETED -> listOf(
                running,
                SampleState("running", listOf("done", "running", "pending")),
                SampleState("running", listOf("done", "done", "running")),
                SampleState("completed", listOf("done", "done", "done"))
            )

            SwapRouteEnd.NEEDS_CONFIRMATION -> listOf(
                running,
                SampleState("needsAuthorization", listOf("done", "running", "pending"))
            )

            SwapRouteEnd.STOPPED -> listOf(
                running,
                SampleState("running", listOf("done", "running", "pending")),
                SampleState("needsAttention", listOf("done", "failed", "pending"), "price_moved")
            )

            SwapRouteEnd.NOT_SENT -> listOf(
                running,
                SampleState("failed", listOf("failed", "pending", "pending"), "route_not_sent")
            )
        }
        publish(makeSwapRouteOperation(id, accountId, createdAt, states.first()))
        step {
            for (state in states.drop(1)) {
                delay(STEP_DELAY_MS)
                publish(makeSwapRouteOperation(id, accountId, createdAt, state))
            }
        }
    }

    // A route's hops say what each swapped and delivered once the one before it is done
    private fun makeSwapRouteOperation(
        id: String,
        accountId: String,
        createdAt: Long,
        state: SampleState
    ): MApiOperation {
        val usdt = mapOf("tokenId" to TON_USDT_TOKEN_ID, "symbol" to "USDT")
        val ton = mapOf("tokenId" to TONCOIN_TOKEN_ID, "symbol" to "TON")
        val sol = mapOf("tokenId" to "solana:native", "symbol" to "SOL")
        val usdc = mapOf(
            "tokenId" to "solana:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
            "symbol" to "USDC"
        )
        fun isDone(index: Int) = state.steps[index] == "done"
        fun isStarted(index: Int) = state.steps[index] != "pending"
        val hops = listOf(
            mapOf(
                "from" to usdt,
                "to" to ton,
                "fromAmount" to "100",
                "route" to "dex",
                "label" to "dedust-router-v2"
            ) + (if (isDone(0)) mapOf("toAmount" to "31.42") else emptyMap()),
            mapOf("from" to ton, "to" to sol) + (
                if (isStarted(1)) {
                    mapOf("fromAmount" to "30.92", "route" to "cex", "label" to "changelly")
                } else {
                    emptyMap()
                }
                ) + (if (isDone(1)) mapOf("toAmount" to "0.452") else emptyMap()),
            mapOf("from" to sol, "to" to usdc) + (
                if (isStarted(2)) {
                    mapOf("fromAmount" to "0.442", "route" to "dex", "label" to "jupiter")
                } else {
                    emptyMap()
                }
                ) + (if (isDone(2)) mapOf("toAmount" to "97.86") else emptyMap())
        )
        return MApiOperation(
            id = id,
            kind = OPERATION_KIND_SWAP_ROUTE,
            accountId = accountId,
            state = state.state,
            steps = listOf("hop1", "hop2", "hop3").zip(state.steps)
                .map { (step, stepState) -> MApiOperation.Step(step, stepState) },
            createdAt = createdAt,
            updatedAt = System.currentTimeMillis(),
            error = state.error?.let { MApiOperation.Failure(it, it) },
            fields = mapOf(
                "route" to mapOf(
                    "from" to usdt,
                    "to" to usdc,
                    "fromAmount" to "100",
                    "toAmount" to "98.1",
                    "toMinAmount" to "95.2"
                ) +
                    (
                        if (state.state ==
                            "completed"
                        ) {
                            mapOf("receivedAmount" to "97.86")
                        } else {
                            emptyMap()
                        }
                        ),
                "hops" to hops
            )
        )
    }

    // The order trades [position], or else the catalogue's Bitcoin or its first market, paid by [deposit] or by a
    // sample of TON, at [leverage] or the position's
    private fun makePerpsOperation(
        id: String,
        accountId: String,
        kind: String,
        createdAt: Long,
        state: SampleState,
        deposit: MApiOperation.Order.Deposit? = null,
        position: MApiPerpsNativePosition? = null,
        leverage: Int? = null
    ): MApiOperation {
        val asset = position?.let { PerpsStore.assetsById[it.assetId] }
            ?: PerpsStore.assetsByCoin["BTC"]
            ?: PerpsStore.assetsById.values.firstOrNull()
        val isClose = kind == PERPS_QUOTE_CLOSE
        val steps = if (isClose) listOf("trade", "withdrawal") else listOf("deposit", "trade")
        return MApiOperation(
            id = id,
            kind = OPERATION_KIND_PERPS_ORDER,
            accountId = accountId,
            state = state.state,
            steps = steps.zip(state.steps)
                .map { (step, stepState) -> MApiOperation.Step(step, stepState) },
            createdAt = createdAt,
            updatedAt = System.currentTimeMillis(),
            error = state.error?.let { MApiOperation.Failure(it, it) },
            order = MApiOperation.Order(
                kind = kind,
                assetId = asset?.id ?: "hyperliquid:hl:BTC",
                side = position?.side ?: MApiPerpsSide.LONG,
                leverage = leverage ?: position?.leverage ?: 10,
                amount = "20",
                deposit = if (isClose) {
                    null
                } else {
                    deposit ?: MApiOperation.Order.Deposit(TONCOIN_TOKEN_ID, "TON", "6.5")
                },
                withdrawalAmount = if (isClose) "20.2" else null
            )
        )
    }
}
