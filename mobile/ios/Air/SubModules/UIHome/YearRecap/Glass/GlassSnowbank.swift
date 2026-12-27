import Foundation
import Metal
import simd

/// How round the border of a swell is, as a share of its height. The rest of its top is a low dome.
private let ROUNDNESS: Float = 0.68
/// The least that is, at which a swell is an ellipsoid
private let LEAST_FLATNESS: Float = 2
/// How far the snow goes down under its widest place, as a share of how high it rises over it
private let UNDERSIDE: Float = 0.75
/// How much wider the shade in a fold is than the fold itself, how far apart the slopes of its two sides are where it is the darkest,
/// and how long the normals are there. Their length is how open a place is.
private let SHADE_SPREAD: Float = 1.8
private let DEEPEST_SHADE: Float = 1
private let SHADE_OPENNESS: Float = 0.45
/// How far to both sides of a fold its swells round off into each other, in points
private let FOLD_SOFTNESS: Float = 4
/// How long the line is that the mesh is spread from, as a share of the snow's width
private let LINE_SHARE: Float = 0.62

/// A thick pillow of fresh snow: a few large swells that have grown into one another, with a full round border
@MainActor struct GlassSnowbank {
    /// Where the middle of a swell is on the ground, x and z, how far it goes to the sides and to the viewer, and how high it is
    /// over the widest place of the snow
    typealias Swell = (place: SIMD2<Float>, reach: SIMD2<Float>, height: Float)

    private let swells: [Swell]
    /// How far under the ground the widest place is
    private let depth: Float
    /// The square of a height over which two swells blend
    private let blend: Float
    private let meanHeight: Float

    init(depth: Float = 0, swells: [Swell]) {
        self.swells = swells
        self.depth = depth
        meanHeight = swells.reduce(0) { $0 + $1.height } / Float(swells.count)
        blend = FOLD_SOFTNESS * meanHeight
    }

    /// How high over the ground the snow is at a place of it, x and z, or nil where there is none
    func height(at place: SIMD2<Float>) -> Float? {
        let square = surface(at: place).square
        return square > 0 ? square.squareRoot() - depth : nil
    }

    /// The square of the height over the widest place, which is below 0 around the snow, its slope, and how much of the shade of a
    /// fold there is, from 0 to 1
    private func surface(at place: SIMD2<Float>) -> (square: Float, slope: SIMD2<Float>, shade: Float) {
        let parts = swells.map { swell -> (square: Float, slope: SIMD2<Float>) in
            let way = (place - swell.place) / swell.reach, share = max(1e-4, simd_length(way)), square = swell.height * swell.height
            let flatness = max(LEAST_FLATNESS, 2 * ROUNDNESS * swell.reach.min() / swell.height)
            return (square * (1 - pow(share, flatness)), -square * flatness * pow(share, flatness - 2) * way / swell.reach)
        }
        let top = parts.map(\.square).max()!
        /// How much the swells count together, the highest one fully and those under it less, the mean of their slopes and how far these
        /// are from it
        func mean(over blend: Float) -> (sum: Float, slope: SIMD2<Float>, spread: Float) {
            let weights = parts.map { exp(($0.square - top) / blend) }, sum = weights.reduce(0, +)
            let slope = zip(parts, weights).reduce(SIMD2<Float>.zero) { $0 + $1.0.slope * $1.1 } / sum
            let spread = zip(parts, weights).reduce(Float(0)) { $0 + simd_distance_squared($1.0.slope, slope) * $1.1 } / sum
            return (sum, slope, spread.squareRoot())
        }
        let (sum, slope, _) = mean(over: blend), spread = mean(over: SHADE_SPREAD * blend).spread
        return (top + blend * log(sum), slope, smoothstep(0, DEEPEST_SHADE, spread / meanHeight))
    }

    /// Where the snow ends on the `way` from `start`
    private func border(from start: SIMD2<Float>, on way: SIMD2<Float>) -> SIMD2<Float> {
        var inside: Float = 0, outside = swells.map { simd_length($0.place) + $0.reach.max() }.max()! * 1.2
        for _ in 0..<16 {
            let middle = (inside + outside) / 2
            if surface(at: start + way * middle).square > 0 { inside = middle } else { outside = middle }
        }
        return start + way * inside
    }

    func mesh(segments: Int = 270, device: MTLDevice) -> GlassMesh? {
        // From the middle of the bottom around the border to the middle of the top. Little of the bottom is seen.
        let turns = (-10...44).map { Float($0) / ($0 < 0 ? 10 : 44) * Float.pi / 2 }
        // The ways to the border fan out from a line across the snow and go almost straight to the front, so that each of them
        // crosses the border once, also where swells part
        let line = LINE_SHARE * swells.map { abs($0.place.x) + $0.reach.x }.max()!
        let ways = (0..<segments).map { segment -> (start: SIMD2<Float>, end: SIMD2<Float>) in
            let angle = Float(segment) / Float(segments) * 2 * Float.pi, start = SIMD2(line * sin(angle), 0)
            return (start, border(from: start, on: simd_normalize(SIMD2(pow(sin(angle), 3), cos(angle)))))
        }
        var data: [Float] = [], triangles: [UInt32] = []
        for turn in turns {
            let share = turn < 0 ? -UNDERSIDE : 1
            for (start, end) in ways {
                let place = start + (end - start) * cos(turn), (square, slope, shade) = surface(at: place), height = max(0, square).squareRoot()
                let normal = simd_normalize(SIMD3(-slope.x, 2 * height / share, -slope.y)) * mix(1, SHADE_OPENNESS, t: shade)
                data.append(contentsOf: [place.x, share * height - depth, place.y, normal.x, normal.y, normal.z])
            }
        }
        let sides = UInt32(segments)
        for ring in 0..<UInt32(turns.count - 1) {
            for side in 0..<sides {
                let a = ring * sides + side, b = ring * sides + (side + 1) % sides
                triangles.append(contentsOf: [a, b, a + sides, b, b + sides, a + sides])
            }
        }
        return GlassMesh(vertices: data, triangles: triangles, device: device)
    }
}
