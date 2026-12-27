import Foundation
import GRDB
import WalletContext

public struct MAccountSettings: Equatable, Hashable, Codable, Sendable, FetchableRecord, PersistableRecord {
    public let accountId: String
    public var cardBackgroundNft: ApiNft?
    public var publicCard: ApiNft?
    /// The TON address whose card choice is synced, including a reset
    public var syncedCardOwner: String?
    public var accentColorNft: ApiNft?
    public var accentColorIndex: Int?
    public var isAllowSuspiciousActions: Bool?
    public var portfolioTimeRange: String?
    public var dismissedHomeBannerIds: [String]?
    public var reserveKeyRegistration: ApiReserveKeyPublication?

    public init(
        accountId: String,
        cardBackgroundNft: ApiNft?,
        publicCard: ApiNft? = nil,
        syncedCardOwner: String?,
        accentColorNft: ApiNft?,
        accentColorIndex: Int?,
        isAllowSuspiciousActions: Bool?,
        portfolioTimeRange: String?,
        dismissedHomeBannerIds: [String]? = nil,
        reserveKeyRegistration: ApiReserveKeyPublication? = nil
    ) {
        self.accountId = accountId
        self.cardBackgroundNft = cardBackgroundNft
        self.publicCard = publicCard
        self.syncedCardOwner = syncedCardOwner
        self.accentColorNft = accentColorNft
        self.accentColorIndex = accentColorIndex
        self.isAllowSuspiciousActions = isAllowSuspiciousActions
        self.portfolioTimeRange = portfolioTimeRange
        self.dismissedHomeBannerIds = dismissedHomeBannerIds
        self.reserveKeyRegistration = reserveKeyRegistration
    }

    public init(accountId: String, settingsDict: [String: Any]) {
        self.init(
            accountId: accountId,
            cardBackgroundNft: settingsDict["cardBackgroundNft"].flatMap { try? JSONSerialization.decode(ApiNft.self, from: $0) },
            syncedCardOwner: settingsDict["syncedCardOwner"] as? String,
            accentColorNft: settingsDict["accentColorNft"].flatMap { try? JSONSerialization.decode(ApiNft.self, from: $0) },
            accentColorIndex: settingsDict["accentColorIndex"] as? Int,
            isAllowSuspiciousActions: settingsDict["isAllowSuspiciousActions"] as? Bool,
            portfolioTimeRange: nil,
            dismissedHomeBannerIds: settingsDict["dismissedHomeBannerIds"] as? [String],
            reserveKeyRegistration: settingsDict["reserveKeyRegistration"]
                .flatMap { try? JSONSerialization.decode(ApiReserveKeyPublication.self, from: $0) }
        )
    }

    public static let databaseTableName: String = "account_settings"
}

extension MAccountSettings {
    public var hasData: Bool {
        cardBackgroundNft != nil
            || publicCard != nil
            || syncedCardOwner != nil
            || accentColorNft != nil
            || accentColorIndex != nil
            || isAllowSuspiciousActions != nil
            || portfolioTimeRange != nil
            || dismissedHomeBannerIds?.isEmpty == false
            || reserveKeyRegistration != nil
    }
}
