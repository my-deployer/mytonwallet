package io.mywallet.app_air.walletcore.stores

import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_RUNNING

/**
 * The orders running here, and the outcome the SDK reports for each before its run returns, such as a close that filled
 * while the withdrawal of its proceeds goes on. Once an order settles, its account's positions are marked on disk as
 * possibly older than the order before the order's outcome is saved: saving drops a settled order, and a relaunch from
 * then on would find neither the order to follow nor a reason to doubt the positions cached before it.
 */
internal class OrderRuns(private val storage: Storage) {
    interface Storage {
        /** Marks on disk that the account's cached positions may be those from before a settled order. */
        fun settlePositions(accountId: String)

        /** Saves the order for recovery after a restart, which forgets a settled one. */
        fun saveOperation(operation: MApiPerpsOperation)
    }

    /** One run of an order, told apart from a later run of the same order by its identity. */
    class Run internal constructor(val operationId: String, val accountId: String)

    // The account's removal or a reset gives a run up
    private val runs = mutableMapOf<String, Run>()

    // Kept for the run, as saving drops settled orders
    private val outcomes = mutableMapOf<String, MApiPerpsOperation>()

    val reportedOutcomes: Collection<MApiPerpsOperation> get() = outcomes.values

    fun start(initial: MApiPerpsOperation): Run {
        val run = Run(initial.id, initial.accountId)
        runs[initial.id] = run
        storage.saveOperation(initial)
        return run
    }

    fun isRunning(operationId: String): Boolean = operationId in runs

    /** The settled outcome the SDK reported while the order runs here. */
    fun outcome(operationId: String): MApiPerpsOperation? = outcomes[operationId]

    /** Saves an update of an order, running here or not; returns whether it settled the order. */
    fun receive(operation: MApiPerpsOperation): Boolean {
        val isSettled = operation.state != PERPS_OPERATION_RUNNING
        if (isSettled) {
            if (operation.id in runs) outcomes[operation.id] = operation
            storage.settlePositions(operation.accountId)
        }
        storage.saveOperation(operation)
        return isSettled
    }

    /** Saves the result of [run]; returns false when the run was given up, which leaves the result unsaved. */
    fun finish(run: Run, result: MApiPerpsOperation): Boolean {
        if (runs[run.operationId] !== run) return false
        runs.remove(run.operationId)
        outcomes.remove(run.operationId)
        storage.settlePositions(run.accountId)
        storage.saveOperation(result)
        return true
    }

    /** Gives up the runs of a removed account, as a wallet that reuses its ID did not place them. */
    fun forget(accountId: String) {
        val operationIds = runs.filterValues { it.accountId == accountId }.keys
        runs.keys.removeAll(operationIds)
        outcomes.keys.removeAll(operationIds)
    }

    fun clear() {
        runs.clear()
        outcomes.clear()
    }
}
