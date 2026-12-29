import CoreGraphics
import Foundation
@preconcurrency import Metal
import simd

/// How much a figure's edge is like a square's, from 2 for a round one up, and the edge from the front face to the back one: how
/// far out a point is and how far to the front, each from 0 to 1
private let FIGURE_SQUARENESS: Float = 2.6
private let FIGURE_EDGE = (0...16).map { step -> SIMD2<Float> in
    let angle = (0.5 - Float(step) / 16) * Float.pi
    return SIMD2(pow(max(0, cos(angle)), 2 / FIGURE_SQUARENESS), copysign(pow(abs(sin(angle)), 2 / FIGURE_SQUARENESS), sin(angle)))
}

/// How far a sector of a mesh turns away from the eye, from 0 to -1, before it is left out. What is a little beyond its edge still shows.
private let FAR_SIDE: Float = -0.55

/// The corners of a rectangle counter-clockwise from the right upper one, each on its side of the middle
private let QUADRANTS: [SIMD2<Float>] = [SIMD2(1, 1), SIMD2(-1, 1), SIMD2(-1, -1), SIMD2(1, -1)]
/// The curves of the right upper corner of iOS's continuous rounded rectangle, from the right side to the top: how far their ends and
/// controls are from the two sides, in radii
private let CONTINUOUS_CORNER: [[SIMD2<Float>]] = [
    [SIMD2(0, 1.528665), SIMD2(0, 1.088490), SIMD2(0, 0.868407), SIMD2(0.074911, 0.631494)],
    [SIMD2(0.074911, 0.631494), SIMD2(0.169060, 0.372824), SIMD2(0.372824, 0.169060), SIMD2(0.631494, 0.074911)],
    [SIMD2(0.631494, 0.074911), SIMD2(0.868407, 0), SIMD2(1.088490, 0), SIMD2(1.528665, 0)],
]

/// A closed surface, wound counter-clockwise as seen from outside
final class GlassMesh: Sendable {
    let vertices: MTLBuffer
    let indices: MTLBuffer
    let indexCount: Int
    /// The indices of its equal parts around the y axis, from the back over the left side. Empty where it is always drawn whole.
    private let sectors: [Range<Int>]
    /// How far the mesh reaches from its middle across the screen
    let reach: Float

    /// `rings` of the same number of points and outward normals, each joined to the next; every ring closes on itself.
    /// The first and the last ring are closed with a cap where `isCapped`, and joined to each other where `isLoop`.
    private convenience init?(rings: [[(point: SIMD3<Float>, normal: SIMD3<Float>)]], isCapped: Bool = false, isLoop: Bool = false,
                              device: MTLDevice) {
        let sides = rings[0].count
        var data: [Float] = []
        var triangles: [UInt32] = []
        data.reserveCapacity(rings.count * sides * 6)
        func append(_ point: SIMD3<Float>, _ normal: SIMD3<Float>) {
            data.append(contentsOf: [point.x, point.y, point.z, normal.x, normal.y, normal.z])
        }
        for ring in rings { for vertex in ring { append(vertex.point, vertex.normal) } }
        for ring in 0..<(isLoop ? rings.count : rings.count - 1) {
            let next = (ring + 1) % rings.count
            for side in 0..<sides {
                let a = UInt32(ring * sides + side), b = UInt32(ring * sides + (side + 1) % sides)
                let c = UInt32(next * sides + side), d = UInt32(next * sides + (side + 1) % sides)
                triangles.append(contentsOf: [a, b, c, b, d, c])
            }
        }
        if isCapped {
            for (ring, isFirst) in [(rings[0], true), (rings[rings.count - 1], false)] {
                let start = UInt32(data.count / 6)
                // Points far from one another, as those of a sharp corner lie in one place
                let normal = simd_normalize(simd_cross(ring[sides / 3].point - ring[0].point, ring[2 * sides / 3].point - ring[0].point)) * (isFirst ? -1 : 1)
                append(ring.reduce(SIMD3<Float>.zero) { $0 + $1.point } / Float(sides), normal)
                for vertex in ring { append(vertex.point, normal) }
                for side in 0..<sides {
                    let a = start + 1 + UInt32(side), b = start + 1 + UInt32((side + 1) % sides)
                    triangles.append(contentsOf: isFirst ? [start, b, a] : [start, a, b])
                }
            }
        }
        self.init(vertices: data, triangles: triangles, device: device)
    }

    /// What a mesh is made of, which any thread can work out: points and outward normals one after another, and the
    /// numbers of the corners of its triangles
    struct Data: Sendable {
        var vertices: [Float] = []
        var triangles: [UInt32] = []
        var sectors: [Range<Int>] = []
    }

    convenience init?(_ data: Data, device: MTLDevice) {
        self.init(vertices: data.vertices, triangles: data.triangles, sectors: data.sectors, device: device)
    }

    /// `vertices` are points and outward normals one after another, and `triangles` are the numbers of their corners
    init?(vertices data: [Float], triangles: [UInt32], sectors: [Range<Int>] = [], device: MTLDevice) {
        guard let vertices = device.makeBuffer(bytes: data, length: data.count * MemoryLayout<Float>.stride),
              let indices = device.makeBuffer(bytes: triangles, length: triangles.count * MemoryLayout<UInt32>.stride) else { return nil }
        self.vertices = vertices
        self.indices = indices
        indexCount = triangles.count
        self.sectors = sectors
        reach = stride(from: 0, to: data.count, by: 6).reduce(0) { max($0, simd_length(SIMD2(data[$1], data[$1 + 1]))) }
    }

