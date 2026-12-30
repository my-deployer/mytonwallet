import Dependencies
import Foundation
import UIKit
import Testing
import UIComponents
@testable import UISwap
@testable import WalletCore
import WalletContext
import WalletResources

@Suite("Buy/Sell quote lifecycle")
@MainActor
struct TokenTradeQuoteLifecycleTests {
    init() { _ = WalletResourcesBundle.bundle.load() }

    @Test
    func tradeTitleFollowsTheNetworksAvailableForTheTicker() {
        let model = makeTrade(direction: .buy, probe: QuoteProbe())
        defer { model.swap.estimate.pause() }

        model.updateTradeSymbol(in: [.TON_USDT, .TON_USDT_TESTNET])
        #expect(model.actionTitle == L10n.buyToken(token: "USD₮"))

        var other = ApiToken.ETH_USDT_MAINNET
        other.symbol = " usdt "
        model.updateTradeSymbol(in: [.TON_USDT, other])
        #expect(model.actionTitle == L10n.buyToken(token: "USD₮ (TON)"))
    }

    @Test
    func nativeTokenOnMultipleChainsIncludesItsNetworkBeforeTheCatalogLoads() {
        let model = makeTrade(direction: .sell, probe: QuoteProbe(), paying: .ETH)
        defer { model.swap.estimate.pause() }

        model.updateTradeSymbol(in: nil)
        #expect(model.actionTitle == L10n.sellSymbol(symbol: "ETH (Ethereum)"))
    }

    @Test(arguments: [TokenTradeDirection.buy, .sell])
    func `below minimum Max stops the spinner and keeps the same exact in request`(
        direction: TokenTradeDirection
    ) async throws {
        let probe = QuoteProbe()
        let model = makeTrade(direction: direction, probe: probe)
        defer {
            model.swap.estimate.pause()
            probe.cancel()
        }
        let host = UIViewController()
        let tradeView = TokenTradeView(model: model, selectMethod: {}, continueAction: {})
        host.view = tradeView
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        tradeView.layoutIfNeeded()
        let maximumButton = try #require(button(in: tradeView, identifier: "token_trade_fraction_100"))
        let tapPoint = maximumButton.convert(CGPoint(x: maximumButton.bounds.midX, y: maximumButton.bounds.midY), to: tradeView)
        #expect(tradeView.hitTest(tapPoint, with: nil) === maximumButton)
        model.useFraction(100)
        // Do not synchronize manually: exercise the same observation path as a Max tap.
        try await waitUntil { probe.requests.count == 1 }
        let request = try #require(probe.requests.first)
        #expect(request.side == .selling)
        #expect(request.amount == .max(balance: 29_786_803))
        #expect(model.swap.input.buyingAmountInputDisabled)
        #expect(model.swap.input.sellingAmount == 29_786_803)
        #expect(model.buttonConfiguration.showLoading)
        try await waitUntil { continueButton(in: host.view)?.showLoading == true }

        let title = direction == .buy ? L10n.buyToken(token: "USD₮ (TON)") : L10n.sellSymbol(symbol: "USDT (Ethereum)")
        #expect(continueButton(in: host.view)?.accessibilityLabel == title)

        try await waitUntil { tradeView.amountField.inputText == model.input.text }
        let caret = try #require(tradeView.amountField.position(from: tradeView.amountField.beginningOfDocument, offset: 1))
        tradeView.amountField.selectedTextRange = tradeView.amountField.textRange(from: caret, to: caret)
        let response = try minimumResponse()
        probe.complete(SwapEstimateUpdate(
            changedFrom: .selling,
            estimatedAmounts: .init(changedFrom: .selling, fromAmount: response.fromAmount, toAmount: response.toAmount),
            backendMaxAmount: nil,
            stateUpdate: SwapEstimateResult(changedFrom: .selling, response: .cex(response))
        ))
        try await waitUntil { model.swap.estimate.current != nil }
        #expect(model.swap.estimate.current?.request == request)
        #expect(model.swap.estimate.request == request)
        #expect(model.swap.currentButtonState == .blocked(.minimumAmount(response.fromMin, .ETH_USDT_MAINNET)))
        #expect(!model.buttonConfiguration.showLoading)
        #expect(!model.canContinue)
        #expect(model.actionTitle == SwapIssue.minimumAmount(response.fromMin, .ETH_USDT_MAINNET).buttonTitle)
        try await waitUntil { continueButton(in: host.view)?.showLoading == false }
        let button = try #require(continueButton(in: host.view))
        #expect(!button.isEnabled)
        #expect(button.subviews.compactMap { $0 as? TokenTradeButtonTitleView }.first?.text == model.actionTitle)
        #expect(button.accessibilityLabel == model.actionTitle)

        // Compact sheets must keep the method row reachable as quote/layout updates arrive.
        tradeView.bounds.size.height = 480
        tradeView.setNeedsLayout()
        tradeView.layoutIfNeeded()
        let scroll = tradeView.scrollView
        let bottomOffset = max(0, scroll.contentSize.height - scroll.bounds.height)
        #expect(bottomOffset > 0)
        scroll.contentOffset.y = bottomOffset
        tradeView.setNeedsLayout()
        tradeView.layoutIfNeeded()
        #expect(abs(scroll.contentOffset.y - bottomOffset) < 0.01)
        #expect(tradeView.methodButton.frame.maxY <= scroll.bounds.maxY)
        let selection = try #require(tradeView.amountField.selectedTextRange)
        #expect(tradeView.amountField.offset(from: tradeView.amountField.beginningOfDocument, to: selection.start) == 1)

        // Applying a zero output and the Max amount must not create a feedback loop.
        try await Task.sleep(for: .milliseconds(350))
        #expect(probe.requests.count == 1)
        #expect(!model.buttonConfiguration.showLoading)

        // A refresh of this same request keeps the known minimum visible.
        model.swap.estimate.refresh()
        try await waitUntil { probe.requests.count == 2 }
        #expect(probe.requests.last == request)
        #expect(model.swap.estimate.isRefreshing)
        #expect(!model.buttonConfiguration.showLoading)
        #expect(!button.showLoading)
        #expect(button.subviews.compactMap { $0 as? TokenTradeButtonTitleView }.first?.text == model.actionTitle)
        #expect(button.accessibilityLabel == model.actionTitle)
    }

