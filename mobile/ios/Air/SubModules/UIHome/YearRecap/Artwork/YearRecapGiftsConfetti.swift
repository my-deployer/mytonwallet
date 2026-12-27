import Foundation
import Metal
import simd

private let PIECE_COUNT = 330
/// When the pieces come in from above, in seconds of the page: those from before it are in the air as it opens. The shower then starts
/// over, for as long as the page is open.
private let SHOWER = (start: Float(-7), end: Float(6))
/// How high over the ground the pieces start, above the screen
private let START_HEIGHT: Float = 585
/// How far to each side they fall, and how far from the viewer and to them
private let WIDTH: Float = 212
private let DEPTHS = SIMD2<Float>(-150, 100)
/// Where the pieces fall that would hit the boxes: behind them, or every third one in front of them
private let DETOUR = (behind: Float(-150), front: Float(114))
/// In points a second
private let FALL_SPEED = SIMD2<Float>(82, 150)
/// How far the air carries a piece to the sides and to the viewer, and how high over its landing place it does so in full
private let FLUTTER = SIMD3<Float>(12, 0, 7)
private let FLUTTER_HEIGHT: Float = 160
/// In radians a second
private let SPIN = SIMD2<Float>(2.6, 5.4)
/// How long before its landing a piece starts to turn flat
private let SETTLING_DURATION: Float = 0.3
/// How high a piece lies over the snow, whose surface is uneven
private let REST_HEIGHT: Float = 2.5
/// Nothing lies on the ground before the boxes stand on it
private let FIRST_LANDING: Float = 1
/// Where a piece that misses the snow gets smaller and where it is gone
private let VANISHING = SIMD2<Float>(-4, -40)

/// The colors of the box's print and gold
private let TINTS = [
    GlassTint(light: SIMD3(1, 0.42, 0.72), dark: SIMD3(0.94, 0.08, 0.48), edge: SIMD3(0.74, 0.02, 0.36)),
    GlassTint(light: SIMD3(0.42, 0.95, 0.94), dark: SIMD3(0.04, 0.66, 0.74), edge: SIMD3(0.02, 0.46, 0.56)),
    GlassTint(light: SIMD3(1, 0.90, 0.48), dark: SIMD3(0.96, 0.66, 0.10), edge: SIMD3(0.76, 0.46, 0.04)),
    GlassTint(light: SIMD3(0.82, 0.62, 1), dark: SIMD3(0.52, 0.22, 0.96), edge: SIMD3(0.36, 0.10, 0.76)),
    GlassTint(light: SIMD3(1, 1, 1), dark: SIMD3(0.80, 0.87, 0.98), edge: SIMD3(0.64, 0.72, 0.88)),
]
/// The lengths of a scrap of paper and of a curl, in points
private let SCRAP_SIZE = SIMD2<Float>(9, 13)
private let CURL_SIZE = SIMD2<Float>(17, 23)
/// In a scrap's lengths: half of its width and how far it is bent
private let SCRAP_SHAPE = SIMD2<Float>(0.30, 0.13)
/// In a curl's lengths: half of its strip's width and the radius of its turns
private let CURL_SHAPE = SIMD2<Float>(0.10, 0.17)
private let CURL_TURNS: Float = 1.6
private let THICKNESS: Float = 0.024

/// Scraps of paper and foil that tumble down from above all the time and stay where they land
@MainActor struct Confetti {
    /// What is under a place of the ground
    enum Floor {
        case height(Float)
        /// Something that confetti cannot lie on
        case blocked
        case none
    }

    private struct Piece {
        let mesh: GlassMesh
        let tint: GlassTint
        let surface: GlassSurface
        let size: Float
        /// When it comes in for the first time, in seconds of the page
        let start: Float
        /// The place it comes down on, x and z
        let spot: SIMD2<Float>
        let fallSpeed: Float
        let phase: Float
        let spin: Float
        let axis: SIMD3<Float>
        let rest: simd_quatf
        /// How high it lies there, if there is anything to lie on
        let floor: Float?

        /// In seconds after its start
        var landing: Float { floor.map { (START_HEIGHT - $0) / fallSpeed } ?? .infinity }

        func place(at time: Float) -> SIMD3<Float> {
            let height = START_HEIGHT - fallSpeed * time, wave = SIMD3(sin(2.3 * time + phase), 0, sin(1.7 * time + 2 * phase))
            return SIMD3(spot.x, height, spot.y) + smoothstep(0, FLUTTER_HEIGHT, height - (floor ?? 0)) * FLUTTER * wave
        }
    }

