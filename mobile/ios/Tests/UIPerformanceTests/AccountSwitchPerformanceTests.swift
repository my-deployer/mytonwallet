import XCTest

@MainActor
final class AccountSwitchPerformanceTests: UIPerformanceTestCase {
    func testExpandedCardRoundTrip() {
        prepareHome()
        let card = elements["home_wallet_name"].firstMatch
        if !card.exists {
            app.buttons["Expand"].firstMatch.tap()
        }
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        XCTAssertTrue(card.label.contains("Wallet 1"))
        XCTAssertTrue(card.isHittable)
        let balance = elements["home_balance"].firstMatch
        XCTAssertTrue(balance.waitForExistence(timeout: 3))
        let height = (balance.frame.midY - app.frame.minY) / app.frame.height
        XCTAssertTrue((0.15...0.35).contains(height))

        beginPass()
        for (index, wallet) in [2, 3, 4, 3, 2, 1].enumerated() {
            let fromLeft = index >= 3
            let start = app.coordinate(withNormalizedOffset: .init(dx: fromLeft ? 0.17 : 0.83, dy: height))
            let end = app.coordinate(withNormalizedOffset: .init(dx: fromLeft ? 0.83 : 0.17, dy: height))
            start.press(forDuration: 0.04, thenDragTo: end, withVelocity: XCUIGestureVelocity(830), thenHoldForDuration: 0.065)
            Thread.sleep(forTimeInterval: 0.9)
            XCTAssertTrue(card.label.contains("Wallet \(wallet)"), "Expected card \(wallet)")
            print("AccountSwitch card \(wallet)")
        }
        // The frame probe writes two seconds after the last gesture starts.
        Thread.sleep(forTimeInterval: 2)
    }
}