    /// The indices to draw for an eye in the direction `way` from the mesh, in its own space: all but the sectors on its far side, which
    /// are fewer the higher the eye is
    func parts(seenFrom way: SIMD3<Float>) -> [Range<Int>] {
        guard !sectors.isEmpty else { return [0..<indexCount] }
        var parts: [Range<Int>] = []
        for (index, sector) in sectors.enumerated() where !sector.isEmpty {
            let angle = ((Float(index) + 0.5) / Float(sectors.count) - 0.5) * 2 * .pi
            guard simd_dot(SIMD3(sin(angle), 0, cos(angle)), way) > FAR_SIDE else { continue }
            if let last = parts.last, last.upperBound == sector.lowerBound {
                parts[parts.count - 1] = last.lowerBound..<sector.upperBound
            } else {
                parts.append(sector)
            }
        }
        return parts
    }

    enum Axis { case y, z }

    /// A surface of revolution through `profile`, points of radius and height from the bottom of the axis to its top
    static func revolution(_ profile: [SIMD2<Float>], around axis: Axis = .y, segments: Int = 96, device: MTLDevice) -> GlassMesh? {
        let rings = profile.indices.map { index -> [(point: SIMD3<Float>, normal: SIMD3<Float>)] in
            let point = profile[index]
            let tangent = profile[min(index + 1, profile.count - 1)] - profile[max(index - 1, 0)]
            var outward = simd_normalize(SIMD2(tangent.y, -tangent.x))
            if point.x < 1e-4 { outward = SIMD2(0, index == 0 ? -1 : 1) }
            return (0..<segments).map { segment in
                let angle = Float(segment) / Float(segments) * 2 * .pi
                switch axis {
                case .y:
                    // Runs clockwise from above, so the outside winds counter-clockwise
                    return (SIMD3(point.x * cos(angle), point.y, -point.x * sin(angle)), SIMD3(outward.x * cos(angle), outward.y, -outward.x * sin(angle)))
                case .z:
                    return (SIMD3(point.x * cos(angle), point.x * sin(angle), point.y), SIMD3(outward.x * cos(angle), outward.x * sin(angle), outward.y))
                }
            }
        }
        return GlassMesh(rings: rings, device: device)
    }

    /// A surface around the y axis through `profile`, points of radius and height from the bottom to the top, that
    /// `shape` bends into waves, drips or scallops: it takes a point of the profile with the angle around the axis, from the
    /// front to the right, and returns where the point goes. An end of the profile that stays on the axis closes the surface.
    static func sculpture(_ profile: [SIMD2<Float>], segments: Int = 160, device: MTLDevice,
                          shape: (SIMD2<Float>, Float) -> SIMD2<Float>) -> GlassMesh? {
        let points = profile.map { point in
            (0..<segments).map { segment -> SIMD3<Float> in
                let angle = Float(segment) / Float(segments) * 2 * .pi
                let bent = shape(point, angle)
                return SIMD3(bent.x * sin(angle), bent.y, bent.x * cos(angle))
            }
        }
        return surface(through: points, device: device)
    }

    /// A surface through rings of the same number of points, from its foot to its top, which run around it from the front to
    /// the right
    static func surface(through points: [[SIMD3<Float>]], device: MTLDevice) -> GlassMesh? {
        GlassMesh(rings: spots(of: points), device: device)
    }

    /// Several surfaces, each through rings as those of `surface`, all in one mesh
    static func surfaces(through parts: [[[SIMD3<Float>]]], device: MTLDevice) -> GlassMesh? {
        var data: [Float] = []
        var triangles: [UInt32] = []
        for part in parts {
            let start = UInt32(data.count / 6), sides = UInt32(part[0].count)
            for (point, normal) in spots(of: part).joined() {
                data.append(contentsOf: [point.x, point.y, point.z, normal.x, normal.y, normal.z])
            }
            for ring in 0..<UInt32(part.count - 1) {
                for side in 0..<sides {
                    let a = start + ring * sides + side, b = start + ring * sides + (side + 1) % sides
                    triangles.append(contentsOf: [a, b, a + sides, b, b + sides, a + sides])
                }
            }
        }
        return GlassMesh(vertices: data, triangles: triangles, device: device)
    }

    /// The points of a `surface` with its outward normals there
    private static func spots(of points: [[SIMD3<Float>]]) -> [[(point: SIMD3<Float>, normal: SIMD3<Float>)]] {
        let segments = points[0].count
        return points.indices.map { ring in
            (0..<segments).map { segment -> (point: SIMD3<Float>, normal: SIMD3<Float>) in
                let point = points[ring][segment]
                let around = points[ring][(segment + 1) % segments] - points[ring][(segment + segments - 1) % segments]
                guard simd_length(around) > 1e-6 else { return (point, SIMD3(0, ring == 0 ? -1 : 1, 0)) }
                let up = points[min(ring + 1, points.count - 1)][segment] - points[max(ring - 1, 0)][segment]
                return (point, simd_normalize(simd_cross(around, up)))
            }
        }
    }

    /// A ball of radius 1
    static func ball(device: MTLDevice) -> GlassMesh? {
        revolution((0...40).map { step in
            let angle = Float(step) / 40 * .pi
            return SIMD2(sin(angle), -cos(angle))
        }, segments: 72, device: device)
    }

