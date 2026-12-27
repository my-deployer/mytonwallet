import Foundation
import simd

extension GlassMesh.Data {
    /// The flat needles of a Nordmann fir, combed to both sides of its twigs and over them. The twigs hang down `slope` in rows,
    /// one over another like shingles, and fan out from the middle of each of the `boughs`. The slope takes how far up it a place
    /// is, from 0 where it is the widest to 1, and its angle around the y axis. A twig is `twig` long and turned from straight
    /// down by `lean`, in radians. A needle is `needle` wide, thick and long, and the lowest ones hang `overhang` below the slope.
    /// `snow` is how thick snow lies at a place: no needles stick out of it. None grow through a point that `isTaken`.
    ///
    /// A normal is longer than 1 and carries what the shader paints a needle with: see `glassNeedleVertex`.
    static func needles(on slope: @escaping (Float, Float) -> SIMD3<Float>, boughs: Int, twig: Float, needle: SIMD3<Float>,
                        overhang: (_ angle: Float) -> Float, lean: (_ angle: Float) -> Float,
                        snow: @escaping (_ share: Float, _ angle: Float) -> Float = { _, _ in 0 },
                        isTaken: @escaping (SIMD3<Float>) -> Bool) -> Self {
        var data = Self()
        var fir = NeedleBed(slope: slope, needle: needle, snow: snow, isTaken: isTaken)
        fir.grow(boughs: boughs, twig: twig, overhang: overhang, lean: lean)
        fir.append(to: &data)
        return data
    }
}

/// The needles over one slope. They are all laid first, as how dark each place is depends on those over it.
private struct NeedleBed {
    /// Half of a needle's outline from its root to its tip: how far along it and how wide it is there, each from 0 to 1
    private static let OUTLINE: [SIMD2<Float>] = [SIMD2(0, 0.6), SIMD2(0.3, 1), SIMD2(0.88, 0.86)]
    private static let DEEP_OUTLINE: [SIMD2<Float>] = [SIMD2(0, 0.8), SIMD2(0.8, 0.9)]
    /// A needle's section over its open underside, which is not seen: how far to the side, how far up, the normal there and whether it is
    /// the bottom of the groove
    private typealias Spot = (side: Float, up: Float, normal: SIMD2<Float>, isGroove: Bool)
    private static let SECTION: [Spot] = [
        (1, 0, SIMD2(0.95, 0.30), false), (0.66, 0.95, SIMD2(0.30, 0.95), false), (0, 0.62, SIMD2(0, 1), true),
        (-0.66, 0.95, SIMD2(-0.30, 0.95), false), (-1, 0, SIMD2(-0.95, 0.30), false),
    ]
    /// Those deep under the others are plain
    private static let DEEP_SECTION: [Spot] = [(1, 0, SIMD2(0.7, 0.7), false), (0, 0.8, SIMD2(0, 1), false), (-1, 0, SIMD2(-0.7, 0.7), false)]
    /// How far the needles turn from their twig, in radians
    private static let SPREAD: Float = 0.66
    /// Those of the hem hang closer to it
    private static let HEM_SPREAD: Float = 0.50
    /// How many parts around the slope can be left out on its far side
    private static let SECTOR_COUNT = 24

    /// A place on the slope or hanging below it: the way down it, to the right of that and out of it
    struct Place {
        let point: SIMD3<Float>
        let down: SIMD3<Float>
        let side: SIMD3<Float>
        let out: SIMD3<Float>
    }

    struct Needle {
        let root: SIMD3<Float>
        let way: SIMD3<Float>
        /// Where its flat face looks
        let face: SIMD3<Float>
        let length: Float
        let width: Float
        /// How far its tip hangs down from the way
        let bend: Float
        /// From 0 to 1: how light it is among the others, and how young
        let tone: Float
        let youth: Float
        /// In the layer under the others, which closes the gaps between them
        let isDeep: Bool
        /// Of its root: how far up the slope and over it, and what each goes by along the needle
        let distance: Float
        let height: Float
        let descent: Float
        let rise: Float

        func middle(at along: Float) -> SIMD3<Float> { root + way * length * along - face * bend * along * along }
        func distance(at along: Float) -> Float { distance - descent * length * along }
        func height(at along: Float) -> Float { height + rise * length * along - bend * along * along }
    }

    let slope: (Float, Float) -> SIMD3<Float>
    let needle: SIMD3<Float>
    let isTaken: (SIMD3<Float>) -> Bool
    /// How long the slope is
    private let whole: Float
    /// How far up the slope, from 0 to 1, evenly spread distances along it are
    private let shares: [Float]
    /// How thick the snow is
    private let snow: SlopeMap
    private var needles: [Needle] = []
    private var seed: UInt32 = 7

