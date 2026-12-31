@testable import AirAsFramework
import Dependencies
import UIComponents
import WalletContext
@testable import WalletCore
import XCTest

@MainActor
final class OperationsRouterTests: XCTestCase {
    override func invokeTest() {
        withDependencies {
            $0.context = .live
        } operation: {
            super.invokeTest()
        }
    }

    func testRetryKeepsAnOrderWhoseFormCannotComeUp() async throws {
        let accountId = "operations-router-test-" + UUID().uuidString
        // A sample clears from the store at once, without the SDK
        let id = "sample-" + UUID().uuidString
        try send(accountId: accountId, [[
            "id": id, "kind": "perpsOrder", "accountId": accountId, "state": "needsAttention", "createdAt": 1, "updatedAt": 1,
            "steps": [["id": "deposit", "state": "done"], ["id": "trade", "state": "failed"]],
            "order": ["kind": "open", "assetId": "hyperliquid:hl:DELISTED", "side": "long", "leverage": 10, "amount": "20"],
            "error": ["code": "order_failed", "message": "order_failed"],
        ]])
        OperationsRouter.shared.retry(operationId: id)
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertNotNil(OperationsStore.shared.operation(id: id))

        OperationsRouter.shared.continue(operationId: id)
        XCTAssertNil(OperationsStore.shared.operation(id: id))
    }

    func testRetryKeepsASwapRouteWhoseFormCannotComeUp() async throws {
        let accountId = "operations-router-test-" + UUID().uuidString
        let id = "sample-" + UUID().uuidString
        // A token the wallet no longer knows, so the swap form can't come up with the route's pair
        let unknownToken = ["tokenId": "ton:EQ-operations-router-unknown-" + UUID().uuidString, "symbol": "GONE"]
        try send(accountId: accountId, [[
            "id": id, "kind": "swapRoute", "accountId": accountId, "state": "needsAttention", "createdAt": 1, "updatedAt": 1,
            "steps": [["id": "hop1", "state": "done"], ["id": "hop2", "state": "failed"]],
            "route": [
                "from": unknownToken, "to": ["tokenId": TONCOIN_TOKEN_ID, "symbol": "TON"],
                "fromAmount": "100", "toAmount": "5", "toMinAmount": "4.8",
            ] as [String: Any],
            "hops": [
                ["from": unknownToken, "to": ["tokenId": TONCOIN_TOKEN_ID, "symbol": "TON"], "fromAmount": "100", "toAmount": "20",
                 "route": "dex", "label": "dedust-router-v2"],
            ] as [[String: Any]],
            "error": ["code": "price_moved", "message": "price_moved"],
        ]])
        OperationsRouter.shared.retry(operationId: id)
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertNotNil(OperationsStore.shared.operation(id: id))

        OperationsRouter.shared.continue(operationId: id)
        XCTAssertNil(OperationsStore.shared.operation(id: id))
    }

    /// A position in profit pays out more than the collateral taken out of it
    func testRetriedReductionTakesOutTheCollateralItAskedFor() throws {
        let reduce = try decodeOrder(["kind": "reduce", "assetId": "hyperliquid:hl:ETH", "amount": "73.8", "withdrawalRequestedAmount": "74.3",
                                      "reducedCollateral": "50"])
        XCTAssertEqual(PerpsOrderPrefill(changing: "120.5", by: reduce).amount, "70.5")
        let older = try decodeOrder(["kind": "reduce", "assetId": "hyperliquid:hl:ETH", "amount": "73.8", "withdrawalRequestedAmount": "50"])
        XCTAssertEqual(PerpsOrderPrefill(changing: "120.5", by: older).amount, "70.5")
        let increase = try decodeOrder(["kind": "increase", "assetId": "hyperliquid:hl:ETH", "amount": "20"])
        XCTAssertEqual(PerpsOrderPrefill(changing: "120.5", by: increase).amount, "140.5")
    }

    func testMarginRetryMustLeavePositiveCollateral() throws {
        let removal = try decodeOrder(["kind": "marginRemoval", "assetId": "hyperliquid:hl:ETH", "amount": "5.000001"])
        XCTAssertNil(PerpsOrderPrefill.marginTarget(changing: "5", by: removal))
        XCTAssertNil(PerpsOrderPrefill.marginTarget(changing: "5.000001", by: removal))
        XCTAssertEqual(PerpsOrderPrefill.marginTarget(changing: "12", by: removal), "6.999999")
    }

    func testRetryUsesTheBudgetUntilTheDepositIsSent() throws {
        let order = try decodeOrder(["kind": "open", "assetId": "eth", "amount": "14.316", "spendBudget": "15",
                                     "deposit": ["tokenId": "ton:native", "symbol": "TON", "amount": "5"]])
        let retry = PerpsOrderPrefill(retrying: order)
        XCTAssertEqual(retry.amount, "15")
        XCTAssertEqual(retry.depositTokenId, "ton:native")
        var sent = order
        sent.deposit?.txHash = "sent"
        let balance = PerpsOrderPrefill(retrying: sent)
        XCTAssertEqual(balance.amount, "14.31")
        XCTAssertTrue(balance.isFromBalance)
        XCTAssertNil(balance.depositTokenId)
    }

    /// The form starts empty and pays from where the stopped order left the funds
    func testRetryOfARouteOrderPaysFromWhereItsFundsAre() throws {
        let nothingMoved = try makeRoutePrefill(steps: ["failed", "pending", "pending"], received: nil)
        XCTAssertEqual(nothingMoved.depositTokenId, "ton-dust")
        XCTAssertNil(nothingMoved.amount)
        XCTAssertEqual(nothingMoved.leverage, 3)

        XCTAssertEqual(try makeRoutePrefill(steps: ["done", "failed", "pending"], received: "9.9").depositTokenId, "toncoin")

        let deposited = try makeRoutePrefill(steps: ["done", "done", "failed"], received: "9.9")
        XCTAssertNil(deposited.depositTokenId)
        XCTAssertTrue(deposited.isFromBalance)
    }

    private func makeRoutePrefill(steps: [String], received: String?) throws -> PerpsOrderPrefill {
        var route: [String: Any] = ["from": ["tokenId": "ton-dust", "symbol": "DUST"], "to": ["tokenId": "toncoin", "symbol": "TON"],
                                    "fromAmount": "100", "toAmount": "10", "toMinAmount": "9.5"]
        route["receivedAmount"] = received
        let operation = try JSONDecoder().decode(ApiOperation.self, from: JSONSerialization.data(withJSONObject: [
            "id": "route", "kind": "futuresRouteOrder", "accountId": "a", "state": "needsAttention", "createdAt": 1, "updatedAt": 1,
            "steps": zip(["swap", "deposit", "trade"], steps).map { ["id": $0, "state": $1] }, "route": route,
            "order": ["kind": "open", "assetId": "eth", "side": "long", "leverage": 3, "price": "2000"] as [String: Any],
        ] as [String: Any]))
        return PerpsOrderPrefill(retrying: operation, paidBy: try XCTUnwrap(operation.futuresRouteOrder))
    }

    private func decodeOrder(_ order: [String: Any]) throws -> ApiOperation.PerpsOrder {
        try JSONDecoder().decode(ApiOperation.PerpsOrder.self, from: JSONSerialization.data(withJSONObject: order))
    }

    private func send(accountId: String, _ operations: [[String: Any]]) throws {
        let data = try JSONSerialization.data(withJSONObject: ["accountId": accountId, "operations": operations])
        OperationsStore.shared.walletCore(event: .updateOperations(try JSONDecoder().decode(ApiUpdate.UpdateOperations.self, from: data)))
    }
}
