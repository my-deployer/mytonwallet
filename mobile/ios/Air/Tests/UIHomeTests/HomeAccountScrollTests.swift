import Dependencies
import GRDB
import UIEarn
import UIKit
import WalletContext
import WalletResources
import XCTest
@testable import UIHome
@testable import WalletCore

@MainActor
final class HomeAccountScrollTests: XCTestCase {
    override func invokeTest() {
        withDependencies { $0.context = .live } operation: { super.invokeTest() }
    }

    func testFirstPresentationPreservesAnUnfinishedPull() async throws {
        _ = WalletResourcesBundle.bundle.load()
        let database = try DatabaseQueue()
        try makeMigrator().migrate(database)
        let account = MAccount(id: "15024-mainnet", title: "Home", type: .view,
                               byChain: [.ton: .init(address: "home-fixture")])
        try await database.write { db in
            try account.insert(db)
            try _ActivityStore.AccountState(accountId: account.id, byId: [:], idsMain: [],
                idsByTokenId: [:], isMainHistoryEndReached: true, isHistoryEndReachedByTokenId: [:]).insert(db)
        }
        SettingsStore.liveValue.use(db: database)
        await _ActivityStore.shared.use(db: database)
        defer { SettingsStore.liveValue.clean() }

        try await withDependencies {
            $0.accountStore = .makePreview(accounts: [account], selectedAccountId: account.id)
        } operation: {
            _ = EarnVM.sharedTon
            let home = HomeVC(accountSource: .accountId(account.id), rootNavigationStyle: .topTabsNavigationBar)
            home.view.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
            home.viewIsAppearing(false)
            await withCheckedContinuation { continuation in
                home.applyContentReplacementSnapshot(home.makeSnapshot(), completion: { continuation.resume() })
            }
            let list = home.collectionView
            XCTAssertNil(home.activityAccountContext)
            XCTAssertTrue(home.headerViewModel.isCollapsed)

            await home.changeAccountTo(accountId: account.id, isNew: false)

            // The pull has crossed the expansion threshold, but the finger is still down
            let top = -list.adjustedContentInset.top
            list.contentOffset.y = top - 45
            home.headerViewModel.state = .expanded
            home.scrollViewDidScroll(list)
            XCTAssertEqual(list.contentInset.top, 0)
            XCTAssertEqual(list.contentOffset.y, top - 45, accuracy: 0.5)

            for _ in 0..<200 where home.activityAccountContext == nil || home.isCommittingAccount {
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertEqual(home.activityAccountContext?.accountId, account.id)
            XCTAssertFalse(home.isCommittingAccount)
            home.scrollViewDidScroll(list)
            XCTAssertLessThanOrEqual(list.contentOffset.y, top - 30 + 0.5)
            XCTAssertFalse(home.headerViewModel.isCollapsed)

            var target = list.contentOffset
            home.scrollViewWillEndDragging(list, withVelocity: .zero, targetContentOffset: &target)
            XCTAssertEqual(target.y, top - 30, accuracy: 0.5)
        }
    }
}
