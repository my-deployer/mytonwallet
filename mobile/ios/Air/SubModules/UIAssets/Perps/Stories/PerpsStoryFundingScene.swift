import UIComponents
import UIKit
import WalletContext

/// The connector's dashes flow at this speed, in points per second
private let FLOW_SPEED: Double = 24
private let DISC_SIZE: CGFloat = 56
private let COIN_SIZE: CGFloat = 36
/// How high the coin's arc rises above the discs' centers
private let COIN_ARC: CGFloat = 28
/// The page's beats start this much later than the boards', to leave a moment after the hand-off from the previous page
private let BEATS: TimeInterval = 0.6

/// Page 6: funding, with one timeline and two easings shared by every platform. A coin flies from Long to Short under a
/// `Positive Rate` chip; at 3.8 s the rate turns negative, the connector turns around, and a coin flies back.
final class PerpsStoryFundingScene: PerpsStorySceneView {
    private static let cardSize = CGSize(width: PERPS_STORY_CONTENT_WIDTH, height: 168)
    private static let chipTop: CGFloat = 16
    private static let chipHeight: CGFloat = 32
    private static let discTop: CGFloat = 72
    private static let discCenterY = discTop + DISC_SIZE / 2

    init() {
        super.init(kind: .funding, groupHeight: Self.cardSize.height)
        let card = PerpsStoryGlassSurface(size: Self.cardSize, style: .card)
        let width = Self.cardSize.width
        let longX = mirroredX(64, width: 0, in: width)
        let shortX = mirroredX(width - 64, width: 0, in: width)
        // The span between the discs, 8 pt from each, which the dashes fill and the arrowheads end
        let spanStart = 64 + DISC_SIZE / 2 + 8
        let spanEnd = width - spanStart
        card.content.addSubview(makeChip(width: width))
        card.content.layer.addSublayer(makeConnector(from: spanStart, to: spanEnd))
        let towardShort = isRTL ? spanStart : spanEnd
        let towardLong = isRTL ? spanEnd : spanStart
        card.content.layer.addSublayer(makeHead(at: towardShort, pointsRight: !isRTL, opacity: [
            (BEATS + 0.70, 0, .shared), (BEATS + 0.85, 1, .linear), (BEATS + 3.05, 1, .shared), (BEATS + 3.20, 0, .linear),
        ]))
        card.content.layer.addSublayer(makeHead(at: towardLong, pointsRight: isRTL, opacity: [
            (BEATS + 3.20, 0, .shared), (BEATS + 3.35, 1, .linear),
        ]))
        card.content.layer.addSublayer(makeCoin(from: longX, to: shortX, at: BEATS + 1.0))
        card.content.layer.addSublayer(makeCoin(from: shortX, to: longX, at: BEATS + 3.5))
        card.content.addSubview(makeDisc(isLong: true, centerX: longX, scale: [(BEATS + 1.0, .dip), (BEATS + 4.5, .bounce)]))
        card.content.addSubview(makeDisc(isLong: false, centerX: shortX, scale: [(BEATS + 2.0, .bounce), (BEATS + 3.5, .dip)]))
        let motion = PerpsStorySurfaceMotion(group: PerpsStoryGroup(height: Self.cardSize.height), offset: 0)
        handOffSurface = HandOffSurface(card, in: place(card, x: PERPS_STORY_CONTENT_X, motion: motion), top: motion.top)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    /// The zoomed chart card's glass turns into this card's as the gray lifts, the chart and the word fading out and the
    /// discs into it
    override func prepareHandOff(from previous: PerpsStorySceneView) {
        revealSurfaceAfterHandOff()
    }

    override func renderHandOff(at time: TimeInterval, from previous: PerpsStorySceneView) {
        morphSurface(from: previous, at: time)
        previous.fadeSurfaceContent(at: time)
        (previous as? PerpsStoryLiquidationScene)?.fadeEnding(at: time)
    }

    /// The rate chip fades in, then rolls from `Positive Rate` to `Negative Rate` while its tint turns from green to red
    private func makeChip(width: CGFloat) -> UIView {
        let chip = UIView(frame: CGRect(x: 0, y: Self.chipTop, width: width, height: Self.chipHeight))
        chip.clipsToBounds = true
        chip.layer.addStoryOpacity([(BEATS + 0.6, 0, .shared), (BEATS + 0.85, 1, .linear)])
        chip.layer.addStoryTransform([(BEATS + 0.6, PerpsStoryMotion.scale(0.9), .shared), (BEATS + 0.85, CATransform3DIdentity, .linear)])
        let font = PerpsStoryFont.text(.subheadlineStrong)
        let positive = lang("Positive Rate"), negative = lang("Negative Rate")
        let positiveWidth = PerpsStoryFont.width(of: positive, font: font) + 24
        let negativeWidth = PerpsStoryFont.width(of: negative, font: font) + 24
        let fill = CALayer()
        fill.bounds = CGRect(x: 0, y: 0, width: negativeWidth, height: Self.chipHeight)
        fill.position = CGPoint(x: width / 2, y: Self.chipHeight / 2)
        fill.cornerRadius = Self.chipHeight / 2
        fill.cornerCurve = .continuous
        fill.backgroundColor = PerpsStoryColor.red.withAlphaComponent(0.12).cgColor
        fill.addStoryAnimation("bounds.size.width", [PerpsStoryKeyframe(BEATS + 3.075, NSNumber(value: Double(positiveWidth)), .easeInOut),
                                                     PerpsStoryKeyframe(BEATS + 3.325, NSNumber(value: Double(negativeWidth)))])
        fill.addStoryAnimation("backgroundColor", [
            PerpsStoryKeyframe(BEATS + 3.075, PerpsStoryColor.green.withAlphaComponent(0.14).cgColor, .easeInOut),
            PerpsStoryKeyframe(BEATS + 3.325, PerpsStoryColor.red.withAlphaComponent(0.12).cgColor),
        ])
        chip.layer.addSublayer(fill)
        for (text, color, from, to) in [(positive, PerpsStoryColor.green, 0.0, -Double(Self.chipHeight)),
                                        (negative, PerpsStoryColor.red, Double(Self.chipHeight), 0.0)] {
            let label = makeStoryLabel(text, font: font, color: color, frame: chip.bounds, alignment: .center)
            label.layer.addStoryTransform([(BEATS + 3.075, PerpsStoryMotion.move(0, from), .easeInOut),
                                           (BEATS + 3.325, PerpsStoryMotion.move(0, to), .linear)])
            chip.addSubview(label)
        }
        return chip
    }

    /// The dashed connector: it draws in from Long toward Short, flows toward the receiver, slows to a stop at the
    /// switch and flows back, its offset the integral of its speed so it never jumps
    private func makeConnector(from start: CGFloat, to end: CGFloat) -> CALayer {
        let y = Self.discCenterY
        let line = CAShapeLayer()
        let path = CGMutablePath()
        path.move(to: CGPoint(x: start - 20, y: y))
        path.addLine(to: CGPoint(x: end + 20, y: y))
        line.path = path
        line.strokeColor = PerpsStoryColor.tertiary.cgColor
        line.lineWidth = 2
        line.lineDashPattern = [6, 5]
        line.lineCap = .butt
        let towardShort: Double = isRTL ? -1 : 1
        let speed = { (pageTime: TimeInterval) -> Double in
            let ease = PerpsStoryEase.easeInOut
            let time = pageTime - BEATS
            let value: Double
            if time < 0.70 {
                value = 0
            } else if time < 3.05 {
                value = FLOW_SPEED
            } else if time < 3.20 {
                value = FLOW_SPEED * (1 - ease((time - 3.05) / 0.15))
            } else if time < 3.35 {
                value = -FLOW_SPEED * ease((time - 3.20) / 0.15)
            } else {
                value = -FLOW_SPEED
            }
            return value * towardShort
        }
        let stops = Set([0, BEATS + 0.70, BEATS + 3.05, BEATS + 3.20, BEATS + 3.35, PERPS_STORY_DURATION]
                        + (0...36).map { BEATS + 3.05 + Double($0) * 0.30 / 36 }).sorted()
        var travelled = 0.0, previous = 0.0
        var keyframes: [PerpsStoryKeyframe] = []
        for time in stops {
            for step in 0..<60 {
                travelled += speed(previous + (time - previous) * (Double(step) + 0.5) / 60) * (time - previous) / 60
            }
            previous = time
            keyframes.append(PerpsStoryKeyframe(time, NSNumber(value: -travelled)))
        }
        line.addStoryAnimation("lineDashPhase", keyframes)
        let reveal = CALayer()
        reveal.backgroundColor = UIColor.black.cgColor
        reveal.anchorPoint = CGPoint(x: isRTL ? 1 : 0, y: 0.5)
        reveal.frame = CGRect(x: start, y: y - 10, width: end - start, height: 20)
        reveal.addStoryAnimation("transform.scale.x", [PerpsStoryKeyframe(BEATS + 0.40, NSNumber(value: 0), .shared),
                                                       PerpsStoryKeyframe(BEATS + 0.70, NSNumber(value: 1))])
        line.mask = reveal
        return line
    }

    /// An open chevron whose tip sits exactly on the span's end, so the dashes run straight into it
    private func makeHead(at x: CGFloat, pointsRight: Bool, opacity: [(TimeInterval, Double, PerpsStoryEase)]) -> CALayer {
        let head = CAShapeLayer()
        head.bounds = .zero
        head.position = CGPoint(x: x, y: Self.discCenterY)
        let back: CGFloat = pointsRight ? -6.5 : 6.5
        let path = CGMutablePath()
        path.move(to: CGPoint(x: back, y: -6.5))
        path.addLine(to: .zero)
        path.addLine(to: CGPoint(x: back, y: 6.5))
        head.path = path
        head.strokeColor = PerpsStoryColor.tertiary.cgColor
        head.fillColor = nil
        head.lineWidth = 2
        head.lineCap = .round
        head.lineJoin = .miter
        head.addStoryOpacity([(0, 0, .linear)] + opacity)
        head.addStoryTransform(opacity.map { ($0.0, PerpsStoryMotion.scale(0.6 + 0.4 * $0.1), $0.2) })
        return head
    }

    /// The gold coin: it comes out from under the payer's disc, flies an arc to the receiver while it flips twice, and
    /// sinks into the receiver's disc
    private func makeCoin(from payer: CGFloat, to receiver: CGFloat, at start: TimeInterval) -> CALayer {
        let y = Self.discCenterY
        let flight = CALayer()
        flight.bounds = CGRect(x: 0, y: 0, width: COIN_SIZE, height: COIN_SIZE)
        flight.position = CGPoint(x: receiver, y: y)
        flight.addStoryAnimation("position", (0...20).map { step in
            let time = start + 0.05 * Double(step)
            let progress = CGFloat(PerpsStoryEase.easeInOut(min(1, time - start)))
            let point = CGPoint(x: payer + progress * (receiver - payer), y: y - COIN_ARC * 4 * progress * (1 - progress))
            return PerpsStoryKeyframe(time, NSValue(cgPoint: point))
        })
        let life = CALayer()
        life.frame = flight.bounds
        life.addStoryOpacity([(0, 0, .linear), (start, 0, .shared), (start + 0.15, 1, .linear), (start + 0.85, 1, .shared), (start + 1, 0, .linear)])
        life.addStoryTransform([(start, PerpsStoryMotion.scale(0.6), .shared), (start + 0.15, CATransform3DIdentity, .linear),
                                (start + 0.85, CATransform3DIdentity, .shared), (start + 1, PerpsStoryMotion.scale(0.6), .linear)])
        let coin = CALayer()
        coin.frame = flight.bounds
        coin.contents = UIImage.airBundleOptional("PerpsStoryCoin")?.rendered(size: flight.bounds.size)
        coin.contentsGravity = .resizeAspect
        coin.addStoryAnimation("transform.scale.x", [0, 0.25, 0.5, 0.75, 1].enumerated().map { index, offset in
            PerpsStoryKeyframe(start + offset, NSNumber(value: index.isMultiple(of: 2) ? 1 : 0.15), .easeInOut)
        })
        life.addSublayer(coin)
        flight.addSublayer(life)
        return flight
    }

    private enum DiscBeat { case dip, bounce }

    /// A Long or Short disc with the app's gradient and trend glyph, and its title under it. The payer's disc dips as a
    /// coin leaves it and the receiver's bounces as a coin lands.
    private func makeDisc(isLong: Bool, centerX: CGFloat, scale beats: [(TimeInterval, DiscBeat)]) -> UIView {
        let container = UIView(frame: CGRect(x: centerX - 50, y: Self.discTop, width: 100, height: DISC_SIZE + 26))
        let disc = UIView(frame: CGRect(x: 50 - DISC_SIZE / 2, y: 0, width: DISC_SIZE, height: DISC_SIZE))
        let gradient = CAGradientLayer()
        gradient.frame = disc.bounds
        gradient.colors = PerpsStoryColor.disc(isLong: isLong)
        gradient.cornerRadius = DISC_SIZE / 2
        disc.layer.addSublayer(gradient)
        let glyphSize = (24 * DISC_SIZE / 44).rounded()
        let glyph = UIImageView(image: .airBundle(isLong ? "PerpsLong" : "PerpsShort").withRenderingMode(.alwaysTemplate))
        glyph.tintColor = .white
        glyph.frame = CGRect(x: (DISC_SIZE - glyphSize) / 2, y: (DISC_SIZE - glyphSize) / 2, width: glyphSize, height: glyphSize)
        disc.addSubview(glyph)
        var keyframes: [(TimeInterval, CATransform3D, PerpsStoryEase)] = [(0, CATransform3DIdentity, .linear)]
        for (time, beat) in beats {
            switch beat {
            case .dip:
                keyframes += [(time, CATransform3DIdentity, .shared), (time + 0.08, PerpsStoryMotion.scale(0.94), .shared),
                              (time + 0.25, CATransform3DIdentity, .linear)]
            case .bounce:
                keyframes += [(time, CATransform3DIdentity, .shared), (time + 0.12, PerpsStoryMotion.scale(1.1), .easeInOut),
                              (time + 0.35, CATransform3DIdentity, .linear)]
            }
        }
        disc.layer.addStoryTransform(keyframes)
        container.addSubview(disc)
        container.addSubview(makeStoryLabel(lang(isLong ? "Long" : "Short"), font: PerpsStoryFont.text(.subheadlineEmphasized),
                                            color: PerpsStoryColor.label, frame: CGRect(x: 0, y: DISC_SIZE + 6, width: 100, height: 20),
                                            alignment: .center))
        return container
    }
}

private extension UIImage {
    /// The image drawn at `size`, so a vector asset stays sharp in a layer
    func rendered(size: CGSize) -> CGImage? {
        UIGraphicsImageRenderer(size: size).image { _ in draw(in: CGRect(origin: .zero, size: size)) }.cgImage
    }
}
