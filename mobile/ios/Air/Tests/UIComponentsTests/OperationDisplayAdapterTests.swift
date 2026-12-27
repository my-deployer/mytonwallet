import WalletContext
@testable import WalletCore
import WalletResources
import WebKit
import XCTest
@testable import UIComponents

private let SAMPLE_ADDON_KIND = "sampleAddonOperation"

@MainActor
final class OperationDisplayAdapterTests: XCTestCase {
    private var previousConfig: ApiUpdate.UpdateConfig?

    /// An add-on's kind that reads as its state and steps, for the toast and the sections, and names all its steps but the last
    private static let sampleKind: Void = OperationDisplayAdapter.addonKinds.install(.init(
        kind: SAMPLE_ADDON_KIND, makeStepTitle: { ["deposit": "Deposit", "arrival": "Arrival", "buy": "Buy"][$0] }
    ) { operation in
        OperationDisplayData(id: operation.id, phase: OperationDisplayAdapter.makePhase(operation.state), title: operation.id,
                             subtitle: "", status: "", progress: OperationDisplayAdapter.makeProgress(operation))
    })

    override func setUpWithError() throws {
        try super.setUpWithError()
        MainActor.assumeIsolated {
            _ = Self.sampleKind
            previousConfig = ConfigStore.shared.config
        }
    }

    override func tearDown() {
        MainActor.assumeIsolated { ConfigStore.shared.config = previousConfig }
        super.tearDown()
    }

    func testKindThisVersionCantShowIsLeftOut() throws {
        let operation = try makeOperation(kind: "chainedSwap", state: "running", steps: ["running"])
        XCTAssertNil(OperationDisplayAdapter.make(operation))
    }

    /// The worked examples E1-E9 of the plan's states, which every platform's tests share
    func testStepsShowWhereTheOperationStands() throws {
        let examples: [(state: String, error: String?, steps: [String], expected: [OperationDisplayData.Step.State])] = [
            ("running", nil, ["running", "pending", "pending", "pending"], [.active, .pending, .pending, .pending]),
            ("waiting", nil, ["done", "running", "pending", "pending"], [.done, .active, .pending, .pending]),
            ("needsAuthorization", nil, ["done", "done", "running", "pending"], [.done, .done, .needsAction, .pending]),
            ("running", nil, ["done", "done", "done", "running"], [.done, .done, .done, .active]),
            ("needsAttention", "buy_uncertain", ["done", "done", "done", "failed"], [.done, .done, .done, .unknown]),
            ("needsAttention", "price_moved", ["done", "done", "failed", "pending"], [.done, .done, .failed, .pending]),
            ("failed", "deposit_failed", ["failed", "failed", "pending", "pending"], [.failed, .pending, .pending, .pending]),
            ("completed", nil, ["done", "done", "done", "done"], [.done, .done, .done, .done]),
            ("needsAttention", "deposit_uncertain", ["failed", "pending", "pending", "pending"], [.unknown, .pending, .pending, .pending]),
        ]
        for (index, example) in examples.enumerated() {
            let data = try XCTUnwrap(OperationDisplayAdapter.make(makeOperation(state: example.state, steps: example.steps,
                                                                                error: example.error)))
            XCTAssertEqual(data.steps.map(\.id), ["deposit", "arrival", "buy", "settlement"], "E\(index + 1)")
            XCTAssertEqual(data.steps.map(\.state), example.expected, "E\(index + 1)")
        }
    }

    func testStepsTakeTheNamesTheirKindGivesThem() throws {
        let data = try XCTUnwrap(OperationDisplayAdapter.make(makeOperation(state: "waiting", steps: ["done", "running", "pending", "pending"])))
        XCTAssertEqual(data.steps.map(\.title), ["Deposit", "Arrival", "Buy", ""])
    }

