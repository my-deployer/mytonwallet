import Foundation
import UIKit
import WalletContext
import WalletCore
import WalletResources
import XCTest
@testable import UIComponents

@MainActor
final class PerpsWalletActivityTests: XCTestCase {
    override func setUp() {
        super.setUp()
        _ = WalletResourcesBundle.bundle.load()
    }

    func testWalletRowWithItsTradeShowsTheResultAfterFeesAsFuturesDoes() throws {
        let row = try XCTUnwrap(PerpsTradeActivity.make(
            walletActivity: try walletActivity(kind: "close", direction: "withdraw", amount: "16.93"),
            fill: try fill(event: "closed", netPnl: "-0.12"),
            asset: try asset()
        ))
        XCTAssertEqual(row.title, L10n.perpsActivityClosed(asset: "BTC"))
        XCTAssertEqual(row.badge, "2x " + lang("Long"))
        // A loss reads in the text color, as a sent transfer does
        XCTAssertEqual(row.amount.tone, .neutral)
        XCTAssertFalse(row.amount.text.contains("16.93"))
        XCTAssertEqual(row.detail, lang("Loss"))
        XCTAssertNil(row.operationStatus)
    }

    func testCloseUnderWayShowsTheResultItsReviewExpectedUntilItsTradeComes() throws {
        let quote = try JSONDecoder().decode(ApiPerpsQuote.self, from: Data("""
        {"id":"quote","accountId":"wallet","assetId":"hyperliquid:hl:BTC","kind":"close","side":"long","leverage":2,
         "inputAmount":"0","collateral":"0","previousCollateral":"11.33","equity":"11.61","profitLoss":"0.28",
         "size":"0","previousSize":"0.0002","notional":"0","previousNotional":"23","markPrice":"100000",
         "paymentAmount":"0","bridgeFee":"0.2","expiresAt":1798759860000,"createdAt":1798759800000}
        """.utf8))
        let underWay = try walletActivity(kind: "close", direction: "withdraw", amount: "11.6", status: "pendingTrusted")
        let row = try XCTUnwrap(PerpsTradeActivity.make(walletActivity: underWay, fill: nil, asset: try asset(), quote: quote))
        XCTAssertEqual(row.amount.tone, .positive)
        XCTAssertFalse(row.amount.text.contains("11"))
        // It is the review's estimate until the trade tells the real one, as on Classic
        XCTAssertEqual(row.detail, lang("Est. Profit"))
    }

    func testWalletRowWithoutItsTradeShowsItsTransferInDollarsWithoutACaption() throws {
        let row = try XCTUnwrap(PerpsTradeActivity.make(
            walletActivity: try walletActivity(kind: "increase", direction: "deposit", amount: "5.56"),
            fill: nil,
            asset: nil
        ))
        XCTAssertEqual(row.title, L10n.perpsActivityIncreased(asset: "BTC"))
        XCTAssertEqual(row.badge, "2x " + lang("Long"))
        XCTAssertEqual(row.amount.text, PerpsFormatting.roundedMoney("5.56"))
        XCTAssertEqual(row.detail, "")
        XCTAssertEqual(row.event, .increased)
    }

    func testOpeningUnderWayShowsWhatItIsToPutIn() throws {
        let credited = try XCTUnwrap(PerpsTradeActivity.make(
            walletActivity: try walletActivity(kind: "increase", direction: "deposit", amount: "5.56", status: "pendingTrusted",
                                               creditedAmount: "5.36"),
            fill: nil, asset: nil
        ))
        // Invested keeps its cents
        XCTAssertEqual(credited.amount.text, "$5.36")
        XCTAssertEqual(credited.detail, lang("Invested"))
        let order = try JSONDecoder().decode(ApiOperation.PerpsOrder.self, from: Data("""
        {"kind":"increase","assetId":"hyperliquid:hl:BTC","amount":"5.25"}
        """.utf8))
        let reviewed = try XCTUnwrap(PerpsTradeActivity.make(
            walletActivity: try walletActivity(kind: "increase", direction: "deposit", amount: "5.56", status: "pendingTrusted",
                                               creditedAmount: "5.36"),
            fill: nil, asset: nil, order: order
        ))
        XCTAssertEqual(reviewed.amount.text, "$5.25")
        XCTAssertEqual(reviewed.detail, lang("Invested"))
        let closing = try XCTUnwrap(PerpsTradeActivity.make(
            walletActivity: try walletActivity(kind: "close", direction: "withdraw", amount: "17", status: "pendingTrusted"),
            fill: nil, asset: nil
        ))
        XCTAssertEqual(closing.detail, "")
    }

