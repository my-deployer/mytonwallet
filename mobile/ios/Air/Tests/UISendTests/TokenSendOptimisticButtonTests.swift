import Dependencies
import Foundation
import Testing
import UIComponents
@testable import UISend
import WalletContext
@testable import WalletCore
import WalletResources

@Suite("Send optimistic button")
@MainActor
struct TokenSendOptimisticButtonTests {
    init() { _ = WalletResourcesBundle.bundle.load() }

    @Test
    func `a server error refreshing the fee keeps Max below the balance when the fee is paid on top`() async throws {
        let feeProbe = DraftProbe()
        let harness = try Harness(gasless: false, initialAddress: nil, feeProbe: feeProbe)
        let model = harness.model
        defer { model.feeQuote.pause() }

        try await waitUntil { feeProbe.hasPendingLoad }
        try feeProbe.finish(makeDraft())
        try await waitUntil { model.maximumAmount == 499_950_000_000 }
        model.selectAll()
        let previousFee = try #require(model.showingFee)
        #expect(model.amount == 499_950_000_000)

        model.refreshWalletState()
        try await waitUntil { feeProbe.hasPendingLoad }
        try feeProbe.finish(JSONDecoder().decode(
            ApiCheckTransactionDraftResult.self, from: Data(#"{"error":"ServerError"}"#.utf8)
        ))
        try await waitUntil { !model.feeQuote.isRefreshing }
        #expect(model.amount == 499_950_000_000)
        #expect(model.showingFee == previousFee)
    }

    @Test(arguments: [false, true])
    func `a failed refresh needs a fresh draft before confirmation`(isTransportFailure: Bool) async throws {
        let harness = try Harness(gasless: false)
        let model = harness.model
        defer { model.draft.pause() }
        try await harness.publishDraft()
        let previousFee = try #require(model.showingFee)
        #expect(model.primaryAction == .continueToReview)

        model.refreshWalletState()
        try await waitUntil { harness.probe.hasPendingLoad }
        #expect(model.primaryAction == .validating)
        #expect(throws: (any Error).self) { try model.makeConfirmedSend() }

        if isTransportFailure {
            try harness.probe.fail()
        } else {
            try harness.probe.finish(makeDraft(error: "ServerError"))
        }
        try await waitUntil { model.draft.failure != nil }
        #expect(model.showingFee == previousFee)
        #expect(model.primaryAction == .retryDraft)
        #expect(throws: (any Error).self) { try model.makeConfirmedSend() }

        model.retryDraft()
        try await waitUntil { harness.probe.hasPendingLoad }
        #expect(model.primaryAction == .validating)
        #expect(throws: (any Error).self) { try model.makeConfirmedSend() }
        try await harness.publishDraft()
        #expect(model.primaryAction == .continueToReview)
        #expect(throws: Never.self) { try model.makeConfirmedSend() }
    }

    @Test
    func `undoing an edit while another amount is pending cannot restore a failed draft`() async throws {
        let harness = try Harness(gasless: false)
        let model = harness.model
        defer { model.draft.pause() }
        try await harness.publishDraft()
        model.refreshWalletState()
        try await waitUntil { harness.probe.hasPendingLoad }
        try harness.probe.fail()
        try await waitUntil { model.draft.failure != nil }

        model.setTokenAmount(2 * harness.unit)
        model.draft.synchronize()
        try await waitUntil { harness.probe.hasPendingLoad }
        model.setTokenAmount(harness.unit)
        model.draft.synchronize()
        #expect(model.primaryAction == .validating)
        #expect(throws: (any Error).self) { try model.makeConfirmedSend() }

        try harness.probe.finish(makeDraft())
        try await harness.publishDraft()
        #expect(model.primaryAction == .continueToReview)
    }

    @Test(arguments: [false, true], [false, true])
    func `editing 1 to 10 with a balance of 500 preserves presentation until validation finishes`(rejected: Bool, gasless: Bool) async throws {
        let harness = try Harness(gasless: gasless)
        let model = harness.model
        defer { model.draft.pause() }
        let button = WButton()
        let presenter = DraftButtonPresenter(button: button)
        apply(model.primaryAction, to: presenter)
        #expect(!button.isEnabled)
        try await harness.publishDraft()
        #expect(model.primaryAction == .continueToReview)
        apply(model.primaryAction, to: presenter)
        #expect(button.isEnabled && button.isUserInteractionEnabled)
        let previousFee = try #require(model.showingFee)

        model.setTokenAmount(10 * harness.unit)
        #expect(model.primaryAction == .validating)
        #expect(model.showingFee == previousFee)
        #expect(model.currentDraftSnapshot == nil)
        #expect(throws: (any Error).self) { try model.makeConfirmedSend() }
        apply(model.primaryAction, to: presenter)
        #expect(button.isEnabled)
        #expect(button.showLoading)
        #expect(!button.isUserInteractionEnabled)

        model.draft.synchronize()
        try await harness.publishDraft(error: rejected ? "InsufficientBalance" : nil)
        apply(model.primaryAction, to: presenter)
        #expect(!button.showLoading)
        if rejected {
            #expect(model.primaryAction == .unavailable(.insufficientFee))
            #expect(!button.isEnabled && !button.isUserInteractionEnabled)
            #expect(throws: (any Error).self) { try model.makeConfirmedSend() }
        } else {
            #expect(model.primaryAction == .continueToReview)
            #expect(button.isEnabled && button.isUserInteractionEnabled)
            #expect(throws: Never.self) { try model.makeConfirmedSend() }

            model.setTokenAmount(501 * harness.unit)
            #expect(model.primaryAction == .unavailable(.insufficientAmount))
            apply(model.primaryAction, to: presenter)
            #expect(!button.isEnabled && !button.showLoading)
            #expect(throws: (any Error).self) { try model.makeConfirmedSend() }
        }
    }
}

@MainActor private func apply(_ action: TokenSendPrimaryAction, to presenter: DraftButtonPresenter) {
    presenter.apply(.init(title: .text("Continue"), isEnabled: action.isEnabled, showLoading: action.isLoading))
}

@MainActor private final class Harness {
    let probe = DraftProbe()
    let gasless: Bool
    let unit: BigInt
    let balances: AccountBalances
    let model: TokenSendModel

