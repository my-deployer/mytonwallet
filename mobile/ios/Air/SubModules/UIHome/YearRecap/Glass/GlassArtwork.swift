import CoreGraphics
import Foundation
import simd

/// The artwork of a page. It is drawn on a board 402 pt wide and 540 pt tall, which the scene fits into the room above
/// the page's text on any screen, so an artwork places its parts by the board alone. Only its large number stands by the text.
@MainActor protocol GlassArtwork: AnyObject {
    func frame(at moment: GlassMoment, on board: GlassBoard) -> GlassFrame
    /// What the hand feels as the page goes on
    var taps: [GlassTap] { get }
    /// Fetches what comes later than the rest, such as pictures from the network
    func load() async
}

extension GlassArtwork {
    var taps: [GlassTap] { [] }

    func load() async {}
}

/// Something the hand feels at a moment of a page, together with what the page shows then
struct GlassTap {
    enum Feel: CaseIterable { case tick, thump, landing }

    let time: TimeInterval
    let feel: Feel
    /// From 0 to 1
    let strength: Float
}

let GLASS_BOARD = CGSize(width: 402, height: 540)
/// How far above the page's text its large number stands
let GLASS_NUMBER_GAP: CGFloat = 23
/// How far the middle of a number's small title is over the number's top
let GLASS_LABEL_GAP: Float = 42
/// How many of the flakes in the sky are near enough to see their arms
private let FLAKE_COUNT = 15

/// The board as large as it fits into the free area of a screen
struct GlassBoard {
    /// Points of the screen in a point of the board
    let scale: CGFloat
    /// The whole screen in the board's points, y up, for what runs to its edges
    let screen: CGRect
    /// The line the large number of a page stands on, at one height on all of them
    let numberLine: Float
    /// How large the number and the page's titles are on the board, and how far the small one is from the number at the full size
    let numberScale: Float
    let labelGap: Float
    private let copyTop: CGFloat?

    /// `area` is the room for the artwork on a screen of `size`, y down. The page's text starts under it where `hasCopy`.
    /// Everything but the number and the titles takes the `share` of its full size and stands `lift` points higher.
    init(in area: CGRect, on size: CGSize, hasCopy: Bool, share: CGFloat = 1, lift: CGFloat = 0, numberGap: CGFloat = GLASS_NUMBER_GAP,
         labelGap: Float = GLASS_LABEL_GAP) {
        let full = max(0.01, min(area.width / GLASS_BOARD.width, area.height / GLASS_BOARD.height)), middle = area.midY - lift
        scale = full * share
        screen = CGRect(x: -area.midX / scale, y: (middle - size.height) / scale, width: size.width / scale, height: size.height / scale)
        numberLine = Float((middle - area.maxY + numberGap * full) / scale)
        numberScale = Float(1 / share)
        self.labelGap = labelGap
        copyTop = hasCopy ? area.maxY / scale : nil
    }

    func stage(contentAlpha: CGFloat = 1) -> GlassRenderer.Stage {
        GlassRenderer.Stage(size: screen.size, origin: CGPoint(x: -screen.minX, y: screen.maxY), copyTop: copyTop, contentAlpha: contentAlpha)
    }
}

/// From 1 to rest at 0 in the seconds `elapsed`, passing it every half of `period`
func settling(_ elapsed: TimeInterval, period: TimeInterval, damping: Double) -> Float {
    let time = max(0, elapsed)
    return Float(exp(-damping * time) * cos(2 * .pi * time / period))
}

/// How many seconds of a slow turn it sways by
private let DRIFT_REACH = 2.0

/// A moment of a page, in seconds from its start, and how far its movements have come by then
struct GlassMoment {
    let time: TimeInterval
    /// How far a finger has turned the artwork to the right and down, in degrees
    var turn = SIMD2<Float>.zero

    /// From 0 at `start` to 1 after `duration`, slowing down toward the end
    func progress(from start: TimeInterval, duration: TimeInterval) -> Float {
        let linear = min(1, max(0, (time - start) / duration))
        return Float(1 - pow(1 - linear, 3))
    }

    /// From 0 at `start` past 1 and back to rest at it, in about 0.7 s
    func spring(from start: TimeInterval) -> Float {
        let elapsed = time - start
        guard elapsed > 0 else { return 0 }
        guard elapsed < 1.5 else { return 1 }
        return Float(1 - exp(-6.5 * elapsed) * (cos(9 * elapsed) + 0.72 * sin(9 * elapsed)))
    }

    /// The time of a slow steady turn, in seconds from where it brings the artwork to look best. The page may stay open after that, and
    /// the turn then sways about that place.
    var drift: Float {
        let left = time - YEAR_RECAP_PAGE_DURATION
        return Float(left < 0 ? left : DRIFT_REACH * sin(left / DRIFT_REACH))
    }

