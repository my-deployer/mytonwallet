import Combine
import UIComponents
import UIKit
import WalletContext
import WalletCore

/// The banner's halo rings pulse out of the chart's tip this often, the second one this much after the first
private let PULSE_PERIOD: CFTimeInterval = 3.2
private let PULSE_STAGGER: CFTimeInterval = 0.35
private let PULSE_DURATION: CFTimeInterval = 1.2

/// The intro story's chart card as the onboarding banner shows it: the same glass, header and chart, drawn in the
/// story's points and shown at `scale`. The banner's edges cut it, so its plot ends where the banner does and the
/// chart's tip, where the day's history meets the two dashed paths, stays in view. A copy of it grows into the story's
/// card as the stories open out of the banner.
final class PerpsOnboardingBannerCard: UIView {
    struct Layout: Equatable {
        /// The card's size in the banner, the part beyond the banner's edges included
        let size: CGSize
        /// How much of the card's height the banner shows
        let visibleHeight: CGFloat
        let scale: CGFloat
        let isRTL: Bool
    }

    /// Where the card's drawing stands, in the story's points: its size, its plot's top and height, and the room the
    /// price scale leaves above and below the chart in the plot
    struct Geometry {
        var size: CGSize
        var plotTop: CGFloat
        var plotHeight: CGFloat
        var roomTop: CGFloat
        var roomBottom: CGFloat

        /// The banner's: the plot runs from under the header to 10 pt above the banner's edge, the chart filling it
        init(layout: Layout) {
            size = CGSize(width: layout.size.width / layout.scale, height: layout.size.height / layout.scale)
            plotTop = 66
            plotHeight = max(1, layout.visibleHeight / layout.scale - plotTop - 10)
            roomTop = 0
            roomBottom = 0
        }

        private init(size: CGSize, plotTop: CGFloat, plotHeight: CGFloat, roomTop: CGFloat, roomBottom: CGFloat) {
            self.size = size
            self.plotTop = plotTop
            self.plotHeight = plotHeight
            self.roomTop = roomTop
            self.roomBottom = roomBottom
        }

        /// The intro story's card
        static let story = Geometry(size: PerpsStoryChartCard.size, plotTop: PerpsStoryChartCard.plotTop,
                                    plotHeight: PerpsStoryMarketChart.plotHeight, roomTop: 14, roomBottom: 12)

        /// The intro story's card `size` large, for another page's card: the header as it is and the plot filling the
        /// rest, as much room left under it
        static func story(sized size: CGSize) -> Geometry {
            guard size.width > 0, size.height > 0, size != story.size else { return story }
            let under = story.size.height - story.plotTop - story.plotHeight
            return Geometry(size: size, plotTop: story.plotTop, plotHeight: max(1, size.height - story.plotTop - under),
                            roomTop: story.roomTop, roomBottom: story.roomBottom)
        }

        func mixed(with other: Geometry, fraction: CGFloat) -> Geometry {
            let mix = { (a: CGFloat, b: CGFloat) in a + (b - a) * fraction }
            return Geometry(size: CGSize(width: mix(size.width, other.size.width), height: mix(size.height, other.size.height)),
                            plotTop: mix(plotTop, other.plotTop), plotHeight: mix(plotHeight, other.plotHeight),
                            roomTop: mix(roomTop, other.roomTop), roomBottom: mix(roomBottom, other.roomBottom))
        }
    }

    private let canvas = UIView()
    private var motionSubscription: AnyCancellable?
    /// How the banner shows the card now
    private(set) var layout: Layout?
    private var drawing: Drawing?
    /// A copy draws its glass opaque, over the banner's color, and keeps its rings still
    private let isCopy: Bool

