import Foundation
import Testing
@testable import UISwap
@testable import WalletCore
import WalletContext

private let ACCOUNT_ID = "route-account"
private let DUST = ApiToken(tokenId: "ton:dust", name: "DUST", symbol: "DUST", decimals: 9, chain: .ton)

@Suite("Swap routes")
@MainActor
struct SwapRouteEstimateTests {
    @Test
    func `a pair no provider quotes shows its route with the fees of its first hop`() async throws {
        let flow = makeFlow(
            fetchEstimate: { _, _ in try decode(ApiSwapEstimateResponse.self, ["error": "Pair not found"]) },
            fetchRouteEstimate: { accountId, request in
                #expect(accountId == ACCOUNT_ID)
                #expect(request.from == DUST.tokenId)
                #expect(request.to == ApiChain.ethereum.nativeToken.tokenId)
                #expect(request.fromAmount == "100.000000000")
                #expect(request.slippage == 5)
                // Only the chains whose native balance the wallet knows
                #expect(request.nativeBalances == ["ton": "3.500000000"])
                return try decode(ApiSwapRouteEstimateResult.self, makeQuotePayload())
            }
        )

        let update = try await flow.estimate(makeInput(), changedFrom: .selling, swapType: .onChain, account: makeAccount())

        #expect(update.hasQuote)
        #expect(update.estimatedAmounts?.toAmount == 0.02)
        let result = try #require(update.stateUpdate)
        #expect(result.routeQuote != nil)
        #expect(result.estimateIssue == nil)
        let estimate = try #require(result.dexEstimate)
        #expect(estimate.toAmount == 0.02)
        #expect(estimate.toMinAmount == 0.019)
        #expect(estimate.impact == 1.5)
        #expect(estimate.networkFee == 0.12)
        #expect(estimate.realNetworkFee == 0.08)
        #expect(estimate.ourFee == 0)
        #expect(estimate.dieselStatus == .notAvailable)
        // The user accepts the terms of the exchange a later hop goes through
        var state = SwapEstimateModel()
        state.apply(result)
        #expect(state.exchangeEstimate?.resolvedProviderName == "Changelly")
    }

    @Test
    func `a pair no route serves keeps its own refusal`() async throws {
        let flow = makeFlow(
            fetchEstimate: { _, _ in
                try decode(ApiSwapEstimateResponse.self, [
                    "error": "Pair not found", "hint": ["type": "intermediate", "token": SOLANA_TOKEN_ID],
                ])
            },
            fetchRouteEstimate: { _, _ in try decode(ApiSwapRouteEstimateResult.self, ["error": "Pair not found"]) }
        )

        let update = try await flow.estimate(makeInput(), changedFrom: .selling, swapType: .onChain, account: makeAccount())

        #expect(!update.hasQuote)
        let result = try #require(update.stateUpdate)
        #expect(result.estimateIssue == .invalidPair)
        #expect(result.routeQuote == nil)
        #expect(result.response?.hint?.type == "intermediate")
    }

    @Test
    func `a tester sees the route search's diagnostics with the route it quoted`() async throws {
        let payload = makeQuotePayload().merging(["debug": ["summary": "Route DUST → TON → ETH: 0.02 ETH, min 0.019 ETH"]]) { $1 }
        let flow = makeFlow(
            fetchEstimate: { _, _ in try decode(ApiSwapEstimateResponse.self, ["error": "Pair not found"]) },
            fetchRouteEstimate: { _, _ in try decode(ApiSwapRouteEstimateResult.self, payload) }
        )

        let update = try await flow.estimate(makeInput(), changedFrom: .selling, swapType: .onChain, account: makeAccount())

        #expect(update.stateUpdate?.debugSummary == "Route DUST → TON → ETH: 0.02 ETH, min 0.019 ETH")
    }

