import CoreImage
import UIComponents
import UIKit
import WalletContext

/// The mesh is stretched over the screen and this much beyond each edge, then blurred, as the boards draw it
private let MESH_OVERSCAN: CGFloat = 140
private let MESH_BLUR: CGFloat = 100
/// Room for the mesh's drift
private let MESH_DRIFT_MARGIN: CGFloat = 40
/// The icons of each column stand this far apart and flow this fast, the left column up and the right one down
private let PATTERN_STEP: CGFloat = 58
private let PATTERN_SPEED: CGFloat = 12
/// Icons fade in and out over this much at the ends of their columns, so they enter and leave smoothly
private let PATTERN_EDGE: CGFloat = 16

/// The seven pages of the Futures stories, in order
enum PerpsStoryKind: String, CaseIterable {
    case intro, long, short, leverage, liquidation, funding, finale

    var palette: PerpsStoryPalette {
        switch self {
        case .intro, .leverage, .finale: .blue
        case .long: .green
        case .short, .liquidation: .red
        case .funding: .navy
        }
    }

    var patternIcons: [PerpsStoryPatternIcon] {
        switch self {
        case .intro, .finale: [.infinity, .up, .down]
        case .long: [.up]
        case .short: [.down]
        case .leverage: [.times]
        case .liquidation: [.alert]
        case .funding: [.percent]
        }
    }

    /// The thin cross reads lighter than the other glyphs and the heavy exclamation mark stronger
    var patternWeight: CGFloat {
        switch self {
        case .leverage: 1.2
        case .liquidation: 0.65
        default: 1
        }
    }
}

enum PerpsStoryPalette {
    case blue, green, red, navy

    var base: UIColor {
        switch self {
        case .blue: UIColor(hex: "#1A74D2")
        case .green: UIColor(hex: "#25AE4C")
        case .red: UIColor(hex: "#EE3A2F")
        case .navy: UIColor(hex: "#0E1621")
        }
    }

    /// Top left, top right, bottom right and bottom left, as `PolygonMesh` takes them
    var meshColors: [UIColor] {
        switch self {
        case .blue: ["#2AAAF6", "#1A7FE0", "#2245C2", "#1868CC"].map { UIColor(hex: $0) }
        case .green: ["#5EE07A", "#34C759", "#12893C", "#189843"].map { UIColor(hex: $0) }
        case .red: ["#FF7A5E", "#FF3B30", "#D2231B", "#E02D26"].map { UIColor(hex: $0) }
        case .navy: ["#264676", "#0E1621", "#172036", "#111B2B"].map { UIColor(hex: $0) }
        }
    }

    /// The white icons read equally on every field at these strengths
    var patternStrength: CGFloat {
        switch self {
        case .blue: 0.37
        case .green: 0.625
        case .red: 0.618
        case .navy: 0.216
        }
    }
}

enum PerpsStoryPatternIcon {
    case up, down, infinity, times, alert, percent

