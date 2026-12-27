import CoreGraphics
import Foundation
import Metal
import simd

/// The tokens' radius, and how far from the middle of the ring they are, for two and for three of them
private let TOKEN_SIZES: [(radius: Float, distance: Float)] = [(88, 112), (63, 124)]
/// How far the tokens turn around as they change places, in degrees
private let TOKEN_TURN: Float = 180
/// The snow on the tokens, in another shape on each
@MainActor private let HEAPS = [
    GlassSnowbank(depth: -3, swells: [
        (SIMD2(-4, 0), SIMD2(54, 21), 10), (SIMD2(-16, 1), SIMD2(40, 22), 17), (SIMD2(44, 0), SIMD2(34, 19), 13), (SIMD2(-54, 0), SIMD2(26, 17.5), 10),
    ]),
    GlassSnowbank(depth: -3, swells: [
        (SIMD2(2, 0), SIMD2(54, 21), 10), (SIMD2(22, 1), SIMD2(42, 22), 16.5), (SIMD2(-45, 0), SIMD2(34, 19), 12.5), (SIMD2(57, 0), SIMD2(25, 17.5), 10.5),
    ]),
    GlassSnowbank(depth: -3, swells: [
        (SIMD2(0, 0), SIMD2(54, 21), 10), (SIMD2(3, 1), SIMD2(38, 22), 17), (SIMD2(-50, 0), SIMD2(31, 18), 11.5), (SIMD2(49, 0), SIMD2(31, 19), 13.5),
    ]),
]
/// How thick the snow on the star is, in its radii
private let STAR_SNOW: Float = 0.11
/// The size of a token's initials and the room for them, in shares of its radius
private let INITIALS_SIZE: Float = 0.93
private let INITIALS_ROOM: Float = 1.26
private let LAVENDER = GlassTint(light: SIMD3(0.80, 0.82, 1), dark: SIMD3(0.45, 0.42, 0.98), edge: SIMD3(0.53, 0.53, 1))
/// The ring has this many places even without tokens
private let LEAST_PLACE_COUNT = 2

/// The ring of tokens and of the arrows between them, turned a little so that its right side is nearer.
/// Angles on it run counter-clockwise from its right.
private let RING_PLACE = SIMD3<Float>(0, 42, 0)
private let RING_YAW: Float = -16
private let RING_PITCH: Float = 8
/// Where the first of two and of three tokens is when the ring looks best, in radians
private let REST_ANGLES: [Float] = [2.25, 1.45]
/// In radians a second
private let DRIFT_SPEED: Float = 0.05
private let ENTRANCE_START = 0.12
private let ENTRANCE_DURATION = 1.9
/// In radians
private let ENTRANCE_TURN: Float = 5
private let EXCHANGE_START = 2.9
private let EXCHANGE_DURATION = 1.5
/// The share of its size that the ring loses as it turns the fastest, so that the tokens stay on the screen
private let ENTRANCE_SQUEEZE: Float = 0.2
private let EXCHANGE_SQUEEZE: Float = 0.08

private let CYAN = GlassTint(light: SIMD3(0.80, 0.95, 1), dark: SIMD3(0.52, 0.82, 1), edge: SIMD3(0.40, 0.72, 1))
/// How far from the middle of the ring the arrows are
private let ARROW_DISTANCE: Float = 150
private let ARROW_WIDTH: Float = 9
private let ARROW_HEAD = SIMD2<Float>(29, 24)
private let ARROW_THICKNESS: Float = 5
/// How transparent an arrow gets toward its tail, and the share of its way that takes
private let TAIL_OPACITY: Float = 0.45
private let TAIL_SHARE: Float = 0.55
/// From a token's rim to where the arrow away from it starts, and to the tip of the arrow coming to it
private let TAIL_ROOM: Float = 13
private let HEAD_ROOM: Float = 13

/// The tokens swapped most often changing places along the arrows between them, over the number of swaps
@MainActor final class YearRecapSwapsArtwork: GlassArtwork {
    struct Token {
        /// Stand for the token until its logo has loaded
        let initials: String
        let loadLogo: () async -> CGImage?
    }

    private let renderer: GlassRenderer
    private let arrow: GlassMesh
    private let arrowFade: GlassFade
    private let coin: GlassMesh
    /// Snow of a different shape for each token
    private let heaps: [GlassMesh]
    /// Takes the place of a missing token
    private let star: GlassMesh
    private let starSnow: GlassMesh
    private let placeCount: Int
    private let size: (radius: Float, distance: Float)
    private let number: GlassCounter
    private let initials: [GlassText]
    private let tokens: [Token]
    private var logos: [Int: (picture: MTLTexture, rim: GlassTint)] = [:]

