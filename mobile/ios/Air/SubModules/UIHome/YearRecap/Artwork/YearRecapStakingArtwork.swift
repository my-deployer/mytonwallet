import CoreGraphics
import Foundation
import Metal
import simd

/// Lying coins are seen at a sharp angle, so a deeper gold parts one from another
private let STACK_GOLD = GlassTint(light: SIMD3(1, 0.91, 0.50), dark: SIMD3(0.80, 0.50, 0.08), edge: SIMD3(0.66, 0.36, 0.04))

/// The tiers from the lowest one up. `rest` is how far a tier is turned to the right where the tree looks best, in radians.
/// So many coins hang evenly from the tips of its boughs, the first one from the front. From tier to tier they are half a step apart,
/// so that they hang as on a chequered board.
private let TIERS: [(radius: Float, boughs: Int, rest: Float, coins: Int, coinScale: Float)] = [
    (113, 12, 0.10, 0, 1), (93, 12, 0.5 - .pi / 4, 4, 1), (72, 8, 0.5, 4, 0.92), (50, 8, 0.5 - .pi / 4, 4, 0.76),
]
/// Half of a tier's section in its radii, from the middle of the bottom around the hem to the top
private let TIER_SECTION: [SIMD2<Float>] = [
    SIMD2(0, -0.02), SIMD2(0.50, -0.05), SIMD2(0.82, -0.10), SIMD2(0.94, -0.10), SIMD2(1, -0.03), SIMD2(0.985, 0.06), SIMD2(0.90, 0.14),
    SIMD2(0.76, 0.23), SIMD2(0.60, 0.37), SIMD2(0.43, 0.58), SIMD2(0.28, 0.82), SIMD2(0.14, 0.97), SIMD2(0, 1.01),
]
/// How far in the hem goes between two boughs and how far down their tips hang, in the tier's radii
private let BOUGH_DEPTH: Float = 0.17
private let BOUGH_DROOP: Float = 0.12
private let BOUGH_SEGMENTS = 24
/// How high over a hem the next tier stands, in the tier's radii
private let TIER_STEP: Float = 0.62
/// In points: how long a twig is, how wide, thick and long its needles are, and how far they hang below the hem
private let TWIG_LENGTH: Float = 30
private let NEEDLE_SIZE = SIMD3<Float>(3.7, 1.1, 15)
private let NEEDLE_OVERHANG: Float = 16
/// How far a twig turns to the side of the bough it grows from, in radians
private let TWIG_LEAN: Float = 0.35

/// The garland winds once around a tier between these radii of its slope, a little over the boughs
private let GARLAND_RADII: (low: Float, high: Float) = (0.78, 0.62)
private let GARLAND_GAP: Float = 0.14
private let BULBS_PER_BOUGH = 2
private let STRING_STEPS = 6
private let STRING_WIDTH: Float = 1.8
private let STRING_OPACITY: Float = 0.25
/// The colors of the bulbs, which take turns along the garland
private let BULB_COLORS: [SIMD3<Float>] = [
    SIMD3(1, 0.24, 0.20), SIMD3(1, 0.76, 0.18), SIMD3(0.30, 0.92, 0.42), SIMD3(0.24, 0.62, 1), SIMD3(0.90, 0.36, 1),
]
/// The bulbs light up one after another from the foot of the tree to its star
private let GARLAND_START = 0.5
private let GARLAND_DURATION = 0.4

/// The middle of the lowest hem
private let TREE_PLACE = SIMD3<Float>(0, -16, 0)
/// The viewer looks at the tree from a little above
private let TREE_PITCH: Float = 11
/// In radians a second
private let TREE_SPEED: Float = 0.2
private let TRUNK_RADIUS: Float = 15
/// From the lowest hem down to the ground
private let TRUNK_LENGTH: Float = 89

/// The trunk rises out of the snow, and the tiers open on it one after another from the lowest one up
private let TRUNK_START = 0.0
private let TIER_START = 0.04
private let TIER_INTERVAL = 0.08
/// How much farther a tier has to turn when it starts to open, in radians
private let TIER_TURN: Float = 1.6
private let TIER_TURN_DURATION = 1.1
/// From when a tier starts to open to its first coin, and from one coin to the next
private let COIN_DELAY = 0.22
private let COIN_INTERVAL = 0.04

