import WalletContext
@testable import WalletCore
import XCTest
@testable import UIComponents

/// DUST to USDC through TON: DUST to TON on DeDust, then TON to USDC through Changelly
@MainActor
final class SwapRouteOperationDisplayTests: XCTestCase {
    func testRouteReadsAsItsHopsGo() throws {
        let running = try XCTUnwrap(OperationDisplayAdapter.make(makeOperation(state: "running", steps: ["done", "running"])))
        XCTAssertEqual(running.phase, .inProgress)
        XCTAssertEqual(running.title, L10n.swapRouteTitleInProgress(from: "DUST", to: "USDC"))
        XCTAssertEqual(running.subtitle, "DUST → TON → USDC")
        XCTAssertEqual(running.status, L10n.swapRouteHopInProgress(from: "TON", to: "USDC"))
        XCTAssertNil(running.actionTitle)
        XCTAssertEqual(running.steps.map(\.title), ["DUST → TON", "TON → USDC"])
        XCTAssertEqual(running.steps.map(\.state), [.done, .active])
        // The venue, and the amounts once the hop knows them
        let swapped = PerpsFormatting.quantity("100", symbol: "DUST") + " → " + PerpsFormatting.quantity("20", symbol: "TON")
        XCTAssertEqual(running.steps.map(\.detail), ["DeDust · " + swapped, "Changelly · " + PerpsFormatting.quantity("19.7", symbol: "TON")])

        let authorizing = try XCTUnwrap(OperationDisplayAdapter.make(makeOperation(state: "needsAuthorization", steps: ["done", "pending"])))
        XCTAssertEqual(authorizing.phase, .needsAction)
        XCTAssertEqual(authorizing.title, L10n.swapRouteTitleInProgress(from: "DUST", to: "USDC"))
        XCTAssertEqual(authorizing.status, lang("$swap_route_needs_confirmation"))
        XCTAssertEqual(authorizing.actionTitle, lang("Continue"))

        let completed = try XCTUnwrap(OperationDisplayAdapter.make(makeOperation(state: "completed", steps: ["done", "done"],
                                                                                   receivedAmount: "4.9")))
        XCTAssertEqual(completed.title, L10n.swapRouteTitleCompleted(from: "DUST", to: "USDC"))
        XCTAssertEqual(completed.status, PerpsFormatting.quantity("4.9", symbol: "USDC"))
    }

    func testStoppedRouteTellsWhyAndWhereItsFundsAre() throws {
        // A later hop stopped, so the funds are where the hop before it left them
        let moved = try XCTUnwrap(OperationDisplayAdapter.make(makeOperation(state: "needsAttention", steps: ["done", "failed"],
                                                                               error: "price_moved")))
        XCTAssertEqual(moved.phase, .failed)
        XCTAssertFalse(moved.isOutcomeUnknown)
        XCTAssertEqual(moved.title, L10n.swapRouteTitleFailed(from: "DUST", to: "USDC"))
        XCTAssertEqual(moved.status, lang("$swap_route_price_moved") + " "
            + L10n.swapRouteFunds(amount: PerpsFormatting.quantity("20", symbol: "TON")))

        // Nothing moved, so only the reason is told
        let notSent = try XCTUnwrap(OperationDisplayAdapter.make(makeOperation(state: "failed", steps: ["failed", "pending"],
                                                                                 error: "route_not_sent", hops: [dedustHop(), changellyHop()])))
        XCTAssertEqual(notSent.status, lang("$swap_route_not_sent"))

        let notArrived = try XCTUnwrap(OperationDisplayAdapter.make(makeOperation(state: "needsAttention", steps: ["done", "failed"],
                                                                                    error: "hop_not_arrived")))
        XCTAssertEqual(notArrived.phase, .failed)
        XCTAssertEqual(notArrived.status, lang("$swap_route_hop_not_arrived"))

        let fundsUnknown = try XCTUnwrap(OperationDisplayAdapter.make(makeOperation(state: "needsAttention", steps: ["done", "failed"],
                                                                                      error: "hop_funds_unknown")))
        XCTAssertEqual(fundsUnknown.status, lang("$swap_route_hop_not_sent"))

        let unknown = try XCTUnwrap(OperationDisplayAdapter.make(makeOperation(state: "needsAttention", steps: ["done", "failed"],
                                                                                 error: "future_code")))
        XCTAssertEqual(unknown.status, lang("$swap_route_stopped") + " "
            + L10n.swapRouteFunds(amount: PerpsFormatting.quantity("20", symbol: "TON")))

        // One that may have gone through reads as while it ran, and offers no Retry
        let uncertain = try XCTUnwrap(OperationDisplayAdapter.make(makeOperation(state: "needsAttention", steps: ["done", "failed"],
                                                                                   error: "hop_uncertain")))
        XCTAssertTrue(uncertain.isOutcomeUnknown)
        XCTAssertEqual(uncertain.title, L10n.swapRouteTitleInProgress(from: "DUST", to: "USDC"))
        XCTAssertNil(uncertain.actionTitle)
        // Nor does it point to funds, as the hop may have spent what the hop before it delivered
        XCTAssertEqual(uncertain.status, lang("$swap_route_hop_uncertain"))
    }

