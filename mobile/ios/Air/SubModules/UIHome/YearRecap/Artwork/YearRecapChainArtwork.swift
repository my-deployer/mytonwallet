import CoreGraphics
import Foundation
import Metal
import simd

/// How far above the screen the globe falls from
private let DROP_MARGIN: Float = 40
private let FALL_DURATION = 0.4
/// How hard the globe lands
private let LANDING_STRENGTH: Float = 0.8

/// The middle of the snow, which the viewer looks at from a little above
private let GROUND = GlassPose(SIMD3(0, -89, 0), pitch: 11)
/// The globe presses down the first swell, and the others lie around it from the left to the right
@MainActor private let BANK = GlassSnowbank(depth: 4, swells: [
    (SIMD2(0, 0), SIMD2(122, 124), 15.5), (SIMD2(-112, -44), SIMD2(62, 50), 27), (SIMD2(-131, 34), SIMD2(49, 56), 18),
    (SIMD2(-66, 83), SIMD2(66, 46), 17.5), (SIMD2(34, 90), SIMD2(58, 41), 17), (SIMD2(118, 54), SIMD2(57, 52), 19), (SIMD2(127, -18), SIMD2(48, 56), 22),
])

/// How high over the ground the foot of the globe is, sunk into the snow
private let FOOT_HEIGHT: Float = 9
/// The outline of the turned wooden base from its foot up, points of radius and height
private let BASE_PROFILE: [SIMD2<Float>] = [
    SIMD2(0, 0), SIMD2(110, 0), SIMD2(114, 3), SIMD2(115, 9), SIMD2(113, 15), SIMD2(108, 18.5), SIMD2(100, 20), SIMD2(96, 24),
    SIMD2(94, 31), SIMD2(94.5, 38), SIMD2(97, 43), SIMD2(98, 46), SIMD2(102, 47), SIMD2(105, 50), SIMD2(105.5, 54), SIMD2(104, 57.5),
    SIMD2(100, 59), SIMD2(0, 60),
]
private let BASE_TINT = GlassTint(light: SIMD3(0.24, 0.48, 1), dark: SIMD3(0.08, 0.22, 0.76), edge: SIMD3(0.05, 0.14, 0.58))
private let ORANGE = GlassTint(light: SIMD3(1, 0.63, 0.24), dark: SIMD3(1, 0.42, 0.06), edge: SIMD3(1, 0.50, 0.12))
/// The outline of the brass band that holds the ball, in the same way
private let BAND_PROFILE: [SIMD2<Float>] = [
    SIMD2(94, 57), SIMD2(102, 58), SIMD2(103.5, 60), SIMD2(102, 62), SIMD2(100.5, 63), SIMD2(100.5, 67), SIMD2(103, 69),
    SIMD2(103, 72), SIMD2(100, 73), SIMD2(94, 72),
]

private let BALL_RADIUS: Float = 136
/// The middle of the ball over the foot of the base
private let BALL_HEIGHT: Float = 164
/// Where the ball ends inside the base, below its middle
private let BALL_FOOT: Float = 102
/// The snow inside, from the middle of the ball: how high its middle and its border at the glass are
private let FLOOR: Float = -66
private let FLOOR_BORDER: Float = -92
/// The first swell fills the ball up to the glass, and the coin stands in the second one
@MainActor private let FLOOR_SNOW = GlassSnowbank(swells: [
    (SIMD2(0, 0), SIMD2(97, 97), 19), (SIMD2(8, 16), SIMD2(64, 58), 30), (SIMD2(-44, 24), SIMD2(46, 48), 25),
    (SIMD2(55, 28), SIMD2(36, 42), 22.5),
])

