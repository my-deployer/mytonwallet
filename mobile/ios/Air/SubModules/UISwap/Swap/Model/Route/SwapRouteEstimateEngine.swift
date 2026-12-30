import Foundation
import WalletCore
import WalletContext

private let log = Log("SwapRouteEstimateEngine")

/// What a route estimate gives the form
enum SwapRouteEstimate {
    /// A route, or a refusal the form shows in place of the pair's
    case result(SwapEstimateResult)
    /// Nothing in place of the pair's own refusal; `debugSummary`, for a tester, tells why no route serves the pair
    case none(debugSummary: String?)
}

/// Quotes a pair no provider quotes as a route of hops through native coins. The form then shows the whole route, with
/// the fees of its first hop, and a tester the backend's diagnostics of the search.
@MainActor struct SwapRouteEstimateEngine {
    var fetchRouteEstimate: (String, ApiSwapRouteEstimateRequest) async throws -> ApiSwapRouteEstimateResult = {
        try await Api.swapRouteEstimate(accountId: $0, request: $1)
    }
    /// Prices the deposit of a first hop through an exchange, as a swap through an exchange is priced
    var exchangeEngine = CrosschainSwapEstimateEngine()

    /// None where the pair keeps its own refusal: the swap can't take a route, or no route serves the pair. A rate limit is
    /// thrown, so the form keeps the quote it shows. While the form shows a route, so is anything that tells nothing of the
    /// route itself, as a failed call, unavailable routers, no quote for now, an unknown answer or a first hop through an
    /// exchange whose deposit could not be priced: only the backend's answer that no route serves the pair lets the pair be
    /// quoted on its own, and one such as too small an amount takes the route's place as the form's error.
    func estimate(
        _ input: SwapEstimateInput,
        changedFrom: SwapSide,
        account: SwapAccountSnapshot
    ) async throws -> SwapRouteEstimate {
        let selling = input.selling
        let buying = input.buying.token
        // A route is quoted by its input, and the most of a native coin depends on the first hop's fee
        guard changedFrom == .selling, !(input.isMaxAmount && selling.token.isNative), selling.amount > 0,
              selling.token.chain.isSupported, buying.chain.isSupported else { return .none(debugSummary: nil) }
        let request = ApiSwapRouteEstimateRequest(
            from: selling.token.tokenId,
            to: buying.tokenId,
            fromAmount: makeDecimalString(selling.amount, decimals: selling.token.decimals),
            slippage: input.slippage,
            nativeBalances: Dictionary(uniqueKeysWithValues: account.supportedChains.compactMap { chain in
                account.getNativeBalanceForEstimate(chain: chain).map { (chain.rawValue, $0) }
            })
        )
        let answer: ApiSwapRouteEstimateResult
        do {
            answer = try await SwapQuoteDiagnostics.step("route") { try await fetchRouteEstimate(account.id, request) }
        } catch {
            if Task.isCancelled { throw CancellationError() }
            log.error("swapRouteEstimate error \(error, .public)")
            // The first search for a route leaves the pair's own refusal
            if input.isQuotedAsRoute { throw error }
            return .none(debugSummary: nil)
        }
        try Task.checkCancellation()
        switch answer {
        case .error(let refusal, let debug):
            let error = SdkError.apiReturnedError(error: refusal, data: nil)
            if isSwapEstimateRateLimited(error) { throw error }
            let issue = swapEstimateIssue(from: error)
            if input.isQuotedAsRoute, isTransient(issue) { throw error }
            if issue == .invalidPair { return .none(debugSummary: debug?.summary) }
            return .result(SwapEstimateResult(
                changedFrom: changedFrom, response: nil, estimateIssue: issue, routeDebugSummary: debug?.summary
            ))
        case .quote(let quote):
            return .result(try await makeResult(quote, input: input, changedFrom: changedFrom, account: account))
        }
    }

    private func makeResult(
        _ quote: ApiSwapRouteQuote,
        input: SwapEstimateInput,
        changedFrom: SwapSide,
        account: SwapAccountSnapshot
    ) async throws -> SwapEstimateResult {
        switch quote.makeFormEstimate() {
        case .dex(let estimate):
            return SwapEstimateResult(
                changedFrom: changedFrom, response: .dex(estimate), estimateIssue: nil, routeQuote: quote,
                routeDebugSummary: quote.debug?.summary
            )
        case .cex(let estimate):
            do {
                let priced = try await exchangeEngine.enrich(
                    estimate: estimate,
                    selling: input.selling,
                    swapType: .crosschainInsideWallet,
                    isMaxAmount: input.isMaxAmount,
                    account: account,
                    networkFee: nil,
                    realNetworkFee: nil,
                    dieselStatus: .notAvailable
                )
                try Task.checkCancellation()
                // The confirmation shows the deposit's fee among the route's fees by chain
                let chain = input.selling.token.chain
                let routeQuote = priced.networkFee.map {
                    quote.addingNetworkFee(
                        $0, nativeReserve: priced.nativeReserve ?? 0, chain: chain.rawValue,
                        decimals: chain.nativeToken.decimals
                    )
                } ?? quote
                return SwapEstimateResult(
                    changedFrom: changedFrom, response: .cex(priced), estimateIssue: nil, routeQuote: routeQuote,
                    routeDebugSummary: quote.debug?.summary
                )
            } catch {
                if Task.isCancelled { throw CancellationError() }
                if input.isQuotedAsRoute { throw error }
                return SwapEstimateResult(
                    changedFrom: changedFrom, response: nil, estimateIssue: swapEstimateIssue(from: error),
                    routeDebugSummary: quote.debug?.summary
                )
            }
        case .error, nil:
            if input.isQuotedAsRoute { throw SdkError.unexpected(message: "The route's first hop came without its fee") }
            // An unpriced first hop may cost more gas than the wallet has, which would show only once the route runs
            return SwapEstimateResult(
                changedFrom: changedFrom, response: nil, estimateIssue: .unexpectedEstimateError,
                routeDebugSummary: quote.debug?.summary
            )
        }
    }

    /// Whether a refusal tells nothing of the route, as routers that are unavailable or no quote for now
    private func isTransient(_ issue: SwapIssue) -> Bool {
        switch issue {
        case .quoteUnavailable, .serviceUnavailable, .unexpectedEstimateError: true
        default: false
        }
    }

    private func makeDecimalString(_ amount: BigInt, decimals: Int) -> String {
        decimals == 0 ? amount.description : bigIntToDoubleString(amount, decimals: decimals)
    }
}
