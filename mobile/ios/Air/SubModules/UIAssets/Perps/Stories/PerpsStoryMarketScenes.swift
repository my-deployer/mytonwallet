import UIComponents
import UIKit
import WalletContext

/// Long shows the intro's dashed paths only while it takes over from the intro
private let PROJECTIONS_KEY = "story.projections"
/// The intro's dashed paths draw in together over this time
private let PROJECTIONS_DRAWING: TimeInterval = 0.6
/// Each path's end dot scales in over the first part of its path's drawing
private let PROJECTION_DOT_SCALING: TimeInterval = 0.15

/// The market chart of the intro, Long and Short pages: a day of history ending at the entry price 62.6 % across the
/// plot, leaving room on the right for what happens next
struct PerpsStoryMarketChart {
    static let plotHeight: CGFloat = PerpsStoryChartCard.size.height - PerpsStoryChartCard.plotTop - 30
    /// Under the plot, room for half of the floating P&L pill and 8 pt more
    static let buttonsTop: CGFloat = PerpsStoryChartCard.size.height + 12

    let scale: PerpsStoryPriceScale
    let nowX: CGFloat
    let history: PerpsStoryLine

    init() {
        let prices = PerpsStorySeries.history + PerpsStorySeries.rise + PerpsStorySeries.fall
        scale = PerpsStoryPriceScale(low: (prices.min() ?? 0) - 150, high: (prices.max() ?? 0) + 150, top: 14, bottom: 12,
                                     plotHeight: Self.plotHeight)
        let intervals = PerpsStorySeries.history.count + PerpsStorySeries.rise.count - 2
        nowX = PerpsStoryChartCard.plotWidth * CGFloat(PerpsStorySeries.history.count - 1) / CGFloat(intervals)
        history = PerpsStoryLine(prices: PerpsStorySeries.history, x: 0, width: nowX, scale: scale)
    }

    var now: CGPoint { CGPoint(x: nowX, y: scale.y(PerpsStorySeries.entryPrice)) }

    func continuation(_ prices: [Double]) -> PerpsStoryLine {
        PerpsStoryLine(prices: prices, x: nowX, width: PerpsStoryChartCard.plotWidth - nowX, scale: scale)
    }

    /// The two dashed paths that branch from now toward the rise and the fall, each ending in a dot. From `start`, both
    /// draw in together, and each dot rides its path's head as it scales in, arriving with it; without `start` they are
    /// already there.
    @MainActor @discardableResult
    func addProjections(to card: PerpsStoryChartCard, drawingFrom start: TimeInterval? = nil) -> CALayer {
        let projections = CALayer()
        projections.frame = card.plot.bounds
        let paths = [(continuation(PerpsStorySeries.rise), PerpsStoryColor.green), (continuation(PerpsStorySeries.fall), PerpsStoryColor.red)]
        let reveal = start.map {
            PerpsStoryChartCard.Reveal(start: $0, end: $0 + PROJECTIONS_DRAWING, from: nowX, to: PerpsStoryChartCard.plotWidth, ease: .easeOut)
        }
        for (line, color) in paths {
            projections.addSublayer(card.addLine(line, color: color, hasArea: false, dash: [8, 7], reveal: reveal))
        }
        for (line, color) in paths {
            let end = makeStoryCircle(diameter: 12, color: .white, center: line.points[line.points.count - 1])
            end.addSublayer(makeStoryCircle(diameter: 8, color: color, center: CGPoint(x: 6, y: 6)))
            if let reveal {
                end.addStoryAnimation("position", line.tipKeyframes(from: reveal.start, to: reveal.end, ease: reveal.ease))
                end.addStoryOpacity([(reveal.start, 0, .easeOut), (reveal.start + PROJECTION_DOT_SCALING, 1, .linear)])
                end.addStoryTransform([(reveal.start, PerpsStoryMotion.scale(0.3), .easeOut),
                                       (reveal.start + PROJECTION_DOT_SCALING, CATransform3DIdentity, .linear)])
            }
            projections.addSublayer(end)
        }
        card.plot.addSublayer(projections)
        return projections
    }
}

/// Page 1: the chart draws a day of Bitcoin, then the Long and Short buttons appear as two dashed paths branch from now
final class PerpsStoryIntroScene: PerpsStorySceneView {
    /// The buttons and both dashed paths appear together
    private static let appearance: TimeInterval = 2.4
    private static let group = PerpsStoryGroup(height: PerpsStoryChartCard.size.height, steps: [
        .init(time: appearance, height: PerpsStoryMarketChart.buttonsTop + PerpsStoryTradeButton.size.height, ease: .easeOut, duration: 0.45),
    ])
    private let card: PerpsStoryChartCard
    override var chartCard: PerpsStoryChartCard? { card }
    private let prices = PerpsStoryTicks(series: PerpsStorySeries.history.count, from: 0.3, to: 2.3, every: 6) {
        PerpsStorySeries.history[$0]
    }