    func testFuturesOrderShowsItsStepsWithoutNames() throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        let waiting = try XCTUnwrap(OperationDisplayAdapter.make(makePerpsOperation(kind: "open", state: "waiting", steps: ["done", "running"])))
        XCTAssertEqual(waiting.steps, [.init(id: "deposit", title: "", state: .done), .init(id: "trade", title: "", state: .active)])
    }

    func testEachOperationShowsInTheToastOrInTheSections() throws {
        let accountId = "operations-test-" + UUID().uuidString
        let presentation = OperationsPresentation.shared
        let running = makeObject(id: "running", accountId: accountId, state: "waiting", steps: ["done", "running", "pending"], createdAt: 3)
        let stopped = makeObject(id: "stopped", accountId: accountId, state: "failed", steps: ["failed", "pending", "pending"],
                                 error: "deposit_not_sent", createdAt: 2)
        let cancelled = makeObject(id: "cancelled", accountId: accountId, state: "cancelled", steps: ["done", "pending", "pending"])
        let done = makeObject(id: "done", accountId: accountId, state: "completed", steps: ["done", "done", "done"])
        try send(accountId: accountId, [running, stopped, cancelled, done])
        XCTAssertEqual(presentation.makeCards(accountId: accountId).map(\.id), ["running", "stopped"])

        presentation.beginToast(operationId: "running")
        XCTAssertEqual(presentation.makeCards(accountId: accountId).map(\.id), ["stopped"])

        // Completing while the app watches shows the card as done for a moment, unless the toast showed the end
        presentation.endToast(operationId: "running")
        let completed = makeObject(id: "running", accountId: accountId, state: "completed", steps: ["done", "done", "done"], createdAt: 3)
        try send(accountId: accountId, [completed, stopped, cancelled, done])
        XCTAssertEqual(presentation.makeCards(accountId: accountId).map(\.id), ["running", "stopped"])
        XCTAssertEqual(presentation.makeCards(accountId: accountId).first?.phase, .completed)
        presentation.releaseToast(try decode(completed))
        XCTAssertEqual(presentation.makeCards(accountId: accountId).map(\.id), ["stopped"])
        XCTAssertEqual(presentation.makeCards(accountId: accountId, where: { $0.id != "stopped" }).map(\.id), [])
    }

    func testOperationStartingForTheToastStaysOutOfTheSections() throws {
        let accountId = "operations-test-" + UUID().uuidString
        let presentation = OperationsPresentation.shared
        let earlier = makeObject(id: "earlier", accountId: accountId, state: "waiting", steps: ["done", "running", "pending"], createdAt: 1)
        try send(accountId: accountId, [earlier])
        presentation.beginStart(accountId: accountId)
        defer { presentation.endStart(accountId: accountId) }
        let starting = makeObject(id: "starting", accountId: accountId, state: "running", steps: ["running", "pending", "pending"],
                                  createdAt: Int64(Date().timeIntervalSince1970 * 1000) + 1)
        try send(accountId: accountId, [starting, earlier])
        XCTAssertEqual(presentation.makeCards(accountId: accountId).map(\.id), ["earlier"])
        presentation.endStart(accountId: accountId)
        XCTAssertEqual(presentation.makeCards(accountId: accountId).map(\.id), ["starting", "earlier"])
    }

    func testFuturesOrderPaidFromTheWalletFollowsItsDepositToTheFill() throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        let long = lang("$perps_feedback_long")
        let sending = try XCTUnwrap(OperationDisplayAdapter.make(makePerpsOperation(kind: "open", state: "running", steps: ["running", "pending"])))
        XCTAssertEqual(sending.phase, .inProgress)
        XCTAssertEqual(sending.title, L10n.openingLeverageSideAsset(leverage: "10x", side: long, asset: "BTC"))
        XCTAssertEqual(sending.subtitle, PerpsFormatting.quantity("6.5", symbol: "TON"))
        XCTAssertEqual(sending.status, lang("$operation_step_deposit"))
        XCTAssertNil(sending.actionTitle)

        let waiting = try XCTUnwrap(OperationDisplayAdapter.make(makePerpsOperation(kind: "open", state: "waiting", steps: ["done", "running"])))
        XCTAssertEqual(waiting.status, lang("$operation_step_arrival"))
        XCTAssertEqual(waiting.progress, 1.5 / 2, accuracy: 0.001)

        let opened = try XCTUnwrap(OperationDisplayAdapter.make(makePerpsOperation(kind: "open", state: "completed", steps: ["done", "done"])))
        XCTAssertEqual(opened.title, L10n.leverageSideAssetOpened(leverage: "10x", side: long, asset: "BTC"))
        XCTAssertEqual(opened.status, "20 USDC")

        let rejected = try XCTUnwrap(OperationDisplayAdapter.make(makePerpsOperation(kind: "open", state: "needsAttention",
                                                                                   steps: ["done", "failed"], error: "order_failed")))
        XCTAssertEqual(rejected.phase, .failed)
        XCTAssertEqual(rejected.title, lang("Position Didn't Open"))
        XCTAssertEqual(rejected.status, lang("$perps_operation_in_balance"))
        XCTAssertEqual(rejected.actionTitle, lang("Hide"))
        XCTAssertFalse(rejected.isOutcomeUnknown)

        let uncertain = try XCTUnwrap(OperationDisplayAdapter.make(makePerpsOperation(kind: "increase", state: "needsAttention",
                                                                                    steps: ["failed", "pending"], error: "deposit_uncertain")))
        XCTAssertEqual(uncertain.phase, .failed)
        XCTAssertTrue(uncertain.isOutcomeUnknown)
        XCTAssertEqual(uncertain.shownPhase, .needsAction)
        XCTAssertEqual(uncertain.title, L10n.increasingLeverageSideAsset(leverage: "10x", side: long, asset: "BTC"))
        XCTAssertEqual(uncertain.status, lang("$operation_check_activity"))
        XCTAssertNil(uncertain.actionTitle)
    }

    func testFuturesCloseWaitsForAnAuthorizationToWithdraw() throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        let authorizing = try XCTUnwrap(OperationDisplayAdapter.make(makePerpsOperation(kind: "close", state: "needsAuthorization",
                                                                                      steps: ["done", "pending"])))
        XCTAssertEqual(authorizing.phase, .needsAction)
        XCTAssertEqual(authorizing.title, L10n.closingLeverageSideAsset(leverage: "10x", side: lang("$perps_feedback_long"), asset: "BTC"))
        XCTAssertEqual(authorizing.subtitle, lang("PerpsWithdrawalToWallet"))
        XCTAssertEqual(authorizing.status, lang("$operation_step_authorize"))
        XCTAssertEqual(authorizing.actionTitle, lang("$perps_operation_finish"))

        let withdrawing = try XCTUnwrap(OperationDisplayAdapter.make(makePerpsOperation(kind: "close", state: "running", steps: ["done", "running"])))
        XCTAssertEqual(withdrawing.status, lang("$operation_step_withdraw"))

        let kept = try XCTUnwrap(OperationDisplayAdapter.make(makePerpsOperation(kind: "close", state: "completed", steps: ["done", "done"])))
        XCTAssertEqual(kept.title, lang("Position Closed"))
        XCTAssertEqual(kept.status, lang("$perps_operation_in_balance"))

        let refused = try XCTUnwrap(OperationDisplayAdapter.make(makePerpsOperation(kind: "close", state: "failed", steps: ["failed", "pending"],
                                                                                  error: "order_failed")))
        XCTAssertEqual(refused.title, lang("Position Didn't Close"))
        XCTAssertEqual(refused.status, lang("$perps_operation_nothing_changed"))
    }

    func testFuturesOrderRefusedByRegionTellsWhatTheRegionLeaves() throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        func status(kind: String, message: String) throws -> String? {
            let steps = kind == "close" || kind == "reduce" ? ["failed", "pending"] : ["failed"]
            return try OperationDisplayAdapter.make(makePerpsOperation(kind: kind, state: "failed", steps: steps, error: "order_failed",
                                                                       message: message, hasDeposit: false))?.status
        }
        for kind in ["close", "reduce", "marginTopUp", "marginRemoval"] {
            XCTAssertEqual(try status(kind: kind, message: "PerpsRegionCloseOnly"), lang("PerpsRegionCloseOnly"), kind)
            XCTAssertEqual(try status(kind: kind, message: "PerpsRegionRestricted"), lang("PerpsRegionRestricted"), kind)
            XCTAssertEqual(try status(kind: kind, message: "PerpsOrderRejected"), lang("$perps_operation_nothing_changed"), kind)
        }
    }

    func testFuturesMarginTopUpThatFailedAfterItsDepositTellsWhereTheFundsAre() throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        for message in ["PerpsOrderNotPlaced", "PerpsRegionRestricted"] {
            let failed = try XCTUnwrap(OperationDisplayAdapter.make(makePerpsOperation(kind: "marginTopUp", state: "needsAttention",
                                                                                     steps: ["done", "failed"], error: "order_failed",
                                                                                     message: message)))
            XCTAssertEqual(failed.status, lang("$perps_operation_in_balance"), message)
        }
    }

    func testFuturesCloseThatFilledReadsAsWhileItRanWhenItsWithdrawalMayHaveGone() throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        let stopped = try XCTUnwrap(OperationDisplayAdapter.make(makePerpsOperation(kind: "close", state: "needsAttention",
                                                                                  steps: ["done", "failed"], error: "withdrawal_uncertain",
                                                                                  withdrawalAmount: "12")))
        XCTAssertEqual(stopped.phase, .failed)
        XCTAssertTrue(stopped.isOutcomeUnknown)
        XCTAssertEqual(stopped.title, L10n.closingLeverageSideAsset(leverage: "10x", side: lang("$perps_feedback_long"), asset: "BTC"))
        XCTAssertEqual(stopped.status, lang("$operation_check_activity"))

        let withdrawn = try XCTUnwrap(OperationDisplayAdapter.make(makePerpsOperation(kind: "close", state: "completed", steps: ["done", "done"],
                                                                                    withdrawalAmount: "20.2")))
        XCTAssertEqual(withdrawn.status, "20.2 USDC")
    }

    /// Only a close or a reduce sends proceeds to the wallet after its trade, so only one of them stops at that
    func testOnlyAnExitStopsAtSendingItsProceeds() throws {
        let close = try makePerpsOperation(kind: "close", state: "needsAttention", steps: ["done", "failed"],
                                           error: "withdrawal_failed")
        XCTAssertEqual(close.perpsWithdrawalStop, .failed)
        let increase = try makePerpsOperation(kind: "increase", state: "needsAttention", steps: ["done", "done"],
                                              error: "withdrawal_failed")
        XCTAssertNil(increase.perpsWithdrawalStop)
    }

    /// A close filled in part left the position open: it reads as a reduce while it runs, as Activity has it, and its toast
    /// says it closed in part, as its banner does
    func testFuturesCloseFilledInPartReadsAsAReduce() throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        let partial: [String: Any] = ["orderId": 7, "filledSize": "0.05", "isPartialFill": true]
        let withdrawing = try XCTUnwrap(OperationDisplayAdapter.make(makePerpsOperation(kind: "close", state: "running",
                                                                                      steps: ["done", "running"], result: partial)))
        XCTAssertEqual(withdrawing.title, L10n.reducingLeverageSideAsset(leverage: "10x", side: lang("$perps_feedback_long"), asset: "BTC"))

        let closed = try makePerpsOperation(kind: "close", state: "completed", steps: ["done", "done"], result: partial)
        let lines = try XCTUnwrap(OperationDisplayAdapter.makePerpsResultLines(closed, hidesAmounts: false))
        XCTAssertEqual(lines.message, lang("Position Partially Closed"))
        // The position alone, without the result a whole close was to realize
        XCTAssertEqual(lines.detail, "BTC " + L10n.perpsLeverageDirection(leverage: "10", direction: lang("Long")))

        let full = try makePerpsOperation(kind: "close", state: "completed", steps: ["done", "done"], result: ["orderId": 7])
        XCTAssertEqual(OperationDisplayAdapter.make(full)?.title, lang("Position Closed"))
    }

    /// A close filled in part keeps a neutral banner that offers to close the rest, beside its toast too, until the user
    /// hides it
    func testFuturesCloseFilledInPartOffersToCloseTheRest() throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        let accountId = "operations-test-" + UUID().uuidString
        let partial: [String: Any] = ["orderId": 7, "filledSize": "0.05", "isPartialFill": true]
        try send(accountId: accountId, [
            perpsObject(id: "partial", accountId: accountId, kind: "close", state: "completed", steps: ["done", "done"], result: partial),
            perpsObject(id: "full", accountId: accountId, kind: "close", state: "completed", steps: ["done", "done"],
                        result: ["orderId": 8], createdAt: 0),
        ])
        let presentation = OperationsPresentation.shared
        let banner = try XCTUnwrap(presentation.makeBanners(accountId: accountId).first)
        XCTAssertEqual(banner.id, "partial")
        XCTAssertEqual(banner.title, lang("Position Partially Closed"))
        XCTAssertEqual(banner.status, lang("$perps_partial_close_rest_open"))
        XCTAssertEqual(banner.actionTitle, lang("Close the Rest"))
        // Neutral, as an operation waiting for the user, and closable
        XCTAssertEqual(banner.shownPhase, .needsAction)
        XCTAssertTrue(banner.isClosable)
        XCTAssertEqual(presentation.makeBanners(accountId: accountId).map(\.id), ["partial"])
    }

    /// The toast of a close tells what its trade realized after fees once the history has it, a close filled in part too
    func testFuturesCloseToastTellsTheProfitOrLossOfItsTrade() async throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        func fill(oid: Int, pnl: String) throws -> ApiPerpsFill {
            try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
            {"activityId":"trade-\(oid)","assetId":"hyperliquid:hl:BTC","coin":"BTC","time":1,"eventKind":"closed",
             "positionSide":"long","feeToken":"USDC","oid":\(oid),\(pnl)}
            """.utf8))
        }
        var client = PerpsClient()
        client.supported = { true }
        client.marketSnapshot = { throw PerpsError.invalidResponse }
        client.positions = { _ in .init(positions: [], totalEquity: "0", totalPnl: "0", timestamp: 0, unavailableDexs: []) }
        client.receiptDetails = { _ in .init() }
        let fills = [
            try fill(oid: 7, pnl: #""netPnl":"-1.5","closedPnl":"-1.25""#),
            try fill(oid: 8, pnl: #""closedPnl":"2.75""#),
        ]
        client.history = { _, _ in .init(fills: fills) }
        let perps = PerpsStore(client: client, load: { [] }, save: { _ in })
        await perps.refresh(accountId: "account")
        let label = "BTC " + L10n.perpsLeverageDirection(leverage: "10", direction: lang("Long"))
        func detail(orderId: Int, isPartialFill: Bool = false) throws -> String {
            let result: [String: Any] = ["orderId": orderId, "isPartialFill": isPartialFill]
            let closed = try makePerpsOperation(kind: "close", state: "completed", steps: ["done", "done"], result: result)
            return try XCTUnwrap(OperationDisplayAdapter.makePerpsResultLines(closed, hidesAmounts: false, perps: perps)).detail
        }

        // After fees where the history knows them
        let afterFees = try detail(orderId: 7)
        XCTAssertTrue(afterFees.hasPrefix(label + " · "))
        XCTAssertTrue(afterFees.contains("1.5"))
        XCTAssertFalse(afterFees.contains("1.25"))
        let beforeFees = try detail(orderId: 8)
        XCTAssertTrue(beforeFees.hasPrefix(label + " · +"))
        XCTAssertTrue(beforeFees.contains("2.75"))
        // A close filled in part shows what its trade realized, and nothing before the history has it
        XCTAssertTrue(try detail(orderId: 7, isPartialFill: true).contains("1.5"))
        XCTAssertEqual(try detail(orderId: 9, isPartialFill: true), label)
    }

    /// An order paid from the Futures Balance has no long operation, so its toast reads what the order itself tells
    func testFuturesOrderPaidFromTheBalanceTellsHowItEnded() throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        var order = ApiPerpsOperation(id: "order", accountId: "account", assetId: "hyperliquid:hl:BTC", kind: "open", createdAt: 1)
        order.stage = "finished"
        order.reviewedQuote = try JSONDecoder().decode(ApiPerpsQuote.self, from: Data("""
        {"id":"quote","accountId":"account","assetId":"hyperliquid:hl:BTC","kind":"open","side":"long","leverage":10,
         "inputAmount":"20","collateral":"20","size":"0.002","notional":"200","markPrice":"100000","paymentAmount":"20",
         "funding":"balance","bridgeFee":"0","expiresAt":0,"createdAt":0}
        """.utf8))
        XCTAssertNil(ApiOperation(ended: order))
        let label = "BTC " + L10n.perpsLeverageDirection(leverage: "10", direction: lang("Long"))
        func lines() throws -> (message: String, detail: String) {
            let operation = try XCTUnwrap(ApiOperation(ended: order))
            let phase = OperationDisplayAdapter.make(operation)?.phase
            XCTAssertEqual(phase, order.state == "completed" ? .completed : .failed)
            return try XCTUnwrap(OperationDisplayAdapter.makePerpsResultLines(operation, hidesAmounts: false))
        }

        order.state = "failed"
        order.error = "PerpsInsufficientMargin"
        let failed = try lines()
        XCTAssertEqual(failed.message, lang("Position Didn't Open"))
        XCTAssertEqual(failed.detail, label)

        order.state = "completed"
        order.error = nil
        let completed = try lines()
        XCTAssertEqual(completed.message, lang("Position Opened"))
        XCTAssertTrue(completed.detail.hasPrefix(label + " · "))
        XCTAssertTrue(completed.detail.contains("20"))

        // The review tells what the whole order was to put in, which a part of it did not
        order.error = "PerpsPartialFill"
        XCTAssertEqual(try lines().detail, label)
    }

    /// A close or reduce whose proceeds didn't reach the wallet is one row of the close in Futures Activity, with no row of a
    /// withdrawal: its trade once the history has it, which tells the stop, else the order, which reads the same
    func testFuturesCloseThatStoppedAtWithdrawingIsOneCloseRowTellingTheStop() async throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        let accountId = "operations-test-" + UUID().uuidString
        let trade = try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
        {"activityId":"trade-7","assetId":"hyperliquid:hl:BTC","coin":"BTC","time":1,"eventKind":"closed",
         "positionSide":"long","feeToken":"USDC","oid":7,"netPnl":"-1.5"}
        """.utf8))
        let asset = try JSONDecoder().decode(ApiPerpsAsset.self, from: Data("""
        {"id":"hyperliquid:hl:BTC","name":"BTC","symbol":"BTC","dex":"","szDecimals":5,"maxLeverage":40,"context":{"markPx":"1"}}
        """.utf8))
        var client = PerpsClient()
        client.supported = { true }
        client.marketSnapshot = { throw PerpsError.invalidResponse }
        client.positions = { _ in .init(positions: [], totalEquity: "0", totalPnl: "0", timestamp: 0, unavailableDexs: []) }
        client.receiptDetails = { _ in .init() }
        client.history = { _, _ in .init(fills: [trade]) }
        let perps = PerpsStore(client: client, load: { [] }, save: { _ in })
        await perps.refresh(accountId: accountId)
        let failedId = "failed-" + accountId, uncertainId = "uncertain-" + accountId
        try send(accountId: accountId, [
            perpsObject(id: failedId, accountId: accountId, kind: "close", state: "needsAttention", steps: ["done", "failed"],
                        error: "withdrawal_failed", withdrawalAmount: "12", result: ["orderId": 7], createdAt: 2),
            perpsObject(id: uncertainId, accountId: accountId, kind: "reduce", state: "needsAttention", steps: ["done", "failed"],
                        error: "withdrawal_uncertain", result: ["orderId": 8], createdAt: 3),
        ])

        let rows = PerpsTradeActivity.merge(PerpsTradeActivity.makeOperations(accountId: accountId, perps: perps),
                                            into: [PerpsTradeActivity(fill: trade, asset: asset)])
        XCTAssertEqual(rows.map(\.id), [uncertainId, trade.id])
        // The close the history has is its trade, with what it realized, marked as failed beside it
        let close = rows[1]
        XCTAssertEqual(close.title, L10n.perpsActivityClosed(asset: "BTC"))
        XCTAssertEqual(close.detail, lang("Loss"))
        XCTAssertEqual(close.operationStatus, .failed)
        XCTAssertTrue(close.date.hasPrefix(lang("PerpsWithdrawalFailedTitle") + " · "))
        // The reduce the history lacks reads the same from its order; its withdrawal may have gone through, so it isn't red
        let reduce = rows[0]
        XCTAssertEqual(reduce.title, L10n.perpsActivityReduced(asset: "hyperliquid:hl:BTC"))
        XCTAssertEqual(reduce.badge, L10n.perpsLeverageDirection(leverage: "10", direction: lang("Long")))
        XCTAssertNotEqual(reduce.glyph, .withdrawal)
        XCTAssertNil(reduce.operationStatus)
        XCTAssertTrue(reduce.date.hasPrefix(lang("$operation_check_activity") + " · "))
    }

    /// An order lists as its trade once the history has it, a failed one too. One that failed shows the margin it was to
    /// put in, as Invested, also as its failed trade, and a leverage change reads as in the wallet feed.
    func testFuturesOrderRowsGiveWayToTheirTradeAndAFailedOneShowsWhatItWasToPutIn() async throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        let accountId = "operations-test-" + UUID().uuidString
        let trade = try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
        {"activityId":"trade-7","assetId":"hyperliquid:hl:BTC","coin":"BTC","time":1,"eventKind":"opened",
         "positionSide":"long","feeToken":"USDC","oid":7,"status":"failed","notional":"20"}
        """.utf8))
        let asset = try JSONDecoder().decode(ApiPerpsAsset.self, from: Data("""
        {"id":"hyperliquid:hl:BTC","name":"BTC","symbol":"BTC","dex":"","szDecimals":5,"maxLeverage":40,"context":{"markPx":"1"}}
        """.utf8))
        var client = PerpsClient()
        client.supported = { true }
        client.marketSnapshot = { throw PerpsError.invalidResponse }
        client.positions = { _ in .init(positions: [], totalEquity: "0", totalPnl: "0", timestamp: 0, unavailableDexs: []) }
        client.receiptDetails = { _ in .init() }
        client.history = { _, _ in .init(fills: [trade]) }
        let perps = PerpsStore(client: client, load: { [] }, save: { _ in })
        await perps.refresh(accountId: accountId)
        let tradedId = "traded-" + accountId, lostId = "lost-" + accountId, leverageId = "leverage-" + accountId
        try send(accountId: accountId, [
            perpsObject(id: tradedId, accountId: accountId, kind: "open", state: "failed", steps: ["done", "failed"],
                        error: "order_failed", result: ["orderId": 7], createdAt: 2),
            perpsObject(id: lostId, accountId: accountId, kind: "open", state: "failed", steps: ["done", "failed"],
                        error: "order_failed", createdAt: 3),
            perpsObject(id: leverageId, accountId: accountId, kind: "leverage", state: "running", steps: ["running", "pending"],
                        createdAt: 4),
        ])

        let rows = PerpsTradeActivity.merge(PerpsTradeActivity.makeOperations(accountId: accountId, perps: perps),
                                            into: [PerpsTradeActivity(fill: trade, asset: asset)])
        XCTAssertEqual(rows.map(\.id), [leverageId, lostId, trade.id])
        XCTAssertEqual(rows[0].title, lang("$futures_operation_leverage"))
        XCTAssertEqual(rows[0].glyph, .leverage)
        XCTAssertEqual(rows[1].title, L10n.perpsActivityOpenAction(asset: "hyperliquid:hl:BTC"))
        XCTAssertEqual(rows[1].amount.text, PerpsFormatting.investedText("20"))
        XCTAssertEqual(rows[1].detail, lang("Invested"))
        XCTAssertEqual(rows[2].operationStatus, .failed)
        XCTAssertEqual(rows[2].amount.text, PerpsFormatting.investedText("20"))
        XCTAssertEqual(rows[2].detail, lang("Invested"))
    }

    /// A close that failed keeps the result its review expected, as it showed while it ran, and without a review shows
    /// nothing: what it was to send to the wallet never came
    func testFailedFuturesCloseShowsTheResultItsReviewExpected() async throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        let accountId = "operations-test-" + UUID().uuidString
        let reviewedId = "reviewed-" + accountId, unreviewedId = "unreviewed-" + accountId
        var reviewed = ApiPerpsOperation(id: reviewedId, accountId: accountId, assetId: "hyperliquid:hl:BTC", kind: "close",
                                         createdAt: 2)
        reviewed.state = "failed"
        reviewed.reviewedQuote = try JSONDecoder().decode(ApiPerpsQuote.self, from: Data("""
        {"id":"quote","accountId":"\(accountId)","assetId":"hyperliquid:hl:BTC","kind":"close","side":"long","leverage":10,
         "inputAmount":"0","collateral":"0","size":"0","notional":"0","markPrice":"100000","paymentAmount":"0",
         "bridgeFee":"0.2","expiresAt":1798759860000,"createdAt":1798759800000,"profitLoss":"1.25"}
        """.utf8))
        var client = PerpsClient()
        client.supported = { true }
        let perps = PerpsStore(client: client, load: { [reviewed] }, save: { _ in })
        try send(accountId: accountId, [
            perpsObject(id: reviewedId, accountId: accountId, kind: "close", state: "failed", steps: ["failed", "pending"],
                        error: "order_failed", createdAt: 2),
            perpsObject(id: unreviewedId, accountId: accountId, kind: "close", state: "failed", steps: ["failed", "pending"],
                        error: "order_failed", createdAt: 1),
        ])

        let rows = PerpsTradeActivity.makeOperations(accountId: accountId, perps: perps)
        XCTAssertEqual(rows.map(\.id), [reviewedId, unreviewedId])
        XCTAssertEqual(rows[0].operationStatus, .failed)
        XCTAssertEqual(rows[0].detail, lang("Est. Profit"))
        XCTAssertEqual(rows[0].amount.tone, .positive)
        XCTAssertEqual(rows[1].amount.text, "")
        XCTAssertEqual(rows[1].detail, "")
    }

    /// The SDK keeps a stopped order as cancelled, and its update may come before or after the reply to the dismissal
    func testStoppedFuturesOrderStaysFailedInActivityOnceItsBannerIsClosed() async throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        let sdk = try installSdk()
        defer { Api.stop() }
        let store = OperationsStore.shared
        for isUpdateFirst in [true, false] {
            let accountId = "operations-test-" + UUID().uuidString
            let id = "order-" + accountId
            func sendOrder(state: String) throws {
                try send(accountId: accountId, [perpsObject(id: id, accountId: accountId, kind: "open", state: state,
                                                            steps: ["done", "failed"], error: "order_failed")])
            }
            func checkFailedRowWithoutBanner(line: UInt = #line) {
                let rows = PerpsTradeActivity.makeOperations(accountId: accountId)
                XCTAssertEqual(rows.map(\.id), [id], "isUpdateFirst: \(isUpdateFirst)", line: line)
                XCTAssertEqual(rows.first?.operationStatus, .failed, "isUpdateFirst: \(isUpdateFirst)", line: line)
                XCTAssertTrue(OperationsPresentation.shared.makeBanners(accountId: accountId).isEmpty,
                              "isUpdateFirst: \(isUpdateFirst)", line: line)
            }
            try sendOrder(state: "needsAttention")
            XCTAssertEqual(OperationsPresentation.shared.makeBanners(accountId: accountId).map(\.id), [id])
            sdk.dismissedIds = []
            sdk.onDismiss = isUpdateFirst ? { try sendOrder(state: "cancelled") } : nil

            try await store.dismiss(XCTUnwrap(store.operation(id: id)))
            checkFailedRowWithoutBanner()
            if !isUpdateFirst { try sendOrder(state: "cancelled") }
            checkFailedRowWithoutBanner()

            // The SDK would forget the order if asked again
            try await store.dismiss(XCTUnwrap(store.operation(id: id)))
            XCTAssertEqual(sdk.dismissedIds, [id])
            checkFailedRowWithoutBanner()
        }
    }

    func testSecondTapOnTheBannersCrossDoesNotDismissTheOrderAgain() async throws {
        let sdk = try installSdk()
        defer { Api.stop() }
        let store = OperationsStore.shared
        let accountId = "operations-test-" + UUID().uuidString
        let id = "order-" + accountId
        try send(accountId: accountId, [perpsObject(id: id, accountId: accountId, kind: "open", state: "needsAttention",
                                                    steps: ["done", "failed"], error: "order_failed")])
        let order = try XCTUnwrap(store.operation(id: id))
        let isDismissing = expectation(description: "The SDK has the first dismissal")
        sdk.onDismiss = { isDismissing.fulfill() }
        sdk.holdsNextDismissReply = true
        let first = Task { try await store.dismiss(order) }
        await fulfillment(of: [isDismissing], timeout: 5)
        sdk.onDismiss = nil

        try await store.dismiss(order)
        XCTAssertEqual(sdk.dismissedIds, [id])

        sdk.heldReply?()
        try await first.value
        XCTAssertEqual(store.operation(id: id)?.state, .cancelled)
    }

    /// The SDK keeps neither, and sends no update for one it no longer records
    func testDismissedOperationTheSdkForgetsGoesWithoutAnUpdate() async throws {
        let sdk = try installSdk()
        defer { Api.stop() }
        let store = OperationsStore.shared
        let accountId = "operations-test-" + UUID().uuidString
        let orderId = "order-" + accountId, addonId = "addon-" + accountId
        try send(accountId: accountId, [
            perpsObject(id: orderId, accountId: accountId, kind: "open", state: "failed", steps: ["failed", "pending"], error: "not_sent"),
            makeObject(id: addonId, accountId: accountId, state: "needsAttention", steps: ["done", "failed"], error: "price_moved"),
        ])

        try await store.dismiss(XCTUnwrap(store.operation(id: orderId)))
        XCTAssertEqual(store.operations[accountId]?.map(\.id), [addonId])
        try await store.dismiss(XCTUnwrap(store.operation(id: addonId)))
        XCTAssertEqual(store.operations[accountId]?.map(\.id), [])
        XCTAssertEqual(sdk.dismissedIds, [orderId, addonId])
    }

    func testFuturesAmountsHideWhileSensitiveDataIsHidden() throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        let sending = try XCTUnwrap(OperationDisplayAdapter.make(makePerpsOperation(kind: "open", state: "running", steps: ["running", "pending"]),
                                                                 hidesAmounts: true))
        XCTAssertEqual(sending.subtitle, "*** TON")
        let opened = try XCTUnwrap(OperationDisplayAdapter.make(makePerpsOperation(kind: "open", state: "completed", steps: ["done", "done"]),
                                                                hidesAmounts: true))
        XCTAssertEqual(opened.status, "***")
        // A failed withdrawal names no amount, as on Android and Classic
        let failedExit = try XCTUnwrap(OperationDisplayAdapter.make(
            makePerpsOperation(kind: "close", state: "needsAttention", steps: ["done", "failed"], error: "withdrawal_failed",
                               withdrawalAmount: "12"),
            hidesAmounts: true))
        XCTAssertEqual(failedExit.title, lang("PerpsWithdrawalFailedTitle"))
        let failedWithdrawal = try XCTUnwrap(OperationDisplayAdapter.make(
            makePerpsOperation(kind: "withdraw", state: "failed", steps: ["failed"]), hidesAmounts: true))
        XCTAssertEqual(failedWithdrawal.title, lang("PerpsWithdrawalFailedTitle"))
    }

    func testFuturesOrdersShowOnlyWhileTheConfigEnablesFutures() throws {
        let operation = try makePerpsOperation(kind: "open", state: "running", steps: ["running", "pending"])
        XCTAssertTrue(OperationDisplayAdapter.isPerpsOrder(operation))
        XCTAssertNil(OperationDisplayAdapter.make(operation))
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        XCTAssertNotNil(OperationDisplayAdapter.make(operation))
    }

    func testBannersShowTheNewestOperationInProgressAndTheNewestThatStoppedOrWaits() throws {
        let accountId = "operations-test-" + UUID().uuidString
        let older = makeObject(id: "older", accountId: accountId, state: "running", steps: ["running", "pending", "pending"], createdAt: 1)
        let newer = makeObject(id: "newer", accountId: accountId, state: "waiting", steps: ["done", "running", "pending"], createdAt: 2)
        let authorizing = makeObject(id: "authorizing", accountId: accountId, state: "needsAuthorization", steps: ["done", "done", "pending"],
                                     createdAt: 3)
        let done = makeObject(id: "done", accountId: accountId, state: "completed", steps: ["done", "done", "done"], createdAt: 4)
        try send(accountId: accountId, [older, newer, authorizing, done])
        let banners = OperationsPresentation.shared.makeBanners(accountId: accountId)
        XCTAssertEqual(banners.map(\.id), ["newer", "authorizing"])
        XCTAssertEqual(banners.map(\.phase), [.inProgress, .needsAction])
        XCTAssertEqual(OperationsPresentation.shared.makeBanners(accountId: accountId, where: { $0.id == "older" }).map(\.id), ["older"])
    }

    func testABannerWaitsUntilEveryToastOfItsOperationHasGone() throws {
        let accountId = "operations-test-" + UUID().uuidString
        let presentation = OperationsPresentation.shared
        let running = makeObject(id: "running", accountId: accountId, state: "running", steps: ["running", "pending", "pending"],
                                 createdAt: 1)
        let stopped = makeObject(id: "stopped", accountId: accountId, state: "failed", steps: ["failed", "pending", "pending"],
                                 error: "deposit_not_sent", createdAt: 2)
        try send(accountId: accountId, [stopped, running])
        XCTAssertEqual(presentation.makeBanners(accountId: accountId).map(\.id), ["running", "stopped"])

        // The toast after the confirmation is still on screen as the result's toast waits for its turn
        presentation.beginToast(operationId: "stopped")
        presentation.beginToast(operationId: "stopped")
        XCTAssertEqual(presentation.makeBanners(accountId: accountId).map(\.id), ["running"])
        presentation.endToast(operationId: "stopped")
        XCTAssertEqual(presentation.makeBanners(accountId: accountId).map(\.id), ["running"])
        presentation.endToast(operationId: "stopped")
        XCTAssertEqual(presentation.makeBanners(accountId: accountId).map(\.id), ["running", "stopped"])
        presentation.endToast(operationId: "stopped")
        XCTAssertEqual(presentation.makeBanners(accountId: accountId).map(\.id), ["running", "stopped"])
    }

    func testABannerHeldForAToastLeavesItsPlaceEmpty() throws {
        let accountId = "operations-test-" + UUID().uuidString
        let presentation = OperationsPresentation.shared
        let older = makeObject(id: "older", accountId: accountId, state: "running", steps: ["running", "pending", "pending"], createdAt: 1)
        let newer = makeObject(id: "newer", accountId: accountId, state: "running", steps: ["running", "pending", "pending"], createdAt: 2)
        try send(accountId: accountId, [newer, older])
        XCTAssertEqual(presentation.makeBanners(accountId: accountId).map(\.id), ["newer"])

        presentation.beginToast(operationId: "newer")
        XCTAssertEqual(presentation.makeBanners(accountId: accountId).map(\.id), [])
        // The in-progress sections leave out only the operation the toast tells of
        XCTAssertEqual(presentation.makeCards(accountId: accountId).map(\.id), ["older"])
        presentation.endToast(operationId: "newer")
        XCTAssertEqual(presentation.makeBanners(accountId: accountId).map(\.id), ["newer"])
    }

    func testAStoppedOperationLosesItsBannerOnceALaterOneOfItsKindStarts() throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        let accountId = "operations-test-" + UUID().uuidString
        let stopped = makeObject(id: "stopped", accountId: accountId, state: "failed", steps: ["failed", "pending", "pending"],
                                 error: "deposit_not_sent", createdAt: 1)
        try send(accountId: accountId, [stopped])
        XCTAssertEqual(OperationsPresentation.shared.makeBanners(accountId: accountId).map(\.id), ["stopped"])

        // A Futures order is of another product, so its funds are not the ones the buy left
        let order = perpsObject(id: "order", accountId: accountId, kind: "open", state: "running", steps: ["running", "pending"],
                                    createdAt: 2)
        try send(accountId: accountId, [order, stopped])
        XCTAssertEqual(OperationsPresentation.shared.makeBanners(accountId: accountId).map(\.id), ["order", "stopped"])

        let retry = makeObject(id: "retry", accountId: accountId, state: "running", steps: ["running", "pending", "pending"], createdAt: 3)
        try send(accountId: accountId, [retry, order, stopped])
        XCTAssertEqual(OperationsPresentation.shared.makeBanners(accountId: accountId, where: { $0.kind == SAMPLE_ADDON_KIND }).map(\.id),
                       ["retry"])
    }

    func testARejectedFuturesOpenLosesItsBannerOnceALaterOrderPutsTheBalanceToUse() throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        let accountId = "operations-test-" + UUID().uuidString
        let rejected = perpsObject(id: "rejected", accountId: accountId, kind: "open", state: "needsAttention", steps: ["done", "failed"],
                                       error: "order_failed", createdAt: 1)
        try send(accountId: accountId, [rejected])
        let onBtc: (ApiOperation) -> Bool = { $0.order?.assetId == "hyperliquid:hl:BTC" }
        XCTAssertEqual(OperationsPresentation.shared.makeBanners(accountId: accountId, where: onBtc).map(\.id), ["rejected"])

        let retry = perpsObject(id: "retry", accountId: accountId, kind: "open", state: "completed", steps: ["done", "done"], createdAt: 2)
        try send(accountId: accountId, [retry, rejected])
        XCTAssertEqual(OperationsPresentation.shared.makeBanners(accountId: accountId, where: onBtc).map(\.id), [])
    }

    func testAnOrderInAnotherMarketClearsOnlyABannerWhoseFundsAreInTheBalance() throws {
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        func banners(kind: String, error: String) throws -> [String] {
            let accountId = "operations-test-" + UUID().uuidString
            let stopped = perpsObject(id: "stopped", accountId: accountId, kind: kind, state: "needsAttention", steps: ["done", "failed"],
                                      error: error, createdAt: 1)
            var other = perpsObject(id: "other", accountId: accountId, kind: "open", state: "completed", steps: ["done", "done"], createdAt: 2)
            var order = try XCTUnwrap(other["order"] as? [String: Any])
            order["assetId"] = "hyperliquid:hl:ETH"
            other["order"] = order
            try send(accountId: accountId, [other, stopped])
            return OperationsPresentation.shared.makeBanners(accountId: accountId).filter { $0.phase == .failed }.map(\.id)
        }
        XCTAssertEqual(try banners(kind: "open", error: "order_failed"), [])
        XCTAssertEqual(try banners(kind: "close", error: "withdrawal_failed"), [])
        XCTAssertEqual(try banners(kind: "close", error: "order_failed"), ["stopped"])
        XCTAssertEqual(try banners(kind: "open", error: "order_uncertain"), ["stopped"])
        XCTAssertEqual(try banners(kind: "open", error: "deposit_uncertain"), ["stopped"])
    }

    func testWalletFundedOrdersAndExitsShowOnTheirTokensPage() throws {
        let open = try makePerpsOperation(kind: "open", state: "running", steps: ["running", "pending"])
        XCTAssertTrue(OperationDisplayAdapter.movesToken(open, tokenId: "ton:native"))
        XCTAssertFalse(OperationDisplayAdapter.movesToken(open, tokenId: PerpsFormatting.usdc.tokenId))

        // An exit pays USDC on Arbitrum to the wallet
        let close = try makePerpsOperation(kind: "close", state: "running", steps: ["done", "running"])
        XCTAssertTrue(OperationDisplayAdapter.movesToken(close, tokenId: PerpsFormatting.usdc.tokenId))
        XCTAssertFalse(OperationDisplayAdapter.movesToken(close, tokenId: "ton:native"))

        let withdrawal = try decode([
            "id": "withdrawal", "kind": "perpsOrder", "accountId": "account", "state": "running", "createdAt": 1, "updatedAt": 1,
            "steps": [["id": "withdrawal", "state": "running"]],
            "order": ["kind": "withdraw", "assetId": "hyperliquid:hl:USDC", "amount": "19", "withdrawalAmount": "20"],
        ])
        XCTAssertTrue(OperationDisplayAdapter.movesToken(withdrawal, tokenId: PerpsFormatting.usdc.tokenId))

        let margin = try decode([
            "id": "margin", "kind": "perpsOrder", "accountId": "account", "state": "completed", "createdAt": 1, "updatedAt": 1,
            "steps": [["id": "trade", "state": "done"]],
            "order": ["kind": "marginTopUp", "assetId": "hyperliquid:hl:BTC", "amount": "0.000001"],
        ])
        XCTAssertFalse(OperationDisplayAdapter.movesToken(margin, tokenId: PerpsFormatting.usdc.tokenId))
        ConfigStore.shared.config = try makeConfig(#"{"isFuturesEnabled":true}"#)
        XCTAssertEqual(OperationDisplayAdapter.make(margin, hidesAmounts: false)?.status, "0.000001 USDC")
    }

    private func makePerpsOperation(kind: String, state: String, steps: [String], error: String? = nil, message: String? = nil,
                                    hasDeposit: Bool? = nil, withdrawalAmount: String? = nil,
                                    result: [String: Any]? = nil) throws -> ApiOperation {
        try decode(perpsObject(kind: kind, state: state, steps: steps, error: error, message: message, hasDeposit: hasDeposit,
                               withdrawalAmount: withdrawalAmount, result: result))
    }

    private func perpsObject(id: String = "order", accountId: String = "account", kind: String,
                             state: String, steps: [String], error: String? = nil, message: String? = nil,
                             hasDeposit: Bool? = nil, withdrawalAmount: String? = nil,
                             result: [String: Any]? = nil, createdAt: Int64 = 1) -> [String: Any] {
        let isExit = kind == "close" || kind == "reduce"
        let hasDeposit = hasDeposit ?? !isExit
        var order: [String: Any] = ["kind": kind, "assetId": "hyperliquid:hl:BTC", "side": "long", "leverage": 10, "amount": "20"]
        if let withdrawalAmount { order["withdrawalAmount"] = withdrawalAmount }
        if let result { order["result"] = result }
        if hasDeposit { order["deposit"] = ["tokenId": "ton:native", "symbol": "TON", "amount": "6.5"] }
        var object: [String: Any] = [
            "id": id, "kind": "perpsOrder", "accountId": accountId, "state": state, "createdAt": createdAt, "updatedAt": createdAt,
            "steps": zip(hasDeposit ? ["deposit", "trade"] : ["trade", "withdrawal"], steps).map { ["id": $0, "state": $1] },
            "order": order,
        ]
        if let error { object["error"] = ["code": error, "message": message ?? error] }
        return object
    }

    private func installSdk() throws -> SdkWebView {
        _ = WalletResourcesBundle.bundle.load()
        Api.prepare(on: UIViewController())
        let sdk = SdkWebView()
        let bridge = try Api.bridge
        bridge.replaceWebView(sdk)
        bridge.webView(sdk, didFinish: nil)
        return sdk
    }

    private func makeConfig(_ json: String) throws -> ApiUpdate.UpdateConfig {
        try JSONDecoder().decode(ApiUpdate.UpdateConfig.self, from: Data(json.utf8))
    }

    private func send(accountId: String, _ operations: [[String: Any]]) throws {
        let data = try JSONSerialization.data(withJSONObject: ["accountId": accountId, "operations": operations])
        OperationsStore.shared.walletCore(event: .updateOperations(try JSONDecoder().decode(ApiUpdate.UpdateOperations.self, from: data)))
    }

    private func makeOperation(kind: String = SAMPLE_ADDON_KIND, state: String, steps: [String], error: String? = nil) throws -> ApiOperation {
        try decode(makeObject(kind: kind, state: state, steps: steps, error: error))
    }

    private func decode(_ object: [String: Any]) throws -> ApiOperation {
        try JSONDecoder().decode(ApiOperation.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func makeObject(id: String = "operation", accountId: String = "account", kind: String = SAMPLE_ADDON_KIND, state: String,
                            steps: [String], error: String? = nil, createdAt: Int64 = 1) -> [String: Any] {
        var object: [String: Any] = [
            "id": id, "kind": kind, "accountId": accountId, "state": state, "createdAt": createdAt, "updatedAt": createdAt,
            "steps": zip(["deposit", "arrival", "buy", "settlement"], steps).map { ["id": $0, "state": $1] },
        ]
        if let error { object["error"] = ["code": error, "message": error] }
        return object
    }
}

/// Stands in for the web view the SDK runs in, and answers every call with nothing
private final class SdkWebView: WKWebView {
    var onDismiss: (() throws -> Void)?
    var dismissedIds: [String] = []
    var holdsNextDismissReply = false
    private(set) var heldReply: (() -> Void)?

    override func evaluateJavaScript(
        _ javaScriptString: String,
        completionHandler: (@MainActor @Sendable (Any?, Error?) -> Void)? = nil
    ) {
        completionHandler?(nil, nil)
    }

    override func __callAsyncJavaScript(
        _ functionBody: String,
        arguments: [String: Any]?,
        inFrame frame: WKFrameInfo?,
        in contentWorld: WKContentWorld,
        completionHandler: (@MainActor @Sendable (Any?, Error?) -> Void)?
    ) {
        if arguments?["methodName"] as? String == "operationsDismiss",
           let argumentsString = arguments?["argsString"] as? String,
           let ids = try? JSONDecoder().decode([String].self, from: Data(argumentsString.utf8)) {
            dismissedIds += ids
            do {
                try onDismiss?()
            } catch {
                XCTFail("\(error)")
            }
            if holdsNextDismissReply {
                holdsNextDismissReply = false
                heldReply = { completionHandler?(nil, nil) }
                return
            }
        }
        completionHandler?(nil, nil)
    }
}