/// The star comes out on the first tier and goes up with the top of the tree
private let STAR_START = 0.12
private let STAR_RADIUS: Float = 33
private let STAR_HALO = SIMD3<Float>(1, 0.80, 0.27)

private let COIN_RADIUS: Float = 20
private let CAP_RADIUS: Float = 5
/// From the hem to a coin's top
private let COIN_GAP: Float = 5
/// How far a coin goes outward for a point down, to lie on the tier under it
private let COIN_LEAN: Float = 0.5
private let PERCENT_SIZE: CGFloat = 34

/// The snow that the tree and everything around it stand in. The first swell is under the tree, the next two rise behind the stacks,
/// each gift has one, and the coin in front of the trunk lies on the last but one.
@MainActor private let BANK = GlassSnowbank(depth: 10, swells: [
    (SIMD2(2, -10), SIMD2(112, 66), 13), (SIMD2(-34, -50), SIMD2(66, 36), 22), (SIMD2(66, -46), SIMD2(58, 34), 19),
    (SIMD2(-107, 30), SIMD2(49, 52), 12), (SIMD2(109, 14), SIMD2(48, 48), 12), (SIMD2(-12, 58), SIMD2(52, 37), 15.5), (SIMD2(62, 48), SIMD2(41, 36), 13.5),
])

/// The stacks of coins around the trunk from the far one to the near one, on the ground
private let STACK_COIN: Float = 23
private let STACK_STEP: Float = 6.1
private let STACKS: [(place: SIMD3<Float>, count: Int)] = [(SIMD3(55, 4, -13), 4), (SIMD3(-57, 4, -4), 3), (SIMD3(-13, 8.5, 61), 1)]
private let STACK_START = 0.35
private let STACK_INTERVAL = 0.04
/// Wrapped in foil of these colors, which gets deeper where it reflects the ground, with large snowflakes of the last one
private let PURPLE_FOIL = GlassTint(light: SIMD3(0.92, 0.50, 1), dark: SIMD3(0.40, 0.09, 0.78), edge: SIMD3(1, 0.10, 0.60))
private let BLUE_FOIL = GlassTint(light: SIMD3(0.45, 0.86, 1), dark: SIMD3(0.02, 0.36, 0.86), edge: SIMD3(1, 0.10, 0.60))
private let GIFTS: [(place: SIMD3<Float>, size: Float, yaw: Float, tint: GlassTint)] = [
    (SIMD3(97, 15, 22), 37, -26, BLUE_FOIL), (SIMD3(-97, 18, 37), 46, 24, PURPLE_FOIL),
]
private let GIFT_START = 0.45
/// A box one point wide and its ribbon, whose bow is almost as wide as the box
private let BOX_SIZE = SIMD3<Float>(1, 0.86, 1)
private let RIBBON_SIZE = SIMD3<Float>(0.19, 0.89, 1.03)
private let BOW_SIZE: Float = 0.92

/// The year's rewards under a Christmas tree, which stands in the snow among coins and gifts and is hung with them
@MainActor final class YearRecapStakingArtwork: GlassArtwork {
    private struct Tier {
        let boughs: GlassMesh
        /// The garland's string and the bulbs on it
        let string: [SIMD3<Float>]
        let bulbs: [SIMD3<Float>]
    }

    private let device: MTLDevice
    private let tiers: [Tier]
    /// Of each tier. There are so many that they are made while the page before this one shows.
    private var needles: [GlassMesh?] = []
    private let trunk: GlassMesh
    private let bank: GlassMesh
    private let cylinder: GlassMesh
    private let star: GlassMesh
    private let box: GlassMesh
    private let ribbon: GlassMesh
    private let bow: GlassMesh
    private let coin: GlassMesh
    private let stackCoin: GlassMesh
    private let logo: (picture: MTLTexture, rim: GlassTint)?
    private let percent: GlassText
    private let amount: GlassCounter