    /// Stroked outlines in a 24 pt box, 2 pt wide with round ends, as the app's line icons
    var strokes: UIBezierPath {
        let path = UIBezierPath()
        switch self {
        case .up:
            path.move(to: CGPoint(x: 3, y: 16.5))
            path.addLine(to: CGPoint(x: 8.5, y: 11))
            path.addLine(to: CGPoint(x: 12.5, y: 15))
            path.addLine(to: CGPoint(x: 21, y: 6.5))
            path.addLine(to: CGPoint(x: 15, y: 6.5))
            path.move(to: CGPoint(x: 21, y: 6.5))
            path.addLine(to: CGPoint(x: 21, y: 12.5))
        case .down:
            path.move(to: CGPoint(x: 3, y: 7.5))
            path.addLine(to: CGPoint(x: 8.5, y: 13))
            path.addLine(to: CGPoint(x: 12.5, y: 9))
            path.addLine(to: CGPoint(x: 21, y: 17.5))
            path.addLine(to: CGPoint(x: 15, y: 17.5))
            path.move(to: CGPoint(x: 21, y: 17.5))
            path.addLine(to: CGPoint(x: 21, y: 11.5))
        case .infinity:
            path.move(to: CGPoint(x: 12, y: 12))
            path.addCurve(to: CGPoint(x: 6, y: 7.8), controlPoint1: CGPoint(x: 9.9, y: 9.2), controlPoint2: CGPoint(x: 7.9, y: 7.8))
            path.addArc(withCenter: CGPoint(x: 6, y: 12), radius: 4.2, startAngle: -.pi / 2, endAngle: .pi / 2, clockwise: false)
            path.addCurve(to: CGPoint(x: 12, y: 12), controlPoint1: CGPoint(x: 7.9, y: 16.2), controlPoint2: CGPoint(x: 9.9, y: 14.8))
            path.close()
            path.move(to: CGPoint(x: 12, y: 12))
            path.addCurve(to: CGPoint(x: 18, y: 16.2), controlPoint1: CGPoint(x: 14.1, y: 14.8), controlPoint2: CGPoint(x: 16.1, y: 16.2))
            path.addArc(withCenter: CGPoint(x: 18, y: 12), radius: 4.2, startAngle: .pi / 2, endAngle: -.pi / 2, clockwise: false)
            path.addCurve(to: CGPoint(x: 12, y: 12), controlPoint1: CGPoint(x: 16.1, y: 7.8), controlPoint2: CGPoint(x: 14.1, y: 9.2))
            path.close()
        case .times:
            path.move(to: CGPoint(x: 5.5, y: 5.5))
            path.addLine(to: CGPoint(x: 18.5, y: 18.5))
            path.move(to: CGPoint(x: 18.5, y: 5.5))
            path.addLine(to: CGPoint(x: 5.5, y: 18.5))
        case .alert:
            path.move(to: CGPoint(x: 12, y: 2.8))
            path.addLine(to: CGPoint(x: 12, y: 14.8))
        case .percent:
            path.move(to: CGPoint(x: 19, y: 5))
            path.addLine(to: CGPoint(x: 5, y: 19))
            path.append(UIBezierPath(arcCenter: CGPoint(x: 6.8, y: 6.8), radius: 2.7, startAngle: 0, endAngle: 2 * .pi, clockwise: true))
            path.append(UIBezierPath(arcCenter: CGPoint(x: 17.2, y: 17.2), radius: 2.7, startAngle: 0, endAngle: 2 * .pi, clockwise: true))
        }
        return path
    }

    /// A lone stroke carries less ink than the other glyphs, so the exclamation mark is heavier
    var strokeWidth: CGFloat { self == .alert ? 2.8 : 2 }

    /// The exclamation mark's dot
    var dot: UIBezierPath? {
        guard self == .alert else { return nil }
        return UIBezierPath(arcCenter: CGPoint(x: 12, y: 20.2), radius: 1.75, startAngle: 0, endAngle: 2 * .pi, clockwise: true)
    }
}

/// A page's background, the same on every platform: the polygon mesh of the Receive header in the page's palette under
/// a strong blur, drifting slowly, and a column of the page's icon on each side of the content, flowing past it and
/// largest beside its middle
final class PerpsStoryBackgroundView: UIView {
    /// The flow runs on one clock for every page, so a page that hands over lines up with the next one
    private static var flowOrigin: CFTimeInterval?
    private let kind: PerpsStoryKind
    private let canvas = CALayer()
    private let mesh = CALayer()
    private let pattern = CALayer()
    private var meshHeight: CGFloat = 0
    private var patternGeometry: (content: CGRect, copyTop: CGFloat)?
    /// Where the icons show: level with the content's middle, within `reach` of it, and between `top` and `bottom`
    private var patternWindow: (middle: CGFloat, reach: CGFloat, top: CGFloat, bottom: CGFloat)?
    private var columns: [(x: CGFloat, direction: CGFloat, icons: [PerpsStoryPatternIconLayer])] = []
    private var link: CADisplayLink?

