import Foundation
import simd

extension SIMD3<Float> {
    static let goldSpark = SIMD3(1, 0.76, 0.30)
    static let roseSpark = SIMD3(1, 0.42, 0.62)
    static let mintSpark = SIMD3(0.36, 1, 0.70)
    static let iceSpark = SIMD3(0.55, 0.88, 1)
}

/// What a color's light around a spark is multiplied by to stay clean over the blue sky
private let HALO_FILTER = SIMD3<Float>(1, 0.6, 0.5)

private let BURST_LIFE: Float = 3
/// How fast the air stops the sparks, and how far they droop by the end
private let BURST_DRAG: Float = 3.4
private let BURST_DROOP: Float = 52
/// Sparks in a point of the radius
private let BURST_DENSITY: Float = 0.72
/// Between two sparks around the vertical axis, in radians, which spreads them evenly over the ball
private let GOLDEN_ANGLE: Float = 2.39996
/// How long a rocket flies up before it opens, and from how far below
private let ROCKET_FLIGHT: Float = 0.6
private let ROCKET_CLIMB: Float = 260

/// How a firework feels: a blow as it opens, from the smallest to the largest one, and a crackle as its sparks fly apart,
/// in shares of the blow
private let BLOW_STRENGTH: (small: Float, large: Float) = (0.35, 1)
private let BURST_RADIUS: (small: Float, large: Float) = (34, 128)
private let CRACKLE: [(delay: TimeInterval, strength: Float)] = [(0.12, 0.5), (0.2, 0.42), (0.31, 0.33), (0.45, 0.25)]

/// Fireworks far behind everything else on a page, which the hand feels as they open
struct Fireworks {
    /// A ball of one color around a smaller one of another: where on the board it opens, and when
    struct Burst {
        let x: Float
        let y: Float
        let radius: Float
        let color: SIMD3<Float>
        let heart: SIMD3<Float>
        let start: TimeInterval
    }

    let bursts: [Burst]
    /// How soon the fireworks start over. The hand feels them the first time alone.
    let period: TimeInterval

    var taps: [GlassTap] {
        bursts.flatMap { burst in
            let size = (burst.radius - BURST_RADIUS.small) / (BURST_RADIUS.large - BURST_RADIUS.small)
            let blow = mix(BLOW_STRENGTH.small, BLOW_STRENGTH.large, t: size)
            return [GlassTap(time: burst.start, feel: .thump, strength: blow)] + CRACKLE.map {
                GlassTap(time: burst.start + $0.delay, feel: .tick, strength: blow * $0.strength)
            }
        }
    }

    @MainActor func add(to frame: inout GlassFrame, at moment: GlassMoment) {
        for index in bursts.indices { addBurst(index, at: moment, to: &frame) }
    }

    /// Sends a rocket up and opens it into a ball of sparks that slow down, droop and go out
    @MainActor private func addBurst(_ index: Int, at moment: GlassMoment, to frame: inout GlassFrame) {
        let burst = bursts[index], middle = SIMD3(burst.x, burst.y, -90), elapsed = moment.time - burst.start + TimeInterval(ROCKET_FLIGHT)
        guard elapsed > 0 else { return }
        let time = Float(elapsed.truncatingRemainder(dividingBy: period)) - ROCKET_FLIGHT
        guard time < BURST_LIFE else { return }
        guard time > 0 else {
            func place(_ left: Float) -> SIMD3<Float> { middle - SIMD3(0.3 * burst.x * left, ROCKET_CLIMB * left * left, 0) }
            let left = -time / ROCKET_FLIGHT, head = place(left)
            frame.add([
                stroke(to: head, along: head - place(left + 0.18), width: 4, color: (burst.color + 1) / 2, opacity: 1),
                GlassLight(.glow, at: head, size: 26, color: burst.color),
                GlassLight(.dot, at: head, size: 5),
            ])
            return
        }

        func place(_ direction: SIMD3<Float>, _ time: Float) -> SIMD3<Float> {
            middle + direction * burst.radius * (1 - exp(-BURST_DRAG * time)) - SIMD3(0, BURST_DROOP * pow(time / BURST_LIFE, 1.6), 0)
        }
        let age = time / BURST_LIFE, fade = 1 - smoothstep(0.5, 1, age), count = Int(burst.radius * BURST_DENSITY)
        let smoke = 0.17 * smoothstep(0, 0.1, time) * exp(-0.8 * time) * fade, flash = smoothstep(0, 0.05, time) * exp(-6 * time)
        var lights = [
            GlassLight(.dot, at: middle, size: burst.radius * 2.6, color: burst.color, opacity: smoke),
            GlassLight(.glow, at: middle, size: burst.radius * 2, opacity: flash),
        ]
        for spark in 0..<count {
            let seed = Float(spark), isHeart = spark.isMultiple(of: 3)
            let color = isHeart ? burst.heart : burst.color, white = (color + 2) / 3
            let height = 1 - 2 * (seed + 0.5) / Float(count), around = (1 - height * height).squareRoot()
            let angle = seed * GOLDEN_ANGLE + Float(index)
            let reach = (isHeart ? 0.52 : 0.9) * (1 + 0.14 * sin(seed * 2.4))
            let direction = SIMD3(around * cos(angle), height, around * sin(angle)) * reach
            // The sparks twinkle as they burn out
            let shine = fade * (1 - 0.75 * smoothstep(0.35, 0.65, age) * (0.5 + 0.5 * sin(time * 13 + seed * 2.1)))
            let head = place(direction, time), way = head - place(direction, 0.12 * time)
            // The hot part of the trail, which gets shorter as the spark slows down
            let tip = way * min(1, (6 + 60 * exp(-2 * time)) / max(simd_length(way), 1))
            let ember = place(direction * (0.8 + 0.3 * sin(seed * 5.3)), time) + SIMD3(4 * sin(seed * 7.1), 4 * cos(seed * 3.7) - 5 * age, 0)
            lights.append(GlassLight(.glow, at: head, size: 16, color: color * HALO_FILTER, opacity: 0.6 * shine))
            lights.append(stroke(to: head, along: way, width: 3.6, color: color, opacity: shine * exp(-0.35 * time)))
            lights.append(stroke(to: head + 0.25 * tip, along: tip, width: 4.6, color: white, opacity: shine))
            lights.append(GlassLight(.dot, at: ember, size: 2.6, color: white, opacity: shine * (0.6 + 0.4 * sin(time * 11 + seed * 3.3))))
        }
        frame.add(lights)
    }

    /// A streak of light that `way` leads to its `head`, thinning out at both ends
    private func stroke(to head: SIMD3<Float>, along way: SIMD3<Float>, width: Float, color: SIMD3<Float>, opacity: Float) -> GlassLight {
        let length = 1.3 * max(width, simd_length(SIMD2(way.x, way.y)))
        return GlassLight(.ray, at: head - way / 2, size: length, color: color, opacity: opacity, turn: atan2(way.y, way.x) * 180 / .pi,
                          slenderness: length / width)
    }
}
