import UIComponents
import UIKit
import WalletContext

/// The page's beats start this much later than the boards', to leave a moment after the hand-off from the previous page
private let BEATS: TimeInterval = 0.15
/// The slide to the liquidation price
private let SLIDE_START: TimeInterval = BEATS + 1.0
private let SLIDE_END: TimeInterval = BEATS + 4.5
/// The ending starts just after the price touches the liquidation line
private let ENDING: TimeInterval = SLIDE_END + 0.1
/// The card slowly zooms in to this scale as the page ends
private let ZOOM: CGFloat = 1.04
/// The word is drawn for every app language; English is 346.8 pt wide and shows 344 wide
private let WORD_SCALE: CGFloat = 344 / 346.8
/// `grayscale(1) brightness(0.72)`: every channel becomes 72 % of the luminance
private let ENDING_MATRIX: [Float32] = {
    let weights = ([0.2126, 0.7152, 0.0722] as [Float32]).map { $0 * 0.72 }
    let row = weights + [0, 0]
    return row + row + row + [0, 0, 0, 1, 0]
}()

/// Page 5: a 5x Long slides to its liquidation price and the position closes, ending like the "wasted" screen of GTA:
/// the background and the card turn gray and darker, the card slowly zooms in, and `liquidated` lands over it
final class PerpsStoryLiquidationScene: PerpsStorySceneView {
    private static let plotHeight = PerpsStoryChartCard.size.height - PerpsStoryChartCard.plotTop - 14
    private let card: PerpsStoryChartCard
    private let prices = PerpsStoryTicks(series: PerpsStorySeries.liquidation.count, from: SLIDE_START, to: SLIDE_END, every: 3) {
        PerpsStorySeries.liquidation[$0]
    }
    private let ending: CALayer
    /// How strongly the ending covers the page once it has landed
    private let endingOpacity: Double
    private let word: UIImageView