    init() {
        let isRTL = PerpsStorySceneView.isLayoutRTL
        card = PerpsStoryChartCard(plotHeight: PerpsStoryMarketChart.plotHeight, isRTL: isRTL)
        super.init(kind: .intro, groupHeight: Self.group.finalHeight)
        let market = PerpsStoryMarketChart()
        card.addLine(market.history, color: PerpsStoryColor.tint,
                     reveal: .init(start: 0.3, end: 2.3, from: 0, to: market.nowX, ease: .draw))
        market.addProjections(to: card, drawingFrom: Self.appearance)
        card.addTip(color: PerpsStoryColor.tint, path: market.history.tipKeyframes(from: 0.3, to: 2.3),
                    pulses: [2.35, 3.85, 5.35], visibility: [(0.3, 0, .linear), (0.45, 1, .linear)])
        place(card, x: PERPS_STORY_CONTENT_X, motion: PerpsStorySurfaceMotion(group: Self.group, offset: 0))

        let row = UIView(frame: CGRect(origin: .zero, size: CGSize(width: PERPS_STORY_CONTENT_WIDTH, height: PerpsStoryTradeButton.size.height)))
        place(row, x: PERPS_STORY_CONTENT_X, motion: PerpsStorySurfaceMotion(group: Self.group, offset: PerpsStoryMarketChart.buttonsTop))
        for (isLong, invitation) in [(true, 4.40), (false, 4.55)] {
            let size = PerpsStoryTradeButton.size
            let slot = UIView(frame: CGRect(x: mirroredX(isLong ? 0 : size.width + 12, width: size.width, in: PERPS_STORY_CONTENT_WIDTH),
                                            y: 0, width: size.width, height: size.height))
            slot.layer.addStoryOpacity([(Self.appearance, 0, .spring), (Self.appearance + 0.5, 1, .linear)])
            slot.layer.addStoryTransform([(Self.appearance, PerpsStoryMotion.move(0, 12, scale: 0.94), .spring),
                                          (Self.appearance + 0.5, CATransform3DIdentity, .linear)])
            let button = PerpsStoryTradeButton(isLong: isLong, isRTL: isRTL)
            button.layer.addStoryTransform([(invitation, CATransform3DIdentity, .easeOut),
                                            (invitation + 0.3, PerpsStoryMotion.scale(1.05), .easeOut),
                                            (invitation + 0.6, CATransform3DIdentity, .linear)])
            slot.addSubview(button)
            row.addSubview(slot)
        }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    override func render(at time: TimeInterval) {
        card.priceLabel.setStoryText(PerpsStoryFormat.price(prices.value(at: time)))
    }
}

/// Page 2, Long: the Long button is pressed and turns into the P&L pill over the card's bottom edge, while the price
/// rises and the position earns. Page 3, Short: the card stands as Long's ends its morph, with the Short pill on it, and
/// the price falls a second sooner than Long's rises. Short takes over from Long without playing it back: Long's rise
/// fades, the price and the amount give way to Short's, and the pill turns from Long to Short where it stands.
final class PerpsStoryDirectionScene: PerpsStorySceneView {
    private static let longGroup = PerpsStoryGroup(height: PerpsStoryMarketChart.buttonsTop + PerpsStoryTradeButton.size.height, steps: [
        .init(time: 1.2, height: PerpsStoryChartCard.size.height + 22, ease: .spring, duration: 0.6),
    ])
    /// Short's group is as tall as Long's once the pill rests on the card, so nothing moves between them
    private static let shortGroup = PerpsStoryGroup(height: PerpsStoryChartCard.size.height + 22)
    /// Over Short's hand-off from Long, Long's rise fades out, and the pill takes Short's look
    private static let riseFade = PerpsStoryTrack([(0, 1, .shared), (0.2, 0, .linear)])
    private static let lookChange = (start: 0.1, end: PERPS_STORY_HAND_OFF)
    /// The history dims as the line goes on from the entry, and the tip waiting at now gives way to the entry disc
    private static let historyOpacity = PerpsStoryTrack([(1.35, 1, .easeOut), (1.85, 0.4, .linear)])
    private static let entry: TimeInterval = 1.35
    private static let entryDisc: TimeInterval = 1.6
    private let isLong: Bool
    private let card: PerpsStoryChartCard
    override var chartCard: PerpsStoryChartCard? { card }
    /// The trade pill rests on the card's edge from over the page, and goes along with it
    override var morphCardCompanions: [StoryPartCompanion] {
        super.morphCardCompanions + [StoryPartCompanion(pill.layer, visibility: .withPartsContent)]
    }
    private let prices: PerpsStoryTicks<Double>
    private let pill: PerpsStoryTradePill
    /// Long keeps the intro's dashed paths for a moment when it takes over from the intro
    private let projections: CALayer?
    /// What Short shows of Long's last frame as it takes over: the rise with its end dot, the entry disc and the price
    private let longEnd: (rise: [CALayer], disc: CALayer, price: UILabel)?
    private var isFromLong = false

