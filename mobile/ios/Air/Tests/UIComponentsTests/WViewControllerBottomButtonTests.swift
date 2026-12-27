import Testing
import UIKit
import WalletResources
import UIComponents

@Suite(.serialized) @MainActor
struct WViewControllerBottomButtonTests {
    init() { _ = WalletResourcesBundle.bundle.load() }

    @Test(arguments: [UIUserInterfaceStyle.light, .dark])
    func testDisabledBottomButtonHidesContentUnderIt(style: UIUserInterfaceStyle) throws {
        let controller = WViewController()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        window.overrideUserInterfaceStyle = style
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }
        let content = UIView(frame: controller.view.bounds)
        content.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        controller.view.addSubview(content)
        let button = controller.addBottomButton()
        button.setTitle("Stake GRAM", for: .normal)
        button.isEnabled = false
        window.layoutIfNeeded()

        let frame = button.convert(button.bounds, to: controller.view)
        let fillPoints = [frame.minX + 12, frame.midX, frame.maxX - 12].map { CGPoint(x: $0, y: frame.midY) }
        let contentPoint = CGPoint(x: frame.midX, y: frame.minY - 20)
        var fills: [[[Int]]] = []
        var contents: [[Int]] = []
        for color in [UIColor.systemRed, .systemBlue] {
            content.backgroundColor = color
            let image = renderUnderContent(of: button, in: controller.view)
            fills.append(fillPoints.map { image.pixel(at: $0) })
            contents.append(image.pixel(at: contentPoint))
        }

        #expect(zip(contents[0], contents[1]).contains { abs($0 - $1) > 100 })
        for (overRed, overBlue) in zip(fills[0], fills[1]) {
            #expect(zip(overRed, overBlue).allSatisfy { abs($0 - $1) <= 2 },
                    "The disabled button shows the content under it: \(overRed) over red, \(overBlue) over blue")
        }
    }

    /// The view drawn without the button's content, as the button's glass sees it, at 1 pixel per point in sRGB.
    /// `CALayer.render(in:)` draws nothing for a tree that holds a glass effect, and a test without a scene cannot
    /// snapshot the screen.
    private func renderUnderContent(of button: UIButton, in view: UIView) -> Bitmap {
        let hiddenViews = button.subviews.filter { !$0.isHidden }
        hiddenViews.forEach { $0.isHidden = true }
        defer { hiddenViews.forEach { $0.isHidden = false } }
        let width = Int(view.bounds.width)
        let height = Int(view.bounds.height)
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        bytes.withUnsafeMutableBytes { buffer in
            let context = CGContext(
                data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            )!
            context.translateBy(x: 0, y: CGFloat(height))
            context.scaleBy(x: 1, y: -1)
            view.layer.render(in: context)
        }
        return Bitmap(width: width, bytes: bytes)
    }
}

private struct Bitmap {
    let width: Int
    let bytes: [UInt8]

    /// The RGBA components of the pixel at `point`
    func pixel(at point: CGPoint) -> [Int] {
        let offset = (Int(point.y) * width + Int(point.x)) * 4
        return bytes[offset..<offset + 4].map(Int.init)
    }
}
