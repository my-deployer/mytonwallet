package io.mywallet.app_air.walletcore.moshi

import io.mywallet.app_air.walletcore.moshi.api.ApiUpdate
import org.junit.Assert.assertEquals
import org.junit.Test

class PerpsContractTest {
    private val moshi = MoshiBuilder.build()

    @Test
    fun streamedAccountAndPositionsDecodeFromOneSdkObject() {
        val update = moshi.adapter(ApiUpdate::class.java).fromJson(
            """
            {"type":"updatePerpsPositions","accountId":"a","streamExpiresAt":20010,
             "timestamp":10,"spendableUsdcByDex":{"":"30"},"positions":[
             {"id":"1","assetId":"btc","side":"long","size":"1","collateral":"1","equity":"1",
              "raw":{"coin":"BTC","leverage":{"type":"isolated","value":2},"marginUsed":"1",
              "positionValue":"1","returnOnEquity":"0","szi":"1","unrealizedPnl":"0"}}]}
            """.trimIndent()
        ) as ApiUpdate.ApiUpdatePerpsPositions

        assertEquals("a", update.accountId)
        assertEquals(20010L, update.streamExpiresAt)
        assertEquals("30", update.snapshot.spendableUsdcByDex?.get(""))
        assertEquals("btc", update.snapshot.openPositions.single().assetId)
    }

    @Test
    fun onlyAnExplicitSdkFlagAllowsOpeningOtherMarkets() {
        val adapter = moshi.adapter(MApiPerpsOperation::class.java)
        val saved = """
            {"id":"one","accountId":"a","assetId":"hyperliquid:hl:BTC","kind":"open",
             "state":"running","stage":"trade","createdAt":1,"depositTxHash":"0xdeposit"}
        """.trimIndent()
        val update = saved.dropLast(1) + ""","canOpenOtherMarkets":true}"""
        assertEquals(false, adapter.fromJson(saved)?.canOpenOtherMarkets)
        assertEquals(true, adapter.fromJson(update)?.canOpenOtherMarkets)
    }

    @Test
    fun onlyAnExplicitSdkFlagAllowsClosingOtherMarkets() {
        val adapter = moshi.adapter(MApiPerpsOperation::class.java)
        val saved = """
            {"id":"one","accountId":"a","assetId":"hyperliquid:hl:BTC","kind":"open",
             "state":"running","stage":"trade","createdAt":1,"activityId":"activity"}
        """.trimIndent()
        val update = saved.dropLast(1) + ""","canCloseOtherMarkets":true}"""
        assertEquals(false, adapter.fromJson(saved)?.canCloseOtherMarkets)
        assertEquals(true, adapter.fromJson(update)?.canCloseOtherMarkets)
    }

    @Test
    fun marginHistoryDecodesWithoutFillsOrLocalOrders() {
        val page = requireNotNull(
            moshi.adapter(MApiPerpsActivityHistory::class.java).fromJson(
                """
                {"fills":[],"hasActivity":true,"nextMarginTopUpCursor":"older","marginTopUps":[
                    {"activityId":"m1","assetId":"hyperliquid:hl:SOL","side":"short","leverage":2,
                     "marginAmount":"0.000001",
                     "collateralBefore":"10.632672","collateralAfter":"10.632673",
                     "timestamp":42,"status":"completed"},
                    {"activityId":"m2","kind":"marginRemoval","assetId":"hyperliquid:hl:SOL",
                     "side":"short","leverage":2,"marginAmount":"0.000001",
                     "timestamp":43,"status":"completed"}
                ]}
                """.trimIndent()
            )
        )
        assertEquals(true, page.hasMore)
        val entries = requireNotNull(page.marginTopUps)
        assertEquals(PERPS_QUOTE_MARGIN_REMOVAL, entries.last().kind)
        val entry = entries.first()
        assertEquals(PERPS_QUOTE_MARGIN, entry.kind)
        assertEquals("0.000001", entry.marginAmount)
        assertEquals(MApiPerpsSide.SHORT, entry.side)
        assertEquals("m1", entry.activityId)
    }

