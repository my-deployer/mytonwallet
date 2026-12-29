import Dependencies
import Foundation
import GRDB
import Testing
import UIKit
@testable import UIHome
@testable import WalletCore

@MainActor
struct YearRecapInvitationTests {
    @Test(arguments: [false, true]) func recapIsInvitedToByItsBannerUntilTheUserClosesIt(isCapsuleEnabled: Bool) {
        #expect(invitation(isCapsuleEnabled: isCapsuleEnabled) == .banner)
    }

    @Test func closedBannerLeavesTheCapsuleOnceTheBackendTurnsItOn() {
        #expect(invitation(closed: ["quantum-protection", "year-recap-banner-2026"], isCapsuleEnabled: true) == .capsule)
    }

    @Test func closedBannerLeavesNothingWithoutTheCapsule() {
        #expect(invitation(closed: ["year-recap-banner-2026"], isCapsuleEnabled: false) == nil)
    }

    @Test func bannerClosedAYearAgoComesBack() {
        #expect(invitation(closed: ["year-recap-banner-2025"]) == .banner)
    }

    @Test func storiesSeenInTheFirstVersionLeaveTheBanner() {
        #expect(invitation(closed: ["year-recap-2026"]) == .banner)
    }

    @Test(arguments: [[], ["year-recap-banner-2026"]] as [Set<String>])
    func walletWithoutARecapToShowIsNotInvited(closed: Set<String>) {
        #expect(invitation(to: nil, closed: closed) == nil)
        #expect(invitation(to: recap(receivedCount: 0), closed: closed) == nil)
        #expect(invitation(year: nil, closed: closed) == nil)
        #expect(invitation(year: 2027, closed: closed) == nil)
    }

    #if DEBUG
    @Test func closedBannerLeavesTheStoriesToExploreAlone() async throws {
        let store = YearRecapStore.shared
        let wallet = wallet(id: "recap-closed-mainnet")
        let db = try DatabaseQueue()
        try makeMigrator().migrate(db)
        try await db.write { try wallet.insert($0) }
        let settings = AccountSettingsStore()
        await settings.use(db: db)

        try withDependencies {
            $0.context = .live
            $0[AccountSettingsStore.self] = settings
        } operation: {
            try setUp(features: "", of: store)
            defer { tearDown(store, wallets: wallet) }
            store.keep(recap(), of: wallet)
            let context = AccountContext(source: .constant(wallet))
            #expect(context.yearRecapPromotion != nil)
            #expect(context.yearRecapStoriesYear == 2026)

            context.settings.dismissHomeBanner(id: "year-recap-banner-2026")
            #expect(context.yearRecapPromotion == nil)
            #expect(context.yearRecapCapsuleTitle == nil)
            #expect(!context.shouldInviteToYearRecap)
            #expect(context.yearRecapStoriesYear == 2026)

            try setFeatures(#""yearRecapCapsule""#, of: store)
            #expect(context.yearRecapPromotion == nil)
            #expect(context.yearRecapCapsuleTitle != nil)
            #expect(context.shouldInviteToYearRecap)
            #expect(context.yearRecapStoriesYear == 2026)
        }
    }

    @Test func walletWithoutARecapToShowHasNoStories() throws {
        let store = YearRecapStore.shared
        let quiet = wallet(id: "recap-quiet-mainnet"), testnet = wallet(id: "recap-quiet-testnet")
        try setUp(features: #""yearRecapCapsule""#, of: store)
        defer { tearDown(store, wallets: quiet, testnet) }
        #expect(AccountContext(source: .constant(quiet)).yearRecapStoriesYear == nil)

        store.keep(recap(receivedCount: 0), of: quiet)
        store.keep(recap(), of: testnet)
        #expect(AccountContext(source: .constant(quiet)).yearRecapStoriesYear == nil)
        #expect(AccountContext(source: .constant(testnet)).yearRecapStoriesYear == nil)

        store.keep(recap(), of: quiet)
        #expect(AccountContext(source: .constant(quiet)).yearRecapStoriesYear == 2026)
        E2EYearRecapDate.set(try Date("2027-02-01T12:00:00Z", strategy: .iso8601))
        #expect(AccountContext(source: .constant(quiet)).yearRecapStoriesYear == nil)
    }

    private func wallet(id: String) -> MAccount {
        MAccount(id: id, title: nil, type: .mnemonic, byChain: [.ton: AccountChain(address: id)])
    }

    private func setUp(features: String, of store: YearRecapStore) throws {
        E2EYearRecapDate.set(try Date("2026-12-26T12:00:00Z", strategy: .iso8601))
        try setFeatures(features, of: store)
    }

    private func setFeatures(_ names: String, of store: YearRecapStore) throws {
        ConfigStore.shared.config = try JSONDecoder().decode(ApiUpdate.UpdateConfig.self, from: Data(#"{"enabledFeatures":[\#(names)]}"#.utf8))
        store.walletCore(event: .configChanged)
    }

    private func tearDown(_ store: YearRecapStore, wallets: MAccount...) {
        wallets.forEach { store.walletCore(event: .accountDeleted(accountId: $0.id)) }
        ConfigStore.shared.clean()
        store.walletCore(event: .configChanged)
        UserDefaults.standard.removeObject(forKey: E2EYearRecapDate.userDefaultsKey)
        NotificationCenter.default.post(name: UIApplication.significantTimeChangeNotification, object: nil)
    }
    #endif

    private func invitation(to recap: ApiYearRecap? = recap(), year: Int? = 2026, closed: Set<String> = [],
                            isCapsuleEnabled: Bool = true) -> YearRecapInvitation? {
        YearRecapInvitation(to: recap, year: year, closedBannerIds: closed, isCapsuleEnabled: isCapsuleEnabled)
    }
}

private func recap(receivedCount: Int = 1) -> ApiYearRecap {
    ApiYearRecap(year: 2026, swapCount: 0, topSwapTokenIds: [], sentCount: 0, receivedCount: receivedCount, favoriteChain: nil, giftCount: 5,
                 stakingProfit: nil, peakBalance: nil, balanceHistory: [])
}
