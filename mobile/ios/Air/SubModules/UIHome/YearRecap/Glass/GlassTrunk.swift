import Foundation
import Metal
import simd

/// The roots around the y axis: at which angle from the front to the right each one lies, how far it goes out of the trunk and
/// how high it starts to, in points
private let ROOTS: [(angle: Float, reach: Float, height: Float)] = [
    (-1.42, 4.0, 26), (-0.24, 4.0, 21), (1.16, 4.0, 25), (2.36, 3.8, 24), (3.54, 3.6, 24),
]
/// The ridges: at which angle each one is at the top, the root it runs down into, how far beside the root's middle it gets
/// there, in radians, how wide it is, as a share of the others, and how far it stands out of them, in points
private let RIDGES: [(angle: Float, root: Int, side: Float, width: Float, lift: Float)] = [
    (-1.72, 0, -0.10, 1, 0), (-1.15, 0, 0.12, 1, 0),
    (-0.58, 1, -0.12, 1.05, 0.1), (-0.01, 1, 0.13, 0.95, -0.2),
    (0.56, 2, -0.14, 1.05, 0.1), (1.12, 2, 0.10, 1, 0),
    (1.70, 3, -0.12, 1, 0), (2.30, 3, 0.12, 1, 0),
    (2.88, 4, -0.20, 1, 0), (3.46, 4, 0, 1, 0), (4.04, 4, 0.20, 1, 0),
]
/// In points: how wide a ridge is to each side, how far down it goes there, and how softly two of them meet
private let RIDGE_WIDTH: Float = 4.2
private let RIDGE_DEPTH: Float = 2.2
private let RIDGE_SOFTNESS: Float = 0.22
/// How wide the ridges get in a root, where they lie over each other
private let ROOT_WIDTH: Float = 1.08
/// How deep the wood is under the backs of the ridges and, at the foot, between the roots
private let FOLD_DEPTH: Float = 3
private let FOOT_DEPTH: Float = 2.6
/// How far to its sides a place looks for what hides the light from it, in points
private let FOLD_REACHES: [Float] = [1.5, 3, 5, 8]

extension GlassMesh {
    /// The trunk of an old fir from the ground up, in points: thick ridges run down it, gather and spread into roots.
    /// The snow hides its foot, which stays open.
    ///
    /// A normal is as long as its place is open, from 0 deep in a fold to 1: see `GlassSurface.folds`.
    static func trunk(radius: Float, length: Float, device: MTLDevice) -> GlassMesh? {
        let segments = 160, step = 2 * Float.pi / Float(segments)
        // Only a few rings where the lowest boughs hide them
        let heights = Array(stride(from: Float(0), to: 54, by: 1)) + [54, 62, 74, length]
        let reaches = heights.map { height in (0..<segments).map { trunkReach(at: Float($0) * step, height: height, radius: radius) } }
        var data: [Float] = []
        var triangles: [UInt32] = []
        for (ring, height) in heights.enumerated() {
            let below = max(ring - 1, 0), above = min(ring + 1, heights.count - 1)
            for segment in 0..<segments {
                let angle = Float(segment) * step, out = SIMD3(sin(angle), 0, cos(angle)), right = SIMD3(cos(angle), 0, -sin(angle))
                func reach(_ aside: Int) -> Float { reaches[ring][(segment + aside + segments) % segments] }
                let aroundSlope = (reach(1) - reach(-1)) / (2 * step * reach(0))
                let upSlope = (reaches[above][segment] - reaches[below][segment]) / (heights[above] - heights[below])
                /// How much of the light from one side what rises there hides
                func shade(_ side: Int) -> Float {
                    let slope = FOLD_REACHES.map { (reach(side * Int(($0 / radius / step).rounded())) - reach(0)) / $0 }.max()!
                    return max(0, slope) / (1 + slope * slope).squareRoot()
                }
                let openness = 1 - 0.45 * (shade(-1) + shade(1))
                let point = out * reach(0) + SIMD3(0, height, 0), normal = simd_normalize(out - right * aroundSlope - SIMD3(0, upSlope, 0)) * openness
                data.append(contentsOf: [point.x, point.y, point.z, normal.x, normal.y, normal.z])
                let a = UInt32(ring * segments + segment), b = UInt32(ring * segments + (segment + 1) % segments), next = UInt32(segments)
                // The last ring is closed with a cap
                triangles.append(contentsOf: ring == above ? [a, b, UInt32(heights.count * segments)] : [a, b, a + next, b, b + next, a + next])
            }
        }
        data.append(contentsOf: [0, length, 0, 0, 1, 0])
        return GlassMesh(vertices: data, triangles: triangles, device: device)
    }
}

/// How far from the y axis the trunk's surface is
private func trunkReach(at angle: Float, height: Float, radius: Float) -> Float {
    // A soft maximum of the ridges and of the wood under them
    var sum = exp(-mix(FOLD_DEPTH, FOOT_DEPTH, t: smoothstep(28, 4, height)) / RIDGE_SOFTNESS)
    for (index, ridge) in RIDGES.enumerated() {
        let root = ROOTS[ridge.root], gather = smoothstep(root.height + 6, 3, height)
        // The root goes out faster and faster, until it turns down into the snow
        let way = 1.9 * pow(max(0, 1 - height / root.height), 2.4), spread = way / pow(1 + pow(way, 4), 0.25)
        let wave = 0.05 * sin(0.11 * height + 2.4 * Float(index))
        let middle = mix(ridge.angle + wave, root.angle + ridge.side, t: gather), width = RIDGE_WIDTH * mix(ridge.width, ROOT_WIDTH, t: gather)
        let aside = abs(remainder(angle - middle, 2 * .pi)) * radius / width
        sum += exp((mix(ridge.lift, 0, t: gather) + root.reach * spread - RIDGE_DEPTH * pow(aside, 2.3)) / RIDGE_SOFTNESS)
    }
    return radius + RIDGE_SOFTNESS * log(sum)
}