    init(isLong: Bool) {
        let isRTL = PerpsStorySceneView.isLayoutRTL
        self.isLong = isLong
        let series = isLong ? PerpsStorySeries.rise : PerpsStorySeries.fall
        let group = isLong ? Self.longGroup : Self.shortGroup
        // Long's line draws after its press and morph; Short's starts as soon as its page has settled
        let drawStart: TimeInterval = isLong ? 2.2 : 1.2
        let drawEnd = drawStart + 2.6
        let card = PerpsStoryChartCard(plotHeight: PerpsStoryMarketChart.plotHeight, isRTL: isRTL)
        self.card = card
        prices = PerpsStoryTicks(series: series.count, from: drawStart, to: drawEnd, every: 3) { series[$0] }
        let size = PerpsStoryTradeButton.size
        let buttonX = PERPS_STORY_CONTENT_X + (isRTL ? PERPS_STORY_CONTENT_WIDTH - size.width : 0)
        pill = PerpsStoryTradePill(isLong: isLong, startsAsPill: !isLong, group: group, buttonCenterX: buttonX + size.width / 2,
                                   isRTL: isRTL, profits: PerpsStoryTicks(series: series.count, from: drawStart, to: drawEnd, every: 3) {
                                       $0 == 0 ? 0 : PerpsStorySeries.profit(at: series[$0], isLong: isLong)
                                   })
        let market = PerpsStoryMarketChart()
        let color = isLong ? PerpsStoryColor.green : PerpsStoryColor.red
        // The entry's caption stands in one place on both pages, above its line at the trailing end
        card.addLevel(y: market.now.y, title: lang("$perps_chart_entry"), color: PerpsStoryColor.secondary,
                      appearance: isLong ? Self.entry : nil, isLeading: false, isBelow: false)
        let history = card.addLine(market.history, color: PerpsStoryColor.tint)
        history.addStoryOpacity(isLong ? Self.historyOpacity.stops.map { ($0.time, $0.value, $0.ease) } : [(0, 0.4, .linear)])
        var longRise: [CALayer] = []
        if !isLong {
            // Long's rise and its end dot, as Long's page ends, shown only while Short takes over from it: hidden by
            // their keyframes as well, which would otherwise show the dot on a Short reached by a tap
            let rise = market.continuation(PerpsStorySeries.rise)
            let end = NSValue(cgPoint: rise.points[rise.points.count - 1])
            longRise = [card.addLine(rise, color: PerpsStoryColor.green),
                        card.addTip(color: PerpsStoryColor.green, path: [PerpsStoryKeyframe(0, end)], pulses: [],
                                    visibility: [(0, 0, .linear)]).dot]
            for layer in longRise { layer.opacity = 0 }
        }
        let projections = isLong ? market.addProjections(to: card) : nil
        projections?.addStoryOpacity([(0, 0, .linear)], key: PROJECTIONS_KEY)
        self.projections = projections
        let continuation = market.continuation(series)
        card.addLine(continuation, color: color,
                     reveal: .init(start: drawStart, end: drawEnd, from: market.nowX, to: PerpsStoryChartCard.plotWidth, ease: .draw))
        let now = NSValue(cgPoint: market.now)
        if isLong {
            card.addTip(color: PerpsStoryColor.tint, path: [PerpsStoryKeyframe(0, now)], pulses: [0.6],
                        visibility: [(1.6, 1, .easeOut), (1.7, 0, .linear)])
        }
        card.addEntryDisc(at: market.now, color: color, appearance: isLong ? Self.entryDisc : nil)
        if isLong {
            longEnd = nil
        } else {
            let disc = card.addEntryDisc(at: market.now, color: PerpsStoryColor.green)
            disc.opacity = 0
            let price = makeStoryLabel(PerpsStoryFormat.price(PerpsStorySeries.rise[PerpsStorySeries.rise.count - 1]),
                                       font: card.priceLabel.font, color: PerpsStoryColor.label, frame: card.priceLabel.frame,
                                       alignment: card.priceLabel.textAlignment)
            price.alpha = 0
            card.content.addSubview(price)
            longEnd = (longRise, disc, price)
        }
        card.addTip(color: color, path: [PerpsStoryKeyframe(0, now)] + continuation.tipKeyframes(from: drawStart, to: drawEnd),
                    pulses: [drawEnd + 0.05, drawEnd + 1.4], visibility: [(drawStart, 0, .linear), (drawStart + 0.1, 1, .linear)])
        super.init(kind: isLong ? .long : .short, groupHeight: group.finalHeight)
        let motion = PerpsStorySurfaceMotion(group: group, offset: 0)
        let wrapper = place(card, x: PERPS_STORY_CONTENT_X, motion: motion)
        handOffSurface = HandOffSurface(card, in: wrapper, top: motion.top)
        if isLong {
            // The other button steps aside toward the screen edge as the pressed one leaves its row
            let otherX = PERPS_STORY_CONTENT_X + mirroredX(size.width + 12, width: size.width, in: PERPS_STORY_CONTENT_WIDTH)
            var otherMotion = PerpsStorySurfaceMotion(group: group, offset: PerpsStoryMarketChart.buttonsTop)
            otherMotion.opacity.append(PerpsStoryTrack([(1.2, 1, .easeOut), (1.45, 0, .linear)]))
            otherMotion.scale.append(PerpsStoryTrack([(1.2, 1, .easeOut), (1.45, 0.92, .linear)]))
            otherMotion.shiftX.append(PerpsStoryTrack([(1.2, 0, .easeOut), (1.45, otherX > buttonX ? 16 : -16, .linear)]))
            place(PerpsStoryTradeButton(isLong: false, isRTL: isRTL), x: otherX, motion: otherMotion)
        }
        overlay.addSubview(pill)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    override func render(at time: TimeInterval) {
        card.priceLabel.setStoryText(PerpsStoryFormat.price(prices.value(at: time)))
        if let longEnd {
            // Taking over from Long, Short's price shows as Long's gives way, and the pill and the entry disc take
            // Short's look where they stand
            let look = isFromLong ? handOffProgress(time, from: Self.lookChange.start, duration: Self.lookChange.end - Self.lookChange.start) : 1
            pill.lookFraction = look
            longEnd.disc.opacity = Float(1 - look)
            let crossfade = PerpsStoryTradePill.crossfade(at: isFromLong ? time : PERPS_STORY_DURATION)
            longEnd.price.alpha = crossfade.old
            card.priceLabel.alpha = crossfade.new
        }
        pill.render(at: time)
    }

    override func prepareHandOff(from previous: PerpsStorySceneView) {
        pill.hasEntrance = false
        if let projections {
            // The intro ends on this page's first frame but for its dashed paths, which fade
            projections.addStoryOpacity([(0, 1, .shared), (PERPS_STORY_HAND_OFF_LEAVE, 0, .linear)], key: PROJECTIONS_KEY)
        } else if let previous = previous as? PerpsStoryDirectionScene, let longEnd {
            // Short draws what it keeps of Long's last frame: the rise fades as it is, with no rewind
            isFromLong = true
            pill.previousProfit = previous.pill.pose(at: PERPS_STORY_DURATION).profit
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            for layer in longEnd.rise {
                layer.removeStoryAnimations(of: "opacity")
                layer.opacity = 1
                layer.addStoryOpacity(Self.riseFade.stops.map { ($0.time, $0.value, $0.ease) })
            }
            CATransaction.commit()
        }
        previous.stage.isHidden = true
        previous.overlay.isHidden = true
    }

    /// As the leverage page takes over: the P&L pill fades and shrinks
    func fadePill(_ progress: CGFloat) {
        pill.alpha = 1 - progress
        pill.transform = CGAffineTransform(scaleX: 1 - 0.1 * progress, y: 1 - 0.1 * progress)
    }
}

/// The pressed button becoming the P&L pill: it travels from its slot to the card's bottom edge as it turns straight
/// into the pill with its amount, its color gives way to Liquid Glass, its title darkens as the amount shows and its
/// glyph shrinks onto a direction disc; then the pill keeps hugging the amount as it grows. A pill that starts as a pill
/// can also take the look of the other direction's, from which it then turns into its own.
final class PerpsStoryTradePill: UIView {
    private static let tap: TimeInterval = 1.0
    private static let morphStart: TimeInterval = 1.2
    /// The press and the morph have ended: the pill rests on the card
    static let morphEnd: TimeInterval = 1.8
    private static let pillHeight: CGFloat = 44
    private static let leadingPadding: CGFloat = 12
    private static let trailingPadding: CGFloat = 16
    private static let amountFont = PerpsStoryFont.figures(.callout)
    /// The title as the app's position badge sets it, once the button has turned into the pill
    private static let titleFont = PerpsStoryFont.text(.subheadlineEmphasized)
    /// The widest amount of each length that Long's or Short's pill shows. The pill hugs it, so it holds still while the
    /// figures count, and the two pills stand equally wide as one takes over from the other.
    private static let amountWidths: [Int: CGFloat] = {
        let amounts = [true, false].flatMap { (isLong: Bool) -> [Double] in
            let series = isLong ? PerpsStorySeries.rise : PerpsStorySeries.fall
            return series.indices.map { $0 == 0 ? 0 : PerpsStorySeries.profit(at: series[$0], isLong: isLong) }
        }
        return amounts.reduce(into: [Int: CGFloat]()) { widths, amount in
            let text = PerpsStoryFormat.money(amount)
            widths[text.count] = max(widths[text.count] ?? 0, PerpsStoryFont.width(of: text, font: amountFont))
        }
    }()