    /// Hidden amounts put a strip over each line of the value, as on the wallet feed
    func testEachLineOfTheValueHidesOnItsOwn() throws {
        let row = try XCTUnwrap(PerpsTradeActivity.make(
            walletActivity: try walletActivity(kind: "close", direction: "withdraw", amount: "16.93"),
            fill: try fill(event: "closed", netPnl: "-0.12"),
            asset: try asset()
        ))
        let cell = PerpsTradeActivityCell(frame: CGRect(x: 0, y: 0, width: 320, height: ActivitySummaryCell.rowHeight))
        cell.configure(row, isStale: false, accessibilityPrefix: "trade.")
        let amount = try XCTUnwrap(mask(of: cell.amountLabel))
        let detail = try XCTUnwrap(mask(of: cell.detailLabel))
        XCTAssertFalse(amount === detail)
        XCTAssertFalse(detail.isHidden)
    }

    func testWalletRowUnderWayReadsAsInProgress() throws {
        let row = try XCTUnwrap(PerpsTradeActivity.make(
            walletActivity: try walletActivity(kind: "open", direction: "deposit", amount: "12", status: "pendingTrusted"),
            fill: nil,
            asset: nil
        ))
        XCTAssertEqual(row.operationStatus, .pendingTrusted)
        XCTAssertTrue(row.date.hasPrefix(lang("In Progress")))
        // In the present while under way, and as what didn't happen once failed, as on Classic
        XCTAssertEqual(row.title, L10n.perpsActivityOpening(asset: "BTC"))
        let failed = try XCTUnwrap(PerpsTradeActivity.make(
            walletActivity: try walletActivity(kind: "close", direction: "withdraw", amount: "12", status: "failed"),
            fill: try fill(event: "closed", netPnl: "-0.12"), asset: try asset()
        ))
        XCTAssertEqual(failed.title, L10n.perpsActivityCloseAction(asset: "BTC"))
    }

    /// The review of a reduce tells the whole position's profit or loss, so a reduce under way shows its transfer instead
    func testReduceUnderWayShowsNoExpectedResult() throws {
        let quote = try JSONDecoder().decode(ApiPerpsQuote.self, from: Data("""
        {"id":"quote","accountId":"wallet","assetId":"hyperliquid:hl:BTC","kind":"reduce","side":"long","leverage":2,
         "inputAmount":"0","collateral":"0","previousCollateral":"11.33","equity":"11.61","profitLoss":"0.28",
         "size":"0","previousSize":"0.0002","notional":"0","previousNotional":"23","markPrice":"100000",
         "paymentAmount":"0","bridgeFee":"0.2","expiresAt":1798759860000,"createdAt":1798759800000}
        """.utf8))
        let underWay = try walletActivity(kind: "reduce", direction: "withdraw", amount: "11.6", status: "pendingTrusted")
        let row = try XCTUnwrap(PerpsTradeActivity.make(walletActivity: underWay, fill: nil, asset: try asset(), quote: quote))
        XCTAssertEqual(row.detail, "")
        XCTAssertNotEqual(row.amount.tone, .positive)
    }

    func testFailedTradeHasNoCaption() throws {
        var trade = try fill(event: "opened")
        trade.status = "failed"
        let row = PerpsTradeActivity(fill: trade, asset: try asset())
        XCTAssertFalse(row.amount.text.isEmpty)
        XCTAssertEqual(row.detail, "")
    }

    /// A close whose proceeds didn't reach the wallet reads as its trade, marked as failed beside it, or telling where to
    /// look when the withdrawal may have gone through
    func testCloseWhoseProceedsDidntReachTheWalletIsItsTradeTellingTheStop() throws {
        let failed = try XCTUnwrap(PerpsTradeActivity.make(
            walletActivity: try walletActivity(kind: "close", direction: "withdraw", amount: "0"),
            fill: try fill(event: "closed", netPnl: "-0.12"), asset: try asset(), withdrawalStop: .failed
        ))
        XCTAssertEqual(failed.title, L10n.perpsActivityClosed(asset: "BTC"))
        XCTAssertEqual(failed.badge, "2x " + lang("Long"))
        XCTAssertEqual(failed.detail, lang("Loss"))
        XCTAssertEqual(failed.glyph, .close)
        XCTAssertEqual(failed.operationStatus, .failed)
        XCTAssertEqual(failed.icon.gradientColors, UIColor.air.redGradient)
        XCTAssertTrue(failed.date.hasPrefix(lang("PerpsWithdrawalFailedTitle") + " · "))

        let uncertain = try XCTUnwrap(PerpsTradeActivity.make(
            walletActivity: try walletActivity(kind: "close", direction: "withdraw", amount: "0"),
            fill: try fill(event: "closed", netPnl: "-0.12"), asset: try asset(), withdrawalStop: .uncertain
        ))
        XCTAssertNil(uncertain.operationStatus)
        XCTAssertEqual(uncertain.icon.gradientColors, UIColor.air.blueGradient)
        XCTAssertTrue(uncertain.date.hasPrefix(lang("$operation_check_activity") + " · "))

        // Before the history has the trade, the row of the close tells the same
        let withoutTrade = try XCTUnwrap(PerpsTradeActivity.make(
            walletActivity: try walletActivity(kind: "close", direction: "withdraw", amount: "0"),
            fill: nil, asset: try asset(), withdrawalStop: .failed
        ))
        XCTAssertEqual(withoutTrade.title, L10n.perpsActivityClosed(asset: "BTC"))
        XCTAssertEqual(withoutTrade.operationStatus, .failed)
        XCTAssertTrue(withoutTrade.date.hasPrefix(lang("PerpsWithdrawalFailedTitle") + " · "))
    }