    /// `format` makes the text of `amount` and of the numbers it counts up through, without a currency, which the mark `unit`
    /// stands for. `title` is over them. `logo` is the token's round logo on the coins; without one they are golden and bear a percent sign.
    init?(renderer: GlassRenderer, title: String, amount: Double, format: @escaping (Double) -> String, unit: CGImage?, logo: CGImage?) {
        let typesetter = renderer.typesetter
        device = renderer.device
        tiers = TIERS.compactMap { [device] look in
            let segments = look.boughs * BOUGH_SEGMENTS, string = garland(rest: look.rest, count: look.boughs)
            let boughs = GlassMesh.sculpture(BODY_SECTION, segments: segments, device: device) { bough($0, at: $1, of: look.boughs) }
            let bulbs = stride(from: 0, to: string.count, by: STRING_STEPS).map { string[$0] }
            return boughs.map { Tier(boughs: $0, string: string, bulbs: bulbs) }
        }
        guard tiers.count == TIERS.count, let trunk = GlassMesh.trunk(radius: TRUNK_RADIUS, length: TRUNK_LENGTH, device: device),
              let bank = BANK.mesh(device: device),
              let cylinder = GlassMesh.cylinder(rounding: 0.3, device: device), let star = GlassMesh.star(device: device),
              let coin = GlassMesh.coin(isSmall: true, device: device), let stackCoin = GlassMesh.rimmedCoin(device: device),
              let box = GlassMesh.slab(size: BOX_SIZE, corner: 0.12, rim: 0.12, device: device),
              let ribbon = GlassMesh.slab(size: RIBBON_SIZE, corner: 0.05, rim: 0.05, device: device),
              let bow = GlassMesh.bow(device: device) else { return nil }
        self.trunk = trunk
        self.bank = bank
        self.cylinder = cylinder
        self.star = star
        self.coin = coin
        self.stackCoin = stackCoin
        self.box = box
        self.ribbon = ribbon
        self.bow = bow
        self.logo = logo.flatMap { logo in
            guard let picture = renderer.picture(logo), let rim = GlassTint(edgeOf: logo) else { return nil }
            return (picture, rim)
        }
        percent = typesetter.text("%", size: PERCENT_SIZE)
        self.amount = GlassCounter(typesetter, title: title, value: amount, isAmount: true, unit: unit, format: format)
    }

    func load() async {
        let data = await Task.detached(priority: .userInitiated) { TIERS.indices.map(needleData(of:)) }.value
        needles = data.map { GlassMesh($0, device: device) }
    }

    var taps: [GlassTap] { amount.taps }

    func frame(at moment: GlassMoment, on board: GlassBoard) -> GlassFrame {
        var frame = GlassFrame()
        frame.addBackdrop(at: moment, on: board.screen)
        frame.addTurnable(on: GlassPose(TREE_PLACE, pitch: TREE_PITCH), at: moment) { frame in
            let tree = GlassPose(TREE_PLACE, pitch: TREE_PITCH, roll: 1.2 * moment.sway(5.6))
            let ground = GlassPose(TREE_PLACE, pitch: TREE_PITCH).placing(GlassPose(SIMD3(0, -TRUNK_LENGTH, 0)))
            frame.add(GlassBody(mesh: bank, pose: ground.placing(GlassPose(scale: moment.spring(from: 0))), tint: .snow, surface: .snow))
            addStacks(on: ground, to: &frame, at: moment)
            let top = addTree(at: tree, to: &frame, at: moment)
            addGifts(on: ground, to: &frame, at: moment)
            addStar(over: top, to: &frame, at: moment)
        }
        frame.addSnowfall(at: moment, on: board.screen)

        amount.add(to: &frame, at: moment, on: board)
        return frame
    }

    // MARK: - Tree

