import WalletCore

struct SwapEstimateResult: Sendable {
    let changedFrom: SwapSide
    let response: ApiSwapEstimateResponse?
    let estimateIssue: SwapIssue?
    /// The route of hops through native coins that `response` shows, for a pair no provider quotes
    let routeQuote: ApiSwapRouteQuote?
    /// Tester-only diagnostics of a route search: of the route shown or of the one that ended the search, or why no
    /// route serves a pair whose own refusal `response` shows
    let routeDebugSummary: String?

    init(
        changedFrom: SwapSide,
        response: ApiSwapEstimateResponse?,
        estimateIssue: SwapIssue?,
        routeQuote: ApiSwapRouteQuote? = nil,
        routeDebugSummary: String? = nil
    ) {
        self.changedFrom = changedFrom
        self.response = response
        self.estimateIssue = estimateIssue
        self.routeQuote = routeQuote
        self.routeDebugSummary = routeDebugSummary
    }

    init(changedFrom: SwapSide, response: ApiSwapEstimateResponse) {
        self.changedFrom = changedFrom
        self.response = response
        if case .error(let error) = response {
            estimateIssue = isSwapEstimateRateLimited(error) ? nil : swapEstimateIssue(from: error)
        } else {
            estimateIssue = nil
        }
        routeQuote = nil
        routeDebugSummary = nil
    }

    /// Tester-only diagnostics: the pair's own estimate's, then the route search's
    var debugSummary: String? {
        let summaries = [response?.debugSummary, routeDebugSummary].compactMap { $0 }
        return summaries.isEmpty ? nil : summaries.joined(separator: "\n\n")
    }

    /// The pair's refusal with why no route serves the pair either, for a tester; a quote keeps nothing of a route search
    func addingRouteDebugSummary(_ summary: String?) -> SwapEstimateResult {
        guard let summary, estimateIssue != nil else { return self }
        return SwapEstimateResult(
            changedFrom: changedFrom,
            response: response,
            estimateIssue: estimateIssue,
            routeQuote: routeQuote,
            routeDebugSummary: summary
        )
    }

    var isRateLimited: Bool {
        guard case .error(let error) = response else { return false }
        return isSwapEstimateRateLimited(error)
    }

    var dexEstimate: ApiSwapDexEstimateResponse? {
        guard case .dex(let estimate) = response else { return nil }
        return estimate
    }

    var cexEstimate: ApiSwapCexEstimateResponse? {
        guard case .cex(let estimate) = response else { return nil }
        return estimate
    }
}

struct SwapEstimateModel {
    private(set) var response: ApiSwapEstimateResponse?
    private(set) var estimateIssue: SwapIssue?
    private(set) var swapMode: ApiSwapMode?
    /// Set when `response` shows a route of hops, which a confirmation starts in place of the swap
    private(set) var routeQuote: ApiSwapRouteQuote?
    private var estimatedInput: SwapEstimateInput?

    init(_ result: SwapEstimateResult? = nil) {
        if let result {
            apply(result)
        }
    }

    func response(for input: SwapEstimateInput?) -> ApiSwapEstimateResponse? {
        guard estimatedInput?.matchesCurrent(input) == true else { return nil }
        return response
    }

    mutating func invalidateHint() {
        estimatedInput = nil
    }

    var dexEstimate: ApiSwapDexEstimateResponse? {
        guard case .dex(let estimate) = response else { return nil }
        return estimate
    }

    var cexEstimate: ApiSwapCexEstimateResponse? {
        guard case .cex(let estimate) = response else { return nil }
        return estimate
    }

    /// The exchange whose terms the user accepts: the one the swap goes through, or the first a route of hops takes,
    /// whichever venue the route's first hop is
    var exchangeEstimate: ApiSwapCexEstimateResponse? {
        routeQuote?.exchangeEstimate ?? cexEstimate
    }

    mutating func apply(_ result: SwapEstimateResult, input: SwapEstimateInput? = nil) {
        response = result.response
        estimateIssue = result.estimateIssue
        swapMode = result.response?.isQuote == true ? result.changedFrom.swapMode : nil
        routeQuote = result.routeQuote
        estimatedInput = input
    }

    mutating func clear() {
        response = nil
        estimateIssue = nil
        swapMode = nil
        routeQuote = nil
        estimatedInput = nil
    }
}
