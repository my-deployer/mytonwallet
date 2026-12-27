import UIKit
import WalletContext
import WalletResources
import XCTest
@testable import UIComponents

private let CELL_WIDTH: CGFloat = 361
private let STEP_IDS = ["deposit", "arrival", "buy", "settlement"]

@MainActor
final class OperationBannerRailTests: XCTestCase {
    func testRailSitsUnderTheStatusAcrossTheBanner() throws {
        let banner = layOut(makeData(phase: .inProgress, states: [.done, .active, .pending, .pending]))
        let rail = try XCTUnwrap(banner.rail)
        XCTAssertFalse(rail.isHidden)
        XCTAssertEqual(rail.frame.minY, try XCTUnwrap(banner.status).frame.maxY + 8, accuracy: 0.5)
        XCTAssertEqual(rail.frame.height, 12, accuracy: 0.5)
        XCTAssertEqual(rail.frame.minX, try XCTUnwrap(banner.title).frame.minX, accuracy: 0.5)
        XCTAssertEqual(rail.frame.maxX, CELL_WIDTH - 16, accuracy: 0.5)
        XCTAssertLessThanOrEqual(rail.frame.maxY, banner.view.bounds.height)
    }

    func testRailGoesUnderAButtonBesideTheStatus() throws {
        let banner = layOut(makeData(phase: .needsAction, states: [.done, .done, .needsAction, .pending], actionTitle: "Finish"))
        let rail = try XCTUnwrap(banner.rail)
        let button = try XCTUnwrap(banner.button)
        let status = try XCTUnwrap(banner.status)
        // Beside the status
        XCTAssertLessThan(button.frame.minY, status.frame.maxY)
        XCTAssertEqual(rail.frame.minY, status.frame.maxY + 8, accuracy: 0.5)
        XCTAssertGreaterThanOrEqual(rail.frame.minY, button.frame.maxY + 8 - 0.5)
        XCTAssertGreaterThan(rail.frame.maxX, button.frame.minX)
    }

    func testRailOfAStoppedOperationGoesUnderItsRetryButton() throws {
        let banner = layOut(makeData(phase: .failed, states: [.done, .done, .failed, .pending]))
        let rail = try XCTUnwrap(banner.rail)
        let button = try XCTUnwrap(banner.button)
        XCTAssertGreaterThanOrEqual(rail.frame.minY, button.frame.maxY + 8 - 0.5)
        XCTAssertGreaterThan(rail.frame.minY, try XCTUnwrap(banner.status).frame.maxY)
        XCTAssertLessThanOrEqual(rail.frame.maxY, banner.view.bounds.height)
    }

    func testRailIsBetweenTheStatusAndAButtonOnItsOwnRow() throws {
        let banner = layOut(makeData(phase: .needsAction, states: [.done, .done, .needsAction, .pending],
                                         actionTitle: "Finish the Buy That Waits for You"))
        let rail = try XCTUnwrap(banner.rail)
        let button = try XCTUnwrap(banner.button)
        XCTAssertEqual(rail.frame.minY, try XCTUnwrap(banner.status).frame.maxY + 8, accuracy: 0.5)
        XCTAssertGreaterThanOrEqual(button.frame.minY, rail.frame.maxY)
    }

    func testOperationWithFewerThanTwoStepsHasNoRail() throws {
        let plain = layOut(makeData(phase: .inProgress, states: []))
        let single = layOut(makeData(phase: .inProgress, states: [.active]))
        XCTAssertEqual(try XCTUnwrap(plain.rail).isHidden, true)
        XCTAssertEqual(try XCTUnwrap(single.rail).isHidden, true)
        XCTAssertEqual(single.view.bounds.height, plain.view.bounds.height, accuracy: 0.5)
        let railed = layOut(makeData(phase: .inProgress, states: [.active, .pending]))
        // The rail's row and the space above it
        XCTAssertEqual(railed.view.bounds.height - plain.view.bounds.height, 8 + 12, accuracy: 1)
    }

    func testRailIsDecoration() throws {
        let data = makeData(phase: .inProgress, states: [.done, .active, .pending, .pending])
        let banner = layOut(data)
        XCTAssertEqual(banner.view.accessibilityLabel, data.title + ", " + data.status)
        XCTAssertFalse(try XCTUnwrap(banner.rail).isAccessibilityElement)
    }

    @MainActor private struct LaidOutBanner {
        let view: OperationBannerView
        var rail: OperationStepRailView? { view.subviews.lazy.compactMap { $0 as? OperationStepRailView }.first }
        var title: UILabel? { labels.first }
        var status: UILabel? { labels.dropFirst().first }
        /// The button with a title, which closing has none of
        var button: UIButton? { view.subviews.lazy.compactMap { $0 as? UIButton }.first { !$0.isHidden && $0.configuration?.title != nil } }
        private var labels: [UILabel] { view.subviews.compactMap { $0 as? UILabel } }
    }

    /// Sizes the banner as a collection view does its cell
    private func layOut(_ data: OperationDisplayData) -> LaidOutBanner {
        _ = WalletResourcesBundle.bundle.load()
        let cell = OperationBannerCell(frame: CGRect(x: 0, y: 0, width: CELL_WIDTH, height: 64))
        cell.configure(data)
        let attributes = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: 0, section: 0))
        attributes.size = CGSize(width: CELL_WIDTH, height: 64)
        cell.frame = CGRect(origin: .zero, size: cell.preferredLayoutAttributesFitting(attributes).size)
        cell.layoutIfNeeded()
        return LaidOutBanner(view: cell.banner)
    }

    private func makeData(phase: OperationDisplayData.Phase, states: [OperationDisplayData.Step.State],
                          actionTitle: String? = nil) -> OperationDisplayData {
        OperationDisplayData(id: "operation", phase: phase, title: "Buying Yes", subtitle: "Market", status: "Waiting for funds to arrive",
                             progress: 0.5, actionTitle: actionTitle,
                             steps: zip(STEP_IDS, states).map { OperationDisplayData.Step(id: $0, title: "", state: $1) })
    }
}