    init(slope: @escaping (Float, Float) -> SIMD3<Float>, needle: SIMD3<Float>, snow: @escaping (Float, Float) -> Float,
         isTaken: @escaping (SIMD3<Float>) -> Bool) {
        self.slope = slope
        self.needle = needle
        self.isTaken = isTaken
        let places = (0...40).map { slope(Float($0) / 40, 0) }
        var lengths: [Float] = [0]
        for (from, to) in zip(places, places.dropFirst()) { lengths.append(lengths[lengths.count - 1] + simd_distance(from, to)) }
        let whole = lengths[lengths.count - 1]
        var high = 1
        let shares = (0...160).map { step -> Float in
            let distance = whole * Float(step) / 160
            while high < lengths.count - 1, lengths[high] < distance { high += 1 }
            return (Float(high - 1) + (distance - lengths[high - 1]) / (lengths[high] - lengths[high - 1])) / Float(lengths.count - 1)
        }
        self.whole = whole
        self.shares = shares
        var map = SlopeMap(slope: slope, shares: shares, whole: whole, cell: 0.4 * needle.x, below: 0)
        map.fill(with: snow)
        self.snow = map
    }

    /// The next of a row of numbers from -1 to 1 that is always the same
    private mutating func random() -> Float {
        seed = seed &* 1_664_525 &+ 1_013_904_223
        return Float(seed >> 8) / Float(1 << 23) - 1
    }

    private func share(at distance: Float) -> Float { Self.share(at: distance, whole: whole, shares: shares) }

    private static func share(at distance: Float, whole: Float, shares: [Float]) -> Float {
        let place = distance / whole * Float(shares.count - 1)
        guard place > 0 else { return 0 }
        guard place < Float(shares.count - 1) else { return 1 }
        let low = Int(place)
        return mix(shares[low], shares[low + 1], t: place - Float(low))
    }

    /// The place at a distance up the slope, or below its foot when it is negative, where things hang straight down
    private func place(at distance: Float, angle: Float) -> Place {
        let height = share(at: distance)
        let low = slope(max(0, height - 0.04), angle), high = slope(min(1, height + 0.04), angle)
        let side = simd_normalize(slope(max(height, 0.001), angle + 0.03) - slope(max(height, 0.001), angle - 0.03))
        let hanging = smoothstep(0.5 * needle.z, -0.5 * needle.z, distance)
        let outward = SIMD3(sin(angle), 0, cos(angle))
        let down = simd_normalize(simd_mix(simd_normalize(low - high), SIMD3(0, -1, 0) + 0.55 * outward, SIMD3(repeating: hanging)))
        let out = simd_normalize(simd_cross(down, side))
        return Place(point: slope(height, angle) + down * max(0, -distance), down: down, side: side, out: out)
    }

    /// Which part of the tree a twig is in. Those of the hem come out from under the snow, the ones over it go under it, and
    /// the deep ones are dark and close the gaps between the others.
    enum Layer { case hem, slope, deep }

