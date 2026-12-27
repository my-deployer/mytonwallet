import CoreGraphics
import Foundation
import Metal
import simd

/// Where the mountain stands with all that is on it and around it, over the page's number and its title
private let SCENE = GlassPose(SIMD3(0, 28, 0), scale: 0.93)

/// The ridge follows the balance across this half width and between these heights
private let RIDGE_REACH: Float = 138
private let RIDGE_BOTTOM: Float = -36
private let RIDGE_TOP: Float = 142
/// The share of the highest balance that the ridge's height covers at least, so that a steady balance looks steady
private let SMALLEST_RANGE: Float = 0.3
/// How much of the height a steady balance leaves free is above it
private let SPARE_HEIGHT_SHARE: Float = 0.4
private let SAMPLE_COUNT = 240
/// How much of the year blends into each moment of the ridge, and how wide the summit is
private let SMOOTHING: Float = 0.038
private let SUMMIT_WIDTH: Float = 0.042

/// The mountain's foot, hidden in the snow
private let FOOT_HEIGHT: Float = -124
/// How the whole of it is turned, and how far it turns to and fro, in degrees
private let MOUNTAIN_YAW: Float = -9
private let MOUNTAIN_SWING: Float = 6
private let MOUNTAIN_PITCH: Float = 12
/// The least distance between two spurs on the ridge
private let SPUR_GAP: Float = 70
/// The knots of the mountain's faces from the ridge down to the foot: how high each row is, how far out the spurs are there and
/// how far the valleys between them, in shares of the mountain's height and of its depth
private let FACE_ROWS: [(height: Float, spur: Float, valley: Float)] = [
    (1, 0, 0), (0.80, 0.19, 0.07), (0.55, 0.45, 0.14), (0.28, 0.75, 0.27), (0, 1, 0.50),
]
/// The knots from one spur to the next: which share of the way there they are, and how far they lie back from 0 on a spur to 1 in
/// a valley
private let FACE_COLUMNS: [(share: Float, valley: Float)] = [(0.24, 0.32), (0.54, 1), (0.76, 0.6), (1, 0)]
/// How deep a spur is at the foot and how far an end of the mountain spreads aside there, at the foot's own height and for each
/// point that the ridge rises over it
private let SPUR_REACH: (least: Float, rise: Float) = (88, 0.22)
private let END_REACH: (least: Float, rise: Float) = (26, 0.06)
/// How much of the snowbank is in front of a spur's foot at least
private let SPUR_COVER: Float = 18
/// How far aside the outer spurs turn on their way down, and how deep the back is next to the front
private let SPUR_FAN: Float = 12
private let BACK_SHARE: Float = 0.5
/// How far the knots stray aside, in points, and up and out, in shares of the mountain's height and depth
private let STRAYING = (aside: Float(5), up: Float(0.05), out: Float(0.05))
/// How steeply a dip in the ridge goes down to the front
private let DIP_SLOPE: Float = 0.35
/// Points along each side of a face. The ground of the snow needs a multiple of 3 down it.
private let FACE_STEPS = (across: 14, down: 15)
/// How thick the snow is, how far from its border it is that thick, and the step of the map of it, in points
private let SNOW_THICKNESS: Float = 13
private let SNOW_ROUNDING: Float = 15
private let SNOW_STEP: Float = 3
/// How far over the ridge the line of light runs, on the snow, and how far past it the snow goes
private let CREST_RISE: Float = 6.5
private let CREST_BRIM: Float = 2
/// How far down from the line snow lies everywhere, across it, as a share of how high the ridge is on average and at least
private let BAND_WIDTH: (share: Float, least: Float) = (0.18, 25)
/// Tongues of snow down the spurs: the rows of faces where they end and how much that varies, and half their width, as a share of
/// their length and at least and at most, and how much wider they are at the ridge
private let TONGUE_END: Float = 1.8
private let TONGUE_STRAYING: Float = 0.45
private let TONGUE_WIDTH: (share: Float, least: Float, most: Float) = (0.34, 25, 34)
private let TONGUE_SPREAD: Float = 1.3
/// How far under the line in the higher one of the valleys next to it a tongue ends at least
private let TONGUE_DROP: Float = 29
/// Over which difference in distance the band and the tongues blend, and the tongues with one another
private let SNOW_BLEND: Float = 24
private let TONGUE_BLEND: Float = 80
private let ICE = GlassTint(light: SIMD3(0.92, 1, 1), dark: SIMD3(0.30, 0.55, 0.97), edge: SIMD3(0.20, 0.44, 0.95))
/// The first swell is under the mountain, and the others come out of the valleys between its spurs from the left to the right
@MainActor private let BANK = GlassSnowbank(swells: [
    (SIMD2(0, -8), SIMD2(170, 90), 11), (SIMD2(-128, 34), SIMD2(57, 60), 15.5), (SIMD2(-50, 76), SIMD2(60, 48), 17),
    (SIMD2(60, 81), SIMD2(57, 43), 16.5), (SIMD2(140, 40), SIMD2(54, 60), 15.5),
])
private let BANK_PLACE = SIMD3<Float>(0, -119, 38)

