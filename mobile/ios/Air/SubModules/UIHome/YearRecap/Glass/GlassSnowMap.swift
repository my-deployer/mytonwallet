import Metal
import simd

/// How high over the smoothed shape of the body the border of the snow is, and which share of the snow's thickness an edge of the
/// body takes up at most where it stands out of that shape
private let LIFT: Float = 2
private let EDGE_SHARE: Float = 0.65
/// How far behind the front of the body the snow goes on from its border, round as the front, how much narrower it gets there, and
/// at which angles of this curve the mesh has points
private let SINKING: Float = 8
private let NARROWING: Float = 5
private let UNDERSIDE_TURNS: [Float] = [0.7, 1.35]
/// How far below its surroundings a hollow is where its shade is the darkest, and how long the normals are there. Their length is how
/// open a place is.
private let DEEPEST_HOLLOW: Float = 3.5
private let SHADE_OPENNESS: Float = 0.45
/// The squares of shares of the whole thickness at which the mesh is cut, so that the round border is even
private let CUTS: [Float] = [0, 0.05, 0.18, 0.42, 0.75]

/// Snow on the front of a body, as a map of places with x to the right and y up. Its surface is one height toward the viewer over
/// each place, so that it cannot fold or tear, whatever it lies on.
struct GlassSnowMap {
    let origin: SIMD2<Float>
    let step: Float
    let columns: Int
    let rows: Int
    /// How far inside the border each place is, below 0 around the snow, row by row from the origin up. The border stays a few
    /// places away from the ends of the map.
    var insides: [Float]
    /// How far to the viewer the front of the body is there, 0 where there is none
    var ground: [Float]

    init(from low: SIMD2<Float>, to high: SIMD2<Float>, step: Float) {
        origin = low
        self.step = step
        columns = Int(((high.x - low.x) / step).rounded(.up)) + 1
        rows = Int(((high.y - low.y) / step).rounded(.up)) + 1
        insides = [Float](repeating: -.infinity, count: columns * rows)
        ground = [Float](repeating: 0, count: columns * rows)
    }

    func place(_ index: Int) -> SIMD2<Float> { origin + step * SIMD2(Float(index % columns), Float(index / columns)) }

    /// How far each place is from a line through `points`, `reach` where it is further
    func distances(to points: [SIMD2<Float>], within reach: Float) -> [Float] {
        var squares = [Float](repeating: reach * reach, count: insides.count)
        for (from, to) in zip(points, points.dropFirst()) {
            let way = to - from, length = max(simd_length_squared(way), 0.001)
            let low = (simd_min(from, to) - reach - origin) / step, high = (simd_max(from, to) + reach - origin) / step
            for row in max(0, Int(low.y))..<max(0, min(rows, Int(high.y) + 1)) {
                let up = origin.y + Float(row) * step - from.y
                for column in max(0, Int(low.x))..<max(0, min(columns, Int(high.x) + 1)) {
                    let aside = origin.x + Float(column) * step - from.x, share = min(1, max(0, (aside * way.x + up * way.y) / length))
                    let x = aside - share * way.x, y = up - share * way.y, index = row * columns + column
                    squares[index] = min(squares[index], x * x + y * y)
                }
            }
        }
        return squares.map { $0.squareRoot() }
    }

