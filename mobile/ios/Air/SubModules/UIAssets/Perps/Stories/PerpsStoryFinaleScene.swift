import SwiftNavigation
import UIComponents
import UIKit
import WalletContext
import WalletCore

private let TILE_GAP: CGFloat = 12
private let TILE_SIZE = (PERPS_STORY_CONTENT_WIDTH - 2 * TILE_GAP) / 3
private let DIVIDER_HEIGHT: CGFloat = 22
private let DIVIDER_LINE_WIDTH: CGFloat = 64.66
/// The page's beats start this much later than the boards', to leave a moment after the hand-off from the previous page
private let BEATS: TimeInterval = 0.6

/// Page 7: the `Futures Market` divider on the background and a 3 × 2 grid of glass tiles that pop in one by one, above
/// the copy and the `View Markets` button. The tiles show their markets' change today, and a tapped one opens its market.
final class PerpsStoryFinaleScene: PerpsStorySceneView {
    /// The tiles' markets by the tickers the catalogue lists them under, the first one listed: Gram trades as GRAM on a
    /// builder's book, and as TON where the catalogue still lists that. Token names are the same in every language.
    private static let markets: [(symbols: [String], logo: UIImage?, name: String)] = [
        (["BTC"], ApiChain.bitcoin.image, "Bitcoin"),
        (["ETH"], ApiChain.ethereum.image, "Ethereum"),
        (["SOL"], ApiChain.solana.image, "Solana"),
        (["GRAM", "TON"], .airBundleOptional("PerpsStoryGram"), "Gram"),
        (["HYPE"], ApiChain.hyperliquid.image, "Hyperliquid"),
        (["BNB"], ApiChain.bnb.image, "BNB"),
    ]
    private let store: PerpsStore?
    private let onSelectMarket: (String) -> Void
    private var tiles: [Tile] = []
    private var observation: ObserveToken?

    @MainActor private final class Tile {
        let symbols: [String]
        let wrapper: UIView
        let change: UILabel
        let area: PerpsStoryTouchArea
        var assetId: String?
        var press: PerpsStoryFrameAnimation?

        init(symbols: [String], wrapper: UIView, change: UILabel, area: PerpsStoryTouchArea) {
            self.symbols = symbols
            self.wrapper = wrapper
            self.change = change
            self.area = area
        }
    }

