import CoreGraphics
import Foundation
import Metal
import simd

/// How far above the screen everything falls from
private let DROP_MARGIN: Float = 40

/// The middle of the snow, which the viewer looks at from a little above
private let GROUND = GlassPose(SIMD3(0, -101, 0), pitch: 11)
/// The large star stands on the two swells in the back, and the small ones lie on the four in front of them
@MainActor private let BANK = GlassSnowbank(swells: [
    (SIMD2(-58, -22), SIMD2(104, 50), 16), (SIMD2(74, -20), SIMD2(88, 48), 26),
    (SIMD2(-100, 32), SIMD2(70, 53), 23), (SIMD2(0, 52), SIMD2(53, 43), 20.5), (SIMD2(84, 43), SIMD2(49, 43), 22), (SIMD2(135, 6), SIMD2(43, 44), 18),
])

private let GOLD = GlassTint(light: SIMD3(1, 0.72, 0.09), dark: SIMD3(1, 0.70, 0.08), edge: SIMD3(1, 0.70, 0.08))
private let HALO = SIMD3<Float>(1, 0.80, 0.27)

/// The large star: its size, where the snow holds it, how far above that place its middle is and how it is turned, in degrees
private let STAR_RADIUS: Float = 166
private let STAR_FOOT = SIMD3<Float>(0, 0, -14)
private let STAR_HEIGHT: Float = 146
private let STAR_ROLL: Float = 7
private let STAR_YAW: Float = -16
private let STAR_FALL = 0.42
/// How hard the large star lands
private let LANDING_STRENGTH: Float = 0.85
/// How thick the snow on it is, in points, and how steep a side it stays on, from 0 to 1
private let STAR_SNOW: Float = 11
private let STAR_SNOW_STEEPNESS: Float = 0.30

/// The size of a star in its mesh. The points along a mesh's border are always as far apart, so a large one has rounder corners.
private let MESH_RADIUS: Float = 200
/// In shares of that: how far out its tips and its notches would be if they were sharp, and how round they are
private let TIP = (reach: Float(1.26), radius: Float(0.16))
private let NOTCH = (reach: Float(0.56), radius: Float(0.08))
/// The corners of the narrowing cut that the notch under the left arm runs on into, as in the sign of Telegram Stars
private let CUT: [(place: SIMD2<Float>, radius: Float)] = [
    (SIMD2(-0.62, -0.05), 0.26), (SIMD2(0.16, 0.06), 0.024), (SIMD2(-0.55, -0.31), 0.26),
]
/// Where its flat face starts and half its thickness
private let MESH_BEVEL: Float = 0.10
private let MESH_THICKNESS: Float = 0.17
/// How far the paper plane stands out of the star, and the tips of the star that it does not have: the top and the right foot
private let PLANE_HEIGHT: Float = 0.018
private let TIPS_BEHIND_PLANE: Set = [0, 6]
/// The sprinkles on the large star's face, in shares of its size: how long they are without their round ends, half their thickness,
/// and how far their middle lines are from one another, from the outline of what they lie on and from the plane beside it
private let SPRINKLE_LENGTH: Float = 0.048
private let SPRINKLE_RADIUS: Float = 0.019
private let SPRINKLE_GAP: Float = 0.065
private let SPRINKLE_MARGIN: Float = 0.085
private let SPRINKLE_PLANE_MARGIN: Float = 0.035
/// How far from the plane's edge over the right foot none lies on the plane, which slopes down there
private let SPRINKLE_SLOPE: Float = 0.13
/// The lowest place for the middle of one, over the stars that stand before its feet
private let SPRINKLE_BOTTOM: Float = -0.62
private let SPRINKLE_COLORS: [SIMD3<Float>] = [
    SIMD3(1, 0.42, 0.66), SIMD3(1, 1, 1), SIMD3(0.16, 0.56, 1), SIMD3(0.30, 0.86, 0.62), SIMD3(0.98, 0.24, 0.26), SIMD3(0.66, 0.46, 1),
]

/// The snow flying up from under the large star
private let SPLASH_COUNT = 22
private let SPLASH_DURATION = 0.75