    mutating func grow(boughs: Int, twig: Float, overhang: (Float) -> Float, lean: (Float) -> Float) {
        let tips = 0.8 * needle.z, step = 0.45 * twig
        /// How many twigs `spread` apart lie around the slope at a distance up it
        func count(at distance: Float, spread: Float) -> Int {
            let middle = slope(share(at: distance), 0), around = 2 * .pi * simd_length(SIMD2(middle.x, middle.z)) / (spread * needle.z)
            return around > 0.8 * Float(boughs) ? boughs * max(1, Int((around / Float(boughs)).rounded())) : max(6, Int(around.rounded()))
        }
        func angle(_ number: Int, of count: Int, shift: Float) -> Float { (Float(number) + shift + 0.05 * random()) / Float(count) * 2 * .pi }

        // The hem, each layer of it a little shorter than the one over it
        let hemCount = count(at: 0, spread: 1)
        for layer in 0..<3 {
            for number in 0..<hemCount {
                let angle = angle(number, of: hemCount, shift: layer == 1 ? 0.5 : 0)
                let end = 0.04 * twig * random() - overhang(angle) + 0.35 * needle.z * Float(layer)
                // From just under the snow, or from as far up as it is long
                let start = min(snowFoot(at: angle).map { $0 + 0.35 * needle.z } ?? .infinity, end + tips + twig)
                addTwig(from: start, angle: angle, turn: lean(angle) + 0.04 * random(), length: max(start - end - tips, 0.3 * twig),
                        lift: (number.isMultiple(of: 2) ? 0.25 : 0.7) - 0.6 * Float(layer), layer: layer < 2 ? .hem : .deep)
            }
        }
        // The rows up the slope, of which the last one covers the very top
        let first = tips + twig + step, last = whole + 0.2 * twig + overhang(0), rows = max(1, Int(((last - first) / step).rounded()))
        for row in 0...rows {
            let distance = mix(first, last, t: Float(row) / Float(rows))
            // As many as fit around where they are the widest, which is nearer to their ends at the top
            let count = count(at: distance - overhang(0) - mix(0.6, 0.95, t: distance / whole) * twig, spread: 1.3)
            for number in 0..<count {
                let angle = angle(number, of: count, shift: row.isMultiple(of: 2) ? 0.5 : 0)
                let start = distance - overhang(angle) + 0.03 * twig * random()
                // Every other one lies higher, so that neighbors do not grow through each other
                addTwig(from: min(start, whole), angle: angle, turn: lean(angle) + 0.04 * random(), length: twig,
                        lift: number.isMultiple(of: 2) ? 0.25 : 0.75, layer: .slope)
                if row.isMultiple(of: 2) {
                    let angle = angle + .pi / Float(count)
                    addTwig(from: min(start, whole), angle: angle, turn: lean(angle), length: twig, lift: 0, layer: .deep)
                }
            }
        }
    }

    /// How far up the slope the snow begins at an angle
    private func snowFoot(at angle: Float) -> Float? {
        stride(from: Float(0), to: 0.6 * whole, by: 0.1 * needle.z).first { snow.height(at: $0, angle: angle) > 0 }
    }

    /// A twig that lies on the slope and rises from it toward its end, over the roots of the next ones
    private mutating func addTwig(from start: Float, angle: Float, turn: Float, length: Float, lift: Float, layer: Layer) {
        let isDeep = layer == .deep, tone = random(), pitch = (isDeep ? 1.9 : 1.45) * needle.x
        let stations = max(2, Int((length / pitch).rounded()))
        var distance = start, turned = angle
        for station in 0...stations {
            let along = Float(station) / Float(stations), place = place(at: distance, angle: turned)
            let way = place.down * cos(turn) + place.side * sin(turn), across = place.side * cos(turn) - place.down * sin(turn)
            let size = mix(1, 0.86, t: along), youth = layer == .hem ? 0.35 + 0.35 * along : smoothstep(0.45, 1, along)
            let height = needle.x * (isDeep ? 0.1 + lift : 0.2 + lift + 1.0 * along), root = place.point + place.out * height
            /// `around` the twig is 0 out of the slope and a right angle to its sides
            func add(around: Float, spread: Float, size: Float) {
                let around = around + 0.06 * random(), spread = spread + 0.05 * random()
                let aside = place.out * cos(around) + across * sin(around), needleWay = way * cos(spread) + aside * sin(spread)
                // It is twisted at its root, so that its face looks to the sky
                let look = place.out + SIMD3(0, 0.35, 0) + across * (0.22 * sin(around) + 0.05 * random())
                let face = simd_normalize(look - needleWay * simd_dot(look, needleWay))
                let leaf = Needle(root: root, way: needleWay, face: face, length: needle.z * size * (1 + 0.07 * random()),
                                  width: needle.x * (1 + 0.05 * random()), bend: needle.z * (0.07 + 0.03 * random()),
                                  tone: 0.5 + 0.3 * tone + 0.2 * random(), youth: youth, isDeep: isDeep,
                                  distance: distance, height: height,
                                  descent: simd_dot(needleWay, place.down), rise: simd_dot(needleWay, place.out))
                let isBlocked = (1...5).contains { isTaken(leaf.middle(at: Float($0) / 5)) }
                if !isBlocked, !isInSnow(leaf, isFromUnder: layer == .hem) { needles.append(leaf) }
            }
            if station == stations {
                for side in [Float(-1), 1, 0] { add(around: 1.45 * side, spread: 0.30 * abs(side), size: size * (side == 0 ? 1.04 : 0.88)) }
            } else {
                for side in [Float(-1), 1] { add(around: 1.45 * side, spread: layer == .slope ? Self.SPREAD : Self.HEM_SPREAD, size: size) }
                // The row over the twig
                if !isDeep { add(around: 0, spread: 0.22, size: 0.75 * size) }
            }
            distance -= length / Float(stations) * cos(turn)
            turned += length / Float(stations) * sin(turn) / max(simd_length(SIMD2(place.point.x, place.point.z)), needle.z)
        }
    }

