import Foundation
import WebKit
@testable import WalletCore

/// Stands in for the bundled SDK `index.html`, which a package test bundle does not carry
let testSdkPageURL = URL(fileURLWithPath: "/JS/index.html")

/// WebKit traps when it destroys a frame or navigation object that it did not create, so every fake one lives as long
/// as the test process
@MainActor private var webKitFakes: [NSObject] = []

@MainActor func keepWebKitFake(_ fake: NSObject) {
    webKitFakes.append(fake)
}

/// The frame WebKit names as the sender of a message or the target of a navigation
@MainActor final class TestFrameInfo: WKFrameInfo {
    private let url: URL
    private let isMain: Bool

    init(url: URL = testSdkPageURL, isMainFrame: Bool = true) {
        self.url = url
        self.isMain = isMainFrame
        super.init()
        keepWebKitFake(self)
    }

    override var isMainFrame: Bool { isMain }
    override var request: URLRequest { URLRequest(url: url) }
}

extension JSWebViewBridge {
    /// A bridge running `webView` as its SDK page at `testSdkPageURL`
    convenience init(testWebView webView: WKWebView) {
        self.init(
            storage: JSBridgeStorage(),
            updateQueue: DispatchQueue(label: "updateDelivery"),
            webView: webView,
            pageURL: testSdkPageURL
        )
    }
}
