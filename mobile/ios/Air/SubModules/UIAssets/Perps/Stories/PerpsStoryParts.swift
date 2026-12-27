import UIComponents
import UIKit
import WalletContext
import WalletCore

/// The stories always show the light appearance, and layers take resolved colors
@MainActor enum PerpsStoryColor {
    private static let light = UITraitCollection(userInterfaceStyle: .light)

    static let tint = UIColor.airBundle("TC1_PrimaryColor").resolvedColor(with: light)
    static let green = UIColor.air.positiveAmount.resolvedColor(with: light)
    static let red = UIColor.air.negativeAmount.resolvedColor(with: light)
    static let secondary = UIColor.air.secondaryLabel.resolvedColor(with: light)
    static let separator = UIColor.air.separator.resolvedColor(with: light)
    static let tertiary = UIColor.tertiaryLabel.resolvedColor(with: light)
    static let label = UIColor.black
    static let glass = UIColor.white.withAlphaComponent(0.86)

    /// `color` as the light appearance shows it
    static func resolved(_ color: UIColor) -> UIColor {
        color.resolvedColor(with: light)
    }
    /// The vertical gradient of the app's activity icons, top to bottom
    static func disc(isLong: Bool) -> [CGColor] {
        (isLong ? UIColor.air.greenGradient : UIColor.air.redGradient).map { $0.resolvedColor(with: light).cgColor }
    }
}

@MainActor enum PerpsStoryFont {
    static func text(_ style: WTextStyle) -> UIFont {
        WTypography.uiFont(style)
    }

    /// Amounts keep the system face in every app language, with its own figures and tracking, as the app sets them
    static func figures(_ style: WTextStyle) -> UIFont {
        WTypography.uiFont(style, content: .technical)
    }

    static let price = UIFont.roundedNative(ofSize: 24, weight: .semibold)

    static func width(of text: String, font: UIFont) -> CGFloat {
        ceil((text as NSString).size(withAttributes: [.font: font]).width)
    }
}

@MainActor func makeStoryLabel(_ text: String, font: UIFont, color: UIColor, frame: CGRect,
                               alignment: NSTextAlignment = .left) -> UILabel {
    let label = UILabel(frame: frame)
    label.text = text
    label.font = font
    label.textColor = color
    label.textAlignment = alignment
    label.lineBreakMode = .byClipping
    return label
}

extension UILabel {
    /// Counters are set on every frame, and redraw only when their text changes
    func setStoryText(_ text: String) {
        if self.text != text { self.text = text }
    }
}

@MainActor func makeStoryCircle(diameter: CGFloat, color: UIColor, center: CGPoint) -> CALayer {
    let circle = CALayer()
    circle.frame = CGRect(x: center.x - diameter / 2, y: center.y - diameter / 2, width: diameter, height: diameter)
    circle.cornerRadius = diameter / 2
    circle.backgroundColor = color.cgColor
    return circle
}

/// How a light-glass surface looks: the cards are white at 86 % with a faint highlight at the top, a white rim at 60 % and
/// a soft shadow that falls outside them; the leverage panel is a lighter plate without a rim and a deeper shadow
struct PerpsStoryGlassStyle {
    let cornerRadius: CGFloat
    let fill: CGFloat
    /// The highlight and the rim, from none to full
    let rim: CGFloat
    let shadowInsets: UIEdgeInsets
    let shadowOpacity: CGFloat
    let shadowBlur: CGFloat

    static let card = PerpsStoryGlassStyle(cornerRadius: 26, fill: 0.86, rim: 1, shadowInsets: UIEdgeInsets(top: 16, left: 10, bottom: -4, right: 10),
                                           shadowOpacity: 0.26, shadowBlur: 20)
    static let tile = PerpsStoryGlassStyle(cornerRadius: 28, fill: 0.86, rim: 1, shadowInsets: card.shadowInsets,
                                           shadowOpacity: 0.26, shadowBlur: 20)
    /// A card inside the leverage panel, which casts no shadow of its own
    static let inset = PerpsStoryGlassStyle(cornerRadius: 26, fill: 0.86, rim: 1, shadowInsets: .zero, shadowOpacity: 0, shadowBlur: 0)
    static let panel = PerpsStoryGlassStyle(cornerRadius: 38, fill: 0.78, rim: 0, shadowInsets: UIEdgeInsets(top: 18, left: 8, bottom: 0, right: 8),
                                            shadowOpacity: 0.32, shadowBlur: 24)