private let LIGHT_COUNT = 360
private let CORE_WIDTH: Float = 9
private let GOLD_WIDTH: Float = 26.5
private let GLOW_WIDTH: Float = 59.5
private let GLOW_STEP = 6
/// How far over the ridge the line is, on top of the snow, and which share of the way to the eye it is brought closer, so that
/// nothing covers it. The lights there are as much smaller as they are closer, so they look their size.
private let LINE_RISE = SIMD3<Float>(0, CREST_RISE, 0)
private let LINE_SHARE: Float = 0.1
private let LINE_SCALE = 1 - LINE_SHARE
private let GOLD_LIGHT = SIMD3<Float>(1, 0.66, 0.16)
private let WARM_LIGHT = SIMD3<Float>(1, 0.93, 0.80)
private let DRAWING_START = 0.4
private let DRAWING_DURATION = 1.25
/// How often a glint runs along the finished line, and how long it takes
private let GLINT_PERIOD = 3.2
private let GLINT_DURATION = 1.3

private let POLE_HEIGHT: Float = 92
private let POLE_RADIUS: Float = 4
/// The ball on its top
private let KNOB_RADIUS: Float = 9
private let CLOTH_SIZE = SIMD2<Float>(98, 64)
private let CLOTH_THICKNESS: Float = 0.9
private let FLAG_BLUE = GlassTint(light: SIMD3(0.20, 0.68, 1), dark: SIMD3(0, 0.44, 0.98), edge: SIMD3(0, 0.24, 0.76))
/// How large the picture printed on the cloth is. What reaches its top and its bottom goes on to the edges of the cloth.
private let LOGO_SIZE: Float = 64
private let WAVE_HEIGHT: Float = 7.5
private let WAVE_LENGTH: Float = 66
private let WAVE_PERIOD = 2.2
/// How far up a wave goes for each step toward the viewer, as they look at it from a little above. The shader knows it too.
private let WAVE_SLANT: Float = 0.45
/// Shapes of the cloth in one period of its wave
private let WAVE_STEPS = 60
private let SPARK_COUNT = 12

/// The year's balance as the ridge of a mountain of ice and snow, which turns slowly to and fro: spurs run down from it on
/// all sides, and a line of light runs along it to the flag on its summit
@MainActor final class YearRecapPeakArtwork: GlassArtwork {
    private let ice: GlassMesh
    private let snow: GlassMesh
    private let bank: GlassMesh
    private let cylinder: GlassMesh
    private let ball: GlassMesh
    private let device: MTLDevice
    /// The flag at each step of its wave, made as the wave first gets there
    private var flags = [GlassMesh?](repeating: nil, count: WAVE_STEPS)
    private let logo: MTLTexture?
    /// Points at even steps along the ridge
    private let line: [SIMD3<Float>]
    private let summit: SIMD3<Float>
    private let summitStart: TimeInterval
    /// 1 where the flag flies to the right and -1 where to the left, away from the board's end
    private let flagSide: Float
    private let amount: GlassCounter