    /// A round tube bent into a ring of radius 1 facing the viewer, `width` across the ring and `depth` along its axis
    static func ring(width: Float, depth: Float, device: MTLDevice) -> GlassMesh? {
        let middle = 1 - width / 2, sides = 32, segments = 128
        // Squared off a little, as a coin's lip is
        func section(_ angle: Float) -> SIMD2<Float> {
            func swell(_ value: Float) -> Float { (value < 0 ? -1 : 1) * pow(abs(value), 0.72) }
            return SIMD2(swell(cos(angle)) * width / 2, swell(sin(angle)) * depth / 2)
        }
        return GlassMesh(rings: (0..<segments).map { segment in
            let turn = Float(segment) / Float(segments) * 2 * .pi
            return (0..<sides).map { side in
                // Offset by half a step, so no point falls on the poles, where the section's slope is undefined
                let angle = -(Float(side) + 0.5) / Float(sides) * 2 * .pi
                let point = section(angle), slope = section(angle + 0.02) - section(angle - 0.02)
                let normal = simd_normalize(SIMD2(slope.y, -slope.x))
                return (SIMD3((middle + point.x) * cos(turn), (middle + point.x) * sin(turn), point.y),
                        SIMD3(normal.x * cos(turn), normal.x * sin(turn), normal.y))
            }
        }, isLoop: true, device: device)
    }

    /// A cylinder of radius 1 and height 2 around the y axis, its rims rounded off by `rounding`
    static func cylinder(rounding: Float, device: MTLDevice) -> GlassMesh? {
        let steps = 10
        let rim = (0...steps).map { step -> SIMD2<Float> in
            let angle = Float(step) / Float(steps) * .pi / 2
            return SIMD2(1 - rounding + rounding * sin(angle), -1 + rounding - rounding * cos(angle))
        }
        let bottom = [SIMD2<Float>(0, -1)] + rim
        return revolution(bottom + bottom.reversed().map { SIMD2($0.x, -$0.y) }, device: device)
    }

    /// A round tube of `radius` through `points`, with round ends
    static func tube(_ points: [SIMD3<Float>], radius: Float, sides: Int = 28, device: MTLDevice) -> GlassMesh? {
        let last = points.count - 1
        let tangents = points.indices.map { simd_normalize(points[min($0 + 1, last)] - points[max($0 - 1, 0)]) }
        // Each ring's frame is the one before it turned with the path, so the tube never twists
        var side = simd_normalize(simd_cross(tangents[0], abs(tangents[0].z) < 0.9 ? SIMD3(0, 0, 1) : SIMD3(0, 1, 0)))
        var rings: [[(point: SIMD3<Float>, normal: SIMD3<Float>)]] = []
        let capSteps = 10
        for (index, point) in points.enumerated() {
            let tangent = tangents[index]
            side = simd_normalize(side - tangent * simd_dot(side, tangent))
            if index == 0 {
                for step in 0..<capSteps {
                    let angle = (1 - Float(step) / Float(capSteps)) * .pi / 2
                    rings.append(ring(at: point, side: side, tangent: tangent, angle: -angle, radius: radius, sides: sides))
                }
            }
            rings.append(ring(at: point, side: side, tangent: tangent, angle: 0, radius: radius, sides: sides))
            if index == last {
                for step in 1...capSteps {
                    let angle = Float(step) / Float(capSteps) * .pi / 2
                    rings.append(ring(at: point, side: side, tangent: tangent, angle: angle, radius: radius, sides: sides))
                }
            }
        }
        return GlassMesh(rings: rings, device: device)
    }

    /// A stripe that winds around a `tube` of `radius` through the same `points`, which lie in the plane of x and y, and over
    /// its round far end. It makes a turn every `pitch` and covers `share` of it.
    static func stripe(around points: [SIMD3<Float>], radius: Float, pitch: Float, share: Float, device: MTLDevice) -> GlassMesh? {
        var lengths: [Float] = [0]
        for (from, to) in zip(points, points.dropFirst()) { lengths.append(lengths[lengths.count - 1] + simd_distance(from, to)) }
        let whole = lengths[lengths.count - 1], end = whole + radius * .pi / 2, sides = 28, columns = 6
        var data: [Float] = []
        var triangles: [UInt32] = []
        func append(at distance: Float, turn: Float) {
            let along = min(max(0, distance), whole), high = max(1, lengths.firstIndex { $0 >= along }!), low = high - 1
            let point = simd_mix(points[low], points[high], SIMD3(repeating: (along - lengths[low]) / (lengths[high] - lengths[low])))
            let tangent = simd_normalize(points[min(high + 1, points.count - 1)] - points[max(low - 1, 0)])
            let side = SIMD3(tangent.y, -tangent.x, 0), cap = min(max(0, distance - whole) / radius, .pi / 2)
            let normal = (side * cos(turn) + simd_cross(tangent, side) * sin(turn)) * cos(cap) + tangent * sin(cap)
            // A little over the tube, so that it does not flicker
            let place = point + normal * radius * 1.015
            data.append(contentsOf: [place.x, place.y, place.z, normal.x, normal.y, normal.z])
        }
        let rows = Int((end / pitch + share) * Float(sides)), width = UInt32(columns + 1)
        for row in 0...rows {
            let turn = Float(row) / Float(sides) - share
            for column in 0...columns {
                append(at: min(end, pitch * (turn + share * Float(column) / Float(columns))), turn: turn * 2 * .pi)
            }
        }
        for row in 0..<UInt32(rows) {
            for column in 0..<UInt32(columns) {
                let a = row * width + column, b = a + width
                triangles.append(contentsOf: [a, b, a + 1, b, b + 1, a + 1])
            }
        }
        return GlassMesh(vertices: data, triangles: triangles, device: device)
    }