    /// The style of a surface zoomed by `factor`, as its corners and shadow grow with it
    func scaled(by factor: CGFloat) -> PerpsStoryGlassStyle {
        PerpsStoryGlassStyle(cornerRadius: cornerRadius * factor, fill: fill, rim: rim,
                             shadowInsets: UIEdgeInsets(top: shadowInsets.top * factor, left: shadowInsets.left * factor,
                                                        bottom: shadowInsets.bottom * factor, right: shadowInsets.right * factor),
                             shadowOpacity: shadowOpacity, shadowBlur: shadowBlur * factor)
    }

    func mixed(with other: PerpsStoryGlassStyle, fraction: CGFloat) -> PerpsStoryGlassStyle {
        let mix = { (a: CGFloat, b: CGFloat) in a + (b - a) * fraction }
        return PerpsStoryGlassStyle(cornerRadius: mix(cornerRadius, other.cornerRadius), fill: mix(fill, other.fill), rim: mix(rim, other.rim),
                                    shadowInsets: UIEdgeInsets(top: mix(shadowInsets.top, other.shadowInsets.top),
                                                               left: mix(shadowInsets.left, other.shadowInsets.left),
                                                               bottom: mix(shadowInsets.bottom, other.shadowInsets.bottom),
                                                               right: mix(shadowInsets.right, other.shadowInsets.right)),
                                    shadowOpacity: mix(shadowOpacity, other.shadowOpacity), shadowBlur: mix(shadowBlur, other.shadowBlur))
    }
}

/// A style's glass drawn in a view. Surfaces draw it once; the hand-off between pages redraws it on every frame as one
/// surface turns into another.
final class PerpsStoryGlassView: UIView {
    private let shadowHost = CALayer()
    private let outside = CAShapeLayer()
    private let caster = CALayer()
    private let plate = CALayer()
    private let highlight = CAGradientLayer()
    private let rim = CAShapeLayer()
    /// The color the glass stands over, which an opaque glass shows through its fill as the glass would: set, the plate
    /// lets nothing else through
    var backdrop: UIColor?
    /// Whether the glass casts its shadow
    var isShadowShown: Bool {
        get { !shadowHost.isHidden }
        set {
            guard newValue == shadowHost.isHidden else { return }
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            shadowHost.isHidden = !newValue
            CATransaction.commit()
        }
    }

    init(size: CGSize, style: PerpsStoryGlassStyle) {
        super.init(frame: CGRect(origin: .zero, size: size))
        isUserInteractionEnabled = false
        // The glass lets the background through, so its shadow must not fall under it
        outside.fillRule = .evenOdd
        shadowHost.mask = outside
        caster.shadowColor = UIColor.black.cgColor
        caster.shadowOffset = .zero
        shadowHost.addSublayer(caster)
        plate.cornerCurve = .continuous
        plate.masksToBounds = true
        highlight.colors = [UIColor.white.withAlphaComponent(0.55).cgColor, UIColor.white.withAlphaComponent(0).cgColor]
        highlight.locations = [0, 0.28]
        plate.addSublayer(highlight)
        rim.fillColor = nil
        rim.strokeColor = UIColor.white.withAlphaComponent(0.6).cgColor
        rim.lineWidth = 1
        plate.addSublayer(rim)
        layer.addSublayer(shadowHost)
        layer.addSublayer(plate)
        draw(style)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    func draw(_ style: PerpsStoryGlassStyle) {
        let bounds = self.bounds
        let radius = min(style.cornerRadius, bounds.height / 2, bounds.width / 2)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        shadowHost.frame = bounds
        let outline = UIBezierPath(rect: bounds.insetBy(dx: -200, dy: -200))
        outline.append(UIBezierPath(roundedRect: bounds, cornerRadius: radius))
        outside.path = outline.cgPath
        caster.frame = bounds
        caster.shadowPath = UIBezierPath(roundedRect: bounds.inset(by: style.shadowInsets), cornerRadius: radius).cgPath
        caster.shadowOpacity = Float(style.shadowOpacity)
        caster.shadowRadius = style.shadowBlur
        plate.frame = bounds
        plate.cornerRadius = radius
        plate.backgroundColor = backdrop.map { Self.white(style.fill, over: $0) }?.cgColor
            ?? UIColor.white.withAlphaComponent(style.fill).cgColor
        highlight.frame = bounds
        highlight.opacity = Float(style.rim)
        rim.path = UIBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), cornerRadius: max(0, radius - 0.5)).cgPath
        rim.opacity = Float(style.rim)
        CATransaction.commit()
    }

    /// White at `share` over `color`, opaque
    private static func white(_ share: CGFloat, over color: UIColor) -> UIColor {
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
        color.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        let mix = { (value: CGFloat) in share + value * (1 - share) }
        return UIColor(red: mix(red), green: mix(green), blue: mix(blue), alpha: 1)
    }
}

