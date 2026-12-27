import WalletContext

public enum SellFeeEstimate {
    /// The longest comment one cell of a TON message holds, far longer than a provider's deposit tag
    static let depositTagAllowance = String(repeating: "0", count: 123)

    /// The largest amount a provider can be asked for: a sell link's deposit is
    /// sent exactly, so its fee is paid on top of it, even on a chain that can
    /// otherwise send the full balance with the fee taken from it
    public static func maximumAmount(
        accountId: String,
        tokenId: String,
        chain: ApiChain,
        balance: BigInt,
        checkDraft: @Sendable (ApiChain, ApiCheckTransactionDraftOptions) async throws -> ApiCheckTransactionDraftResult = { chain, options in
            try await Api.checkTransactionDraft(chain: chain, options: options)
        }
    ) async throws -> BigInt? {
        let config = getChainConfig(chain: chain)
        // Where a chain has comments, the deposit carries the provider's tag in one, and a longer comment costs more.
        // The amount adds only a few bits to such a fee, which the allowance's spare length pays for, so the probe
        // sends none: a TON wallet with two-factor protection cannot price an exact transfer of its whole balance.
        // Elsewhere the probe spends the whole balance, as a UTXO fee grows with the coins it spends.
        let carriesTag = config.isTransferPayloadSupported
        let draft = try await checkDraft(chain, .init(
            accountId: accountId,
            toAddress: config.feeCheckAddress,
            amount: carriesTag ? nil : balance,
            payload: carriesTag ? .comment(text: depositTagAllowance, shouldEncrypt: nil) : nil,
            stateInit: nil,
            tokenAddress: nil,
            allowGasless: nil,
            isAmountExact: true
        ))
        if let error = draft.error {
            // A full-balance probe can still provide the fee needed to reduce the amount.
            if error != .insufficientBalance || draft.explainedFee?.fullFee == nil {
                throw error
            }
        }
        guard let fee = draft.explainedFee, let fullFee = fee.fullFee else {
            throw ApiAnyDisplayError.serverError
        }
        return getMaxTransferAmount(.init(
            tokenBalance: balance,
            tokenId: tokenId,
            fullFee: fullFee.terms,
            canTransferFullBalance: false
        ))
    }
}