    /// Whether the pill springs in with its page, rather than standing where the previous page left the button
    var hasEntrance = true
    /// The amount of the pill this one takes over from, which gives way to this pill's own as the pill's width follows
    var previousProfit: Double?
    /// How far the pill has its own look rather than the other direction's, from 0 to 1
    var lookFraction: CGFloat = 1
    private let isLong: Bool
    private let startsAsPill: Bool
    private let isRTL: Bool
    private let top: PerpsStoryTrack
    private let buttonCenterX: CGFloat
    private let profits: PerpsStoryTicks<Double>
    /// The title's width on the button and on the pill
    private let titleWidths: (light: CGFloat, dark: CGFloat)
    /// The other direction's disc, glyph and title, and the title's width, for a pill that can take its look
    private let otherLook: (disc: CAGradientLayer, glyph: UIImageView, title: UILabel, titleWidth: CGFloat)?
    /// When the amount first shows more characters, and the width it needs then
    private let widenings: [(time: TimeInterval, width: CGFloat)]
    private let shadowLayer = CALayer()
    private let glass: UIVisualEffectView?
    private let surface = UIView()
    private let fill = UIView()
    private let fillEdge = CAGradientLayer()
    private let flash = UIView()
    private let disc = UIView()
    private let glyph: UIImageView
    private let lightTitle: UILabel
    private let darkTitle: UILabel
    private let amountClip = UIView()
    private let amountLabel: UILabel
    private let previousAmountLabel: UILabel

