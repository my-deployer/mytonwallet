import Foundation
import GRDB
import Testing
@testable import WalletCore

struct AccountStoreNotificationTests {
    @Test func existingSubscriptionsDefaultToTransactionalNotifications() throws {
        let legacy = Data(#"{"userToken":"token","platform":"ios","enabledAccounts":["0-mainnet"]}"#.utf8)
        let settings = try JSONDecoder().decode(GlobalPushNotifications.self, from: legacy)
        #expect(settings.enabledAccounts == ["0-mainnet"])
        #expect(settings.isEnabled(.incomingTransfers, for: "0-mainnet"))
        #expect(settings.isEnabled(.stakingRewards, for: "0-mainnet"))
        #expect(settings.areSupportRepliesEnabled != false)
        #expect(settings.isMarketingEnabled == nil)
        #expect(settings.pausedAccounts == nil)
    }

    @Test func permissionChangesSyncOnceAndKeepTheWalletSelection() throws {
        var settings = GlobalPushNotifications(isAvailable: true, userToken: nil, platform: .ios, enabledAccounts: ["a"])
        #expect(!settings.needsSync(isPermitted: false))
        settings.userToken = "device"
        #expect(settings.needsSync(isPermitted: true))
        let granted = ApiSubscribeNotificationsResult(ok: true, accountIds: ["a"], arePreferencesApplied: true)
        let saved = settings.applyReceipt(granted, accountIds: ["a"], isPermitted: true)
        #expect(saved)
        #expect(!settings.needsSync(isPermitted: true))
        #expect(settings.needsSync(isPermitted: false))

        let denied = ApiSubscribeNotificationsResult(ok: true, accountIds: [], arePreferencesApplied: true)
        let cleared = settings.applyReceipt(denied, accountIds: [], isPermitted: false)
        #expect(cleared)
        let restored = try JSONDecoder().decode(GlobalPushNotifications.self, from: JSONEncoder().encode(settings))
        #expect(restored.enabledAccounts == ["a"])
        #expect(!restored.needsSync(isPermitted: false))
        #expect(restored.needsSync(isPermitted: true))
    }

    @Test func aNewWalletReceiptCannotClearAnUnconfirmedOptOut() throws {
        var settings = GlobalPushNotifications(isAvailable: true, userToken: "device", platform: .ios, enabledAccounts: ["a"])
        settings.isMarketingEnabled = true
        settings.removeAllAccounts()
        settings.select(["b"])
        let partial = ApiSubscribeNotificationsResult(ok: true, accountIds: ["b"], arePreferencesApplied: false)
        let accepted = settings.applyReceipt(partial, accountIds: ["b"], isPermitted: true)
        #expect(!accepted)

        var restored = try JSONDecoder().decode(GlobalPushNotifications.self, from: JSONEncoder().encode(settings))
        #expect(restored.isClearingPending == true)
        #expect(restored.isMarketingEnabled == false)
        let complete = ApiSubscribeNotificationsResult(ok: true, accountIds: ["b"], arePreferencesApplied: true)
        let saved = restored.applyReceipt(complete, accountIds: ["b"], isPermitted: true)
        #expect(saved)
        #expect(!restored.needsSync(isPermitted: true))
        #expect(restored.isMarketingEnabled == false)
        #expect(restored.enabledAccounts == ["b"])
    }

    @Test func resettingBeforeRegistrationKeepsOffersOffWithoutRequestingAToken() {
        var settings = GlobalPushNotifications(isAvailable: nil, userToken: nil, platform: .ios, enabledAccounts: [])
        settings.removeAllAccounts()
        #expect(settings.isMarketingEnabled == false)
        #expect(!settings.needsSync(isPermitted: true))
    }

    @Test(arguments: [true, false])
    func removingTheLastSavedWalletWithATemporaryPreviewClearsOffersEvenWhenPaused(hasToken: Bool) {
        let wallet = MAccount(id: "a", title: nil, type: .mnemonic, byChain: [.bitcoin: AccountChain(address: "a")])
        let preview = MAccount(
            id: "preview", title: nil, type: .view, byChain: [.ton: AccountChain(address: "b")], isTemporary: true
        )
        let accounts = [wallet.id: wallet, preview.id: preview]
        var settings = GlobalPushNotifications(
            isAvailable: true, userToken: hasToken ? "device" : nil, platform: .ios, enabledAccounts: [wallet.id]
        )
        settings.isMarketingEnabled = true
        settings.select([])

        var closingPreview = settings
        closingPreview.removeAccount(preview.id, accountsById: accounts)
        #expect(closingPreview == settings)

        settings.removeAccount(wallet.id, accountsById: accounts)
        #expect(settings.isMarketingEnabled == false)
        #expect(settings.isClearingPending == hasToken)
        #expect(settings.pausedAccounts == nil)
    }

    @Test func walletChoicesSurvivePausingAndRelaunchButNotAccountReuse() throws {
        let db = try DatabaseQueue()
        try makeMigrator().migrate(db)
        let store = SettingsStore()
        store.use(db: db)
        var settings = GlobalPushNotifications(isAvailable: true, userToken: "first", platform: .ios, enabledAccounts: ["a", "b"])
        settings.setEnabled(false, category: .stakingActivity, for: "a")
        settings.setEnabled(false, category: .liquidationWarnings, for: "b")
        settings.areSupportRepliesEnabled = false
        settings.isMarketingEnabled = true
        settings.select([])
        settings.userToken = "second"
        store.setPushNotifications(settings)

        let reopened = SettingsStore()
        reopened.use(db: db)
        var restored = try #require(reopened.pushNotifications)
        #expect(restored.pausedAccounts == ["a", "b"])
        #expect(restored.enabledAccounts.isEmpty)
        #expect(restored.areSupportRepliesEnabled == false)
        #expect(restored.isMarketingEnabled == true)
        restored.select(["a", "b"])
        #expect(restored.pausedAccounts == nil)
        #expect(!restored.isEnabled(.stakingActivity, for: "a"))
        #expect(restored.isEnabled(.stakingRewards, for: "a"))
        #expect(restored.isEnabled(.stakingActivity, for: "b"))
        #expect(!restored.isEnabled(.liquidationWarnings, for: "b"))
        #expect(restored.isEnabled(.liquidations, for: "b"))
        restored.removeAccount("a", accountsById: [
            "a": MAccount(id: "a", title: nil, type: .mnemonic, byChain: [.ton: AccountChain(address: "a")]),
            "b": MAccount(id: "b", title: nil, type: .view, byChain: [.ton: AccountChain(address: "b")]),
            "c": MAccount(id: "c", title: nil, type: .view, byChain: [.ton: AccountChain(address: "c")], isTemporary: true),
        ])
        #expect(restored.enabledAccounts == ["b"])
        #expect(restored.isClearingPending == true)
        #expect(restored.isMarketingEnabled == true)
        #expect(restored.isEnabled(.stakingActivity, for: "a"))
        restored.removeAllAccounts()
        #expect(restored.enabledAccounts.isEmpty)
        #expect(restored.isMarketingEnabled == false)
        #expect(restored.userToken == "second")
        #expect(restored.isClearingPending == true)
        #expect(restored.isEnabled(.liquidationWarnings, for: "b"))
    }

    @Test func requestNamesOnlyActiveWalletsAndIncludesExplicitUnmutes() throws {
        var settings = GlobalPushNotifications(isAvailable: true, userToken: "device", platform: .ios, enabledAccounts: ["a"])
        settings.setEnabled(false, category: .stakingActivity, for: "a")
        settings.setEnabled(false, category: .stakingRewards, for: "a")
        settings.setEnabled(true, category: .stakingRewards, for: "a")
        settings.setEnabled(false, category: .otherActivity, for: "b")
        var props = ApiSubscribeNotificationsProps(
            userToken: "device", platform: .ios, langCode: "en", accountIds: ["a"], accountTitles: ["a": "Main"], replaceAll: true
        )
        props.preferencesByAccountId = settings.preferences(for: settings.enabledAccounts)
        props.isMarketingEnabled = false
        props.permissionStatus = "granted"
        let body = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(props)) as? [String: Any])
        let preferences = try #require(body["preferencesByAccountId"] as? [String: [String: Bool]])
        #expect(preferences["a"]?["stakingActivity"] == false)
        #expect(preferences["a"]?["stakingRewards"] == true)
        #expect(preferences["b"] == nil)
        #expect(body["isMarketingEnabled"] as? Bool == false)
        #expect(body["permissionStatus"] as? String == "granted")
        let result = try JSONDecoder().decode(ApiSubscribeNotificationsResult.self, from: Data(#"{"ok":true,"accountIds":["a"]}"#.utf8))
        #expect(result.arePreferencesApplied == nil)
    }

    @Test func switchesChangeAllTheirDeliveryCategoriesTogether() throws {
        var settings = GlobalPushNotifications(isAvailable: true, userToken: nil, platform: .ios, enabledAccounts: ["a", "b"])
        settings.setEnabled(false, group: .transactions, for: "a")
        settings.setEnabled(false, group: .futures, for: "b")
        let preferences = settings.preferences(for: settings.enabledAccounts)
        #expect(preferences["a"] == [
            "incomingTransfers": false, "outgoingTransfers": false, "swaps": false, "nfts": false,
            "otherActivity": false, "stakingActivity": false, "stakingRewards": true,
            "liquidationWarnings": true, "liquidations": true, "domainExpiry": true,
        ])
        #expect(preferences["b"]?["liquidationWarnings"] == false)
        #expect(preferences["b"]?["liquidations"] == false)
        #expect(preferences["b"]?["incomingTransfers"] == true)

