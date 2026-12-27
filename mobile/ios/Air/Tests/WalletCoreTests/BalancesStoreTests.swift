import Foundation
import GRDB
import Perception
import WalletContext
import WalletCoreTypes
import XCTest
@testable import WalletCore

@MainActor
final class BalancesStoreTests: XCTestCase {
    func testBalanceObserversRunOnMainThread() async throws {
        let db = try DatabaseQueue()
        try makeMigrator().migrate(db)
        let accountId = UUID().uuidString
        try await db.write { db in
            try MAccount(id: accountId, title: nil, type: .view, byChain: [.ton: AccountChain(address: "test")]).insert(db)
            try MAccountBalances(accountId: accountId, chain: .ton, balances: [TONCOIN_TOKEN_ID: 1], updatedAt: .now).insert(db)
        }

        let store = _BalancesStore()
        let account = store.for(accountId: accountId)
        func observeChange(_ description: String) -> XCTestExpectation {
            let change = expectation(description: description)
            withPerceptionTracking {
                _ = account.balances
            } onChange: {
                XCTAssertTrue(Thread.isMainThread, description)
                change.fulfill()
            }
            return change
        }

        let restored = observeChange("Restore cached balances")
        await store.use(db: db)
        defer { WalletCoreData.remove(observer: store) }
        await fulfillment(of: [restored], timeout: 2)
        XCTAssertEqual(account.balances[TONCOIN_TOKEN_ID], 1)

        let updated = observeChange("Receive a balance update")
        let update = ApiUpdate.UpdateBalances(accountId: accountId, chain: .ton, balances: [TONCOIN_TOKEN_ID: 2])
        await Task.detached {
            await store.walletCore(event: .updateBalances(update))
        }.value
        await fulfillment(of: [updated], timeout: 2)
        XCTAssertEqual(account.balances[TONCOIN_TOKEN_ID], 2)

        let deleted = observeChange("Clear balances on account deletion")
        store.walletCore(event: .accountDeleted(accountId: accountId))
        await fulfillment(of: [deleted], timeout: 2)
        XCTAssertTrue(account.balances.isEmpty)
    }
}