    init(isLong: Bool, startsAsPill: Bool = false, group: PerpsStoryGroup, buttonCenterX: CGFloat, isRTL: Bool,
         profits: PerpsStoryTicks<Double>) {
        self.isLong = isLong
        self.startsAsPill = startsAsPill
        self.isRTL = isRTL
        self.buttonCenterX = buttonCenterX
        self.profits = profits
        top = group.top(offset: 0)
        let title = lang(isLong ? "Long" : "Short")
        titleWidths = (PerpsStoryFont.width(of: title, font: WButton.capsuleFont), PerpsStoryFont.width(of: title, font: Self.titleFont))
        var widenings: [(time: TimeInterval, width: CGFloat)] = []
        var characters = PerpsStoryFormat.money(profits.values[0]).count
        for (value, time) in zip(profits.values, profits.times).dropFirst() {
            let count = PerpsStoryFormat.money(value).count
            if count != characters, let width = Self.amountWidths[count] {
                widenings.append((time: time, width: width))
            }
            characters = count
        }
        self.widenings = widenings
        glyph = Self.makeGlyph(isLong: isLong)
        lightTitle = makeStoryLabel(title, font: WButton.capsuleFont, color: .white, frame: .zero, alignment: .center)
        darkTitle = makeStoryLabel(title, font: Self.titleFont, color: PerpsStoryColor.label, frame: .zero, alignment: .center)
        if startsAsPill {
            let otherTitle = lang(isLong ? "Short" : "Long")
            otherLook = (Self.makeDiscGradient(isLong: !isLong), Self.makeGlyph(isLong: !isLong),
                         makeStoryLabel(otherTitle, font: Self.titleFont, color: PerpsStoryColor.label, frame: .zero, alignment: .center),
                         PerpsStoryFont.width(of: otherTitle, font: Self.titleFont))
        } else {
            otherLook = nil
        }
        amountLabel = makeStoryLabel("", font: Self.amountFont, color: PerpsStoryColor.secondary, frame: .zero,
                                     alignment: isRTL ? .right : .left)
        previousAmountLabel = makeStoryLabel("", font: Self.amountFont, color: PerpsStoryColor.secondary, frame: .zero,
                                             alignment: isRTL ? .right : .left)
        previousAmountLabel.alpha = 0
        if #available(iOS 26, iOSApplicationExtension 26, *), IOS_26_MODE_ENABLED {
            let effect = UIGlassEffect(style: .regular)
            effect.tintColor = PerpsStoryColor.glass
            let glass = UIVisualEffectView(effect: effect)
            glass.cornerConfiguration = .capsule()
            self.glass = glass
        } else {
            glass = nil
        }
        super.init(frame: .zero)
        layer.addSublayer(shadowLayer)
        if let glass {
            addSubview(glass)
        } else {
            surface.layer.cornerCurve = .continuous
            surface.layer.borderWidth = 0.75
            surface.layer.borderColor = UIColor.white.withAlphaComponent(0.6).cgColor
            addSubview(surface)
        }
        fill.backgroundColor = isLong ? PerpsStoryColor.green : PerpsStoryColor.red
        fill.layer.cornerCurve = .continuous
        fill.layer.borderWidth = 0.5
        fill.layer.borderColor = UIColor.white.withAlphaComponent(0.18).cgColor
        fillEdge.colors = [UIColor.white.withAlphaComponent(0.5).cgColor, UIColor.white.withAlphaComponent(0).cgColor]
        fillEdge.cornerCurve = .continuous
        fillEdge.masksToBounds = true
        fill.layer.addSublayer(fillEdge)
        flash.backgroundColor = .white
        flash.layer.cornerCurve = .continuous
        let gradient = Self.makeDiscGradient(isLong: isLong)
        disc.bounds = gradient.frame
        disc.layer.addSublayer(gradient)
        amountClip.clipsToBounds = true
        amountClip.addSubview(previousAmountLabel)
        amountClip.addSubview(amountLabel)
        for view in [fill, flash, disc, glyph, lightTitle, darkTitle, amountClip] { addSubview(view) }
        if let otherLook {
            disc.layer.addSublayer(otherLook.disc)
            insertSubview(otherLook.glyph, aboveSubview: glyph)
            insertSubview(otherLook.title, aboveSubview: darkTitle)
        }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    /// The direction disc, in the vertical gradient of the app's activity icons
    private static func makeDiscGradient(isLong: Bool) -> CAGradientLayer {
        let gradient = CAGradientLayer()
        gradient.frame = CGRect(x: 0, y: 0, width: 20, height: 20)
        gradient.colors = PerpsStoryColor.disc(isLong: isLong)
        gradient.cornerRadius = 10
        return gradient
    }

