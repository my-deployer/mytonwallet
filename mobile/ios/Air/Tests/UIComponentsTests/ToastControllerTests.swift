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
}