    init(kind: PerpsStoryKind) {
        self.kind = kind
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        backgroundColor = kind.palette.base
        canvas.anchorPoint = .zero
        mesh.magnificationFilter = .linear
        mesh.addStoryTransform([(0, CATransform3DIdentity, .cssEaseInOut),
                                (14, PerpsStoryMotion.move(-18, 14, scale: 1.04), .linear)])
        pattern.opacity = Float(kind.palette.patternStrength * kind.patternWeight)
        canvas.addSublayer(mesh)
        canvas.addSublayer(pattern)
        layer.addSublayer(canvas)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    /// The columns of icons beside the content, which go along with the page's card as the stories open and close
    var patternLayer: CALayer { pattern }

    /// Lays the columns out in the boards' 402 pt wide space shown at `scale` from `originX`, beside `content`, above
    /// `copyTop`; the mesh covers the whole view
    func update(scale: CGFloat, originX: CGFloat = 0, content: CGRect, copyTop: CGFloat) {
        let height = bounds.height / scale
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        canvas.bounds = CGRect(x: 0, y: 0, width: PERPS_STORY_WIDTH, height: height)
        canvas.position = CGPoint(x: originX, y: 0)
        canvas.transform = PerpsStoryMotion.scale(scale)
        mesh.frame = CGRect(x: -originX / scale, y: 0, width: bounds.width / scale, height: height)
            .insetBy(dx: -MESH_DRIFT_MARGIN, dy: -MESH_DRIFT_MARGIN)
        if abs(height - meshHeight) > 0.5 {
            meshHeight = height
            mesh.contents = PerpsStoryMeshRenderer.image(palette: kind.palette, height: height)
        }
        if patternGeometry?.content != content || patternGeometry?.copyTop != copyTop {
            patternGeometry = (content, copyTop)
            layoutPattern(content: content, copyTop: copyTop)
        }
        CATransaction.commit()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            link?.invalidate()
            link = nil
        } else if link == nil {
            // The icons flow on the screen's clock, also while the page is paused, as its own clock stands still
            let link = CADisplayLink(target: PerpsStoryBackgroundTicker(self), selector: #selector(PerpsStoryBackgroundTicker.tick(_:)))
            link.add(to: .main, forMode: .common)
            self.link = link
        }
    }

    /// Shows the flow at the screen's current time, or its start while motion is reduced or animations are off
    fileprivate func flow() {
        guard TradeMotion.enabled else {
            showPattern(at: 0)
            return
        }
        let now = CACurrentMediaTime()
        let origin = Self.flowOrigin ?? now
        Self.flowOrigin = origin
        showPattern(at: now - origin)
    }

    /// One airy column in the middle of each margin
    private func layoutPattern(content: CGRect, copyTop: CGFloat) {
        pattern.sublayers?.forEach { $0.removeFromSuperlayer() }
        columns = []
        let middle = content.midY
        let reach = content.height / 2 + 40
        let top = max(112, middle - reach), bottom = min(copyTop - 24, middle + reach)
        guard bottom > top else {
            patternWindow = nil
            return
        }
        patternWindow = (middle, reach, top, bottom)
        let count = Int(((bottom - top) / PATTERN_STEP).rounded(.up)) + 1
        let inset = content.minX * 0.5
        for (x, direction) in [(content.minX - inset, CGFloat(-1)), (content.maxX + inset, 1)] {
            let icons = (0..<count).map { _ in PerpsStoryPatternIconLayer() }
            for icon in icons { pattern.addSublayer(icon) }
            columns.append((x, direction, icons))
        }
        flow()
    }

    /// Lays the columns out `time` seconds into their flow. Each icon keeps its glyph as it travels, and its size and
    /// strength follow its height: largest and strongest level with the content's middle.
    func showPattern(at time: TimeInterval) {
        guard let window = patternWindow else { return }
        let glyphs = kind.patternIcons
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for column in columns {
            let offset = column.direction * PATTERN_SPEED * CGFloat(time)
            let first = Int(((window.top - window.middle - offset) / PATTERN_STEP).rounded(.down))
            for (slot, icon) in column.icons.enumerated() {
                let row = first + slot
                let y = window.middle + offset + CGFloat(row) * PATTERN_STEP
                let distance = min(1, abs(y - window.middle) / window.reach)
                let edge = min(1, max(0, (y - window.top) / PATTERN_EDGE)) * min(1, max(0, (window.bottom - y) / PATTERN_EDGE))
                icon.show(glyphs[((row % glyphs.count) + glyphs.count) % glyphs.count], row: row)
                icon.position = CGPoint(x: column.x, y: y)
                icon.transform = PerpsStoryMotion.scale((18 - 6 * distance) / 24)
                icon.opacity = Float(0.55 * (1 - 0.7 * distance) * edge)
            }
        }
        CATransaction.commit()
    }
}

/// One icon of a column, drawn in a 24 pt box and scaled to its size, as the app's line icons are drawn
private final class PerpsStoryPatternIconLayer: CALayer {
    private let stroke = CAShapeLayer()
    private let dot = CAShapeLayer()
    private var row: Int?