    /// Straight sticks with round ends along `lines`, all in one mesh
    static func sticks(along lines: [(from: SIMD3<Float>, to: SIMD3<Float>)], radius: Float, device: MTLDevice) -> GlassMesh? {
        let capSteps = 4, sides = 12
        var data: [Float] = []
        var triangles: [UInt32] = []
        for line in lines {
            let tangent = simd_normalize(line.to - line.from)
            let side = simd_normalize(simd_cross(tangent, abs(tangent.z) < 0.9 ? SIMD3(0, 0, 1) : SIMD3(0, 1, 0)))
            let start = UInt32(data.count / 6), count = UInt32(sides), angles = (0...capSteps).map { Float($0) / Float(capSteps) * .pi / 2 }
            let rings = angles.reversed().map { ring(at: line.from, side: side, tangent: tangent, angle: -$0, radius: radius, sides: sides) }
                + angles.map { ring(at: line.to, side: side, tangent: tangent, angle: $0, radius: radius, sides: sides) }
            for (point, normal) in rings.joined() {
                data.append(contentsOf: [point.x, point.y, point.z, normal.x, normal.y, normal.z])
            }
            for ring in 0..<UInt32(rings.count - 1) {
                for side in 0..<count {
                    let a = start + ring * count + side, b = start + ring * count + (side + 1) % count
                    triangles.append(contentsOf: [a, b, a + count, b, b + count, a + count])
                }
            }
        }
        return data.isEmpty ? nil : GlassMesh(vertices: data, triangles: triangles, device: device)
    }

    /// A tube's ring around `point`, or one of its rounded end `angle` along from the rim toward the tip
    private static func ring(at point: SIMD3<Float>, side: SIMD3<Float>, tangent: SIMD3<Float>, angle: Float, radius: Float,
                             sides: Int) -> [(point: SIMD3<Float>, normal: SIMD3<Float>)] {
        let other = simd_cross(tangent, side)
        return (0..<sides).map { index in
            let turn = Float(index) / Float(sides) * 2 * .pi
            let normal = (side * cos(turn) + other * sin(turn)) * cos(angle) + tangent * sin(angle)
            return (point + normal * radius, normal)
        }
    }

    // MARK: - Flat shapes

    /// A flat arrow bent around the origin, `radius` away from it, from the angle `start` clockwise to the angle `end`, both
    /// in radians. It is one plate `thickness` deep that faces the viewer.
    static func arrow(radius: Float, from start: Float, to end: Float, width: Float, head: SIMD2<Float>, thickness: Float,
                      device: MTLDevice) -> GlassMesh? {
        let length = (start - end) * radius, half = width / 2, neck = length - head.y, rim = thickness * 0.4
        /// A round corner at `corner` between two straight ways, `reach` long along each
        func rounded(_ corner: SIMD2<Float>, from: SIMD2<Float>, to: SIMD2<Float>, reach: Float) -> [SIMD2<Float>] {
            let a = corner + simd_normalize(from - corner) * reach, b = corner + simd_normalize(to - corner) * reach
            return (0...8).map { step in
                let t = SIMD2<Float>(repeating: Float(step) / 8)
                return simd_mix(simd_mix(a, corner, t), simd_mix(corner, b, t), t)
            }
        }
        // One side of the arrow: how far along it a point is and how far from its middle line
        let barb = SIMD2(neck, head.x / 2), tip = SIMD2(length, 0), inner = SIMD2(neck, half)
        let tail = (0...10).map { step -> SIMD2<Float> in
            let angle = Float(step) / 10 * .pi / 2
            return SIMD2(half - half * cos(angle), half * sin(angle))
        }
        let shaft = (1..<24).map { SIMD2(mix(half, neck - 2, t: Float($0) / 24), half) }
        let side = tail + shaft + rounded(inner, from: SIMD2(half, half), to: barb, reach: 1.6) + rounded(barb, from: inner, to: tip, reach: 7.5)
            + rounded(tip, from: barb, to: SIMD2(barb.x, -barb.y), reach: 7).prefix(5)
        let rings = side.indices.map { index -> [(point: SIMD3<Float>, normal: SIMD3<Float>)] in
            let way = simd_normalize(side[min(index + 1, side.count - 1)] - side[max(index - 1, 0)])
            let outward = index == 0 ? SIMD2(-1, 0) : index == side.count - 1 ? SIMD2(1, 0) : SIMD2(-way.y, way.x)
            func spot(_ turn: Float, _ sign: Float) -> (point: SIMD3<Float>, normal: SIMD3<Float>) {
                var place = side[index] - outward * rim * (1 - cos(turn))
                place.y = max(0, place.y) * sign
                let angle = start - place.x / radius, away = SIMD3(cos(angle), sin(angle), 0), ahead = SIMD3(sin(angle), -cos(angle), 0)
                return (away * (radius + place.y) + SIMD3(0, 0, copysign(thickness / 2 - rim, turn) + rim * sin(turn)),
                        (ahead * outward.x + away * outward.y * sign) * cos(turn) + SIMD3(0, 0, sin(turn)))
            }
            let turns = (-5...5).filter { $0 != 0 }.map { Float($0) / 5 * .pi / 2 }
            return turns.map { spot($0, 1) } + turns.reversed().map { spot($0, -1) }
        }
        return GlassMesh(rings: rings, device: device)
    }

    /// A plate in the shape of a thick line along `line`, one figure even where the line meets itself
    /// - Parameters:
    ///   - points: Close to one another. The last one is joined to the first where `isLoop`.
    ///   - radius: Half the line's width.
    ///   - bevel: How far from the border the faces start.
    ///   - thickness: From the middle of the plate to a face.
    ///   - fillet: How round the corners are where strokes meet.
    static func figure(along line: [SIMD2<Float>], isLoop: Bool, radius: Float, bevel: Float, thickness: Float, fillet: Float,
                       device: MTLDevice) -> GlassMesh? {
        // Drawn too thick and cut back, which leaves the corners between strokes round
        plate(outline(along: line, isLoop: isLoop, radius: radius + fillet), inset: fillet, bevel: bevel, thickness: thickness, device: device)
    }

