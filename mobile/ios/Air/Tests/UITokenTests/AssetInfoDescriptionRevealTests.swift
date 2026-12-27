import SwiftUI
import Testing
import UIKit
@testable import UIToken
import WalletResources

@MainActor
@Suite("Asset Info Description Reveal", .serialized)
struct AssetInfoDescriptionRevealTests {
    @Test(arguments: [LayoutDirection.leftToRight, .rightToLeft])
    func `the hidden lines type in from where they start to read`(layoutDirection: LayoutDirection) throws {
        guard #available(iOS 18.0, *) else { return }
        let isRightToLeft = layoutDirection == .rightToLeft
        let image = try render(isRightToLeft ? Self.arabic : Self.english, revealProgress: 0.15, layoutDirection: layoutDirection)
        // The fourth line is the first one the preview hides
        let line = (top: 3 * AssetInfoDescriptionText.lineHeight, bottom: 4 * AssetInfoDescriptionText.lineHeight)
        let startInk = ink(in: image, x: isRightToLeft ? 0.66...1 : 0...0.34, y: line)
        let endInk = ink(in: image, x: isRightToLeft ? 0...0.34 : 0.66...1, y: line)
        #expect(startInk > 0.02)
        #expect(endInk < startInk / 4)
    }

    @Test(arguments: [LayoutDirection.leftToRight, .rightToLeft])
    func `typing starts with the preview's lines whole`(layoutDirection: LayoutDirection) throws {
        guard #available(iOS 18.0, *) else { return }
        // In both texts the preview's ellipsis takes the place of the word that opens the fourth line
        let text = layoutDirection == .rightToLeft ? Self.arabic : Self.english
        let start = try render(text, revealProgress: 0, layoutDirection: layoutDirection)
        let end = try render(text, revealProgress: 1, layoutDirection: layoutDirection)
        let lastPreviewLine = (top: 2 * AssetInfoDescriptionText.lineHeight, bottom: 3 * AssetInfoDescriptionText.lineHeight)
        let startInk = ink(in: start, x: 0...1, y: lastPreviewLine)
        let endInk = ink(in: end, x: 0...1, y: lastPreviewLine)
        #expect(abs(startInk - endInk) < endInk * 0.02)
    }

    private static let arabic = String(repeating: "تُحسم هذه السوق بنعم إذا وقع الحدث قبل الموعد النهائي المحدد في القواعد. ", count: 4)
    private static let english = String(repeating: "The market resolves to Yes if the event happens before the deadline set in the rules. ", count: 4)

    private func render(
        _ text: String,
        lineLimit: Int? = nil,
        revealProgress: CGFloat? = nil,
        layoutDirection: LayoutDirection
    ) throws -> CGImage {
        _ = WalletResourcesBundle.bundle.load()
        let view = AssetInfoDescriptionText(text: text, color: .black, lineLimit: lineLimit, revealProgress: revealProgress)
            .fixedSize(horizontal: false, vertical: true)
            .frame(width: 340, height: 8 * AssetInfoDescriptionText.lineHeight, alignment: .top)
            .background(Color.white)
            .environment(\.layoutDirection, layoutDirection)
        let renderer = ImageRenderer(content: view)
        renderer.scale = 1
        return try #require(renderer.cgImage)
    }

    /// The share of dark pixels in a part of the image, the x range in shares of its width and y in points
    private func ink(in image: CGImage, x: ClosedRange<CGFloat>, y: (top: CGFloat, bottom: CGFloat)) -> CGFloat {
        let width = image.width
        let height = image.height
        var pixels = [UInt8](repeating: 0, count: width * height)
        let context = CGContext(data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
        context?.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        let columns = Int(x.lowerBound * CGFloat(width))..<Int(x.upperBound * CGFloat(width))
        let rows = Int(y.top)..<min(height, Int(y.bottom))
        var dark = 0
        for row in rows {
            for column in columns where pixels[row * width + column] < 128 {
                dark += 1
            }
        }
        return CGFloat(dark) / CGFloat(columns.count * rows.count)
    }
}