    @Test
    func `an amount typed before the payment token has a price is quoted once the price arrives`() async throws {
        let unpriced = ApiToken(tokenId: "ethereum:late-paying", name: "Paying", symbol: "PAY", decimals: 6, chain: .ethereum)
        let priced = ApiToken(tokenId: "ethereum:late-paying", name: "Paying", symbol: "PAY", decimals: 6, chain: .ethereum, priceUsd: 2)
        let bought = ApiToken(tokenId: "ton:late-bought", name: "Bought", symbol: "BUY", decimals: 9, chain: .ton, priceUsd: 1)
        let probe = QuoteProbe()
        let model = makeTrade(direction: .buy, probe: probe, paying: unpriced, bought: bought)
        defer {
            model.swap.estimate.pause()
            probe.cancel()
        }
        #expect(model.swap.input.buyingAmountInputDisabled)
        model.isTokenAmount = true
        var typed = TokenTradeAmountInput()
        typed.set(10_000_000_000, decimals: 9)
        model.userEditedInput(typed)
        try await Task.sleep(for: .milliseconds(600))
        #expect(probe.requests.isEmpty)

        // What `SwapVC` does when tokens change
        model.swap.input.sellingToken = priced
        model.updateAmountAwaitingPrices()
        model.swap.updateSwapType()

        // 10 tokens at $1 are worth 5 tokens at $2
        try await waitUntil { probe.requests.count == 1 }
        let request = try #require(probe.requests.first)
        #expect(request.side == .selling)
        #expect(request.amount == .exact(5_000_000))

        model.userEditedInput(TokenTradeAmountInput())
        #expect((model.swap.input.sellingAmount ?? 0) == 0)
    }

    @Test(arguments: [false, true])
    func `a currency amount typed before the prices buys what it is worth at the prices that arrive`(
        switchesPayment: Bool
    ) async throws {
        func token(_ id: String, _ chain: ApiChain, _ priceUsd: Double?) -> ApiToken {
            ApiToken(tokenId: id, name: id, symbol: "T", decimals: 6, chain: chain, priceUsd: priceUsd)
        }
        // The token store is shared by both runs
        let payingId = "ethereum:moved-paying-\(switchesPayment)", boughtId = "ton:moved-bought-\(switchesPayment)"
        let unpriced = token(payingId, .ethereum, nil)
        try #require(TokenStore.baseCurrency == .USD)
        let probe = QuoteProbe()
        let model = makeTrade(direction: .buy, probe: probe, paying: switchesPayment ? token("ethereum:first-paying", .ethereum, 1) : unpriced,
                              bought: token(boughtId, .ton, 1))
        defer {
            model.swap.estimate.pause()
            probe.cancel()
        }
        model.isTokenAmount = false
        var typed = TokenTradeAmountInput()
        typed.set(100 * powI64(10, model.inputDecimals), decimals: model.inputDecimals)
        model.userEditedInput(typed)
        if switchesPayment { model.selectToken(unpriced) }
        #expect(model.swap.input.buyingAmount == 100_000_000)

        let moved = [payingId: token(payingId, .ethereum, 1), boughtId: token(boughtId, .ton, 2)]
        let tokens = try JSONSerialization.jsonObject(with: JSONEncoder().encode(moved))
        TokenStore.walletCore(event: .updateTokens(["kind": "partial", "tokens": tokens]))
        defer {
            TokenStore.walletCore(event: .updateTokens([
                "kind": "partial", "tokens": [:], "removedTokenIds": [payingId, boughtId],
            ]))
        }
        try await waitUntil { TokenStore[boughtId]?.priceUsd == 2 && TokenStore[payingId]?.priceUsd == 1 }
        model.updateAmountAwaitingPrices()
        model.swap.updateSwapType()

        // $100 at $1 a token
        try await waitUntil { probe.requests.contains { $0.sellingTokenId == payingId } }
        #expect(probe.requests.last?.amount == .exact(100_000_000))
    }