/// The stars around it: where on the snow they lie, how far over it, how large they are and how they are turned, in degrees
private let PILE: [(place: SIMD2<Float>, lift: Float, radius: Float, yaw: Float, pitch: Float, roll: Float)] = [
    (SIMD2(-80, 66), 5, 24, 14, -46, -12), (SIMD2(73, 70), 3, 23, -10, -50, -12), (SIMD2(-6, 72), 5, 23, 6, -52, 8),
    (SIMD2(-132, 46), 9, 20, 30, -40, 34), (SIMD2(132, 28), 7, 20, -26, -36, 10),
]
private let PILE_START = 0.45
private let PILE_INTERVAL = 0.09
private let PILE_FALL = 0.45
/// How much nearer to the viewer they start, so that they pass the large one
private let PILE_APPROACH: Float = 90

/// The stars that keep falling behind the snow: how far to the side, how large they are and the share of the way they start at
private let SHOWER: [(x: Float, radius: Float, phase: Double)] = [
    (-132, 13, 0), (118, 15, 0.05), (-52, 11, 0.12), (70, 12, 0.18), (164, 11, 0.25), (-166, 14, 0.30), (14, 12, 0.36),
    (-98, 11, 0.43), (134, 13, 0.49), (-22, 12, 0.56),
]
private let SHOWER_START = 1.3
private let SHOWER_PERIOD = 6.5
private let SHOWER_DEPTH: Float = -110

/// The number of Telegram Stars under a large golden star with sprinkles, which has fallen into the snow with smaller ones around it
@MainActor final class YearRecapStarsArtwork: GlassArtwork {
    private let star: GlassMesh
    private let plane: GlassMesh
    private let snow: GlassMesh
    private let sprinkles: [GlassMesh]
    private let bank: GlassMesh
    private let number: GlassCounter

    /// `title` is over the number and the mark `unit` before it, and `format` makes the text of `count` and of the numbers it counts up through
    init?(renderer: GlassRenderer, title: String, count: Int, unit: CGImage?, format: @escaping (Int) -> String) {
        let device = renderer.device, outline = starOutline(), planeOutline = starOutline(withoutTips: TIPS_BEHIND_PLANE)
        guard let star = GlassMesh.plate(outline, bevel: MESH_BEVEL * MESH_RADIUS, thickness: MESH_THICKNESS * MESH_RADIUS, device: device),
              let plane = GlassMesh.plate(planeOutline, bevel: MESH_BEVEL * MESH_RADIUS,
                                          thickness: (MESH_THICKNESS + PLANE_HEIGHT) * MESH_RADIUS, device: device),
              let snow = GlassSnowcap.mesh(on: outline, depth: MESH_THICKNESS * MESH_RADIUS, thickness: STAR_SNOW * MESH_RADIUS / STAR_RADIUS,
                                           steepness: STAR_SNOW_STEEPNESS, device: device),
              let bank = BANK.mesh(device: device) else { return nil }
        self.star = star
        self.plane = plane
        self.snow = snow
        sprinkles = sprinkleLines(on: outline, plane: planeOutline).compactMap {
            GlassMesh.sticks(along: $0, radius: SPRINKLE_RADIUS * MESH_RADIUS, device: device)
        }
        self.bank = bank
        number = GlassCounter(renderer.typesetter, title: title, value: Double(count), isAmount: false, unit: unit) {
            format(Int($0.rounded()))
        }
    }

    var taps: [GlassTap] { number.taps + [GlassTap(time: STAR_FALL, feel: .landing, strength: LANDING_STRENGTH)] }

    func frame(at moment: GlassMoment, on board: GlassBoard) -> GlassFrame {
        var frame = GlassFrame()
        frame.addBackdrop(at: moment, on: board.screen)
        let top = Float(board.screen.maxY) + DROP_MARGIN
        addShower(from: top, at: moment, to: &frame)
        frame.addTurnable(on: GROUND, at: moment) { frame in
            frame.add(GlassBody(mesh: bank, pose: GROUND.placing(GlassPose(scale: moment.spring(from: 0))), tint: .snow, surface: .snow))
            addStar(from: top, at: moment, to: &frame)
            for index in PILE.indices { addPiled(index, from: top, at: moment, to: &frame) }
        }
        frame.addSnowfall(at: moment, on: board.screen)
        number.add(to: &frame, at: moment, on: board)
        return frame
    }