    init(gasless: Bool, initialAddress: String? = recipientAddress, feeProbe: DraftProbe? = nil) throws {
        self.gasless = gasless
        let token = gasless ? ApiToken.TON_USDT : .TONCOIN
        let unit: BigInt = gasless ? 1_000_000 : 1_000_000_000
        self.unit = unit
        let accountId = "sendoptimism\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))-mainnet"
        let store = _BalancesStore.liveValue
        balances = store.for(accountId: accountId)
        var tokenBalances: [String: BigInt] = [TONCOIN_TOKEN_ID: 0]
        tokenBalances[token.tokenId] = 500 * unit
        balances.replaceAll(byChain: [.ton: tokenBalances])
        let feeQuote = try makeDraft()
        model = withDependencies {
            $0[_TokenStore.self] = TokenStore
            $0[_BalancesStore.self] = store
        } operation: { [probe] in
            TokenSendModel(
                accountContext: AccountContext(source: .constant(MAccount(
                    id: accountId, title: nil, type: .mnemonic,
                    byChain: [.ton: AccountChain(address: String(repeating: "B", count: 48))]
                ))),
                configuration: .init(
                    mode: .send, initialAddress: initialAddress, initialAmount: unit, isMaxAmount: false,
                    initialTokenId: token.tokenId, jettonAddress: nil, initialComment: "",
                    binaryPayload: nil, stateInit: nil
                ),
                flow: TokenSendFlow(api: .init(
                    checkDraft: { _, options in
                        if options.amount == nil {
                            if let feeProbe { return try await feeProbe.load() }
                            return feeQuote
                        }
                        return try await probe.load()
                    },
                    submit: { _, _ in throw CancellationError() }
                )),
                recipientResolver: .init { request in
                    [.ton: RecipientCandidate(resolvedAddress: request.input)]
                }
            )
        }
    }

    func publishDraft(error: String? = nil) async throws {
        try await waitUntil { self.probe.hasPendingLoad }
        try probe.finish(makeDraft(error: error, gasless: gasless))
        try await waitUntil { self.model.currentDraftSnapshot != nil }
    }
}

@MainActor private final class DraftProbe {
    private var continuation: CheckedContinuation<ApiCheckTransactionDraftResult, any Error>?
    var hasPendingLoad: Bool { continuation != nil }

    func load() async throws -> ApiCheckTransactionDraftResult {
        try await withCheckedThrowingContinuation { continuation = $0 }
    }

    func fail() throws {
        let pending = try #require(continuation)
        continuation = nil
        pending.resume(throwing: URLError(.networkConnectionLost))
    }

    func finish(_ result: ApiCheckTransactionDraftResult) throws {
        let pending = try #require(continuation)
        continuation = nil
        pending.resume(returning: result)
    }
}

private let recipientAddress = String(repeating: "A", count: 48)

private func makeDraft(error: String? = nil, gasless: Bool = false) throws -> ApiCheckTransactionDraftResult {
    var json: [String: Any] = [
        "resolvedAddress": recipientAddress,
        "explainedFee": [
            "isGasless": gasless, "canTransferFullBalance": false,
            "fullFee": ["precision": "exact", "terms": gasless ? ["token": "100000", "native": "0"] : ["native": "50000000"], "nativeSum": "50000000"],
            "realFee": ["precision": "exact", "terms": gasless ? ["token": "100000", "native": "0"] : ["native": "10000000"], "nativeSum": "10000000"],
        ],
    ]
    json["error"] = error
    if gasless {
        json["diesel"] = [
            "status": "available", "amount": "100000",
            "nativeAmount": "50000000", "remainingFee": "0", "realFee": "10000000",
        ]
    }
    return try JSONDecoder().decode(ApiCheckTransactionDraftResult.self, from: JSONSerialization.data(withJSONObject: json))
}

@MainActor private func waitUntil(_ condition: () -> Bool) async throws {
    let deadline = ContinuousClock.now + .seconds(3)
    while !condition() {
        try #require(ContinuousClock.now < deadline, "Timed out waiting for send draft")
        try await Task.sleep(for: .milliseconds(5))
    }
}