    /// `points` are two or more of the year's balances with time and share of the highest balance from 0 to 1, `format` makes
    /// the text of `amount` and of the numbers it counts up through, `title` is over them, and `logo` is a square picture with
    /// a white logo on blue, whose white is printed on the flag
    init?(renderer: GlassRenderer, points: [CGPoint], title: String, amount: Double, format: @escaping (Double) -> String,
          logo: CGImage?) {
        let device = renderer.device, ridge = Self.ridge(through: points)
        let line = Self.line(along: ridge), summitIndex = line.indices.max { line[$0].y < line[$1].y }!
        let summit = line[summitIndex], flagSide: Float = summit.x > RIDGE_REACH * 0.4 ? -1 : 1
        self.line = line
        self.summit = summit
        self.flagSide = flagSide
        summitStart = Self.passing(summitIndex)

        self.device = device
        self.logo = logo.flatMap(renderer.picture)
        let massif = Massif(under: ridge), faces = massif.ice()
        guard let ice = GlassMesh.surface(through: faces, device: device),
              let snow = massif.snow(under: line.map { $0 + LINE_RISE }, on: faces)
                  .mesh(thickness: SNOW_THICKNESS, rounding: SNOW_ROUNDING, device: device),
              let bank = BANK.mesh(device: device),
              let cylinder = GlassMesh.cylinder(rounding: 0.36, device: device),
              let ball = GlassMesh.ball(device: device) else { return nil }
        self.ice = ice
        self.snow = snow
        self.bank = bank
        self.cylinder = cylinder
        self.ball = ball

        self.amount = GlassCounter(renderer.typesetter, title: title, value: amount, isAmount: true, format: format)
    }

    var taps: [GlassTap] { amount.taps }

    func frame(at moment: GlassMoment, on board: GlassBoard) -> GlassFrame {
        var frame = GlassFrame()
        frame.addBackdrop(at: moment, on: board.screen)
        addDawn(at: moment, to: &frame)
        let growth = moment.spring(from: 0.1), mountainPose = pose(at: moment, scale: growth)
        frame.add([
            GlassBody(mesh: ice, pose: mountainPose, tint: ICE, surface: .ice, restScale: SCENE.scale),
            GlassBody(mesh: snow, pose: mountainPose, tint: .snow, surface: .snow, restScale: SCENE.scale),
        ])
        let ground = pose(at: moment, scale: moment.spring(from: 0))
        frame.add(GlassBody(mesh: bank, pose: ground.placing(GlassPose(BANK_PLACE)), tint: .snow, surface: .snow))
        addFlag(on: mountainPose, at: moment, to: &frame)
        addLine(on: mountainPose, at: moment, to: &frame)
        addBurst(on: mountainPose, at: moment, to: &frame)
        frame.addSnowfall(at: moment, on: board.screen)

        amount.add(to: &frame, at: moment, on: board)
        return frame
    }

    /// Where the mountain is when it has grown to `scale`: its foot stays in place as it grows and turns, by itself
    /// and by a finger
    private func pose(at moment: GlassMoment, scale: Float) -> GlassPose {
        let foot = SIMD3<Float>(0, FOOT_HEIGHT, 0)
        var pose = GlassPose(yaw: MOUNTAIN_YAW + MOUNTAIN_SWING * moment.sway(9) + moment.turn.x, pitch: MOUNTAIN_PITCH + moment.turn.y,
                             scale: scale)
        pose.position = foot - pose.point(foot)
        return SCENE.placing(pose)
    }

    /// Where a point of the ridge is on the screen, close enough to the eye that nothing covers it
    private func ridgePoint(_ point: SIMD3<Float>, on mountain: GlassPose) -> SIMD3<Float> {
        simd_mix(mountain.point(point + LINE_RISE), SIMD3(0, 0, EYE_DISTANCE), SIMD3(repeating: LINE_SHARE))
    }

    /// The light that rises behind the summit
    private func addDawn(at moment: GlassMoment, to frame: inout GlassFrame) {
        let glow = moment.spring(from: summitStart), summit = pose(at: moment, scale: 1).point(summit), middle = summit + SIMD3(0, 9, -140)
        frame.lamps = [GlassLamp(position: summit + SIMD3(0, 6, 37), reach: 80, color: SIMD3(1, 0.80, 0.45), strength: 0.4 * glow)]
        frame.add(GlassLight(.glow, at: middle, size: 300 * glow, color: SIMD3(1, 0.62, 0.25), opacity: 0.32))
    }