    @Test
    func `a tester sees why no route serves the pair after the pair's own diagnostics`() async throws {
        let flow = makeFlow(
            fetchEstimate: { _, _ in
                try decode(ApiSwapEstimateResponse.self, ["error": "Pair not found", "debug": ["summary": "From: lifi"]])
            },
            fetchRouteEstimate: { _, _ in
                try decode(ApiSwapRouteEstimateResult.self, [
                    "error": "Pair not found", "debug": ["summary": "No route: Pair not found"],
                ])
            }
        )

        let update = try await flow.estimate(makeInput(), changedFrom: .selling, swapType: .onChain, account: makeAccount())

        #expect(update.stateUpdate?.estimateIssue == .invalidPair)
        #expect(update.stateUpdate?.debugSummary == "From: lifi\n\nNo route: Pair not found")
    }

    @Test
    func `a pair quoted as a route asks for the route alone`() async throws {
        let flow = makeFlow(
            fetchEstimate: { _, _ in
                Issue.record("A pair quoted as a route has no quote of its own to ask for")
                return try decode(ApiSwapEstimateResponse.self, ["error": "Pair not found"])
            },
            fetchRouteEstimate: { _, _ in try decode(ApiSwapRouteEstimateResult.self, makeQuotePayload()) }
        )

        let update = try await flow.estimate(makeInput(isQuotedAsRoute: true), changedFrom: .selling, swapType: .onChain,
                                             account: makeAccount())

        #expect(update.stateUpdate?.routeQuote != nil)
    }