    /// The border of a thick line along `line`, `radius` to each side of it
    static func outline(along line: [SIMD2<Float>], isLoop: Bool, radius: Float) -> CGPath {
        let middle = CGMutablePath()
        middle.addLines(between: line.map { CGPoint(x: CGFloat($0.x), y: CGFloat($0.y)) })
        if isLoop { middle.closeSubpath() }
        return stroke(middle, reach: radius).normalized(using: .winding)
    }

    private static func stroke(_ path: CGPath, reach: Float) -> CGPath {
        path.copy(strokingWithWidth: CGFloat(2 * reach), lineCap: .round, lineJoin: .round, miterLimit: 1)
    }

    /// A plate that faces the viewer, `inset` inside `outline`. Its faces are flat, and its edge is as round as a coin's.
    /// - Parameters:
    ///   - bevel: How far from the border the faces start.
    ///   - thickness: From the middle of the plate to a face.
    static func plate(_ outline: CGPath, inset: Float = 0, bevel: Float, thickness: Float, device: MTLDevice) -> GlassMesh? {
        let face = outline.subtracting(stroke(outline, reach: inset + bevel), using: .winding)
        var data: [Float] = []
        var triangles: [UInt32] = []
        let borders = borders(of: face, step: 2), sides = FIGURE_EDGE.count
        for border in borders {
            let count = border.count, start = data.count / 6
            for (index, point) in border.enumerated() {
                // The figure is to the left of the way along its border
                let way = simd_normalize(border[(index + 1) % count] - border[(index + count - 1) % count]), outward = SIMD2(way.y, -way.x)
                for edge in FIGURE_EDGE {
                    let slope = SIMD2(pow(edge.x, FIGURE_SQUARENESS - 1) / bevel, copysign(pow(abs(edge.y), FIGURE_SQUARENESS - 1), edge.y) / thickness)
                    let place = point + outward * bevel * edge.x, normal = simd_normalize(SIMD3(outward * slope.x, slope.y))
                    data.append(contentsOf: [place.x, place.y, thickness * edge.y, normal.x, normal.y, normal.z])
                }
                let next = (index + 1) % count
                for side in 0..<sides - 1 {
                    let a = UInt32(start + index * sides + side), c = UInt32(start + next * sides + side)
                    triangles.append(contentsOf: [a, a + 1, c, a + 1, c + 1, c])
                }
            }
        }
        guard !data.isEmpty else { return nil }
        // The points of the borders are the first ones of the edge and, on the back, the last ones
        for corner in Self.triangles(inside: borders) {
            let front = corner.map { UInt32($0 * sides) }, back = corner.reversed().map { UInt32(($0 + 1) * sides - 1) }
            triangles.append(contentsOf: front + back)
        }
        return GlassMesh(vertices: data, triangles: triangles, device: device)
    }

    /// Triangles that fill one figure with the holes in it, by the numbers of their corners. `borders` have the figure to their
    /// left, and their points are numbered one border after another.
    private static func triangles(inside borders: [[SIMD2<Float>]]) -> [[Int]] {
        let points = borders.flatMap { $0 }
        func turn(_ a: Int, _ b: Int, _ c: Int) -> Float {
            let first = points[b] - points[a], second = points[c] - points[a]
            return first.x * second.y - first.y * second.x
        }
        var start = 0
        var rings = borders.map { border in
            defer { start += border.count }
            return Array(start..<start + border.count)
        }
        func area(_ ring: [Int]) -> Float { (1..<ring.count - 1).reduce(0) { $0 + turn(ring[0], ring[$1], ring[$1 + 1]) } }
        rings.sort { area($0) > area($1) }
        // Each hole is joined to the outer border by a cut between their points closest to each other, which crosses nothing
        var ring = rings.removeFirst()
        while !rings.isEmpty {
            var cut = (hole: 0, from: 0, to: 0, length: Float.infinity)
            for (hole, border) in rings.enumerated() {
                for from in ring.indices {
                    for to in border.indices {
                        let length = simd_distance_squared(points[ring[from]], points[border[to]])
                        if length < cut.length { cut = (hole, from, to, length) }
                    }
                }
            }
            let hole = rings.remove(at: cut.hole)
            ring.insert(contentsOf: hole[cut.to...] + hole[...cut.to] + [ring[cut.from]], at: cut.from + 1)
        }

        // Corners that no other point is in are cut off one after another
        var triangles: [[Int]] = [], index = 0, misses = 0
        while ring.count > 3, misses < ring.count {
            index %= ring.count
            let before = ring[(index + ring.count - 1) % ring.count], corner = ring[index], after = ring[(index + 1) % ring.count]
            let isFree = turn(before, corner, after) > 0 && !ring.contains { point in
                let place = points[point]
                guard place != points[before], place != points[corner], place != points[after] else { return false }
                return turn(before, corner, point) >= 0 && turn(corner, after, point) >= 0 && turn(after, before, point) >= 0
            }
            if isFree {
                triangles.append([before, corner, after])
                ring.remove(at: index)
                misses = 0
            } else {
                misses += 1
            }
            // Not next to the last one, which would make a fan of slivers
            index += 1
        }
        return triangles + [ring]
    }