private let COIN_RADIUS: Float = 87
private let COIN_PLACE = SIMD3<Float>(0, 14, 6)
/// The snow on the coin
@MainActor private let SNOW = GlassSnowbank(depth: -3, swells: [
    (SIMD2(2, 0), SIMD2(54, 21), 10), (SIMD2(17, 1), SIMD2(44, 22), 16.5), (SIMD2(-47, 0), SIMD2(33, 19), 12.5), (SIMD2(58, 0), SIMD2(25, 17.5), 10.5),
])

/// Where the firs stand, from the middle of the ball, how far they are turned, in degrees, and how high they are
private let FIRS: [(place: SIMD3<Float>, yaw: Float, height: Float)] = [(SIMD3(-69, -75, -16), 0, 86), (SIMD3(70, -75, -14), 20, 68)]

/// The baubles lying beside the globe: where on the ground their middles are, how large they are, how far they are turned, in
/// degrees, and for how many seconds the landing throws them up
private let BAUBLES: [(place: SIMD3<Float>, radius: Float, roll: Float, hop: Float, tint: GlassTint)] = [
    (SIMD3(-147, 29, 26), 17, 38, 0.29, ORANGE), (SIMD3(-124, 23.5, 58), 12, -52, 0.38, .green), (SIMD3(146, 24, 34), 14, -36, 0.34, .gold),
]

private let FLAKE_COUNT = 160
/// How far from the middle of the ball the flakes can be
private let FLAKE_REACH: Float = 129
/// The radius of the coin with its snow, which they go around
private let COIN_REACH: Float = 100

private let SPLASH_COUNT = 44
private let SPLASH_DURATION = 0.75

/// The network a person has used the most: its coin in a snow globe, which falls into the snow and whirls up the snow inside
@MainActor final class YearRecapChainArtwork: GlassArtwork {
    private let bank: GlassMesh
    private let base: GlassMesh
    private let band: GlassMesh
    private let ball: GlassMesh
    private let floor: GlassMesh
    private let coin: GlassMesh
    private let snow: GlassMesh
    private let fir: YearRecapSmallFir
    private let bauble: GlassMesh
    private let hanger: YearRecapHanger
    private let picture: MTLTexture
    private let rim: GlassTint
    private let number: GlassCounter

    /// `title` is over the `name` of the network, and `logo` covers both faces of its coin
    init?(renderer: GlassRenderer, title: String, name: String, logo: CGImage) {
        let device = renderer.device
        guard let bank = BANK.mesh(device: device),
              let base = GlassMesh.revolution(GlassMesh.smooth(BASE_PROFILE, steps: 6), device: device),
              let band = GlassMesh.revolution(GlassMesh.smooth(BAND_PROFILE, steps: 5), device: device),
              let ball = ballWall(device: device), let floor = FLOOR_SNOW.mesh(segments: 180, device: device), let coin = GlassMesh.coin(device: device),
              let snow = GlassMesh.heap(SNOW, device: device),
              let fir = YearRecapSmallFir(device: device), let bauble = GlassMesh.ball(device: device),
              let hanger = YearRecapHanger(device: device), let picture = renderer.picture(logo) else { return nil }
        self.bank = bank
        self.base = base
        self.band = band
        self.ball = ball
        self.floor = floor
        self.coin = coin
        self.snow = snow
        self.fir = fir
        self.bauble = bauble
        self.hanger = hanger
        self.picture = picture
        rim = GlassTint(edgeOf: logo) ?? .blue
        number = GlassCounter(renderer.typesetter, title: title, value: 0, isAmount: false) { _ in name }
    }

    var taps: [GlassTap] { [GlassTap(time: FALL_DURATION, feel: .landing, strength: LANDING_STRENGTH)] }

