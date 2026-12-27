import UIKit
import WalletContext
import XCTest

@MainActor
final class AppLockWindowTests: XCTestCase {
    func testReplacingTheWalletRootKeepsTheLockInFrontUntilUnlock() {
        let wallet = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        wallet.rootViewController = UIViewController()
        wallet.makeKeyAndVisible()
        defer { wallet.isHidden = true }

        let passcode = UIViewController()
        let lock = AppLockWindow(over: wallet)
        lock.show(passcode)
        let home = UIViewController()
        wallet.rootViewController = home

        XCTAssertTrue(wallet.rootViewController === home)
        XCTAssertTrue(passcode.view.window === lock)
        XCTAssertFalse(lock.isHidden)
        XCTAssertGreaterThan(lock.windowLevel.rawValue, wallet.windowLevel.rawValue)
        XCTAssertTrue(wallet.accessibilityElementsHidden)
        XCTAssertFalse(wallet.isUserInteractionEnabled)

        lock.hide()
        XCTAssertTrue(lock.isHidden)
        XCTAssertFalse(wallet.accessibilityElementsHidden)
        XCTAssertTrue(wallet.isUserInteractionEnabled)
        XCTAssertTrue(wallet.rootViewController === home)
    }

    func testWalletWindowThatTakesFocusUnderTheLockGivesItBack() {
        let wallet = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let home = UIViewController()
        let field = UITextField(frame: CGRect(x: 20, y: 100, width: 300, height: 44))
        home.view.addSubview(field)
        wallet.rootViewController = home
        wallet.makeKeyAndVisible()
        defer { wallet.isHidden = true }

        let lock = AppLockWindow(over: wallet)
        lock.show(UIViewController())
        // UIKit does both when a sheet closes over a field that had focus
        XCTAssertTrue(field.becomeFirstResponder())
        wallet.makeKey()

        XCTAssertFalse(field.isFirstResponder)
        XCTAssertTrue(lock.isKeyWindow)

        lock.hide()
        XCTAssertTrue(wallet.isKeyWindow)
        XCTAssertTrue(field.becomeFirstResponder())
    }
}