    /// `title` is over the number, `format` makes the text of `count` and of the numbers it counts up through, and `tokens` are
    /// three at most
    init?(renderer: GlassRenderer, title: String, count: Int, format: @escaping (Int) -> String, tokens: [Token]) {
        let device = renderer.device
        placeCount = max(LEAST_PLACE_COUNT, tokens.count)
        let size = TOKEN_SIZES[placeCount - LEAST_PLACE_COUNT], halfWay = .pi / Float(placeCount)
        /// The angle at a token between it and a point of the arrows' circle that is `room` away from its rim
        func angle(at room: Float) -> Float {
            let side = size.radius + room
            return acos((ARROW_DISTANCE * ARROW_DISTANCE + size.distance * size.distance - side * side) / (2 * ARROW_DISTANCE * size.distance))
        }
        heaps = (0..<placeCount).compactMap { GlassMesh.heap(HEAPS[$0], device: device) }
        let tail = halfWay - angle(at: TAIL_ROOM), tip = angle(at: HEAD_ROOM) - halfWay, solid = mix(tail, tip, t: TAIL_SHARE)
        arrowFade = GlassFade(start: ARROW_DISTANCE * SIMD2(cos(tail), sin(tail)), end: ARROW_DISTANCE * SIMD2(cos(solid), sin(solid)), opacity: TAIL_OPACITY)
        guard let arrow = GlassMesh.arrow(radius: ARROW_DISTANCE, from: tail, to: tip,
                                          width: ARROW_WIDTH, head: ARROW_HEAD, thickness: ARROW_THICKNESS, device: device),
              heaps.count == placeCount, let coin = GlassMesh.coin(device: device),
              let star = GlassMesh.star(device: device), let starSnow = GlassSnowcap.star(thickness: STAR_SNOW, device: device) else { return nil }
        self.renderer = renderer
        self.arrow = arrow
        self.coin = coin
        self.star = star
        self.starSnow = starSnow
        self.size = size
        self.tokens = tokens

        let typesetter = renderer.typesetter
        number = GlassCounter(typesetter, title: title, value: Double(count), isAmount: false) { format(Int($0.rounded())) }
        initials = tokens.map { token in
            let letters = CGFloat(INITIALS_SIZE * size.radius), width = typesetter.text(token.initials, size: letters).width
            return typesetter.text(token.initials, size: letters * CGFloat(min(1, INITIALS_ROOM * size.radius / width)))
        }
    }

    func load() async {
        let loads = tokens.map { token in Task { await token.loadLogo() } }
        for (index, load) in loads.enumerated() {
            guard let logo = await load.value, let picture = renderer.picture(logo) else { continue }
            logos[index] = (picture, GlassTint(edgeOf: logo) ?? LAVENDER)
        }
    }

    var taps: [GlassTap] { number.taps }

    func frame(at moment: GlassMoment, on board: GlassBoard) -> GlassFrame {
        var frame = GlassFrame()
        frame.addBackdrop(at: moment, on: board.screen)
        frame.addTurnable(on: GlassPose(RING_PLACE, pitch: RING_PITCH), at: moment) { addRing(to: &$0, at: moment) }
        // Under the number, so that no flake covers it
        frame.addSnowfall(at: moment, on: board.screen)
        number.add(to: &frame, at: moment, on: board)
        return frame
    }

    // MARK: - Ring

    /// Tokens and arrows taking turns. They whirl in, and later every token moves on to the next one's place.
    private func addRing(to frame: inout GlassFrame, at moment: GlassMoment) {
        let growth = moment.spring(from: ENTRANCE_START)
        let whirl = 1 - moment.progress(from: ENTRANCE_START, duration: ENTRANCE_DURATION)
        let exchange = smoothstep(0, 1, Float((moment.time - EXCHANGE_START) / EXCHANGE_DURATION))
        let squeeze = ENTRANCE_SQUEEZE * whirl.squareRoot() + EXCHANGE_SQUEEZE * sin(.pi * exchange)
        let ring = GlassPose(RING_PLACE + SIMD3(0, 4 * moment.sway(5), 0), yaw: RING_YAW + 5 * moment.sway(6.5),
                             pitch: RING_PITCH, scale: growth * (1 - squeeze))

        let step = 2 * .pi / Float(placeCount)
        let lead = REST_ANGLES[placeCount - LEAST_PLACE_COUNT] - DRIFT_SPEED * moment.drift
            + ENTRANCE_TURN * whirl + step * (1 - exchange)
        frame.add(GlassLight(.glow, at: RING_PLACE - SIMD3(0, 0, 90), size: 420 * growth, color: SIMD3(0.45, 0.78, 1), opacity: 0.22))
        for index in 0..<placeCount { addArrow(at: lead - step * (Float(index) + 0.5), on: ring, to: &frame) }
        for index in 0..<placeCount {
            let place = ring.point(ringPoint(lead - step * Float(index), distance: size.distance))
            addToken(index, at: place, scale: size.radius * ring.scale, turn: TOKEN_TURN * exchange, to: &frame, at: moment)
        }
    }

    /// An arrow with the middle of its way at `angle`
    private func addArrow(at angle: Float, on ring: GlassPose, to frame: inout GlassFrame) {
        frame.add(GlassBody(mesh: arrow, pose: ring.placing(GlassPose(roll: angle * 180 / .pi)), tint: CYAN, surface: .lacquer, fade: arrowFade))
    }

    private func addToken(_ index: Int, at place: SIMD3<Float>, scale: Float, turn: Float, to frame: inout GlassFrame,
                          at moment: GlassMoment) {
        let sway = moment.sway(4.4, phase: Double(index) / 3)
        let pose = GlassPose(place, yaw: 6 * sway - 12 + turn, pitch: 10, roll: 5 * sway, scale: scale)
        guard index < tokens.count else {
            frame.add([GlassBody(mesh: star, pose: pose, tint: .brass, surface: .brass), GlassBody(mesh: starSnow, pose: pose, tint: .snow, surface: .snow)])
            return
        }
        let logo = logos[index]
        frame.add([
            GlassBody(mesh: coin, pose: pose, tint: logo?.rim ?? LAVENDER, surface: .enamel, picture: logo?.picture),
            GlassBody(mesh: heaps[index], pose: pose, tint: .snow, surface: .snow),
        ])
        guard logo == nil else { return }
        let initialsPose = GlassPose(SIMD3(0, 0, GlassMesh.coinFace + 0.02), scale: 1 / size.radius)
        for face in [pose, pose.placing(GlassPose(yaw: 180))] {
            frame.add(GlassFigures(text: initials[index], pose: face.placing(initialsPose), depth: 5))
        }
    }
}

/// A point of the ring in its own space
private func ringPoint(_ angle: Float, distance: Float) -> SIMD3<Float> { SIMD3(cos(angle), sin(angle), 0) * distance }