    @Test
    fun `market snapshot ignores the onboarding the backend still sends`() {
        val snapshot = requireNotNull(
            moshi.adapter(MApiPerpsMarketSnapshot::class.java).fromJson(
                """
                {"assets":[],"marketSections":[],"assetsFetchedAt":42,
                 "onboarding":{"stories":[{"id":"intro","url":5}]}}
                """.trimIndent()
            )
        )
        assertEquals(42L, snapshot.assetsFetchedAt)
        assertEquals(emptyList<MApiPerpsMarketSection>(), snapshot.marketSections)
    }

    @Test
    fun `order draft sends the side the SDK expects`() {
        val json = moshi.adapter(MApiPerpsDraftRequest::class.java).toJson(
            MApiPerpsDraftRequest(
                assetId = "hyperliquid:BTC",
                side = MApiPerpsSide.SHORT,
                amount = "10",
                unit = PERPS_UNIT_CURRENCY,
                leverage = 2,
                funding = PERPS_FUNDING_BALANCE,
                marginTopUp = true,
                marginTarget = true
            )
        )

        assert(json.contains("\"side\":\"short\"")) { json }
        assertEquals(true, json.contains("\"marginTarget\":true"))
    }

    @Test
    fun `position follows live marks across the SDK warning threshold`() {
        val position = moshi.adapter(MApiPerpsNativePosition::class.java).fromJson(
            """
            {"id":"1","assetId":"a","side":"short","size":"1","collateral":"1","equity":"1",
             "liquidationWarningPrice":"116","isNearLiquidation":false,
             "raw":{"coin":"BTC","leverage":{"type":"isolated","value":2},"marginUsed":"1",
             "positionValue":"1","returnOnEquity":"0","szi":"-1","unrealizedPnl":"0"}}
            """.trimIndent()
        )

        requireNotNull(position)
        assertEquals(MApiPerpsSide.SHORT, position.side)
        val warned = position.withLiveMark(MApiPerpsLiveContext("116"))
        assertEquals(true, warned.isNearLiquidation)
        assertEquals(
            false,
            warned.withLiveMark(MApiPerpsLiveContext("115.99999999999999999")).isNearLiquidation
        )
        assertEquals(
            false,
            position.withLiveMark(
                MApiPerpsLiveContext("117", isFallbackMark = true)
            ).isNearLiquidation
        )
        val long = position.copy(side = MApiPerpsSide.LONG, liquidationWarningPrice = "84")
        assertEquals(true, long.withLiveMark(MApiPerpsLiveContext("84")).isNearLiquidation)
    }

    @Test
    fun `equity at the prices of a day ago is exact for a fractional size`() {
        // 0.3 ETH worth $303 at a $1,010 mark hold $30.30 of equity, all of it gained since the $909 mark of a
        // day ago for the long and since the $1,111 one for the short: 30.30 - (303 - 0.3 x 909) = 0
        val adapter = moshi.adapter(MApiPerpsSnapshot::class.java)
        fun snapshot(side: String, szi: String) = requireNotNull(
            adapter.fromJson(
                """
                {"totalEquity":"30.3","positions":[
                 {"id":"1","assetId":"eth","side":"$side","size":"0.3","collateral":"0","equity":"30.3",
                  "raw":{"coin":"ETH","leverage":{"type":"cross","value":10},"marginUsed":"0",
                  "positionValue":"303","returnOnEquity":"0","szi":"$szi","unrealizedPnl":"30.3"}}]}
                """.trimIndent()
            )
        )

        assertEquals(0.0, snapshot("long", "0.3").totalEquityAtDayAgoPrices { "909" }, 0.0)
        assertEquals(0.0, snapshot("short", "-0.3").totalEquityAtDayAgoPrices { "1111" }, 0.0)
        assertEquals(30.3, snapshot("long", "0.3").totalEquityAtDayAgoPrices { null }, 0.0)
    }

    @Test
    fun `fill reads the partial liquidation mark the SDK sends`() {
        val adapter = moshi.adapter(MApiPerpsFill::class.java)
        val forced = adapter.fromJson(
            """{"coin":"BTC","time":1,"eventKind":"reduced","isPartialLiquidation":true}"""
        )
        val voluntary = adapter.fromJson("""{"coin":"BTC","time":1,"eventKind":"reduced"}""")

        assertEquals(true, forced?.isPartialLiquidation)
        assertEquals(MApiPerpsActivityType.REDUCED, forced?.activityType)
        assertEquals(null, voluntary?.isPartialLiquidation)
    }
}