    /// Grows the tree out of the snow and returns where its top is
    private func addTree(at tree: GlassPose, to frame: inout GlassFrame, at moment: GlassMoment) -> SIMD3<Float> {
        let trunkGrowth = moment.spring(from: TRUNK_START)
        var height = TRUNK_LENGTH * (trunkGrowth - 1), top = height
        frame.add(GlassBody(mesh: trunk, pose: tree.placing(GlassPose(SIMD3(0, -TRUNK_LENGTH, 0), scale: trunkGrowth)), tint: .wood, surface: .wood,
                            restScale: 1))
        for (index, look) in TIERS.enumerated() {
            let start = TIER_START + TIER_INTERVAL * Double(index), growth = moment.spring(from: start)
            let turn = look.rest + TREE_SPEED * moment.drift
                - TIER_TURN * (1 - moment.progress(from: start, duration: TIER_TURN_DURATION))
            let pose = tree.placing(GlassPose(SIMD3(0, height, 0), yaw: turn * 180 / .pi, scale: look.radius * growth))
            let coins = (0..<look.coins).map { place in
                (angle: 2 * .pi * Float(place) / Float(look.coins),
                 scale: look.coinScale * moment.spring(from: start + COIN_DELAY + COIN_INTERVAL * Double(place)))
            }
            for (angle, scale) in coins where cos(angle + turn) < 0 { hangCoin(at: angle, turn: turn, on: pose, scale: scale, to: &frame) }
            let tier = tiers[index]
            frame.add(GlassBody(mesh: tier.boughs, pose: pose, tint: .bough, surface: .bough, restScale: look.radius))
            if index < needles.count, let needles = needles[index] {
                frame.add(GlassBody(mesh: needles, pose: pose, tint: .fir, surface: .needles, restScale: look.radius))
            }
            addGarland(of: index, at: pose, growth: growth, to: &frame, at: moment)
            for (angle, scale) in coins where cos(angle + turn) >= 0 { hangCoin(at: angle, turn: turn, on: pose, scale: scale, to: &frame) }
            top = max(top, height + look.radius * growth)
            height += look.radius * TIER_STEP * growth
        }
        return tree.point(SIMD3(0, top, 0))
    }

    /// A tier's garland, along which a wave of light runs. The coins cover it, although it winds around the tree in front of them.
    private func addGarland(of tier: Int, at pose: GlassPose, growth: Float, to frame: inout GlassFrame, at moment: GlassMoment) {
        let bulbs = tiers[tier].bulbs
        frame.add(GlassLine(points: tiers[tier].string.map(pose.point), width: STRING_WIDTH, glow: 0, opacity: STRING_OPACITY))
        frame.add(bulbs.enumerated().flatMap { index, bulb -> [GlassLight] in
            let share = (Double(tier) + Double(index) / Double(bulbs.count)) / Double(TIERS.count)
            let light = moment.progress(from: GARLAND_START + GARLAND_DURATION * share, duration: 0.3)
            let shine = 0.62 + 0.38 * moment.sway(2.4, phase: -Double(index) / 5)
            let place = pose.point(bulb) + SIMD3(0, 0, 5), color = BULB_COLORS[index % BULB_COLORS.count]
            return [
                // Deeper than the bulb, as it adds to the color behind it
                GlassLight(.glow, at: place, size: 32 * light, color: color * color, opacity: shine),
                GlassLight(.dot, at: place, size: 13 * growth, color: color),
                GlassLight(.dot, at: place, size: 9, color: simd_mix(color, SIMD3(1, 1, 1), SIMD3(repeating: 0.7)), opacity: shine * light),
            ]
        })
    }

    /// Hangs a coin from the tip of a bough at `angle` around a tier, which is turned by `turn`
    private func hangCoin(at angle: Float, turn: Float, on tier: GlassPose, scale: Float, to frame: inout GlassFrame) {
        let hook = tier.point(SIMD3(0.95 * sin(angle), -0.18, 0.95 * cos(angle)))
        let right = sin(angle + turn), front = cos(angle + turn), down = simd_normalize(SIMD3(COIN_LEAN * right, -1, COIN_LEAN * front))
        var cap = GlassPose(hook + down * COIN_GAP / 2, scale: CAP_RADIUS * scale)
        cap.rotation = simd_quatf(from: SIMD3(0, -1, 0), to: down)
        frame.add(GlassBody(mesh: cylinder, pose: cap, tint: .brass, surface: .brass))
        let radius = COIN_RADIUS * scale
        let pose = GlassPose(hook + down * (COIN_GAP + radius), yaw: 50 * right).placing(GlassPose(pitch: -14, scale: radius))
        frame.add(GlassBody(mesh: coin, pose: pose, tint: logo?.rim ?? .gold, surface: .enamel, picture: logo?.picture))
        guard logo == nil else { return }
        let percentPose = GlassPose(SIMD3(0, 0, GlassMesh.coinFace + 0.02), scale: 1 / COIN_RADIUS)
        frame.add(GlassFigures(text: percent, pose: pose.placing(percentPose), depth: 3))
    }

