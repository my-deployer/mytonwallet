import CoreGraphics
import Metal
import simd

private let RADIUS: Float = 134
/// The snow on the coin, with the ornament's cap in the fold between its swells
@MainActor private let SNOW = GlassSnowbank(depth: -3, swells: [
    (SIMD2(0, 0), SIMD2(48, 22), 13.5), (SIMD2(-41, 1), SIMD2(37, 21.5), 18), (SIMD2(39, 0), SIMD2(36, 19.5), 14.5),
])
private let TURN_DURATION = 1.7

/// In the coin's own points over its middle: the cap, which stands in the snow, and the eyelet over it
private let CAP_HEIGHT: Float = 138
private let CAP_RADIUS: Float = 18
private let EYELET_HEIGHT: Float = 171
private let EYELET_RADIUS: Float = 10
/// Where the string is tied, over the top of any screen
private let KNOT_HEIGHT: Float = 640
private let STRING_OPACITY: Float = 0.6

/// A large coin with snow on its edge, hung as an ornament. It comes down on its string and turns around once on the way.
@MainActor final class YearRecapFinaleCoin {
    static let radius = RADIUS
    /// How far over the coin's middle its eyelet ends, at the full size
    static let top = EYELET_HEIGHT + EYELET_RADIUS

    private let coin: GlassMesh
    private let snow: GlassMesh
    private let hanger: YearRecapHanger
    private let picture: MTLTexture
    private let rim: GlassTint

    /// `logo` covers both faces of the coin
    init?(renderer: GlassRenderer, logo: CGImage) {
        let device = renderer.device
        guard let coin = GlassMesh.coin(device: device),
              let snow = GlassMesh.heap(SNOW, device: device),
              let hanger = YearRecapHanger(device: device), let picture = renderer.picture(logo) else { return nil }
        self.coin = coin
        self.snow = snow
        self.hanger = hanger
        self.picture = picture
        rim = GlassTint(edgeOf: logo) ?? .blue
    }

    /// The middle of the coin hangs at `height` on the board, on a string that fades out toward the `top` of the screen
    func add(to frame: inout GlassFrame, at moment: GlassMoment, height: Float, scale: Float, top: Float) {
        let turn = 360 * (moment.progress(from: 0, duration: TURN_DURATION) - 1)
        let drop = (KNOT_HEIGHT - height) * settling(moment.time, period: 1.5, damping: 4.8)
        let swing = 1.6 * settling(moment.time, period: 2.6, damping: 0.9) + 0.9 * moment.sway(4.4)
        let knot = GlassPose(SIMD3(0, KNOT_HEIGHT + drop, 0), roll: swing)
        let pose = knot.placing(GlassPose(SIMD3(0, height - KNOT_HEIGHT, 0), yaw: turn - 14 + 9 * moment.sway(5.6) + moment.turn.x,
                                               pitch: 8 + moment.turn.y, roll: swing, scale: scale))
        let coinPose = pose.placing(GlassPose(scale: RADIUS))
        // While the coin is over the screen, so is a short piece of the string
        let end = pose.point(SIMD3(0, Self.top, 0)), share = min(1, max(0.1, (top - end.y) / (knot.position.y - end.y)))
        let start = simd_mix(end, knot.position, SIMD3(repeating: share))
        frame.add(GlassLine(points: [start, end], width: 1.5, glow: 0.08, opacity: STRING_OPACITY, startOpacity: 0))
        frame.add([
            hanger.eyelet(on: pose, at: EYELET_HEIGHT, radius: EYELET_RADIUS),
            hanger.cap(on: pose, at: CAP_HEIGHT, radius: CAP_RADIUS),
            GlassBody(mesh: coin, pose: coinPose, tint: rim, surface: .enamel, picture: picture),
            GlassBody(mesh: snow, pose: coinPose, tint: .snow, surface: .snow),
        ])
    }
}