    /// Whether snow hides the needle or the needle lies on it. It may go under the snow's edge or, at its foot, come out from there.
    private func isInSnow(_ leaf: Needle, isFromUnder: Bool) -> Bool {
        let across = simd_cross(leaf.way, leaf.face) * leaf.width / 2, steps = 10
        // How many places along it are under the snow and in or over it, and the first and the last of both
        var hidden = 0, over = 0, first = steps, last = 0
        for step in 0...steps {
            let along = Float(step) / Float(steps), distance = leaf.distance(at: along)
            var depths = SIMD3<Float>.zero
            if snow.isAny(at: distance) {
                let middle = leaf.middle(at: along), left = middle - across, right = middle + across
                depths = SIMD3(snow.height(at: distance, angle: atan2(left.x, left.z)), snow.height(at: distance, angle: atan2(middle.x, middle.z)),
                               snow.height(at: distance, angle: atan2(right.x, right.z)))
            }
            // Under the slope it is hidden too
            if depths.min() > leaf.height(at: along) + needle.y / 2 {
                hidden += 1
            } else if depths.max() > 0 {
                over += 1
            } else {
                continue
            }
            first = min(first, step)
            last = step
        }
        let covered = hidden + over
        guard covered > 0 else { return false }
        // What is seen of it has to be in one piece, and long enough not to look like a stub
        if isFromUnder { return covered > 5 || last >= covered || over > (hidden == 0 ? 2 : 1) }
        return hidden == 0 ? over > 1 : covered > 7 || first <= steps - covered || over > 2
    }

    /// Writes the needles down sector by sector
    func append(to data: inout GlassMesh.Data) {
        let cover = cover()
        let sectors = Dictionary(grouping: needles) { leaf in
            let middle = leaf.middle(at: 0.5), turn = atan2(middle.x, middle.z) / (2 * .pi) + 0.5
            return min(Int(turn * Float(Self.SECTOR_COUNT)), Self.SECTOR_COUNT - 1)
        }
        for sector in 0..<Self.SECTOR_COUNT {
            let start = data.triangles.count
            append(sectors[sector] ?? [], under: cover, to: &data.vertices, &data.triangles)
            data.sectors.append(start..<data.triangles.count)
        }
    }

    /// Writes `needles` down as vertices, each with how open its place is
    private func append(_ needles: [Needle], under cover: SlopeMap, to data: inout [Float], _ triangles: inout [UInt32]) {
        for leaf in needles {
            let outline = leaf.isDeep ? Self.DEEP_OUTLINE : Self.OUTLINE, section = leaf.isDeep ? Self.DEEP_SECTION : Self.SECTION
            let start = UInt32(data.count / 6), sides = UInt32(section.count), rings = UInt32(outline.count)
            let across = simd_cross(leaf.way, leaf.face)
            func open(at point: SIMD3<Float>, along: Float, height: Float) -> Float {
                openness(on: cover, at: leaf.distance(at: along), angle: atan2(point.x, point.z), height: height)
                    * (leaf.isDeep ? 0.6 : mix(0.62, 1, t: along))
            }
            func add(_ point: SIMD3<Float>, _ normal: SIMD3<Float>, open: Float, isGroove: Bool = false) {
                let paint = (isGroove ? 1 : 0) + 2 * Int(3.99 * leaf.tone) + 8 * Int(3.99 * leaf.youth)
                let packed = simd_normalize(normal) * (Float(paint) + 1.05 + 0.9 * open)
                data.append(point.x)
                data.append(point.y)
                data.append(point.z)
                data.append(packed.x)
                data.append(packed.y)
                data.append(packed.z)
            }
            for ring in outline {
                let middle = leaf.middle(at: ring.x), height = leaf.height(at: ring.x)
                // On its left edge, its middle and its right edge
                let edge = across * ring.y * leaf.width / 2, top = height + needle.y / 4
                let places = SIMD3(open(at: middle - edge, along: ring.x, height: top), open(at: middle, along: ring.x, height: top),
                                   open(at: middle + edge, along: ring.x, height: top))
                for spot in section {
                    let point = middle + across * spot.side * ring.y * leaf.width / 2 + leaf.face * spot.up * needle.y / 2 * (0.4 + 0.6 * ring.y)
                    add(point, across * spot.normal.x + leaf.face * spot.normal.y,
                        open: spot.side == 0 ? places.y : spot.side < 0 ? places.x : places.z, isGroove: spot.isGroove)
                }
            }
            let tip = leaf.middle(at: 1)
            add(tip, leaf.way + 0.5 * leaf.face, open: open(at: tip, along: 1, height: leaf.height(at: 1)))
            for side in 0..<sides - 1 {
                let next = side + 1
                for ring in 0..<rings - 1 {
                    let a = start + ring * sides + next, b = start + ring * sides + side, c = a + sides, d = b + sides
                    triangles.append(contentsOf: [a, b, c, b, d, c])
                }
                triangles.append(contentsOf: [start + (rings - 1) * sides + next, start + (rings - 1) * sides + side, start + rings * sides])
            }
        }
    }

