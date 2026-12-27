import UIKit
import XCTest
@testable import AirAsFramework

@MainActor
final class RootStateCoordinatorTests: XCTestCase {
    func testStartupFailureIsInstalledBeforeTheWindowBecomesKey() throws {
        let coordinator = RootStateCoordinator.shared
        let window = UIWindow(frame: UIScreen.main.bounds)
        coordinator.installAsRootViewController(on: window, animationDuration: nil)
        defer {
            coordinator.reset()
            window.isHidden = true
            window.rootViewController = nil
        }

        coordinator.transition(to: .unlock, animationDuration: nil)
        coordinator.transition(to: .startupFailure, animationDuration: nil)

        let host = coordinator.rootHostViewController
        XCTAssertFalse(window.isKeyWindow)
        XCTAssertEqual(host.currentRootState, .unlock)
        let failure = try XCTUnwrap(host.contentViewController as? StartupFailureVC)

        window.makeKeyAndVisible()
        coordinator.hideUnlockState()
        XCTAssertEqual(host.currentRootState, .startupFailure)
        XCTAssertTrue(failure.view.window === window)
    }
}
