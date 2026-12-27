import CoreGraphics
import Foundation
import Metal
import simd

/// How far above the screen the box falls from
private let DROP_MARGIN: Float = 40

/// The middle of the snow, which the viewer looks at from a little above
private let GROUND = GlassPose(SIMD3(0, -101, 0), pitch: 11)
/// The lower box stands on the first swell and presses down the snow at its nearest corner, and the cane sticks in the last one
@MainActor private let BANK = GlassSnowbank(depth: 4, swells: [
    (SIMD2(0, -12), SIMD2(140, 78), 17), (SIMD2(-117, -14), SIMD2(54, 54), 23), (SIMD2(118, -40), SIMD2(56, 46), 25),
    (SIMD2(-113, 46), SIMD2(65, 47), 19), (SIMD2(-12, 68), SIMD2(62, 38), 20), (SIMD2(66, 62), SIMD2(46, 42), 14.5), (SIMD2(130, 34), SIMD2(50, 54), 22),
])

/// Wrapped in foil of these colors, which gets deeper where it reflects the ground, with large snowflakes of the last one
private let LOWER_FOIL = GlassTint(light: SIMD3(0.92, 0.50, 1), dark: SIMD3(0.40, 0.09, 0.78), edge: SIMD3(1, 0.10, 0.60))
private let UPPER_FOIL = GlassTint(light: SIMD3(1, 0.62, 0.84), dark: SIMD3(0.88, 0.06, 0.46), edge: SIMD3(0.46, 0.12, 0.90))
/// The sizes of the boxes without their lids, in points
private let LOWER_SIZE = SIMD3<Float>(180, 132, 160)
private let UPPER_SIZE = SIMD3<Float>(144, 113, 115)
private let LOWER_PLACE = SIMD3<Float>(0, 9, -14)
private let LOWER_YAW: Float = -13
/// How the upper box stands on the lower one: how far from the middle of the lid, x and z, and how it is turned
private let UPPER_SHIFT = SIMD2<Float>(3, 2)
private let UPPER_YAW: Float = 25
/// How far a lid reaches over the walls of its box and how high it is, in shares of the box's width as everything below
private let LID_REACH: Float = 0.035
private let LID_HEIGHT: Float = 0.16
private let WALL: Float = 0.022
private let CORNER: Float = 0.035
/// How wide the ribbon is and how far it stands out of the foil
private let RIBBON_WIDTH: Float = 0.155
private let RIBBON_LIFT: Float = 0.008
private let BOW_SIZE: Float = 0.68

/// The boxes fall one after another
private let FALL_DURATION = 0.36
private let UPPER_START = 0.62
private let CANE_START = 1.05
/// How hard the larger and the smaller box land
private let LANDING_STRENGTH: (lower: Float, upper: Float) = (0.85, 0.65)

private let SPLASH_COUNT = 22
private let SPLASH_DURATION = 0.75

/// How tall the mark before the number is, in heights of the number's capitals
private let UNIT_HEIGHT: Float = 0.88

/// How far from the edges of the lower lid and from the upper box confetti comes down between them
private let LEDGE_MARGIN: Float = 7

/// The number of Telegram gifts under two boxes that fall on top of each other beside a candy cane, in a shower of confetti
@MainActor final class YearRecapGiftsArtwork: GlassArtwork {
    private let bank: GlassMesh
    private let lower: Present
    private let upper: Present
    private let bow: GlassMesh
    private let cane: CandyCane
    private let confetti: Confetti
    private let number: GlassCounter

