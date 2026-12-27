package io.mywallet.app_air.walletcore.stores

import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.addons.CoreAddon
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MApiTransaction
import io.mywallet.app_air.walletcore.moshi.OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.PerpsWithdrawalStop
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.moshi.api.ApiUpdate
import io.mywallet.app_air.walletcore.pushNotifications.OperationNotifications
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.job
import kotlinx.coroutines.launch

/** The SDK's operations per account; those needing no signature continue while the app is active */
object OperationsStore : IStore, WalletCore.EventObserver {
    private val operations = mutableMapOf<String, List<MApiOperation>>()
    private val loadedAccountIds = mutableSetOf<String>()
    private val loads = mutableMapOf<String, Job>()
    private val refreshes = mutableMapOf<String, Job>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    // Operations seen completing while the app ran, for a moment after, so what shows them can say they are done
    private val recentlyCompletedIds = mutableSetOf<String>()

    fun operations(accountId: String?): List<MApiOperation> = operations[accountId].orEmpty()

    fun isRecentlyCompleted(id: String): Boolean = id in recentlyCompletedIds

    /** Every loaded account's operations */
    fun allOperations(): List<MApiOperation> = operations.values.flatten()

    fun operation(id: String): MApiOperation? =
        operations.values.asSequence().flatten().firstOrNull { it.id == id }

    /** Whether the account's operations have been read, so an operation missing from them is not the account's */
    fun isLoaded(accountId: String): Boolean = accountId in loadedAccountIds && accountId !in loads

    /** Whether [refresh] is reading the account's operations again */
    fun isRefreshing(accountId: String): Boolean = accountId in refreshes

    /** What the activity of a transfer that started a long operation shows in place of its own status, as a swap does */
    enum class ActivityStatus { IN_PROGRESS, FAILED }

    /**
     * The status of the long operation each transfer of the account started, by the transfer's hash: in progress while
     * the operation runs or waits, failed once it stopped before its deposit went through. A completed or cleared
     * operation, and a deposit that went through before a later step stopped, leave the transfer alone.
     */
    fun activityStatuses(accountId: String?): Map<String, ActivityStatus> {
        val list = operations[accountId] ?: return emptyMap()
        val statuses = mutableMapOf<String, ActivityStatus>()
        for (operation in list) {
            // A Futures order names its transfer itself, an addon's operation through the addon
            val hash = operation.order?.deposit?.txHash
                ?: CoreAddon.depositHash(operation)
                ?: continue
            statuses[hash] = when {
                operation.isStopped ->
                    ActivityStatus.FAILED.takeUnless { operation.stepState("deposit") == "done" }

                operation.isFinished -> null

                else -> ActivityStatus.IN_PROGRESS
            } ?: continue
        }
        return statuses
    }

    /**
     * How the Futures closes and reduces of the account stopped at sending their proceeds, by operation, which their
     * rows in the wallet feed tell, so a list reloads its rows when one changes
     */
    fun perpsWithdrawalStops(accountId: String?): Map<String, PerpsWithdrawalStop> =
        operations[accountId].orEmpty().mapNotNull { operation ->
            operation.perpsWithdrawalStop?.let { operation.id to it }
        }.toMap()

    /** Null for any activity but an outgoing transfer that started a long operation still in progress or stopped */
    fun activityStatus(transaction: MApiTransaction, accountId: String?): ActivityStatus? {
        val transfer = transaction as? MApiTransaction.Transaction ?: return null
        if (transfer.isIncoming || transfer.isEmulation) return null
        val statuses = activityStatuses(accountId).takeIf { it.isNotEmpty() } ?: return null
        // A sent transfer carries the hash it had while local as its message hash
        return statuses[transfer.parsedTxId.hash]
            ?: transfer.externalMsgHashNorm?.let { statuses[it] }
    }

    /** A bridge rebuild drops observers, and the SDK's runners leave with the old WebView */
    fun onBridgeReady() {
        WalletCore.unregisterObserver(this)
        WalletCore.registerObserver(this)
        // Reading again continues the operations that need no signature
        val accountIds = loadedAccountIds.toList()
        (loads.values + refreshes.values).toList().forEach { it.cancel() }
        loads.clear()
        refreshes.clear()
        loadedAccountIds.clear()
        accountIds.forEach(::load)
    }

    /**
     * Reads once, then follows `updateOperations`. A read that a reset or a removal of the account cancelled applies
     * nothing, though its answer may come after the cancellation.
     */
    fun load(accountId: String) {
        if (!loadedAccountIds.add(accountId)) return
        val job = scope.launch {
            try {
                val list = WalletCore.call(ApiMethod.Operations.GetAll(accountId))
                if (loads[accountId] !== coroutineContext.job) return@launch
                replace(accountId, list)
                continueUnattended()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Logger.w(Logger.LogTag.ACCOUNT, "operationsGetAll: ${e.message}")
                if (loads[accountId] === coroutineContext.job) loadedAccountIds.remove(accountId)
            }
        }
        loads[accountId] = job
        job.invokeOnCompletion { if (loads[accountId] === job) loads.remove(accountId) }
    }