    func testRouteAmountsHideWhileSensitiveDataIsHidden() throws {
        let completed = try XCTUnwrap(OperationDisplayAdapter.make(
            makeOperation(state: "completed", steps: ["done", "done"], receivedAmount: "4.9"), hidesAmounts: true))
        XCTAssertEqual(completed.status, "*** USDC")

        let moved = try XCTUnwrap(OperationDisplayAdapter.make(
            makeOperation(state: "needsAttention", steps: ["done", "failed"], error: "price_moved"), hidesAmounts: true))
        XCTAssertEqual(moved.status, lang("$swap_route_price_moved") + " " + L10n.swapRouteFunds(amount: "*** TON"))
        XCTAssertEqual(moved.steps.map(\.detail), ["DeDust · *** DUST → *** TON", "Changelly · *** TON"])

        // What tells no amount reads as while amounts show
        let running = try XCTUnwrap(OperationDisplayAdapter.make(
            makeOperation(state: "running", steps: ["done", "running"]), hidesAmounts: true))
        XCTAssertEqual(running.subtitle, "DUST → TON → USDC")
        XCTAssertEqual(running.status, L10n.swapRouteHopInProgress(from: "TON", to: "USDC"))
        XCTAssertEqual(running.steps.map(\.title), ["DUST → TON", "TON → USDC"])
    }

    func testRouteShowsOnThePagesOfItsTokens() throws {
        let operation = try makeOperation(state: "running", steps: ["done", "running"])
        XCTAssertTrue(OperationDisplayAdapter.movesToken(operation, tokenId: "ton:dust"))
        XCTAssertTrue(OperationDisplayAdapter.movesToken(operation, tokenId: "ethereum:usdc"))
        XCTAssertFalse(OperationDisplayAdapter.movesToken(operation, tokenId: TONCOIN_TOKEN_ID))
    }

    private func makeOperation(state: String, steps: [String], error: String? = nil, receivedAmount: String? = nil,
                               hops: [[String: Any]]? = nil) throws -> ApiOperation {
        var route: [String: Any] = [
            "from": ["tokenId": "ton:dust", "symbol": "DUST"], "to": ["tokenId": "ethereum:usdc", "symbol": "USDC"],
            "fromAmount": "100", "toAmount": "5", "toMinAmount": "4.8",
        ]
        if let receivedAmount { route["receivedAmount"] = receivedAmount }
        var object: [String: Any] = [
            "id": "route", "kind": "swapRoute", "accountId": "account", "state": state, "createdAt": 1, "updatedAt": 1,
            "steps": zip(["hop1", "hop2"], steps).map { ["id": $0, "state": $1] },
            "route": route,
            "hops": hops ?? [dedustHop(toAmount: "20"), changellyHop(fromAmount: "19.7")],
        ]
        if let error { object["error"] = ["code": error, "message": error] }
        return try JSONDecoder().decode(ApiOperation.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func dedustHop(toAmount: String? = nil) -> [String: Any] {
        var hop: [String: Any] = [
            "from": ["tokenId": "ton:dust", "symbol": "DUST"], "to": ["tokenId": TONCOIN_TOKEN_ID, "symbol": "TON"],
            "fromAmount": "100", "route": "dex", "label": "dedust-router-v2",
        ]
        if let toAmount { hop["toAmount"] = toAmount }
        return hop
    }

    private func changellyHop(fromAmount: String? = nil) -> [String: Any] {
        var hop: [String: Any] = [
            "from": ["tokenId": TONCOIN_TOKEN_ID, "symbol": "TON"], "to": ["tokenId": "ethereum:usdc", "symbol": "USDC"],
            "route": "cex", "label": "changelly",
        ]
        if let fromAmount { hop["fromAmount"] = fromAmount }
        return hop
    }
}