    private func addFlag(on mountain: GlassPose, at moment: GlassMoment, to frame: inout GlassFrame) {
        let growth = moment.spring(from: summitStart + 0.12), foot = mountain.point(summit - SIMD3(0, 8, 0))
        let pose = GlassPose(foot, roll: flagSide * (1.5 * moment.sway(4) - 3), scale: SCENE.scale * growth)
        frame.add(GlassBody(mesh: cylinder, pose: pose.placing(GlassPose(SIMD3(0, POLE_HEIGHT / 2, 0), scale: POLE_RADIUS)), tint: .silver,
                            surface: .silver, stretch: SIMD3(0, POLE_HEIGHT / POLE_RADIUS - 2, 0)))
        let top = pose.placing(GlassPose(SIMD3(0, POLE_HEIGHT + 0.7 * KNOB_RADIUS, 0), scale: KNOB_RADIUS))
        frame.add(GlassBody(mesh: ball, pose: top, tint: .red, surface: .lacquer))

        // Its edge is inside the pole all the way down
        let hoist = GlassPose(SIMD3(flagSide * 1.5, POLE_HEIGHT - 6 - CLOTH_SIZE.y / 2, 0), yaw: -14 * flagSide)
        let cloth = hoist.placing(GlassPose(SIMD3(flagSide * CLOTH_SIZE.x / 2, 0, 0), scale: LOGO_SIZE / 2))
        let step = Int(max(0, moment.time) / WAVE_PERIOD * Double(WAVE_STEPS)) % WAVE_STEPS
        flags[step] = flags[step] ?? Self.flag(at: Float(step) / Float(WAVE_STEPS), side: flagSide, device: device)
        guard let flag = flags[step] else { return }
        frame.add(GlassBody(mesh: flag, pose: pose.placing(cloth), tint: FLAG_BLUE, surface: .silk, picture: logo))
    }

    /// The line up to its bright head, and later the glint that runs along it
    private func addLine(on mountain: GlassPose, at moment: GlassMoment, to frame: inout GlassFrame) {
        let last = Float(line.count - 1), head = Self.course(moment.time - DRAWING_START, duration: DRAWING_DURATION)
        guard head > 0 else { return }
        let drawn = (line[...Int(head * last)] + [point(at: head * last)]).map { ridgePoint($0, on: mountain) }
        frame.add(stride(from: 0, to: drawn.count, by: GLOW_STEP).map {
            GlassLight(.glow, at: drawn[$0], size: GLOW_WIDTH * LINE_SCALE, color: SIMD3(1, 0.6, 0.2), opacity: 0.09)
        })
        frame.add(drawn.map { GlassLight(.dot, at: $0, size: GOLD_WIDTH * LINE_SCALE, color: GOLD_LIGHT, opacity: 0.16) })
        frame.add(drawn.map { GlassLight(.dot, at: $0, size: CORE_WIDTH * LINE_SCALE) })

        let rest = max(0, moment.time - DRAWING_START - DRAWING_DURATION).truncatingRemainder(dividingBy: GLINT_PERIOD)
        let glint = head < 1 ? head : Self.course(rest - GLINT_PERIOD + GLINT_DURATION, duration: GLINT_DURATION)
        let place = ridgePoint(point(at: glint * last), on: mountain)
        frame.add(GlassLight(.glow, at: place, size: 68 * LINE_SCALE, color: WARM_LIGHT, opacity: min(1, 8 * glint * (1 - glint))))
    }

    /// The light thrown out of the summit as the line comes to it
    private func addBurst(on mountain: GlassPose, at moment: GlassMoment, to frame: inout GlassFrame) {
        let spread = moment.progress(from: summitStart, duration: 1.3)
        let fading = 1 - moment.progress(from: summitStart + 0.25, duration: 1.2)
        guard spread > 0, fading > 0 else { return }
        let middle = ridgePoint(summit, on: mountain) + SIMD3(0, 0, 4)
        frame.add(GlassLight(.glow, at: middle, size: (64 + 213 * spread) * LINE_SCALE, color: WARM_LIGHT, opacity: 0.8 * fading * fading))
        frame.add(GlassLight(.ring, at: middle, size: 277 * spread * LINE_SCALE, color: WARM_LIGHT, opacity: 0.6 * fading))
        frame.add((0..<SPARK_COUNT).map { index in
            let isLarge = index.isMultiple(of: 2), angle = (Float(index) + 0.3) / Float(SPARK_COUNT) * 2 * .pi
            let way = SIMD3(cos(angle), sin(angle), 0) * (isLarge ? 126 : 89) * spread - SIMD3(0, 28 * spread * spread, 0)
            return GlassLight(.dot, at: middle + LINE_SCALE * way, size: (isLarge ? 9.6 : 6.4) * fading * min(1, 2 * spread) * LINE_SCALE,
                              color: index.isMultiple(of: 3) ? SIMD3(1, 0.84, 0.36) : SIMD3(1, 1, 1))
        })
    }