    /// `title` is over the number and the mark `unit` before it, and `format` makes the text of `count` and of the numbers it counts up through
    init?(renderer: GlassRenderer, title: String, count: Int, unit: CGImage?, format: @escaping (Int) -> String) {
        let device = renderer.device
        guard let bank = BANK.mesh(device: device),
              let lower = Present(LOWER_SIZE, foil: LOWER_FOIL, device: device), let upper = Present(UPPER_SIZE, foil: UPPER_FOIL, device: device),
              let bow = GlassMesh.bow(device: device), let cane = CandyCane(device: device),
              let confetti = Confetti(device: device, floor: floor) else { return nil }
        self.bank = bank
        self.lower = lower
        self.upper = upper
        self.bow = bow
        self.cane = cane
        self.confetti = confetti
        number = GlassCounter(renderer.typesetter, title: title, value: Double(count), isAmount: false, unit: unit, unitHeight: UNIT_HEIGHT) {
            format(Int($0.rounded()))
        }
    }

    var taps: [GlassTap] {
        number.taps + [
            GlassTap(time: FALL_DURATION, feel: .landing, strength: LANDING_STRENGTH.lower),
            GlassTap(time: UPPER_START + FALL_DURATION, feel: .landing, strength: LANDING_STRENGTH.upper),
        ]
    }

    func frame(at moment: GlassMoment, on board: GlassBoard) -> GlassFrame {
        var frame = GlassFrame()
        frame.addBackdrop(at: moment, on: board.screen)
        frame.addTurnable(on: GROUND, at: moment) { frame in
            frame.add(GlassBody(mesh: bank, pose: GROUND.placing(GlassPose(scale: moment.spring(from: 0))), tint: .snow, surface: .snow))
            let top = Float(board.screen.maxY) + DROP_MARGIN, landing = moment.time - FALL_DURATION
            // The lower box shakes again under the upper one
            let shake = 3.5 * settling(landing, period: 0.36, damping: 5) - (moment.time < UPPER_START + FALL_DURATION ? 0 : 1)
                * 1.6 * settling(moment.time - UPPER_START - FALL_DURATION, period: 0.3, damping: 6)
            let ground = GROUND.placing(GlassPose(LOWER_PLACE + SIMD3(0, drop(from: top - GROUND.position.y, at: moment.time), 0), yaw: LOWER_YAW, roll: shake))
            frame.add(lower.bodies(at: ground))
            if moment.time > UPPER_START {
                let height = lower.height + drop(from: top - ground.position.y, at: moment.time - UPPER_START)
                let roll = 4 * settling(moment.time - UPPER_START - FALL_DURATION, period: 0.34, damping: 6)
                let pose = ground.placing(GlassPose(SIMD3(UPPER_SHIFT.x, height, UPPER_SHIFT.y), yaw: UPPER_YAW, roll: roll))
                frame.add(upper.bodies(at: pose))
                let place = SIMD3(0, upper.height + RIBBON_LIFT * UPPER_SIZE.x, 0)
                frame.add(GlassBody(mesh: bow, pose: pose.placing(GlassPose(place, scale: BOW_SIZE * UPPER_SIZE.x)), tint: .pearl, surface: .pearl))
            }
            frame.add(cane.bodies(on: GROUND, from: Float(board.screen.maxY), at: moment.time - CANE_START))
            frame.add(confetti.bodies(on: GROUND, at: moment.time))
            addSplash(at: landing, to: &frame)
        }
        frame.addSnowfall(at: moment, on: board.screen)
        number.add(to: &frame, at: moment, on: board)
        return frame
    }

    /// How far over its place a box is `elapsed` seconds after it has started to fall from `height`
    private func drop(from height: Float, at elapsed: TimeInterval) -> Float {
        let share = Float(min(1, elapsed / FALL_DURATION))
        return height * (1 - share * share)
    }

    /// The snow that the lower box throws up `elapsed` seconds after its landing
    private func addSplash(at elapsed: TimeInterval, to frame: inout GlassFrame) {
        guard elapsed > 0, elapsed < SPLASH_DURATION else { return }
        let share = Float(elapsed / SPLASH_DURATION)
        frame.add((0..<SPLASH_COUNT).map { index in
            let across = 2 * (Float(index) + 0.5) / Float(SPLASH_COUNT) - 1, vigor = 0.6 + 0.4 * sin(Float(index) * 2.4)
            let place = SIMD3(across * (110 + 80 * share), 24 + 4 * share * (1 - share) * 90 * vigor, 80)
            return GlassLight(.dot, at: GROUND.point(place), size: (7 + 7 * vigor) * (1 - share), opacity: 0.9)
        })
    }
}

