import Dependencies
import UIComponents
import XCTest
@testable import UIDapp
@testable import WalletCore

@MainActor
final class ConnectViewModelTests: XCTestCase {
    func testViewWalletConfirmsAddressOnlyRequest() async {
        let confirmed = expectation(description: "Address-only connection confirmed")
        let model = makeViewWalletModel { _, confirmation in
            XCTAssertEqual(confirmation.accountId, "view-mainnet")
            XCTAssertNil(confirmation.proofSignatures)
            XCTAssertNil(confirmation.proofPublicKeys)
            confirmed.fulfill()
        }
        let presenter = WViewController()
        model.presenter = presenter

        model.onConnectWallet()
        await fulfillment(of: [confirmed], timeout: 2)
    }

    func testViewWalletCannotSubmitWhenSigningIsRequired() {
        let proof = ApiTonConnectProof(timestamp: 1, domain: "example.com", payload: "challenge")
        let requests: [(ApiTonConnectProof?, AccountMfa?)] = [(proof, nil), (nil, AccountMfa(address: "protected"))]
        for (requestedProof, mfa) in requests {
            let model = makeViewWalletModel(proof: requestedProof, mfa: mfa) { _, _ in
                XCTFail("View wallet confirmed a request requiring signing")
            }
            let presenter = WViewController()
            model.presenter = presenter

            XCTAssertTrue(model.isDisabled)
            model.onConnectWallet()
            XCTAssertFalse(model.isSubmitting)
        }
    }

    func testWalletConnectsWithTheDappChainsItHasWhenItHasEveryRequiredOne() {
        let dappChains = [
            ApiDappSessionChain(
                chain: .base, address: "0xaddress", network: .mainnet, isRequired: true, requiresMatchingNetwork: true
            ),
            ApiDappSessionChain(chain: .solana, address: "solana-address", network: .mainnet),
        ]
        let evmOnly = MAccount(
            id: "2-mainnet", title: "Ledger", type: .hardware, byChain: [.base: .init(address: "0xaddress")]
        )
        let solanaOnly = MAccount(
            id: "3-mainnet", title: "Ledger", type: .hardware, byChain: [.solana: .init(address: "solana-address")]
        )
        let tonOnly = MAccount(
            id: "4-mainnet", title: "TON Wallet", type: .mnemonic, byChain: [.ton: .init(address: "address")]
        )
        let testnet = MAccount(
            id: "2-testnet", title: "Ledger", type: .hardware, byChain: [.base: .init(address: "0xaddress")]
        )

        XCTAssertNil(makeWalletConnectModel(account: evmOnly, dappChains: dappChains).disabledWarning)
        XCTAssertNotNil(makeWalletConnectModel(account: solanaOnly, dappChains: dappChains).disabledWarning)
        XCTAssertNotNil(makeWalletConnectModel(account: tonOnly, dappChains: dappChains).disabledWarning)
        let model = makeWalletConnectModel(account: testnet, dappChains: dappChains)
        XCTAssertNotNil(model.disabledWarning)
        XCTAssertTrue(model.isDisabled)
    }

    func testOptionalChainOnAnotherNetworkCountsOnlyWhenTheRequestAllowsIt() {
        let account = MAccount(
            id: "2-testnet", title: "Ledger", type: .hardware,
            byChain: [.base: .init(address: "0xaddress"), .solana: .init(address: "solana-address")]
        )
        let base = ApiDappSessionChain(
            chain: .base, address: "0xaddress", network: .mainnet, requiresMatchingNetwork: true
        )
        let solana = ApiDappSessionChain(chain: .solana, address: "solana-address", network: .mainnet)

        XCTAssertTrue(makeWalletConnectModel(account: account, dappChains: [base]).isDisabled)
        XCTAssertFalse(makeWalletConnectModel(account: account, dappChains: [base, solana]).isDisabled)

        var requiredBase = base
        requiredBase.isRequired = true
        XCTAssertTrue(makeWalletConnectModel(account: account, dappChains: [requiredBase, solana]).isDisabled)
    }

    private func makeWalletConnectModel(account: MAccount, dappChains: [ApiDappSessionChain]) -> ConnectViewModel {
        let request = ApiUpdate.DappConnect(
            identifier: nil, promiseId: "connect", accountId: account.id,
            dapp: ApiDapp(
                protocolType: .walletConnect, url: "https://example.com", name: "Test",
                connectedAt: nil, urlTrustStatus: .verified, sse: nil, chains: dappChains
            ),
            permissions: .init(address: true, proof: false), proof: nil, multichainResolution: nil
        )
        return withDependencies {
            $0.accountStore = .shared
        } operation: {
            let resolver = ConnectRequestResolver(promiseId: request.promiseId, confirmRequest: { _, _ in })
            let model = ConnectViewModel(accountId: account.id, update: request, resolver: resolver)
            model.accountContext = AccountContext(source: .constant(account))
            return model
        }
    }

    private func makeViewWalletModel(
        proof: ApiTonConnectProof? = nil,
        mfa: AccountMfa? = nil,
        confirm: @escaping ConnectRequestResolver.ConfirmRequest
    ) -> ConnectViewModel {
        let account = MAccount(
            id: "view-mainnet", title: "View Wallet", type: .view,
            byChain: [.ton: .init(address: "address", mfa: mfa)]
        )
        let request = ApiUpdate.DappConnect(
            identifier: nil, promiseId: "connect", accountId: account.id,
            dapp: ApiDapp(
                protocolType: .tonConnect, url: "https://example.com", name: "Test",
                connectedAt: nil, urlTrustStatus: .verified, sse: nil
            ),
            permissions: .init(address: true, proof: proof != nil), proof: proof, multichainResolution: nil
        )
        return withDependencies {
            $0.accountStore = .shared
        } operation: {
            let resolver = ConnectRequestResolver(promiseId: request.promiseId, confirmRequest: confirm)
            let model = ConnectViewModel(accountId: account.id, update: request, resolver: resolver)
            model.accountContext = AccountContext(source: .constant(account))
            return model
        }
    }
}