    private func addStar(over top: SIMD3<Float>, to frame: inout GlassFrame, at moment: GlassMoment) {
        let growth = moment.spring(from: STAR_START)
        let place = top + SIMD3(0, 8 + 14 * growth, 14), behind = place - SIMD3(0, 0, 44)
        frame.add([
            GlassLight(.glow, at: behind, size: 220 * growth, color: STAR_HALO, opacity: 0.34),
        ])
        frame.lamps = [GlassLamp(position: place - SIMD3(0, 6, 5), reach: 52, color: STAR_HALO, strength: 1.5 * growth)]
        let pose = GlassPose(place, yaw: 14 * moment.sway(5) + 120 * (1 - growth), roll: 5, scale: STAR_RADIUS * growth)
        frame.add(GlassBody(mesh: star, pose: pose, tint: .brass, surface: .brass))
    }

    // MARK: - Foot

    private func addStacks(on ground: GlassPose, to frame: inout GlassFrame, at moment: GlassMoment) {
        var start = STACK_START
        for (place, count) in STACKS {
            for index in 0..<count {
                let growth = moment.spring(from: start)
                start += STACK_INTERVAL
                // A stack is never quite straight
                let offset = SIMD3(1.6 * sin(Float(index) * 2.4 + place.x), STACK_STEP * Float(index) + 24 * max(0, 1 - growth), 0)
                let pose = ground.placing(GlassPose(place + offset, pitch: -90, scale: STACK_COIN * growth))
                frame.add(GlassBody(mesh: stackCoin, pose: pose, tint: STACK_GOLD, surface: .brass))
            }
        }
    }

    private func addGifts(on ground: GlassPose, to frame: inout GlassFrame, at moment: GlassMoment) {
        for (index, gift) in GIFTS.enumerated() {
            let growth = moment.spring(from: GIFT_START + 0.12 * Double(index))
            let pose = ground.placing(GlassPose(gift.place, yaw: gift.yaw, scale: gift.size * growth))
            frame.add([
                GlassBody(mesh: box, pose: pose, tint: gift.tint, surface: .foil, restScale: gift.size),
                GlassBody(mesh: ribbon, pose: pose.placing(GlassPose(yaw: 90)), tint: .pearl, surface: .pearl),
                GlassBody(mesh: ribbon, pose: pose, tint: .pearl, surface: .pearl),
                GlassBody(mesh: bow, pose: pose.placing(GlassPose(SIMD3(0, RIBBON_SIZE.y / 2, 0), scale: BOW_SIZE)), tint: .pearl, surface: .pearl),
            ])
        }
    }
}

// MARK: - Shapes of a tier, in its radii

private let SECTION = GlassMesh.smooth(TIER_SECTION, steps: 5)
/// The dark body under the needles: a little smaller and flat underneath, so that the hem is all needles
private let BODY_SECTION = SECTION.map { SIMD2($0.x * 0.98, max($0.y, -0.02) - 0.015) }
/// The point of the section where the hem is the widest
private let HEM = SECTION.indices.max { SECTION[$0].x < SECTION[$1].x }!
/// Where a point of the section goes at `angle` around the tier: out and down to the tips of its `count` boughs
private func bough(_ point: SIMD2<Float>, at angle: Float, of count: Int) -> SIMD2<Float> {
    let tip = sqrt(pow(cos(angle * Float(count) / 2), 2) + 0.02), share = smoothstep(0.2, 1, point.x)
    return SIMD2(point.x * (1 - BOUGH_DEPTH * share * (1 - tip)), point.y - BOUGH_DROOP * share * tip)
}

