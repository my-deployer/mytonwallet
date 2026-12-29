import Foundation
import simd

private let TEXT_WIDTH: Float = 340
/// The middle of the coin and how large it is as the page opens
private let COIN_HEIGHT: Float = 42
private let COIN_SCALE: Float = 0.93

/// When the coin and the title under it go up to make room for the summary, and when the summary comes
private let RISE_START: TimeInterval = 2
private let RISE_DURATION: TimeInterval = 0.8
private let SUMMARY_START: TimeInterval = 2.3
/// Between the summary and the title over it as well as between the title and the coin
private let GAP: Float = 36
/// How far under the line of the pages' large numbers the board ends, and how far over its top the coin can go
private let BOARD_END: Float = 25
private let COIN_ROOM: Float = 24

/// The light of the fireworks, and how far over the coin's middle it is
private let GLOW_SIZE: Float = 420
private let GLOW_LIFT: Float = 90

private let FIREWORKS = Fireworks(bursts: [
    .init(x: 8, y: 290, radius: 36, color: .iceSpark, heart: .mintSpark, start: 1.2),
    .init(x: -88, y: 220, radius: 118, color: .roseSpark, heart: .goldSpark, start: 1.0),
    .init(x: 108, y: 234, radius: 108, color: .goldSpark, heart: .mintSpark, start: 1.25),
    .init(x: -150, y: 154, radius: 34, color: .goldSpark, heart: .roseSpark, start: 2.3),
    .init(x: 0, y: 202, radius: 128, color: .mintSpark, heart: .iceSpark, start: 2.8),
    .init(x: 158, y: 174, radius: 40, color: .roseSpark, heart: .goldSpark, start: 3.5),
    .init(x: 110, y: 224, radius: 110, color: .iceSpark, heart: .roseSpark, start: 4.4),
    .init(x: -104, y: 238, radius: 112, color: .goldSpark, heart: .roseSpark, start: 5.2),
    .init(x: 40, y: 294, radius: 34, color: .mintSpark, heart: .iceSpark, start: 5.8),
    .init(x: 92, y: 230, radius: 114, color: .roseSpark, heart: .mintSpark, start: 6.9),
    .init(x: -150, y: 150, radius: 38, color: .iceSpark, heart: .goldSpark, start: 7.4),
    .init(x: -70, y: 224, radius: 118, color: .mintSpark, heart: .goldSpark, start: 8.1),
    .init(x: 156, y: 170, radius: 36, color: .goldSpark, heart: .roseSpark, start: 9.1),
    .init(x: 20, y: 208, radius: 124, color: .goldSpark, heart: .roseSpark, start: 9.6),
    .init(x: -96, y: 224, radius: 116, color: .roseSpark, heart: .goldSpark, start: 11),
    .init(x: 10, y: 292, radius: 36, color: .iceSpark, heart: .mintSpark, start: 11.1),
    .init(x: 106, y: 232, radius: 110, color: .goldSpark, heart: .mintSpark, start: 11.3),
], period: 12)

/// Fireworks behind a large coin with a title under it. Both go up after a moment, and the year's summary comes below.
@MainActor final class YearRecapFinaleArtwork: GlassArtwork {
    struct Layout {
        /// How large the coin over the summary is next to the title
        let coinScale: Float
        /// The most of its size the title has over the summary
        let titleScale: Float
        /// How far under the end of the board the summary can go
        let roomBelow: Float
        /// The least between the top of the screen and the coin over the summary, in points of the screen
        let roomAbove: Float
    }

    private let title: [GlassText]
    private let coin: YearRecapFinaleCoin
    private let summary: YearRecapFinaleSummary
    private let layout: Layout

    nonisolated init(renderer: GlassRenderer, title: String, coin: YearRecapFinaleCoin, summary: YearRecapFinaleSummary, layout: Layout) {
        self.title = renderer.typesetter.largeText(title, width: TEXT_WIDTH)
        self.coin = coin
        self.summary = summary
        self.layout = layout
    }

    var taps: [GlassTap] { FIREWORKS.taps }

    func frame(at moment: GlassMoment, on board: GlassBoard) -> GlassFrame {
        // The summary, its title over it and the coin over the title stand in the middle of the board, the last two as large as
        // the board lets them be
        let boardEnd = board.numberLine - BOARD_END, summaryEnd = boardEnd - layout.roomBelow, coinScale = layout.coinScale
        let room = COIN_ROOM - boardEnd - summaryEnd - summary.height - 2 * GAP
        let coinLift = GlassFrame.height(ofLargeText: title) + coinScale * YearRecapFinaleCoin.radius
        let fullHeight = coinLift + coinScale * YearRecapFinaleCoin.top, smallest = min(layout.titleScale, room / fullHeight)
        // They stand lower where the board starts near the top of the screen, as on a closed Duo
        let drop = max(0, COIN_ROOM - boardEnd - Float(board.screen.maxY) + layout.roomAbove / Float(board.scale))
        let end = summaryEnd - drop + (room - smallest * fullHeight) / 2, line = end + summary.height + GAP
        let rise = smoothstep(0, 1, Float((moment.time - RISE_START) / RISE_DURATION)), scale = mix(1, smallest, t: rise)
        let coinSize = mix(COIN_SCALE, smallest * coinScale, t: rise)
        let titleLine = mix(board.numberLine, line, t: rise), coinHeight = mix(COIN_HEIGHT, line + GAP + smallest * coinLift, t: rise)

        var frame = GlassFrame()
        // The title and the summary rise to where the stars are, which would stand beside them as still specks
        frame.addBackdrop(at: moment, on: board, starOpacity: 1 - rise)
        frame.add(GlassLight(.glow, at: SIMD3(0, coinHeight + GLOW_LIFT, -100), size: GLOW_SIZE, color: .iceSpark,
                             opacity: 0.3 * moment.progress(from: 0.2, duration: 1.6)))
        FIREWORKS.add(to: &frame, at: moment)
        frame.addSnowfall(at: moment, on: board)
        coin.add(to: &frame, at: moment, height: coinHeight, scale: coinSize, top: Float(board.screen.maxY))
        frame.addLargeText(title, on: titleLine, at: moment, scale: scale)
        summary.add(to: &frame, at: GlassMoment(time: moment.time - SUMMARY_START), on: end)
        return frame
    }
}