    @Test
    func `a route refetch that fails keeps the route on the form`() async throws {
        let flow = makeFlow(
            fetchEstimate: { _, _ in
                Issue.record("A route the SDK could not ask for again is not replaced by the pair's own quote")
                return try decode(ApiSwapEstimateResponse.self, ["error": "Pair not found"])
            },
            fetchRouteEstimate: { _, _ in throw URLError(.timedOut) }
        )

        await #expect(throws: URLError.self) {
            try await flow.estimate(makeInput(isQuotedAsRoute: true), changedFrom: .selling, swapType: .onChain,
                                    account: makeAccount())
        }
    }

    @Test(arguments: ["No swap quote available", "Swap routers are unavailable", "An answer the app does not know"])
    func `a route refetch whose answer tells nothing of the route keeps the route on the form`(refusal: String) async throws {
        let flow = makeFlow(
            fetchEstimate: { _, _ in
                Issue.record("An answer that tells nothing of the route does not let the pair be quoted on its own")
                return try decode(ApiSwapEstimateResponse.self, ["error": "Pair not found"])
            },
            fetchRouteEstimate: { _, _ in try decode(ApiSwapRouteEstimateResult.self, ["error": refusal]) }
        )

        await #expect(throws: SdkError.self) {
            try await flow.estimate(makeInput(isQuotedAsRoute: true), changedFrom: .selling, swapType: .onChain,
                                    account: makeAccount())
        }
    }

    @Test(arguments: ["Too small amount", "Insufficient liquidity"])
    func `a route refetch refused for its amount shows the refusal in the route's place`(refusal: String) async throws {
        let flow = makeFlow(
            fetchEstimate: { _, _ in
                Issue.record("A refusal of the route's amount does not let the pair be quoted on its own")
                return try decode(ApiSwapEstimateResponse.self, ["error": "Pair not found"])
            },
            fetchRouteEstimate: { _, _ in try decode(ApiSwapRouteEstimateResult.self, ["error": refusal]) }
        )

        let update = try await flow.estimate(makeInput(isQuotedAsRoute: true), changedFrom: .selling, swapType: .onChain,
                                             account: makeAccount())

        let result = try #require(update.stateUpdate)
        let issue: SwapIssue = refusal == "Too small amount" ? .tooSmallAmount : .insufficientLiquidity
        #expect(result.routeQuote == nil)
        #expect(result.estimateIssue == issue)
    }

    @Test
    func `a route refetch whose exchange deposit cannot be priced keeps the route on the form`() async throws {
        let flow = makeFlow(
            fetchEstimate: { _, _ in try decode(ApiSwapEstimateResponse.self, ["error": "Pair not found"]) },
            fetchRouteEstimate: { _, _ in try decode(ApiSwapRouteEstimateResult.self, makeExchangeFirstQuotePayload()) },
            fetchTransactionDraft: { _, _ in throw URLError(.timedOut) }
        )

        await #expect(throws: URLError.self) {
            try await flow.estimate(makeInput(isQuotedAsRoute: true), changedFrom: .selling, swapType: .onChain,
                                    account: makeAccount())
        }
        // The first search has no route to keep, and tells why it can't offer one
        let update = try await flow.estimate(makeInput(), changedFrom: .selling, swapType: .onChain, account: makeAccount())
        #expect(update.stateUpdate?.estimateIssue == .unexpectedEstimateError)
        #expect(update.stateUpdate?.routeQuote == nil)
    }

    @Test
    func `a route through an exchange first shows the deposit's fee among its fees by chain`() async throws {
        let flow = makeFlow(
            fetchEstimate: { _, _ in try decode(ApiSwapEstimateResponse.self, ["error": "Pair not found"]) },
            fetchRouteEstimate: { _, _ in try decode(ApiSwapRouteEstimateResult.self, makeExchangeFirstQuotePayload()) },
            fetchTransactionDraft: { _, _ in
                try JSONDecoder().decode(ApiCheckTransactionDraftResult.self, from: Data("""
                {
                  "explainedFee": {
                    "isGasless": false,
                    "canTransferFullBalance": true,
                    "fullFee": {"precision": "exact", "terms": {"native": "15000000"}, "nativeSum": "15000000"}
                  }
                }
                """.utf8))
            }
        )

        let update = try await flow.estimate(makeInput(), changedFrom: .selling, swapType: .onChain, account: makeAccount())

        let quote = try #require(update.stateUpdate?.routeQuote)
        // The backend's fees by chain hold the later DEX hop's alone
        #expect(quote.networkFeeByChain == ["ethereum": MDouble("0.0002")!, "ton": MDouble("0.015")!])
    }

    @Test
    func `the reserve a deposit leaves in the wallet is not among the route's fees by chain`() async throws {
        let monad = ApiChain.monad.nativeToken
        let flow = makeFlow(
            fetchEstimate: { _, _ in try decode(ApiSwapEstimateResponse.self, ["error": "Pair not found"]) },
            fetchRouteEstimate: { _, _ in
                try decode(ApiSwapRouteEstimateResult.self, makeExchangeFirstQuotePayload(selling: monad))
            },
            // Monad keeps 10 MON on a delegated account, and the transfer itself costs up to 0.0123 MON
            fetchTransactionDraft: { _, _ in
                try JSONDecoder().decode(ApiCheckTransactionDraftResult.self, from: Data("""
                {
                  "explainedFee": {
                    "isGasless": false,
                    "canTransferFullBalance": false,
                    "fullFee": {
                      "precision": "exact",
                      "terms": {"native": "10000000000000000000"},
                      "nativeSum": "10000000000000000000"
                    }
                  },
                  "nativeReserve": "9987700000000000000"
                }
                """.utf8))
            }
        )
        let account = SwapAccountSnapshot(account: MAccount(
            id: ACCOUNT_ID, title: nil, type: .mnemonic,
            byChain: [.monad: AccountChain(address: "eth-address"), .ethereum: AccountChain(address: "eth-address")]
        ), balances: [monad.tokenId: 110 * powI64(10, 18)])

        let update = try await flow.estimate(
            makeInput(selling: TokenAmount(100 * powI64(10, 18), monad)),
            changedFrom: .selling, swapType: .onChain, account: account
        )

        let result = try #require(update.stateUpdate)
        #expect(result.routeQuote?.networkFeeByChain == ["ethereum": MDouble("0.0002")!, "monad": MDouble("0.0123")!])
        // The wallet still has to hold the reserve
        #expect(result.cexEstimate?.networkFee == 10)
        #expect(result.cexEstimate?.isEnoughNative == true)
    }

    @Test
    func `a route refetch the backend refuses quotes the pair on its own`() async throws {
        let flow = makeFlow(
            fetchEstimate: { _, _ in
                try decode(ApiSwapEstimateResponse.self, [
                    "error": "Pair not found", "hint": ["type": "intermediate", "token": SOLANA_TOKEN_ID],
                ])
            },
            fetchRouteEstimate: { _, _ in try decode(ApiSwapRouteEstimateResult.self, ["error": "Pair not found"]) }
        )

        let update = try await flow.estimate(makeInput(isQuotedAsRoute: true), changedFrom: .selling, swapType: .onChain,
                                             account: makeAccount())

        let result = try #require(update.stateUpdate)
        #expect(result.routeQuote == nil)
        // The hint comes with the pair's own refusal alone
        #expect(result.response?.hint?.type == "intermediate")
    }

    @Test
    func `the first route search that fails keeps the pair's own refusal`() async throws {
        let flow = makeFlow(
            fetchEstimate: { _, _ in
                try decode(ApiSwapEstimateResponse.self, [
                    "error": "Pair not found", "hint": ["type": "intermediate", "token": SOLANA_TOKEN_ID],
                ])
            },
            fetchRouteEstimate: { _, _ in throw URLError(.timedOut) }
        )

        let update = try await flow.estimate(makeInput(), changedFrom: .selling, swapType: .onChain, account: makeAccount())

        let result = try #require(update.stateUpdate)
        #expect(result.estimateIssue == .invalidPair)
        #expect(result.routeQuote == nil)
        #expect(result.response?.hint?.type == "intermediate")
    }

    @Test
    func `a route is the quote of its own pair alone`() throws {
        guard case .quote(let quote) = try decode(ApiSwapRouteEstimateResult.self, makeQuotePayload()) else {
            Issue.record("The route was not read as a quote")
            return
        }

        #expect(quote.connects(DUST.tokenId, to: ApiChain.ethereum.nativeToken.tokenId))
        // A form whose pair changed refetches no route of the old pair
        #expect(!quote.connects(DUST.tokenId, to: TONCOIN_TOKEN_ID))
        #expect(!quote.connects(TONCOIN_TOKEN_ID, to: ApiChain.ethereum.nativeToken.tokenId))
    }

    @Test
    func `the quote goes back to the SDK as it came`() throws {
        let payload = makeQuotePayload()
        guard case .quote(let quote) = try decode(ApiSwapRouteEstimateResult.self, payload) else {
            Issue.record("The route was not read as a quote")
            return
        }

        let sent = try JSONSerialization.jsonObject(with: JSONEncoder().encode(quote)) as? [String: Any]

        #expect(sent.map { NSDictionary(dictionary: $0) } == NSDictionary(dictionary: payload))
    }
}