    func frame(at moment: GlassMoment, on board: GlassBoard) -> GlassFrame {
        var frame = GlassFrame()
        frame.addBackdrop(at: moment, on: board.screen)
        frame.addTurnable(on: GROUND, at: moment) { frame in
            let ground = GROUND.placing(GlassPose(scale: moment.spring(from: 0)))
            frame.add(GlassBody(mesh: bank, pose: ground, tint: .snow, surface: .snow))
            let fall = Float(min(1, moment.time / FALL_DURATION)), landing = moment.time - FALL_DURATION
            let top = Float(board.screen.maxY) + DROP_MARGIN - GROUND.position.y, shake = 4.5 * settling(landing, period: 0.5, damping: 5)
            let globe = GROUND.placing(GlassPose(SIMD3(0, FOOT_HEIGHT + top * (1 - fall * fall), 0), roll: shake))
            frame.add([
                GlassBody(mesh: base, pose: globe, tint: BASE_TINT, surface: .lacquer),
                GlassBody(mesh: band, pose: globe, tint: .brass, surface: .brass),
            ])
            addBaubles(on: ground, landing: landing, to: &frame)
            let middle = globe.placing(GlassPose(SIMD3(0, BALL_HEIGHT, 0)))
            addScene(at: middle, landing: landing, moment: moment, to: &frame)
            addFlakes(at: middle, elapsed: landing, to: &frame)
            frame.add(GlassBody(mesh: ball, pose: middle, tint: .clear, surface: .clear, castsShadow: false))
            addSplash(at: landing, to: &frame)
        }
        frame.addSnowfall(at: moment, on: board.screen)
        number.add(to: &frame, at: moment, on: board)
        return frame
    }

    /// The baubles in the snow, which hop as the globe lands beside them
    private func addBaubles(on ground: GlassPose, landing: TimeInterval, to frame: inout GlassFrame) {
        for look in BAUBLES {
            let place = look.place + SIMD3(0, hop(Float(landing), duration: look.hop), 0)
            let roll = look.roll + 14 * settling(landing, period: 0.7, damping: 5)
            let pose = ground.placing(GlassPose(place, pitch: 24, roll: roll))
            frame.add([
                hanger.eyelet(on: pose, at: 1.34 * look.radius, radius: 0.24 * look.radius),
                hanger.cap(on: pose, at: 0.92 * look.radius, radius: 0.34 * look.radius),
                GlassBody(mesh: bauble, pose: pose.placing(GlassPose(scale: look.radius)), tint: look.tint, surface: .lacquer),
            ])
        }
    }

    /// What stands inside the ball around `middle`
    private func addScene(at middle: GlassPose, landing: TimeInterval, moment: GlassMoment, to frame: inout GlassFrame) {
        let scene = middle.placing(GlassPose(yaw: -9 + 7 * moment.sway(7)))
        frame.add(GlassBody(mesh: floor, pose: scene.placing(GlassPose(SIMD3(0, FLOOR_BORDER, 0))), tint: .snow, surface: .snow))
        for look in FIRS { frame.add(fir.bodies(at: scene.placing(GlassPose(look.place, yaw: look.yaw, scale: look.height)))) }
        let roll = 5 * settling(landing, period: 0.62, damping: 4) - 5
        let foot = scene.placing(GlassPose(COIN_PLACE - SIMD3(0, COIN_RADIUS, 0), pitch: -7, roll: roll))
        let pose = foot.placing(GlassPose(SIMD3(0, COIN_RADIUS, 0), scale: COIN_RADIUS))
        frame.add(GlassBody(mesh: coin, pose: pose, tint: rim, surface: .enamel, picture: picture))
        frame.add(GlassBody(mesh: snow, pose: pose, tint: .snow, surface: .snow))
    }

