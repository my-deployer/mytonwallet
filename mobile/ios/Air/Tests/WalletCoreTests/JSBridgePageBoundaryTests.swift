import Foundation
import Testing
import WebKit
@testable import WalletCore

@Suite("JS bridge SDK page boundary")
@MainActor
struct JSBridgePageBoundaryTests {
    enum Navigation: CaseIterable, Sendable {
        case firstPageLoad, anotherPage, frame, newWindow
    }

    @Test(arguments: Navigation.allCases)
    func onlyTheSdkPageLoadsAndOnlyIntoTheMainFrame(_ navigation: Navigation) async {
        let webView = WKWebView()
        let bridge = JSWebViewBridge(testWebView: webView)
        let anotherPage = URL(string: "https://example.com/")!
        let action = switch navigation {
        case .firstPageLoad: TestNavigationAction(url: testSdkPageURL, target: TestFrameInfo())
        case .anotherPage: TestNavigationAction(url: anotherPage, target: TestFrameInfo(url: anotherPage))
        case .frame: TestNavigationAction(url: testSdkPageURL, target: TestFrameInfo(isMainFrame: false))
        case .newWindow: TestNavigationAction(url: testSdkPageURL, target: nil)
        }

        let policy = await bridge.webView(webView, decidePolicyFor: action)

        #expect(policy == (navigation == .firstPageLoad ? .allow : .cancel))
    }
}

@MainActor private final class TestNavigationAction: WKNavigationAction {
    private let url: URL
    private let target: WKFrameInfo?

    init(url: URL, target: WKFrameInfo?) {
        self.url = url
        self.target = target
        super.init()
        keepWebKitFake(self)
    }

    override var request: URLRequest { URLRequest(url: url) }
    override var targetFrame: WKFrameInfo? { target }
}
