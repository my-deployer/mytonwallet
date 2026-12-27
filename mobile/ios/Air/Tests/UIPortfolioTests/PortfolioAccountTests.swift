import Dependencies
import Foundation
import IssueReportingTestSupport
import WalletContext
import WalletResources
import XCTest
@testable import UIPortfolio
@testable import WalletCore

@MainActor
final class PortfolioAccountTests: XCTestCase {
    func testStackedPortfoliosDropThePreviousWalletHistoryEvenWhenRefreshFails() async throws {
        _ = WalletResourcesBundle.bundle.load()
        let first = MAccount(id: UUID().uuidString, title: nil, type: .view, byChain: [.ton: .init(address: "first")])
        let second = MAccount(id: UUID().uuidString, title: nil, type: .view, byChain: [.ton: .init(address: "second")])
        let accounts = _AccountStore.makePreview(accounts: [first, second], selectedAccountId: first.id)
        defer { accounts.clean() }

        // The SDK is offline in package tests. Only the first wallet has cached history.
        let directory = URL.cachesDirectory.appending(components: "air", "portfolio-history")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let file = directory.appendingPathComponent("v1_\(first.id)_mainnet_USD_3M_1d.json")
        let history = #"{"status":"ok","base":"USD","density":"1d","points":[[1700000000,30],[1700086400,42]]}"#
        let cache = """
        {"storedAt":\(Date().timeIntervalSinceReferenceDate),"responses":{"netWorth":\(history),"pnl":\(history),"pnlCumulative":\(history)}}
        """
        try Data(cache.utf8).write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }

        try await withDependencies {
            $0.context = .live
            $0.accountStore = accounts
        } operation: {
            BalancesStore.for(accountId: first.id).replace(chain: .ton, balances: [TON_USDT_TOKEN_ID: 42_000_000])
            BalancesStore.for(accountId: second.id).replace(chain: .ton, balances: [TON_USDT_TOKEN_ID: 7_000_000])
            let covered = PortfolioVM(accountContext: AccountContext(source: .current))
            let visible = PortfolioVM(accountContext: AccountContext(source: .current))
            let fixed = PortfolioVM(accountContext: AccountContext(accountId: first.id))
            let pages = [covered, visible, fixed]
            for page in pages { page.loadIfNeeded() }
            try await waitUntil {
                pages.allSatisfy { $0.overview.dateRangeText != nil && !$0.isRefreshing && $0.accountContext.balanceUsd == 42 }
            }

            accounts.activateAccountInteractively(accountId: second.id)
            try await waitUntil { [covered, visible].allSatisfy { $0.accountContext.balanceUsd == 7 && $0.hasError } }
            for page in [covered, visible] {
                XCTAssertNil(page.responses)
                XCTAssertNil(page.overview.dateRangeText)
            }
            XCTAssertEqual(fixed.accountContext.balanceUsd, 42)
            XCTAssertNotNil(fixed.overview.dateRangeText)
        }
    }

    private func waitUntil(file: StaticString = #filePath, line: UInt = #line, _ condition: () -> Bool) async throws {
        for _ in 0..<100 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertTrue(condition(), file: file, line: line)
    }
}
