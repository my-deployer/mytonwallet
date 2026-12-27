import UIKit
import XCTest
import UIComponents
@testable import AirAsFramework

@MainActor
final class VisibleContentViewControllerTests: XCTestCase {
    func testRootFallsBackToItselfUntilNewContentIsInstalled() {
        let host = RootHostVC()
        host.setContentViewController(UIViewController(), rootState: .active, animationDuration: nil)
        host.reset()
        XCTAssertTrue(host.visibleContentViewController === host)

        let screen = UIViewController()
        let navigation = UINavigationController(rootViewController: screen)
        host.setContentViewController(navigation, rootState: .active, animationDuration: nil)
        XCTAssertTrue(host.visibleContentViewController === screen)
    }

    func testProviderPointingBackToItsNavigationControllerStopsAtTheVisibleScreen() {
        final class Screen: UIViewController, VisibleContentProviding {
            var visibleContentProviderViewController: UIViewController { navigationController ?? self }
        }

        let screen = Screen()
        let navigation = UINavigationController(rootViewController: screen)
        XCTAssertTrue(navigation.visibleContentViewController === screen)
    }

    func testSplitViewFollowsTheSelectedTabAndItsNavigationStack() {
        let screen = UIViewController()
        let navigation = UINavigationController(rootViewController: UIViewController())
        navigation.pushViewController(screen, animated: false)
        let tabs = UITabBarController()
        tabs.viewControllers = [UIViewController(), navigation]
        tabs.selectedIndex = 1
        let split = UISplitViewController()
        split.viewControllers = [UIViewController(), tabs]

        XCTAssertTrue(split.visibleContentViewController === screen)
    }
}
