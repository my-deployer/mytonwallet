import WalletContext
import WalletCore

struct SendValidatedRecipient: Equatable, Sendable {
    let resolvedAddress: String?
    let addressName: String?
    let isScam: Bool
    let error: ApiAnyDisplayError?
    /// See `domainAddressChain` of `ApiCheckTransactionDraftResult`
    var domainAddressChain: ApiChain? = nil
}
