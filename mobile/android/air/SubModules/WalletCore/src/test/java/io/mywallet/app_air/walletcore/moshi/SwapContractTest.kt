package io.mywallet.app_air.walletcore.moshi

import com.squareup.moshi.Types
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.parseBridgeResult
import java.math.BigDecimal
import java.math.BigInteger
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SwapContractTest {
    private val moshi = MoshiBuilder.build()

    @Test
    fun cardReceiptKeepsSignedCostAndMillisecondTimestamps() {
        val method = ApiMethod.Swap.FetchCardSwapRoundTrips("0-mainnet", moshi)
        assertEquals("fetchCardSwapRoundTrips", method.name)
        assertEquals("""["0-mainnet"]""", method.arguments)
        val receipts = moshi.adapter<List<MApiSwapRoundTrip>>(method.type).fromJson(
            """
            [{
              "outboundActivityId": "1::backend-swap", "returnActivityId": "2::backend-swap",
              "startedAt": 1800000000000, "returnedAt": 1800086400000,
              "tokenId": "ethereum:native", "viaTokenId": "base:native", "spentAmount": "1",
              "viaAmount": "1.01", "returnedAmount": "1.000000000000000001", "costAmount": "-0.000000000000000001"
            }]
            """.trimIndent()
        )
        val receipt = requireNotNull(receipts).single()
        assertEquals("-0.000000000000000001", receipt.costAmount)
        assertEquals(1_800_086_400_000L, receipt.returnedAt)
    }

    @Test
    fun swapClockFollowsStatusInsteadOfLocalId() {
        val swap = MApiTransaction.Swap(
            id = "swap-id:local",
            externalMsgHashNorm = null,
            timestamp = 1,
            from = "solana-spyx",
            fromAmount = 0.001,
            to = "solana-usdt",
            toAmount = 0.77,
            status = ApiSwapStatus.PENDING
        )

        for (status in ApiSwapStatus.entries) {
            val expected =
                status == ApiSwapStatus.PENDING || status == ApiSwapStatus.PENDING_TRUSTED
            assertEquals(expected, swap.copy(status = status).isInProgress)
            assertEquals(
                expected,
                swap.copy(id = "swap-id:backend-swap", status = status).isInProgress
            )
        }

        val cex = ApiSwapCexTransaction(
            payinAddress = "payin",
            payoutAddress = "payout",
            status = MApiSwapCexTransactionStatus.EXCHANGING,
            transactionId = "provider-id"
        )
        val completed = swap.copy(status = ApiSwapStatus.COMPLETED, cex = cex)
        assertTrue(completed.isInProgress)
        assertFalse(
            completed.copy(
                cex = cex.copy(status = MApiSwapCexTransactionStatus.FINISHED)
            ).isInProgress
        )
    }

    @Test
    fun completedCexRefreshDefaultsMissingHashesToEmptyList() {
        val swapJson = """
            {
              "id": "swap-id:backend-swap", "kind": "swap", "timestamp": 1,
              "from": "litecoin:native", "to": "usdtbsc", "fromAmount": "1", "toAmount": "100",
              "status": "completed", "transactionIds": {},
              "cex": {
                "payinAddress": "payin", "payoutAddress": "payout",
                "status": "finished", "transactionId": "provider-id"
              }
            }
        """.trimIndent()
        val result = requireNotNull(
            moshi.adapter(MApiFetchSwapsResult::class.java).fromJson(
                """
                {
                  "nonExistentIds": [], "swaps": [$swapJson],
                  "patch": {
                    "accountId": "account", "upsert": [$swapJson],
                    "removeIds": [], "replacedIds": {}
                  }
                }
                """.trimIndent()
            )
        )
        val swap = result.swaps.single()
        assertEquals(ApiSwapStatus.COMPLETED, swap.status)
        assertEquals(MApiSwapCexTransactionStatus.FINISHED, swap.cex?.status)
        assertEquals(emptyList<String>(), swap.hashes)
        assertEquals(swap, requireNotNull(result.patch).upsert.single())
        assertEquals("swap-id", swap.getTxIdentifier())
        assertEquals(false, swap.isChanged(swap.copy(hashes = emptyList())))
    }

    @Test
    fun uniswapQuotePreservesRouterAndApprovalWithoutTonVenue() {
        val quote = requireNotNull(
            moshi.adapter(MApiSwapEstimateResponse::class.java).fromJson(
                """
                {
                  "route": "dex", "chain": "ethereum", "dexRouterLabel": "uniswap",
                  "from": "ethereum:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "to": "ethereum:native",
                  "fromAmount": "20", "toAmount": "0.01", "toMinAmount": "0.0099",
                  "slippage": 1, "impact": 0.1, "dieselStatus": "not-available",
                  "networkFee": "0.0001", "realNetworkFee": "0.0001",
                  "swapFee": "0", "swapFeePercent": 0, "ourFee": "0.00008", "ourFeePercent": 0.8,
                  "needsBatch": true, "other": []
                }
                """.trimIndent()
            )
        )
        assertEquals("uniswap", quote.dexRouterLabel)
        assertEquals(true, quote.needsBatch)
        assertNull(quote.dexLabel)
    }

    @Test
    fun aQuoteAboveTheMarketKeepsItsSideNextToTheSizeOfTheGap() {
        val quote = requireNotNull(
            moshi.adapter(MApiSwapEstimateResponse::class.java).fromJson(
                """
                {
                  "route": "dex", "chain": "ton", "dexRouterLabel": "dedust-router-v2",
                  "from": "ton:native", "to": "ton:EQfake",
                  "fromAmount": "0.222250015", "toAmount": "84383.004469", "toMinAmount": "80163.854245",
                  "slippage": 5, "impact": 35621738.45, "isRateAboveMarket": true,
                  "dieselStatus": "not-available", "networkFee": "0.205", "realNetworkFee": "0.03",
                  "swapFee": "0", "swapFeePercent": 0, "ourFee": "0.001944687", "ourFeePercent": 0.875,
                  "other": []
                }
                """.trimIndent()
            )
        )
        assertEquals(35621738.45, quote.impact, 0.0)
        assertEquals(true, quote.isRateAboveMarket)
    }

    @Test
    fun evmBuildPreservesBatchCallsAndTransactionWithoutTonTransfers() {
        val build = requireNotNull(
            moshi.adapter(MApiSwapBuildResponse::class.java).fromJson(
                """
                {
                  "id": "swap-id", "chain": "ethereum", "transaction": "uniswap-payload",
                  "calls": [{"to": "0x1111111111111111111111111111111111111111", "value": "0", "data": "0x1234"}],
                  "isBatchTx": true
                }
                """.trimIndent()
            )
        )
        assertEquals(MBlockchain.ethereum, build.chain)
        assertEquals("uniswap-payload", build.transaction)
        assertNull(build.transfers)
        assertEquals(
            listOf(MApiEvmSwapCall("0x1111111111111111111111111111111111111111", "0", "0x1234")),
            build.calls
        )
    }

    @Test
    fun evmBuildRequestReachesSubmitWithoutShiftingBatchArgument() {
        val build = requireNotNull(
            moshi.adapter(MApiSwapBuildResponse::class.java).fromJson(
                """
            {
              "id": "swap-id", "chain": "base",
              "transactionRequest": {
                "from": "0x1111111111111111111111111111111111111111",
                "to": "0x2222222222222222222222222222222222222222",
                "chainId": 8453, "data": "0x1234", "value": "30000000000000",
                "gasPrice": "9007199254740993", "gasLimit": "210000", "maxFeePerGas": "2",
                "maxPriorityFeePerGas": "1"
              }
            }
                """.trimIndent()
            )
        )
        assertNull(build.transaction)
        val request = requireNotNull(build.transactionRequest)

        val history = MApiSwapHistoryItem(
            id = "swap-id", timestamp = 1L, from = "base", fromAmount = BigDecimal("0.00003"),
            to = "base-0x833589fc", toAmount = BigDecimal("0.08"), networkFee = 0.0,
            swapFee = BigDecimal.ZERO, status = MApiSwapHistoryItemStatus.PENDING, isCanceled = null
        )
        val submit = ApiMethod.Swap.SwapSubmit(
            MBlockchain.base, "account", "enclave", null, history, false,
            build.transaction, build.calls, request, false, moshi
        )
        val argsType = Types.newParameterizedType(List::class.java, Any::class.java)
        val args = requireNotNull(moshi.adapter<List<Any?>>(argsType).fromJson(submit.arguments))
        assertNull(args[6])
        val encodedRequest = args[8] as Map<*, *>
        assertEquals("0x1234", encodedRequest["data"])
        assertEquals(8453.0, encodedRequest["chainId"])
        assertEquals("30000000000000", encodedRequest["value"])
        assertEquals("9007199254740993", encodedRequest["gasPrice"])
        assertEquals(false, args[9])

        val legacySubmit = ApiMethod.Swap.SwapSubmit(
            MBlockchain.base, "account", "enclave", null, history, false,
            "uniswap-payload", null, null, true, moshi
        )
        val legacyArgs = requireNotNull(
            moshi.adapter<List<Any?>>(argsType).fromJson(legacySubmit.arguments)
        )
        assertEquals("uniswap-payload", legacyArgs[6])
        assertNull(legacyArgs[8])
        assertEquals(true, legacyArgs[9])
    }

    @Test
    fun cexDepositSubmitNamesTheDieselFeeCapOnlyForAGaslessDeposit() {
        val options = MApiSubmitTransferOptions(
            accountId = "account",
            toAddress = "UQpayin",
            enclaveToken = "enclave",
            amount = BigInteger.valueOf(10_000_000),
            tokenAddress = "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs"
        )
        val argsType = Types.newParameterizedType(List::class.java, Any::class.java)

        fun args(dieselFeeCap: BigInteger?) = requireNotNull(
            moshi.adapter<List<Any?>>(argsType).fromJson(
                ApiMethod.Swap.SwapCexSubmit(
                    MBlockchain.ton,
                    options,
                    "cex-swap",
                    dieselFeeCap,
                    moshi
                ).arguments
            )
        )

        // The relayer may take up to 0.18 USDT
        val gaslessArgs = args(BigInteger.valueOf(180_000))
        assertEquals("ton", gaslessArgs[0])
        assertEquals("cex-swap", gaslessArgs[2])
        assertEquals("bigint:180000", gaslessArgs[3])
        // The SDK takes any fourth argument, `null` included, for a cap
        assertEquals(3, args(null).size)
    }

    @Test
    fun gaslessCexDepositCheckAsksAboutTheDepositUnderTheFeeTheQuoteShowed() {
        val method = ApiMethod.Swap.SwapCexCheckGaslessDeposit(
            MBlockchain.ton,
            MApiGaslessCexDepositOptions(
                accountId = "account",
                amount = BigInteger.valueOf(36_450_000),
                tokenAddress = "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs"
            ),
            // The quote showed a relayer fee of 0.18 USDT
            BigInteger.valueOf(180_000),
            moshi
        )
        val argsType = Types.newParameterizedType(List::class.java, Any::class.java)

        assertEquals("swapCexCheckGaslessDeposit", method.name)
        assertEquals(
            listOf(
                "ton",
                mapOf(
                    "accountId" to "account",
                    "amount" to "bigint:36450000",
                    "tokenAddress" to "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs"
                ),
                "bigint:180000"
            ),
            moshi.adapter<List<Any?>>(argsType).fromJson(method.arguments)
        )
    }

    @Test
    fun gaslessCexDepositEstimateReadsTheFeeCapTheSdkReserves() {
        val method = ApiMethod.Swap.SwapCexEstimateGaslessDeposit(
            MBlockchain.solana,
            MApiGaslessCexDepositOptions(
                accountId = "account",
                amount = BigInteger.valueOf(40_000_000),
                tokenAddress = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"
            ),
            moshi
        )
        val argsType = Types.newParameterizedType(List::class.java, Any::class.java)
        val args = requireNotNull(moshi.adapter<List<Any?>>(argsType).fromJson(method.arguments))

        assertEquals("swapCexEstimateGaslessDeposit", method.name)
        assertEquals("solana", args[0])
        assertEquals(
            mapOf(
                "accountId" to "account",
                "amount" to "bigint:40000000",
                "tokenAddress" to "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"
            ),
            args[1]
        )
        // 0.407945 USDT quoted, 0.489534 USDT reserved
        assertEquals(
            MApiGaslessCexDepositEstimate(
                status = MDieselStatus.AVAILABLE,
                amount = BigInteger.valueOf(407_945),
                feeCap = BigInteger.valueOf(489_534)
            ),
            parseBridgeResult<MApiGaslessCexDepositEstimate?>(
                method.name,
                """{"status":"available","amount":"bigint:407945","feeCap":"bigint:489534"}""",
                method.type,
                moshi
            )
        )
        // A relayer without a price leaves the deposit on the native fee
        assertNull(
            parseBridgeResult<MApiGaslessCexDepositEstimate?>(
                method.name,
                "undefined",
                method.type,
                moshi
            )
        )
    }

    @Test
    fun crossChainDexBuildForwardsRecipientAddress() {
        val request = MApiSwapBuildRequest(
            from = "base", to = "arbitrum", fromAddress = "0xsender",
            toAddress = "0xrecipient", historyAddress = "ton-history",
            fromAmount = BigDecimal("0.00003"), toAmount = BigDecimal("0.000029"),
            toMinAmount = BigDecimal("0.000028"), networkFee = "0.000001",
            swapFee = BigDecimal.ZERO, dexLabel = null, slippage = 1f,
            swapVersion = 3, ourFee = null, dieselFee = null,
            shouldTryDiesel = false, routes = null
        )
        val json = moshi.adapter(MApiSwapBuildRequest::class.java).toJson(request)
        val payload = requireNotNull(
            moshi.adapter(Map::class.java).fromJson(json)
        )

        assertEquals("0xrecipient", payload["toAddress"])
        assertEquals("ton-history", payload["historyAddress"])
    }

    @Test
    fun layerZeroBuildEchoesConfirmedQuoteStringsByteForByte() {
        val estimateRequest = MApiSwapEstimateRequest(
            from = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            to = "0xaf88d065e77c8cc2239327c5edb3a432268e5831", slippage = 0.3f,
            fromAmount = BigDecimal("100.5"), toAmount = null, fromAddress = "0xsender",
            toAddress = "0xrecipient", shouldTryDiesel = false, walletVersion = null,
            isFromAmountMax = false, toncoinBalance = null
        )
        val adapter = moshi.adapter(MApiSwapEstimateResponse::class.java)
        val estimateJson = """
            {
              "route": "dex", "chain": "base", "dexRouterLabel": "layerzero",
              "from": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
              "to": "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
              "fromAmount": "100.5", "toAmount": "100.39", "toMinAmount": "100.293751",
              "slippage": 0.3, "impact": 0, "dieselStatus": "not-available",
              "networkFee": "0.00130000", "realNetworkFee": "0.00129000",
              "swapFee": "0", "swapFeePercent": 0, "ourFee": "0.0804", "ourFeePercent": 0.08
            }
        """.trimIndent()

        fun buildPayload(estimate: MApiSwapEstimateResponse): Map<*, *> {
            val request = MApiSwapBuildRequest.fromEstimate(
                dex = estimate,
                from = "base:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
                to = "arbitrum:0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
                fromAddress = "0xsender",
                historyAddress = "ton-history",
                toAddress = "0xrecipient",
                slippage = estimateRequest.slippage!!,
                shouldTryDiesel = false,
                swapVersion = 3,
                swapMode = MApiSwapMode.EXACT_IN
            )
            val json = moshi.adapter(MApiSwapBuildRequest::class.java).toJson(request)
            return requireNotNull(moshi.adapter(Map::class.java).fromJson(json))
        }

        val estimate = requireNotNull(adapter.fromJson(estimateJson))
        val payload = buildPayload(estimate)
        assertEquals("0.00129000", payload["networkFee"])
        assertEquals("100.5", payload["fromAmount"])
        assertEquals("100.293751", payload["toMinAmount"])
        assertEquals("0.0804", payload["ourFee"])
        assertEquals("base:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payload["from"])
        assertEquals("layerzero", payload["dexRouterLabel"])
        assertEquals("exact_in", payload["swapMode"])
        val estimatePayload = requireNotNull(
            moshi.adapter(Map::class.java).fromJson(
                moshi.adapter(MApiSwapEstimateRequest::class.java).toJson(estimateRequest)
            )
        )
        assertEquals(estimatePayload["fromAmount"], payload["fromAmount"])
        assertEquals(0.0013, estimate.networkFeeValue, 0.0)
        assertEquals(0.00129, estimate.realNetworkFeeValue!!, 0.0)

        val withoutRealFee = requireNotNull(
            adapter.fromJson(estimateJson.replace(", \"realNetworkFee\": \"0.00129000\"", ""))
        )
        assertNull(withoutRealFee.realNetworkFee)
        assertEquals("0.00130000", buildPayload(withoutRealFee)["networkFee"])
    }

    @Test
    fun aBuildNamesTheChosenTokensRatherThanTheQuotedOnes() {
        val estimate = requireNotNull(
            moshi.adapter(MApiSwapEstimateResponse::class.java).fromJson(
                """
                    {
                      "route": "dex", "chain": "ethereum", "dexRouterLabel": "uniswap",
                      "from": "ethereum:0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599",
                      "to": "ethereum:0xdAC17F958D2ee523a2206206994597C13D831ec7",
                      "fromAmount": "10", "toAmount": "0.004", "toMinAmount": "0.0039",
                      "slippage": 1, "impact": 0, "dieselStatus": "not-available", "networkFee": "0.0001",
                      "swapFee": "0", "swapFeePercent": 0
                    }
                """.trimIndent()
            )
        )

        val request = MApiSwapBuildRequest.fromEstimate(
            dex = estimate,
            from = "ethereum:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
            to = "ethereum:native",
            fromAddress = "0xsender",
            historyAddress = "ton-history",
            toAddress = "0xsender",
            slippage = 1f,
            shouldTryDiesel = false,
            swapVersion = 3,
            swapMode = MApiSwapMode.EXACT_IN
        )

        assertEquals("ethereum:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", request.from)
        assertEquals("ethereum:native", request.to)
        assertEquals(BigDecimal("10"), request.fromAmount)
    }

    @Test
    fun aSwapRouteStartsWithTheQuoteAsTheSdkSentIt() {
        // A TON jetton to Solana's coin and on to a Solana token, the second hop through an exchange
        val quoteJson = """
            {
              "routeId": "route-1", "expiresAt": 1734567890123,
              "fromAmount": "100", "toAmount": "41.5", "toMinAmount": "40.2", "impact": 0.42,
              "networkFeeByChain": {"ton": "0.05", "solana": "0.000005"},
              "gasReserves": {"solana": "0.002"},
              "slippage": 1.5,
              "hops": [
                {
                  "from": "ton-eqdust", "to": "ton:native", "gasReserve": "0.1",
                  "estimate": {
                    "route": "dex", "dexRouterLabel": "dedust-router-v2", "from": "ton-eqdust", "to": "ton:native",
                    "fromAmount": "100", "toAmount": "2.5", "toMinAmount": "2.46", "networkFee": "0.05",
                    "realNetworkFee": "0.03", "swapFee": "0", "swapFeePercent": 0, "impact": 0.2,
                    "routes": [[{"dexLabel": "dedust", "poolAddress": "EQpool"}]]
                  }
                },
                {
                  "from": "ton:native", "to": "solana-gram",
                  "estimate": {
                    "route": "cex", "cexLabel": "near-intents", "providerName": "NEAR Intents",
                    "termsOfUseUrl": "https://terms", "fromAmount": "2.5", "toAmount": "41.5"
                  }
                }
              ]
            }
        """.trimIndent()
        val quote = requireNotNull(MApiSwapRouteQuote.parse(JSONObject(quoteJson), moshi))

        assertEquals(BigDecimal("40.2"), quote.value.toMinAmount)
        assertEquals(0.42, quote.value.impact, 0.0)
        assertNull(quote.value.isRateAboveMarket)
        assertEquals("0.03", quote.value.hops.first().estimate.realNetworkFee)
        // Two hops read the secret three times each, as two swaps would
        assertEquals(6, quote.secretReads)
        // The exchange of the second hop asks for its terms, though the first hop goes through a DEX
        assertEquals("NEAR Intents", quote.exchange?.providerName)
        assertEquals("https://terms", quote.exchange?.termsOfUseUrl)

        val start = ApiMethod.Swap.SwapRouteStart("account", "enclave", quote, moshi)
        val argsType = Types.newParameterizedType(List::class.java, Any::class.java)
        val args = requireNotNull(moshi.adapter<List<Any?>>(argsType).fromJson(start.arguments))
        assertEquals("swapRouteStart", start.name)
        assertEquals(listOf("account", "enclave"), args.take(2))
        // The SDK names the route by its ID and holds each hop to the quote the user confirmed, fields this version
        // doesn't read among them
        assertEquals(moshi.adapter(Map::class.java).fromJson(quoteJson), args[2])
    }

    @Test
    fun aSwapRouteShowsTheFeeOfItsFirstExchangeDepositAmongItsFeesByChainAndStartsAsQuoted() {
        // The backend counts the fees of DEX hops alone, here a later one on Solana
        val quoteJson = """
            {
              "routeId": "route-1", "fromAmount": "2.5", "toAmount": "41.5", "toMinAmount": "40.2", "impact": 0.42,
              "networkFeeByChain": {"solana": "0.000005"}, "slippage": 1.5,
              "hops": [{"from": "ton:native", "to": "solana:native", "estimate": {"route": "cex"}}]
            }
        """.trimIndent()
        val quote = requireNotNull(MApiSwapRouteQuote.parse(JSONObject(quoteJson), moshi))

        val priced = quote
            .withNetworkFee("ton", BigDecimal("0.0123"))
            .withNetworkFee("solana", BigDecimal("0.000001"))

        assertEquals(
            mapOf("solana" to "0.000006", "ton" to "0.0123"),
            priced.value.networkFeeByChain
        )
        assertEquals(quote.raw.toString(), priced.raw.toString())
    }

    @Test
    fun anExchangeDepositChargesItsFullFeeWithoutTheReserveThatStaysInTheWallet() {
        // Monad keeps 10 MON on a delegated account, and the transfer itself costs up to 0.0123 MON
        val fullFee = """"fullFee": {"precision": "exact", "terms": {"native": "bigint:10000000000000000000"},
            "nativeSum": "bigint:10000000000000000000"}"""
        val explainedFee =
            """"explainedFee": {"isGasless": false, "canTransferFullBalance": false, $fullFee}"""
        val adapter = moshi.adapter(MApiCheckTransactionDraftResult::class.java)
        val reserving = requireNotNull(
            adapter.fromJson("""{$explainedFee, "nativeReserve": "bigint:9987700000000000000"}""")
        )
        val plain = requireNotNull(adapter.fromJson("{$explainedFee}"))

        assertEquals(BigInteger("10000000000000000000"), reserving.fullNativeFee)
        assertEquals(BigInteger("12300000000000000"), reserving.chargedNativeFee)
        assertEquals(BigInteger("10000000000000000000"), plain.chargedNativeFee)
    }

    @Test
    fun aSwapRouteEstimateAsksForTheAmountSoldWithTheNativeBalancesThatPayLaterHops() {
        val method = ApiMethod.Swap.SwapRouteEstimate(
            "account",
            MApiSwapRouteEstimateRequest(
                from = "ton-eqdust",
                to = "solana-gram",
                fromAmount = "100.5",
                slippage = 1.5f,
                nativeBalances = mapOf("ton" to "3.2", "solana" to "0.01")
            ),
            moshi
        )
        val argsType = Types.newParameterizedType(List::class.java, Any::class.java)

        assertEquals("swapRouteEstimate", method.name)
        assertEquals(
            listOf(
                "account",
                mapOf(
                    "from" to "ton-eqdust",
                    "to" to "solana-gram",
                    "fromAmount" to "100.5",
                    "slippage" to 1.5,
                    "nativeBalances" to mapOf("ton" to "3.2", "solana" to "0.01")
                )
            ),
            moshi.adapter<List<Any?>>(argsType).fromJson(method.arguments)
        )
    }

    @Test
    fun aSwapEstimateStartOmitsAMissingTokenAndKeepsAnUnknownAvailabilityApartFromARefusal() {
        val method = ApiMethod.Swap.StartSwapEstimate(
            MApiSwapEstimateStartRequest(from = "ton:native", to = null),
            moshi
        )
        val answers = moshi.adapter(MApiSwapEstimateStartResponse::class.java)

        assertEquals("startSwapEstimate", method.name)
        assertEquals("[{\"from\":\"ton:native\"}]", method.arguments)
        assertNull(requireNotNull(answers.fromJson("{}")).isAvailable)
        assertEquals(false, requireNotNull(answers.fromJson("{\"isAvailable\":false}")).isAvailable)
    }

    @Test
    fun aSwapRouteOperationReadsItsRouteAndHopsAsTheyGo() {
        val operation = requireNotNull(
            moshi.adapter(MApiOperation::class.java).fromJson(
                """
                {
                  "id": "route-1", "kind": "swapRoute", "accountId": "account", "state": "running",
                  "steps": [{"id": "hop1", "state": "done"}, {"id": "hop2", "state": "running"}],
                  "route": {
                    "from": {"tokenId": "ton-eqdust", "symbol": "DUST"},
                    "to": {"tokenId": "solana-gram", "symbol": ""},
                    "fromAmount": "100", "toAmount": "41.5", "toMinAmount": "40.2"
                  },
                  "hops": [
                    {
                      "from": {"tokenId": "ton-eqdust", "symbol": "DUST"}, "to": {"tokenId": "ton:native", "symbol": "TON"},
                      "fromAmount": "100", "toAmount": "2.5", "route": "dex", "label": "dedust-router-v2"
                    },
                    {"from": {"tokenId": "ton:native", "symbol": "TON"}, "to": {"tokenId": "solana-gram", "symbol": ""}}
                  ]
                }
                """.trimIndent()
            )
        )
        val swapRoute = requireNotNull(operation.swapRoute)

        assertEquals("solana-gram", swapRoute.route.to.tokenId)
        assertNull(swapRoute.route.receivedAmount)
        assertEquals("2.5", swapRoute.hops[0].toAmount)
        assertEquals("dedust-router-v2", swapRoute.hops[0].label)
        // The hop under way has swapped nothing yet
        assertNull(swapRoute.hops[1].fromAmount)
        assertNull(swapRoute.hops[1].route)
    }
}
