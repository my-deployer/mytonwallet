import Foundation
import Testing
@testable import Ledger
@testable import WalletCore

@MainActor
@Suite(.serialized)
final class LedgerAvailableChainsTests {
    deinit {
        ConfigStore.shared.clean()
        _ = ConfigStore.shared.config
    }

    @Test func `an open list of networks follows the backend and keeps the added ones`() throws {
        try setFeatures("")
        let model = LedgerAddNetworksModel(importedChain: .ton, accountIds: ["missing-mainnet"], onContinue: {})
        #expect(model.rows.isEmpty)

        try setFeatures(#""ledgerChains""#)
        model.updateAvailableChains()
        #expect(Set(model.rows.map(\.chain)) == Set(ApiChain.ledgerChains).subtracting([.ton]))

        let added = try #require(model.rows.first { $0.chain == .ethereum })
        model.markAdded(added)
        try setFeatures("")
        model.updateAvailableChains()
        #expect(model.rows.map(\.chain) == [.ethereum])
    }

    @Test func `an open import offers other chains only while the backend does`() throws {
        try setFeatures("")
        let model = LedgerAddAccountModel(mode: .addAccount(network: .mainnet))
        #expect(model.selectableChains.isEmpty)

        try setFeatures(#""ledgerChains""#)
        model.updateAvailableChains()
        #expect(model.selectableChains == ApiChain.ledgerChains)

        try setFeatures("")
        model.updateAvailableChains()
        #expect(model.selectableChains.isEmpty)
    }

    private func setFeatures(_ names: String) throws {
        ConfigStore.shared.config = try JSONDecoder().decode(
            ApiUpdate.UpdateConfig.self,
            from: Data(#"{"enabledFeatures":[\#(names)]}"#.utf8)
        )
    }
}