    private func point(at index: Float) -> SIMD3<Float> {
        simd_mix(line[Int(index)], line[min(Int(index) + 1, line.count - 1)], SIMD3(repeating: index - index.rounded(.down)))
    }

    // MARK: - Meshes

    /// A flag that flies from its pole to `side`, bent by waves at `phase` from 0 to 1, which gather from the pole on and lean
    /// as the cloth hangs. It faces the viewer, and its measures are in halves of the logo.
    private static func flag(at phase: Float, side: Float, device: MTLDevice) -> GlassMesh? {
        GlassMesh.sheet(rows: 64, sides: 56, thickness: CLOTH_THICKNESS / (LOGO_SIZE / 2), device: device) { across, along in
            let distance = along * CLOTH_SIZE.x, turn = 2 * Float.pi * (distance / WAVE_LENGTH - phase)
            let folds = sin(turn + 0.7 * across) + 0.30 * sin(2 * turn + 1.9 * across + 0.9)
            let wave = folds * WAVE_HEIGHT * smoothstep(-4, 62, distance)
            let height = side * across * CLOTH_SIZE.y / 2 - 5 * along * along + WAVE_SLANT * wave
            return SIMD3(side * (distance - CLOTH_SIZE.x / 2), height, wave) / (LOGO_SIZE / 2)
        }
    }

    // MARK: - Shape

    /// Heights of the smoothed balance at even steps of the year, the highest one only at the summit
    private static func ridge(through points: [CGPoint]) -> [Float] {
        let shares = (0...SAMPLE_COUNT).map { Float($0) / Float(SAMPLE_COUNT) }
        var span = 0
        let balances = shares.map { share -> Float in
            while span < points.count - 2, Float(points[span + 1].x) < share { span += 1 }
            let from = points[span], to = points[span + 1]
            return mix(Float(from.y), Float(to.y), t: smoothstep(Float(from.x), Float(to.x), share))
        }
        let summit = Float(points.max { $0.y < $1.y }!.x)
        let reach = Int(SMOOTHING * 3 * Float(SAMPLE_COUNT))
        let weights = (-reach...reach).map { bell(Float($0) / Float(SAMPLE_COUNT), width: SMOOTHING) }
        var smoothed = shares.indices.map { index -> Float in
            let sum = weights.indices.reduce(Float(0)) { $0 + weights[$1] * balances[min(max(index + $1 - reach, 0), SAMPLE_COUNT)] }
            return mix(sum / weights.reduce(0, +), 1, t: bell(shares[index] - summit, width: SUMMIT_WIDTH))
        }
        // Fills the dents between the summit and a plateau next to it that the balance itself does not have
        let middle = summit * Float(SAMPLE_COUNT), left = Int(middle), right = Int(middle.rounded(.up))
        for places in [Array(right...min(right + reach, SAMPLE_COUNT)), (max(left - reach, 0)...left).reversed()] {
            for (number, index) in places.enumerated() {
                let lowest = places[...number].map { balances[$0] }.min()!, highest = places[number...].map { smoothed[$0] }.max()!
                smoothed[index] = max(smoothed[index], min(lowest, highest))
            }
        }
        let fall = 1 - smoothed.min()!, range = max(fall, SMALLEST_RANGE)
        let room = RIDGE_TOP - RIDGE_BOTTOM, top = RIDGE_TOP - (1 - fall / range) * SPARE_HEIGHT_SHARE * room
        return smoothed.map { top - (1 - $0) / range * room }
    }

    private static func bell(_ distance: Float, width: Float) -> Float { exp(-distance * distance / (2 * width * width)) }

    private static func line(along ridge: [Float]) -> [SIMD3<Float>] {
        let points = ridge.indices.map { SIMD3((Float($0) / Float(SAMPLE_COUNT) * 2 - 1) * RIDGE_REACH, ridge[$0], 0) }
        var lengths: [Float] = [0]
        for (from, to) in zip(points, points.dropFirst()) { lengths.append(lengths.last! + simd_distance(from, to)) }
        var span = 0
        return (0..<LIGHT_COUNT).map { index in
            let length = lengths.last! * Float(index) / Float(LIGHT_COUNT - 1)
            while span < points.count - 2, lengths[span + 1] < length { span += 1 }
            let share = (length - lengths[span]) / (lengths[span + 1] - lengths[span])
            return simd_mix(points[span], points[span + 1], SIMD3(repeating: share))
        }
    }

