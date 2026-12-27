import CoreGraphics
import Foundation
import Metal
import simd

/// How far above the screen everything on a string drops in from
private let DROP_MARGIN: Float = 60

/// Half the width of a digit's line, where its flat face starts, half its thickness and how round its inner corners are
private let DIGIT_RADIUS: Float = 24
private let DIGIT_BEVEL: Float = 10
private let DIGIT_THICKNESS: Float = 13
private let DIGIT_FILLET: Float = 3
/// Between two points of a digit's line
private let LINE_STEP: Float = 2.8
/// Between two points of its arcs, in degrees
private let ARC_STEP: Float = 4
/// How far under its place a digit starts to grow
private let DIGIT_RISE: Float = 80
private let BLUE = enamel(SIMD3(0.10, 0.50, 1))
private let RED = enamel(SIMD3(0.98, 0.27, 0.24))
private let GREEN = enamel(SIMD3(0.16, 0.74, 0.38))
private let YELLOW = enamel(SIMD3(1, 0.76, 0.14))
private func enamel(_ color: SIMD3<Float>) -> GlassTint { GlassTint(light: color, dark: color, edge: color) }
/// The four digits row by row: the middle of each at rest, what it is turned by there, in degrees, and when it starts to grow.
/// The lower ones stand a little wider.
private let DIGITS: [(tint: GlassTint, place: SIMD3<Float>, yaw: Float, roll: Float, start: TimeInterval)] = [
    (BLUE, SIMD3(-81, 136, 0), 10, 4, 0.1), (RED, SIMD3(81, 136, 0), -8, -4, 0.25),
    (GREEN, SIMD3(-86, -76, 0), 8, -4, 0.4), (YELLOW, SIMD3(86, -76, 0), -8, 4, 0.55),
]
private let DIGIT_SCALE: Float = 0.92
/// The most the title under them takes
private let TITLE_WIDTH: Float = 300

/// How thick the snow on the top of a digit is, before the digit is scaled, and how steep a side it stays on, from 0 to 1
private let SNOW_THICKNESS: Float = 9
private let SNOW_STEEPNESS: Float = 0.2
/// In radii of what hangs on a string: how thick the snow on a bauble and on the star is
private let BAUBLE_SNOW: Float = 0.19
private let STAR_SNOW: Float = 0.17

private let CAP_RADIUS: Float = 5.6
private let EYELET_RADIUS: Float = 3.5
/// From a bauble to the top of the eyelet it hangs by
private let HOOK_LENGTH: Float = 14

private let LAVENDER = GlassTint(light: SIMD3(0.84, 0.74, 1), dark: SIMD3(0.48, 0.30, 0.98), edge: SIMD3(0.44, 0.28, 0.94))
/// Small baubles far behind the digits: where they are at rest, how large they are and when they drop in
private let BAUBLES: [(place: SIMD3<Float>, radius: Float, tint: GlassTint, start: TimeInterval)] = [
    (SIMD3(-193, 69, -90), 16, .red, 0.9), (SIMD3(193, 10, -90), 13, .green, 1), (SIMD3(0, -142, -90), 14, LAVENDER, 1.1),
]
private let STRING_LENGTH: Float = 60

/// The star in the middle of the four digits
private let STAR_PLACE = SIMD3<Float>(1, 38, -40)
private let STAR_RADIUS: Float = 20
private let STAR_START: TimeInterval = 0.6
private let STAR_EYELET: Float = 5
/// How deep the star's tip goes into its eyelet
private let STAR_TIP: Float = 2.4

/// The strings of lights behind the upper and the lower digits: their middles, how fast they rise to the sides, how much
/// they lean to the right and when they drop in
private let GARLANDS: [(place: SIMD3<Float>, rise: Float, tilt: Float, start: TimeInterval)] = [
    (SIMD3(0, 200, -70), 0.0015, -0.02, 0.2), (SIMD3(0, -22, -70), 0.0012, 0.15, 0.35),
]
private let BULB_SPACING: Float = 37
/// The outline of a lamp that hangs from the origin with its tip down, for a radius of 1
private let BULB_PROFILE: [SIMD2<Float>] = [SIMD2(0, -3.1), SIMD2(0.34, -2.9), SIMD2(0.8, -2.2), SIMD2(1, -1.45), SIMD2(0.9, -0.75),
                                            SIMD2(0.6, -0.2), SIMD2(0, 0)]
