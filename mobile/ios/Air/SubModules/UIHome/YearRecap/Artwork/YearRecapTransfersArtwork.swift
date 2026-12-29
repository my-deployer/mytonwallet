import CoreGraphics
import Foundation
import Metal
import simd

/// The snow that both candles stand in
private let GROUND = GlassPose(SIMD3(0, -101, 0), pitch: 11)
/// Each candle has a hill of its own with two swells in front, and one in the back joins the hills
private let BANK = GlassSnowbank(swells: [
    (SIMD2(-90, -6), SIMD2(82, 82), 20), (SIMD2(92, -8), SIMD2(80, 80), 20), (SIMD2(5, -16), SIMD2(62, 72), 24),
    (SIMD2(-130, 34), SIMD2(52, 54), 19), (SIMD2(-64, 52), SIMD2(60, 50), 20.5), (SIMD2(60, 44), SIMD2(46, 47), 18), (SIMD2(121, 38), SIMD2(59, 56), 21),
])
/// Ahead of the page, so that the first candle comes up in the snow
private let BANK_START: TimeInterval = -0.12

private let CANDLE_RADIUS: Float = 46
private let CANDLE_DISTANCE: Float = 90
/// The bottom of the candles on the board
private let CANDLE_BASE: Float = -85
private let TALLEST_CANDLE: Float = 224
private let CANDLE_PITCH: Float = 17
/// In the candle's radii from the height where it stretches: its bottom under it, its rim and its pool of melted wax over it
private let CANDLE_FOOT: Float = 0.42
private let CANDLE_RIM: Float = 1.13
private let POOL_HEIGHT: Float = 0.96
private let SHORTEST_CANDLE = (CANDLE_FOOT + CANDLE_RIM) * CANDLE_RADIUS
private let RED = GlassTint(light: SIMD3(1, 0.32, 0.25), dark: SIMD3(0.90, 0.12, 0.12), edge: SIMD3(0.70, 0.07, 0.09))
private let GREEN = GlassTint(light: SIMD3(0.42, 0.88, 0.50), dark: SIMD3(0.12, 0.66, 0.33), edge: SIMD3(0.07, 0.48, 0.23))

/// Half of the candlestick's dish in the candle's radii, from the middle of its bottom around its rim
private let DISH_OUTLINE: [SIMD2<Float>] = [
    SIMD2(0, -0.44), SIMD2(0.4, -0.44), SIMD2(0.74, -0.41), SIMD2(0.98, -0.32), SIMD2(1.12, -0.19), SIMD2(1.23, -0.10),
    SIMD2(1.28, 0), SIMD2(1.23, 0.09), SIMD2(1.13, 0.08), SIMD2(1.07, -0.02), SIMD2(0.98, -0.14), SIMD2(0.80, -0.22), SIMD2(0.4, -0.25),
    SIMD2(0, -0.25),
]
/// The middle of the dish over the candle's bottom
private let DISH_HEIGHT: Float = 14

private let WICK_RADIUS: Float = 2.4
private let WICK_LENGTH: Float = 19
private let WICK_COLOR = SIMD3<Float>(0.13, 0.04, 0.05)
private let WICK_TINT = GlassTint(light: WICK_COLOR, dark: WICK_COLOR, edge: WICK_COLOR)

/// How far over the pool the flame starts, its middle over its start, where the light comes from, and its height with the
/// light around it
private let FLAME_LIFT: Float = 9
private let FLAME_MIDDLE: Float = 34
private let FLAME_SIZE: Float = 104
private let FLAME_DEPTH = SIMD3<Float>(0, 0, 24)

/// The warm air around a flame, from the widest light to the closest one
private let HALO_DEPTH = SIMD3<Float>(0, 0, -20)
private let HALOS: [(size: Float, color: SIMD3<Float>, opacity: Float)] = [
    (380, SIMD3(1, 0.72, 0.28), 0.26), (200, SIMD3(1, 0.78, 0.30), 0.48),
]

/// The width a candle has on the board for its number and its title
private let LABEL_ROOM: Float = 164