    init(store: PerpsStore?, onSelectMarket: @escaping (String) -> Void) {
        self.store = store
        self.onSelectMarket = onSelectMarket
        let group = PerpsStoryGroup(height: DIVIDER_HEIGHT + TILE_GAP + 2 * TILE_SIZE + TILE_GAP)
        super.init(kind: .finale, groupHeight: group.finalHeight)
        // The divider and the tiles have entrances of their own, which follow the hand-off as well
        var dividerMotion = PerpsStorySurfaceMotion(group: group, offset: 0)
        dividerMotion.hasEntrance = false
        dividerMotion.opacity = [PerpsStoryTrack([(BEATS + 0.20, 0, .shared), (BEATS + 0.45, 1, .linear)])]
        place(makeDivider(), x: PERPS_STORY_CONTENT_X, motion: dividerMotion)
        for (index, market) in Self.markets.enumerated() {
            let row = CGFloat(index / 3), column = CGFloat(index % 3)
            let appearance = BEATS + 0.35 + 0.06 * Double(index)
            var motion = PerpsStorySurfaceMotion(group: group, offset: DIVIDER_HEIGHT + TILE_GAP + row * (TILE_SIZE + TILE_GAP))
            motion.hasEntrance = false
            motion.opacity = [PerpsStoryTrack([(appearance, 0, .shared), (appearance + 0.3, 1, .linear)])]
            motion.scale = [PerpsStoryTrack([(appearance, 0.9, .shared), (appearance + 0.3, 1, .linear)])]
            let x = mirroredX(column * (TILE_SIZE + TILE_GAP), width: TILE_SIZE, in: PERPS_STORY_CONTENT_WIDTH)
            let (view, change) = makeTile(logo: market.logo, name: market.name)
            let area = PerpsStoryTouchArea(frame: view.bounds)
            area.accessibilityIdentifier = "perps_story_market_" + market.symbols[0]
            // VoiceOver reads a tile as a button with its market's name and change today
            area.isAccessibilityElement = true
            area.accessibilityLabel = market.name
            area.accessibilityTraits = [.button, .notEnabled]
            view.addSubview(area)
            let tile = Tile(symbols: market.symbols, wrapper: place(view, x: PERPS_STORY_CONTENT_X + x, motion: motion), change: change, area: area)
            area.addAction(UIAction { [weak self, weak tile] _ in if let tile { self?.press(tile, isPressed: true) } }, for: .touchDown)
            area.addAction(UIAction { [weak self, weak tile] _ in if let tile { self?.press(tile, isPressed: false) } },
                           for: [.touchUpOutside, .touchCancel, .touchDragExit])
            area.addAction(UIAction { [weak self, weak tile] _ in if let tile { self?.select(tile) } }, for: .touchUpInside)
            addTouchArea(area)
            tiles.append(tile)
        }
        if let store {
            observation = observe { [weak self] in self?.showMarkets(of: store) }
        } else {
            for tile in tiles { tile.area.isUserInteractionEnabled = false }
        }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    /// The grid of tiles turns into the banner's Bitcoin card as the stories close into the banner, all six together:
    /// it goes by the first tile, which the others go along with. While the page takes over from Funding, the funding
    /// card shows as it fades out, long before any tile, and is the card that turns into the banner's.
    override var morphCard: UIView? { leavingCard ?? tiles.first.flatMap(\.wrapper.subviews.first) }

    override var morphCardShown: CGRect? {
        guard leavingCard == nil, let first = morphCard else { return nil }
        let surfaces = tiles.compactMap(\.wrapper.subviews.first)
        // As the screen shows them: each tile comes in on its own beat, so while they do, the first one is larger than
        // the next, and the grid measured at rest isn't the one on the screen
        guard let scene = layer.presentation(), let firstShown = first.layer.presentation() else {
            return surfaces.reduce(CGRect.null) { $0.union($1.convert($1.bounds, to: first)) }
        }
        let grid = surfaces.reduce(CGRect.null) { grid, surface in
            let shown = surface.layer.presentation() ?? surface.layer
            return grid.union(shown.convert(shown.bounds, to: scene))
        }
        return firstShown.convert(grid, from: scene)
    }

    override var morphCardCompanions: [StoryPartCompanion] {
        guard leavingCard == nil else { return super.morphCardCompanions }
        return super.morphCardCompanions + tiles.dropFirst().compactMap(\.wrapper.subviews.first).map {
            StoryPartCompanion($0.layer, visibility: .withPart)
        }
    }

    /// The previous page's card while it still fades out as this page takes over
    private var leavingCard: UIView? {
        guard time < PERPS_STORY_HAND_OFF_LEAVE else { return nil }
        return previous?.handOffSurface?.surface
    }

    /// The funding card fades out as it shrinks, before the finale's own entrance
    override func renderHandOff(at time: TimeInterval, from previous: PerpsStorySceneView) {
        let progress = handOffProgress(time, duration: PERPS_STORY_HAND_OFF_LEAVE, ease: .shared)
        previous.fadeSurface(alpha: 1 - progress, scale: 1 - 0.04 * progress)
    }

    /// The divider of the Futures screen, light on the story background: the title between two hairlines
    private func makeDivider() -> UIView {
        let divider = UIView(frame: CGRect(x: 0, y: 0, width: PERPS_STORY_CONTENT_WIDTH, height: DIVIDER_HEIGHT))
        let font = PerpsStoryFont.text(.body)
        let title = lang("Futures Market")
        let titleWidth = min(PerpsStoryFont.width(of: title, font: font), PERPS_STORY_CONTENT_WIDTH - 2 * (DIVIDER_LINE_WIDTH + 12))
        let start = (PERPS_STORY_CONTENT_WIDTH - titleWidth) / 2 - 12 - DIVIDER_LINE_WIDTH
        for x in [start, start + DIVIDER_LINE_WIDTH + 12 + titleWidth + 12] {
            let line = CAShapeLayer()
            let path = CGMutablePath()
            path.move(to: CGPoint(x: x + 0.33, y: 12))
            path.addLine(to: CGPoint(x: x + DIVIDER_LINE_WIDTH - 0.33, y: 12))
            line.path = path
            line.strokeColor = UIColor.white.withAlphaComponent(0.36).cgColor
            line.lineWidth = 0.66
            line.lineCap = .round
            divider.layer.addSublayer(line)
        }
        let label = makeStoryLabel(title, font: font, color: .white.withAlphaComponent(0.72),
                                   frame: CGRect(x: start + DIVIDER_LINE_WIDTH + 12, y: 0, width: titleWidth, height: DIVIDER_HEIGHT),
                                   alignment: .center)
        label.adjustsFontSizeToFitWidth = true
        label.minimumScaleFactor = 0.8
        divider.addSubview(label)
        return divider
    }

    /// The day's change of every tile's market, colored as the app's market rows color it. A tile whose market has no
    /// data yet shows none and can't be tapped.
    private func showMarkets(of store: PerpsStore) {
        for tile in tiles {
            let asset = store.market?.assets.market(listedAs: tile.symbols).map(store.withLiveContext)
            guard let asset, let percent = asset.context.percentChange24h else {
                tile.assetId = nil
                tile.change.setStoryText("")
                tile.area.isUserInteractionEnabled = false
                tile.area.accessibilityValue = nil
                tile.area.accessibilityTraits = [.button, .notEnabled]
                continue
            }
            let change = PerpsValue.percentChange(percent)
            tile.assetId = asset.id
            tile.change.setStoryText(change.text)
            tile.change.textColor = PerpsStoryColor.resolved(change.tone.marketColor)
            tile.area.isUserInteractionEnabled = true
            tile.area.accessibilityValue = change.text
            tile.area.accessibilityTraits = .button
        }
    }

    private func select(_ tile: Tile) {
        press(tile, isPressed: false)
        guard let assetId = tile.assetId else { return }
        onSelectMarket(assetId)
    }

    /// The tile gives under the finger and comes back, as the app's cards do
    private func press(_ tile: Tile, isPressed: Bool) {
        tile.press?.cancel()
        let start = tile.wrapper.transform.a
        let target: CGFloat = isPressed && tile.assetId != nil ? 0.95 : 1
        tile.press = PerpsStoryFrameAnimation(duration: isPressed ? 0.12 : 0.3, ease: isPressed ? .easeOut : .spring) { [weak tile] progress in
            let scale = start + (target - start) * progress
            tile?.wrapper.transform = CGAffineTransform(scaleX: scale, y: scale)
        }
    }

    /// A plain white glass tile: the token's logo, its name and the label of its change today
    private func makeTile(logo: UIImage?, name: String) -> (UIView, UILabel) {
        let tile = PerpsStoryGlassSurface(size: CGSize(width: TILE_SIZE, height: TILE_SIZE), style: .tile)
        let top = (TILE_SIZE - 40 - 6 - 18 - 18) / 2
        let image = UIImageView(image: logo)
        image.frame = CGRect(x: (TILE_SIZE - 40) / 2, y: top, width: 40, height: 40)
        image.contentMode = .scaleAspectFit
        tile.content.addSubview(image)
        tile.content.addSubview(makeStoryLabel(name, font: PerpsStoryFont.text(.supportingStrong), color: PerpsStoryColor.label,
                                               frame: CGRect(x: 4, y: top + 46, width: TILE_SIZE - 8, height: 18), alignment: .center))
        let change = makeStoryLabel("", font: PerpsStoryFont.figures(.supporting), color: PerpsStoryColor.secondary,
                                    frame: CGRect(x: 4, y: top + 64, width: TILE_SIZE - 8, height: 18), alignment: .center)
        tile.content.addSubview(change)
        return (tile, change)
    }
}
