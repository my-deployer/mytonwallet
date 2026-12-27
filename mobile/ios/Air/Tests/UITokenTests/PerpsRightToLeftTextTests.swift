import CoreText
import SwiftUI
import Testing
import UIComponents
import UIKit
import WalletContext
import WalletCore
import WalletResources
@testable import UIToken

@MainActor @Suite(.serialized)
struct PerpsRightToLeftTextTests {
    init() { _ = WalletResourcesBundle.bundle.load() }

    @Test(arguments: ["ar", "fa"], ["$49 765", "$57.911", "4 012 345 ₽"])
    func amountsKeepTheirOrderAfterRightToLeftText(language: String, amount: String) throws {
        let texts = try withMessageLanguage(language) {
            try #require(lang("Price") != "Price")
            let data = order(amount: amount)
            let view = PerpsOrderView(state: PerpsOrderState(data: data) { _ in }, selectFunding: {}, selectLeverage: {})
            let current = try #require(descendants(view).first { $0.accessibilityIdentifier == "futures_order_current" })
            let currentLabel = descendants(current).compactMap { $0 as? UILabel }.first
            let feeRow = PerpsFeeRow(id: "network", title: lang("Network Fee"), value: amount)
            return [
                data.priceText,
                try #require(text(of: "futures_order_liquidation_price", in: view)),
                try #require(text(of: "futures_order_position_size", in: view)),
                try #require(currentLabel?.attributedText?.string),
                PerpsFeeSummaryRow(fee: amount, rows: [feeRow]).hint,
            ]
        }
        for text in texts { #expect(drawnLine(text).contains(amount), "\(text)") }
    }

    /// The order has no leverage, as `L10n` takes the words around it in the language of the process
    @Test(arguments: [("ar", "لونغ"), ("fa", "لانگ")])
    func finishedOrderReadsFromRightToLeft(language: String, side: String) throws {
        let detail = try withMessageLanguage(language) { try finishedOrderDetail() }
        #expect(drawnLine(detail) == "$18 970 · " + String(side.reversed()) + " BTC")
    }

    @Test(arguments: ["ar", "fa"])
    func negativeFundingRateKeepsItsMinusBeforeTheNumber(language: String) throws {
        let rate = try withMessageLanguage(language) {
            try #require(PerpsSDKAdapter.market(try marketAsset(fundingPercent: "-0.0012"), canTrade: true).fundingRate)
        }
        // `market` takes the interval in the language of the process, so an Arabic word turns the line right to left here
        #expect(drawnLine("سعر " + rate).contains("-0.0012%"))
    }

    /// The arrow and the sign don't mirror, so the amounts look the same in both directions
    @Test(arguments: [
        SummaryAmounts(previous: 5, current: 1234.56, currency: .USD),
        SummaryAmounts(previous: 5, current: 123_456, currency: .RUB),
        SummaryAmounts(previous: 0.5, current: 12.3456, currency: .BTC),
        SummaryAmounts(current: -1234.56, currency: .USD),
        SummaryAmounts(current: 1234.56, currency: .USD),
    ])
    func summaryAmountsReadTheSameInBothLayoutDirections(amounts: SummaryAmounts) throws {
        let expected = try drawnAmounts(amounts, layoutDirection: .leftToRight)
        let drawn = try drawnAmounts(amounts, layoutDirection: .rightToLeft)
        try #require(expected.inkCount > 100)
        #expect(abs(expected.width - drawn.width) <= 1)
        // A shift by a fraction of a pixel changes only the edges of the glyphs
        #expect(expected.countDifferences(from: drawn) < expected.inkCount / 4)
    }

    @Test func textOfOtherLanguagesHasNoInvisibleMarks() throws {
        try withMessageLanguage("en") {
            #expect(order(amount: "$49 765").priceText == "Price $49 765")
            let detail = try finishedOrderDetail()
            #expect(detail == "BTC Long · $18 970")
        }
    }

    private func order(amount: String) -> PerpsOrderDisplayData {
        var data = PerpsOrderDisplayData(token: .ETH, direction: .long, paymentToken: .ETH, input: .init(amount: "100", leverage: 5),
                                         maxLeverage: 40)
        data.price = amount
        data.positionSize = amount
        data.editingPosition = .init(id: "position", currentInput: .init(text: "100"), currentCollateral: "100", currentAmount: amount,
                                     currentLeverage: 5, liquidationPrice: amount)
        return data
    }

    private func marketAsset(fundingPercent: String) throws -> ApiPerpsAsset {
        try JSONDecoder().decode(ApiPerpsAsset.self, from: Data("""
        {"id":"eth","name":"ETH","symbol":"ETH","chain":"hyperliquid","provider":"hyperliquid","dex":"","szDecimals":4,"maxLeverage":40,
         "context":{"markPx":"2000","prevDayPx":"1950","funding":"0","fundingPercent":"\(fundingPercent)","fundingIntervalHours":8}}
        """.utf8))
    }

    private func drawnAmounts(_ amounts: SummaryAmounts, layoutDirection: LayoutDirection) throws -> Ink {
        let view = PerpsPositionSummaryView(token: .ETH, direction: .long, leverage: 5,
                                            margin: .fromDouble(amounts.current, amounts.currency),
                                            previousMargin: amounts.previous.map { .fromDouble($0, amounts.currency) },
                                            showsPlus: true, accessibilityPrefix: "futures_review")
            .frame(width: 400)
            .background(Color.white)
            .environment(\.colorScheme, .light)
            .environment(\.layoutDirection, layoutDirection)
        let renderer = ImageRenderer(content: view)
        renderer.scale = 2
        let image = try #require(renderer.cgImage)
        // The icon with its badge takes the first 92 points
        let top = 96 * 2
        return Ink(try #require(image.cropping(to: CGRect(x: 0, y: top, width: image.width, height: image.height - top))))
    }

    private func finishedOrderDetail() throws -> String {
        let operation = try JSONDecoder().decode(ApiOperation.self, from: Data("""
        {"id":"order","kind":"perpsOrder","accountId":"account","state":"completed","createdAt":1,"updatedAt":1,
         "steps":[{"id":"deposit","state":"done"},{"id":"trade","state":"done"}],
         "order":{"kind":"open","assetId":"hyperliquid:hl:BTC","side":"long","amount":"18970"}}
        """.utf8))
        let lines = try #require(OperationDisplayAdapter.makePerpsResultLines(operation, hidesAmounts: false))
        return lines.detail
    }

    private func text(of identifier: String, in view: UIView) -> String? {
        (descendants(view).first { $0.accessibilityIdentifier == identifier } as? UILabel)?.attributedText?.string
    }

    private func descendants(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + descendants($0) } }

    /// The text as a label lays it out, from left to right, without its bidi marks
    private func drawnLine(_ text: String) -> String {
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: text))
        let runs = (CTLineGetGlyphRuns(line) as! [CTRun]).filter { CTRunGetGlyphCount($0) > 0 }.map { run in
            var origin = CGPoint.zero
            CTRunGetPositions(run, CFRange(location: 0, length: 1), &origin)
            let range = CTRunGetStringRange(run)
            let characters = (text as NSString).substring(with: NSRange(location: range.location, length: range.length))
            return (x: origin.x, text: CTRunGetStatus(run).contains(.rightToLeft) ? String(characters.reversed()) : characters)
        }
        let drawn = runs.sorted { $0.x < $1.x }.map(\.text).joined()
        return String(String.UnicodeScalarView(drawn.unicodeScalars.filter { $0.properties.generalCategory != .format }))
    }
}

struct SummaryAmounts: Sendable {
    var previous: Double?
    let current: Double
    let currency: MBaseCurrency
}

/// The dark pixels of a picture, cropped to the columns that have any
private struct Ink {
    let columns: [[Bool]]

    var width: Int { columns.count }
    var inkCount: Int { columns.joined().count { $0 } }

    init(_ image: CGImage) {
        let (width, height) = (image.width, image.height)
        var pixels = [UInt8](repeating: 255, count: width * height)
        pixels.withUnsafeMutableBytes { buffer in
            let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                                    space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
            context?.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        }
        let all = (0..<width).map { x in (0..<height).map { y in pixels[y * width + x] < 200 } }
        let first = all.firstIndex { $0.contains(true) } ?? 0
        let last = all.lastIndex { $0.contains(true) } ?? -1
        columns = Array(all[first..<(last + 1)])
    }

    func countDifferences(from other: Ink) -> Int {
        zip(columns, other.columns).reduce(0) { sum, pair in sum + zip(pair.0, pair.1).count { $0 != $1 } }
    }
}