private let BULB_RADIUS: Float = 4
private let SOCKET_LENGTH: Float = 3
private let BULB_AMBER = GlassTint(light: SIMD3(1, 0.70, 0.20), dark: SIMD3(1, 0.52, 0.10), edge: SIMD3(0.98, 0.46, 0.06))
private let BULB_HEART = SIMD3<Float>(1, 0.96, 0.78)
/// Redder than it looks, as it adds to the blue of the sky
private let WARM_GLOW = SIMD3<Float>(1, 0.46, 0.10)

private let FIREWORKS = Fireworks(bursts: [
    .init(x: -96, y: 266, radius: 104, color: .roseSpark, heart: .goldSpark, start: 0.9),
    .init(x: 112, y: 290, radius: 86, color: .goldSpark, heart: .mintSpark, start: 1.2),
    .init(x: 0, y: 322, radius: 38, color: .mintSpark, heart: .iceSpark, start: 1.9),
    .init(x: 26, y: 284, radius: 112, color: .mintSpark, heart: .goldSpark, start: 2.7),
    .init(x: -134, y: 306, radius: 42, color: .goldSpark, heart: .roseSpark, start: 3.4),
    .init(x: 104, y: 270, radius: 104, color: .roseSpark, heart: .goldSpark, start: 4),
    .init(x: -84, y: 284, radius: 100, color: .goldSpark, heart: .roseSpark, start: 4.8),
    .init(x: 136, y: 318, radius: 40, color: .mintSpark, heart: .goldSpark, start: 5.3),
], period: 6)

/// The middle lines of the digits from 0 to 9, 152 tall, of round arcs and straight strokes
private let DIGIT_LINES: [[SIMD2<Float>]] = [
    arc(0, 26, 50, 50, from: 90, to: 180) + arc(0, -26, 50, 50, from: 180, to: 360) + arc(0, 26, 50, 50, from: 0, to: 84),
    [SIMD2(-28, 50)] + arc(6, 70, 6, 6, from: 130, to: 0) + [SIMD2(12, -76)],
    arc(0, 30, 46, 46, from: 172, to: -48) + arc(-38, -68, 8, 8, from: 132, to: 270) + [SIMD2(50, -76)],
    arc(0, 40, 42, 36, from: 158, to: -90) + arc(-12, 4, 0.5, 0.5, from: 90, to: 270) + arc(0, -36, 50, 40, from: 90, to: -156),
    [SIMD2(54, -45)] + arc(-38, -37, 8, 8, from: 270, to: 157) + arc(10, 64, 12, 12, from: 157, to: 0) + [SIMD2(22, -76)],
    [SIMD2(40, 76)] + arc(-26, 66, 10, 10, from: 90, to: 172) + arc(-37, 17, 6, 6, from: 172, to: 300) + arc(0, -26, 50, 50, from: 120, to: -152),
    SIX,
    [SIMD2(-46, 76)] + arc(34, 66, 10, 10, from: 90, to: -20) + [SIMD2(-8, -76)],
    arc(0, 40, 43, 36, from: 270, to: 624) + arc(0, -36, 50, 40, from: 84, to: -270),
    SIX.map { -$0 },
]
/// Runs down to the left into its ring and around it
private let SIX = (0..<16).map { step -> SIMD2<Float> in
    let t = Float(step) / 16, start = SIMD2<Float>(20, 76), bend = SIMD2<Float>(-49, 16), end = SIMD2<Float>(-49, -32)
    return start * (1 - t) * (1 - t) + bend * 2 * t * (1 - t) + end * t * t
} + arc(0, -32, 49, 44, from: 180, to: 540)

/// The only digit whose line closes on itself
private let LOOPED_DIGIT = 0

