package io.mywallet.app_air.walletcore.moshi

import io.mywallet.app_air.walletcore.helpers.ActivityHelpers
import io.mywallet.app_air.walletcore.stores.selectConfirmedActivities
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PerpsDepositActivityTest {
    private val moshi = MoshiBuilder.build()

    @Test
    fun depositStillOnItsWayReadsAsInProgressAfterTheChainConfirmedItsTransfer() {
        val deposit = decodeDeposit(""""backendSwapId": "4242", "status": "pending",""")

        assertFalse(deposit.isPending())
        assertTrue(deposit.isPendingForUser())
        assertEquals(ApiTransactionStatus.PENDING_TRUSTED, deposit.statusForUser)
    }

    @Test
    fun creditedDepositReadsAsItsTransferDoes() {
        val deposit = decodeDeposit(""""backendSwapId": "4242", "status": "completed",""")

        assertFalse(deposit.isPendingForUser())
        assertEquals(ApiTransactionStatus.COMPLETED, deposit.statusForUser)
    }

    @Test
    fun pendingDepositIsPolledByTheSwapItNames() {
        val deposit = decodeDeposit(""""backendSwapId": "4242", "status": "pending",""")

        assertEquals(listOf("4242"), ActivityHelpers.polledBackendSwapIds(listOf(deposit)))
    }

    @Test
    fun standaloneDepositKeepsProviderStatusAcrossChainSnapshots() {
        val deposit = decodeDeposit(""""status": "pending",""")
        val transfer = deposit.copy(extra = null, confirmations = 12, type = null)
        val pending = selectConfirmedActivities(
            reconciliation = null,
            received = listOf(transfer),
            held = mapOf(deposit.id to deposit.copy(status = ApiTransactionStatus.PENDING))
        ).single()

        assertFalse(pending.isPending())
        assertTrue(ActivityHelpers.isPendingBalanceDeposit(pending))
        assertTrue(ActivityHelpers.polledBackendSwapIds(listOf(pending)).isEmpty())

        val refund = decodeDeposit(
            """"status": "refunded","""
        ).copy(status = ApiTransactionStatus.FAILED)
        val updated = ActivityHelpers.applyBalanceDepositOutcome(
            pending,
            refund
        ) as MApiTransaction.Transaction
        assertEquals(12, updated.confirmations)
        val reloaded = ActivityHelpers.selectActivityForCache(
            updated,
            transfer
        ) as MApiTransaction.Transaction
        assertFalse(ActivityHelpers.isPendingBalanceDeposit(reloaded))
        assertEquals(ApiTransactionStatus.FAILED, reloaded.statusForUser)
        assertEquals(null, ActivityHelpers.applyBalanceDepositOutcome(null, refund))
    }

    @Test
    fun legacyDepositWithoutStatusEndsWithItsTransfer() {
        val deposit = decodeDeposit("")

        assertEquals("a16d2003", deposit.extra?.perpsDeposit?.swapId)
        assertFalse(deposit.isPendingForUser())
        assertEquals(emptyList<String>(), ActivityHelpers.polledBackendSwapIds(listOf(deposit)))
    }

    @Test
    fun swapKeptForDepositBelongsOnlyToTheTokenThatPaysForIt() {
        val json = """
            {
              "id": "4242::backend-swap", "kind": "swap", "timestamp": 1, "shouldHide": true,
              "from": "ethereum:native", "to": "hypercore:0x6d1e7cde53ba9467b783cb7c530ce054",
              "fromAmount": "0.0138", "toAmount": "20", "status": "pendingTrusted",
              "transactionIds": {}, "perpsDeposit": {"activityId": "journal-activity"}
            }
        """.trimIndent()
        val swap = moshi.adapter(MApiTransaction::class.java).fromJson(json) as MApiTransaction.Swap

        assertTrue(swap.isPerpsDeposit)
        assertEquals(listOf("ethereum:native"), ActivityHelpers.getActivityTokenIds(swap))
    }

    private fun decodeDeposit(swapFields: String): MApiTransaction.Transaction {
        val json = """
            {
              "id": "0xdeposit", "kind": "transaction", "timestamp": 1, "type": "perps_deposit",
              "amount": "-13800000000000000", "fromAddress": "from", "toAddress": "0xDepositAddress",
              "fee": "0", "tokenId": "ethereum:native", "isIncoming": false,
              "externalMsgHashNorm": null, "normalizedAddress": "0xdepositaddress",
              "status": "completed",
              "extra": {
                "perpsDeposit": {
                  $swapFields
                  "swapId": "a16d2003", "depositAddress": "0xDepositAddress"
                }
              }
            }
        """.trimIndent()
        val adapter = moshi.adapter(MApiTransaction::class.java)
        return adapter.fromJson(json) as MApiTransaction.Transaction
    }
}
