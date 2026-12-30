import XCTest

/// A separate runner keeps Xcode from reinstalling or relaunching the app between warm passes.
@MainActor
class UIPerformanceTestCase: XCTestCase {
    private let environment = ProcessInfo.processInfo.environment
    lazy var app = XCUIApplication(bundleIdentifier: environment["UI_PERFORMANCE_STANDARD"] == "1"
        ? "org.mytonwallet.qa.uiperformance" : "org.mytonwallet.qa.switchbench")
    var elements: XCUIElementQuery { app.descendants(matching: .any) }

    func prepareHome() {
        continueAfterFailure = false
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let alert = springboard.alerts.firstMatch
        if alert.exists && (alert.label.contains("My Wallet") || alert.label.contains("UI Bench")) && alert.buttons["Don’t Allow"].exists {
            alert.buttons["Don’t Allow"].tap()
        }
        var requiredTabs = ["tab_futures"]
        if let addon = environment["ACCOUNT_SWITCH_ADDON_TAB"], !addon.isEmpty {
            requiredTabs.append("tab_\(addon)")
        }
        for id in requiredTabs {
            XCTAssertTrue(elements[id].firstMatch.waitForExistence(timeout: 30), "Enable \(id) in the top tabs")
        }
    }

    func beginPass() {
        print("UIPerformance ready")
        if environment["UI_PERFORMANCE_PROFILE"] == "1" {
            // Reserve the beginning of the trace for attaching Instruments.
            Thread.sleep(forTimeInterval: 6)
        }
    }
}
