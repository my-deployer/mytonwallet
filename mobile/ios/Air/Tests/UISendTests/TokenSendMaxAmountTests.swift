import Dependencies
import Foundation
import Testing
@testable import UISend
import WalletContext
@testable import WalletCore
import WalletResources

@Suite("Send maximum amount")
@MainActor
struct TokenSendMaxAmountTests {
    init() { _ = WalletResourcesBundle.bundle.load() }

    @Test
    func `a request for everything fills the maximum once the balance loads`() async throws {
        let accountId = "sendmax\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))-mainnet"
        let store = _BalancesStore.liveValue
        let balances = store.for(accountId: accountId)
        let model = withDependencies {
            $0[_TokenStore.self] = TokenStore
            $0[_BalancesStore.self] = store
        } operation: {
            TokenSendModel(
                accountContext: AccountContext(source: .constant(MAccount(
                    id: accountId, title: nil, type: .mnemonic,
                    byChain: [.ton: AccountChain(address: String(repeating: "B", count: 48))]
                ))),
                configuration: .init(
                    mode: .send, initialAddress: nil, initialAmount: nil, isMaxAmount: true,
                    initialTokenId: TONCOIN_TOKEN_ID, jettonAddress: nil, initialComment: "",
                    binaryPayload: nil, stateInit: nil
                ),
                flow: TokenSendFlow(api: .init(
                    checkDraft: { _, _ in throw CancellationError() },
                    submit: { _, _ in throw CancellationError() }
                )),
                recipientResolver: .init { _ in [:] }
            )
        }
        defer { model.draft.pause() }
        #expect(model.amount == nil)

        balances.replaceAll(byChain: [.ton: [TONCOIN_TOKEN_ID: 5_000_000_000]])

        let deadline = ContinuousClock.now + .seconds(3)
        while model.amount != 5_000_000_000 {
            try #require(ContinuousClock.now < deadline, "Timed out waiting for the maximum amount")
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    @Test
    func `a native amount that leaves too little for the fee stays as typed until the user takes Max`() async throws {
        let model = makeNearBalanceModel(mode: .send, balance: tonBalance, amount: tonBalance - 1)
        defer { model.draft.pause() }

        try await waitUntil("the Max offer") { model.primaryAction == .selectMaximum }
        #expect(model.amount == tonBalance - 1)

        model.selectAll()

        try await waitUntil("the full balance") {
            model.currentDraftSnapshot?.request.amount == tonBalance && model.primaryAction == .continueToReview
        }
        #expect(model.amount == tonBalance)
    }

    @Test
    func `an amount stays as typed when the fee alone is at least the balance`() async throws {
        let balance = tonFullFee
        let model = makeNearBalanceModel(mode: .send, balance: balance, amount: balance - 1)
        defer { model.draft.pause() }

        try await waitUntil("the draft") { model.currentDraftSnapshot != nil && !model.isDraftLoading }
        #expect(model.primaryAction == .unavailable(.insufficientFee))
        #expect(model.amount == balance - 1)
    }

    @Test
    func `a provider's amount equal to the balance is checked as exact and stops when the fee does not fit`() async throws {
        let requests = TransferRequests()
        let model = makeNearBalanceModel(mode: .sellToMoonpay, balance: tonBalance, amount: tonBalance, requests: requests)
        defer { model.draft.pause() }

        try await waitUntil("the draft") { model.currentDraftSnapshot != nil && !model.isDraftLoading }
        #expect(model.primaryAction == .unavailable(.insufficientFee))
        #expect(model.amount == tonBalance)
        #expect(!requests.drafts.isEmpty)
        #expect(requests.drafts.allSatisfy { $0.isAmountExact == true })
    }

    @Test
    func `a provider's amount that leaves room for the fee is submitted as exact`() async throws {
        let requests = TransferRequests()
        let amount = tonBalance - tonFullFee
        let model = makeNearBalanceModel(mode: .sellToMoonpay, balance: tonBalance, amount: amount, requests: requests)
        defer { model.draft.pause() }

        try await waitUntil("the accepted draft") { model.primaryAction == .continueToReview }
        _ = try? await model.makeConfirmedSend().submit(enclaveToken: nil)

        #expect(requests.submissions.map(\.amount) == [amount])
        #expect(requests.submissions.map(\.isAmountExact) == [true])
    }

    @Test
    func `a provider's amount equal to the balance is not lowered to fit the fee when the wallet cannot send its full balance`() async throws {
        let requests = TransferRequests()
        let model = makeNearBalanceModel(
            mode: .sellToMoonpay, balance: tonBalance, amount: tonBalance, requests: requests,
            canTransferFullBalance: false
        )
        defer { model.draft.pause() }

        try await waitUntil("the draft") { model.currentDraftSnapshot != nil && !model.isDraftLoading }
        #expect(model.amount == tonBalance)
        #expect(model.primaryAction == .unavailable(.insufficientFee))
        #expect(requests.drafts.map(\.amount) == [tonBalance])
    }

    @Test
    func `Sell Max leaves room for the fee and the deposit tag, so the sell link it returns can be sent`() async throws {
        let sellMaximum = try #require(try await SellFeeEstimate.maximumAmount(
            accountId: makeAccountId(), tokenId: TONCOIN_TOKEN_ID, chain: .ton, balance: tonBalance,
            checkDraft: { _, options in try answerTonDraft(options, balance: tonBalance) }
        ))
        // 10 GRAM less the fee of a transfer with a 123-character comment: 0.00013 GRAM and 0.000001 GRAM a character
        #expect(sellMaximum == 9_999_747_000)

        let requests = TransferRequests()
        let model = makeNearBalanceModel(
            mode: .sellToMoonpay, balance: tonBalance, amount: sellMaximum, comment: "48213907561372849156",
            requests: requests
        )
        defer { model.draft.pause() }

        try await waitUntil("the accepted draft") { model.primaryAction == .continueToReview }
        _ = try? await model.makeConfirmedSend().submit(enclaveToken: nil)

        #expect(requests.submissions.map(\.amount) == [9_999_747_000])
        #expect(requests.submissions.map(\.isAmountExact) == [true])
    }

