import Foundation
import Metal
import simd

/// Where it sticks in the snow, leaning to the right
private let PLACE = SIMD3<Float>(116, 18, 50)
private let ROLL: Float = -12
private let YAW: Float = 14
private let RADIUS: Float = 6.4
/// How deep it is in the snow, how high its straight part is over it, how wide its hook bends and how far that comes down
private let DEPTH: Float = 10
private let HEIGHT: Float = 47
private let BEND: Float = 14.5
private let DROP: Float = 6.5
private let STRIPE = (pitch: Float(21.5), share: Float(0.46))
private let FLIGHT = 0.4
/// It flies in from over the screen: how much farther to the right and nearer to the viewer it is there, and how far over it
private let WAY = (right: Float(70), near: Float(90), margin: Float(60))
/// The snow it pushes up, half of which is under the surface
@MainActor private let HEAP = GlassSnowbank(depth: 3, swells: [(SIMD2(1, 2), SIMD2(18, 13), 6.5)])

/// A candy cane that flies in and sticks in the snow beside the boxes
@MainActor struct CandyCane {
    private let cane: GlassMesh
    private let stripe: GlassMesh
    private let heap: GlassMesh

    init?(device: MTLDevice) {
        guard let cane = GlassMesh.tube(PATH, radius: RADIUS, device: device),
              let stripe = GlassMesh.stripe(around: PATH, radius: RADIUS, pitch: STRIPE.pitch, share: STRIPE.share, device: device),
              let heap = HEAP.mesh(segments: 64, device: device) else { return nil }
        self.cane = cane
        self.stripe = stripe
        self.heap = heap
    }

    /// Whether it is over a place of the ground, x and z
    static func covers(_ place: SIMD2<Float>) -> Bool {
        abs(place.x - PLACE.x - BEND) < BEND + 2 * RADIUS && abs(place.y - PLACE.z) < 2 * RADIUS
    }

    /// The cane over the `ground`, `elapsed` seconds after it has started to fall from `top` on the screen
    func bodies(on ground: GlassPose, from top: Float, at elapsed: TimeInterval) -> [GlassBody] {
        guard elapsed > 0 else { return [] }
        let fall = Float(min(1, elapsed / FLIGHT)), landed = max(0, elapsed - FLIGHT)
        let way = SIMD3(WAY.right, top + WAY.margin - ground.position.y, WAY.near) * (1 - fall * fall)
        // It trembles after it has stuck
        let tremble = 9 * Float(exp(-6 * landed) * sin(24 * landed)), growth = Float(min(1, landed / 0.2))
        let pose = ground.placing(GlassPose(PLACE + way, yaw: YAW, roll: ROLL + tremble))
        return [
            GlassBody(mesh: cane, pose: pose, tint: .sugar, surface: .lacquer),
            GlassBody(mesh: stripe, pose: pose, tint: .red, surface: .lacquer),
            GlassBody(mesh: heap, pose: ground.placing(GlassPose(PLACE, scale: growth)), tint: .snow, surface: .snow,
                      castsShadow: false),
        ]
    }
}

/// Up the straight part of the cane, over its hook to the right and down to its tip. The snow's surface is at 0.
private let PATH: [SIMD3<Float>] = {
    let bend = (0...24).map { step -> SIMD3<Float> in
        let angle = Float(step) / 24 * .pi
        return SIMD3(BEND * (1 - cos(angle)), HEIGHT + BEND * sin(angle), 0)
    }
    return [SIMD3(0, -DEPTH, 0), SIMD3(0, HEIGHT / 2, 0)] + bend + [SIMD3(2 * BEND, HEIGHT - DROP, 0)]
}()