    private func addStar(from top: Float, at moment: GlassMoment, to frame: inout GlassFrame) {
        let fall = min(1, max(0, moment.time / STAR_FALL)), elapsed = moment.time - STAR_FALL
        let foot = GROUND.placing(GlassPose(STAR_FOOT + SIMD3(0, (top + STAR_RADIUS) * Float(1 - fall * fall), 0),
                                            roll: STAR_ROLL + 6 * settling(elapsed, period: 1.1, damping: 3.2) + 0.8 * moment.sway(5.6)))
        let pose = foot.placing(GlassPose(SIMD3(0, STAR_HEIGHT, 0), yaw: STAR_YAW + 5 * moment.sway(6.8), scale: STAR_RADIUS / MESH_RADIUS))
        let light = moment.progress(from: STAR_FALL, duration: 0.8)
        frame.add(GlassLight(.glow, at: foot.point(SIMD3(0, STAR_HEIGHT, -90)), size: 3.1 * STAR_RADIUS * light, color: HALO,
                             opacity: 0.30 + 0.04 * moment.sway(3.8)))
        frame.add([star, plane].map { GlassBody(mesh: $0, pose: pose, tint: GOLD, surface: .enamel) })
        frame.add(GlassBody(mesh: snow, pose: pose, tint: .snow, surface: .snow))
        frame.add(zip(sprinkles, SPRINKLE_COLORS).map { mesh, color in
            GlassBody(mesh: mesh, pose: pose, tint: GlassTint(light: color, dark: color, edge: color), surface: .enamel)
        })
        addSplash(at: elapsed, to: &frame)
    }

    /// The snow that the large star throws up `elapsed` seconds after its landing
    private func addSplash(at elapsed: TimeInterval, to frame: inout GlassFrame) {
        guard elapsed > 0, elapsed < SPLASH_DURATION else { return }
        let share = Float(elapsed / SPLASH_DURATION)
        frame.add((0..<SPLASH_COUNT).map { index in
            let across = 2 * (Float(index) + 0.5) / Float(SPLASH_COUNT) - 1, vigor = 0.6 + 0.4 * sin(Float(index) * 2.4)
            let place = SIMD3(across * (90 + 95 * share), 24 + 4 * share * (1 - share) * 105 * vigor, 40)
            return GlassLight(.dot, at: GROUND.point(place), size: (7 + 7 * vigor) * (1 - share), opacity: 0.9)
        })
    }

    private func addPiled(_ index: Int, from top: Float, at moment: GlassMoment, to frame: inout GlassFrame) {
        let look = PILE[index], start = PILE_START + PILE_INTERVAL * Double(index), side: Float = index.isMultiple(of: 2) ? 1 : -1
        let fall = min(1, max(0, (moment.time - start) / PILE_FALL)), elapsed = moment.time - start - PILE_FALL
        guard fall > 0 else { return }
        let away = Float(1 - fall * fall), rocking = 10 * settling(elapsed, period: 0.6, damping: 6)
        let height = (BANK.height(at: look.place) ?? 0) + look.lift + (top - GROUND.position.y) * away
        let place = SIMD3(look.place.x, height, look.place.y + PILE_APPROACH * away)
        let pose = GROUND.placing(GlassPose(place, yaw: look.yaw + side * 60 * away, pitch: look.pitch + rocking,
                                            roll: look.roll + side * 120 * away, scale: look.radius / MESH_RADIUS))
        frame.add([star, plane].map { GlassBody(mesh: $0, pose: pose, tint: GOLD, surface: .enamel) })
    }

    private func addShower(from top: Float, at moment: GlassMoment, to frame: inout GlassFrame) {
        for (index, look) in SHOWER.enumerated() {
            let way = (moment.time - SHOWER_START) / SHOWER_PERIOD - look.phase
            guard way > 0 else { continue }
            let share = Float(way.truncatingRemainder(dividingBy: 1)), bottom = GROUND.position.y - 10
            let turn = (index.isMultiple(of: 2) ? 220 : -220) * Float(way)
            let pose = GlassPose(SIMD3(look.x + 6 * moment.sway(3.3, phase: look.phase), mix(top, bottom, t: share), SHOWER_DEPTH),
                                 yaw: 50 * moment.sway(3.1, phase: look.phase), pitch: 14, roll: turn,
                                 scale: look.radius / MESH_RADIUS * (1 - smoothstep(0.93, 1, share)))
            frame.add([star, plane].map { GlassBody(mesh: $0, pose: pose, tint: GOLD, surface: .enamel) })
        }
    }
}