    func testIconShowsTheActionAndTurnsRedForALiquidationOrAFailureAndGreenForAWithdrawal() throws {
        let leverage = try XCTUnwrap(PerpsTradeActivity.make(
            walletActivity: try walletActivity(kind: "leverage", direction: "deposit", amount: "3"), fill: nil, asset: nil
        ))
        XCTAssertEqual(leverage.glyph, .leverage)
        XCTAssertEqual(leverage.icon.gradientColors, UIColor.air.blueGradient)
        var partialLiquidation = try fill(event: "reduced")
        partialLiquidation.isPartialLiquidation = true
        let liquidated = PerpsTradeActivity(fill: partialLiquidation, asset: try asset())
        XCTAssertEqual(liquidated.glyph, .liquidation)
        XCTAssertEqual(liquidated.icon.gradientColors, UIColor.air.redGradient)
        XCTAssertEqual(PerpsTradeActivity.icon(.close, isFailed: true).gradientColors, UIColor.air.redGradient)
        // A withdrawal to the wallet is green, as a received transfer
        XCTAssertEqual(PerpsTradeActivity.icon(.withdrawal, isFailed: false).gradientColors, UIColor.air.greenGradient)
        XCTAssertEqual(PerpsTradeActivity.icon(.deposit, isFailed: false).gradientColors, UIColor.air.blueGradient)
    }

    func testBareTransferIsNoFuturesAction() throws {
        XCTAssertNil(PerpsTradeActivity.make(
            walletActivity: try walletActivity(kind: nil, direction: "withdraw", amount: "10"),
            fill: nil,
            asset: nil
        ))
    }

    func testRowsGroupByTheDayTheyWereMadeInTheirOrder() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        // Jan 1, 2027 at 10:00, then Dec 31, 2026 at 23:30 and 08:00 UTC
        let times: [Int64] = [1_798_797_600_000, 1_798_759_800_000, 1_798_704_000_000]
        let rows = try times.map { PerpsTradeActivity(fill: try fill(event: "opened", time: $0), asset: try asset()) }
        let groups = rows.groupedByDay(calendar: calendar)
        XCTAssertEqual(groups.map(\.day), [Date(timeIntervalSince1970: 1_798_761_600), Date(timeIntervalSince1970: 1_798_675_200)])
        XCTAssertEqual(groups.map(\.activities.count), [1, 2])
    }

    private func mask(of view: UIView) -> UIView? { sequence(first: view) { $0.superview }.first { $0 is WSensitiveData<UILabel> } }

    private func walletActivity(kind: String?, direction: String, amount: String, status: String = "completed",
                                creditedAmount: String? = nil) throws -> ApiFuturesActivity {
        let operation = kind.map {
            #","operation":{"kind":"\#($0)","positionId":"p","assetId":"hyperliquid:hl:BTC","side":"long","leverage":2,"orderId":7}"#
        } ?? ""
        let deposit = creditedAmount.map {
            #","deposit":{"grossAmount":"\#(amount)","bridgeFee":"0.2","creditedAmount":"\#($0)"}"#
        } ?? ""
        return try JSONDecoder().decode(ApiFuturesActivity.self, from: Data("""
        {"id":"journal::backend-perps","kind":"perps","timestamp":1798759800000,"status":"\(status)","tokenId":"arbitrum-usdc",
         "amount":"\(amount)","hashes":[],"direction":"\(direction)","stage":"executed"\(operation)\(deposit)}
        """.utf8))
    }

    private func fill(event: String, netPnl: String? = nil, time: Int64 = 1_798_759_800_000) throws -> ApiPerpsFill {
        let result = netPnl.map { #","netPnl":"\#($0)""# } ?? ""
        return try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
        {"activityId":"trade-\(time)","coin":"BTC","oid":7,"time":\(time),"feeToken":"USDC","eventKind":"\(event)",
         "positionSide":"long","leverage":2,"notional":"34"\(result)}
        """.utf8))
    }

    private func asset() throws -> ApiPerpsAsset {
        try JSONDecoder().decode(ApiPerpsAsset.self, from: Data("""
        {"id":"hyperliquid:hl:BTC","name":"BTC","symbol":"BTC","dex":"","szDecimals":4,"maxLeverage":40,"context":{"markPx":"100"}}
        """.utf8))
    }
}