    /// From -1 to 1 and back over `period` seconds
    func sway(_ period: TimeInterval, phase: Double = 0) -> Float { Float(sin(2 * .pi * (time / period + phase))) }

    /// A number from 0 to 1 that is always the same for the same seed
    fileprivate static func random(_ seed: Double, _ salt: Double) -> Double {
        let value = sin(seed * 12.9898 + salt * 78.233) * 43758.5453
        return value - value.rounded(.down)
    }
}

/// What a finger tips up and down turns around this place
private let TURN_MIDDLE = SIMD3<Float>(0, 40, 0)

extension GlassFrame {
    /// Adds what a finger can turn, as one. To the sides it turns like a turntable that lies on `ground`.
    mutating func addTurnable(on ground: GlassPose, at moment: GlassMoment, _ add: (inout GlassFrame) -> Void) {
        var turnable = GlassFrame()
        add(&turnable)
        var spin = GlassPose(), tip = GlassPose(pitch: moment.turn.y)
        spin.rotation = ground.rotation * GlassPose(yaw: moment.turn.x).rotation * ground.rotation.inverse
        spin.position = ground.position - spin.point(ground.position)
        tip.position = TURN_MIDDLE - tip.point(TURN_MIDDLE)
        self.add(turnable, at: tip.placing(spin))
    }

    /// Stars and snow that falls slowly at three depths, behind the artwork
    mutating func addBackdrop(at moment: GlassMoment, on screen: CGRect) {
        let time = moment.time
        func place(_ seed: Double, height: Double) -> SIMD3<Float> {
            SIMD3(Float(screen.minX + GlassMoment.random(seed, 1) * screen.width),
                  Float(screen.maxY - GlassMoment.random(seed, 2) * screen.height * height), -200)
        }
        var lights = (0..<20).map { index -> GlassLight in
            let seed = Double(index), shine = Float(0.5 + 0.5 * sin(time * (0.8 + GlassMoment.random(seed, 3)) + seed * 2.4))
            return GlassLight(.dot, at: place(seed, height: 0.72), size: Float(2.4 + 1.6 * GlassMoment.random(seed, 4)),
                              opacity: 0.33 + 0.56 * shine)
        }
        for index in 0..<34 {
            let seed = Double(index) + 100, depth = Double(index % 3) / 2
            lights.append(GlassLight(.dot, at: spot(ofFlake: seed, speed: 16 + 30 * depth, depth: -150, at: time, on: screen),
                                     size: Float(4 + 5 * depth), opacity: Float(0.22 + 0.33 * depth)))
        }
        lights += (0..<FLAKE_COUNT).map { index in
            let seed = Double(index) + 300, side: Double = index.isMultiple(of: 2) ? 1 : -1
            let place = spot(ofFlake: seed, speed: 15 + 14 * GlassMoment.random(seed, 5), depth: -150, at: time, on: screen)
            let tumble = 2 * .pi * GlassMoment.random(seed, 8) + side * (0.9 + 1.1 * GlassMoment.random(seed, 9)) * time
            return GlassLight(flakeAt: place, size: Float(11 + 8 * GlassMoment.random(seed, 4)), opacity: Float(0.62 + 0.30 * GlassMoment.random(seed, 6)),
                              turn: Float(2 * .pi * GlassMoment.random(seed, 7) + side * 0.4 * time), tumble: Float(tumble),
                              axis: Float(.pi * GlassMoment.random(seed, 10) + 0.15 * time))
        }
        add(lights)
    }

    /// A few large flakes out of focus, falling close to the viewer in front of the artwork
    mutating func addSnowfall(at moment: GlassMoment, on screen: CGRect) {
        add((0..<7).map { index in
            let seed = Double(index) + 200
            let place = spot(ofFlake: seed, speed: 62 + 26 * GlassMoment.random(seed, 5), depth: 160, at: moment.time, on: screen)
            return GlassLight(.dot, at: place, size: Float(8 + 6 * GlassMoment.random(seed, 4)), opacity: 0.55)
        })
    }

    private func spot(ofFlake seed: Double, speed: Double, depth: Float, at time: TimeInterval, on screen: CGRect) -> SIMD3<Float> {
        let travel = screen.height + 60
        let fall = (GlassMoment.random(seed, 1) * travel + time * speed).truncatingRemainder(dividingBy: travel)
        let drift = 14 * sin(time * (0.4 + 0.5 * GlassMoment.random(seed, 3)) + seed)
        let x = screen.minX + GlassMoment.random(seed, 2) * screen.width + drift
        return SIMD3(Float(x), Float(screen.maxY + 30 - fall), depth)
    }
}