/// The year in thick enamel digits with a little snow on them, made as the coins of the other pages, which float in the air, two over two, with strings of lights,
/// small baubles and fireworks behind them and a large title below
@MainActor final class YearRecapCoverArtwork: GlassArtwork {
    private let digits: [(plate: GlassMesh, snow: GlassMesh)]
    private let hanger: YearRecapHanger
    private let ball: GlassMesh
    private let ballSnow: GlassMesh
    private let star: GlassMesh
    private let starSnow: GlassMesh
    private let bulb: GlassMesh
    private let title: [GlassText]

    /// `year` has four digits
    init?(renderer: GlassRenderer, year: String, title: String) {
        let device = renderer.device
        let digits = year.compactMap(\.wholeNumberValue).enumerated().compactMap { index, value -> (plate: GlassMesh, snow: GlassMesh)? in
            let isLoop = value == LOOPED_DIGIT, filled = filled(DIGIT_LINES[value], isLoop: isLoop)
            let middle = SIMD2((filled.map(\.x).min()! + filled.map(\.x).max()!) / 2, 0), line = filled.map { $0 - middle }
            guard let plate = GlassMesh.figure(along: line, isLoop: isLoop, radius: DIGIT_RADIUS, bevel: DIGIT_BEVEL,
                                               thickness: DIGIT_THICKNESS, fillet: DIGIT_FILLET, device: device),
                  let snow = GlassSnowcap.mesh(on: GlassMesh.outline(along: line, isLoop: isLoop, radius: DIGIT_RADIUS), depth: DIGIT_THICKNESS,
                                               thickness: SNOW_THICKNESS, steepness: SNOW_STEEPNESS, isOnlyOnTop: true, seed: index, device: device)
            else { return nil }
            return (plate, snow)
        }
        guard digits.count == DIGITS.count, let hanger = YearRecapHanger(device: device),
              let ball = GlassMesh.ball(device: device), let ballSnow = snowOnBall(device: device),
              let star = GlassMesh.star(device: device), let starSnow = GlassSnowcap.star(thickness: STAR_SNOW, device: device),
              let bulb = GlassMesh.revolution(GlassMesh.smooth(BULB_PROFILE, steps: 5), segments: 32, device: device) else { return nil }
        self.digits = digits
        self.hanger = hanger
        self.ball = ball
        self.ballSnow = ballSnow
        self.star = star
        self.starSnow = starSnow
        self.bulb = bulb
        self.title = renderer.typesetter.largeText(title, width: TITLE_WIDTH)
    }

    var taps: [GlassTap] { FIREWORKS.taps }

    func frame(at moment: GlassMoment, on board: GlassBoard) -> GlassFrame {
        var frame = GlassFrame()
        frame.addBackdrop(at: moment, on: board.screen)
        FIREWORKS.add(to: &frame, at: moment)
        for index in GARLANDS.indices { addGarland(index, at: moment, on: board.screen, to: &frame) }
        for index in BAUBLES.indices { addBauble(index, at: moment, on: board.screen, to: &frame) }
        addStar(at: moment, on: board.screen, to: &frame)
        for index in digits.indices { frame.add(digit(index, at: moment)) }
        frame.addLargeText(title, on: board.numberLine, at: moment, scale: board.numberScale)
        frame.addSnowfall(at: moment, on: board.screen)
        return frame
    }

    // MARK: - Behind the digits