    private static func makeGlyph(isLong: Bool) -> UIImageView {
        let glyph = UIImageView(image: .airBundle(isLong ? "PerpsLong" : "PerpsShort").withRenderingMode(.alwaysTemplate))
        glyph.tintColor = .white
        glyph.bounds = CGRect(x: 0, y: 0, width: 24, height: 24)
        return glyph
    }

    /// The width of the title the pill shows: the button's title gives way to the pill's as it darkens, and the other
    /// direction's to this pill's own as it takes its own look
    private func shownTitleWidth(_ pose: Pose) -> CGFloat {
        let own = titleWidths.light + (titleWidths.dark - titleWidths.light) * pose.darkTitle
        guard let otherLook else { return own }
        return otherLook.titleWidth + (own - otherLook.titleWidth) * lookFraction
    }

    /// Over a hand-off between pages, the old value fades out over 0.12 s as the new one fades in from 0.08 s to 0.25 s
    static func crossfade(at time: TimeInterval) -> (old: CGFloat, new: CGFloat) {
        let old = 1 - PerpsStoryEase.shared(min(1, max(0, time / 0.12)))
        let new = PerpsStoryEase.shared(min(1, max(0, (time - 0.08) / 0.17)))
        return (CGFloat(old), CGFloat(new))
    }

    /// The pill at one moment: how far the button has turned into the pill and widened for the amount, and the state of
    /// each of its parts
    struct Pose {
        var morph: CGFloat
        var widening: CGFloat
        var glassiness: CGFloat
        var amountWidth: CGFloat
        var top: CGFloat
        var scale: CGFloat
        var rise: CGFloat
        var opacity: CGFloat
        var fill: CGFloat
        var flash: CGFloat
        var disc: CGFloat
        var glyph: CGFloat
        var lightTitle: CGFloat
        var darkTitle: CGFloat
        var amount: CGFloat
        var previousAmount: CGFloat
        var profit: Double
    }

    func render(at time: TimeInterval) {
        render(pose(at: time))
    }