    private let pieces: [Piece]

    /// `floor` is what a place of the ground, x and z, has under it
    init?(device: MTLDevice, floor: (SIMD2<Float>) -> Floor) {
        guard let scrap = GlassMesh.sheet(rows: 8, sides: 12, thickness: THICKNESS, device: device, middle: { across, along in
            SIMD3(SCRAP_SHAPE.x * across, along - 0.5, SCRAP_SHAPE.y * (1 - pow(2 * along - 1, 2)))
        }), let curl = GlassMesh.sheet(rows: 44, sides: 10, thickness: THICKNESS, device: device, middle: { across, along in
            let angle = CURL_TURNS * 2 * .pi * along
            return SIMD3(along - 0.5 + CURL_SHAPE.x * across, CURL_SHAPE.y * sin(angle), CURL_SHAPE.y * cos(angle))
        }) else { return nil }
        pieces = (0..<PIECE_COUNT).compactMap { index in
            // The multiples of these numbers, without what is before the point, fill a cube evenly
            let seed = simd_fract(SIMD3<Float>(0.81917, 0.67104, 0.54970) * Float(index + 1)), other = simd_fract(seed * 7.3)
            let isCurl = index % 6 == 5, sizes = isCurl ? CURL_SIZE : SCRAP_SIZE
            let axis = simd_normalize(SIMD3(1, 2 * other.y - 1, 2 * other.z - 1))
            var spot = SIMD2(WIDTH * (2 * seed.x - 1), mix(DEPTHS.x, DEPTHS.y, t: seed.y)), height: Float?
            switch floor(spot) {
            case .height(let floor): height = floor + REST_HEIGHT
            case .blocked: spot.y = index % 3 == 0 ? DETOUR.front : DETOUR.behind
            case .none: break
            }
            let piece = Piece(
                mesh: isCurl ? curl : scrap, tint: TINTS[Int(other.x * Float(TINTS.count))], surface: isCurl || other.z < 0.4 ? .brass : .paint,
                size: mix(sizes.x, sizes.y, t: other.z), start: mix(SHOWER.start, SHOWER.end, t: seed.z), spot: spot,
                fallSpeed: mix(FALL_SPEED.x, FALL_SPEED.y, t: other.y), phase: 2 * .pi * other.x,
                spin: mix(SPIN.x, SPIN.y, t: other.x) * (other.y < 0.5 ? 1 : -1), axis: axis,
                rest: GlassPose(yaw: 360 * other.y, pitch: isCurl ? 0 : -90 + 20 * (other.z - 0.5)).rotation, floor: height
            )
            return piece.start + piece.landing < FIRST_LANDING ? nil : piece
        }
    }

    /// The pieces at the `time` of the page over the `ground`
    func bodies(on ground: GlassPose, at time: TimeInterval) -> [GlassBody] {
        pieces.flatMap { piece in
            let age = Float(time) - piece.start, again = age.truncatingRemainder(dividingBy: SHOWER.end - SHOWER.start)
            // A piece that comes in again falls exactly onto itself, so those on the ground stay as many as they are
            let isFallingAgain = again < age && again < piece.landing
            return [body(of: piece, at: age, on: ground), isFallingAgain ? body(of: piece, at: again, on: ground) : nil].compactMap(\.self)
        }
    }

    /// The `piece` at `age` seconds after it came in, unless it is out of sight
    private func body(of piece: Piece, at age: Float, on ground: GlassPose) -> GlassBody? {
        let landing = piece.landing, time = min(age, landing)
        guard time > 0 else { return nil }
        let place = piece.place(at: time), size = piece.size * smoothstep(VANISHING.y, VANISHING.x, place.y)
        guard size > 0 else { return nil }
        var pose = GlassPose(place, scale: size)
        let tumbling = simd_quatf(angle: piece.phase + piece.spin * time, axis: piece.axis)
        pose.rotation = simd_slerp(tumbling, piece.rest, smoothstep(landing - SETTLING_DURATION, landing, time))
        // The shadow of a piece in the air is too small to look like more than dirt
        return GlassBody(mesh: piece.mesh, pose: ground.placing(pose), tint: piece.tint, surface: piece.surface, castsShadow: time == landing)
    }
}