    /// A string of lamps from edge to edge of the screen, which light up one after another
    private func addGarland(_ index: Int, at moment: GlassMoment, on screen: CGRect, to frame: inout GlassFrame) {
        let garland = GARLANDS[index], phase = 0.4 * Double(index), sway = 3 * moment.sway(5.2, phase: phase)
        let drop = (Float(screen.maxY) + DROP_MARGIN - garland.place.y) * (1 - moment.spring(from: garland.start))
        func point(_ x: Float) -> SIMD3<Float> {
            garland.place + SIMD3(x, drop + sway + (garland.rise * x + garland.tilt) * x, 0)
        }
        // One side of the screen is farther than the other beside a closed Duo's bar
        let bulbsAside = Int((Float(max(screen.maxX, -screen.minX)) / BULB_SPACING).rounded(.up)), end = Float(bulbsAside + 1) * BULB_SPACING
        frame.add(GlassLine(points: (-20...20).map { point(end * Float($0) / 20) }, width: 1.3, glow: 0.1, opacity: 0.7))
        var lights: [GlassLight] = []
        for bulbIndex in 0..<2 * bulbsAside {
            let seed = Double(bulbIndex)
            let socket = GlassPose(point((Float(bulbIndex - bulbsAside) + 0.5) * BULB_SPACING), roll: 5 * moment.sway(3.4, phase: phase + seed * 0.29))
                .placing(GlassPose(SIMD3(0, -SOCKET_LENGTH, 0)))
            let light = min(1, moment.spring(from: garland.start + 0.8 + 0.08 * seed)) * (0.86 + 0.14 * moment.sway(1.9, phase: phase + seed * 0.37))
            let heart = socket.point(SIMD3(0, -1.5 * BULB_RADIUS, 0))
            frame.add([
                GlassBody(mesh: bulb, pose: socket.placing(GlassPose(scale: BULB_RADIUS)), tint: BULB_AMBER, light: 0.9 * light),
                hanger.cap(on: socket, at: -1, radius: 0.75 * BULB_RADIUS),
            ])
            lights += [
                GlassLight(.glow, at: heart - SIMD3(0, 0, 8), size: 52, color: WARM_GLOW, opacity: 0.6 * light),
                GlassLight(.dot, at: heart + SIMD3(0, 0, 6), size: 8, color: BULB_HEART, opacity: light),
            ]
        }
        frame.add(lights)
    }

    private func addBauble(_ index: Int, at moment: GlassMoment, on screen: CGRect, to frame: inout GlassFrame) {
        let bauble = BAUBLES[index]
        let pose = hang(at: bauble.place, by: bauble.radius + HOOK_LENGTH, from: bauble.start, at: moment, on: screen, in: &frame)
        let eyeletHeight = bauble.radius + HOOK_LENGTH - EYELET_RADIUS
        frame.add([
            hanger.eyelet(on: pose, at: eyeletHeight, radius: EYELET_RADIUS),
            hanger.cap(on: pose, at: bauble.radius - 0.7, radius: CAP_RADIUS),
            GlassBody(mesh: ball, pose: pose.placing(GlassPose(scale: bauble.radius)), tint: bauble.tint, surface: .lacquer),
            // Seen from another side on each
            GlassBody(mesh: ballSnow, pose: pose.placing(GlassPose(yaw: 130 * Float(index), scale: bauble.radius)), tint: .snow, surface: .snow),
        ])
    }

    /// A golden star in the light between the digits
    private func addStar(at moment: GlassMoment, on screen: CGRect, to frame: inout GlassFrame) {
        let eyeletHeight = STAR_RADIUS + STAR_EYELET - STAR_TIP
        let pose = hang(at: STAR_PLACE, by: eyeletHeight + STAR_EYELET, from: STAR_START, at: moment, on: screen, in: &frame)
        frame.add(GlassLight(.glow, at: pose.position - SIMD3(0, 0, 30), size: 110, color: WARM_GLOW, opacity: 0.4 + 0.06 * moment.sway(2.4)))
        let starPose = pose.placing(GlassPose(yaw: 22 * moment.sway(5.6), scale: STAR_RADIUS))
        frame.add([
            hanger.eyelet(on: pose, at: eyeletHeight, radius: STAR_EYELET),
            GlassBody(mesh: star, pose: starPose, tint: .brass, surface: .brass),
            GlassBody(mesh: starSnow, pose: starPose, tint: .snow, surface: .snow),
        ])
    }

