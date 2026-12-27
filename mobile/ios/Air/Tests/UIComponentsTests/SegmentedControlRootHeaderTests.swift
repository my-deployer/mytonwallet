import UIKit
import XCTest
@testable import UIComponents

@MainActor
final class SegmentedControlRootHeaderTests: XCTestCase {
    func testFiveRootTabsKeepTheirTitlesAndPaddingAcrossWidthsAndLocalizations() throws {
        let titlesByLocale = [
            ["Wallet", "Market", "Futures", "Agent", "Explore"],
            ["Кошелёк", "Рынок", "Фьючерсы", "Агент", "Обзор"],
            ["المحفظة", "السوق", "العقود الآجلة", "المساعد", "استكشاف"],
            ["Wallet", "Global Futures Markets", "X", "Y", "Z"],
        ]
        for titles in titlesByLocale {
            for headerWidth: CGFloat in [234, 289, 316, 600] {
                let (control, model) = makeControl(titles: titles, width: headerWidth)
                let scroll = try XCTUnwrap(descendants(control).compactMap { $0 as? UIScrollView }.first)
                let layouts = try XCTUnwrap(model.itemLayouts())
                let naturalWidth = model.calculateContentWidth(includeBackground: false)
                XCTAssertEqual(scroll.isScrollEnabled, naturalWidth > scroll.bounds.width)
                for (layout, title) in zip(layouts, titles) {
                    let textWidth = (title as NSString).size(withAttributes: [.font: model.font]).width
                    XCTAssertGreaterThanOrEqual(layout.labelFrame.width, textWidth + 2 * model.constants.innerPadding, title)
                }
            }
        }
    }

    func testOverflowScrollsSelectedTabIntoViewAndAdaptsToResizingInBothDirections() throws {
        for direction in [UISemanticContentAttribute.forceLeftToRight, .forceRightToLeft] {
            let (control, model) = makeControl(titles: ["Wallet", "Market", "Futures", "Agent", "Explore"], width: 234)
            control.semanticContentAttribute = direction
            control.setNeedsLayout()
            control.layoutIfNeeded()
            let scroll = try XCTUnwrap(descendants(control).compactMap { $0 as? UIScrollView }.first)
            XCTAssertTrue(scroll.isScrollEnabled)

            for index in [4, 0, 3] {
                control.setPagingProgress(CGFloat(index))
                let selected = try XCTUnwrap(control.contextMenuActivationView(forItemId: String(index)))
                let frame = selected.convert(selected.bounds, to: scroll)
                XCTAssertGreaterThanOrEqual(frame.minX, scroll.bounds.minX - 0.5)
                XCTAssertLessThanOrEqual(frame.maxX, scroll.bounds.maxX + 0.5)
                XCTAssertEqual(model.selectedItem?.id, String(index))
            }

            control.frame.size.width = 600
            control.layoutIfNeeded()
            XCTAssertFalse(scroll.isScrollEnabled)
            control.frame.size.width = 234
            control.layoutIfNeeded()
            XCTAssertTrue(scroll.isScrollEnabled)
            let selected = try XCTUnwrap(control.contextMenuActivationView(forItemId: "3"))
            let frame = selected.convert(selected.bounds, to: scroll)
            XCTAssertGreaterThanOrEqual(frame.minX, scroll.bounds.minX - 0.5)
            XCTAssertLessThanOrEqual(frame.maxX, scroll.bounds.maxX + 0.5)
        }
    }

    func testRootTabsScrollWhenFittingWouldCrowdTitlesOrShrinkTapTargets() throws {
        for (titles, headerWidth) in [
            (["Wallet", "Market", "Agent", "Explore"], CGFloat(234)),
            (["X", "Market", "Agent", "Explore"], CGFloat(289)),
        ] {
            let (control, _) = makeControl(titles: titles, width: headerWidth)
            let scroll = try XCTUnwrap(descendants(control).compactMap { $0 as? UIScrollView }.first)
            XCTAssertTrue(scroll.isScrollEnabled)
            XCTAssertGreaterThan(scroll.contentSize.width, scroll.bounds.width)

            let labels = descendants(scroll).compactMap { $0 as? UILabel }
            XCTAssertEqual(labels.map(\.text), titles)
            for label in labels {
                XCTAssertEqual(label.bounds.width - label.intrinsicContentSize.width, 36, accuracy: 1)
            }
        }
    }

    func testFourRootTabsFitPhoneHeadersInBothDirections() throws {
        let titles = ["Wallet", "Market", "Agent", "Explore"]
        for direction in [UISemanticContentAttribute.forceLeftToRight, .forceRightToLeft] {
            for phoneWidth: CGFloat in [375, 393] {
                let headerWidth = phoneWidth - 32 - 44 - 10
                let (control, _) = makeControl(titles: titles, width: headerWidth)
                control.semanticContentAttribute = direction
                control.setNeedsLayout()
                control.layoutIfNeeded()

                let scroll = try XCTUnwrap(descendants(control).compactMap { $0 as? UIScrollView }.first)
                XCTAssertFalse(scroll.isScrollEnabled)
                let labels = descendants(scroll).compactMap { $0 as? UILabel }
                XCTAssertEqual(labels.map(\.text), titles)
                for label in labels {
                    XCTAssertGreaterThanOrEqual(label.bounds.width, label.intrinsicContentSize.width)
                }
                let targets = try XCTUnwrap(control.accessibilityElements as? [UIView])
                XCTAssertEqual(targets.map(\.accessibilityLabel), titles)
                let lens = try XCTUnwrap(descendants(control).compactMap { $0 as? WSegmentedControlLensView }.first)
                for (index, target) in targets.enumerated() {
                    control.setPagingProgress(CGFloat(index))
                    let frame = target.convert(target.bounds, to: lens)
                    XCTAssertGreaterThanOrEqual(frame.width, 44)
                    XCTAssertGreaterThanOrEqual(frame.minX, -0.5)
                    XCTAssertLessThanOrEqual(frame.maxX, lens.bounds.width + 0.5)
                    XCTAssertTrue(target.accessibilityTraits.contains(.selected))
                    let selection = try XCTUnwrap(lens.selectionFrame)
                    XCTAssertEqual(selection.minX, frame.minX, accuracy: 0.5)
                    XCTAssertEqual(selection.maxX, frame.maxX, accuracy: 0.5)
                }
            }
        }
    }

    private func makeControl(titles: [String], width: CGFloat) -> (WSegmentedControl, SegmentedControlModel) {
        let model = SegmentedControlModel(
            items: titles.enumerated().map {
                SegmentedControlItem(id: String($0.offset), title: $0.element, viewController: Content())
            },
            selection: .init(item1: "0"),
            style: .compactRootHeader
        )
        let control = WSegmentedControl(model: model)
        control.frame = CGRect(x: 0, y: 0, width: width, height: 40)
        control.layoutIfNeeded()
        return (control, model)
    }

    private func descendants(_ view: UIView) -> [UIView] {
        view.subviews.flatMap { [$0] + descendants($0) }
    }

    private final class Content: UIViewController, WSegmentedControllerContent {
        var onScroll: ((CGFloat) -> Void)?
        var scrollingView: UIScrollView? { nil }
        func scrollToTop(animated: Bool) {}
        func calculateHeight(isHosted: Bool) -> CGFloat { 0 }
    }
}