    /// How high the needles stand over each cell of the slope
    private func cover() -> SlopeMap {
        var cover = SlopeMap(slope: slope, shares: shares, whole: whole, cell: 0.4 * needle.x, below: 4 * needle.z)
        for leaf in needles {
            let across = simd_cross(leaf.way, leaf.face) * leaf.width * 0.36, steps = Int(leaf.length / cover.cell) + 1
            for step in 0...steps {
                let along = Float(step) / Float(steps), middle = leaf.middle(at: along), distance = leaf.distance(at: along)
                let height = leaf.height(at: along) + needle.y / 2
                for point in [middle - across, middle, middle + across] { cover.raise(at: distance, angle: atan2(point.x, point.z), to: height) }
            }
        }
        return cover
    }

    /// The ways to the places around one that can shade it, in cells: up the slope, to the side and how far
    private static let AROUND: [SIMD3<Float>] = (0..<8).flatMap { index -> [SIMD3<Float>] in
        let near = Float(index) * .pi / 4, far = near + 0.4
        return [SIMD3(2.5 * cos(near), 2.5 * sin(near), 2.5), SIMD3(6 * cos(far), 6 * sin(far), 6)]
    }

    /// From 0 deep between the needles to 1 where nothing around stands higher
    private func openness(on cover: SlopeMap, at distance: Float, angle: Float, height: Float) -> Float {
        var shade: Float = 0
        for way in Self.AROUND {
            let over = cover.height(at: distance + way.x * cover.cell, angle: angle, aside: way.y) - height
            shade += min(max(over / (way.z * cover.cell) - 0.12, 0), 1)
        }
        return max(0, 1 - shade / 7)
    }

    /// Heights over the slope, in rows of cells around it
    private struct SlopeMap {
        let cell: Float
        /// The number of the lowest row, which is under the slope's foot
        private let low: Int
        private let rows: [(start: Int, count: Int, share: Float)]
        private var heights: [Float]
        private var highest: [Float]

        init(slope: (Float, Float) -> SIMD3<Float>, shares: [Float], whole: Float, cell: Float, below: Float) {
            self.cell = cell
            let low = -Int(below / cell)
            var start = 0
            rows = (low...Int(whole / cell)).map { row in
                let share = share(at: Float(row) * cell, whole: whole, shares: shares), point = slope(share, 0)
                let count = max(6, Int(2 * .pi * simd_length(SIMD2(point.x, point.z)) / cell))
                defer { start += count }
                return (start, count, share)
            }
            self.low = low
            heights = Array(repeating: 0, count: start)
            highest = Array(repeating: 0, count: rows.count)
        }

        /// `height` takes how far up the slope a place is, from 0 to 1, and its angle
        mutating func fill(with height: (Float, Float) -> Float) {
            for (index, row) in rows.enumerated() {
                for column in 0..<row.count {
                    let value = height(row.share, (Float(column) + 0.5) / Float(row.count) * 2 * .pi)
                    heights[row.start + column] = value
                    highest[index] = max(highest[index], value)
                }
            }
        }

        private func row(at distance: Float) -> Int { min(max(Int((distance / cell).rounded()) - low, 0), rows.count - 1) }

        /// `aside` is how many cells to the right of the angle
        private func index(row: Int, angle: Float, aside: Float = 0) -> Int {
            let row = rows[row], column = Int((angle / (2 * .pi) * Float(row.count) + aside).rounded(.down)) % row.count
            return row.start + (column < 0 ? column + row.count : column)
        }

        mutating func raise(at distance: Float, angle: Float, to height: Float) {
            let place = index(row: row(at: distance), angle: angle)
            heights[place] = max(heights[place], height)
        }

        func height(at distance: Float, angle: Float, aside: Float = 0) -> Float { heights[index(row: row(at: distance), angle: angle, aside: aside)] }

        /// Whether anything is over the slope at this distance up it
        func isAny(at distance: Float) -> Bool { highest[row(at: distance)] > 0 }
    }
}