/// The outline of the sign of Telegram Stars around the origin. Where it has no tip, it goes straight from notch to notch.
private func starOutline(withoutTips missing: Set<Int> = []) -> CGPath {
    // From the top counter-clockwise, every other one a notch
    let corners = (0..<10).filter { !missing.contains($0) }.flatMap { index -> [(place: SIMD2<Float>, radius: Float)] in
        guard index != 3 else { return CUT }
        let angle = (0.5 + Float(index) / 5) * Float.pi, corner = index.isMultiple(of: 2) ? TIP : NOTCH
        return [(SIMD2(cos(angle), sin(angle)) * corner.reach, corner.radius)]
    }
    let points = corners.map { CGPoint(x: CGFloat($0.place.x * MESH_RADIUS), y: CGFloat($0.place.y * MESH_RADIUS)) }
    let path = CGMutablePath(), last = points[points.count - 1]
    path.move(to: CGPoint(x: (last.x + points[0].x) / 2, y: (last.y + points[0].y) / 2))
    for (index, corner) in corners.enumerated() {
        path.addArc(tangent1End: points[index], tangent2End: points[(index + 1) % points.count], radius: CGFloat(corner.radius * MESH_RADIUS))
    }
    path.closeSubpath()
    return path
}

/// Where sprinkles of each color lie on the face of a star and of the plane that stands out of it, none touching another or an edge
private func sprinkleLines(on star: CGPath, plane: CGPath) -> [[(from: SIMD3<Float>, to: SIMD3<Float>)]] {
    func border(of outline: CGPath, margin: Float) -> CGPath {
        outline.copy(strokingWithWidth: CGFloat(2 * margin * MESH_RADIUS), lineCap: .round, lineJoin: .round, miterLimit: 1)
    }
    let upper = plane.subtracting(border(of: plane, margin: SPRINKLE_MARGIN), using: .winding)
    let lower = star.subtracting(border(of: star, margin: SPRINKLE_MARGIN), using: .winding)
        .subtracting(plane.union(border(of: plane, margin: SPRINKLE_PLANE_MARGIN), using: .winding), using: .winding)
    func spot(_ point: SIMD2<Float>) -> CGPoint { CGPoint(x: CGFloat(point.x * MESH_RADIUS), y: CGFloat(point.y * MESH_RADIUS)) }
    var sprinkles = [[[SIMD2<Float>]]](repeating: [], count: SPRINKLE_COLORS.count)
    for index in 1...1200 {
        // The multiples of these numbers, without what is before the point, fill a cube evenly
        let seed = simd_fract(SIMD3<Float>(0.81917, 0.67104, 0.54970) * Float(index))
        let middle = SIMD2(seed.x, seed.y) * 2 - 1, half = SIMD2(cos(seed.z * .pi), sin(seed.z * .pi)) * SPRINKLE_LENGTH / 2
        let points = [middle - half, middle, middle + half]
        let isOnFace = [upper, lower].contains { face in points.allSatisfy { face.contains(spot($0)) } }
        let isFree = sprinkles.joined().joined().allSatisfy { other in points.allSatisfy { simd_distance($0, other) > SPRINKLE_GAP } }
        guard isOnFace, isFree, middle.y > SPRINKLE_BOTTOM else { continue }
        // Each gets the color whose nearest sprinkle is the farthest
        let distances = sprinkles.map { $0.map { simd_distance($0[1], middle) }.min() ?? .infinity }
        sprinkles[distances.indices.max { distances[$0] < distances[$1] } ?? 0].append(points)
    }
    func place(_ point: SIMD2<Float>) -> SIMD3<Float> {
        SIMD3(point, MESH_THICKNESS + (plane.contains(spot(point)) ? PLANE_HEIGHT : 0) + 0.6 * SPRINKLE_RADIUS) * MESH_RADIUS
    }
    // That edge goes from the notch between the feet to the one over the right foot
    let notches = [1.5, 1.9].map { SIMD2(cos($0 * Float.pi), sin($0 * Float.pi)) * NOTCH.reach }, way = simd_normalize(notches[1] - notches[0])
    func isOnSlope(_ point: SIMD2<Float>) -> Bool {
        let place = point - notches[0], height = way.x * place.y - way.y * place.x
        return (0...notches[1].x).contains(place.x) && (0..<SPRINKLE_SLOPE).contains(height)
    }
    return sprinkles.map { $0.filter { !isOnSlope($0[1]) }.map { (place($0[0]), place($0[2])) } }
}
