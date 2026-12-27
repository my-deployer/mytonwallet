import MetalKit
import UIKit

/// The header's assets, drawn from their flat pictures, that spin in their places as solids, each a coin or a rounded
/// tile as its picture is, with a thickness and an edge, and show the flat picture of them again before and after, so
/// the header's own can hide under them. Overlapping assets, as a row of NFTs, draw in their order, the later over the
/// earlier however they turn, as the row lies. One of a row whose picture has no outline to give it a body, such as an
/// NFT still loading, turns flat among them.
final class SolidAssetView: UIView, MTKViewDelegate {
    /// A coin is as thick as the wallet logo's, and an NFT thinner, as a card, in half-widths each side of its middle
    static let coinHalfThickness: Float = 0.14
    static let cardHalfThickness: Float = 0.06

    /// An asset to turn: its picture alone, its frame in the view the solids' view goes in, and its thickness
    struct Asset {
        let image: UIImage
        let frame: CGRect
        let halfThickness: Float
    }

    private struct Solid {
        let picture: SolidAssetRenderer.Picture
        /// In the canvas
        let center: CGPoint
        let halfWidth: CGFloat
        /// From the bottom
        let layer: Int
        var spin: (start: CFTimeInterval, duration: TimeInterval, turns: Double)?
    }

    /// Room around a solid for the side that comes nearer as it turns, in its widths
    private static let canvasScale: CGFloat = 1.3
    /// Picking up speed gently, then slowing into place, as the flat assets spin
    private static let ease = makeEase(0.45, 0, 0.25, 1)
    /// Nil where Metal is missing, and the flat pictures spin instead
    private static let sharedRenderer = MTLCreateSystemDefaultDevice().flatMap { SolidAssetRenderer(device: $0) }

    private let renderer: SolidAssetRenderer
    private var solids: [Solid]
    private let still: UIImageView
    private let canvas: MTKView
    private let renderTargets = DiamondRenderTargetCache()
    private var hasDrawn = false