    init(isCopy: Bool = false) {
        self.isCopy = isCopy
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        accessibilityElementsHidden = true
        canvas.layer.anchorPoint = .zero
        addSubview(canvas)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    func update(_ layout: Layout) {
        guard self.layout != layout else { return }
        self.layout = layout
        let geometry = Geometry(layout: layout)
        canvas.transform = .identity
        canvas.bounds = CGRect(origin: .zero, size: geometry.size)
        canvas.layer.position = .zero
        canvas.transform = CGAffineTransform(scaleX: layout.scale, y: layout.scale)
        drawing?.remove()
        let drawing = Drawing(in: canvas, isRTL: layout.isRTL, backdrop: isCopy ? PerpsStoryPalette.blue.base : nil, hasRings: !isCopy)
        self.drawing = drawing
        drawing.draw(geometry)
        startPulses()
    }

    /// A copy of the card as `layout` shows it, standing at `frame` in the banner, which grows into the story's card
    static func makeMorphCopy(layout: Layout, frame: CGRect) -> StoriesMorphCard {
        PerpsOnboardingBannerCardCopy(layout: layout, frame: frame)
    }

    /// Draws a copy at `geometry`, a point of its own to a point of the view
    fileprivate func drawCopy(_ geometry: Geometry) {
        canvas.transform = .identity
        canvas.bounds = CGRect(origin: .zero, size: geometry.size)
        canvas.layer.position = .zero
        drawing?.draw(geometry)
    }

    /// Shows or hides a copy's shadow
    fileprivate func showCopyShadow(_ isShown: Bool) {
        drawing?.isShadowShown = isShown
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        motionSubscription = window == nil ? nil : TradeMotion.observeEnabled { [weak self] in self?.startPulses() }
        startPulses()
    }

    /// Each ring grows to three times its size as it fades, as the story's pulses do; without motion they stay hidden
    private func startPulses() {
        for (index, halo) in (drawing?.rings ?? []).enumerated() {
            halo.removeAnimation(forKey: "pulse")
            guard TradeMotion.enabled, window != nil else { continue }
            let opacity = CAKeyframeAnimation(keyPath: "opacity")
            opacity.values = [0, 0.4, 0, 0]
            opacity.keyTimes = [0, NSNumber(value: 0.01 / PULSE_PERIOD), NSNumber(value: PULSE_DURATION / PULSE_PERIOD), 1]
            opacity.timingFunctions = [CAMediaTimingFunction(name: .linear), PerpsStoryEase.halo.timingFunction,
                                       CAMediaTimingFunction(name: .linear)]
            let scale = CAKeyframeAnimation(keyPath: "transform.scale")
            scale.values = [1, 1, 3, 3]
            scale.keyTimes = opacity.keyTimes
            scale.timingFunctions = opacity.timingFunctions
            let pulse = CAAnimationGroup()
            pulse.animations = [opacity, scale]
            pulse.duration = PULSE_PERIOD
            pulse.repeatCount = .infinity
            pulse.beginTime = halo.convertTime(CACurrentMediaTime(), from: nil) + PULSE_STAGGER * Double(index)
            pulse.fillMode = .backwards
            halo.add(pulse, forKey: "pulse")
        }
    }
}

/// The copy of the banner's card that the stories carry into their first page
@MainActor private final class PerpsOnboardingBannerCardCopy: StoriesMorphCard {
    let view: UIView
    let frame: CGRect
    private let card: PerpsOnboardingBannerCard
    private let source: PerpsOnboardingBannerCard.Geometry

    init(layout: PerpsOnboardingBannerCard.Layout, frame: CGRect) {
        card = PerpsOnboardingBannerCard(isCopy: true)
        card.update(layout)
        view = card
        self.frame = frame
        source = .init(layout: layout)
    }

    func grow(_ share: CGFloat, toward size: CGSize) -> CGSize {
        let geometry = source.mixed(with: .story(sized: size), fraction: min(1, max(0, share)))
        card.drawCopy(geometry)
        return geometry.size
    }

    func showShadow(_ isShown: Bool) {
        card.showCopyShadow(isShown)
    }
}

/// The glass, the Bitcoin header and the chart, as `PerpsStoryChartCard` lays them out, drawn again at any size
@MainActor private final class PerpsOnboardingBannerCardDrawing {
    let rings: [CALayer]
    private let isRTL: Bool
    private let glass: PerpsStoryGlassView
    /// Whether the glass casts its shadow
    var isShadowShown: Bool {
        get { glass.isShadowShown }
        set { glass.isShadowShown = newValue }
    }
    private let content = UIView()
    private let logo = UIImageView(image: ApiChain.bitcoin.image)
    private let priceTitle: UILabel
    private let price: UILabel
    private let plot = CALayer()
    private let area = CAGradientLayer()
    private let areaShape = CAShapeLayer()
    private let history: CAShapeLayer
    private let paths: [(prices: [Double], stroke: CAShapeLayer, end: CALayer)]
    private let tip = CALayer()

