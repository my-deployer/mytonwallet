import CoreGraphics
import Foundation
import Metal
import simd

/// Lengths are in shares of the snow's thickness: how long a swell is on average, how far it reaches into the next one and how far
/// over the end of the snow, and how round the snow is there
private let SWELL_LENGTH: Float = 5.4
private let OVERLAP: Float = 1.2
private let END_OVERLAP: Float = 0.8
private let END_ROUNDNESS: Float = 1.3
/// The least length of the snow, which is thinner on a shorter side
private let LEAST_LENGTH: Float = 3.4
/// How far the middle line of the snow is under the plate's edge, and how far over it at both ends, which bulge
private let SINK: Float = 0.12
private let END_LIFT: Float = 0.16
/// How far a swell goes up from there, down over the plate's face and out in front of it
private let RISE: Float = 1.12
private let HANG: Float = 0.85
private let LIP: Float = 0.42
/// How much the snow rather piles up than sticks out of a slope, from 0 up
private let WEIGHT: Float = 1.4
/// The radius of the sharpest inner corner it goes into
private let LEAST_CORNER: Float = 1
/// How flat the top of a swell is, from 2 for an ellipse up: along the edge and across it, where a wide one is flatter
private let FLATNESS: Float = 2.5
private let CROSS_FLATNESS: Float = 1.36
/// How softly two swells blend, how much wider than that the shade in the fold between them is, and how long the normals are where
/// it is the darkest. Their length is how open a place is.
private let FOLD: Float = 0.16
private let SHADE_SPREAD: Float = 2
private let SHADE_OPENNESS: Float = 0.75
/// How far to the front a `GlassMesh.star` goes near its border, in its radii, and how steep a side of it snow stays on
private let STAR_DEPTH: Float = 0.14
private let STAR_STEEPNESS: Float = 0.15

/// Thick snow on one upper side of a plate that faces the viewer: a few swells in a row that have grown into one another, with a full
/// round border that bulges over both faces of the plate
@MainActor struct GlassSnowcap {
    /// A point of the plate's border and the way out of the plate there
    private typealias Spot = (point: SIMD2<Float>, outward: SIMD2<Float>)
    /// Where the middle of a swell is on the way along the edge, how far it goes to both sides and how high it is, how low it hangs
    /// and how far it is moved to the viewer, all three in shares of the usual
    private typealias Swell = (place: Float, reach: Float, height: Float, hang: Float, shift: Float)

    /// Places as far apart as `step`
    private let edge: [Spot]
    private let step: Float
    private let depth: Float
    private let thickness: Float
    private let swells: [Swell]

    private init(edge: [Spot], step: Float, depth: Float, thickness: Float, seed: Int) {
        self.edge = edge
        self.step = step
        self.depth = depth
        let length = step * Float(edge.count - 1), thickness = min(thickness, length / LEAST_LENGTH)
        self.thickness = thickness
        let count = max(1, Int((length / SWELL_LENGTH / thickness).rounded()))
        func vary(_ index: Int, _ way: Float) -> Float { sin(2.4 * Float(index) + 1.7 * Float(seed) + way) }
        // Every other one is large
        let sizes = (0..<count).map { ($0 + seed).isMultiple(of: 2) ? 1.3 + 0.2 * vary($0, 0) : 0.8 + 0.15 * vary($0, 1) }, whole = sizes.reduce(0, +)
        var start: Float = 0
        swells = sizes.enumerated().map { index, size in
            let end = start + length * size / whole
            defer { start = end }
            let from = start - (index == 0 ? END_OVERLAP : OVERLAP) * thickness, to = end + (index == count - 1 ? END_OVERLAP : OVERLAP) * thickness
            return ((from + to) / 2, (to - from) / 2, min(1.1, size.squareRoot()), 1 + 0.25 * vary(index, 2), 0.3 * vary(index, 4))
        }
    }

    /// The snow on the upper sides of a plate, in one mesh
    /// - Parameters:
    ///   - outline: The plate's border.
    ///   - depth: From the middle of the plate to a face.
    ///   - steepness: How steep a side snow stays on, from 0 to 1.
    ///   - isOnlyOnTop: Whether only the highest of the sides has snow.
    ///   - seed: Makes the swells differ from those on another plate.
    static func mesh(on outline: CGPath, depth: Float, thickness: Float, steepness: Float, isOnlyOnTop: Bool = false, seed: Int = 0,
                     device: MTLDevice) -> GlassMesh? {
        let step = thickness / 6, sharpestTurn = step / (LEAST_CORNER * thickness)
        var sides = GlassMesh.borders(of: outline, step: step).flatMap { upperSides(of: $0, steepness: steepness, sharpestTurn: sharpestTurn) }
        if isOnlyOnTop {
            func top(of side: [Spot]) -> Float { side.map(\.point.y).max()! }
            sides = sides.max { top(of: $0) < top(of: $1) }.map { [$0] } ?? []
        }
        var data: [Float] = [], triangles: [UInt32] = []
        for (index, side) in sides.enumerated() {
            GlassSnowcap(edge: side, step: step, depth: depth, thickness: thickness, seed: seed + index).add(to: &data, &triangles)
        }
        return GlassMesh(vertices: data, triangles: triangles, device: device)
    }

    /// The snow on a `GlassMesh.star`, `thickness` high in its radii
    static func star(thickness: Float, device: MTLDevice) -> GlassMesh? {
        let outline = CGMutablePath()
        outline.addLines(between: GlassMesh.starCorners.map { CGPoint(x: CGFloat($0.x), y: CGFloat($0.y)) })
        outline.closeSubpath()
        return mesh(on: outline, depth: STAR_DEPTH, thickness: thickness, steepness: STAR_STEEPNESS, device: device)
    }