    /// The assets in `frame`, which `still` pictures as they stand, in the order they lie, the first lowest. Nil where
    /// Metal is missing, or for one asset alone whose picture isn't an opaque disc or rounded square, which turns flat
    /// instead.
    init?(still image: UIImage, frame: CGRect, assets: [Asset]) {
        guard let renderer = Self.sharedRenderer, !assets.isEmpty else { return nil }
        let room = (assets.map(\.frame.width).max() ?? 0) * (Self.canvasScale - 1) / 2
        var solids: [Solid] = []
        for (position, asset) in assets.enumerated() {
            let shape = Self.measureCorner(of: asset.image).map {
                SolidAssetRenderer.Shape(corner: $0, halfThickness: asset.halfThickness)
            }
            guard shape != nil || assets.count > 1, let cgImage = asset.image.cgImage,
                  let picture = renderer.makePicture(from: cgImage, shape: shape) else { return nil }
            let center = CGPoint(x: asset.frame.midX - frame.minX + room, y: asset.frame.midY - frame.minY + room)
            solids.append(Solid(picture: picture, center: center, halfWidth: asset.frame.width / 2,
                                layer: position))
        }
        self.renderer = renderer
        self.solids = solids
        still = UIImageView(image: image)
        canvas = MTKView(frame: .zero, device: renderer.device)
        super.init(frame: frame)
        isUserInteractionEnabled = false
        still.frame = bounds
        addSubview(still)
        canvas.frame = bounds.insetBy(dx: -room, dy: -room)
        canvas.isUserInteractionEnabled = false
        canvas.isOpaque = false
        canvas.backgroundColor = .clear
        canvas.preferredFramesPerSecond = 120
        canvas.enableSetNeedsDisplay = false
        canvas.isPaused = true
        canvas.isHidden = true
        canvas.delegate = self
        addSubview(canvas)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    /// The radius of the picture's corners, in half-widths, if it is a disc or a rounded square, opaque throughout, as
    /// the solid has no holes: a glyph on a clear ground or a placeholder's initials would show black, so they turn flat.
    /// It is how far the picture reaches along its diagonals from the middle, √2 half-widths for a square and 1 for a
    /// disc, where its alpha crosses half between two samples.
    private static func measureCorner(of image: UIImage) -> Float? {
        let side = 64
        let (clearAlpha, opaqueAlpha) = (128, 240)
        guard let pixels = IconView.sampledPixels(of: image, side: side) else { return nil }
        func getAlpha(_ x: Int, _ y: Int) -> Int { Int(pixels[(y * side + x) * 4 + 3]) }
        let middle = Float(side) / 2
        let squareDiagonal = Float(2).squareRoot()
        var reaches: [Float] = []
        for (towardX, towardY) in [(-1, -1), (1, -1), (1, 1), (-1, 1)] as [(Float, Float)] {
            var outer = 0
            var crossing: Float?
            for step in 1...(side / 2) {
                let distance = middle - Float(step) + 0.5
                let alpha = getAlpha(Int(middle + towardX * distance), Int(middle + towardY * distance))
                if alpha > clearAlpha {
                    crossing = step == 1 ? middle : distance + 1 - Float(clearAlpha - outer) / Float(alpha - outer)
                    break
                }
                outer = alpha
            }
            guard let crossing else { return nil }
            reaches.append(crossing * squareDiagonal / middle)
        }
        let reach = reaches.reduce(0, +) / Float(reaches.count)
        var corner = min(max((squareDiagonal - reach) / (squareDiagonal - 1), 0), 1)
        // Rounder than this is a disc, the picture's own antialiasing aside
        if corner > 0.9 { corner = 1 }
        // Opaque from 15% of the half-width inside the outline, and clear from 7.5% outside it
        let shape = SolidAssetRenderer.Shape(corner: corner, halfThickness: 0)
        for y in 0..<side {
            for x in 0..<side {
                let point = (SIMD2(Float(x), Float(y)) + 0.5 - middle) / middle
                let outside = shape.distanceOutside(point)
                let alpha = getAlpha(x, y)
                if (outside < -0.15 && alpha < opaqueAlpha) || (outside > 0.075 && alpha > clearAlpha) { return nil }
            }
        }
        return corner
    }

    /// Makes the solids' pipeline ahead of their first turn, which would otherwise wait for it
    static func prepare() {
        _ = sharedRenderer
    }

    /// Each asset `turns` times about its upright axis, setting off after `delay`, in the order the view has them; one
    /// not yet off stands as it does
    func spin(_ spins: [(turns: Double, delay: TimeInterval, duration: TimeInterval)]) {
        let now = CACurrentMediaTime()
        for (position, spin) in zip(solids.indices, spins) {
            solids[position].spin = (now + spin.delay, spin.duration, spin.turns)
        }
        hasDrawn = false
        canvas.isHidden = false
        canvas.isPaused = false
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { finish() }
    }

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    func draw(in view: MTKView) {
        let now = CACurrentMediaTime()
        let progresses = solids.map { solid in solid.spin.map { (now - $0.start) / $0.duration } ?? 1 }
        guard progresses.contains(where: { $0 < 1 }) else {
            finish()
            return
        }
        let size = view.bounds.size
        guard progresses.contains(where: { $0 > 0 }), size.width > 0, size.height > 0,
              let drawable = view.currentDrawable,
              let pass = renderTargets.renderPass(resolving: drawable.texture, sampleCount: renderer.sampleCount) else {
            return
        }
        let placements = zip(solids, progresses).map { solid, progress in
            SolidAssetRenderer.Placement(
                picture: solid.picture,
                angle: 2 * .pi * (solid.spin?.turns ?? 0) * Self.ease(progress),
                center: SIMD2(Float(solid.center.x / size.width * 2 - 1), Float(1 - solid.center.y / size.height * 2)),
                halfSize: SIMD2(Float(solid.halfWidth / size.width * 2), Float(solid.halfWidth / size.height * 2)),
                layer: solid.layer,
                layers: solids.count
            )
        }
        renderer.draw(placements, in: pass, presenting: drawable)
        // The flat picture goes once the solids have come on screen in its place, so nothing blinks between them
        if hasDrawn { still.isHidden = true }
        hasDrawn = true
    }

    private func finish() {
        for position in solids.indices { solids[position].spin = nil }
        still.isHidden = false
        canvas.isPaused = true
        canvas.isHidden = true
    }

    /// The cubic Bézier timing curve through (x1, y1) and (x2, y2)
    private static func makeEase(_ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double) -> (Double) -> Double {
        { progress in
            guard progress > 0 else { return 0 }
            guard progress < 1 else { return 1 }
            func bezier(_ t: Double, _ a: Double, _ b: Double) -> Double {
                3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t
            }
            var t = progress
            for _ in 0..<8 {
                let slope = 3 * (1 - t) * (1 - t) * x1 + 6 * (1 - t) * t * (x2 - x1) + 3 * t * t * (1 - x2)
                guard abs(slope) > 1e-6 else { break }
                t = min(max(t - (bezier(t, x1, x2) - progress) / slope, 0), 1)
            }
            return bezier(t, y1, y2)
        }
    }
}