/// How long the second candle waits after the first one
private let CANDLE_DELAY: TimeInterval = 0.18
private let GROWTH_START: TimeInterval = 0.3
/// The growth's spring takes twice the time of the others
private let GROWTH_PACE = 0.5
private let FLAME_START: TimeInterval = 0.35

/// Two burning wax candles, as tall as the numbers of transfers sent and received
@MainActor final class YearRecapTransfersArtwork: GlassArtwork {
    private struct Candle {
        let x: Float
        let tint: GlassTint
        let count: Int
        let height: Float
        /// Turns another side of the melted wax to the viewer
        let yaw: Float
        let title: GlassText
        let start: TimeInterval
    }

    private let typesetter: GlassTypesetter
    private let bank: GlassMesh
    private let wax: GlassMesh
    private let dish: GlassMesh
    private let wick: GlassMesh
    private let candles: [Candle]
    /// What the numbers and the titles still have room at, the same for both of each, so that they stand as pairs
    private let largestNumberScale: Float
    private let largestTitleScale: Float
    private let format: @Sendable (Int) -> String
    let taps: [GlassTap]

    nonisolated init?(renderer: GlassRenderer, sent: Int, received: Int, sentTitle: String, receivedTitle: String, format: @escaping @Sendable (Int) -> String) {
        let device = renderer.device
        guard let bank = BANK.mesh(device: device),
              let wax = Self.makeWax(device: device), let dish = Self.makeDish(device: device),
              let wick = Self.makeWick(device: device) else { return nil }
        self.bank = bank
        self.wax = wax
        self.dish = dish
        self.wick = wick
        self.format = format
        let typesetter = renderer.typesetter
        self.typesetter = typesetter
        let largest = Float(max(sent, received, 1))
        func candle(_ count: Int, title: String, tint: GlassTint, side: Float, yaw: Float, start: TimeInterval) -> Candle {
            Candle(
                x: side * CANDLE_DISTANCE, tint: tint, count: count,
                height: max(SHORTEST_CANDLE, TALLEST_CANDLE * Float(count) / largest), yaw: yaw,
                title: typesetter.label(title), start: start
            )
        }
        candles = [
            candle(sent, title: sentTitle, tint: RED, side: -1, yaw: 0, start: 0),
            candle(received, title: receivedTitle, tint: GREEN, side: 1, yaw: 150, start: CANDLE_DELAY),
        ]
        func largestScale(_ texts: [GlassText]) -> Float { LABEL_ROOM / texts.map(\.width).max()! }
        largestNumberScale = largestScale([sent, received].map { typesetter.text(format($0), size: GLASS_NUMBER_SIZE, isMonospaced: true) })
        largestTitleScale = largestScale(candles.map(\.title))
        // Both numbers count at once, so they share the ticks
        taps = GlassCounter.ticks { progress in [sent, received].map { format(Self.count(to: $0, progress)) }.joined(separator: " ") }
    }

    func frame(at moment: GlassMoment, on board: GlassBoard) -> GlassFrame {
        var frame = GlassFrame()
        frame.addBackdrop(at: moment, on: board)
        frame.addTurning(on: GROUND, at: moment) { frame in
            frame.add(GlassBody(mesh: bank, pose: GROUND.placing(GlassPose(scale: moment.spring(from: BANK_START))), tint: .snow, surface: .snow))
            for candle in candles { add(candle, at: moment, to: &frame) }
        }
        frame.addSnowfall(at: moment, on: board)
        for candle in candles { addLabel(of: candle, at: moment, on: board, to: &frame) }
        return frame
    }

