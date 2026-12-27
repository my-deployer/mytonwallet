package io.mywallet.app_air.uifutures.viewControllers.futuresActivity

import io.mywallet.app_air.icons.R
import io.mywallet.app_air.uicomponents.commonViews.cells.activity.PerpsActivityRow
import io.mywallet.app_air.uicomponents.commonViews.cells.activity.PerpsActivityRow.Kind
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.ApiFuturesActivityOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsActivityDeposit
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFill
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.MApiTransaction
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PerpsActivityRowTest {
    @Test
    fun aSwapFundedOpeningUsesItsUsdcCreditAndNeverValuesTheOriginTokenAsDollars() {
        val pending = MApiTransaction.Perps(
            id = "open",
            timestamp = 1,
            status = "pending",
            tokenId = TONCOIN_TOKEN_ID,
            amount = "5",
            direction = "deposit",
            stage = "pending",
            source = "relay",
            operation = ApiFuturesActivityOperation(
                kind = "open",
                positionId = "position",
                assetId = "hyperliquid:hl:BTC",
                side = MApiPerpsSide.LONG
            )
        )
        assertNull(PerpsActivityRow.expectedInvested(pending, "account"))
        assertNull(PerpsActivityRow.transferUsd(pending))

        val credited = pending.copy(
            stage = "deposited",
            deposit = MApiPerpsActivityDeposit(grossAmount = "20.2", creditedAmount = "20")
        )
        assertEquals(20.0, PerpsActivityRow.expectedInvested(credited, "account")!!, 1e-9)
        val completed = credited.copy(status = "completed", stage = "executed")
        assertNull(PerpsActivityRow.expectedInvested(completed, "account"))
        assertEquals(20.0, PerpsActivityRow.transferUsd(completed)!!, 1e-9)

        val bridged = pending.copy(tokenId = PERPS_PAYMENT_TOKEN_ID, source = "bridge")
        assertEquals(5.0, PerpsActivityRow.expectedInvested(bridged, "account")!!, 1e-9)
    }

    @Test
    fun theTradesOfAShortPositionShowTheirChartFalling() {
        assertEquals(R.drawable.ic_act_perps_open_short, icon(Kind.OPEN, MApiPerpsSide.SHORT))
        assertEquals(R.drawable.ic_act_perps_close_short, icon(Kind.CLOSE, MApiPerpsSide.SHORT))
        assertEquals(R.drawable.ic_act_perps_open, icon(Kind.OPEN, MApiPerpsSide.LONG))
        val liquidation = icon(Kind.LIQUIDATION, MApiPerpsSide.SHORT)
        assertEquals(R.drawable.ic_act_perps_liquidation, liquidation)
    }

    @Test
    fun moneyIntoFuturesPointsUpAndMoneyOutOfThemDown() {
        assertEquals(R.drawable.ic_act_perps_withdrawal, icon(Kind.DEPOSIT))
        assertEquals(R.drawable.ic_act_perps_deposit, icon(Kind.WITHDRAWAL))
    }

    @Test
    fun aLossReadsInTheTextColorAsASentTransferAndAProfitInGreen() {
        assertEquals(WColor.PrimaryText, PerpsActivityRow.amountColor(close(netPnl = "-3.2")))
        assertEquals(WColor.Green, PerpsActivityRow.amountColor(close(netPnl = "3.2")))
    }

    private fun icon(kind: Kind, side: MApiPerpsSide? = null) = PerpsActivityRow.icon(kind, side)

    private fun close(netPnl: String) = MApiPerpsFill(
        activityId = "close",
        coin = "BTC",
        time = 1,
        eventKind = "closed",
        positionSide = MApiPerpsSide.LONG,
        netPnl = netPnl
    )
}