    /// The snow inside, `elapsed` seconds after the landing has thrown it up. It whirls ever slower as it sinks.
    private func addFlakes(at middle: GlassPose, elapsed: TimeInterval, to frame: inout GlassFrame) {
        guard elapsed > 0 else { return }
        let time = Float(elapsed), whirl = 1 - exp(-1.1 * time), middleOfCoin = SIMD2(COIN_PLACE.x, COIN_PLACE.y)
        frame.add((0..<FLAKE_COUNT).compactMap { index -> GlassLight? in
            // The multiples of these numbers, without what is before the point, fill a cube evenly
            let seed = simd_fract(SIMD3<Float>(0.81917, 0.67104, 0.54970) * Float(index + 1))
            let other = simd_fract(SIMD3<Float>(0.75488, 0.56984, 0.41421) * Float(index + 1))
            let way = 0.75 * seed.x + time / mix(8, 20, t: other.x), rounds = Int(way), share = way - Float(rounds)
            // Half of it stays down once it has come there
            guard rounds == 0 || index.isMultiple(of: 2) else { return nil }
            // The snow is lower near the glass
            let height = (1 - exp(-mix(2, 7, t: other.y) * time)) * (1 - share), foot = mix(FLOOR, FLOOR_BORDER, t: 0.8 * seed.y)
            let y = mix(foot, 0.94 * FLAKE_REACH, t: height)
            let room = (FLAKE_REACH * FLAKE_REACH - y * y).squareRoot()
            let coin = max(0, COIN_REACH * COIN_REACH - pow(y - COIN_PLACE.y, 2)).squareRoot()
            let radii = SIMD2(mix(coin, room, t: 0.1 + 0.9 * seed.y), room * mix(0.4, 1, t: other.y))
            let angle = 2 * .pi * seed.z + (1.6 + 1.6 * other.y) * whirl + 0.10 * time + 0.12 * sin(1.3 * time + 9 * other.z)
            let place = SIMD3(radii.x * sin(angle), y, radii.y * cos(angle))
            // Fainter in front of the logo
            let apart = simd_distance(SIMD2(place.x, y), middleOfCoin) / COIN_RADIUS
            let clearness = 1 - 0.55 * smoothstep(0, 40, place.z) * smoothstep(1, 0.6, apart)
            let opacity = smoothstep(0, 0.08, height) * (rounds == 0 ? 1 : smoothstep(0, 0.08, share)) * clearness
            return GlassLight(.dot, at: middle.point(place), size: mix(2.4, 7, t: other.z * other.z), opacity: opacity)
        })
    }

    /// The snow that the globe throws up `elapsed` seconds after its landing
    private func addSplash(at elapsed: TimeInterval, to frame: inout GlassFrame) {
        guard elapsed > 0, elapsed < SPLASH_DURATION else { return }
        let share = Float(elapsed / SPLASH_DURATION)
        frame.add((0..<SPLASH_COUNT).map { index in
            // Away from the foot of the globe on all sides but the far one
            let angle = mix(-1.9, 1.9, t: Float(index) / Float(SPLASH_COUNT - 1))
            let seed = simd_fract(SIMD2<Float>(0.75488, 0.56984) * Float(index)), away = 124 + 72 * share * mix(0.4, 1, t: seed.x)
            let place = SIMD3(away * sin(angle), 12 + 4 * share * (1 - share) * mix(25, 125, t: seed.y), away * cos(angle))
            return GlassLight(.dot, at: GROUND.point(place), size: mix(6, 17, t: seed.x) * (1 - share), opacity: 0.9)
        })
    }
}

/// The ball around its middle, open where it goes into the base
@MainActor private func ballWall(device: MTLDevice) -> GlassMesh? {
    let start = asin(BALL_FOOT / BALL_RADIUS), steps = 60
    return GlassMesh.revolution((0...steps).map { step in
        let angle = mix(-start, .pi / 2, t: Float(step) / Float(steps))
        return SIMD2(cos(angle), sin(angle)) * BALL_RADIUS
    }, segments: 144, device: device)
}

/// How high something is `elapsed` seconds after it is thrown up for `duration`. It hops once more for half as long.
private func hop(_ elapsed: Float, duration: Float) -> Float {
    900 * max(0, elapsed * (duration - elapsed), (elapsed - duration) * (1.5 * duration - elapsed))
}