    /// The border of `figure` as points about `step` apart along each of its closed lines, with the figure to their left
    static func borders(of figure: CGPath, step: Float) -> [[SIMD2<Float>]] {
        var lines: [[SIMD2<Float>]] = []
        figure.flattened(threshold: 0.02).applyWithBlock { element in
            let point = element.pointee.points[0]
            switch element.pointee.type {
            case .moveToPoint: lines.append([SIMD2(Float(point.x), Float(point.y))])
            case .addLineToPoint: lines[lines.count - 1].append(SIMD2(Float(point.x), Float(point.y)))
            default: break
            }
        }
        return lines.compactMap { line in
            var distances: [Float] = [0]
            for (from, to) in zip(line, line.dropFirst() + [line[0]]) { distances.append(distances[distances.count - 1] + simd_distance(from, to)) }
            let length = distances[line.count], count = Int(length / step)
            guard count > 4 else { return nil }
            var span = 0
            let points = (0..<count).map { index -> SIMD2<Float> in
                let distance = length * Float(index) / Float(count)
                while distances[span + 1] <= distance { span += 1 }
                let share = (distance - distances[span]) / (distances[span + 1] - distances[span])
                return simd_mix(line[span], line[(span + 1) % line.count], SIMD2(repeating: share))
            }
            let way = simd_normalize(points[1] - points[count - 1]), left = points[0] + SIMD2(-way.y, way.x)
            return figure.contains(CGPoint(x: CGFloat(left.x), y: CGFloat(left.y))) ? points : points.reversed()
        }
    }

    // MARK: - Sheet

    /// A thin body with round edges around a bent sheet. `middle` takes how far across the sheet a place is, from -1 to 1, and
    /// how far along it, from 0 to 1.
    static func sheet(rows: Int, sides: Int, thickness: Float, device: MTLDevice, middle: (Float, Float) -> SIMD3<Float>) -> GlassMesh? {
        surface(through: (0...rows).map { row in
            // Closer to one another at both ends
            let turn = mix(0.02, .pi - 0.02, t: Float(row) / Float(rows)), along = (1 - cos(turn)) / 2
            return (0..<sides).map { side in
                let angle = Float(side) / Float(sides) * 2 * .pi, across = -cos(angle)
                let right = middle(min(1, across + 0.01), along) - middle(max(-1, across - 0.01), along)
                let ahead = middle(across, min(1, along + 0.01)) - middle(across, max(0, along - 0.01))
                let lift = copysign(pow(abs(sin(angle) * sin(turn)), 0.4), sin(angle))
                return middle(across, along) + simd_normalize(simd_cross(right, ahead)) * lift * thickness / 2
            }
        }, device: device)
    }

    // MARK: - Bow

    /// A bow of ribbon loops around the y axis, half as wide as 1 to each side
    static func bow(device: MTLDevice) -> GlassMesh? {
        // From the lowest loops to the one in the middle: how many, how far they rise in radians, how long and how high they are
        let tiers: [(count: Int, rise: Float, length: Float, height: Float)] = [(7, 0.20, 0.52, 0.17), (5, 0.72, 0.44, 0.16), (3, 1.18, 0.34, 0.13), (1, 1.57, 0.27, 0.10)]
        let steps = 30, sides = 14, halfWidth: Float = 0.105, halfThickness: Float = 0.007
        let loops = tiers.enumerated().flatMap { tier, look in
            (0..<look.count).map { loop -> [[SIMD3<Float>]] in
                let turn = (Float(loop) + 0.45 * Float(tier)) / Float(look.count) * 2 * .pi + 0.3
                let flat = SIMD3(sin(turn), 0, cos(turn)), way = flat * cos(look.rise) + SIMD3(0, sin(look.rise), 0)
                let across = simd_normalize(simd_cross(SIMD3(0, 1, 0), flat)), up = simd_cross(way, across)
                /// The middle of the ribbon, which goes out along the way, turns around and comes back over itself
                func middle(_ angle: Float) -> SIMD3<Float> {
                    way * look.length * (1 - cos(angle)) / 2 - up * look.height * sin(angle) * pow(sin(angle / 2), 1.3)
                }
                return (0...steps).map { step in
                    let angle = mix(0.3, 2 * .pi - 0.3, t: Float(step) / Float(steps)), place = middle(angle)
                    let ahead = simd_normalize(middle(angle + 0.02) - middle(angle - 0.02)), out = simd_cross(ahead, across)
                    // Gathered where the loop is tied
                    let width = halfWidth * mix(0.45, 1, t: smoothstep(0, 0.55, (1 - cos(angle)) / 2))
                    return (0..<sides).map { side in
                        let turn = Float(side) / Float(sides) * 2 * .pi, lift = copysign(pow(abs(sin(turn)), 0.35), sin(turn))
                        return place + across * cos(turn) * width + out * lift * halfThickness
                    }
                }
            }
        }
        return surfaces(through: loops, device: device)
    }

    // MARK: - Coins

    /// How far in front of a coin's middle its face is, in its radii
    static let coinFace: Float = 0.14

    /// A coin of radius 1 facing the viewer, in the shape of the logo's coin on the wallet's first screen.
    /// One that `isSmall` on the screen gets by with fewer triangles.
    static func coin(isSmall: Bool = false, device: MTLDevice) -> GlassMesh? {
        let steps = isSmall ? 28 : 64
        return revolution((0...steps).map { step in
            let share = Float(step) / Float(steps), height = -cos(share * .pi)
            // The sine of Float's pi is above 0, which would leave a hole in the middle
            return SIMD2(pow(sin(min(share, 1 - share) * .pi), 2 / 7), copysign(pow(abs(height), 0.5), height) * coinFace)
        }, around: .z, segments: isSmall ? 64 : 128, device: device)
    }

