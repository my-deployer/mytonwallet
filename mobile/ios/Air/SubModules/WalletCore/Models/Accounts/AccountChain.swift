//
//  AccountChain.swift
//  MyWalletAir
//
//  Created by nikstar on 10.12.2025.
//

import WalletContext
import WalletCoreTypes

public struct AccountChain: Equatable, Hashable, Sendable, Codable {
    public var address: String
    public var domain: String?
    public var isMultisig: Bool?
    /// Whether keys other than the wallet's own can move its funds without it
    public var canOthersSpend: Bool? = nil
    public var derivation: ApiDerivation?
    public var extensionState: ApiTonExtensionState? = nil
    public var mfa: AccountMfa?
    public var mfaRecovery: ApiMfaRecoveryState? = nil
    /// The index of the wallet on the Ledger device, in a Ledger account
    public var ledgerIndex: Int? = nil
    
    public init(address: String, domain: String? = nil, isMultisig: Bool? = nil, derivation: ApiDerivation? = nil, mfa: AccountMfa? = nil) {
        self.address = address
        self.domain = domain
        self.isMultisig = isMultisig
        self.derivation = derivation
        self.mfa = mfa
    }
}

extension AccountChain {
    public var preferredCopyString: String {
        domain ?? address
    }

    public func preferredCopyString(for chain: ApiChain) -> String {
        domain ?? chain.normalizeAddress(address)
    }
    
    func matches(_ searchString: Regex<Substring>) -> Bool {
        if address.contains(searchString) { return true }
        if let domain, domain.contains(searchString) { return true }
        return false
    }
}

public struct ApiTonExtensionState: Equatable, Hashable, Sendable, Codable {
    public var hasUnknownExtension: Bool
    public var isSignatureAllowed: Bool
}