    @Test
    func `a waiting currency amount follows the price of the bought token before the payment token has one`() async throws {
        let boughtId = "ton:waiting-bought"
        func bought(_ priceUsd: Double) -> ApiToken {
            ApiToken(tokenId: boughtId, name: "Bought", symbol: "BUY", decimals: 6, chain: .ton, priceUsd: priceUsd)
        }
        func paying(_ id: String, _ priceUsd: Double?) -> ApiToken {
            ApiToken(tokenId: id, name: "Paying", symbol: "PAY", decimals: 6, chain: .ethereum, priceUsd: priceUsd)
        }
        try #require(TokenStore.baseCurrency == .USD)
        let probe = QuoteProbe()
        let model = makeTrade(direction: .buy, probe: probe, paying: paying("ethereum:waiting-first", 1), bought: bought(1))
        defer {
            model.swap.estimate.pause()
            probe.cancel()
        }
        model.isTokenAmount = false
        var typed = TokenTradeAmountInput()
        typed.set(100 * powI64(10, model.inputDecimals), decimals: model.inputDecimals)
        model.userEditedInput(typed)
        model.selectToken(paying("ethereum:waiting-unpriced", nil))
        #expect(model.swap.input.buyingAmount == 100_000_000)

        let tokens = try JSONSerialization.jsonObject(with: JSONEncoder().encode([boughtId: bought(2)]))
        TokenStore.walletCore(event: .updateTokens(["kind": "partial", "tokens": tokens]))
        defer {
            TokenStore.walletCore(event: .updateTokens(["kind": "partial", "tokens": [:], "removedTokenIds": [boughtId]]))
        }
        try await waitUntil { TokenStore[boughtId]?.priceUsd == 2 }
        model.updateAmountAwaitingPrices()
        #expect(model.swap.input.buyingAmount == 50_000_000)
        #expect(model.input == typed)

        model.selectToken(paying("ethereum:waiting-last", 1))
        #expect(model.swap.input.sellingAmount == 100_000_000)
    }

    @Test
    func `a token amount shown in currency stays exact until the payment token has a price`() async throws {
        let unpriced = ApiToken(tokenId: "ethereum:exact-paying", name: "Paying", symbol: "PAY", decimals: 6, chain: .ethereum)
        let priced = ApiToken(tokenId: "ethereum:exact-paying", name: "Paying", symbol: "PAY", decimals: 6, chain: .ethereum, priceUsd: 1)
        let bought = ApiToken(tokenId: "ton:exact-bought", name: "Bought", symbol: "BUY", decimals: 6, chain: .ton, priceUsd: 1)
        try #require(TokenStore.baseCurrency == .USD)
        let probe = QuoteProbe()
        let model = makeTrade(direction: .buy, probe: probe, paying: unpriced, bought: bought)
        defer {
            model.swap.estimate.pause()
            probe.cancel()
        }
        model.isTokenAmount = true
        model.userEditedInput(TokenTradeAmountInput(text: "100.015625"))
        model.toggleUnit()
        let shown = model.input

        model.updateAmountAwaitingPrices()
        #expect(model.typedTokenAmount.amount == 100_015_625)

        model.swap.input.sellingToken = priced
        model.updateAmountAwaitingPrices()
        model.swap.updateSwapType()
        try await waitUntil { probe.requests.count == 1 }
        #expect(probe.requests.first?.amount == .exact(100_015_625))
        #expect(model.input == shown)
    }