    /// A small coin of radius 1 facing the viewer, with a raised rim around its faces
    static func rimmedCoin(device: MTLDevice) -> GlassMesh? {
        let face = coinFace * 0.62, front: [SIMD2<Float>] = [
            SIMD2(1, 0), SIMD2(1, 0.5 * coinFace), SIMD2(0.985, 0.86 * coinFace), SIMD2(0.94, coinFace), SIMD2(0.88, coinFace), SIMD2(0.83, 0.86 * coinFace),
            SIMD2(0.80, face), SIMD2(0.76, face), SIMD2(0.4, face), SIMD2(0, face),
        ]
        let back = front.dropFirst().reversed().map { SIMD2($0.x, -$0.y) }
        return revolution(smooth(back + front, steps: 2), around: .z, segments: 64, device: device)
    }

    /// Snow on the edge of an upright coin of radius 1, for which `bank` has a hundred points
    static func heap(_ bank: GlassSnowbank, device: MTLDevice) -> GlassMesh? {
        let ledge = GlassLedge(radius: 100, depth: 2, rim: 11)
        return bank.mesh(segments: 90, device: device)?.bent(device: device) { ledge.place(of: $0) / 100 + SIMD3(0, 1, 0) }
    }

    /// This mesh with every point where `shape` takes it. The normals turn with the surface and keep their lengths.
    func bent(device: MTLDevice, by shape: (SIMD3<Float>) -> SIMD3<Float>) -> GlassMesh? {
        let old = UnsafeBufferPointer(start: vertices.contents().assumingMemoryBound(to: Float.self), count: vertices.length / MemoryLayout<Float>.stride)
        let triangles = UnsafeBufferPointer(start: indices.contents().assumingMemoryBound(to: UInt32.self), count: indexCount)
        let step: Float = 0.1
        var data: [Float] = []
        data.reserveCapacity(old.count)
        for start in stride(from: 0, to: old.count, by: 6) {
            let place = SIMD3(old[start], old[start + 1], old[start + 2]), normal = SIMD3(old[start + 3], old[start + 4], old[start + 5])
            func change(along axis: SIMD3<Float>) -> SIMD3<Float> { shape(place + step * axis) - shape(place - step * axis) }
            let x = change(along: SIMD3(1, 0, 0)), y = change(along: SIMD3(0, 1, 0)), z = change(along: SIMD3(0, 0, 1))
            let turned = simd_cross(y, z) * normal.x + simd_cross(z, x) * normal.y + simd_cross(x, y) * normal.z
            let point = shape(place), outward = simd_normalize(turned) * simd_length(normal)
            data.append(contentsOf: [point.x, point.y, point.z, outward.x, outward.y, outward.z])
        }
        return GlassMesh(vertices: data, triangles: Array(triangles), device: device)
    }

    /// A slab of `size` facing the viewer, its corners rounded by `corner` and its rims by `rim`
    static func slab(size: SIMD3<Float>, corner: Float, rim: Float, device: MTLDevice) -> GlassMesh? {
        let steps = 16, half = SIMD2(size.x, size.y) / 2 - corner
        let outline = QUADRANTS.enumerated().flatMap { index, sign in
            (0...steps).map { step -> (point: SIMD2<Float>, outward: SIMD2<Float>) in
                let angle = (Float(index) + Float(step) / Float(steps)) * .pi / 2, outward = SIMD2(cos(angle), sin(angle))
                return (half * sign + corner * outward, outward)
            }
        }
        return plate(outline, depth: size.z, rim: rim, device: device)
    }

    /// A slab with the corners of iOS's continuous rounded rectangles. They are smaller where `size` has no room for them.
    static func pane(size: SIMD3<Float>, corner: Float, rim: Float, device: MTLDevice) -> GlassMesh? {
        let steps = 12, half = SIMD2(size.x, size.y) / 2, corner = min(corner, half.min() / CONTINUOUS_CORNER[0][0].y)
        let bend = CONTINUOUS_CORNER.flatMap { curve in
            (0...steps).map { step -> (inset: SIMD2<Float>, outward: SIMD2<Float>) in
                let t = Float(step) / Float(steps), left = 1 - t
                let inset = curve[0] * left * left * left + 3 * curve[1] * left * left * t + 3 * curve[2] * left * t * t + curve[3] * t * t * t
                let way = (curve[1] - curve[0]) * left * left + 2 * (curve[2] - curve[1]) * left * t + (curve[3] - curve[2]) * t * t
                return (inset * corner, simd_normalize(SIMD2(-way.y, way.x)))
            }
        }
        let outline = QUADRANTS.enumerated().flatMap { index, sign in
            (index.isMultiple(of: 2) ? bend : bend.reversed()).map { (point: (half - $0.inset) * sign, outward: $0.outward * sign) }
        }
        return plate(outline, depth: size.z, rim: rim, device: device)
    }

    /// A tile with a half side of 1 facing the viewer, its outline a squircle as an app icon's, `depth` deep
    static func squircle(depth: Float, device: MTLDevice) -> GlassMesh? {
        let power: Float = 4.6, rim = depth * 0.45, count = 128
        let outline = (0..<count).map { index -> (point: SIMD2<Float>, outward: SIMD2<Float>) in
            let angle = Float(index) / Float(count) * 2 * .pi, way = SIMD2(cos(angle), sin(angle)), size = SIMD2(abs(way.x), abs(way.y))
            let point = way * pow(pow(size.x, power) + pow(size.y, power), -1 / power)
            let slope = SIMD2(copysign(pow(abs(point.x), power - 1), point.x), copysign(pow(abs(point.y), power - 1), point.y))
            return (point, simd_normalize(slope))
        }
        return plate(outline, depth: depth, rim: rim, device: device)
    }

