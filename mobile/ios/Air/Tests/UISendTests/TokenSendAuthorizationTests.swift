import Dependencies
import Foundation
import ProtectedAction
import Testing
@testable import UISend
import WalletContext
@testable import WalletCore

@Suite("Token Send Authorization")
@MainActor
struct TokenSendAuthorizationTests {
    private let account = MAccount(
        id: "send-authorization-mainnet", title: nil, type: .mnemonic,
        byChain: [.ton: .init(address: "sender")]
    )

    @Test
    func `a send from outside the app asks for the passcode itself`() {
        let confirmation = makeAction(requiresPasscode: true).confirmation

        #expect(confirmation.requiresFreshAuthentication)
        #expect(confirmation.biometricPolicy == .disabled)
    }

    @Test
    func `a send from the app's own screens takes the remembered session and biometrics`() {
        let confirmation = makeAction(requiresPasscode: false).confirmation

        #expect(!confirmation.requiresFreshAuthentication)
        #expect(confirmation.biometricPolicy == .onAuthorizationScreen)
    }

    @Test(arguments: [
        ScanResult.url(url: URL(string: "ton://transfer/\(recipientAddress)?amount=1")!),
        .address(address: recipientAddress, possibleChains: [.ton]),
    ])
    func `a code scanned into the app's own form makes it ask for the passcode`(code: ScanResult) {
        let model = withDependencies {
            $0[_TokenStore.self] = TokenStore
            $0[_BalancesStore.self] = .liveValue
        } operation: {
            TokenSendModel(
                accountContext: AccountContext(source: .constant(account)),
                configuration: .init(
                    mode: .send, initialAddress: nil, initialAmount: nil, isMaxAmount: false,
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
        #expect(!model.requiresPasscode)

        model.recipient.onScanResult(code)

        #expect(model.requiresPasscode)
    }

    private func makeAction(requiresPasscode: Bool) -> ProtectedAction<TokenSendingHeaderView, SendSubmissionResult> {
        .tokenSend(
            confirmed: .presentationFixture(
                account: account,
                token: .TONCOIN, amount: 1_000_000_000,
                addressViewModel: .init(chain: .ton, apiAddress: "recipient", apiName: nil)
            ),
            requiresPasscode: requiresPasscode
        )
    }
}

private let recipientAddress = "UQAzNQFFJClTGi0KWNd1KMU1ro0vlNh6vGq3_BFuo3F6_h0l"