    /// The pill at `time`. Its morph from the pressed button ends with the pill and its amount: the width goes straight
    /// to the width with the amount, and the amount shows as the title darkens. A pill that starts as a pill holds the
    /// morph's end from the start.
    func pose(at time: TimeInterval) -> Pose {
        let rest = startsAsPill ? max(time, Self.morphEnd) : time
        let morph = CGFloat(progress(rest, from: Self.morphStart, to: Self.morphEnd, ease: .spring))
        let entrance = hasEntrance ? time : PERPS_STORY_DURATION
        let darkTitle = PerpsStoryTrack([(1.35, 0, .easeOut), (1.65, 1, .linear)]).value(at: rest)
        let crossfade = Self.crossfade(at: previousProfit == nil ? PERPS_STORY_DURATION : time)
        return Pose(morph: morph, widening: morph,
                    glassiness: CGFloat(progress(rest, from: Self.morphStart, to: Self.morphEnd, ease: .easeOut)),
                    amountWidth: amountWidth(at: time, widening: morph), top: CGFloat(top.value(at: time)),
                    scale: CGFloat(PerpsStoryGroup.entranceScale.value(at: entrance) * PerpsStoryMotion.press(at: Self.tap).value(at: rest)),
                    rise: CGFloat(PerpsStoryGroup.entranceRise.value(at: entrance)),
                    opacity: CGFloat(PerpsStoryGroup.entranceOpacity.value(at: entrance)),
                    fill: CGFloat(PerpsStoryTrack([(Self.morphStart, 1, .easeOut), (1.65, 0, .linear)]).value(at: rest)),
                    flash: CGFloat(PerpsStoryTrack([(Self.tap, 0, .easeOut), (1.12, 0.12, .linear), (1.36, 0.12, .easeOut),
                                                    (1.6, 0, .linear)]).value(at: rest)),
                    disc: CGFloat(PerpsStoryTrack([(1.3, 0, .spring), (Self.morphEnd, 1, .linear)]).value(at: rest)),
                    glyph: CGFloat(PerpsStoryTrack([(Self.morphStart, 1, .spring), (Self.morphEnd, 14.0 / 24, .linear)]).value(at: rest)),
                    lightTitle: CGFloat(PerpsStoryTrack([(1.25, 1, .easeOut), (1.55, 0, .linear)]).value(at: rest)),
                    darkTitle: CGFloat(darkTitle), amount: CGFloat(darkTitle) * crossfade.new, previousAmount: crossfade.old,
                    profit: profits.value(at: time))
    }

    private func render(_ pose: Pose) {
        let buttonWidth = PerpsStoryTradeButton.size.width
        let compactWidth = Self.leadingPadding + 20 + 8 + shownTitleWidth(pose) + Self.trailingPadding
        let width = buttonWidth + (compactWidth - buttonWidth) * pose.morph + 8 * pose.widening + pose.amountWidth
        let height = 52 + (Self.pillHeight - 52) * pose.morph
        let buttonCenterY = PerpsStoryMarketChart.buttonsTop + 26
        let pillCenterY = PerpsStoryChartCard.size.height
        let centerX = buttonCenterX + (PERPS_STORY_WIDTH / 2 - buttonCenterX) * pose.morph
        let centerY = pose.top + buttonCenterY + (pillCenterY - buttonCenterY) * pose.morph
        transform = .identity
        bounds = CGRect(x: 0, y: 0, width: width, height: height)
        center = CGPoint(x: centerX, y: centerY + pose.rise)
        transform = CGAffineTransform(scaleX: pose.scale, y: pose.scale)
        alpha = min(1, max(0, pose.opacity))
        renderSurface(pose)
        renderContent(pose)
    }

    private func renderSurface(_ pose: Pose) {
        let radius = bounds.height / 2
        let glassiness = pose.glassiness
        // The button's colored glow turns into the pill's neutral shadow
        let inset = 10 - 4 * glassiness
        shadowLayer.frame = bounds
        shadowLayer.shadowPath = UIBezierPath(roundedRect: bounds.insetBy(dx: inset, dy: inset), cornerRadius: max(0, radius - inset)).cgPath
        let glow = isLong ? PerpsStoryColor.green : PerpsStoryColor.red
        let glowOpacity: CGFloat = isLong ? 0.55 : 0.5
        shadowLayer.shadowColor = glow.blended(with: .black, fraction: glassiness).cgColor
        shadowLayer.shadowOpacity = Float(glowOpacity + (0.28 - glowOpacity) * glassiness)
        shadowLayer.shadowRadius = (18 + 4 * glassiness) / 2
        shadowLayer.shadowOffset = CGSize(width: 0, height: 8)
        if let glass {
            glass.frame = bounds
            glass.isHidden = glassiness <= 0
        } else {
            surface.frame = bounds
            surface.layer.cornerRadius = radius
            surface.backgroundColor = UIColor.white.withAlphaComponent(0.86 * glassiness)
        }
        for view in [fill, flash] {
            view.frame = bounds
            view.layer.cornerRadius = radius
        }
        fillEdge.frame = bounds
        fillEdge.cornerRadius = radius
        fillEdge.locations = [0, NSNumber(value: Double(1.5 / max(1, bounds.height)))]
        fill.alpha = pose.fill
        flash.alpha = pose.flash
    }