    private func add(_ candle: Candle, at moment: GlassMoment, to frame: inout GlassFrame) {
        let entry = moment.spring(from: candle.start)
        let growth = GlassMoment(time: moment.time * GROWTH_PACE).spring(from: (candle.start + GROWTH_START) * GROWTH_PACE)
        let height = mix(SHORTEST_CANDLE, candle.height, t: growth)
        let pose = GlassPose(SIMD3(candle.x, CANDLE_BASE, 0), pitch: CANDLE_PITCH, roll: (1 - entry) * 24, scale: entry)
        func placed(_ height: Float, scale: Float = 1) -> GlassPose {
            pose.placing(GlassPose(SIMD3(0, height, 0), yaw: candle.yaw, scale: scale))
        }
        let pool = height - (CANDLE_RIM - POOL_HEIGHT) * CANDLE_RADIUS
        let stretch = height - SHORTEST_CANDLE

        let flameStart = pose.point(SIMD3(0, pool + FLAME_LIFT, 0))
        addLight(of: candle, from: flameStart, at: moment, to: &frame)
        frame.add([
            // A light of its own keeps the wick dark next to the flame
            GlassBody(mesh: wick, pose: placed(pool), tint: WICK_TINT, light: 0.85),
            GlassBody(mesh: wax, pose: placed(CANDLE_FOOT * CANDLE_RADIUS + stretch / 2, scale: CANDLE_RADIUS), tint: candle.tint, surface: .wax,
                      stretch: SIMD3(0, stretch / CANDLE_RADIUS, 0)),
            GlassBody(mesh: dish, pose: placed(DISH_HEIGHT, scale: CANDLE_RADIUS), tint: .brass, surface: .brass),
        ])
        addFlame(of: candle, from: flameStart, at: moment, to: &frame)
    }

    private func flicker(of candle: Candle, at moment: GlassMoment) -> Float {
        0.6 * moment.sway(1.3, phase: candle.start) + 0.4 * moment.sway(0.47, phase: candle.start)
    }

    /// What a flame lights around itself: the air, brighter for a moment when it catches, and the wax
    private func addLight(of candle: Candle, from start: SIMD3<Float>, at moment: GlassMoment, to frame: inout GlassFrame) {
        let age = moment.time - candle.start - FLAME_START
        guard age > 0 else { return }
        let size = moment.spring(from: candle.start + FLAME_START), flash = 1 + 0.7 * Float(exp(-3.2 * age))
        let light = size * flash * (1 + 0.08 * flicker(of: candle, at: moment))
        let middle = start + SIMD3(0, FLAME_MIDDLE * size, 0)
        // One shines through the wax under the flame, the other on the pool and the front of the rim
        frame.lamps += [
            GlassLamp(position: start - SIMD3(0, 14, 0), reach: 88, color: SIMD3(1, 0.60, 0.24), strength: 1.35 * light),
            GlassLamp(position: start + SIMD3(0, 4, 26), reach: 46, color: SIMD3(1, 0.74, 0.34), strength: 0.55 * light),
        ]
        frame.add(HALOS.map { halo in
            GlassLight(.glow, at: middle + HALO_DEPTH, size: halo.size * light, color: halo.color, opacity: halo.opacity)
        })
    }

    private func addFlame(of candle: Candle, from start: SIMD3<Float>, at moment: GlassMoment, to frame: inout GlassFrame) {
        let flicker = flicker(of: candle, at: moment), size = FLAME_SIZE * moment.spring(from: candle.start + FLAME_START) * (1 + 0.05 * flicker)
        // It faces the viewer however far the candle has turned, so it stands straight over the wick
        let rise = moment.turnPose(on: GROUND).rotation.inverse.act(SIMD3(0, 0.44 * size, 0) + FLAME_DEPTH)
        frame.add(GlassLight(.flame, at: start + rise, size: size, turn: 2.5 * flicker,
                             time: Float(moment.time + 3 * candle.start)))
    }

    nonisolated private static func count(to value: Int, _ progress: Double) -> Int { Int((Double(value) * progress).rounded()) }