    /// A plate `depth` deep facing the viewer, whose `outline` goes counter-clockwise, its rims rounded by `rim`
    private static func plate(_ outline: [(point: SIMD2<Float>, outward: SIMD2<Float>)], depth: Float, rim: Float, device: MTLDevice) -> GlassMesh? {
        let turns = (0...10).map { Float($0) / 10 * Float.pi / 2 }
        func ring(_ turn: Float, side: Float) -> [(point: SIMD3<Float>, normal: SIMD3<Float>)] {
            outline.map { spot in
                (SIMD3(spot.point - spot.outward * rim * (1 - cos(turn)), side * (depth / 2 - rim + rim * sin(turn))),
                 SIMD3(spot.outward * cos(turn), side * sin(turn)))
            }
        }
        return GlassMesh(rings: turns.reversed().map { ring($0, side: -1) } + turns.map { ring($0, side: 1) }, isCapped: true, device: device)
    }

    /// The corners of a star of radius 1 before they are rounded, from the top counter-clockwise, every other one a notch
    static let starCorners = (0..<10).map { index -> SIMD2<Float> in
        let angle = (0.5 + Float(index) / 5) * Float.pi
        return SIMD2(cos(angle), sin(angle)) * (index.isMultiple(of: 2) ? 1.08 : 0.54)
    }

    /// A star of radius 1 facing the viewer, puffed up in the middle, its corners rounded
    static func star(device: MTLDevice) -> GlassMesh? {
        let depth: Float = 0.42, corners = starCorners
        let outline = corners.indices.flatMap { index -> [SIMD2<Float>] in
            let corner = corners[index]
            let from = simd_mix(corner, corners[(index + corners.count - 1) % corners.count], SIMD2(repeating: 0.3))
            let to = simd_mix(corner, corners[(index + 1) % corners.count], SIMD2(repeating: 0.3))
            // A curve across the corner, then the straight edge to where the next one starts
            let turn = (0...10).map { step -> SIMD2<Float> in
                let t = Float(step) / 10
                return simd_mix(simd_mix(from, corner, SIMD2(repeating: t)), simd_mix(corner, to, SIMD2(repeating: t)), SIMD2(repeating: t))
            }
            let next = simd_mix(corner, corners[(index + 1) % corners.count], SIMD2(repeating: 0.7))
            return turn + (1...4).map { simd_mix(to, next, SIMD2(repeating: Float($0) / 5)) }
        }
        let count = outline.count, steps = 26
        func point(_ rho: Float, _ index: Int, _ side: Float) -> SIMD3<Float> {
            SIMD3(outline[(index + count) % count] * rho, side * depth * pow(max(0, 1 - pow(rho, 2.2)), 0.62))
        }
        func ring(_ rho: Float, _ side: Float) -> [(point: SIMD3<Float>, normal: SIMD3<Float>)] {
            (0..<count).map { index in
                let here = min(max(rho, 0.02), 0.985)
                let across = point(here + 0.012, index, side) - point(here - 0.012, index, side)
                let around = point(here, index + 1, side) - point(here, index - 1, side)
                return (point(rho, index, side), simd_normalize(simd_cross(across, around)) * side)
            }
        }
        let radii = (0...steps).map { sin(Float($0) / Float(steps) * .pi / 2) }
        return GlassMesh(rings: radii.map { ring($0, -1) } + radii.reversed().dropFirst().map { ring($0, 1) }, device: device)
    }

    /// A smooth curve through `controls`, without loops at sharp turns
    nonisolated static func smooth<V: SIMD>(_ controls: [V], steps: Int) -> [V] where V.Scalar == Float {
        let count = controls.count
        func control(_ index: Int) -> V {
            if index < 0 { return controls[0] * 2 - controls[1] }
            return index < count ? controls[index] : controls[count - 1] * 2 - controls[count - 2]
        }
        var points: [V] = []
        for span in 0..<count - 1 {
            let p = (-1...2).map { control(span + $0) }
            var knots: [Float] = [0]
            for index in 0..<3 {
                let gap = p[index + 1] - p[index]
                knots.append(knots[index] + max((gap * gap).sum().squareRoot(), 1e-6).squareRoot())
            }
            for step in 0..<steps {
                let t = knots[1] + (knots[2] - knots[1]) * Float(step) / Float(steps)
                func blend(_ a: V, _ b: V, _ from: Int, _ to: Int) -> V { a + (b - a) * ((t - knots[from]) / (knots[to] - knots[from])) }
                let a = blend(p[0], p[1], 0, 1), b = blend(p[1], p[2], 1, 2), c = blend(p[2], p[3], 2, 3)
                points.append(blend(blend(a, b, 0, 2), blend(b, c, 1, 3), 1, 2))
            }
        }
        return points + [controls[count - 1]]
    }
}

/// The upper edge of an upright round plate, which snow lies on
private struct GlassLedge {
    let radius: Float
    /// Half its depth between its round rims, and their radius
    let depth: Float
    let rim: Float

    /// Where a point over flat ground gets, from the middle of the ledge, as the ground bends over it: to the sides around the
    /// plate, and to the front and the back over the rims and down
    func place(of point: SIMD3<Float>) -> SIMD3<Float> {
        let turn = point.x / radius, ahead = max(0, abs(point.z) - depth), bend = min(ahead / rim, .pi / 2)
        let distance = radius - rim + (rim + point.y) * cos(bend) - (ahead - rim * bend)
        return SIMD3(distance * sin(turn), distance * cos(turn) - radius,
                     copysign(min(abs(point.z), depth) + (rim + point.y) * sin(bend), point.z))
    }
}

func mix(_ a: Float, _ b: Float, t: Float) -> Float { a + (b - a) * t }

func smoothstep(_ from: Float, _ to: Float, _ value: Float) -> Float {
    let t = min(1, max(0, (value - from) / (to - from)))
    return t * t * (3 - 2 * t)
}