    init(in canvas: UIView, isRTL: Bool, backdrop: UIColor?, hasRings: Bool) {
        let alignment: NSTextAlignment = isRTL ? .right : .left
        let glass = PerpsStoryGlassView(size: canvas.bounds.size, style: .card)
        glass.backdrop = backdrop
        self.isRTL = isRTL
        self.glass = glass
        priceTitle = makeStoryLabel(lang("Price"), font: PerpsStoryFont.text(.subheadline), color: PerpsStoryColor.secondary,
                                    frame: .zero, alignment: alignment)
        price = makeStoryLabel(PerpsStoryFormat.price(PerpsStorySeries.entryPrice), font: PerpsStoryFont.price,
                               color: PerpsStoryColor.label, frame: .zero, alignment: alignment)
        paths = [(PerpsStorySeries.rise, PerpsStoryColor.green), (PerpsStorySeries.fall, PerpsStoryColor.red)].map { prices, color in
            let stroke = Self.stroke(color: color, dash: [8, 7])
            let end = makeStoryCircle(diameter: 12, color: .white, center: .zero)
            end.addSublayer(makeStoryCircle(diameter: 8, color: color, center: CGPoint(x: 6, y: 6)))
            return (prices, stroke, end)
        }
        history = Self.stroke(color: PerpsStoryColor.tint, dash: nil)
        // The story's tip: a 12 pt dot with a 3 pt white ring and a soft shadow, and two rings of its color pulsing out
        // of it
        let tipBounds = CGRect(x: 0, y: 0, width: 18, height: 18)
        rings = hasRings ? (0..<2).map { _ in
            let halo = CALayer()
            halo.frame = tipBounds
            halo.cornerRadius = 9
            halo.borderWidth = 2.5
            halo.borderColor = PerpsStoryColor.tint.cgColor
            halo.opacity = 0
            return halo
        } : []

        canvas.addSubview(glass)
        content.layer.cornerRadius = PerpsStoryGlassStyle.card.cornerRadius
        content.layer.cornerCurve = .continuous
        content.layer.masksToBounds = true
        canvas.addSubview(content)
        logo.contentMode = .scaleAspectFit
        content.addSubview(logo)
        content.addSubview(priceTitle)
        content.addSubview(price)
        content.layer.addSublayer(plot)
        area.colors = [PerpsStoryColor.tint.withAlphaComponent(0.2).cgColor, PerpsStoryColor.tint.withAlphaComponent(0).cgColor]
        area.mask = areaShape
        plot.addSublayer(area)
        for path in paths {
            plot.addSublayer(path.stroke)
            plot.addSublayer(path.end)
        }
        plot.addSublayer(history)
        tip.bounds = tipBounds
        for halo in rings { tip.addSublayer(halo) }
        let ring = makeStoryCircle(diameter: 18, color: .white, center: CGPoint(x: 9, y: 9))
        ring.shadowPath = UIBezierPath(ovalIn: ring.bounds).cgPath
        ring.shadowColor = UIColor.black.cgColor
        ring.shadowOpacity = 0.12
        ring.shadowRadius = 2.5
        ring.shadowOffset = CGSize(width: 0, height: 1)
        tip.addSublayer(ring)
        tip.addSublayer(makeStoryCircle(diameter: 12, color: PerpsStoryColor.tint, center: CGPoint(x: 9, y: 9)))
        plot.addSublayer(tip)
    }

    func remove() {
        glass.removeFromSuperview()
        content.removeFromSuperview()
    }

    /// Lays the card out at `geometry`: the plot from the card's leading edge to 12 pt before its trailing edge, with
    /// history taking as much of it as on the story
    func draw(_ geometry: PerpsOnboardingBannerCard.Geometry) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let size = geometry.size
        let bounds = CGRect(origin: .zero, size: size)
        glass.frame = bounds
        glass.draw(.card)
        content.frame = bounds
        let mirror = { (x: CGFloat, width: CGFloat) in self.isRTL ? size.width - x - width : x }
        logo.frame = CGRect(x: mirror(16, 44), y: 16, width: 44, height: 44)
        let textWidth = max(1, size.width - 72 - 16)
        priceTitle.frame = CGRect(x: mirror(72, textWidth), y: 13, width: textWidth, height: 20)
        price.frame = CGRect(x: mirror(72, textWidth), y: 33, width: textWidth, height: 28)

        plot.frame = CGRect(x: 0, y: geometry.plotTop, width: max(1, size.width - 12), height: max(1, geometry.plotHeight))
        let plotBounds = plot.bounds
        let prices = PerpsStorySeries.history + PerpsStorySeries.rise + PerpsStorySeries.fall
        let scale = PerpsStoryPriceScale(low: (prices.min() ?? 0) - 150, high: (prices.max() ?? 0) + 150, top: geometry.roomTop,
                                         bottom: geometry.roomBottom, plotHeight: plotBounds.height)
        let intervals = PerpsStorySeries.history.count + PerpsStorySeries.rise.count - 2
        let nowX = plotBounds.width * CGFloat(PerpsStorySeries.history.count - 1) / CGFloat(intervals)
        let line = PerpsStoryLine(prices: PerpsStorySeries.history, x: 0, width: nowX, scale: scale)
        // The area under the history fades from 20 % of its color at the line's top to nothing at the plot's foot
        let shape = CGMutablePath()
        shape.addPath(line.path)
        shape.addLine(to: CGPoint(x: line.points[line.points.count - 1].x, y: plotBounds.height))
        shape.addLine(to: CGPoint(x: line.points[0].x, y: plotBounds.height))
        shape.closeSubpath()
        area.frame = plotBounds
        areaShape.frame = plotBounds
        areaShape.path = shape
        area.startPoint = CGPoint(x: 0.5, y: line.top / plotBounds.height)
        area.endPoint = CGPoint(x: 0.5, y: 1)
        history.path = line.path
        for path in paths {
            let continuation = PerpsStoryLine(prices: path.prices, x: nowX, width: plotBounds.width - nowX, scale: scale)
            path.stroke.path = continuation.path
            path.end.position = continuation.points[continuation.points.count - 1]
        }
        tip.position = CGPoint(x: nowX, y: scale.y(PerpsStorySeries.entryPrice))
        CATransaction.commit()
    }

    private static func stroke(color: UIColor, dash: [NSNumber]?) -> CAShapeLayer {
        let stroke = CAShapeLayer()
        stroke.strokeColor = color.cgColor
        stroke.fillColor = nil
        stroke.lineWidth = 3
        stroke.lineCap = .round
        stroke.lineJoin = .round
        stroke.lineDashPattern = dash
        return stroke
    }
}

private typealias Drawing = PerpsOnboardingBannerCardDrawing