/// A light-glass surface standing on the story background, with continuous corners. Its glass and its content can be
/// shown apart, as a page that takes over from another draws its glass only once the hand-off has ended.
class PerpsStoryGlassSurface: UIView {
    let style: PerpsStoryGlassStyle
    let glass: PerpsStoryGlassView
    let content = UIView()

    init(size: CGSize, style: PerpsStoryGlassStyle) {
        self.style = style
        glass = PerpsStoryGlassView(size: size, style: style)
        super.init(frame: CGRect(origin: .zero, size: size))
        content.frame = bounds
        content.layer.cornerRadius = style.cornerRadius
        content.layer.cornerCurve = .continuous
        content.layer.masksToBounds = true
        addSubview(glass)
        addSubview(content)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }
}

/// The chart card of the intro, Long, Short and liquidation pages: 360 tall, a header with the Bitcoin logo, `Price` and
/// the price, and a plot from the card's leading edge to 12 pt before its trailing edge
final class PerpsStoryChartCard: PerpsStoryGlassSurface {
    static let size = CGSize(width: PERPS_STORY_CONTENT_WIDTH, height: 360)
    static let plotTop: CGFloat = 76
    static let plotWidth: CGFloat = PERPS_STORY_CONTENT_WIDTH - 12

    let plot = CALayer()
    let priceLabel: UILabel
    let plotHeight: CGFloat

