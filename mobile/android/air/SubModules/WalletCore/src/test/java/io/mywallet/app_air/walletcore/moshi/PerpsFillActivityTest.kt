package io.mywallet.app_air.walletcore.moshi

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PerpsFillActivityTest {

    @Test
    fun `a trade shows what it traded from its notional or else its size times price`() {
        assertEquals(
            250.0,
            fill(eventKind = "opened", notional = "250", sz = "3", px = "100").tradeNotional,
            1e-9
        )
        // A venue fill has no notional of its own
        assertEquals(300.0, fill(dir = "Open Long", sz = "3", px = "100").tradeNotional, 1e-9)
        assertEquals(0.0, fill(dir = "Open Long", sz = "3").tradeNotional, 1e-9)
    }

    @Test
    fun `a trade invested only what it added to the margin after it`() {
        assertEquals(
            15.0,
            fill(
                eventKind = "increased",
                collateralBefore = "10",
                collateralAfter = "25"
            ).invested!!,
            1e-9
        )
        assertEquals(20.0, fill(eventKind = "opened", collateralAfter = "20").invested!!, 1e-9)
        assertNull(fill(eventKind = "opened", collateralBefore = "10").invested)
        // Only an open had no collateral before it, so the whole margin after an increase isn't what it added
        assertNull(fill(eventKind = "increased", collateralAfter = "120").invested)
        // A trade that took margin out invested nothing
        assertNull(
            fill(eventKind = "reduced", collateralBefore = "25", collateralAfter = "10").invested
        )
    }

    @Test
    fun `only a reduce, a close or a liquidation realizes a profit or loss`() {
        assertTrue(fill(eventKind = "reduced").realizesProfitLoss)
        assertTrue(fill(eventKind = "closed").realizesProfitLoss)
        assertTrue(fill(eventKind = "liquidated").realizesProfitLoss)
        assertFalse(fill(eventKind = "opened").realizesProfitLoss)
        assertFalse(fill(eventKind = "increased").realizesProfitLoss)
    }

    @Test
    fun `a venue fill realizes a profit or loss once it takes from the position`() {
        assertFalse(fill(dir = "Open Long", startPosition = "0", sz = "1").realizesProfitLoss)
        assertFalse(fill(dir = "Open Long", startPosition = "1", sz = "1").realizesProfitLoss)
        assertTrue(fill(dir = "Close Long", startPosition = "2", sz = "1").realizesProfitLoss)
        assertTrue(fill(dir = "Close Long", startPosition = "1", sz = "1").realizesProfitLoss)
        assertTrue(
            fill(
                dir = "Close Long",
                liquidation = MApiPerpsFillLiquidation("90")
            ).realizesProfitLoss
        )
    }

    @Test
    fun `the realized profit or loss is after fees where the journal tells it`() {
        assertEquals(
            -1.5,
            fill(eventKind = "closed", netPnl = "-1.5", closedPnl = "-1").realizedPnl!!,
            1e-9
        )
        assertEquals(-1.0, fill(eventKind = "closed", closedPnl = "-1").realizedPnl!!, 1e-9)
        assertNull(fill(eventKind = "reduced").realizedPnl)
    }

    private fun fill(
        eventKind: String? = null,
        dir: String? = null,
        sz: String? = null,
        px: String? = null,
        startPosition: String? = null,
        notional: String? = null,
        collateralBefore: String? = null,
        collateralAfter: String? = null,
        netPnl: String? = null,
        closedPnl: String? = null,
        liquidation: MApiPerpsFillLiquidation? = null
    ) = MApiPerpsFill(
        coin = "BTC",
        time = 1_000,
        px = px,
        sz = sz,
        dir = dir,
        startPosition = startPosition,
        closedPnl = closedPnl,
        collateralBefore = collateralBefore,
        collateralAfter = collateralAfter,
        eventKind = eventKind,
        netPnl = netPnl,
        notional = notional,
        liquidation = liquidation
    )
}
