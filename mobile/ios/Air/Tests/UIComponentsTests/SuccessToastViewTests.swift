import SwiftUI
import Testing
import UIKit
@testable import UIComponents

@MainActor
struct SuccessToastViewTests {
    @Test func aToastResizedAsItOpensShowsItsWholePanelAtTheNewSize() throws {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 500, height: 200))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let toast = SuccessToastView(content: AnyView(Text(verbatim: "Opening")))
        toast.frame = CGRect(x: 0, y: 0, width: 480, height: 60)
        window.addSubview(toast)
        toast.prepareHidden()
        #expect(!toast.finishOpening())

        toast.open(from: CGPoint(x: 29, y: 30), delay: 0.28, textDelay: 0.5)
        toast.frame.size.width = 356
        #expect(toast.finishOpening())
        toast.layoutIfNeeded()

        let panels = toast.subviews.filter { $0 is ToastSurface }
        #expect(panels.count == 1)
        let panel = try #require(panels.first)
        #expect(panel.frame == CGRect(x: 0, y: 0, width: 356, height: 60))
        #expect(panel.layer.animationKeys()?.isEmpty != false)
        #expect(!toast.picture.isHidden)
        #expect(!toast.finishOpening())
    }
}
