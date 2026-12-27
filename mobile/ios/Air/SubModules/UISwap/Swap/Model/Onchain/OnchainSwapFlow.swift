import WalletCore
import WalletContext

@MainActor struct OnchainSwapFlow: SwapFlow {
    private let estimateEngine: OnchainSwapEstimateEngine
    private let routeEstimateEngine: SwapRouteEstimateEngine
    private let presenter: OnchainSwapPresenter
    private let executor: OnchainSwapExecutor

    init(
        validator: OnchainSwapValidator,
        estimateEngine: OnchainSwapEstimateEngine = OnchainSwapEstimateEngine(),
        routeEstimateEngine: SwapRouteEstimateEngine = SwapRouteEstimateEngine(),
        executor: OnchainSwapExecutor = OnchainSwapExecutor()
    ) {
        self.estimateEngine = estimateEngine
        self.routeEstimateEngine = routeEstimateEngine
        self.presenter = OnchainSwapPresenter(validator: validator)
        self.executor = executor
    }

    var refreshesOnSlippageChange: Bool {
        true
    }

    func previousNetworkFee(state: SwapEstimateModel) -> MDouble? {
        state.dexEstimate?.networkFee
    }

    func priceImpactWarning(state: SwapEstimateModel) -> Double? {
        guard let impact = state.dexEstimate?.impact, impact > MAX_PRICE_IMPACT_VALUE else {
            return nil
        }
        return impact
    }

    func supports(swapType: SwapType) -> Bool {
        swapType.route == .dex
    }

    func detailsSection(swapType: SwapType) -> SwapDetailsSection {
        .dex
    }

    func estimate(
        _ input: SwapEstimateInput,
        changedFrom: SwapSide,
        swapType: SwapType,
        account: SwapAccountSnapshot
    ) async throws -> SwapEstimateUpdate {
        let result = try await loadEstimate(input, changedFrom: changedFrom, swapType: swapType, account: account)
        let amounts: SwapInputModel.Estimate?
        if let dex = result.dexEstimate {
            amounts = .init(changedFrom: result.changedFrom, fromAmount: dex.fromAmount, toAmount: dex.toAmount)
        } else if let cex = result.cexEstimate {
            amounts = .init(changedFrom: result.changedFrom, fromAmount: cex.fromAmount, toAmount: cex.toAmount)
        } else {
            amounts = nil
        }
        let backendMaxAmount = input.isMaxAmount ? amounts?.fromAmount.bigintAmount(decimals: input.selling.token.decimals) : nil
        return SwapEstimateUpdate(
            changedFrom: result.changedFrom,
            estimatedAmounts: amounts,
            backendMaxAmount: backendMaxAmount,
            stateUpdate: result
        )
    }

    /// The pair's own estimate, or a route of hops when no provider quotes the pair. A pair already quoted as a route has
    /// no quote of its own, so a refetch asks for the route alone, and for the pair again once the backend answers that no
    /// route serves it. A refetch that fails otherwise throws, which keeps the route on the form until the next one.
    private func loadEstimate(
        _ input: SwapEstimateInput,
        changedFrom: SwapSide,
        swapType: SwapType,
        account: SwapAccountSnapshot
    ) async throws -> SwapEstimateResult {
        // Why no route serves the pair, for a tester, shown with the pair's own refusal
        var routeDebugSummary: String?
        if input.isQuotedAsRoute {
            switch try await routeEstimateEngine.estimate(input, changedFrom: changedFrom, account: account) {
            case .result(let route): return route
            case .none(let debugSummary): routeDebugSummary = debugSummary
            }
        }
        let result = try await estimateEngine.estimate(input, changedFrom: changedFrom, swapType: swapType, account: account)
        guard result.estimateIssue == .invalidPair, !input.isQuotedAsRoute else {
            return result.addingRouteDebugSummary(routeDebugSummary)
        }
        switch try await routeEstimateEngine.estimate(input, changedFrom: changedFrom, account: account) {
        case .result(let route): return route
        case .none(let debugSummary): return result.addingRouteDebugSummary(debugSummary)
        }
    }

    func maxAmountContext(
        swapType: SwapType,
        sellingToken: ApiToken,
        nativeTokenInBalance: BigInt?,
        state: SwapEstimateModel
    ) -> SwapMaxAmountContext {
        let explainedFee = explainSwapFee(.init(
            swapType: .onChain,
            tokenIn: sellingToken,
            networkFee: state.dexEstimate?.networkFee,
            realNetworkFee: state.dexEstimate?.realNetworkFee,
            dieselStatus: state.dexEstimate?.dieselStatus,
            dieselFee: state.dexEstimate?.dieselFee,
            nativeTokenInBalance: nativeTokenInBalance
        ))
        return SwapMaxAmountContext(
            swapType: .onChain,
            fullNetworkFee: explainedFee.fullFee?.networkTerms
        )
    }

    func buttonState(context: SwapPresentationContext, state: SwapEstimateModel) -> SwapButtonState {
        presenter.buttonState(context: context, state: state)
    }

    func route(context: SwapPresentationContext, state: SwapEstimateModel) -> SwapRoute? {
        presenter.route(context: context, state: state)
    }

    func performSwap(context: SwapExecutionContext, state: SwapEstimateModel) async throws -> SwapExecutionResult {
        guard let swapMode = state.swapMode else {
            throw SdkError.unexpected(message: "Missing swap estimate mode")
        }
        return try await executor.performSwap(
            swapEstimate: state.dexEstimate,
            swapMode: swapMode,
            confirmation: context.confirmation,
            maxAmount: context.maxAmount,
            slippage: context.slippage,
            account: context.account,
            enclaveToken: context.enclaveToken
        )
    }
}