    init(plotHeight: CGFloat, isRTL: Bool) {
        self.plotHeight = plotHeight
        let width = Self.size.width
        let mirror = { (x: CGFloat, w: CGFloat) in isRTL ? width - x - w : x }
        let alignment: NSTextAlignment = isRTL ? .right : .left
        priceLabel = makeStoryLabel("", font: PerpsStoryFont.price, color: PerpsStoryColor.label,
                                    frame: CGRect(x: mirror(72, 234), y: 33, width: 234, height: 28), alignment: alignment)
        super.init(size: Self.size, style: .card)
        let logo = UIImageView(image: ApiChain.bitcoin.image)
        logo.frame = CGRect(x: mirror(16, 44), y: 16, width: 44, height: 44)
        logo.contentMode = .scaleAspectFit
        content.addSubview(logo)
        content.addSubview(makeStoryLabel(lang("Price"), font: PerpsStoryFont.text(.subheadline), color: PerpsStoryColor.secondary,
                                          frame: CGRect(x: mirror(72, 234), y: 13, width: 234, height: 20), alignment: alignment))
        content.addSubview(priceLabel)
        plot.frame = CGRect(x: 0, y: Self.plotTop, width: Self.plotWidth, height: plotHeight)
        content.layer.addSublayer(plot)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    struct Reveal {
        let start: TimeInterval
        let end: TimeInterval
        let from: CGFloat
        let to: CGFloat
        let ease: PerpsStoryEase
    }

    /// A 3 pt line with an optional area under it fading from 20 % of its color, revealed left to right with its area
    @discardableResult
    func addLine(_ line: PerpsStoryLine, color: UIColor, hasArea: Bool = true, dash: [NSNumber]? = nil,
                 reveal: Reveal? = nil) -> CALayer {
        let group = CALayer()
        group.frame = plot.bounds
        if hasArea {
            let area = CGMutablePath()
            area.addPath(line.path)
            area.addLine(to: CGPoint(x: line.points[line.points.count - 1].x, y: plotHeight))
            area.addLine(to: CGPoint(x: line.points[0].x, y: plotHeight))
            area.closeSubpath()
            let shape = CAShapeLayer()
            shape.path = area
            let gradient = CAGradientLayer()
            gradient.frame = plot.bounds
            gradient.colors = [color.withAlphaComponent(0.2).cgColor, color.withAlphaComponent(0).cgColor]
            gradient.startPoint = CGPoint(x: 0.5, y: line.top / plotHeight)
            gradient.endPoint = CGPoint(x: 0.5, y: 1)
            gradient.mask = shape
            group.addSublayer(gradient)
        }
        let stroke = CAShapeLayer()
        stroke.path = line.path
        stroke.strokeColor = color.cgColor
        stroke.fillColor = nil
        stroke.lineWidth = 3
        stroke.lineCap = .round
        stroke.lineJoin = .round
        stroke.lineDashPattern = dash
        group.addSublayer(stroke)
        if let reveal {
            group.mask = makeReveal(reveal, top: -16, height: plotHeight + 32)
        }
        plot.addSublayer(group)
        return group
    }

    /// A dashed 1 pt level across the plot, drawn in from the left at `appearance`, and its caption on the side of the
    /// line the price never reaches
    @discardableResult
    func addLevel(y: CGFloat, title: String, color: UIColor, appearance: TimeInterval? = nil, isLeading: Bool,
                  isBelow: Bool) -> (line: CALayer, caption: UILabel) {
        let path = CGMutablePath()
        path.move(to: CGPoint(x: 0, y: y))
        path.addLine(to: CGPoint(x: Self.plotWidth, y: y))
        let line = CAShapeLayer()
        line.path = path
        line.strokeColor = color.cgColor
        line.lineWidth = 1
        line.lineDashPattern = [4, 4]
        if let appearance {
            line.mask = makeReveal(Reveal(start: appearance, end: appearance + 0.6, from: 0, to: Self.plotWidth, ease: .easeOut),
                                   top: y - 2, height: 4)
        }
        plot.insertSublayer(line, at: 0)
        let caption = addLevelCaption(y: y, title: title, color: color, isLeading: isLeading, isBelow: isBelow)
        if let appearance {
            caption.layer.addStoryOpacity([(appearance + 0.15, 0, .easeOut), (appearance + 0.5, 1, .linear)])
        }
        return (line, caption)
    }

    /// A level's caption alone, above or below its line
    func addLevelCaption(y: CGFloat, title: String, color: UIColor, isLeading: Bool, isBelow: Bool) -> UILabel {
        let caption = makeStoryLabel(title, font: PerpsStoryFont.text(.footnoteStrong), color: color,
                                     frame: CGRect(x: 16, y: Self.plotTop + y + (isBelow ? 4 : -20), width: Self.size.width - 32, height: 16),
                                     alignment: isLeading ? .left : .right)
        content.addSubview(caption)
        return caption
    }

    /// The entry: a 10 pt disc in the line's color with a 2.5 pt white ring
    @discardableResult
    func addEntryDisc(at point: CGPoint, color: UIColor, appearance: TimeInterval? = nil) -> CALayer {
        let disc = makeStoryCircle(diameter: 15, color: .white, center: point)
        disc.addSublayer(makeStoryCircle(diameter: 10, color: color, center: CGPoint(x: 7.5, y: 7.5)))
        if let appearance {
            disc.addStoryOpacity([(appearance, 0, .spring), (appearance + 0.4, 1, .linear)])
            disc.addStoryTransform([(appearance, PerpsStoryMotion.scale(0.2), .spring), (appearance + 0.4, CATransform3DIdentity, .linear)])
        }
        plot.addSublayer(disc)
        return disc
    }

    /// The chart's tip: a 12 pt dot with a 3 pt white ring and a soft shadow, and rings of its color that pulse out of it.
    /// Returns the dot, and the layer of the rings, whose clock a hand-off between pages can set apart from the tip's.
    @discardableResult
    func addTip(color: UIColor, path: [PerpsStoryKeyframe], pulses: [TimeInterval],
                visibility: [(TimeInterval, Double, PerpsStoryEase)]) -> (dot: CALayer, rings: CALayer) {
        let tip = CALayer()
        tip.bounds = .zero
        tip.position = (path.last?.value as? NSValue)?.cgPointValue ?? .zero
        tip.addStoryAnimation("position", path)
        let rings = CALayer()
        tip.addSublayer(rings)
        for time in pulses {
            let halo = CALayer()
            halo.frame = CGRect(x: -9, y: -9, width: 18, height: 18)
            halo.cornerRadius = 9
            halo.borderWidth = 2.5
            halo.borderColor = color.cgColor
            halo.opacity = 0
            halo.addStoryOpacity([(time, 0, .linear), (time + 0.01, 0.4, .halo), (time + 1.2, 0, .linear)])
            halo.addStoryTransform([(time + 0.01, CATransform3DIdentity, .halo), (time + 1.2, PerpsStoryMotion.scale(3), .linear)])
            rings.addSublayer(halo)
        }
        let dot = CALayer()
        dot.frame = CGRect(x: -9, y: -9, width: 18, height: 18)
        let ring = makeStoryCircle(diameter: 18, color: .white, center: CGPoint(x: 9, y: 9))
        ring.shadowPath = UIBezierPath(ovalIn: ring.bounds).cgPath
        ring.shadowColor = UIColor.black.cgColor
        ring.shadowOpacity = 0.12
        ring.shadowRadius = 2.5
        ring.shadowOffset = CGSize(width: 0, height: 1)
        dot.addSublayer(ring)
        dot.addSublayer(makeStoryCircle(diameter: 12, color: color, center: CGPoint(x: 9, y: 9)))
        dot.addStoryOpacity(visibility)
        tip.addSublayer(dot)
        plot.addSublayer(tip)
        return (dot, rings)
    }

    /// A mask that uncovers its layer left to right between `from` and `to`
    private func makeReveal(_ reveal: Reveal, top: CGFloat, height: CGFloat) -> CALayer {
        let mask = CALayer()
        mask.backgroundColor = UIColor.black.cgColor
        mask.anchorPoint = CGPoint(x: 0, y: 0.5)
        mask.frame = CGRect(x: reveal.from, y: top, width: reveal.to - reveal.from, height: height)
        mask.addStoryAnimation("transform.scale.x", [PerpsStoryKeyframe(reveal.start, NSNumber(value: 0), reveal.ease),
                                                     PerpsStoryKeyframe(reveal.end, NSNumber(value: 1))])
        return mask
    }
}

/// The Long and Short buttons of a Futures market: 52 pt capsules in the app's green or red with the trend glyph and
/// the capsule button title, as `WButton` draws them
final class PerpsStoryTradeButton: UIView {
    static let size = CGSize(width: (PERPS_STORY_CONTENT_WIDTH - 12) / 2, height: 52)

