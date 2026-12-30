import GraphKit
import Testing
import UIKit
@testable import UIToken
import WalletContext
import WalletResources

@Suite @MainActor
struct TokenChartMarkPopupTests {
    private static let card = CGRect(x: 0, y: 0, width: 357, height: 264)

    init() {
        _ = WalletResourcesBundle.bundle.load()
    }

    @Test(arguments: [20, 120, 178, 240, 337] as [CGFloat], ["+1 USD₮", "+1,234,567.89 USD₮"])
    func leavesItsMarkInViewAndStaysOnTheCard(markX: CGFloat, amount: String) {
        let mark = CGRect(x: markX - 13, y: 90, width: 26, height: 26)
        let popup = TokenChartMarkPopup()

        popup.show(makeDetails(count: 12, amount: amount), beside: mark, top: 60, in: Self.card)

        #expect(!popup.frame.intersects(mark))
        #expect(Self.card.contains(popup.frame))
    }

    @Test func listsTheThreeNewestAndCountsTheOthers() {
        #expect(texts(of: makeDetails(count: 12, amount: "+1 USD₮")).dropFirst() == [
            "Received 0", "+1 USD₮", "Received 1", "+1 USD₮", "Received 2", "+1 USD₮", "+9",
        ])
    }

    @Test func listsAllFourRatherThanCountingTheLastOne() {
        #expect(texts(of: makeDetails(count: 4, amount: "+1 USD₮")).dropFirst() == [
            "Received 0", "+1 USD₮", "Received 1", "+1 USD₮", "Received 2", "+1 USD₮", "Received 3", "+1 USD₮",
        ])
    }

    /// The titles are in the language of the device, so they are compared with the dates it writes
    @Test func namesTheTimeOfOneMinuteTheDayOfOneDayOrTheFirstAndTheLastDay() throws {
        let calendar = Calendar.current
        let day = try #require(
            calendar.date(from: DateComponents(year: 2025, month: 9, day: 20, hour: 7, minute: 9))
        )
        let formatter = ChartDateFormatter.tokenChart

        func title(secondsBefore: TimeInterval) -> String? {
            texts(of: [day, day.addingTimeInterval(-secondsBefore)].map {
                makeDetails(at: $0.timeIntervalSince1970, title: "Received", amount: "+1 USD₮")
            }).first
        }

        #expect(title(secondsBefore: 0) == formatter.singleDateString(from: day, includesTime: true))
        #expect(title(secondsBefore: 3600) == formatter.singleDateString(from: day, includesTime: false))
        #expect(title(secondsBefore: 86400) == formatter.axisDateString(from: day.addingTimeInterval(-86400))
            + " – " + formatter.singleDateString(from: day, includesTime: false))
    }

    private func makeDetails(count: Int, amount: String) -> [CompactLineChartMarkerDetails] {
        (0..<count).map { makeDetails(at: 1_766_500_000 - Double($0), title: "Received \($0)", amount: amount) }
    }

    private func makeDetails(at timestamp: TimeInterval, title: String, amount: String) -> CompactLineChartMarkerDetails {
        CompactLineChartMarkerDetails(timestamp: timestamp, title: title, value: amount, valueColor: .label)
    }

    private func texts(of details: [CompactLineChartMarkerDetails]) -> [String] {
        let popup = TokenChartMarkPopup()
        popup.show(details, beside: .zero, top: 60, in: Self.card)
        return texts(in: popup)
    }

    private func texts(in view: UIView) -> [String] {
        if let label = view as? UILabel { return [label.text ?? ""] }
        return view.subviews.flatMap { texts(in: $0) }
    }
}
