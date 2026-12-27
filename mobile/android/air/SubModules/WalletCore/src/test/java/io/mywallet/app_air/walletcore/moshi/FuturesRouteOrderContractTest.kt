package io.mywallet.app_air.walletcore.moshi

import com.squareup.moshi.Types
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.moshi.api.ApiUpdate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FuturesRouteOrderContractTest {
    private val moshi = MoshiBuilder.build()

    @Test
    fun aRoutedOrderStartsWithTheSwapAsTheSdkSentItAndTheLeastTheReviewShowed() {
        val quote = readQuote(route(MINIMUM))
        val route = requireNotNull(quote.route)
        assertFalse(quote.hasUnreadableRoute)
        assertEquals("50", quote.displayPaymentAmount)
        // The review shows the price the order is sent with
        assertEquals("101", quote.routeOrderPrice)
        assertEquals("100", quote.copy(referencePrice = null).routeOrderPrice)
        assertEquals("0.2", route.gasReserve)
        assertEquals("0.05", route.networkFee("ton"))
        assertEquals("230", route.minimum?.notional)

        val start = ApiMethod.Perps.StartRouteOrder(
            "account",
            "enclave",
            route,
            quote.toRouteOrderRequest(route),
            moshi
        )
        val argsType = Types.newParameterizedType(List::class.java, Any::class.java)
        val args = requireNotNull(moshi.adapter<List<Any?>>(argsType).fromJson(start.arguments))
        assertEquals("futuresRouteOrderStart", start.name)
        assertEquals(listOf("account", "enclave"), args.take(2))
        assertEquals(moshi.adapter(Map::class.java).fromJson(SWAP), args[2])
        assertEquals(
            mapOf(
                "kind" to "open",
                "assetId" to "btc",
                "side" to "long",
                "leverage" to 5.0,
                "price" to "101",
                "minAmount" to "46",
                "orderSize" to "2.27",
                "slippage" to 0.05
            ),
            args[3]
        )
    }

    @Test
    fun aConfirmationGoesOnOnlyWithARenewedRouteOnTermsNoWorse() {
        val reviewed = readQuote(route(MINIMUM))
        val terms = requireNotNull(reviewed.route)
        val minimum = requireNotNull(terms.minimum)
        fun isKept(route: MApiPerpsQuoteRoute?) =
            reviewed.copy(route = route).keepsRouteTermsOf(reviewed)

        assertTrue(isKept(terms))
        assertTrue(isKept(terms.copy(amountIn = "50.0", minimum = minimum.copy("46.00"))))
        assertTrue(isKept(terms.copy(amountIn = "49.9", minimum = minimum.copy("46.1"))))
        assertFalse(isKept(terms.copy(amountIn = "50.000001")))
        assertFalse(isKept(terms.copy(minimum = minimum.copy("45.999999"))))
        assertFalse(isKept(terms.copy(tokenId = "ton-dust")))
        assertFalse(isKept(terms.copy(minimum = null)))
        assertFalse(isKept(null))

        val direct = reviewed.copy(route = null)
        assertFalse(reviewed.keepsRouteTermsOf(direct))
        assertFalse(direct.copy(hasUnreadableRoute = true).keepsRouteTermsOf(direct))
        assertFalse(reviewed.keepsRouteTermsOf(reviewed.copy(route = terms.copy(minimum = null))))
        assertTrue(direct.keepsRouteTermsOf(direct))
    }

    @Test
    fun aRouteThatDoesNotReadLeavesAQuoteThatDoesNotPassForADirectDeposit() {
        val broken = listOf(
            """{"tokenId":"ton-usdt"}""",
            """"later"""",
            route("""{"notional":"230"}"""),
            route("""{"depositAmount":["46"]}""")
        )
        for (route in broken) {
            val quote = readQuote(route)
            assertNull(route, quote.route)
            assertTrue(route, quote.hasUnreadableRoute)
        }
        assertFalse(readQuote("null").hasUnreadableRoute)
        val withoutMinimum = readQuote(route("null"))
        assertFalse(withoutMinimum.hasUnreadableRoute)
        val route = requireNotNull(withoutMinimum.route)
        assertNull(withoutMinimum.toRouteOrderRequest(route).minAmount)
        val open = withoutMinimum.copy(previousCollateral = "100", previousSize = "2")
        assertNull(open.toRouteOrderRequest(route).previousCollateral)
        assertNull(open.toRouteOrderRequest(route).previousSize)
        val increase = open.copy(kind = "increase").toRouteOrderRequest(route)
        assertEquals("100", increase.previousCollateral)
        assertEquals("2", increase.previousSize)
        val start = ApiMethod.Perps.StartRouteOrder("account", "enclave", route, increase, moshi)
        assertTrue(start.arguments.contains(""""previousSize":"2""""))
    }

    @Test
    fun aConfirmationStopsWhereTheLeastOfTheOrderOrThePositionGotSmaller() {
        val reviewed = readQuote(route(MINIMUM))
        val terms = requireNotNull(reviewed.route)
        val minimum = requireNotNull(terms.minimum)
        fun isKept(least: MApiPerpsQuoteRoute.Minimum, before: MApiPerpsQuote = reviewed) =
            before.copy(route = terms.copy(minimum = least)).keepsRouteTermsOf(before)

        assertTrue(isKept(minimum.copy(orderSize = "2.270", notional = "231", collateral = "46.1")))
        assertFalse(isKept(minimum.copy(orderSize = "2.26")))
        assertFalse(isKept(minimum.copy(orderSize = null)))
        assertFalse(isKept(minimum.copy(notional = "229.9")))
        assertFalse(isKept(minimum.copy(collateral = "45.9")))

        val bare = terms.copy(minimum = MApiPerpsQuoteRoute.Minimum("46"))
        assertTrue(isKept(minimum, before = reviewed.copy(route = bare)))
    }

    @Test
    fun anOrderPastItsSwapAsksForTheReadsOfItsDepositAndTradeAlone() {
        fun reads(vararg states: String) = MApiOperation(
            id = "route-1",
            kind = OPERATION_KIND_FUTURES_ROUTE_ORDER,
            accountId = "account",
            state = OPERATION_NEEDS_AUTHORIZATION,
            steps = listOf("swap", "deposit", "trade").zip(states.toList())
                .map { (id, state) -> MApiOperation.Step(id, state) }
        ).routeOrderSecretReads

        assertEquals(8, reads("pending", "pending", "pending"))
        assertEquals(5, reads("done", "pending", "pending"))
        assertEquals(8, reads())
    }

    @Test
    fun aRoutedOrderReadsAmongTheOtherOperationsBeforeItsAmountIsKnown() {
        val update = moshi.adapter(ApiUpdate::class.java).fromJson(
            """
            {"type":"updateOperations","accountId":"account","operations":[
              {"id":"route-1","kind":"futuresRouteOrder","accountId":"account","state":"running",
               "steps":[{"id":"swap","state":"running"},{"id":"deposit","state":"pending"},
                {"id":"trade","state":"pending"}],
               "route":{"from":{"tokenId":"ton-usdt","symbol":"USDT"},
                "to":{"tokenId":"ton:native","symbol":"GRAM"},
                "fromAmount":"50","toAmount":"20.2","toMinAmount":"19.8"},
               "order":{"kind":"open","assetId":"btc","side":"short","leverage":5,
                "result":{"orderId":7,"filledSize":"0.05","isPartialFill":true}}},
              {"id":"broken","kind":"futuresRouteOrder","accountId":"account","state":"running",
               "steps":[],"route":"later","order":7},
              {"id":"record","kind":"perpsOrder","accountId":"account","state":"running","steps":[],
               "order":{"kind":"open","assetId":"btc","side":"short","leverage":5,"amount":"48",
                "route":{"operationId":"route-1"}}}
            ]}
            """.trimIndent()
        ) as ApiUpdate.ApiUpdateOperations

        val (routed, broken, record) = update.operations
        val order = requireNotNull(routed.futuresRouteOrder)
        assertEquals("ton-usdt", order.route.from.tokenId)
        assertEquals(MApiPerpsSide.SHORT, order.order.side)
        assertNull(order.order.amount)
        assertEquals(
            MApiOperation.Order.Result(orderId = 7, isPartialFill = true, filledSize = "0.05"),
            order.order.result
        )
        assertNull(routed.order)
        assertNull(routed.routeOperationId)
        assertNull(broken.futuresRouteOrder)
        assertEquals("48", record.order?.amount)
        assertEquals("route-1", record.routeOperationId)
    }

    @Test
    fun aFreshSnapshotAsksForPositionsReadAnew() {
        fun arguments(isFresh: Boolean) =
            ApiMethod.Perps.GetSnapshot("account", "en", isFresh = isFresh, moshi = moshi).arguments
        assertTrue(arguments(isFresh = true).contains(""""positionSource":"fresh""""))
        assertFalse(arguments(isFresh = false).contains("positionSource"))
    }

    @Test
    fun onlyATokenNoDepositTakesGoesThroughARoute() {
        fun asset(sources: List<String>?) =
            MApiPerpsDepositAsset("a", "A", "A", 6, "ton", priceUsd = 2.0, sources = sources)
        assertTrue(asset(listOf("route")).isRoute)
        assertEquals(2.0, asset(listOf("route")).toSwapDepositDraft().priceUsd)
        for (sources in listOf(
            null,
            emptyList(),
            listOf("relay"),
            listOf("route", "nearIntents")
        )) {
            assertFalse(asset(sources).isRoute)
            assertNull(asset(sources).toSwapDepositDraft().priceUsd)
        }
    }

    private fun readQuote(route: String) = requireNotNull(
        moshi.adapter(MApiPerpsQuote::class.java).fromJson(
            """
            {"id":"q","accountId":"account","assetId":"btc","kind":"open","side":"long","leverage":5,
             "inputAmount":"48","collateral":"48","size":"2.4","notional":"240","markPrice":"100",
             "referencePrice":"101","slippage":0.05,"paymentAmount":"48","bridgeFee":"0",
             "funding":"relay","expiresAt":2,"createdAt":1,"route":$route}
            """.trimIndent()
        )
    )

    private fun route(minimum: String) =
        """{"tokenId":"ton-usdt","symbol":"USDT","decimals":6,"amountIn":"50","quote":$SWAP,"minimum":$minimum}"""

    private companion object {
        const val MINIMUM =
            """{"amountIn":"19.6","depositAmount":"46","orderSize":"2.27","notional":"230",
                "collateral":"46"}"""

        // With fields this version doesn't read, a null among them
        const val SWAP = """{"routeId":"r","expiresAt":1734567890123,"fromAmount":"50","toAmount":"20.2",
            "toMinAmount":"19.8","spendAmount":"20","spendMinAmount":"19.6","later":null,
            "networkFeeByChain":{"ton":"0.05"},"hops":[{"from":"ton-usdt","to":"ton:native"}]}"""
    }
}