/// What confetti comes down on at a place of the ground, x and z
@MainActor private func floor(at place: SIMD2<Float>) -> Confetti.Floor {
    /// Whether it is over the lid of a box of `size` or no farther than `margin` from it
    func isOver(_ size: SIMD3<Float>, margin: Float, middle: SIMD2<Float>, yaw: Float) -> Bool {
        let angle = yaw * .pi / 180, way = place - middle, reach = SIMD2(size.x, size.z) / 2 + LID_REACH * size.x + margin
        let turned = SIMD2(cos(angle) * way.x - sin(angle) * way.y, sin(angle) * way.x + cos(angle) * way.y)
        return abs(turned.x) < reach.x && abs(turned.y) < reach.y
    }
    let middle = SIMD2(LOWER_PLACE.x, LOWER_PLACE.z)
    if isOver(UPPER_SIZE, margin: LEDGE_MARGIN, middle: middle + UPPER_SHIFT, yaw: LOWER_YAW + UPPER_YAW) { return .blocked }
    if isOver(LOWER_SIZE, margin: -LEDGE_MARGIN, middle: middle, yaw: LOWER_YAW) {
        return .height(LOWER_PLACE.y + LOWER_SIZE.y + (WALL + RIBBON_LIFT) * LOWER_SIZE.x)
    }
    if isOver(LOWER_SIZE, margin: LEDGE_MARGIN, middle: middle, yaw: LOWER_YAW) { return .blocked }
    if CandyCane.covers(place) { return .blocked }
    return BANK.height(at: place).map { .height($0) } ?? .none
}

/// A closed box in foil with a ribbon, one wide in its meshes, as the print of the foil is made for that
@MainActor private struct Present {
    /// How high the top of its lid is, in points
    let height: Float
    private let width: Float
    private let foil: GlassTint
    private let box: GlassMesh
    private let lid: GlassMesh
    /// The parts of the ribbon in the box's and in the lid's own space
    private let boxRibbon: [(mesh: GlassMesh, pose: GlassPose)]
    private let lidRibbon: [(mesh: GlassMesh, pose: GlassPose)]

    /// `size` is that of the box without its lid, in points
    init?(_ size: SIMD3<Float>, foil: GlassTint, device: MTLDevice) {
        let boxSize = size / size.x, lidSize = SIMD3(1 + 2 * LID_REACH, LID_HEIGHT, boxSize.z + 2 * LID_REACH)
        guard let box = openBox(boxSize, device: device), let lid = openBox(lidSize, device: device),
              let boxRibbon = ribbon(of: boxSize, isLid: false, device: device),
              let lidRibbon = ribbon(of: lidSize, isLid: true, device: device) else { return nil }
        height = size.y + WALL * size.x
        width = size.x
        self.foil = foil
        self.box = box
        self.lid = lid
        self.boxRibbon = boxRibbon
        self.lidRibbon = lidRibbon
    }

    /// The box whose bottom is at `pose`
    func bodies(at pose: GlassPose) -> [GlassBody] {
        // The lid is a box turned over
        let foot = pose.placing(GlassPose(scale: width)), top = pose.placing(GlassPose(SIMD3(0, height, 0), roll: 180, scale: width))
        let ribbons = boxRibbon.map { ($0.mesh, foot.placing($0.pose)) } + lidRibbon.map { ($0.mesh, top.placing($0.pose)) }
        return [(box, foot), (lid, top)].map { GlassBody(mesh: $0, pose: $1, tint: foil, surface: .wrapping) }
            + ribbons.map { GlassBody(mesh: $0, pose: $1, tint: .pearl, surface: .pearl) }
    }
}