    // MARK: - Time

    /// How far along the line its head is after `elapsed` seconds, from 0 to 1, gathering speed and slowing down
    private static func course(_ elapsed: TimeInterval, duration: TimeInterval) -> Float {
        Float(1 - cos(.pi * min(1, max(0, elapsed / duration)))) / 2
    }

    /// When the line's head comes to a point of it
    private static func passing(_ index: Int) -> TimeInterval {
        DRAWING_START + DRAWING_DURATION * acos(1 - 2 * Double(index) / Double(LIGHT_COUNT - 1)) / .pi
    }
}

/// A mountain under a ridge: flat faces between knots, which stand out on its spurs and lie back in the valleys between them,
/// and the snow that lies on its upper part
@MainActor private struct Massif {
    private let ridge: [Float]
    /// Places on the ridge from the left to the right, 0 on a spur to 1 in a valley
    private let columns: [(x: Float, valley: Float)]
    /// The knots of its front and then of its back, around it from the left to the right and back, row by row from the ridge
    private var knots: [[SIMD3<Float>]] = []

    /// `ridge` has the heights at even steps from the mountain's left to its right
    init(under ridge: [Float]) {
        self.ridge = ridge
        let tops = Self.tops(of: ridge)
        columns = [(tops[0], 0)] + zip(tops, tops.dropFirst()).flatMap { from, to in
            FACE_COLUMNS.map { (mix(from, to, t: $0.share), $0.valley) }
        }
        // The back is as the front without its ends, a mirror of it that is not as deep
        let inner = 1..<columns.count - 1
        knots = FACE_ROWS.indices.map { row in
            let front = columns.indices.map { knot($0, row: row) }
            return front + front[inner].reversed().map { SIMD3($0.x, $0.y, -BACK_SHARE * $0.z) }
        }
    }

    /// Where spurs run down from the ridge: its ends and its highest places that are far enough from one another
    private static func tops(of ridge: [Float]) -> [Float] {
        var tops = [-RIDGE_REACH, RIDGE_REACH]
        for (index, _) in ridge.enumerated().sorted(by: { $0.element > $1.element }) {
            let x = (Float(index) / Float(SAMPLE_COUNT) * 2 - 1) * RIDGE_REACH
            if tops.allSatisfy({ abs($0 - x) >= SPUR_GAP }) { tops.append(x) }
        }
        return tops.sorted()
    }

    private func knot(_ index: Int, row: Int) -> SIMD3<Float> {
        let column = columns[index], face = FACE_ROWS[row], down = 1 - face.height
        let rise = height(at: column.x) - FOOT_HEIGHT
        let depth = min(SPUR_REACH.least + SPUR_REACH.rise * rise, Self.bankReach(at: column.x) - SPUR_COVER)
        // The ridge and the foot keep their heights
        let up = row == 0 || row == FACE_ROWS.count - 1 ? 0 : STRAYING.up * Self.chance(index, row)
        let y = FOOT_HEIGHT + rise * (face.height + up)
        if index == 0 || index == columns.count - 1 {
            let aside = Self.endReach(at: height(at: column.x)) * down
            return SIMD3(column.x + (column.x < 0 ? -aside : aside), y, 0.12 * depth * down)
        }
        guard row > 0 else { return SIMD3(column.x, y, 0) }
        let aside = SPUR_FAN * column.x / RIDGE_REACH * down + STRAYING.aside * Self.chance(index, row + 20)
        let out = mix(face.spur, face.valley, t: column.valley) + STRAYING.out * Self.chance(index, row + 40)
        return SIMD3(column.x + aside, y, depth * out)
    }

    /// How far aside an end of the mountain spreads at its foot, under a `height` of the ridge
    private static func endReach(at height: Float) -> Float { END_REACH.least + END_REACH.rise * (height - FOOT_HEIGHT) }