    /// The parts of a closed `border` that turn up and are long enough for snow, its corners rounded off. They end at an inner corner
    /// where the border turns by more than `sharpestTurn` between two points.
    private static func upperSides(of border: [SIMD2<Float>], steepness: Float, sharpestTurn: Float) -> [[Spot]] {
        let count = border.count, reach = 5, leastCount = 13
        var line = border
        for _ in 0..<2 {
            line = line.indices.map { index in
                (-reach...reach).reduce(SIMD2<Float>.zero) { $0 + line[(index + $1 + count) % count] } / Float(2 * reach + 1)
            }
        }
        let spots = line.indices.map { index -> Spot in
            // The plate is to the left of the way along its border
            let way = simd_normalize(line[(index + 1) % count] - line[(index + count - 1) % count])
            return (line[index], SIMD2(way.y, -way.x))
        }
        let isBare = spots.indices.map { index -> Bool in
            let here = spots[index].outward, next = spots[(index + 1) % count].outward
            return here.y < 1 - steepness || here.y * next.x - here.x * next.y > sharpestTurn
        }
        guard let start = isBare.firstIndex(of: true) else { return [] }
        return (0..<count).map { (start + $0) % count }.split { isBare[$0] }.filter { $0.count >= leastCount }.map { $0.map { spots[$0] } }
    }

    /// Adds rings around the middle line from one end of the snow to the other, which close to a point there
    private func add(to data: inout [Float], _ triangles: inout [UInt32]) {
        let start = UInt32(data.count / 6), sides = 32, steps = max(24, Int(Float(edge.count) / 1.4))
        // Closer to one another at both ends
        let rings = (0...steps).map { ring(at: (1 - cos(Float($0) / Float(steps) * .pi)) / 2, sides: sides) }
        let ends = [edge[0].point - edge[1].point, edge[edge.count - 1].point - edge[edge.count - 2].point].map { SIMD3($0, 0) }
        for (index, ring) in rings.enumerated() {
            let before = rings[max(index - 1, 0)].points, after = rings[min(index + 1, steps)].points
            for side in 0..<sides {
                let point = ring.points[side], around = ring.points[(side + 1) % sides] - ring.points[(side + sides - 1) % sides]
                let along = after[side] - before[side], end = index == 0 ? ends[0] : ends[1]
                let normal = simd_normalize(index == 0 || index == steps ? end : simd_cross(around, along)) * ring.openness
                data.append(contentsOf: [point.x, point.y, point.z, normal.x, normal.y, normal.z])
            }
        }
        for ring in 0..<UInt32(steps) {
            for side in 0..<UInt32(sides) {
                let next = (side + 1) % UInt32(sides), a = start + ring * UInt32(sides), b = a + UInt32(sides)
                triangles.append(contentsOf: [a + side, a + next, b + side, a + next, b + next, b + side])
            }
        }
    }

    /// Points around the middle line at a `share` of the way along the edge, from the front over the top to the back, and how open
    /// the snow is there
    private func ring(at share: Float, sides: Int) -> (points: [SIMD3<Float>], openness: Float) {
        let last = edge.count - 1, place = share * Float(last), low = min(Int(place), last - 1), rest = SIMD2(repeating: place - Float(low))
        let look = section(at: place * step), fullness = look.fullness
        let up = simd_normalize(simd_mix(edge[low].outward, edge[low + 1].outward, rest) + SIMD2(0, WEIGHT))
        let point = simd_mix(edge[low].point, edge[low + 1].point, rest), middle = point + up * mix(END_LIFT, -SINK, t: fullness) * thickness
        let swell = thickness * fullness, rise = RISE * swell
        // The border goes up at the folds
        let hang = HANG * swell * fullness * look.hang
        let reach = (depth + LIP * thickness) * fullness * (2 - fullness), flatness = max(2, CROSS_FLATNESS * reach / max(rise, 0.01 * thickness))
        let points = (0..<sides).map { side -> SIMD3<Float> in
            let turn = Float(side) / Float(sides) * 2 * .pi, bulge = (1 - pow(abs(cos(turn)), flatness)).squareRoot()
            return SIMD3(middle + up * (sin(turn) > 0 ? rise : -hang) * bulge, reach * cos(turn) + look.shift * thickness * fullness)
        }
        return (points, mix(1, SHADE_OPENNESS, t: look.shade))
    }

    /// How full the snow is `distance` along the edge, how low it hangs, how far it is moved to the viewer and how much of the shade
    /// of a fold is there
    private func section(at distance: Float) -> (fullness: Float, hang: Float, shift: Float, shade: Float) {
        let squares = swells.map { swell in
            swell.height * swell.height * (1 - pow(min(3, abs(distance - swell.place) / swell.reach), FLATNESS))
        }
        let top = squares.max()!
        /// The highest swell counts fully and those under it less
        func weights(over blend: Float) -> [Float] { squares.map { exp(($0 - top) / blend) } }
        func mean(_ value: KeyPath<Swell, Float>, _ weights: [Float]) -> Float {
            zip(swells, weights).reduce(0) { $0 + $1.0[keyPath: value] * $1.1 } / weights.reduce(0, +)
        }
        let near = weights(over: FOLD), wide = weights(over: SHADE_SPREAD * FOLD), sum = near.reduce(0, +), wideSum = wide.reduce(0, +)
        let shade = 2 * (1 - wide.reduce(0) { $0 + $1 * $1 } / (wideSum * wideSum))
        let length = step * Float(edge.count - 1), end = max(0, 1 - min(distance, length - distance) / (END_ROUNDNESS * thickness))
        return (max(0, (top + FOLD * log(sum)) * (1 - end * end)).squareRoot(), mean(\.hang, near), mean(\.shift, near), min(1, shade))
    }
}
