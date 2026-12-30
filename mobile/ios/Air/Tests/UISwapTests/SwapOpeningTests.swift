import Dependencies
import Foundation
import Testing
@testable import UISwap
@testable import WalletCore
import WalletContext
import WalletResources

@Suite("Swap opening")
@MainActor
struct SwapOpeningTests {
    init() { _ = WalletResourcesBundle.bundle.load() }

    @Test
    func `the opening is reported once with the default pair, and not before the screen appears`() async throws {
        let probe = OpeningProbe()
        let model = makeModel(probe: probe)
        #expect(probe.requests.isEmpty)

        model.screenWillAppear()
        try await waitUntil { probe.hasPendingRequest }
        model.input.userSelectedToken(.MYCOIN, side: .buying)
        model.setStage(.confirming)
        model.setStage(.editing)
        model.screenWillAppear()
        probe.answer(.success(.init(isAvailable: true)))
        try await settle()

        #expect(probe.requests == [ApiSwapEstimateStartRequest(from: TONCOIN_TOKEN_ID, to: TON_USDT_TOKEN_ID)])
    }

    @Test
    func `an opening without a resolved pair is reported without it`() async throws {
        let probe = OpeningProbe()
        let model = makeModel(probe: probe, defaults: .init(tokenIn: nil, tokenOut: nil))

        model.screenWillAppear()
        try await waitUntil { probe.hasPendingRequest }
        probe.answer(.success(.init(isAvailable: nil)))

        #expect(probe.requests == [ApiSwapEstimateStartRequest(from: nil, to: nil)])
    }

    @Test
    func `a refused pair is unsupported before an amount is typed, until another token is selected`() async throws {
        let probe = OpeningProbe()
        let model = makeModel(probe: probe)
        let trade = TokenTradeModel(swap: model, direction: .sell, token: .TONCOIN, accountContext: model.input.$account)
        #expect(model.currentButtonState == .emptyAmount)
        #expect(!trade.showsContinue)

        model.screenWillAppear()
        try await waitUntil { probe.hasPendingRequest }
        probe.answer(.success(.init(isAvailable: false)))
        try await waitUntil { model.currentButtonState == .invalidPair }
        #expect(!model.currentButtonConfiguration.isEnabled)
        #expect(trade.actionTitle == SwapIssue.invalidPair.buttonTitle)
        #expect(trade.showsContinue)

        model.input.userSelectedToken(.MYCOIN, side: .buying)
        #expect(model.currentButtonState == .emptyAmount)
    }

    @Test
    func `a refusal of a pair that is no longer selected changes nothing`() async throws {
        let probe = OpeningProbe()
        let model = makeModel(probe: probe)

        model.screenWillAppear()
        try await waitUntil { probe.hasPendingRequest }
        model.input.userSelectedToken(.MYCOIN, side: .buying)
        probe.answer(.success(.init(isAvailable: false)))
        try await settle()

        #expect(model.currentButtonState == .emptyAmount)
    }

    @Test(arguments: [false, true])
    func `an estimate wins over the refusal in either order`(isRefusalFirst: Bool) async throws {
        let probe = OpeningProbe()
        let model = makeModel(probe: probe)
        defer { model.estimate.pause() }

        model.screenWillAppear()
        try await waitUntil { probe.hasPendingRequest }
        if isRefusalFirst {
            probe.answer(.success(.init(isAvailable: false)))
            try await waitUntil { model.currentButtonState == .invalidPair }
        }
        model.input.userEditedAmount(1_000_000_000, side: .selling)
        try await waitUntil { model.estimate.current != nil }
        if !isRefusalFirst {
            probe.answer(.success(.init(isAvailable: false)))
            try await settle()
        }

        #expect(model.currentButtonState == .blocked(.tooSmallAmount))
    }

    @Test
    func `a failed report and an unknown availability leave the form as it was`() async throws {
        let answers: [Result<ApiSwapEstimateStartResponse, any Error>] = [
            .failure(URLError(.timedOut)), .success(.init(isAvailable: nil)), .success(.init(isAvailable: true)),
        ]
        for answer in answers {
            let probe = OpeningProbe()
            let model = makeModel(probe: probe)

            model.screenWillAppear()
            try await waitUntil { probe.hasPendingRequest }
            probe.answer(answer)
            try await settle()

            #expect(model.currentButtonState == .emptyAmount)
            #expect(probe.requests.count == 1)
        }
    }
}

@MainActor private final class OpeningProbe {
    private(set) var requests: [ApiSwapEstimateStartRequest] = []
    private var continuation: CheckedContinuation<ApiSwapEstimateStartResponse, any Error>?
    var hasPendingRequest: Bool { continuation != nil }

    func start(_ request: ApiSwapEstimateStartRequest) async throws -> ApiSwapEstimateStartResponse {
        requests.append(request)
        return try await withCheckedThrowingContinuation { continuation = $0 }
    }

    func answer(_ result: Result<ApiSwapEstimateStartResponse, any Error>) {
        continuation?.resume(with: result)
        continuation = nil
    }
}

@MainActor private func makeModel(
    probe: OpeningProbe,
    defaults: ApiSwapDefaults = .init(tokenIn: .TONCOIN, tokenOut: .TON_USDT)
) -> SwapModel {
    let accountId = "swapopening\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))-mainnet"
    let balances = _BalancesStore.liveValue
    balances.for(accountId: accountId).replaceAll(byChain: [.ton: [TONCOIN_TOKEN_ID: 100_000_000_000]])
    return withDependencies {
        $0[_TokenStore.self] = TokenStore
        $0[_BalancesStore.self] = balances
    } operation: {
        SwapModel(
            delegate: Delegate.shared,
            defaults: defaults,
            defaultSellingAmount: nil,
            accountContext: AccountContext(source: .constant(MAccount(
                id: accountId, title: nil, type: .mnemonic, byChain: [.ton: .init(address: "ton-address")]
            ))),
            estimateLoader: { _, _ in
                SwapEstimateUpdate(
                    changedFrom: .selling,
                    estimatedAmounts: nil,
                    backendMaxAmount: nil,
                    stateUpdate: SwapEstimateResult(changedFrom: .selling, response: nil, estimateIssue: .tooSmallAmount)
                )
            },
            estimateStarter: { try await probe.start($0) }
        )
    }
}

@MainActor private func waitUntil(_ condition: () -> Bool) async throws {
    let deadline = ContinuousClock.now + .seconds(30)
    while !condition() {
        try #require(ContinuousClock.now < deadline)
        try await Task.sleep(for: .milliseconds(5))
    }
}

/// Lets the task that reads the answer run before a check that it changed nothing
@MainActor private func settle() async throws {
    try await Task.sleep(for: .milliseconds(100))
}

@MainActor private final class Delegate: SwapModelDelegate {
    static let shared = Delegate()
    func executeSwapCommand(_ command: SwapCommand) {}
}
