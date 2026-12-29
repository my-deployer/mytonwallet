import Foundation
import WalletCoreTypes

/// Names the backend turns on in `enabledFeatures`; a feature it does not name stays hidden.
public enum BackendFeature: String, CaseIterable, Sendable {
    case ledgerChains
    case yearRecapCapsule
}

public extension ApiChain {
    /// `ledgerChains` that a Ledger account can get now: TON alone until the backend turns the others on. The chains an
    /// account already has stay.
    static var availableLedgerChains: [ApiChain] {
        ledgerChains.filter { $0 == .ton || ConfigStore.shared.isEnabled(.ledgerChains) }
    }
}