        settings.setEnabled(true, group: .transactions, for: "a")
        settings.setEnabled(false, group: .stakingRewards, for: "a")
        settings.setEnabled(false, group: .domainExpiry, for: "a")
        let restored = try JSONDecoder().decode(GlobalPushNotifications.self, from: JSONEncoder().encode(settings))
        #expect(restored.isEnabled(.stakingActivity, for: "a"))
        #expect(restored.isEnabled(.nfts, for: "a"))
        #expect(!restored.isEnabled(.stakingRewards, for: "a"))
        #expect(!restored.isEnabled(.domainExpiry, for: "a"))
    }

    @Test func categoriesFollowTheWalletNetworks() {
        func account(_ chains: [ApiChain], id: String = "0-mainnet") -> MAccount {
            MAccount(
                id: id, title: nil, type: .view,
                byChain: Dictionary(uniqueKeysWithValues: chains.map { ($0, AccountChain(address: "\($0.rawValue)-address")) })
            )
        }
        #expect(account([.bitcoin]).notificationCategories == [.incomingTransfers])
        #expect(account([.bitcoin]).notificationGroups == [.transactions])
        #expect(account([.solana]).notificationGroups == [.transactions])
        #expect(account([.arbitrum]).notificationGroups == [.transactions, .futures])
        #expect(account([.arbitrum]).shownNotificationGroups(isFuturesEnabled: true) == [.transactions, .futures])
        #expect(account([.arbitrum]).shownNotificationGroups(isFuturesEnabled: false) == [.transactions])
        #expect(account([.hyperliquid]).notificationGroups == [.transactions, .futures])
        #expect(account([.ton, .hyperliquid]).notificationGroups == [.transactions, .stakingRewards, .futures, .domainExpiry])
        var partial = GlobalPushNotifications(isAvailable: true, userToken: nil, platform: .ios, enabledAccounts: ["0-mainnet"])
        partial.setEnabled(false, category: .incomingTransfers, for: "0-mainnet")
        #expect(!partial.isEnabled(.transactions, for: account([.bitcoin])))
        #expect(partial.isEnabled(.transactions, for: account([.ton])))
        #expect(!partial.isEnabled(.incomingTransfers, for: "0-mainnet"))
        #expect(account([.hyperliquid]).notificationCategories.contains(.liquidationWarnings))
        #expect(account([.solana]).notificationCategories == [.incomingTransfers, .outgoingTransfers, .swaps, .nfts, .otherActivity])
        #expect(account([.arbitrum, .bitcoin], id: "1-testnet").notificationCategories.isEmpty)
        let combined = account([.ton, .hyperliquid]).notificationCategories
        #expect(combined.contains(.stakingRewards))
        #expect(combined.contains(.domainExpiry))
        #expect(combined.contains(.liquidations))
    }

    @Test func settingsAreReadyOnlyAfterSuccessfulLoad() throws {
        let db = try DatabaseQueue()
        let settings = SettingsStore()
        settings.use(db: db)
        #expect(!settings.hasLoadedSettings)

        try makeMigrator().migrate(db)
        settings.use(db: db)
        #expect(settings.hasLoadedSettings)
        #expect(settings.pushNotifications == nil)
    }

    @Test func emptyReplacementAndSingleWalletRequestsEncodeTheirMode() throws {
        let empty = ApiSubscribeNotificationsProps(userToken: "token", platform: .ios, langCode: "en", accountIds: [], accountTitles: [:], replaceAll: true)
        let wallet = "0-mainnet"
        let single = ApiSubscribeNotificationsProps(userToken: "token", platform: .ios, langCode: "en", accountIds: [wallet], accountTitles: [wallet: "Wallet"])

        for request in [empty, single] {
            let data = try JSONEncoder().encode(request)
            let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
            #expect(body["replaceAll"] as? Bool == request.accountIds.isEmpty)
            #expect((body["accountIds"] as? [String])?.count == request.accountIds.count)
        }
    }
}
