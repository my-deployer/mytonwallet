import UIKit

/// The card seen through a lifted garland bulb: a snapshot of the card, magnified in the middle of the glass and
/// squeezed at its rim, as by a glass ball. The layer sits in the bulb's own units.
@MainActor
final class GarlandLens {
    private static let pixelsPerUnit: CGFloat = 3
    private static let snapshotScale: CGFloat = 2
    private static let centerMagnification: CGFloat = 4
    /// Inside this share of the radius the magnification eases to none, past it the rim squeezes the card
    private static let flatRadius: CGFloat = 0.8
    private static let rimSqueeze: CGFloat = 0.8
    // Past the rim of the ellipse the squeeze fades out over this share of the radius, so the sprite's own edge,
    // which the ellipse only approximates, shows no seam
    private static let rimFade: CGFloat = 0.15
    private static let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
    private static let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue

    let layer = CALayer()
    var hasSnapshot: Bool { !snapshot.isEmpty }
    private let outputWidth: Int
    private let outputHeight: Int
    /// For each output pixel, the point of the bulb it shows relative to the middle of the glass, in bulb units
    private let displacements: [SIMD2<Float>]
    private var output: [UInt8]
    private var snapshot: [UInt8] = []
    private var snapshotWidth = 0
    private var snapshotHeight = 0
    /// Where the garland view's origin lies in the snapshot's source view
    private var snapshotOrigin = CGPoint.zero

    /// `frame` is the bulb sprite in bulb units, `glassCenter` and `glassRadii` describe the glass in the same units
    init(frame: CGRect, glassCenter: CGPoint, glassRadii: CGSize) {
        outputWidth = Int((frame.width * Self.pixelsPerUnit).rounded())
        outputHeight = Int((frame.height * Self.pixelsPerUnit).rounded())
        output = [UInt8](repeating: 0, count: outputWidth * outputHeight * 4)
        var displacements: [SIMD2<Float>] = []
        displacements.reserveCapacity(outputWidth * outputHeight)
        for row in 0..<outputHeight {
            for column in 0..<outputWidth {
                let dx = frame.minX + (CGFloat(column) + 0.5) / Self.pixelsPerUnit - glassCenter.x
                let dy = frame.minY + (CGFloat(row) + 0.5) / Self.pixelsPerUnit - glassCenter.y
                let radius = hypot(dx / glassRadii.width, dy / glassRadii.height)
                let factor = Self.sampleFactor(radius)
                displacements.append(SIMD2(Float(dx * factor), Float(dy * factor)))
            }
        }
        self.displacements = displacements
        layer.frame = frame
        layer.isHidden = true
    }

    /// Takes the card once per lift from its layers, which also have the gradients and the still under a Metal surface:
    /// `origin` is where the garland view's origin lies in `source`
    func capture(_ source: UIView, origin: CGPoint) {
        let size = source.bounds.size
        let width = Int((size.width * Self.snapshotScale).rounded(.up))
        let height = Int((size.height * Self.snapshotScale).rounded(.up))
        guard width > 0, height > 0 else {
            snapshot = []
            return
        }
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let isDrawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                                          bytesPerRow: width * 4, space: Self.colorSpace, bitmapInfo: Self.bitmapInfo) else { return false }
            context.translateBy(x: 0, y: CGFloat(height))
            context.scaleBy(x: Self.snapshotScale, y: -Self.snapshotScale)
            context.translateBy(x: -source.bounds.minX, y: -source.bounds.minY)
            source.layer.render(in: context)
            return true
        }
        guard isDrawn else {
            snapshot = []
            return
        }
        snapshot = pixels
        snapshotWidth = width
        snapshotHeight = height
        snapshotOrigin = origin
    }

    /// Draws the lens for a bulb whose glass middle is at `center` in garland view points, with `axes` taking bulb units
    /// to garland view points
    func render(center: CGPoint, axes: CGAffineTransform) {
        guard !snapshot.isEmpty else {
            layer.contents = nil
            return
        }
        let scale = Self.snapshotScale
        // The bulb's units straight to the snapshot's pixels, measured from pixel centers
        let a = Float(axes.a * scale), b = Float(axes.b * scale), c = Float(axes.c * scale), d = Float(axes.d * scale)
        let tx = Float((center.x + snapshotOrigin.x) * scale) - 0.5
        let ty = Float((center.y + snapshotOrigin.y) * scale) - 0.5
        let width = snapshotWidth
        let height = snapshotHeight
        let maxX = Float(width - 1)
        let maxY = Float(height - 1)
        snapshot.withUnsafeBufferPointer { source in
            output.withUnsafeMutableBufferPointer { target in
                displacements.withUnsafeBufferPointer { displacements in
                    for index in 0..<displacements.count {
                        let offset = index * 4
                        let displacement = displacements[index]
                        let x = a * displacement.x + c * displacement.y + tx
                        let y = b * displacement.x + d * displacement.y + ty
                        guard x >= 0, y >= 0, x <= maxX, y <= maxY else {
                            target[offset] = 0
                            target[offset + 1] = 0
                            target[offset + 2] = 0
                            target[offset + 3] = 0
                            continue
                        }
                        let x0 = Int(x)
                        let y0 = Int(y)
                        let x1 = min(x0 + 1, width - 1)
                        let y1 = min(y0 + 1, height - 1)
                        let fx = x - Float(x0)
                        let fy = y - Float(y0)
                        let topLeft = (y0 * width + x0) * 4
                        let topRight = (y0 * width + x1) * 4
                        let bottomLeft = (y1 * width + x0) * 4
                        let bottomRight = (y1 * width + x1) * 4
                        for channel in 0..<4 {
                            let top = Float(source[topLeft + channel]) * (1 - fx) + Float(source[topRight + channel]) * fx
                            let bottom = Float(source[bottomLeft + channel]) * (1 - fx) + Float(source[bottomRight + channel]) * fx
                            target[offset + channel] = UInt8(top * (1 - fy) + bottom * fy + 0.5)
                        }
                    }
                }
            }
        }
        guard let provider = CGDataProvider(data: Data(output) as CFData) else { return }
        layer.contents = CGImage(width: outputWidth, height: outputHeight, bitsPerComponent: 8, bitsPerPixel: 32,
                                 bytesPerRow: outputWidth * 4, space: Self.colorSpace,
                                 bitmapInfo: CGBitmapInfo(rawValue: Self.bitmapInfo), provider: provider,
                                 decode: nil, shouldInterpolate: true, intent: .defaultIntent)
    }

    /// How much closer to the middle of the glass a point samples the card than it lies, at `radius` from 0 in the
    /// middle to 1 at the rim
    private static func sampleFactor(_ radius: CGFloat) -> CGFloat {
        let center = 1 / centerMagnification
        if radius < flatRadius { return center + (1 - center) * smoothStep(radius / flatRadius) }
        // The rim squeezes more of the card into less glass, as a ball's edge does
        if radius < 1 { return 1 + rimSqueeze * smoothStep((radius - flatRadius) / (1 - flatRadius)) }
        return 1 + rimSqueeze * (1 - smoothStep((radius - 1) / rimFade))
    }

    private static func smoothStep(_ value: CGFloat) -> CGFloat {
        let t = min(1, max(0, value))
        return t * t * (3 - 2 * t)
    }
}