    @Test
    func `an edit that keeps the amount keeps the buy amount of its quote`() async throws {
        let paying = ApiToken(tokenId: "ethereum:same-paying", name: "Paying", symbol: "PAY", decimals: 6, chain: .ethereum, priceUsd: 1)
        let bought = ApiToken(tokenId: "ton:same-bought", name: "Bought", symbol: "BUY", decimals: 9, chain: .ton, priceUsd: 1)
        let probe = QuoteProbe()
        let model = makeTrade(direction: .buy, probe: probe, paying: paying, bought: bought)
        defer {
            model.swap.estimate.pause()
            probe.cancel()
        }
        model.isTokenAmount = true
        model.userEditedInput(TokenTradeAmountInput(text: "100.015625"))
        try await waitUntil { probe.requests.count == 1 }
        #expect(probe.requests.first?.amount == .exact(100_015_625))
        model.swap.input.updateWithEstimate(.init(changedFrom: .selling, fromAmount: 100.015625, toAmount: 98))
        #expect(model.swap.input.buyingAmount == 98_000_000_000)

        model.userEditedInput(TokenTradeAmountInput(text: "100.0156250"))
        #expect(model.swap.input.sellingAmount == 100_015_625)
        #expect(model.swap.input.buyingAmount == 98_000_000_000)
    }
}

@MainActor private final class QuoteProbe {
    var requests: [SwapEstimateRequest] = []
    private var pending: CheckedContinuation<SwapEstimateUpdate, any Error>?

    func load(_ request: SwapEstimateRequest) async throws -> SwapEstimateUpdate {
        requests.append(request)
        return try await withCheckedThrowingContinuation { pending = $0 }
    }

    func complete(_ update: SwapEstimateUpdate) {
        pending?.resume(returning: update)
        pending = nil
    }

    func cancel() {
        pending?.resume(throwing: CancellationError())
        pending = nil
    }
}

@MainActor private func makeTrade(
    direction: TokenTradeDirection, probe: QuoteProbe, paying: ApiToken = .ETH_USDT_MAINNET, bought: ApiToken = .TON_USDT
) -> TokenTradeModel {
    let id = "trade-minimum-\(UUID().uuidString)-mainnet"
    let balances = _BalancesStore.liveValue
    balances.for(accountId: id).replaceAll(byChain: [.ethereum: [ETH_USDT_MAINNET_TOKEN_ID: 29_786_803]])
    return withDependencies {
        $0[_TokenStore.self] = TokenStore
        $0[_BalancesStore.self] = balances
    } operation: {
        let context = AccountContext(source: .constant(MAccount(
            id: id, title: nil, type: .mnemonic,
            byChain: [.ethereum: .init(address: "ethereum-address"), .ton: .init(address: "ton-address")]
        )))
        // Both assets have a deterministic USD price, so Max exercises the Buy conversion too.
        let swap = SwapModel(delegate: QuoteDelegate.shared,
                             defaults: .init(tokenIn: paying, tokenOut: bought),
                             defaultSellingAmount: nil, accountContext: context,
                             estimateLoader: { request, _ in try await probe.load(request) })
        return TokenTradeModel(swap: swap, direction: direction,
                               token: direction == .buy ? bought : paying,
                               accountContext: context)
    }
}

private func minimumResponse() throws -> ApiSwapCexEstimateResponse {
    try JSONDecoder().decode(ApiSwapCexEstimateResponse.self, from: JSONSerialization.data(withJSONObject: [
        "cexLabel": "changelly", "from": ETH_USDT_MAINNET_TOKEN_ID, "to": TON_USDT_TOKEN_ID,
        "fromAmount": "29.786803", "toAmount": "0", "fromMin": "30.03", "fromMax": "100000",
        "swapFee": "0"
    ]))
}

/// The timeout counts 10 ms samples rather than wall time: on a busy machine the estimate and this wait share a stalled
/// main actor, and the time neither of them runs is not the estimate's to spend. Ten times the timeout in wall time
/// still ends a wait whose samples keep stalling.
@MainActor private func waitUntil(_ condition: () -> Bool) async throws {
    let timeout = Duration.seconds(3), sampleInterval = Duration.milliseconds(10)
    var remainingSamples = Int((timeout / sampleInterval).rounded(.up))
    let deadline = ContinuousClock.now + timeout * 10
    while !condition() {
        try #require(remainingSamples > 0 && ContinuousClock.now < deadline)
        remainingSamples -= 1
        try await Task.sleep(for: sampleInterval)
    }
}

@MainActor private func button(in view: UIView, identifier: String) -> UIButton? {
    if let button = view as? UIButton, button.accessibilityIdentifier == identifier { return button }
    return view.subviews.lazy.compactMap { button(in: $0, identifier: identifier) }.first
}

@MainActor private func continueButton(in view: UIView) -> WButton? {
    if let button = view as? WButton, button.accessibilityIdentifier == "token_trade_continue" { return button }
    return view.subviews.lazy.compactMap { continueButton(in: $0) }.first
}

@MainActor private final class QuoteDelegate: SwapModelDelegate {
    static let shared = QuoteDelegate()
    func executeSwapCommand(_ command: SwapCommand) {}
}
