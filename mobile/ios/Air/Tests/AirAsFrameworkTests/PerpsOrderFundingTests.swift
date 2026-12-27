import Dependencies
import GRDB
import UIComponents
import UIKit
import XCTest
@testable import UIToken
import WalletContext
@testable import WalletCore
import WalletResources
@testable import AirAsFramework

@MainActor
final class PerpsOrderFundingTests: XCTestCase {
    private static let assetId = "hyperliquid:hl:BTC"

    override func invokeTest() {
        withDependencies { $0.context = .live } operation: { super.invokeTest() }
    }

    func testAChangedAmountKeepsTheFuturesBalanceThatCoversItOnceAnEmptyCatalogueIsRead() async throws {
        try await verifySource(knownUsdc: 0, spendable: "100", laterSpendable: "50", isAmountChanged: true, expected: .balance)
    }

    func testUsdcThatComesInPaysForAChangedAmountOnceItsSourceDoesNotCoverIt() async throws {
        try await verifySource(knownUsdc: 0, spendable: "100", isAmountChanged: true, expected: .bridge)
    }

    func testAnUnchangedAmountFollowsTheBalances() async throws {
        try await verifySource(knownUsdc: 0, spendable: "100", isAmountChanged: false, expected: .bridge)
    }

    func testAnEditPaysFromASmallFuturesBalanceWhereTheWalletHasNothing() async throws {
        try await verifySource(knownUsdc: 0, spendable: "0.2", isAmountChanged: true, laterUsdc: 0, expected: .balance)
    }

    func testAnAmountChangedBeforeTheBalancesGetsTheirSource() async throws {
        try await verifySource(knownUsdc: nil, spendable: "100", isAmountChanged: true, expected: .bridge)
    }

    /// The form opens with `knownUsdc` in the wallet, or before its balances, its amount goes from $100 to $150, and then the
    /// wallet holds `laterUsdc` and the Futures balance `laterSpendable`
    private func verifySource(knownUsdc: Int?, spendable initial: String, laterSpendable: String = "0", isAmountChanged: Bool,
                              laterUsdc: Int = 500, expected: ApiPerpsFundingSource) async throws {
        _ = WalletResourcesBundle.bundle.load()
        let database = try DatabaseQueue()
        try makeMigrator().migrate(database)
        let account = MAccount(id: "1-mainnet", title: "Wallet", type: .mnemonic,
                               byChain: [.arbitrum: .init(address: "0x1234")])
        try await database.write { try account.insert($0) }
        let accounts = _AccountStore(db: database)
        _ = try await accounts.accountForActivation(accountId: account.id)
        let market = try decode(ApiPerpsMarketSnapshot.self, """
        {"assets":[{"id":"\(Self.assetId)","name":"BTC","symbol":"BTC","dex":"","szDecimals":4,"maxLeverage":40,
          "tradingAvailability":{"isAvailable":true},"context":{"markPx":"2000"}}],"assetsFetchedAt":0}
        """)
        var spendable = initial
        let balances = _BalancesStore.shared.for(accountId: account.id)
        balances.replaceAll(byChain: knownUsdc.map { [.arbitrum: [PerpsSDKAdapter.usdc.tokenId: .init($0)]] } ?? [:])
        defer { balances.replaceAll(byChain: [:]) }
        var drafts: [ApiPerpsDraft] = []
        var catalogueReads = 0
        var client = PerpsClient()
        client.supported = { true }
        client.marketSnapshot = { market }
        client.positions = { [self] _ in try snapshot(spendable: spendable) }
        client.depositAssets = {
            catalogueReads += 1
            return []
        }
        client.preview = { _, draft in
            drafts.append(draft)
            throw DisplayError(text: "No quote")
        }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in },
                               loadDismissedStatuses: { [] }, saveDismissedStatuses: { _ in })
        await store.refresh(accountId: account.id, includesHistory: false)

        try await withDependencies { $0.accountStore = accounts } operation: {
            let position = try XCTUnwrap(store.snapshots[account.id]?.positions.first)
            let controller = PerpsCoordinator(accountId: account.id, store: store)
                .makeOrder(asset: try XCTUnwrap(market.assets.first), side: .long, position: position)
            controller.loadViewIfNeeded()
            try await waitUntil { catalogueReads == 1 && drafts.last?.funding == .balance }

            if isAmountChanged {
                let field = try XCTUnwrap(descendants(controller.view).compactMap { $0 as? TradeTextField }.first)
                field.onChange?(.init(text: "150"))
                try await waitUntil { drafts.last?.amount == "150" }
            }
            balances.replace(chain: .arbitrum, balances: [PerpsSDKAdapter.usdc.tokenId: .init(laterUsdc * 1_000_000)])
            spendable = laterSpendable
            await store.refresh(accountId: account.id, includesHistory: false)
            XCTAssertEqual(store.snapshots[account.id]?.spendableUsdcByDex?[""], laterSpendable)
            try await Task.sleep(for: .milliseconds(500))
            XCTAssertEqual(drafts.last?.funding ?? .bridge, expected)
        }
    }

    private func descendants(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + descendants($0) } }

    private func waitUntil(_ condition: () -> Bool) async throws {
        for _ in 0..<150 where !condition() { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(condition())
    }

    private func snapshot(spendable: String) throws -> ApiPerpsAccountSnapshot {
        try decode(ApiPerpsAccountSnapshot.self, """
        {"tradingAvailability":{"isAvailable":true},"spendableUsdcByDex":{"":"\(spendable)"},
         "positions":[{"id":"wallet/btc","assetId":"\(Self.assetId)","dex":"","side":"long","size":"0.5",
           "collateral":"100","equity":"125","returnOnEquity":"0.25","funding":"0.3",
           "raw":{"coin":"BTC","entryPx":"2000","liquidationPx":"1800","leverage":{"type":"isolated","value":10},
             "marginUsed":"125","positionValue":"1000","returnOnEquity":"0.25","szi":"0.5","unrealizedPnl":"25"}}],
         "totalEquity":"125","totalPnl":"25","timestamp":0,"unavailableDexs":[]}
        """)
    }

    private func decode<Value: Decodable>(_ type: Value.Type, _ json: String) throws -> Value {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }
}
