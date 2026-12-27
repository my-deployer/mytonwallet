import WalletContext
@testable import WalletCore
import XCTest
@testable import UIComponents

/// 2x Long ETH paid with 100 DUST, which swap to TON first
@MainActor
final class FuturesRouteOrderDisplayTests: XCTestCase {
    private var previousConfig: ApiUpdate.UpdateConfig?

    override func setUpWithError() throws {
        try super.setUpWithError()
        let config = try JSONDecoder().decode(ApiUpdate.UpdateConfig.self, from: Data(#"{"isFuturesEnabled":true}"#.utf8))
        MainActor.assumeIsolated {
            previousConfig = ConfigStore.shared.config
            ConfigStore.shared.config = config
        }
    }

    override func tearDown() {
        MainActor.assumeIsolated { ConfigStore.shared.config = previousConfig }
        super.tearDown()
    }

    func testOrderReadsAsItsStepsGo() throws {
        let swapping = try make(state: "running", steps: ["running", "pending", "pending"])
        XCTAssertEqual(swapping.phase, .inProgress)
        XCTAssertEqual(swapping.title, L10n.openingLeverageSideAsset(leverage: "2x", side: lang("$perps_feedback_long"), asset: "ETH"))
        XCTAssertTrue(swapping.subtitle.hasPrefix("DUST → TON → "))
        XCTAssertEqual(swapping.status, L10n.swapRouteHopInProgress(from: "DUST", to: "TON"))
        XCTAssertEqual(swapping.steps.map(\.title), ["DUST → TON", lang("PerpsDeposit"), lang("$futures_operation_open")])
        XCTAssertEqual(swapping.steps.map(\.state), [.active, .pending, .pending])

        XCTAssertEqual(try make(state: "running", steps: ["done", "pending", "pending"], received: "9.9").status,
                       lang("$operation_step_deposit"))
        XCTAssertEqual(try make(state: "waiting", steps: ["done", "running", "pending"], received: "9.9").status,
                       lang("$operation_step_arrival"))
        XCTAssertEqual(try make(state: "running", steps: ["done", "done", "running"], received: "9.9").status,
                       lang("$operation_step_order"))

        let authorizing = try make(state: "needsAuthorization", steps: ["done", "pending", "pending"], received: "9.9")
        XCTAssertEqual(authorizing.phase, .needsAction)
        XCTAssertEqual(authorizing.status, lang("$operation_step_authorize"))
        XCTAssertEqual(authorizing.actionTitle, lang("Continue"))

        let completed = try make(kind: "increase", state: "completed", steps: ["done", "done", "done"], received: "9.9", amount: "19")
        XCTAssertEqual(completed.title, lang("Position Increased"))
        XCTAssertEqual(completed.status, PerpsFormatting.quantity("19", symbol: "USDC"))
    }

    func testOrderFilledInPartTellsNoAmount() throws {
        let label = "ETH".leftToRightIsolated + " " + L10n.perpsLeverageDirection(leverage: "2", direction: lang("Long"))
        for isPartialFill in [true, false] {
            let order = try make(state: "completed", steps: ["done", "done", "done"], received: "9.9", amount: "19",
                                 result: ["orderId": 7, "filledSize": "0.005", "isPartialFill": isPartialFill])
            let detail = try XCTUnwrap(order.steps.last?.detail)
            XCTAssertEqual(order.status, isPartialFill ? label : PerpsFormatting.quantity("19", symbol: "USDC"))
            XCTAssertEqual(detail == label, isPartialFill)
        }
    }

    func testStoppedOrderTellsWhereItsFundsAre() throws {
        // The swap delivered and the price left what the user confirmed, so the coin stayed in the wallet
        let moved = try make(state: "needsAttention", steps: ["done", "failed", "pending"], received: "9.9", error: "price_moved")
        XCTAssertEqual(moved.phase, .failed)
        XCTAssertEqual(moved.title, lang("Position Didn't Open"))
        XCTAssertEqual(moved.status, lang("$futures_route_price_moved") + " "
            + L10n.swapRouteFunds(amount: PerpsFormatting.quantity("9.9", symbol: "TON")))

        // The swap was refunded, so the token is where it was
        let refunded = try make(state: "needsAttention", steps: ["failed", "pending", "pending"], error: "hop_failed")
        XCTAssertEqual(refunded.status, lang("$swap_route_hop_failed") + " "
            + L10n.swapRouteFunds(amount: PerpsFormatting.quantity("100", symbol: "DUST")))

        // Nothing moved
        XCTAssertEqual(try make(state: "failed", steps: ["failed", "pending", "pending"], error: "route_not_sent").status,
                       lang("$swap_route_not_sent"))

        // The deposit arrived and the order did not go through
        XCTAssertEqual(try make(kind: "increase", state: "needsAttention", steps: ["done", "done", "failed"], received: "9.9",
                                error: "order_failed").status, lang("$perps_operation_in_balance"))
    }

    func testOrderThatMayHaveGoneThroughOffersNoAction() throws {
        let uncertain = try make(state: "needsAttention", steps: ["done", "failed", "pending"], received: "9.9", error: "deposit_uncertain")
        XCTAssertTrue(uncertain.isOutcomeUnknown)
        XCTAssertEqual(uncertain.title, L10n.openingLeverageSideAsset(leverage: "2x", side: lang("$perps_feedback_long"), asset: "ETH"))
        XCTAssertEqual(uncertain.status, lang("$operation_check_activity"))
        XCTAssertNil(uncertain.actionTitle)
    }

    func testAmountsHideWhileSensitiveDataIsHidden() throws {
        let moved = try XCTUnwrap(OperationDisplayAdapter.make(
            makeOperation(state: "needsAttention", steps: ["done", "failed", "pending"], received: "9.9", error: "price_moved"),
            hidesAmounts: true))
        XCTAssertEqual(moved.status, lang("$futures_route_price_moved") + " " + L10n.swapRouteFunds(amount: "*** TON"))
        XCTAssertEqual(moved.steps.first?.detail, "*** DUST → *** TON")
    }

    func testTheOrderARoutePaidForHasNoBannerOfItsOwn() throws {
        let accountId = "route-order-test-" + UUID().uuidString
        let nested: [String: Any] = [
            "id": "nested", "kind": "perpsOrder", "accountId": accountId, "state": "running", "createdAt": 5, "updatedAt": 5,
            "steps": [["id": "deposit", "state": "running"], ["id": "trade", "state": "pending"]],
            "order": ["kind": "open", "assetId": "eth", "amount": "19", "route": ["operationId": "route"]] as [String: Any],
        ]
        let route = makeObject(accountId: accountId, state: "running", steps: ["done", "running", "pending"], received: "9.9")
        let data = try JSONSerialization.data(withJSONObject: ["accountId": accountId, "operations": [nested, route]])
        OperationsStore.shared.walletCore(event: .updateOperations(try JSONDecoder().decode(ApiUpdate.UpdateOperations.self, from: data)))
        XCTAssertEqual(OperationsPresentation.shared.makeBanners(accountId: accountId).map(\.id), ["route"])
        XCTAssertTrue(PerpsTradeActivity.makeOperations(accountId: accountId).isEmpty)
    }

    func testAStoppedOrderKeepsItsBannerThroughAnOrderOfAnotherMarket() throws {
        for (market, banners) in [("hyperliquid:hl:BTC", ["later", "route"]), ("hyperliquid:hl:ETH", ["later"])] {
            let accountId = "route-order-test-" + UUID().uuidString
            let stopped = makeObject(accountId: accountId, state: "failed", steps: ["done", "failed", "pending"], received: "9.9",
                                     error: "open_not_sent")
            var later = makeObject(accountId: accountId, state: "running", steps: ["running", "pending", "pending"])
            later["id"] = "later"
            later["createdAt"] = 5
            var order = try XCTUnwrap(later["order"] as? [String: Any])
            order["assetId"] = market
            later["order"] = order
            let data = try JSONSerialization.data(withJSONObject: ["accountId": accountId, "operations": [stopped, later]])
            OperationsStore.shared.walletCore(event: .updateOperations(try JSONDecoder().decode(ApiUpdate.UpdateOperations.self, from: data)))
            XCTAssertEqual(OperationsPresentation.shared.makeBanners(accountId: accountId).map(\.id), banners, market)
        }
    }

    func testActivityLeavesOutTheUnsentOrderOfARouteThatSwapped() throws {
        let accountId = "route-order-test-" + UUID().uuidString
        func unsent(_ id: String, route: [String: Any]?) -> [String: Any] {
            var order: [String: Any] = ["kind": "open", "assetId": "eth", "side": "long", "leverage": 2, "amount": "19"]
            order["route"] = route
            return ["id": id, "kind": "perpsOrder", "accountId": accountId, "state": "failed", "createdAt": 5, "updatedAt": 5,
                    "steps": [["id": "trade", "state": "failed"]], "order": order, "error": ["code": "not_sent", "message": ""]]
        }
        let operations = [unsent("nested", route: ["operationId": "route"]), unsent("direct", route: nil)]
        let data = try JSONSerialization.data(withJSONObject: ["accountId": accountId, "operations": operations])
        OperationsStore.shared.walletCore(event: .updateOperations(try JSONDecoder().decode(ApiUpdate.UpdateOperations.self, from: data)))
        XCTAssertEqual(PerpsTradeActivity.makeOperations(accountId: accountId).map(\.id), ["direct"])
    }

    func testBothTokensOfTheSwapShowTheOrder() throws {
        let operation = try makeOperation(state: "running", steps: ["running", "pending", "pending"])
        XCTAssertTrue(OperationDisplayAdapter.movesToken(operation, tokenId: "ton-dust"))
        XCTAssertTrue(OperationDisplayAdapter.movesToken(operation, tokenId: "toncoin"))
        XCTAssertFalse(OperationDisplayAdapter.movesToken(operation, tokenId: PerpsFormatting.usdc.tokenId))
    }

    private func make(kind: String = "open", state: String, steps: [String], received: String? = nil, amount: String? = nil,
                      result: [String: Any]? = nil, error: String? = nil) throws -> OperationDisplayData {
        try XCTUnwrap(OperationDisplayAdapter.make(
            makeOperation(kind: kind, state: state, steps: steps, received: received, amount: amount, result: result, error: error)))
    }

    private func makeOperation(kind: String = "open", state: String, steps: [String], received: String? = nil, amount: String? = nil,
                               result: [String: Any]? = nil, error: String? = nil) throws -> ApiOperation {
        let object = makeObject(kind: kind, state: state, steps: steps, received: received, amount: amount, result: result, error: error)
        return try JSONDecoder().decode(ApiOperation.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func makeObject(accountId: String = "a", kind: String = "open", state: String, steps: [String], received: String? = nil,
                            amount: String? = nil, result: [String: Any]? = nil, error: String? = nil) -> [String: Any] {
        var route: [String: Any] = [
            "from": ["tokenId": "ton-dust", "symbol": "DUST"], "to": ["tokenId": "toncoin", "symbol": "TON"],
            "fromAmount": "100", "toAmount": "10", "toMinAmount": "9.5",
        ]
        route["receivedAmount"] = received
        var order: [String: Any] = ["kind": kind, "assetId": "hyperliquid:hl:ETH", "side": "long", "leverage": 2, "price": "2000"]
        order["amount"] = amount
        order["result"] = result
        var object: [String: Any] = [
            "id": "route", "kind": "futuresRouteOrder", "accountId": accountId, "state": state, "createdAt": 4, "updatedAt": 4,
            "steps": zip(["swap", "deposit", "trade"], steps).map { ["id": $0, "state": $1] }, "route": route, "order": order,
        ]
        if let error { object["error"] = ["code": error, "message": error] }
        return object
    }
}