/// Twigs over the boughs of a tier, where the coins do not hide them
private func needleData(of tier: Int) -> GlassMesh.Data {
    let count = TIERS[tier].boughs, radius = TIERS[tier].radius
    let start = Float(HEM), end = Float(SECTION.lastIndex { $0.x > 0.04 }!)
    let slope = { (share: Float, angle: Float) -> SIMD3<Float> in
        let position = mix(start, end, t: share), index = min(Int(position), SECTION.count - 2)
        let point = bough(simd_mix(SECTION[index], SECTION[index + 1], SIMD2(repeating: position - Float(index))), at: angle, of: count)
        return SIMD3(point.x * sin(angle), point.y, point.x * cos(angle))
    }
    let coins = hungCoins(on: tier, around: tier) + (tier + 1 < TIERS.count ? hungCoins(on: tier + 1, around: tier) : [])
    return .needles(on: slope, boughs: count, twig: TWIG_LENGTH / radius, needle: NEEDLE_SIZE / radius,
                    // Less at the tips of the boughs, which hang lower than the rest of the hem
                    overhang: { NEEDLE_OVERHANG / radius * (1 - 0.4 * pow(cos($0 * Float(count) / 2), 2)) },
                    lean: { TWIG_LEAN * sin($0 * Float(count)) },
                    isTaken: { point in coins.contains { $0.isHidden(by: point * radius) } })
}

/// A coin in the space of a tier, in points
private struct HungCoin {
    let middle: SIMD3<Float>
    /// Away from the tree
    let front: SIMD3<Float>
    let radius: Float
    /// Whether the needles over its top are those it hangs from
    let isOwn: Bool

    /// Whether a needle there grows through the coin or in front of it
    func isHidden(by point: SIMD3<Float>) -> Bool {
        let way = point - middle, depth = simd_dot(way, front), aside = way - front * depth, distance = simd_length(aside)
        // Tips of the hem may cover its cap and touch its top
        if isOwn, aside.y > radius - 6 { return false }
        return abs(depth) < 4 && distance < radius || depth > 0 && distance < 0.95 * radius
    }
}

/// The coins that hang from the tier `index` where the tree looks best, as they are around the tier `other`
private func hungCoins(on index: Int, around other: Int) -> [HungCoin] {
    let look = TIERS[index], turn = look.rest - TREE_SPEED
    let view = GlassPose(yaw: turn * 180 / .pi, pitch: TREE_PITCH).rotation.inverse
    let toOther = GlassPose(SIMD3(0, index == other ? 0 : TIERS[other].radius * TIER_STEP, 0), yaw: (look.rest - TIERS[other].rest) * 180 / .pi)
    return (0..<look.coins).map { place in
        let angle = 2 * .pi * Float(place) / Float(look.coins), radius = COIN_RADIUS * look.coinScale, outward = SIMD3(sin(angle), 0, cos(angle))
        let down = view.act(simd_normalize(SIMD3(COIN_LEAN * sin(angle + turn), -1, COIN_LEAN * cos(angle + turn))))
        let middle = look.radius * (0.95 * outward - SIMD3(0, 0.18, 0)) + down * (COIN_GAP + radius)
        return HungCoin(middle: toOther.point(middle), front: toOther.rotation.act(outward), radius: radius, isOwn: index == other)
    }
}

/// The garland's way around a tier, from the low end to the high one. They meet at the back of a tier turned by `rest`.
private func garland(rest: Float, count: Int) -> [SIMD3<Float>] {
    let steps = count * BULBS_PER_BOUGH * STRING_STEPS
    return (0..<steps).map { step in
        let share = Float(step) / Float(steps), angle = 2 * .pi * share + .pi - rest + 0.6
        let radius = mix(GARLAND_RADII.low, GARLAND_RADII.high, t: share), index = SECTION.lastIndex { $0.x >= radius }!
        let low = SECTION[index], high = SECTION[index + 1]
        // Straight from bough to bough, as the tips stick out the farthest
        let point = bough(low + (high - low) * (low.x - radius) / (low.x - high.x), at: 0, of: count)
        return SIMD3((point.x + GARLAND_GAP) * sin(angle), point.y + GARLAND_GAP, (point.x + GARLAND_GAP) * cos(angle))
    }
}