    init() {
        card = PerpsStoryChartCard(plotHeight: Self.plotHeight, isRTL: PerpsStorySceneView.isLayoutRTL)
        let ending: CALayer
        let endingOpacity: Double
        if let backdrop = PrivateAPI.makeBackdropLayer(), let filter = PrivateAPI.makeColorMatrixFilter(ENDING_MATRIX) {
            backdrop.setValue(1.0, forKey: "scale")
            backdrop.filters = [filter]
            ending = backdrop
            endingOpacity = 1
        } else {
            ending = CALayer()
            ending.backgroundColor = UIColor.black.cgColor
            endingOpacity = 0.28
        }
        ending.addStoryOpacity([(ENDING, 0, .easeOut), (ENDING + 0.8, endingOpacity, .linear)])
        self.ending = ending
        self.endingOpacity = endingOpacity
        word = UIImageView(image: Self.word)
        super.init(kind: .liquidation, groupHeight: PerpsStoryChartCard.size.height)
        // The last 40 points of the history, every third one, scaled to end at the entry
        let sampled = Array(stride(from: 0, to: PerpsStorySeries.history.count, by: 3).map { PerpsStorySeries.history[$0] }.suffix(40))
        let history = sampled.map { $0 * PerpsStorySeries.entryPrice / (sampled.last ?? 1) }
        let slide = PerpsStorySeries.liquidation
        let plotWidth = PerpsStoryChartCard.plotWidth
        let nowX = plotWidth * CGFloat(history.count - 1) / CGFloat(history.count + slide.count - 2)
        let scale = PerpsStoryPriceScale(low: PerpsStorySeries.liquidationPrice - 2600, high: ((history + slide).max() ?? 0) + 600,
                                         top: 14, bottom: 10, plotHeight: Self.plotHeight)
        let now = CGPoint(x: nowX, y: scale.y(PerpsStorySeries.entryPrice))
        card.addLevel(y: now.y, title: lang("$perps_chart_entry"), color: PerpsStoryColor.secondary, isLeading: false, isBelow: false)
        card.addLevel(y: scale.y(PerpsStorySeries.liquidationPrice), title: lang("Liquidation"), color: PerpsStoryColor.red,
                      isLeading: true, isBelow: false)
        let past = card.addLine(PerpsStoryLine(prices: history, x: 0, width: nowX, scale: scale), color: PerpsStoryColor.tint, hasArea: false)
        past.opacity = 0.4
        let line = PerpsStoryLine(prices: slide, x: nowX, width: plotWidth - nowX, scale: scale)
        card.addLine(line, color: PerpsStoryColor.red, reveal: .init(start: SLIDE_START, end: SLIDE_END, from: nowX, to: plotWidth, ease: .draw))
        card.addEntryDisc(at: now, color: PerpsStoryColor.red)
        card.addTip(color: PerpsStoryColor.red, path: line.tipKeyframes(from: SLIDE_START, to: SLIDE_END), pulses: [SLIDE_END],
                    visibility: [(SLIDE_START - 0.15, 0, .linear), (SLIDE_START, 1, .linear)])
        var motion = PerpsStorySurfaceMotion(group: PerpsStoryGroup(height: PerpsStoryChartCard.size.height), offset: 0)
        motion.scale.append(PerpsStoryTrack([(ENDING, 1, .easeOut), (ENDING + 2.5, Double(ZOOM), .linear)]))
        handOffSurface = HandOffSurface(card, in: place(card, x: PERPS_STORY_CONTENT_X, motion: motion), top: motion.top, endScale: ZOOM)
        stage.layer.addSublayer(ending)

        let size = word.image?.size ?? .zero
        word.bounds = CGRect(x: 0, y: 0, width: size.width * WORD_SCALE, height: size.height * WORD_SCALE)
        word.center = CGPoint(x: PERPS_STORY_WIDTH / 2, y: 0)
        word.layer.addStoryOpacity([(ENDING + 0.45, 0, .easeOut), (ENDING + 0.95, 1, .linear)])
        word.layer.addStoryTransform([(ENDING + 0.45, PerpsStoryMotion.scale(1.3), .easeOut), (ENDING + 0.95, CATransform3DIdentity, .linear)])
        stage.addSubview(word)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    override func render(at time: TimeInterval) {
        card.priceLabel.setStoryText(PerpsStoryFormat.price(prices.value(at: time)))
    }

    /// The leverage panel's glass turns into the chart card's, the leverage control fading out of it and the chart
    /// into it
    override func prepareHandOff(from previous: PerpsStorySceneView) {
        revealSurfaceAfterHandOff()
    }

    override func renderHandOff(at time: TimeInterval, from previous: PerpsStorySceneView) {
        morphSurface(from: previous, at: time)
        previous.fadeSurfaceContent(at: time)
    }

    /// As the funding page takes over: the word fades as it grows, and the gray lifts from the page
    func fadeEnding(at time: TimeInterval) {
        let wordProgress = handOffProgress(time, duration: PERPS_STORY_HAND_OFF_FADE, ease: .shared)
        word.layer.removeStoryAnimations()
        word.alpha = 1 - wordProgress
        word.transform = CGAffineTransform(scaleX: 1 + 0.06 * wordProgress, y: 1 + 0.06 * wordProgress)
        ending.removeStoryAnimations()
        ending.opacity = Float(endingOpacity * Double(1 - handOffProgress(time)))
    }

    override func layoutScreen(_ screen: CGRect) {
        ending.setStoryFrame(screen)
    }

    /// The word in the app's language, in Pricedown outlines like the GTA screen, or Noto Black for Arabic, Persian, Thai
    /// and Chinese
    private static var word: UIImage? {
        .airBundleOptional("PerpsStoryLiquidated-" + LocalizationSupport.shared.langCode) ?? .airBundleOptional("PerpsStoryLiquidated-en")
    }
}
