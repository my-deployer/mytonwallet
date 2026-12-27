import Foundation
import WalletCoreTypes

public struct ApiWalletCardEffect: Decodable, Equatable, Sendable {
    public let type: String
    public let percent: Int?
    public let units: Int?
}

extension ApiUpdate {
    public struct UpdateWalletCard: Decodable, Sendable {
        public enum Status: String, Decodable, Sendable {
            case none, active, unverified
        }

        public let accountId: String
        public let ownerAddress: String
        public let revision: Int
        public let isPublic: Bool?
        /// Keep the shown card while the selection is `unverified`
        public let status: Status
        public let effects: [ApiWalletCardEffect]
        /// Set only for `active`
        public let nft: ApiNft?
    }

    public struct UpdateAccountConfig: Equatable, Hashable, Codable, Sendable {
        public var type = "updateAccountConfig"
        public var accountId: String
        public var accountConfig: ApiAccountConfig
    }
}
