import Dependencies
import Foundation
import Testing
@testable import UISend
import WalletContext
@testable import WalletCore
import WalletResources

@Suite("Send fee shortage")
@MainActor
struct TokenSendFeeShortageTests {
    init() { _ = WalletResourcesBundle.bundle.load() }

    @Test
    func `20 of 50 USDT on TRON with 1 TRX for a 6.43 TRX fee reads Insufficient Fee beside the scam warning`() async throws {
        let accountId = "sendfeeshortage\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))-mainnet"
        let store = _BalancesStore.liveValue
        store.for(accountId: accountId).replaceAll(byChain: [.tron: [
            TRX_TOKEN_ID: 1_000_000,
            TRON_USDT_TOKEN_ID: 50_000_000,
        ]])
        let draft = try makeInsufficientBalanceDraft()
        let model = withDependencies {
            $0[_TokenStore.self] = TokenStore
            $0[_BalancesStore.self] = store
        } operation: {
            TokenSendModel(
                accountContext: AccountContext(source: .constant(MAccount(
                    id: accountId, title: nil, type: .mnemonic,
                    byChain: [.tron: AccountChain(address: senderAddress)]
                ))),
                configuration: .init(
                    mode: .send, initialAddress: recipientAddress, initialAmount: 20_000_000, isMaxAmount: false,
                    initialTokenId: TRON_USDT_TOKEN_ID, jettonAddress: nil, initialComment: "",
                    binaryPayload: nil, stateInit: nil
                ),
                flow: TokenSendFlow(api: .init(
                    checkDraft: { _, _ in draft },
                    submit: { _, _ in throw CancellationError() }
                )),
                recipientResolver: .init { request in
                    [.tron: RecipientCandidate(resolvedAddress: request.input)]
                }
            )
        }
        defer { model.draft.pause() }

        let deadline = ContinuousClock.now + .seconds(3)
        while model.currentDraftSnapshot == nil {
            try #require(ContinuousClock.now < deadline, "Timed out waiting for send draft")
            try await Task.sleep(for: .milliseconds(5))
        }

        #expect(model.shouldShowGasWarning)
        #expect(model.primaryAction == .unavailable(.insufficientFee))
    }
}

private let senderAddress = "TNBdC72tZ9uuSgNAVs3nyXzmhAYHhAQnGX"
private let recipientAddress = "TUkw8f9jpirasg8QK89xkjZ6ziozZdPRN5"

private func makeInsufficientBalanceDraft() throws -> ApiCheckTransactionDraftResult {
    let json: [String: Any] = [
        "resolvedAddress": recipientAddress,
        "error": "InsufficientBalance",
        "explainedFee": [
            "isGasless": false, "canTransferFullBalance": false,
            "fullFee": ["precision": "exact", "terms": ["native": "6430000"], "nativeSum": "6430000"],
            "realFee": ["precision": "exact", "terms": ["native": "6430000"], "nativeSum": "6430000"],
        ],
    ]
    return try JSONDecoder().decode(ApiCheckTransactionDraftResult.self, from: JSONSerialization.data(withJSONObject: json))
}