@MainActor private func makeFlow(
    fetchEstimate: @escaping (String, ApiSwapEstimateRequest) async throws -> ApiSwapEstimateResponse,
    fetchRouteEstimate: @escaping (String, ApiSwapRouteEstimateRequest) async throws -> ApiSwapRouteEstimateResult,
    fetchTransactionDraft: ((ApiChain, ApiCheckTransactionDraftOptions) async throws -> ApiCheckTransactionDraftResult)? = nil
) -> OnchainSwapFlow {
    var exchangeEngine = CrosschainSwapEstimateEngine()
    if let fetchTransactionDraft {
        exchangeEngine.fetchTransactionDraft = fetchTransactionDraft
    }
    return OnchainSwapFlow(
        validator: OnchainSwapValidator(),
        estimateEngine: OnchainSwapEstimateEngine(fetchEstimate: fetchEstimate),
        routeEstimateEngine: SwapRouteEstimateEngine(fetchRouteEstimate: fetchRouteEstimate, exchangeEngine: exchangeEngine)
    )
}

private func makeInput(
    selling: TokenAmount = TokenAmount(100_000_000_000, DUST),
    isQuotedAsRoute: Bool = false
) -> SwapEstimateInput {
    SwapEstimateInput(
        accountId: ACCOUNT_ID,
        selling: selling,
        buying: TokenAmount(0, ApiChain.ethereum.nativeToken),
        inputSource: .selling,
        isMaxAmount: false,
        maxAmount: nil,
        slippage: 5,
        isQuotedAsRoute: isQuotedAsRoute
    )
}