    @Test
    func `an amount stays as typed when the balance grows while its first draft is pending`() async throws {
        let largerBalance = tonBalance * 2
        let accountId = makeAccountId()
        let requests = TransferRequests()
        let (firstDraftGate, openFirstDraft) = AsyncStream<Void>.makeStream()
        let model = makeNearBalanceModel(
            mode: .send, balance: tonBalance, amount: tonBalance - 1, accountId: accountId, requests: requests,
            draftBalance: { call in call == 1 ? tonBalance : largerBalance },
            beforeDraft: { call in
                if call == 1 {
                    for await _ in firstDraftGate { break }
                }
            }
        )
        defer { model.draft.pause() }

        try await waitUntil("the first draft request") { requests.drafts.count == 1 }
        _BalancesStore.liveValue.for(accountId: accountId)
            .replaceAll(byChain: [.ton: [TONCOIN_TOKEN_ID: largerBalance]])
        openFirstDraft.yield()

        try await waitUntil("the draft of the larger balance", sampling: {
            #expect(model.amount == tonBalance - 1)
        }) {
            requests.drafts.count > 1 && !model.isDraftLoading && model.primaryAction == .continueToReview
        }
        #expect(model.amount == tonBalance - 1)
    }
}

private let recipientAddress = String(repeating: "A", count: 48)
private let tonBalance: BigInt = 10_000_000_000
private let tonFullFee: BigInt = 130_000
private let tonCommentFeePerCharacter: BigInt = 1_000

private final class TransferRequests: @unchecked Sendable {
    private let lock = NSLock()
    private var draftOptions: [ApiCheckTransactionDraftOptions] = []
    private var submitOptions: [ApiSubmitTransferOptions] = []

    /// The drafts of the typed amount, without the fee quotes, which carry none
    var drafts: [ApiCheckTransactionDraftOptions] {
        lock.withLock { draftOptions }
    }

    var submissions: [ApiSubmitTransferOptions] {
        lock.withLock { submitOptions }
    }

    func recordDraft(_ options: ApiCheckTransactionDraftOptions) -> Int {
        lock.withLock {
            draftOptions.append(options)
            return draftOptions.count
        }
    }

    func recordSubmission(_ options: ApiSubmitTransferOptions) {
        lock.withLock { submitOptions.append(options) }
    }
}