    private func renderContent(_ pose: Pose) {
        let width = bounds.width, height = bounds.height
        let morph = pose.morph, widening = pose.widening
        let titleWidth = shownTitleWidth(pose)
        let leading = Self.leadingPadding * morph, trailing = Self.trailingPadding * morph
        let iconWidth = 24 - 4 * morph, iconGap = 4 + 4 * morph
        let amountBox = pose.amountWidth + 10 * widening
        let rowWidth = iconWidth + iconGap + titleWidth + 8 * widening + amountBox - 10 * widening
        let rowX = leading + (width - leading - trailing - rowWidth) / 2
        let titleX = rowX + iconWidth + iconGap
        let amountX = titleX + titleWidth + 8 * widening
        let mirror = { (x: CGFloat, w: CGFloat) in self.isRTL ? width - x - w : x }
        let iconCenter = CGPoint(x: mirror(rowX, iconWidth) + iconWidth / 2, y: height / 2)
        disc.center = iconCenter
        let discScale = max(0.001, pose.disc)
        disc.transform = CGAffineTransform(scaleX: discScale, y: discScale)
        glyph.center = iconCenter
        glyph.transform = CGAffineTransform(scaleX: pose.glyph, y: pose.glyph)
        // Each title stands at its own width, centered where the title goes, so the wider one never clips
        let titleCenter = mirror(titleX, titleWidth) + titleWidth / 2
        for (title, ownWidth) in [(lightTitle, titleWidths.light), (darkTitle, titleWidths.dark)] {
            title.frame = CGRect(x: titleCenter - ownWidth / 2, y: 0, width: ownWidth, height: height)
        }
        lightTitle.alpha = pose.lightTitle
        darkTitle.alpha = pose.darkTitle * lookFraction
        glyph.alpha = otherLook == nil ? 1 : lookFraction
        if let otherLook {
            // The other direction's disc, arrow and title cross-fade into this pill's own
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            otherLook.disc.opacity = Float(1 - lookFraction)
            CATransaction.commit()
            otherLook.glyph.center = iconCenter
            otherLook.glyph.transform = glyph.transform
            otherLook.glyph.alpha = 1 - lookFraction
            otherLook.title.frame = CGRect(x: titleCenter - otherLook.titleWidth / 2, y: 0, width: otherLook.titleWidth, height: height)
            otherLook.title.alpha = pose.darkTitle * (1 - lookFraction)
        }
        amountClip.frame = CGRect(x: mirror(amountX, amountBox), y: (height - 22) / 2, width: max(0, amountBox), height: 22)
        let shift = 6 * (1 - pose.amount)
        let labelWidth: CGFloat = 65
        amountLabel.frame = CGRect(x: isRTL ? amountBox - labelWidth + shift : -shift, y: 0, width: labelWidth, height: 22)
        amountLabel.alpha = pose.amount
        amountLabel.setStoryText(PerpsStoryFormat.money(pose.profit))
        amountLabel.textColor = pose.profit >= 0.005 ? PerpsStoryColor.green : PerpsStoryColor.secondary
        if let previousProfit {
            previousAmountLabel.frame = CGRect(x: isRTL ? amountBox - labelWidth : 0, y: 0, width: labelWidth, height: 22)
            previousAmountLabel.alpha = pose.previousAmount
            previousAmountLabel.setStoryText(PerpsStoryFormat.money(previousProfit))
            previousAmountLabel.textColor = previousProfit >= 0.005 ? PerpsStoryColor.green : PerpsStoryColor.secondary
        }
    }

    /// The pill hugs the amount, and widens over the 0.15 s before an amount with more characters shows. Taking over
    /// from another pill, it goes from that pill's amount's width to its own as the amounts cross-fade.
    private func amountWidth(at time: TimeInterval, widening: CGFloat) -> CGFloat {
        var first = Self.amountWidths[PerpsStoryFormat.money(profits.values[0]).count] ?? 0
        if let previousProfit, let previousWidth = Self.amountWidths[PerpsStoryFormat.money(previousProfit).count] {
            first = previousWidth + (first - previousWidth) * CGFloat(PerpsStoryEase.shared(min(1, max(0, time / 0.25))))
        }
        var width = first * widening
        var previous = first
        for step in widenings {
            let start = step.time - 0.15
            guard time > start else { continue }
            width += (step.width - previous) * CGFloat(PerpsStoryEase.shared(min(1, (time - start) / 0.15)))
            previous = step.width
        }
        return width
    }

    private func progress(_ time: TimeInterval, from start: TimeInterval, to end: TimeInterval, ease: PerpsStoryEase) -> Double {
        time <= start ? 0 : time >= end ? 1 : ease((time - start) / (end - start))
    }
}

private extension UIColor {
    func blended(with other: UIColor, fraction: CGFloat) -> UIColor {
        var (r1, g1, b1, a1): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        var (r2, g2, b2, a2): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        getRed(&r1, green: &g1, blue: &b1, alpha: &a1)
        other.getRed(&r2, green: &g2, blue: &b2, alpha: &a2)
        return UIColor(red: r1 + (r2 - r1) * fraction, green: g1 + (g2 - g1) * fraction, blue: b1 + (b2 - b1) * fraction,
                       alpha: a1 + (a2 - a1) * fraction)
    }
}
