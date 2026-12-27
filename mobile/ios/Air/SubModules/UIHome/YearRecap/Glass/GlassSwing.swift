import CoreGraphics
import Foundation
import simd

/// How far a finger has to go to turn the artwork by a radian while it is far from its limits, in points
private let REACH = 150.0
/// The most the artwork turns to a side and tips up or down, in radians. It follows the finger ever slower toward them.
private let LIMITS = SIMD2(0.45, 0.2)
/// Of the spring that brings it back
private let FREQUENCY = 2 * Double.pi / 0.75
private let DAMPING = 0.42
private let LONGEST_STEP = 0.05

/// How far a finger has turned the artwork. Once it is let go, the artwork swings back to its place.
struct GlassSwing {
    /// To the right and down, in radians, before the limits
    private var lean = SIMD2<Double>.zero
    private var velocity = SIMD2<Double>.zero
    /// Where `lean` was as the finger took hold
    private var start: SIMD2<Double>?

    /// To the right and down, in degrees
    var turn: SIMD2<Float> {
        SIMD2(Float(LIMITS.x * tanh(lean.x / LIMITS.x)), Float(LIMITS.y * tanh(lean.y / LIMITS.y))) * 180 / .pi
    }

    mutating func grab() {
        start = lean
        velocity = .zero
    }

    mutating func drag(by translation: CGPoint) {
        guard let start else { return }
        lean = start + SIMD2(translation.x, translation.y) / REACH
    }

    /// It swings on as fast as the finger moved, in points a second
    mutating func letGo(at speed: CGPoint) {
        guard start != nil else { return }
        start = nil
        velocity = SIMD2(speed.x, speed.y) / REACH
    }

    mutating func advance(by interval: TimeInterval) {
        guard start == nil, interval > 0, lean != .zero || velocity != .zero else { return }
        let duration = min(interval, LONGEST_STEP), steps = max(1, Int((duration * 480).rounded(.up))), step = duration / Double(steps)
        for _ in 0..<steps {
            velocity -= (lean * FREQUENCY * FREQUENCY + velocity * 2 * DAMPING * FREQUENCY) * step
            lean += velocity * step
        }
        if simd_length(lean) < 0.0005, simd_length(velocity) < 0.005 { (lean, velocity) = (.zero, .zero) }
    }
}