    private func addLabel(of candle: Candle, at moment: GlassMoment, on board: GlassBoard, to frame: inout GlassFrame) {
        // There as the page opens, ahead of the candles
        let entry = mix(0.8, 1, t: moment.spring(from: 0))
        let numberScale = min(board.numberScale, largestNumberScale), titleScale = min(board.numberScale, largestTitleScale)
        let count = Self.count(to: candle.count, GlassCounter.progress(at: moment.time))
        let number = typesetter.text(format(count), size: GLASS_NUMBER_SIZE, isMonospaced: true), height = number.height * numberScale
        let numberPose = GlassPose(SIMD3(candle.x, board.numberLine + height / 2, 0), scale: entry * numberScale)
        frame.add(GlassFigures(text: number, pose: numberPose))
        let titlePose = GlassPose(SIMD3(candle.x, board.numberLine + height + board.labelGap * board.numberScale, 0), scale: entry * titleScale)
        frame.add(GlassFigures(text: candle.title, pose: titlePose, opacity: GLASS_LABEL_OPACITY))
    }

    // MARK: - Meshes

    /// A candle of radius 1 with a melted rim, a shallow pool inside it and drips down its wall. It stretches under the drips,
    /// so they and the rim keep their shape at any height.
    nonisolated private static func makeWax(device: MTLDevice) -> GlassMesh? {
        let wall = stride(from: Float(-0.12), to: 0.9, by: 0.14).map { SIMD2<Float>(1, $0) }
        let outline: [SIMD2<Float>] = [SIMD2(0, -CANDLE_FOOT), SIMD2(0.45, -CANDLE_FOOT), SIMD2(0.76, -0.40), SIMD2(0.93, -0.28)] + wall + [
            SIMD2(1, 0.95), SIMD2(0.96, 1.07), SIMD2(0.88, CANDLE_RIM), SIMD2(0.80, 1.11), SIMD2(0.735, 1.03), SIMD2(0.65, 0.97),
            SIMD2(0.42, POOL_HEIGHT), SIMD2(0, POOL_HEIGHT),
        ]
        // Each runs down at an angle from the front to the right, to a height; half its width and how far it stands out
        let drips: [(angle: Float, end: Float, width: Float, depth: Float)] = [
            (-2.05, 0.36, 0.19, 0.16), (-0.62, 0.32, 0.20, 0.17), (-0.14, 0.62, 0.17, 0.14), (0.85, 0.42, 0.20, 0.16),
            (1.45, 0.50, 0.19, 0.13), (2.30, 0.34, 0.20, 0.17), (2.98, 0.52, 0.20, 0.16),
        ]
        return GlassMesh.sculpture(GlassMesh.smooth(outline, steps: 6), segments: 256, device: device) { point, angle in
            let rim = smoothstep(0.6, 1.1, point.y) * smoothstep(0.5, 0.86, point.x)
            let outside = smoothstep(0.84, 0.98, point.x)
            var bent = point
            bent.y += rim * (0.055 * sin(2 * angle + 0.7) + 0.035 * sin(3 * angle + 2.1))
            bent.x += 0.035 * rim * outside
            for drip in drips {
                let across = remainder(angle - drip.angle, 2 * .pi), along = min(0, point.y - drip.end)
                let drop = exp(-pow((point.y - drip.end) / 0.16, 2))
                let width = drip.width * (1.02 + 0.40 * drop + 0.9 * smoothstep(0.72, 1.05, point.y))
                let share = max(0, 1 - (across * across + along * along) / (width * width))
                bent.x += outside * drip.depth * (0.85 + 0.40 * drop) * pow(share, 1.6)
            }
            return bent
        }
    }

    /// A candlestick's dish with a thick rolled rim, in the candle's radii
    nonisolated private static func makeDish(device: MTLDevice) -> GlassMesh? {
        GlassMesh.revolution(GlassMesh.smooth(DISH_OUTLINE, steps: 6), device: device)
    }

    /// A bent wick growing out of the pool, in points
    nonisolated private static func makeWick(device: MTLDevice) -> GlassMesh? {
        let bend = [SIMD3<Float>(0, -4, 0), SIMD3(0.4, 4, 0), SIMD3(-0.4, 11, 0), SIMD3(1.6, WICK_LENGTH, 0)]
        return GlassMesh.tube(GlassMesh.smooth(bend, steps: 6), radius: WICK_RADIUS, sides: 16, device: device)
    }
}
