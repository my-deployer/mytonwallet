import Foundation
import Testing
@testable import AirAsFramework
@testable import WalletCore

@MainActor
struct PerpsOrderEndsTests {
    @Test(arguments: ["running", "unknown"], ["completed", "failed"])
    func sentOrderIsToldOnceItEnds(earlierState: String, endState: String) throws {
        var ends = PerpsOrderEnds()
        #expect(ends.take(from: ["order": try makeOrder(state: earlierState)], accountId: "a").isEmpty)
        let ended = ["order": try makeOrder(state: endState, stage: "finished")]
        #expect(ends.take(from: ended, accountId: "a").map(\.id) == ["order"])
        #expect(ends.take(from: ended, accountId: "a").isEmpty)
    }

    @Test func orderFirstSeenEndedIsNotTold() throws {
        var ends = PerpsOrderEnds()
        #expect(ends.take(from: ["order": try makeOrder(state: "failed", stage: "finished")], accountId: "a").isEmpty)
    }

    @Test func orderWithAnUnknownOutcomeIsNotTold() throws {
        var ends = PerpsOrderEnds()
        _ = ends.take(from: ["order": try makeOrder(state: "running")], accountId: "a")
        #expect(ends.take(from: ["order": try makeOrder(state: "unknown")], accountId: "a").isEmpty)
    }

    @Test func refusalBeforeSendingIsLeftToTheConfirmation() throws {
        var ends = PerpsOrderEnds()
        _ = ends.take(from: ["order": try makeOrder(state: "running", stage: "preparing")], accountId: "a")
        #expect(ends.take(from: ["order": try makeOrder(state: "failed", stage: "preparing")], accountId: "a").isEmpty)
    }

    @Test func refusalLearnedAfterTheConfirmationEndedAsUnknownIsTold() throws {
        var ends = PerpsOrderEnds()
        _ = ends.take(from: ["order": try makeOrder(state: "unknown", stage: "preparing")], accountId: "a")
        let ended = ["order": try makeOrder(state: "failed", stage: "preparing")]
        #expect(ends.take(from: ended, accountId: "a").map(\.id) == ["order"])
    }

    @Test func orderOfAnotherAccountWaitsUntilThatAccountIsCurrent() throws {
        var ends = PerpsOrderEnds()
        _ = ends.take(from: ["order": try makeOrder(state: "running")], accountId: "b")
        let ended = ["order": try makeOrder(state: "failed", stage: "finished")]
        #expect(ends.take(from: ended, accountId: "b").isEmpty)
        #expect(ends.take(from: ended, accountId: "a").map(\.id) == ["order"])
    }

    /// The SDK records these as long operations, which tell their own ends
    @Test(arguments: [
        ("open", #""paymentAmount":"20""#),
        ("close", #""paymentAmount":"0","withdrawToWallet":true"#),
        ("reduce", #""paymentAmount":"0""#),
        ("marginTopUp", #""paymentAmount":"20","funding":"balance""#),
    ])
    func recordedOrderIsNotTold(kind: String, payment: String) throws {
        var ends = PerpsOrderEnds()
        _ = ends.take(from: ["order": try makeOrder(kind: kind, payment: payment, state: "running")], accountId: "a")
        let ended = ["order": try makeOrder(kind: kind, payment: payment, state: "failed", stage: "finished")]
        #expect(ends.take(from: ended, accountId: "a").isEmpty)
    }

    @Test func closeThatKeepsItsProceedsInTheBalanceIsTold() throws {
        let payment = #""paymentAmount":"0","withdrawToWallet":false"#
        var ends = PerpsOrderEnds()
        _ = ends.take(from: ["order": try makeOrder(kind: "close", payment: payment, state: "running")], accountId: "a")
        let ended = ["order": try makeOrder(kind: "close", payment: payment, state: "completed", stage: "finished")]
        #expect(ends.take(from: ended, accountId: "a").map(\.id) == ["order"])
    }

    private func makeOrder(kind: String = "open", payment: String = #""paymentAmount":"20","funding":"balance""#,
                           state: String, stage: String = "trade") throws -> ApiPerpsOperation {
        var order = ApiPerpsOperation(id: "order", accountId: "a", assetId: "hyperliquid:hl:BTC", kind: kind, createdAt: 0)
        order.state = state
        order.stage = stage
        order.reviewedQuote = try JSONDecoder().decode(ApiPerpsQuote.self, from: Data("""
        {"id":"quote","accountId":"a","assetId":"hyperliquid:hl:BTC","kind":"\(kind)","side":"long","leverage":10,
         "inputAmount":"20","collateral":"20","size":"0.002","notional":"200","markPrice":"100000",\(payment),
         "bridgeFee":"0","expiresAt":0,"createdAt":0}
        """.utf8))
        return order
    }
}
