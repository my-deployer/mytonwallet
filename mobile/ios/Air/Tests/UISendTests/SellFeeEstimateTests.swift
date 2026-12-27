import Foundation
import Testing
@testable import UISend
import WalletContext
import WalletCore

@Suite("Sell fee failures")
struct SellFeeEstimateTests {
    @Test(arguments: ["ServerError", "InsufficientBalance", "InvalidToAddress"])
    func `a failed draft without a fee cannot become an estimate`(error: String) async throws {
        let draft = try decodeDraft("{\"error\":\"\(error)\"}")
        let api: @Sendable () async throws -> ApiCheckTransactionDraftResult = { draft }
        let expected = try #require(draft.error)

        await #expect(throws: expected) {
            try await sellAmount(api)
        }
    }

    @Test
    func `transport failures cannot become a full-balance sale`() async {
        let api: @Sendable () async throws -> ApiCheckTransactionDraftResult = { throw Failure.offline }
        await #expect(throws: Failure.offline) {
            try await sellAmount(api)
        }
    }

    @Test(arguments: [false, true])
    func `a usable fee reserves gas even when a full-balance probe is insufficient`(insufficient: Bool) async throws {
        let draft = try feeDraft(error: insufficient ? "InsufficientBalance" : nil)
        let api: @Sendable () async throws -> ApiCheckTransactionDraftResult = { draft }
        #expect(try await sellAmount(api) == 95)
    }

    @Test
    func `fatal errors remain failures even with a fee`() async throws {
        let draft = try feeDraft(error: "ServerError")
        let api: @Sendable () async throws -> ApiCheckTransactionDraftResult = { draft }
        await #expect(throws: ApiAnyDisplayError.serverError) {
            try await sellAmount(api)
        }
    }

    @Test
    func `Sell requires a usable full fee`() async throws {
        let draft = try decodeDraft("{}")
        await #expect(throws: ApiAnyDisplayError.serverError) {
            try await sellAmount { draft }
        }
    }

    @Test
    func `fee estimation can recover after a failed request`() async throws {
        let recovered = try feeDraft(error: nil)
        let source = RecoveringDraft(draft: recovered)
        let api: @Sendable () async throws -> ApiCheckTransactionDraftResult = { try await source.next() }
        await #expect(throws: Failure.offline) {
            try await sellAmount(api)
        }
        #expect(try await sellAmount(api) == 95)
    }

    @Test
    func `a chain that can send its full balance still reserves the fee, as the provider's deposit is exact`() async throws {
        // Native TON reports that it can send its full balance, even for an exact amount
        let amount = try await SellFeeEstimate.maximumAmount(
            accountId: "fee-test-mainnet", tokenId: TONCOIN_TOKEN_ID, chain: .ton, balance: 100,
            checkDraft: { _, options in
                try feeDraft(error: (options.amount ?? 0) + 5 > 100 ? "InsufficientBalance" : nil, canTransferFullBalance: true)
            }
        )
        #expect(amount == 95)
    }

    @Test
    func `a TON wallet with two-factor protection gets a maximum, though it cannot price an exact transfer of its whole balance`() async throws {
        let unpriced = try decodeDraft("{\"error\":\"InsufficientBalance\"}")
        let amount = try await SellFeeEstimate.maximumAmount(
            accountId: "fee-test-mainnet", tokenId: TONCOIN_TOKEN_ID, chain: .ton, balance: 100,
            checkDraft: { _, options in
                if (options.amount ?? 0) + 5 > 100 {
                    return unpriced
                }
                return try feeDraft(error: nil)
            }
        )
        #expect(amount == 95)
    }

    @Test
    func `a UTXO maximum reserves the fee of spending the whole balance`() async throws {
        // Spending every coin costs 10, a smaller amount 3
        let amount = try await SellFeeEstimate.maximumAmount(
            accountId: "fee-test-mainnet", tokenId: BITCOIN_TOKEN_ID, chain: .bitcoin, balance: 100,
            checkDraft: { _, options in
                let fee: BigInt = options.amount == 100 ? 10 : 3
                return try feeDraft(error: (options.amount ?? 0) + fee > 100 ? "InsufficientBalance" : nil, fee: fee)
            }
        )
        #expect(amount == 90)
    }

    private func sellAmount(_ load: @Sendable () async throws -> ApiCheckTransactionDraftResult) async throws -> BigInt? {
        try await SellFeeEstimate.maximumAmount(
            accountId: "fee-test-mainnet", tokenId: "ethereum:native", chain: .ethereum, balance: 100, checkDraft: { _, _ in try await load() }
        )
    }
}

private enum Failure: Error { case offline }

private actor RecoveringDraft {
    let draft: ApiCheckTransactionDraftResult
    var failed = false

    init(draft: ApiCheckTransactionDraftResult) { self.draft = draft }

    func next() throws -> ApiCheckTransactionDraftResult {
        if !failed {
            failed = true
            throw Failure.offline
        }
        return draft
    }
}

private func decodeDraft(_ json: String) throws -> ApiCheckTransactionDraftResult {
    try JSONDecoder().decode(ApiCheckTransactionDraftResult.self, from: Data(json.utf8))
}

private func feeDraft(
    error: String?,
    fee: BigInt = 5,
    canTransferFullBalance: Bool = false
) throws -> ApiCheckTransactionDraftResult {
    var json: [String: Any] = [
        "explainedFee": [
            "isGasless": false, "canTransferFullBalance": canTransferFullBalance,
            "fullFee": ["precision": "exact", "terms": ["native": "\(fee)"], "nativeSum": "\(fee)"],
        ],
    ]
    json["error"] = error
    return try JSONDecoder().decode(ApiCheckTransactionDraftResult.self, from: JSONSerialization.data(withJSONObject: json))
}