    /// How far to the viewer the snowbank goes
    private static func bankReach(at x: Float) -> Float {
        stride(from: SPUR_REACH.least * 2, to: SPUR_REACH.least, by: -2).first { BANK.height(at: SIMD2(x - BANK_PLACE.x, $0 - BANK_PLACE.z)) != nil }
            ?? SPUR_REACH.least
    }

    /// Rings of points on the faces, from the foot up
    func ice() -> [[SIMD3<Float>]] {
        let rows = (FACE_ROWS.count - 1) * FACE_STEPS.down
        return (0...rows).reversed().map { row in
            columnSteps.map { point(at: $0, row: Float(row) / Float(FACE_STEPS.down)) }
        }
    }

    /// The snow on the faces with these `rings`, under the line of `light` along the ridge: a band along the line and tongues down
    /// the spurs, grown into one another
    func snow(under light: [SIMD3<Float>], on rings: [[SIMD3<Float>]]) -> GlassSnowMap {
        // The upper border goes on from the line down the outer edges of the mountain
        let crest = light.map(flat), tongues = tongues(under: crest)
        let path = [flat(knots.last![0])] + crest + [flat(knots.last![columns.count - 1])]

        let rise = ridge.reduce(0, +) / Float(ridge.count) - FOOT_HEIGHT, band = max(BAND_WIDTH.share * rise, BAND_WIDTH.least)
        let bottom = min(crest.map(\.y).min()! - band, tongues.map { $0.end.y - $0.width }.min()!) - SNOW_BLEND / 2
        let margin = CREST_BRIM + 4 * SNOW_STEP
        var map = GlassSnowMap(from: SIMD2(path[0].x, bottom) - margin, to: SIMD2(path.last!.x, crest.map(\.y).max()!) + margin, step: SNOW_STEP)
        addGround(of: rings, to: &map)

        let toLine = map.distances(to: crest, within: band + SNOW_BLEND), toBorder = map.distances(to: path, within: SNOW_ROUNDING)
        var next = 1
        for column in 0..<map.columns {
            let x = map.place(column).x
            while next < path.count - 1, path[next].x < x { next += 1 }
            let from = path[next - 1], to = path[next], top = mix(from.y, to.y, t: min(1, max(0, (x - from.x) / max(to.x - from.x, 0.001))))
            for index in stride(from: column, to: map.insides.count, by: map.columns) {
                let place = map.place(index), isUnder = place.y < top
                guard isUnder || toBorder[index] < SNOW_ROUNDING else { continue }
                let inside = Self.joined(band - toLine[index], tongues.reduce(-.infinity) { inside, tongue in
                    let way = tongue.end - tongue.top, share = min(1, max(0, simd_dot(place - tongue.top, way) / simd_length_squared(way)))
                    let other = tongue.width * mix(TONGUE_SPREAD, 1, t: share) - simd_distance(place, tongue.top + share * way)
                    return Self.joined(inside, other, over: TONGUE_BLEND)
                }, over: SNOW_BLEND)
                map.insides[index] = min(inside, CREST_BRIM + (isUnder ? toBorder[index] : -toBorder[index]))
            }
        }
        return map
    }

    /// The larger of two distances inside a border, and more where they differ by less than `reach`
    private static func joined(_ one: Float, _ other: Float, over reach: Float) -> Float {
        let blend = max(0, 1 - abs(one - other) / reach)
        return max(one, other) + reach / 4 * blend * blend
    }

    /// Where tongues of snow start and end, the middles of their round ends, and half their width there
    private func tongues(under crest: [SIMD2<Float>]) -> [(top: SIMD2<Float>, end: SIMD2<Float>, width: Float)] {
        let spurs = columns.indices.filter { columns[$0].valley == 0 }
        let valleys = zip(spurs, spurs.dropFirst()).map { from, to in
            crest.filter { (columns[from].x...columns[to].x).contains($0.x) }.map(\.y).min()!
        }
        return spurs.enumerated().map { number, index in
            let top = flat(knots[0][index]), isInner = number > 0 && number < valleys.count
            var end = flat(point(at: Float(index), row: TONGUE_END + TONGUE_STRAYING * Self.chance(index, 9)))
            if isInner { end.y = min(end.y, max(valleys[number - 1], valleys[number]) - TONGUE_DROP) }
            let way = end - top, length = simd_length(way), width = min(max(TONGUE_WIDTH.share * length, TONGUE_WIDTH.least), TONGUE_WIDTH.most)
            if isInner { return (top, end - way / length * width, width) }
            // Along the outer edge on this side of it, from the end of the line or the slope next to it, whichever is higher
            let aside = number == 0 ? width : -width
            return (SIMD2(top.x + aside, max(top.y, height(at: top.x + aside))), end + SIMD2(aside, width), width)
        }
    }

