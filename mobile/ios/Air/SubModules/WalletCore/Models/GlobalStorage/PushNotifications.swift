import WalletCoreTypes

extension MAccount {
    public var notificationGroups: [WalletNotificationGroup] {
        let supported = notificationCategories
        return WalletNotificationGroup.allCases.filter { !$0.categories.isDisjoint(with: supported) }
    }

    /// The switches to offer: a wallet supports Futures by its networks, but the backend decides who gets the feature.
    public func shownNotificationGroups(isFuturesEnabled: Bool) -> [WalletNotificationGroup] {
        notificationGroups.filter { $0 != .futures || isFuturesEnabled }
    }

    public var notificationCategories: Set<WalletNotificationCategory> {
        orderedChains.reduce(into: []) { categories, entry in
            let (chain, _) = entry
            if chain.pushNotificationNetworks.contains(network) {
                categories.formUnion(chain.pushNotificationCategories)
            }
        }
    }
}

public struct GlobalPushNotifications: Equatable, Hashable, Codable, Sendable {
    public var isAvailable: Bool?
    public var userToken: String?
    public var platform: NativePlatform?
    public var enabledAccounts: [String]
    /// Whether the backend may still hold wallets a reset removed: each launch and return to the app sends the clearing
    /// again until the backend confirms it
    public var isClearingPending: Bool?
    /// A non-nil selection remembers an explicit pause, including when News requests permission.
    public private(set) var pausedAccounts: [String]?
    private var preferencesByAccountId: [String: [String: Bool]]?
    public var isMarketingEnabled: Bool?
    public var areSupportRepliesEnabled: Bool?
    public var isSyncPending: Bool?
    public var isSupportSyncPending: Bool?
    private var wasPermissionGrantedAtLastSync: Bool?

    var hasPendingWalletSync: Bool {
        isSyncPending == true || isClearingPending == true
    }

    func needsSync(isPermitted: Bool) -> Bool {
        hasPendingWalletSync || (userToken != nil && wasPermissionGrantedAtLastSync != isPermitted)
    }

    mutating func applyReceipt(_ result: ApiSubscribeNotificationsResult, accountIds: [String], isPermitted: Bool) -> Bool {
        guard result.ok, result.arePreferencesApplied == true else { return false }

        // A permission denial sends an empty list but keeps the user's wallet selection for re-enabling.
        if isPermitted {
            enabledAccounts = accountIds.filter(result.accountIds.contains)
        }

        wasPermissionGrantedAtLastSync = isPermitted
        isClearingPending = nil
        isSyncPending = nil
        return true
    }

    public func isEnabled(_ category: WalletNotificationCategory, for accountId: String) -> Bool {
        preferencesByAccountId?[accountId]?[category.rawValue] ?? true
    }

    /// Keep existing per-category mutes until the user changes the switch.
    public func isEnabled(_ group: WalletNotificationGroup, for account: MAccount) -> Bool {
        group.categories.intersection(account.notificationCategories).contains { isEnabled($0, for: account.id) }
    }

    mutating func setEnabled(_ isEnabled: Bool, group: WalletNotificationGroup, for accountId: String) {
        for category in group.categories {
            setEnabled(isEnabled, category: category, for: accountId)
        }
    }

    mutating func setEnabled(_ isEnabled: Bool, category: WalletNotificationCategory, for accountId: String) {
        if preferencesByAccountId == nil { preferencesByAccountId = [:] }
        preferencesByAccountId?[accountId, default: [:]][category.rawValue] = isEnabled
    }

    /// A re-enabled switch must override any previous mute on the server.
    func preferences(for accountIds: [String]) -> [String: [String: Bool]] {
        Dictionary(uniqueKeysWithValues: accountIds.map { id in
            (id, Dictionary(uniqueKeysWithValues: WalletNotificationCategory.allCases.map {
                ($0.rawValue, isEnabled($0, for: id))
            }))
        })
    }

    mutating func select(_ accountIds: [String]) {
        pausedAccounts = accountIds.isEmpty ? enabledAccounts : nil
        enabledAccounts = accountIds
    }

    mutating func removeAccount(_ accountId: String, accountsById: [String: MAccount]) {
        if accountsById[accountId]?.isTemporaryView == false,
           !accountsById.values.contains(where: { $0.id != accountId && !$0.isTemporaryView }) {
            removeAllAccounts()
            return
        }

        // The SDK unsubscribes the removed addresses. Restore any shared with a remaining wallet.
        if enabledAccounts.contains(accountId) {
            isClearingPending = true
            enabledAccounts.removeAll { $0 == accountId }
        }

        pausedAccounts?.removeAll { $0 == accountId }
        preferencesByAccountId?[accountId] = nil
    }

    mutating func removeAllAccounts() {
        enabledAccounts = []
        pausedAccounts = nil
        preferencesByAccountId = nil
        isMarketingEnabled = false
        isClearingPending = userToken != nil
        isSyncPending = nil
    }

    public init(
        isAvailable: Bool?,
        userToken: String?,
        platform: NativePlatform?,
        enabledAccounts: [String],
        isClearingPending: Bool? = nil
    ) {
        self.isAvailable = isAvailable
        self.userToken = userToken
        self.platform = platform
        self.enabledAccounts = enabledAccounts
        self.isClearingPending = isClearingPending
    }
}