    /**
     * Reads the account's operations again and replaces them, as when a push names one missing from them; [load] keeps
     * reading once. A read of the account under way is shared, so a burst of taps makes one request. What follows the
     * operations hears `OperationsUpdated` once the read ended, whatever came of it. A read that a reset or a removal of
     * the account cancelled replaces nothing, though its answer may come after the cancellation.
     */
    fun refresh(accountId: String) {
        if (accountId in loads || accountId in refreshes) return
        val job = scope.launch {
            var list: List<MApiOperation>? = null
            try {
                list = WalletCore.call(ApiMethod.Operations.GetAll(accountId))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Logger.w(Logger.LogTag.ACCOUNT, "operationsGetAll: ${e.message}")
            } finally {
                val isCurrent = refreshes[accountId] === coroutineContext.job
                if (isCurrent) refreshes.remove(accountId)
                val read = list
                if (isCurrent && read != null) {
                    replace(accountId, read)
                } else {
                    WalletCore.notifyEvent(WalletEvent.OperationsUpdated)
                }
            }
        }
        refreshes[accountId] = job
        job.invokeOnCompletion { if (refreshes[accountId] === job) refreshes.remove(accountId) }
    }

    /** Reads as [refresh] does, but after a read under way, which may have begun before what has just happened */
    fun refreshAnew(accountId: String) {
        scope.launch {
            listOfNotNull(loads[accountId], refreshes[accountId]).forEach { it.join() }
            refresh(accountId)
        }
    }

    /** A step that signs needs [enclaveToken] */
    suspend fun resume(operation: MApiOperation, enclaveToken: String?): MApiOperation =
        WalletCore.call(ApiMethod.Operations.Resume(operation.id, enclaveToken)).also(::apply)

    /** Stops an unfinished operation, or forgets a finished one */
    suspend fun dismiss(operation: MApiOperation) {
        WalletCore.call(ApiMethod.Operations.Dismiss(operation.id))
    }

    fun receive(update: ApiUpdate.ApiUpdateOperations) {
        replace(update.accountId, update.operations)
    }

    private fun replace(accountId: String, list: List<MApiOperation>) {
        val previous = operations[accountId].orEmpty().associateBy { it.id }
        operations[accountId] = list
        var hasFilledOrder = false
        for (operation in list) {
            val wasUnfinished = previous[operation.id]?.state?.let { it != OPERATION_COMPLETED }
            if (operation.state == OPERATION_COMPLETED && wasUnfinished == true) {
                markRecentlyCompleted(operation.id)
                // A wallet-funded order may name its trade by the activity alone
                val order = operation.order
                if (order?.result?.orderId != null || order?.activityId != null) {
                    hasFilledOrder = true
                }
            }
        }
        OperationNotifications.cancelResolvedActions(previous, list)
        WalletCore.notifyEvent(WalletEvent.OperationsUpdated)
        // A Futures order that filled changed the account's positions and trades, which Futures reads again at once
        if (hasFilledOrder && accountId == AccountStore.activeAccountId) {
            PerpsStore.loadSnapshot(force = true)
            PerpsStore.loadFills(force = true)
        }
    }

    private fun markRecentlyCompleted(id: String) {
        if (!recentlyCompletedIds.add(id)) return
        scope.launch {
            delay(RECENTLY_COMPLETED_MS)
            recentlyCompletedIds.remove(id)
            WalletCore.notifyEvent(WalletEvent.OperationsUpdated)
        }
    }

    // Asking again for a running operation is harmless
    private fun continueUnattended() {
        for (operation in operations.values.flatten().filter(::isUnattended)) {
            scope.launch {
                try {
                    WalletCore.call(ApiMethod.Operations.Resume(operation.id, null))
                } catch (e: Exception) {
                    Logger.w(Logger.LogTag.ACCOUNT, "operationsResume: ${e.message}")
                }
            }
        }
    }

    private fun isUnattended(operation: MApiOperation) =
        operation.canContinueUnattended && CoreAddon.canResumeUnattended(operation)

    private fun apply(operation: MApiOperation) {
        val list = operations[operation.accountId].orEmpty()
        replace(
            operation.accountId,
            if (list.any { it.id == operation.id }) {
                list.map { if (it.id == operation.id) operation else it }
            } else {
                listOf(operation) + list
            }
        )
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            WalletEvent.AppForeground -> continueUnattended()

            is WalletEvent.AccountRemoved -> {
                loads.remove(walletEvent.accountId)?.cancel()
                refreshes.remove(walletEvent.accountId)?.cancel()
                loadedAccountIds.remove(walletEvent.accountId)
                // The SDK sends no update for the operations it deletes with the account, and nothing is left for their
                // notifications to open
                operations[walletEvent.accountId]?.let { removed ->
                    OperationNotifications.cancelActions(removed.map { it.id })
                }
                operations.remove(walletEvent.accountId)?.let {
                    WalletCore.notifyEvent(WalletEvent.OperationsUpdated)
                }
            }

            else -> {}
        }
    }

    override fun wipeData() {
        clearCache()
    }

    override fun clearCache() {
        (loads.values + refreshes.values).toList().forEach { it.cancel() }
        loads.clear()
        refreshes.clear()
        // A reset takes the operations along, so nothing is left for their notifications to open
        OperationNotifications.cancelActions(allOperations().map { it.id })
        operations.clear()
        loadedAccountIds.clear()
        recentlyCompletedIds.clear()
    }

    private const val RECENTLY_COMPLETED_MS = 3_000L
}