    init(isLong: Bool, isRTL: Bool) {
        super.init(frame: CGRect(origin: .zero, size: Self.size))
        let bounds = self.bounds
        let color = isLong ? PerpsStoryColor.green : PerpsStoryColor.red
        let fill = UIView(frame: bounds)
        Self.paint(fill, color: color)
        fill.layer.shadowPath = UIBezierPath(roundedRect: bounds.insetBy(dx: 10, dy: 10), cornerRadius: 16).cgPath
        fill.layer.shadowColor = color.cgColor
        fill.layer.shadowOpacity = isLong ? 0.55 : 0.5
        fill.layer.shadowRadius = 9
        fill.layer.shadowOffset = CGSize(width: 0, height: 8)
        addSubview(fill)
        let font = WButton.capsuleFont
        let title = lang(isLong ? "Long" : "Short")
        let titleWidth = PerpsStoryFont.width(of: title, font: font)
        let start = (bounds.width - 24 - 4 - titleWidth) / 2
        let glyph = UIImageView(image: .airBundle(isLong ? "PerpsLong" : "PerpsShort").withRenderingMode(.alwaysTemplate))
        glyph.tintColor = .white
        glyph.frame = CGRect(x: isRTL ? bounds.width - start - 24 : start, y: 14, width: 24, height: 24)
        addSubview(glyph)
        addSubview(makeStoryLabel(title, font: font, color: .white,
                                  frame: CGRect(x: isRTL ? start : start + 28, y: 0, width: titleWidth, height: bounds.height)))
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    /// The button's fill: its color, a light top edge and a faint white rim
    static func paint(_ view: UIView, color: UIColor) {
        view.backgroundColor = color
        view.layer.cornerRadius = view.bounds.height / 2
        view.layer.cornerCurve = .continuous
        view.layer.borderWidth = 0.5
        view.layer.borderColor = UIColor.white.withAlphaComponent(0.18).cgColor
        let edge = CAGradientLayer()
        edge.frame = view.bounds
        edge.colors = [UIColor.white.withAlphaComponent(0.5).cgColor, UIColor.white.withAlphaComponent(0).cgColor]
        edge.locations = [0, NSNumber(value: Double(1.5 / max(1, view.bounds.height)))]
        edge.cornerRadius = view.bounds.height / 2
        edge.cornerCurve = .continuous
        edge.masksToBounds = true
        view.layer.addSublayer(edge)
    }
}

/// A button a scene draws itself: the control takes the touches on its area, and the scene draws what they do
final class PerpsStoryTouchArea: UIControl {
    /// VoiceOver presses a button area as a tap does, wherever the area stands
    override func accessibilityActivate() -> Bool {
        guard accessibilityTraits.contains(.button), isEnabled, isUserInteractionEnabled else { return false }
        sendActions(for: .touchDown)
        sendActions(for: .touchUpInside)
        return true
    }
}
