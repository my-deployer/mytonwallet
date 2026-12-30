import UIKit
import WalletCore
import XCTest
@testable import UIComponents

@MainActor
final class ToastControllerTests: XCTestCase {
    /// The app takes away a toast it showed, as when it locks, but not another one that took its place
    func testHidingAToastTakesAwayOnlyTheOneWithItsId() throws {
        let container = UIView(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let controller = ToastController(containerView: container)
        var hides = 0
        let hidden = expectation(description: "The toast hid")
        controller.showToast(ToastConfig(id: "result", message: "Position Closed", duration: 60, onHide: {
            hides += 1
            hidden.fulfill()
        }))

        controller.hideToast(id: "another")
        // Longer than the toast takes to hide
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.6))
        XCTAssertEqual(hides, 0)
        XCTAssertTrue(container.subviews.contains { $0 is ToastView })

        controller.hideToast(id: "result")
        wait(for: [hidden], timeout: 2)
        XCTAssertEqual(hides, 1)
        XCTAssertFalse(container.subviews.contains { $0 is ToastView })
    }

    /// The tests have no keyboard to open, so this checks the guide that holds the toast above it: one without a frame,
    /// as the window's, never follows the keyboard. A safe area deeper than the toolbar must not lift the toast.
    func testKeyboardGuideHasAFrameAndLeavesTheToastOnTheToolbar() throws {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let screen = UIViewController()
        screen.additionalSafeAreaInsets.bottom = 120
        window.rootViewController = screen
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let toolbar = UILayoutGuide()
        screen.view.addLayoutGuide(toolbar)
        NSLayoutConstraint.activate([
            toolbar.topAnchor.constraint(equalTo: screen.view.bottomAnchor, constant: -80),
            toolbar.bottomAnchor.constraint(equalTo: screen.view.bottomAnchor),
            toolbar.leadingAnchor.constraint(equalTo: screen.view.leadingAnchor),
            toolbar.trailingAnchor.constraint(equalTo: screen.view.trailingAnchor),
        ])
        let controller = ToastController(containerView: screen.view)
        controller.keepAbove(toolbar, spacing: 15)

        controller.showToast(ToastConfig(message: "Copied", duration: 60))
        window.layoutIfNeeded()

        let toast = try XCTUnwrap(screen.view.subviews.first { $0 is ToastView })
        let guides = sequence(first: toast as UIView, next: \.superview).flatMap(\.constraints)
            .filter { $0.firstItem === toast }
            .compactMap { $0.secondItem as? UIKeyboardLayoutGuide }
        XCTAssertEqual(guides.count, 1)
        XCTAssertEqual(guides.first?.layoutFrame.width, 390)
        XCTAssertEqual(toast.frame.maxY, 844 - 80 - 15, accuracy: 0.5)
    }
}
