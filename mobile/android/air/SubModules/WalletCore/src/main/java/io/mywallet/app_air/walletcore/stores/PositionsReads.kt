package io.mywallet.app_air.walletcore.stores

import java.util.concurrent.ConcurrentHashMap

/**
 * Follows the reads of each account's open positions, for the total balance, which waits after an order settles until a
 * complete read that started after it finds the positions it left. Such reads are fresh until one is answered: the SDK
 * would otherwise share a read of the same address still in flight from before the order. Later ones are not, as each
 * fresh read drops the account stream, which can answer while the read of one market fails. The settled orders are kept
 * on disk, as a relaunch restores the positions cached before one while the wallet may hold its proceeds.
 */
internal class PositionsReads(private val storage: Storage) {
    interface Storage {
        fun readPendingAccountIds(): Set<String>

        /** Clearing the marker persists with it the positions applied before, or keeps the marker on disk. */
        fun setPending(accountId: String, isPending: Boolean)
        fun clearPending()
    }

    /** A settled order, told from the account's other ones by identity. */
    class Settlement {
        /** The SDK has dropped what it read before the order. */
        var isFreshReadAnswered = false
    }

    /** A read of an account's positions; [settlement] is the settled order it can show, if any. */
    class Read internal constructor(val accountId: String, internal val settlement: Settlement?) {
        /** No read since the account's last settled order was answered yet, so this one has to share none from before. */
        val isFresh: Boolean = settlement?.isFreshReadAnswered == false
    }

    /** [isSettled] when the read showed the last settled order, [readsAgain] when another read has to. */
    data class End(val isSettled: Boolean, val readsAgain: Boolean)

    enum class Answer {
        COMPLETE,

        /** Failed, or missing a book. */
        INCOMPLETE,

        /** Not applied, as the account stopped being the one it was read for. */
        DROPPED
    }

    // Concurrent, as the total balance reads it off the main thread; read from disk before any positions are counted
    private val settlements by lazy {
        ConcurrentHashMap<String, Settlement>().apply {
            storage.readPendingAccountIds().forEach { put(it, Settlement()) }
        }
    }

    /** The positions known may be those from before the account's last settled order. */
    fun isPending(accountId: String): Boolean = settlements.containsKey(accountId)

    fun settle(accountId: String) {
        settlements[accountId] = Settlement()
        storage.setPending(accountId, true)
    }

    fun start(accountId: String): Read = Read(accountId, settlements[accountId])

    /**
     * Ends [read] once its [answer] is applied. A read that started before the last settled order, or was dropped, has
     * the account read again; a failed one that started after it leaves the next read to the usual refreshes, so that
     * an offline account is not read in a loop.
     */
    fun end(read: Read, answer: Answer): End {
        val settlement = read.settlement
        // The SDK drops only the stream of the account it watches, which a dropped read's may not have been
        if (answer != Answer.DROPPED) settlement?.isFreshReadAnswered = true
        val isSettled = answer == Answer.COMPLETE && settlement != null &&
            settlements.remove(read.accountId, settlement)
        if (isSettled) storage.setPending(read.accountId, false)
        val pending = settlements[read.accountId]
        return End(
            isSettled = isSettled,
            readsAgain = pending != null && (pending !== settlement || answer == Answer.DROPPED)
        )
    }

    fun forget(accountId: String) {
        if (settlements.remove(accountId) != null) storage.setPending(accountId, false)
    }

    fun clear() {
        settlements.clear()
        storage.clearPending()
    }
}
