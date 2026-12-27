import Foundation
import Metal
import simd

/// The tiers from the lowest one up, in shares of the tree's height. `snow` is how large the snow on a bough is.
private let TIERS: [(radius: Float, foot: Float, height: Float, boughs: Int, snow: Float)] = [
    (0.38, 0.03, 0.46, 7, 0.098), (0.30, 0.30, 0.42, 6, 0.088), (0.21, 0.58, 0.42, 5, 0.072),
]
/// How far in a hem goes between two boughs and how far down their tips hang, in the tier's radii
private let BOUGH_DEPTH: Float = 0.24
private let BOUGH_DROOP: Float = 0.20
/// Under a hem, to where the bottom of a tier rises
private let HOLLOW: Float = 0.08
private let SEGMENTS = 84
/// How much farther down a tier's slope the tip of a bough is than the hem between two of them, as a share of the slope
private let BOUGH_REACH: Float = 0.06
/// In shares of the tree's height
private let TWIG_LENGTH: Float = 0.17
private let NEEDLE_SIZE = SIMD3<Float>(0.026, 0.008, 0.09)
private let NEEDLE_OVERHANG: Float = 0.05
/// How far up a tier its twigs begin, a little under the point it ends in
private let TWIGS_END: Float = 0.96
/// How far a twig turns to the side of the bough it grows from, in radians
private let TWIG_LEAN: Float = 0.35

/// A small fir with snow on its boughs, which stands in the snow
@MainActor struct YearRecapSmallFir {
    private let boughs: GlassMesh
    private let needles: [GlassMesh]
    private let snow: GlassMesh

    init?(device: MTLDevice) {
        let angles = (0..<SEGMENTS).map { Float($0) / Float(SEGMENTS) * 2 * .pi }
        let boughs = GlassMesh.surfaces(through: TIERS.indices.map { tier in
            let top = TIERS[tier].foot + TIERS[tier].height
            return [angles.map { _ in SIMD3(0, TIERS[tier].foot + HOLLOW, 0) }]
                + (0..<16).map { step in angles.map { slope(of: tier, at: Float(step) / 16, angle: $0) } }
                + [angles.map { _ in SIMD3(0, top, 0) }]
        }, device: device)
        let pads = TIERS.indices.flatMap { tier in snowOnBoughs(of: tier).map { (tier: tier, snow: $0) } }
        let snow = GlassSnowPad.mesh(of: pads.map(\.snow.pad), sides: 16, on: { snowPoint(on: pads[$0].tier, over: pads[$0].snow, at: $1) },
                                     device: device)
        guard let boughs, let snow else { return nil }
        self.boughs = boughs
        needles = TIERS.indices.compactMap { tier in
            let count = TIERS[tier].boughs, pads = snowOnBoughs(of: tier)
            return GlassMesh(.needles(on: { slope(of: tier, at: $0 * TWIGS_END, angle: $1) }, boughs: count, twig: TWIG_LENGTH, needle: NEEDLE_SIZE,
                                      overhang: { _ in NEEDLE_OVERHANG }, lean: { TWIG_LEAN * sin($0 * Float(count) + 2 * Float(tier)) },
                                      snow: { share, angle in
                snowThickness(on: tier, under: pads, at: share * TWIGS_END, angle: angle)
            }, isTaken: { _ in false }), device: device)
        }
        self.snow = snow
    }

    /// The tree whose foot is at `pose`, as high as its scale
    func bodies(at pose: GlassPose) -> [GlassBody] {
        [GlassBody(mesh: boughs, pose: pose, tint: .bough, surface: .bough), GlassBody(mesh: snow, pose: pose, tint: .snow, surface: .snow)]
            + needles.map { GlassBody(mesh: $0, pose: pose, tint: .fir, surface: .needles) }
    }
}

/// A place on a tier, `share` of the way from its hem to its top
private func slope(of tier: Int, at share: Float, angle: Float) -> SIMD3<Float> {
    let look = TIERS[tier], low = 1 - share, tip = sqrt(pow(cos(angle * Float(look.boughs) / 2 + Float(tier)), 2) + 0.02)
    let radius = look.radius * pow(low, 0.85) * (1 - BOUGH_DEPTH * low * (1 - tip))
    return SIMD3(radius * sin(angle), look.foot + look.height * share - BOUGH_DROOP * look.radius * tip * low * low, radius * cos(angle))
}

/// The snow on a bough, the angle of its middle around the tier and how far up the slope that is, as a share of it
private typealias BoughSnow = (pad: GlassSnowPad, angle: Float, share: Float)

/// The snow on the boughs of a tier. It is a little larger or smaller, higher or lower on each.
private func snowOnBoughs(of tier: Int) -> [BoughSnow] {
    let look = TIERS[tier]
    return (0..<look.boughs).map { index in
        let seed = Float(index * index + 3 * tier + index), size = look.snow * (1 + 0.13 * sin(2.4 * seed + 1))
        return (GlassSnowPad(shape: 2 * index + tier, size: size), (Float(index) * .pi - Float(tier)) * 2 / Float(look.boughs),
                0.36 + 0.05 * sin(3.1 * seed))
    }
}

/// How far a slope goes along the height of its tier
private func length(of tier: Int) -> Float { simd_length(SIMD2(TIERS[tier].radius, TIERS[tier].height)) }

/// How much farther up the slope of a tier the hem is at `angle` than at the tips of its boughs
private func hemRise(on tier: Int, at angle: Float) -> Float {
    BOUGH_REACH * (1 - abs(cos(angle * Float(TIERS[tier].boughs) / 2 + Float(tier))))
}

/// Where a place in the snow on a bough is, with its height over the slope
private func snowPoint(on tier: Int, over snow: BoughSnow, at place: SIMD3<Float>) -> SIMD3<Float> {
    let look = TIERS[tier], angle = snow.angle + place.x / (look.radius * (1 - snow.share))
    let outward = simd_normalize(SIMD3(look.height * sin(angle), look.radius, look.height * cos(angle)))
    return slope(of: tier, at: snow.share - place.y / length(of: tier) - hemRise(on: tier, at: angle), angle: angle) + outward * place.z
}

/// How thick the snow is `share` of the way up a tier
private func snowThickness(on tier: Int, under pads: [BoughSnow], at share: Float, angle: Float) -> Float {
    let look = TIERS[tier], count = Float(look.boughs), bough = Int(((angle * count / 2 + Float(tier)) / .pi).rounded()) % look.boughs
    let snow = pads[bough], turns = (angle - snow.angle) / (2 * .pi), aside = (turns - turns.rounded()) * 2 * .pi
    let down = (snow.share - share - hemRise(on: tier, at: angle)) * length(of: tier)
    return snow.pad.thickness(at: SIMD2(aside * look.radius * (1 - snow.share), down))
}