    /// Drops a string in from above the screen at `start` and returns where what hangs on it is: its middle comes to rest at
    /// `place`, and the string holds it `reach` above the middle
    private func hang(at place: SIMD3<Float>, by reach: Float, from start: TimeInterval, at moment: GlassMoment, on screen: CGRect,
                      in frame: inout GlassFrame) -> GlassPose {
        let elapsed = moment.time - start
        let drop = (Float(screen.maxY) + DROP_MARGIN - place.y) * settling(elapsed, period: 1.5, damping: 4.8)
        let swing = 5 * settling(elapsed, period: 1.9, damping: 1.1) + 2 * moment.sway(4.1 + 0.8 * start, phase: start)
        let knot = GlassPose(place + SIMD3(0, reach + STRING_LENGTH + drop, 0), roll: swing)
        frame.add(GlassLine(points: [knot.position, knot.point(SIMD3(0, -STRING_LENGTH, 0))], width: 1.2, glow: 0.15, startOpacity: 0))
        return knot.placing(GlassPose(SIMD3(0, -STRING_LENGTH - reach, 0)))
    }

    // MARK: - Digits

    /// A digit with its snow, which grows on its way up and stays afloat at its place, bobbing at its own pace
    private func digit(_ index: Int, at moment: GlassMoment) -> [GlassBody] {
        let look = DIGITS[index], elapsed = moment.time - look.start, phase = 0.27 * Double(index), side: Float = look.place.x < 0 ? 1 : -1
        let shortage = settling(elapsed, period: 2.2, damping: 3.4), rise = DIGIT_RISE * shortage
        let drift = SIMD3(1.5 * moment.sway(7.1, phase: phase + 0.2), 4 * moment.sway(4.4 + 0.35 * Double(index), phase: phase) - rise, 0)
        let pose = GlassPose(look.place + drift,
                             yaw: look.yaw + side * 70 * settling(elapsed, period: 2.4, damping: 2) + 5 * moment.sway(6.3, phase: phase),
                             roll: look.roll + side * 9 * settling(elapsed, period: 2.6, damping: 1.4) + 1.5 * moment.sway(5.2, phase: phase + 0.4),
                             scale: DIGIT_SCALE * (1 - shortage))
        return [GlassBody(mesh: digits[index].plate, pose: pose, tint: look.tint, surface: .enamel),
                GlassBody(mesh: digits[index].snow, pose: pose, tint: .snow, surface: .snow)]
    }
}

/// The snow on a ball of radius 1: a cap whose round border hangs lower at some places
@MainActor private func snowOnBall(device: MTLDevice) -> GlassMesh? {
    // Around the border from inside the ball, then over the top
    let section = (0...36).map { SIMD2(mix(-0.7, .pi / 2, t: Float($0) / 36), 0) }
    return GlassMesh.sculpture(section, segments: 72, device: device) { spot, angle in
        let share = cos(spot.x), polar = share * (0.98 + 0.12 * sin(2 * angle + 0.6) + 0.07 * sin(3 * angle + 2))
        let height = 0.4 + 0.6 * copysign((1 - pow(share, 7)).squareRoot(), spot.x)
        let radius = 1 + BAUBLE_SNOW * height * (1 + 0.3 * polar * sin(angle + 1))
        return radius * SIMD2(sin(polar), cos(polar))
    }
}

/// Points along an ellipse around (`x`, `y`) between two angles in degrees, counted counter-clockwise from its right
private func arc(_ x: Float, _ y: Float, _ radiusX: Float, _ radiusY: Float, from: Float, to: Float) -> [SIMD2<Float>] {
    let steps = Int((abs(to - from) / ARC_STEP).rounded(.up))
    return (0...steps).map { step in
        let angle = mix(from, to, t: Float(step) / Float(steps)) * .pi / 180
        return SIMD2(x + radiusX * cos(angle), y + radiusY * sin(angle))
    }
}

/// `line` with points along its straight strokes too
private func filled(_ line: [SIMD2<Float>], isLoop: Bool) -> [SIMD2<Float>] {
    let ends = isLoop ? line + [line[0]] : line
    let points = zip(ends, ends.dropFirst()).flatMap { from, to in
        let steps = Int((simd_distance(from, to) / LINE_STEP - 0.01).rounded(.up))
        return (0..<steps).map { simd_mix(from, to, SIMD2(repeating: Float($0) / Float(steps))) }
    }
    return isLoop ? points : points + [line[line.count - 1]]
}
