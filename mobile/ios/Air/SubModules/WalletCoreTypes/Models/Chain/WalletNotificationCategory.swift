/// Wire keys shared with ApiNotificationPreferences in the SDK.
public enum WalletNotificationCategory: String, CaseIterable, Sendable {
    case incomingTransfers, outgoingTransfers, swaps, nfts, otherActivity
    case stakingRewards, stakingActivity
    case domainExpiry
    case liquidationWarnings, liquidations
}

extension Set where Element == WalletNotificationCategory {
    static var activity: Self { [.incomingTransfers, .outgoingTransfers, .swaps, .nfts, .otherActivity] }
}

/// One switch changes all of its delivery categories in a single subscription update.
public enum WalletNotificationGroup: CaseIterable, Sendable {
    case transactions, stakingRewards, futures, domainExpiry

    public var categories: Set<WalletNotificationCategory> {
        switch self {
        case .transactions: .activity.union([.stakingActivity])
        case .stakingRewards: [.stakingRewards]
        case .futures: [.liquidationWarnings, .liquidations]
        case .domainExpiry: [.domainExpiry]
        }
    }
}