/// A box of `size` without a top, standing on the origin
@MainActor private func openBox(_ size: SIMD3<Float>, device: MTLDevice) -> GlassMesh? {
    let edge: Float = 0.004, rim = WALL / 2
    // How far inside the box's outline and how high each ring is: up the outer side, over the rim and down to the inner bottom
    let turns = (0...8).map { step -> SIMD2<Float> in
        let angle = Float(step) / 8 * .pi
        return SIMD2(rim * (1 - cos(angle)), size.y - rim + rim * sin(angle))
    }
    let section = [SIMD2(0.45 * size.z, 0), SIMD2(2 * edge, 0), SIMD2(0, 2 * edge), SIMD2(0, 4 * edge), SIMD2(0, size.y - 2 * rim)] + turns
        + [SIMD2(WALL, size.y - 2 * rim), SIMD2(WALL, WALL + 2 * edge), SIMD2(WALL + 2 * edge, WALL), SIMD2(0.45 * size.z, WALL)]
    return GlassMesh.surface(through: section.map { ring in
        outline(width: size.x - 2 * ring.x, depth: size.z - 2 * ring.x, corner: max(0.002, CORNER - ring.x)).map { SIMD3($0.x, ring.y, $0.y) }
    }, device: device)
}

/// A rectangle with round corners from the right end of the front around to the right, as points of x and z
private func outline(width: Float, depth: Float, corner: Float) -> [SIMD2<Float>] {
    let steps = 8, half = SIMD2(width, depth) / 2 - corner
    var points: [SIMD2<Float>] = []
    for (index, sign) in [SIMD2<Float>(1, 1), SIMD2(1, -1), SIMD2(-1, -1), SIMD2(-1, 1)].enumerated() {
        for step in 0...steps {
            let angle = (Float(index) + Float(step) / Float(steps)) * .pi / 2
            points.append(half * sign + corner * SIMD2(sin(angle), cos(angle)))
        }
    }
    return points
}

/// The ribbon over the walls of an open box of `size`, and under its bottom where that is the top of a lid
@MainActor private func ribbon(of size: SIMD3<Float>, isLid: Bool, device: MTLDevice) -> [(mesh: GlassMesh, pose: GlassPose)]? {
    let depth = WALL + 2 * RIBBON_LIFT, height = size.y + 2 * RIBBON_LIFT, rim = 0.45 * depth
    guard let upright = GlassMesh.slab(size: SIMD3(RIBBON_WIDTH, height, depth), corner: rim, rim: rim, device: device) else { return nil }
    let reach = SIMD2(size.x, size.z) / 2 - WALL / 2
    let walls = [SIMD3(0, 0, reach.y), SIMD3(0, 0, -reach.y), SIMD3(reach.x, 0, 0), SIMD3(-reach.x, 0, 0)].enumerated().map { index, place in
        (upright, GlassPose(place + SIMD3(0, size.y / 2, 0), yaw: index < 2 ? 0 : 90))
    }
    guard isLid else { return walls }
    guard let along = GlassMesh.slab(size: SIMD3(RIBBON_WIDTH, size.z + 2 * RIBBON_LIFT, depth), corner: rim, rim: rim, device: device),
          let across = GlassMesh.slab(size: SIMD3(RIBBON_WIDTH, size.x + 2 * RIBBON_LIFT, depth), corner: rim, rim: rim, device: device) else { return nil }
    var turned = GlassPose(SIMD3(0, WALL / 2, 0), pitch: 90)
    turned.rotation = simd_quatf(angle: .pi / 2, axis: SIMD3(0, 1, 0)) * turned.rotation
    return walls + [(along, GlassPose(SIMD3(0, WALL / 2, 0), pitch: 90)), (across, turned)]
}