    /// The snow, `thickness` thick from `rounding` inside its border on, and with a round border
    @MainActor func mesh(thickness: Float, rounding: Float, device: MTLDevice) -> GlassMesh? {
        // The square of a quarter circle has an even slope at the border and none at the top
        let squares = smoothed(insides.map { inside in
            let share = min(1, inside / rounding)
            return share > 0 ? share * (2 - share) : max(-1, 2 * share)
        }, over: 1)
        let bed = smoothed(widened(zip(smoothed(ground, over: 4), zip(ground, squares)).map { smooth, place in
            max(smooth + LIFT, place.0 + 1 - EDGE_SHARE * thickness * max(0, place.1))
        }, over: 2), over: 1)
        let openness = smoothed(zip(smoothed(bed, over: 4), bed).map { mix(1, SHADE_OPENNESS, t: smoothstep(0, DEEPEST_HOLLOW, $0 - $1)) }, over: 2)

        var data: [Float] = [], triangles: [UInt32] = [], corners = [UInt32?](repeating: nil, count: squares.count)
        func slope(of values: [Float], at index: Int) -> SIMD2<Float> {
            SIMD2(values[index + 1] - values[index - 1], values[index + columns] - values[index - columns]) / (2 * step)
        }
        /// Adds a corner a `share` of the way from one place to another, on the snow or at a `turn` of its round underside
        func corner(_ from: Int, _ to: Int, _ share: Float, turn: Float = 0) -> UInt32 {
            func blend(_ values: [Float]) -> Float { mix(values[from], values[to], t: share) }
            func blend(slopeOf values: [Float]) -> SIMD2<Float> { simd_mix(slope(of: values, at: from), slope(of: values, at: to), SIMD2(repeating: share)) }
            let outward = -0.5 * thickness * thickness * blend(slopeOf: squares), bottom = blend(bed)
            var point = SIMD3(simd_mix(place(from), place(to), SIMD2(repeating: share)), bottom), normal: SIMD3<Float>
            if turn > 0 {
                let side = outward / max(simd_length(outward), 0.001), inward = NARROWING * (1 - cos(turn)) * side
                normal = SIMD3(side * cos(turn), -sin(turn))
                point -= SIMD3(inward, (bottom - min(ground[from], ground[to]) + SINKING) * sin(turn))
            } else {
                let height = thickness * max(0, blend(squares)).squareRoot()
                normal = SIMD3(outward - height * blend(slopeOf: bed), height)
                point.z += height
            }
            normal *= blend(openness) / max(simd_length(normal), 0.001)
            data.append(contentsOf: [point.x, point.y, point.z, normal.x, normal.y, normal.z])
            return UInt32(data.count / 6 - 1)
        }
        func corner(_ index: Int) -> UInt32 {
            let number = corners[index] ?? corner(index, index, 0)
            corners[index] = number
            return number
        }
        /// Fills the part under snow of a triangle, its places counter-clockwise, cut along lines of even thickness
        func fill(_ places: (Int, Int, Int)) {
            var (low, middle, high) = places, isTurned = false
            func sort(_ a: inout Int, _ b: inout Int) {
                if squares[a] > squares[b] { swap(&a, &b); isTurned.toggle() }
            }
            sort(&low, &middle)
            sort(&middle, &high)
            sort(&low, &middle)
            func append(_ polygon: [UInt32]) {
                for index in 1..<polygon.count - 1 {
                    triangles.append(contentsOf: isTurned ? [polygon[0], polygon[index + 1], polygon[index]] : [polygon[0], polygon[index], polygon[index + 1]])
                }
            }
            func share(_ square: Float, from: Int, to: Int) -> Float { (square - squares[from]) / (squares[to] - squares[from]) }
            var polygon = squares[low] > 0 ? [corner(low)] : [], isPastMiddle = false
            for square in CUTS where square >= squares[low] && square < squares[high] {
                if !isPastMiddle, squares[middle] <= square {
                    isPastMiddle = true
                    if !polygon.isEmpty { polygon.append(corner(middle)) }
                }
                let (from, to) = isPastMiddle ? (middle, high) : (low, middle)
                let long = share(square, from: low, to: high), short = share(square, from: from, to: to)
                let line = [corner(low, high, long), corner(from, to, short)]
                if polygon.isEmpty {
                    var rim = line
                    for turn in UNDERSIDE_TURNS {
                        let next = [corner(low, high, long, turn: turn), corner(from, to, short, turn: turn)]
                        append(rim.reversed() + next)
                        rim = next
                    }
                } else {
                    append(polygon + line.reversed())
                }
                polygon = line
            }
            append(polygon + (isPastMiddle ? [corner(high)] : [corner(middle), corner(high)]))
        }

        for row in 1..<rows - 2 {
            for column in 1..<columns - 2 {
                let a = row * columns + column, b = a + 1, c = a + columns, d = c + 1
                let halves = (row + column).isMultiple(of: 2) ? [(a, b, d), (a, d, c)] : [(a, b, c), (b, d, c)]
                for places in halves where max(squares[places.0], squares[places.1], squares[places.2]) > 0 { fill(places) }
            }
        }
        return GlassMesh(vertices: data, triangles: triangles, device: device)
    }

    /// Means of `values` over so many places to each side, taken three times, which is close to a bell
    private func smoothed(_ values: [Float], over reach: Int) -> [Float] {
        let mean = { (line: [Float]) -> [Float] in
            var sum = (-reach - 1..<reach).reduce(Float(0)) { $0 + line[min(max($1, 0), line.count - 1)] }
            return line.indices.map { index in
                sum += line[min(index + reach, line.count - 1)] - line[max(index - reach - 1, 0)]
                return sum / Float(2 * reach + 1)
            }
        }
        return (0..<3).reduce(values) { values, _ in filtered(values, by: mean) }
    }

    /// The highest of `values` over so many places to each side
    private func widened(_ values: [Float], over reach: Int) -> [Float] {
        filtered(values) { line in line.indices.map { line[max(0, $0 - reach)...min(line.count - 1, $0 + reach)].max()! } }
    }

    /// `values` with `filter` used on each row and then on each column of them
    private func filtered(_ values: [Float], by filter: ([Float]) -> [Float]) -> [Float] {
        var values = values
        for start in stride(from: 0, to: values.count, by: columns) {
            values.replaceSubrange(start..<start + columns, with: filter(Array(values[start..<start + columns])))
        }
        for column in 0..<columns {
            for (row, value) in filter((0..<rows).map { values[$0 * columns + column] }).enumerated() { values[row * columns + column] = value }
        }
        return values
    }
}