    override init() {
        super.init()
        bounds = CGRect(x: 0, y: 0, width: 24, height: 24)
        stroke.strokeColor = UIColor.white.cgColor
        stroke.fillColor = nil
        stroke.lineCap = .round
        stroke.lineJoin = .round
        dot.fillColor = UIColor.white.cgColor
        addSublayer(stroke)
        addSublayer(dot)
    }

    override init(layer: Any) {
        super.init(layer: layer)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    /// Draws `icon` for the column's row `row`, once per row the layer takes
    func show(_ icon: PerpsStoryPatternIcon, row: Int) {
        guard row != self.row else { return }
        self.row = row
        stroke.path = icon.strokes.cgPath
        stroke.lineWidth = icon.strokeWidth
        dot.path = icon.dot?.cgPath
    }
}

/// Drives a background's flow without the display link holding the background
@MainActor private final class PerpsStoryBackgroundTicker: NSObject {
    private weak var background: PerpsStoryBackgroundView?

    init(_ background: PerpsStoryBackgroundView) {
        self.background = background
    }

    @objc func tick(_ link: CADisplayLink) {
        guard let background else {
            link.invalidate()
            return
        }
        background.flow()
    }
}

/// The blurred mesh, rendered once per palette and size at a low resolution, as the blur leaves no detail. Each palette
/// keeps only its latest size per use, so a window resized again and again doesn't pile up images.
@MainActor enum PerpsStoryMeshRenderer {
    private static let pixelsPerPoint: CGFloat = 0.5
    private static let context = CIContext(options: [.cacheIntermediates: false])
    private static var images: [String: (size: CGSize, image: CGImage?)] = [:]

    /// A page's mesh: stretched over the 402 pt wide screen and `MESH_OVERSCAN` beyond each edge, with room for its drift
    static func image(palette: PerpsStoryPalette, height: CGFloat) -> CGImage? {
        image(palette: palette, size: CGSize(width: PERPS_STORY_WIDTH, height: height), overscan: MESH_OVERSCAN, blur: MESH_BLUR,
              margin: MESH_DRIFT_MARGIN, use: "story")
    }

    /// The mesh over a box of `size`, stretched `overscan` beyond each edge and blurred by `blur`, with `margin` more
    /// around the box for a drift
    static func image(palette: PerpsStoryPalette, size: CGSize, overscan: CGFloat, blur: CGFloat, margin: CGFloat,
                      use: String) -> CGImage? {
        let key = "\(palette).\(use)"
        let roundedSize = CGSize(width: size.width.rounded(), height: size.height.rounded())
        if let cached = images[key], cached.size == roundedSize { return cached.image }
        let scale = pixelsPerPoint
        let canvas = CGSize(width: (size.width + 2 * overscan) * scale, height: (size.height + 2 * overscan) * scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        let colors = palette.meshColors
        let polygons = UIGraphicsImageRenderer(size: CGSize(width: canvas.width.rounded(.up), height: canvas.height.rounded(.up)),
                                               format: format).image { renderer in
            let context = renderer.cgContext
            context.scaleBy(x: canvas.width / PolygonMesh.referenceSize.width, y: canvas.height / PolygonMesh.referenceSize.height)
            for polygon in PolygonMesh.polygons {
                context.addPath(polygon.path)
                context.setFillColor(colors[polygon.colorIndex].cgColor)
                context.fillPath()
            }
        }
        guard let source = polygons.cgImage else { return nil }
        let blurred = CIImage(cgImage: source).applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: blur * scale])
        let crop = CGRect(x: (overscan - margin) * scale, y: (overscan - margin) * scale,
                          width: (size.width + 2 * margin) * scale, height: (size.height + 2 * margin) * scale)
        let image = context.createCGImage(blurred, from: crop)
        images[key] = (roundedSize, image)
        return image
    }
}