@MainActor
private func makeNearBalanceModel(
    mode: TokenSendMode,
    balance: BigInt,
    amount: BigInt,
    comment: String = "",
    accountId: String = makeAccountId(),
    requests: TransferRequests = TransferRequests(),
    canTransferFullBalance: Bool = true,
    draftBalance: (@Sendable (Int) -> BigInt)? = nil,
    beforeDraft: @escaping @Sendable (Int) async -> Void = { _ in }
) -> TokenSendModel {
    let store = _BalancesStore.liveValue
    store.for(accountId: accountId).replaceAll(byChain: [.ton: [TONCOIN_TOKEN_ID: balance]])
    return withDependencies {
        $0[_TokenStore.self] = TokenStore
        $0[_BalancesStore.self] = store
    } operation: {
        TokenSendModel(
            accountContext: AccountContext(source: .constant(MAccount(
                id: accountId, title: nil, type: .mnemonic,
                byChain: [.ton: AccountChain(address: String(repeating: "B", count: 48))]
            ))),
            configuration: .init(
                mode: mode, initialAddress: recipientAddress, initialAmount: amount,
                isMaxAmount: false, initialTokenId: TONCOIN_TOKEN_ID, jettonAddress: nil,
                initialComment: comment, binaryPayload: nil, stateInit: nil
            ),
            flow: TokenSendFlow(api: .init(
                checkDraft: { _, options in
                    guard options.amount != nil else {
                        return try makeTonDraft(error: nil, fee: tonFullFee, canTransferFullBalance: canTransferFullBalance)
                    }
                    let call = requests.recordDraft(options)
                    await beforeDraft(call)
                    return try answerTonDraft(
                        options,
                        balance: draftBalance?(call) ?? balance,
                        canTransferFullBalance: canTransferFullBalance
                    )
                },
                submit: { _, options in
                    requests.recordSubmission(options)
                    throw CancellationError()
                }
            )),
            recipientResolver: .init { request in
                [.ton: RecipientCandidate(resolvedAddress: request.input)]
            }
        )
    }
}

private func makeAccountId() -> String {
    "sendnearmax\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))-mainnet"
}

@MainActor
private func waitUntil(
    _ description: String,
    sampling sample: () -> Void = {},
    _ condition: () -> Bool
) async throws {
    let deadline = ContinuousClock.now + .seconds(3)
    while !condition() {
        sample()
        try #require(ContinuousClock.now < deadline, "Timed out waiting for \(description)")
        try await Task.sleep(for: .milliseconds(5))
    }
}

/// Answers as the SDK does for native TON: an amount equal to the balance
/// sends the full balance with the fee taken from it, unless the amount is
/// exact or the wallet, such as one with two-factor protection, cannot send
/// its full balance; any other amount needs the fee on top, which a comment
/// raises
private func answerTonDraft(
    _ options: ApiCheckTransactionDraftOptions,
    balance: BigInt,
    canTransferFullBalance: Bool = true
) throws -> ApiCheckTransactionDraftResult {
    let amount = options.amount ?? 0
    let fee = tonFullFee + BigInt(options.payload?.comment?.count ?? 0) * tonCommentFeePerCharacter
    let isFullBalance = canTransferFullBalance && amount == balance && options.isAmountExact != true
    let isEnoughBalance = isFullBalance || amount + fee <= balance
    return try makeTonDraft(
        error: isEnoughBalance ? nil : "InsufficientBalance",
        fee: fee,
        canTransferFullBalance: canTransferFullBalance
    )
}

private func makeTonDraft(error: String?, fee: BigInt, canTransferFullBalance: Bool) throws -> ApiCheckTransactionDraftResult {
    var json: [String: Any] = [
        "resolvedAddress": recipientAddress,
        "explainedFee": [
            "isGasless": false, "canTransferFullBalance": canTransferFullBalance,
            "fullFee": ["precision": "exact", "terms": ["native": "\(fee)"], "nativeSum": "\(fee)"],
            "realFee": ["precision": "exact", "terms": ["native": "\(fee)"], "nativeSum": "\(fee)"],
        ],
    ]
    json["error"] = error
    return try JSONDecoder().decode(ApiCheckTransactionDraftResult.self, from: JSONSerialization.data(withJSONObject: json))
}