private func makeAccount() -> SwapAccountSnapshot {
    SwapAccountSnapshot(account: MAccount(
        id: ACCOUNT_ID, title: nil, type: .mnemonic,
        byChain: [.ton: AccountChain(address: "ton-address"), .ethereum: AccountChain(address: "eth-address")]
    ), balances: [DUST.tokenId: 1_000_000_000_000, TONCOIN_TOKEN_ID: 3_500_000_000])
}

/// DUST to TON on DeDust, then TON to ETH through Changelly, as the SDK answers it. The backend answers each hop's quote as
/// its own estimate, without the fields the SDK adds to a pair's, such as `ourFee`, and with the diesel status it keeps.
private func makeQuotePayload() -> [String: Any] {
    [
        "routeId": "route-1",
        "expiresAt": 1_900_000_000_000,
        "fromAmount": "100",
        "toAmount": "0.02",
        "toMinAmount": "0.019",
        "impact": 1.5,
        "slippage": 5,
        "networkFeeByChain": ["ton": "0.12"],
        "gasReserves": ["ton": "0.3"],
        "hops": [
            [
                "from": DUST.tokenId,
                "to": TONCOIN_TOKEN_ID,
                "gasReserve": "0.3",
                "estimate": [
                    "route": "dex", "quoteId": "q-1", "from": "dust", "to": "TON", "fromAmount": "100", "toAmount": "20",
                    "toMinAmount": "19", "impact": 1.5, "dexRouterLabel": "dedust-router-v2", "dieselStatus": "not-requested",
                    "networkFee": "0.12", "realNetworkFee": "0.08", "swapFee": "0.1", "swapFeePercent": 0.5,
                ] as [String: Any],
            ],
            [
                "from": TONCOIN_TOKEN_ID,
                "to": ApiChain.ethereum.nativeToken.tokenId,
                "estimate": [
                    "route": "cex", "quoteId": "q-2", "cexLabel": "changelly", "from": "TON", "to": "ETH", "fromAmount": "19.7",
                    "toAmount": "0.02", "swapFee": "0", "fromMin": "5", "fromMax": "10000",
                ] as [String: Any],
            ],
        ] as [[String: Any]],
    ]
}

/// The sold token to TON through Changelly, then TON to ETH on a DEX, as the SDK answers a route whose first hop goes
/// through an exchange, which the app prices as it prices a deposit to one
private func makeExchangeFirstQuotePayload(selling token: ApiToken = DUST) -> [String: Any] {
    [
        "routeId": "route-2",
        "expiresAt": 1_900_000_000_000,
        "fromAmount": "100",
        "toAmount": "0.02",
        "toMinAmount": "0.019",
        "impact": 1.5,
        "slippage": 5,
        "networkFeeByChain": ["ethereum": "0.0002"],
        "gasReserves": ["ethereum": "0.0002"],
        "hops": [
            [
                "from": token.tokenId,
                "to": TONCOIN_TOKEN_ID,
                "estimate": [
                    "route": "cex", "cexLabel": "changelly", "fromAmount": "100", "toAmount": "20", "swapFee": "0",
                    "fromMin": "5", "fromMax": "10000",
                ] as [String: Any],
            ],
            [
                "from": TONCOIN_TOKEN_ID,
                "to": ApiChain.ethereum.nativeToken.tokenId,
                "estimate": ["route": "dex", "fromAmount": "20", "toAmount": "0.02", "dexRouterLabel": "uniswap"] as [String: Any],
            ],
        ] as [[String: Any]],
    ]
}

private func decode<T: Decodable>(_ type: T.Type, _ payload: [String: Any]) throws -> T {
    try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: payload))
}