    /// Makes the front of the faces the ground of `map`
    private func addGround(of rings: [[SIMD3<Float>]], to map: inout GlassSnowMap) {
        // Heights and depths down the faces under each column, from every third ring, which has all knots
        var ways = [[(height: Float, depth: Float)]](repeating: [], count: map.columns)
        let sides = (columns.count - 1) * FACE_STEPS.across
        for ring in stride(from: rings.count - 1, through: 0, by: -3).map({ rings[$0] }) {
            var side = 0
            for column in ways.indices {
                let x = map.origin.x + Float(column) * map.step
                guard x >= ring[0].x, x <= ring[sides].x else { continue }
                while side < sides - 1, ring[side + 1].x < x { side += 1 }
                let from = ring[side], to = ring[side + 1], share = (x - from.x) / max(to.x - from.x, 0.001)
                ways[column].append((mix(from.y, to.y, t: share), mix(from.z, to.z, t: share)))
            }
        }
        for column in ways.indices {
            for (from, to) in zip(ways[column], ways[column].dropFirst()) {
                let low = (min(from.height, to.height) - map.origin.y) / map.step, high = (max(from.height, to.height) - map.origin.y) / map.step
                guard to.height != from.height, high >= 0, low.rounded(.up) <= high else { continue }
                for row in max(0, Int(low.rounded(.up)))...Int(high) {
                    let height = map.origin.y + Float(row) * map.step, place = row * map.columns + column
                    map.ground[place] = max(map.ground[place], mix(from.depth, to.depth, t: (height - from.height) / (to.height - from.height)))
                }
            }
        }
    }

    private func flat(_ point: SIMD3<Float>) -> SIMD2<Float> { SIMD2(point.x, point.y) }

    private var columnSteps: [Float] { (0..<knots[0].count * FACE_STEPS.across).map { Float($0) / Float(FACE_STEPS.across) } }

    /// A point of the faces, `column` and `row` counted in knots around the mountain and down from its ridge
    private func point(at column: Float, row: Float) -> SIMD3<Float> {
        let left = Int(column), top = min(Int(row), knots.count - 2), right = (left + 1) % knots[0].count
        let x = column - Float(left), y = row - Float(top)
        let a = knots[top][left], b = knots[top][right], c = knots[top + 1][left], d = knots[top + 1][right]
        // Two flat faces in every square between knots
        var point: SIMD3<Float>
        if (left + top).isMultiple(of: 2) {
            point = x + y < 1 ? a + (b - a) * x + (c - a) * y : d + (c - d) * (1 - x) + (b - d) * (1 - y)
        } else {
            point = x > y ? a + (b - a) * x + (d - b) * y : a + (d - c) * x + (c - a) * y
        }
        // The upper faces end in the ridge itself
        if top == 0 { point.y += (height(at: mix(a.x, b.x, t: x)) - mix(a.y, b.y, t: x)) * (1 - y) }
        // A dip or a steep slope goes on from the ridge to the front and the back of the mountain, which rise over it otherwise
        point.y = min(point.y, height(at: point.x) - DIP_SLOPE * abs(point.z))
        return point
    }

    /// The height of the ridge, and of the outer edges that go down from its ends
    private func height(at x: Float) -> Float {
        guard abs(x) < RIDGE_REACH else {
            let end = x < 0 ? ridge[0] : ridge.last!
            return mix(end, FOOT_HEIGHT, t: (abs(x) - RIDGE_REACH) / Self.endReach(at: end))
        }
        let place = min(1, max(0, (x / RIDGE_REACH + 1) / 2)) * Float(SAMPLE_COUNT), index = min(Int(place), SAMPLE_COUNT - 1)
        return mix(ridge[index], ridge[index + 1], t: place - Float(index))
    }

    /// A number from -1 to 1 that is always the same for the same knot
    private static func chance(_ column: Int, _ row: Int) -> Float {
        let value = sin(Float(column) * 12.9898 + Float(row) * 78.233) * 437.585
        return 2 * (value - value.rounded(.down)) - 1
    }
}
