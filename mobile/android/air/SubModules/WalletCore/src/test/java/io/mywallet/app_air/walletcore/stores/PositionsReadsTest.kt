package io.mywallet.app_air.walletcore.stores

import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_RUNNING
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PositionsReadsTest {
    /** The app's cache on disk, which outlives a relaunch. */
    private class Disk : PositionsReads.Storage {
        val accountIds = mutableSetOf<String>()

        override fun readPendingAccountIds(): Set<String> = accountIds.toSet()

        override fun setPending(accountId: String, isPending: Boolean) {
            if (isPending) accountIds += accountId else accountIds -= accountId
        }

        override fun clearPending() = accountIds.clear()

        /** The orders saved for recovery, which a relaunch follows. */
        val operations = mutableMapOf<String, MApiPerpsOperation>()

        /** Whether a relaunch right after a settled order left the disk found its account pending. */
        val isPendingAfterOrderLeft = mutableListOf<Boolean>()

        fun orders(reads: PositionsReads) = object : OrderRuns.Storage {
            override fun settlePositions(accountId: String) = reads.settle(accountId)

            override fun saveOperation(operation: MApiPerpsOperation) {
                if (operation.isUnresolved) {
                    operations[operation.id] = operation
                } else {
                    operations.remove(operation.id)
                    isPendingAfterOrderLeft +=
                        PositionsReads(this@Disk).isPending(operation.accountId)
                }
            }
        }
    }

    @Test
    fun aReadThatStartedBeforeASettlementHasTheAccountReadAgainFresh() {
        val reads = PositionsReads(Disk())
        // One book of this read is still loading when the close settles
        val before = reads.start("a")
        reads.settle("a")
        assertFalse(before.isFresh)
        assertTrue(reads.isPending("a"))
        assertFalse(reads.isPending("b"))

        assertEquals(
            PositionsReads.End(isSettled = false, readsAgain = true),
            reads.end(before, PositionsReads.Answer.COMPLETE)
        )
        assertTrue(reads.isPending("a"))

        val after = reads.start("a")
        assertTrue(after.isFresh)
        assertEquals(
            PositionsReads.End(isSettled = true, readsAgain = false),
            reads.end(after, PositionsReads.Answer.COMPLETE)
        )
        assertFalse(reads.isPending("a"))
        assertFalse(reads.start("a").isFresh)
    }

    @Test
    fun aReadDroppedAfterASettlementHasTheAccountReadAgain() {
        val reads = PositionsReads(Disk())
        reads.settle("a")
        // The settled order's account stops being the active one while its read is in flight

        assertEquals(
            PositionsReads.End(isSettled = false, readsAgain = true),
            reads.end(reads.start("a"), PositionsReads.Answer.DROPPED)
        )
        assertTrue(reads.isPending("a"))
        assertTrue(reads.start("a").isFresh)
    }

    @Test
    fun aFailedReadAfterASettlementKeepsTheTotalPendingWithoutReadingAgainAtOnce() {
        val reads = PositionsReads(Disk())
        reads.settle("a")

        assertEquals(
            PositionsReads.End(isSettled = false, readsAgain = false),
            reads.end(reads.start("a"), PositionsReads.Answer.INCOMPLETE)
        )
        assertTrue(reads.isPending("a"))

        // A fresh retry would drop the account stream, which can answer while one market keeps failing
        val retry = reads.start("a")
        assertFalse(retry.isFresh)
        assertEquals(
            PositionsReads.End(isSettled = true, readsAgain = false),
            reads.end(retry, PositionsReads.Answer.COMPLETE)
        )
        assertFalse(reads.isPending("a"))
    }

    @Test
    fun anOrderThatSettlesDuringARetryHasTheAccountReadAgainFresh() {
        val reads = PositionsReads(Disk())
        reads.settle("a")
        reads.end(reads.start("a"), PositionsReads.Answer.INCOMPLETE)
        val retry = reads.start("a")
        reads.settle("a")

        assertEquals(
            PositionsReads.End(isSettled = false, readsAgain = true),
            reads.end(retry, PositionsReads.Answer.COMPLETE)
        )
        assertTrue(reads.isPending("a"))
        assertTrue(reads.start("a").isFresh)
    }

    @Test
    fun aSettlementOutlivesARelaunchUntilACompleteRead() {
        val disk = Disk()
        // The close settles, and the app closes before a read finds the position gone
        PositionsReads(disk).settle("a")

        // The cached positions are still those from before the close, and the proceeds are in the wallet
        val relaunched = PositionsReads(disk)
        assertTrue(relaunched.isPending("a"))
        val failed = relaunched.start("a")
        assertTrue(failed.isFresh)
        relaunched.end(failed, PositionsReads.Answer.INCOMPLETE)
        assertTrue(PositionsReads(disk).isPending("a"))

        assertEquals(
            PositionsReads.End(isSettled = true, readsAgain = false),
            relaunched.end(relaunched.start("a"), PositionsReads.Answer.COMPLETE)
        )
        assertFalse(relaunched.isPending("a"))
        assertFalse(PositionsReads(disk).isPending("a"))
    }

    @Test
    fun aRemovedAccountLeavesNoSettlementForAWalletThatReusesItsId() {
        val disk = Disk()
        val reads = PositionsReads(disk)
        reads.settle("a")

        reads.forget("a")

        assertFalse(reads.isPending("a"))
        assertFalse(PositionsReads(disk).isPending("a"))
    }

    @Test
    fun aCloseThatFillsBeforeItsWithdrawalLeavesThePositionsPendingAfterARelaunch() {
        val disk = Disk()
        val runs = OrderRuns(disk.orders(PositionsReads(disk)))
        val run = runs.start(close(PERPS_OPERATION_RUNNING))
        val filled = close(PERPS_OPERATION_COMPLETED)

        // The SDK reports the filled close, then waits for the withdrawal of its proceeds, during which the app closes
        assertTrue(runs.receive(filled))

        // The relaunch has no order to follow, and the positions cached before the close wait for a fresh read
        assertTrue(disk.operations.isEmpty())
        assertEquals(listOf(true), disk.isPendingAfterOrderLeft)
        assertTrue(PositionsReads(disk).isPending("a"))
        assertEquals(filled, runs.outcome("close"))
        assertTrue(runs.finish(run, filled))
    }

    private fun close(state: String) = MApiPerpsOperation(
        id = "close",
        accountId = "a",
        assetId = "hyperliquid:hl:ETH",
        kind = PERPS_QUOTE_CLOSE,
        state = state,
        stage = if (state == PERPS_OPERATION_RUNNING) "trade" else "finished",
        createdAt = 1_000
    )
}
