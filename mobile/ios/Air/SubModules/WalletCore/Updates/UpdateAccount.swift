//
//  UpdateAccount.swift
//  MyWalletAir
//
//  Created by nikstar on 27.11.2025.
//

import Foundation
import WalletCoreTypes

//accountId: string;
//chain: ApiChain;
//address?: string;
///** `false` means that the account has no domain; `undefined` means that the domain has not changed */
//domain?: string | false;
//isMultisig?: boolean;
//canOthersSpend?: boolean;
//derivation?: ApiDerivation;
//ledgerIndex?: number;

extension ApiUpdate {
    
    public struct UpdateAccount: Equatable, Hashable, Decodable, Sendable {
        public var type = "updateAccount"
        public var accountId: String
        public var chain: ApiChain?
        public var accountType: AccountType?
        public var address: String?
        public var domain: Domain
        public var isMultisig: Bool?
        public var canOthersSpend: Bool?
        public var extensionState: ApiTonExtensionState?
        public var derivation: ApiDerivation?
        public var ledgerIndex: Int?
        public var mfa: Mfa
        public var mfaRecovery: ApiMfaRecoveryState?
        public var isMfaRecoveryCleared: Bool

        public enum Domain: Equatable, Hashable, Decodable, Sendable {
            case unchanged
            case changed(String)
            case removed

            public init(from decoder: Decoder) throws {
                let container = try decoder.singleValueContainer()
                if let value = try? container.decode(String.self) {
                    self = .changed(value)
                } else if (try? container.decode(Bool.self)) == false {
                    self = .removed
                } else {
                    self = .unchanged
                }
            }
        }

        public enum Mfa: Equatable, Hashable, Decodable, Sendable {
            case unchanged
            case changed(AccountMfa)
            case removed

            public init(from decoder: Decoder) throws {
                let container = try decoder.singleValueContainer()
                if let value = try? container.decode(AccountMfa.self) {
                    self = .changed(value)
                } else if (try? container.decode(Bool.self)) == false {
                    self = .removed
                } else {
                    self = .unchanged
                }
            }
        }

        private enum CodingKeys: CodingKey {
            case type
            case accountId
            case chain
            case accountType
            case address
            case domain
            case isMultisig
            case canOthersSpend
            case extensionState
            case derivation
            case ledgerIndex
            case mfa
            case mfaRecovery
        }

        /// The update of a chain the app has added to the account itself, as the SDK reports it
        init(accountId: String, chain: ApiChain, address: String, derivation: ApiDerivation?, ledgerIndex: Int?) {
            self.accountId = accountId
            self.chain = chain
            self.address = address
            self.domain = .unchanged
            self.derivation = derivation
            self.ledgerIndex = ledgerIndex
            self.mfa = .unchanged
            self.isMfaRecoveryCleared = false
        }

        public init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            self.type = try container.decode(String.self, forKey: .type)
            self.accountId = try container.decode(String.self, forKey: .accountId)
            self.chain = try container.decodeIfPresent(ApiChain.self, forKey: .chain)
            self.accountType = try container.decodeIfPresent(AccountType.self, forKey: .accountType)
            self.address = try container.decodeIfPresent(String.self, forKey: .address)
            self.domain = try container.decodeIfPresent(Domain.self, forKey: .domain) ?? .unchanged
            self.isMultisig = try container.decodeIfPresent(Bool.self, forKey: .isMultisig)
            self.canOthersSpend = try container.decodeIfPresent(Bool.self, forKey: .canOthersSpend)
            self.extensionState = try container.decodeIfPresent(ApiTonExtensionState.self, forKey: .extensionState)
            self.derivation = try container.decodeIfPresent(ApiDerivation.self, forKey: .derivation)
            self.ledgerIndex = try container.decodeIfPresent(Int.self, forKey: .ledgerIndex)
            self.mfa = try container.decodeIfPresent(Mfa.self, forKey: .mfa) ?? .unchanged
            self.mfaRecovery = try? container.decode(ApiMfaRecoveryState.self, forKey: .mfaRecovery)
            self.isMfaRecoveryCleared = (try? container.decode(Bool.self, forKey: .mfaRecovery)) == false
        }
    }
}
