import Foundation
import Metal
import simd

/// How much flatter than an ellipsoid the top of a pad is, from 0 up
private let FLATNESS: Float = 0.6
/// The square of a height over which two swells blend, in a pad's size
private let BLEND: Float = 0.045
/// How high over the slope the widest place of a pad is, in its size, and how far it goes down from there, as a share of how high
/// it rises over it
private let LIFT: Float = 0.20
private let UNDERSIDE: Float = 0.75
/// How long the normals are in the deepest fold between two swells. Their length is how open a place is.
private let FOLD_OPENNESS: Float = 0.55

/// A plump cushion of fresh snow on a slope: a swell or two grown into one another, with a full round border. A place in it is how
/// far to the right of its middle and how far down the slope from there it is.
struct GlassSnowPad {
    /// Its middle, how far it reaches to the sides and down the slope, and how high it is, in the pad's size
    private typealias Swell = (middle: SIMD2<Float>, reach: SIMD2<Float>, height: Float)

    /// The swells of pads of different shapes, of which boughs side by side take turns
    private static let SHAPES: [[Swell]] = [
        [(SIMD2(-0.20, 0.02), SIMD2(0.80, 0.60), 0.44), (SIMD2(0.55, 0.04), SIMD2(0.45, 0.46), 0.34)],
        [(SIMD2(0, 0), SIMD2(1, 0.62), 0.42)],
        [(SIMD2(0.28, 0.05), SIMD2(0.70, 0.64), 0.46), (SIMD2(-0.50, -0.05), SIMD2(0.50, 0.46), 0.34)],
        [(SIMD2(-0.05, 0.04), SIMD2(0.88, 0.70), 0.48)],
        [(SIMD2(-0.42, -0.02), SIMD2(0.56, 0.52), 0.38), (SIMD2(0.30, 0.04), SIMD2(0.68, 0.60), 0.44)],
    ]

    private let swells: [Swell]
    /// About half of its width on one bough
    private let size: Float

    init(shape: Int, size: Float) {
        swells = Self.SHAPES[shape % Self.SHAPES.count]
        self.size = size
    }

    /// How thick the snow is at a place, 0 around the pad
    func thickness(at place: SIMD2<Float>) -> Float {
        let square = surface(at: place / size).square
        return square > 0 ? (LIFT + square.squareRoot()) * size : 0
    }

    /// The square of the height over the widest place, which is below 0 around the pad, and how deep in a fold a place is, from 0 to 1
    private func surface(at place: SIMD2<Float>) -> (square: Float, fold: Float) {
        var sum: Float = 0, slope = SIMD2<Float>.zero, steepness: Float = 0
        for swell in swells {
            let way = (place - swell.middle) / swell.reach, share = simd_length_squared(way), top = swell.height * swell.height
            let weight = exp(top * (1 - share * (1 + FLATNESS * (share - 1))) / BLEND)
            let own = -2 * swell.height * (1 + FLATNESS * (2 * share - 1)) * way / swell.reach
            sum += weight
            slope += weight * own
            steepness += weight * simd_length_squared(own)
        }
        // The slopes of the swells are far apart in a fold
        return (BLEND * log(sum), smoothstep(0, 1, max(0, steepness / sum - simd_length_squared(slope / sum)).squareRoot()))
    }

    /// Where it is the highest between the upper and the lower border `aside` of its middle
    private func crest(at aside: Float) -> Float {
        var upper: Float = -1, lower: Float = 1
        for _ in 0..<14 {
            let third = (lower - upper) / 3
            if surface(at: SIMD2(aside, upper + third)).square > surface(at: SIMD2(aside, lower - third)).square { lower -= third } else { upper += third }
        }
        return (upper + lower) / 2
    }

    /// How far it goes from a place inside it
    private func border(from place: SIMD2<Float>, along way: SIMD2<Float>, atMost limit: Float) -> Float {
        var inside: Float = 0, outside = limit
        for _ in 0..<12 {
            let middle = (inside + outside) / 2
            if surface(at: place + way * middle).square > 0 { inside = middle } else { outside = middle }
        }
        return inside
    }

    /// The sections of its surface from left to right, each a ring from the lower border over the top and back under the snow: points
    /// of a place and the height over the slope there, and how open it is
    private func rings(sides: Int) -> [[(point: SIMD3<Float>, openness: Float)]] {
        let left = -end(on: -1), right = end(on: 1), count = 22
        return (0...count).map { step in
            let aside = mix(left, right, t: 0.5 - 0.5 * cos(Float(step) / Float(count) * .pi)), crest = crest(at: aside)
            let middle = SIMD2(aside, crest), isInside = surface(at: middle).square > 0
            let down = isInside ? border(from: middle, along: SIMD2(0, 1), atMost: 1.5) : 0
            let up = isInside ? border(from: middle, along: SIMD2(0, -1), atMost: 1.5) : 0
            return (0..<sides).map { side in
                let angle = Float(side) / Float(sides) * 2 * .pi
                let place = SIMD2(aside, crest + mix(-up, down, t: 0.5 + 0.5 * cos(angle))), (square, fold) = surface(at: place)
                let height = max(0, square).squareRoot() * (angle < .pi ? 1 : -UNDERSIDE)
                return (SIMD3(place.x, place.y, LIFT + height) * size, mix(1, FOLD_OPENNESS, t: fold))
            }
        }
    }

    /// How far it reaches to a side
    private func end(on side: Float) -> Float {
        var inside: Float = 0, outside: Float = 1.6
        for _ in 0..<12 {
            let middle = (inside + outside) / 2
            if surface(at: SIMD2(side * middle, crest(at: side * middle))).square > 0 { inside = middle } else { outside = middle }
        }
        return inside
    }

    /// Many pads in one mesh, their sections of so many `sides`. `slope` takes the number of a pad, a place in it and the height over
    /// the slope.
    @MainActor static func mesh(of pads: [GlassSnowPad], sides: Int, on slope: (Int, SIMD3<Float>) -> SIMD3<Float>,
                                device: MTLDevice) -> GlassMesh? {
        let count = UInt32(sides)
        var data: [Float] = [], triangles: [UInt32] = []
        for (index, pad) in pads.enumerated() {
            let spots = pad.rings(sides: sides), rings = spots.map { $0.map { slope(index, $0.point) } }, start = UInt32(data.count / 6)
            for ring in rings.indices {
                let last = rings[max(ring - 1, 0)], next = rings[min(ring + 1, rings.count - 1)]
                for side in 0..<sides {
                    let point = rings[ring][side]
                    // The first and the last ring are a point each, so the ring next to them tells how the snow turns there
                    let around = ring == 0 ? next : ring == rings.count - 1 ? last : rings[ring]
                    let normal = simd_normalize(simd_cross(next[side] - last[side], around[(side + 1) % sides] - around[(side + sides - 1) % sides]))
                        * spots[ring][side].openness
                    data.append(contentsOf: [point.x, point.y, point.z, normal.x, normal.y, normal.z])
                }
            }
            for ring in 0..<UInt32(rings.count - 1) {
                for side in 0..<count {
                    let a = start + ring * count + side, b = start + ring * count + (side + 1) % count
                    triangles.append(contentsOf: [a, a + count, b, b, a + count, b + count])
                }
            }
        }
        return GlassMesh(vertices: data, triangles: triangles, device: device)
    }
}
