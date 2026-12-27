import QuartzCore
import UIComponents
import UIKit

/// Every page of the Futures stories lasts 7 s; the beats of its scene are times in it
let PERPS_STORY_DURATION: TimeInterval = 7
/// Core Animation starts an animation whose `beginTime` is 0 at the moment it is added, so beats count from this instead
private let STORY_TIME_ZERO: CFTimeInterval = 1e-100

/// A CSS `cubic-bezier` easing, evaluated as browsers do, so the scenes match the approved boards frame by frame
struct PerpsStoryEase: Equatable, Sendable {
    let x1: Double
    let y1: Double
    let x2: Double
    let y2: Double

    init(_ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double) {
        self.x1 = x1
        self.y1 = y1
        self.x2 = x2
        self.y2 = y2
    }

    static let linear = PerpsStoryEase(0, 0, 1, 1)
    static let easeOut = PerpsStoryEase(0.22, 1, 0.36, 1)
    static let spring = PerpsStoryEase(0.34, 1.45, 0.64, 1)
    static let easeInOut = PerpsStoryEase(0.65, 0, 0.35, 1)
    /// Chart drawing and the leverage drag
    static let draw = PerpsStoryEase(0.45, 0, 0.3, 1)
    /// The funding and finale curve every platform shares
    static let shared = PerpsStoryEase(0.33, 1, 0.68, 1)
    static let halo = PerpsStoryEase(0.2, 0.6, 0.35, 1)
    static let cssEaseInOut = PerpsStoryEase(0.42, 0, 0.58, 1)

    var timingFunction: CAMediaTimingFunction {
        CAMediaTimingFunction(controlPoints: Float(x1), Float(y1), Float(x2), Float(y2))
    }

    /// The eased progress at the time fraction `fraction`
    func callAsFunction(_ fraction: Double) -> Double {
        if self == .linear { return fraction }
        if fraction <= 0 { return 0 }
        if fraction >= 1 { return 1 }
        var low = 0.0, high = 1.0
        for _ in 0..<50 {
            let middle = (low + high) / 2
            if Self.bezier(middle, x1, x2) < fraction { low = middle } else { high = middle }
        }
        return Self.bezier((low + high) / 2, y1, y2)
    }

    /// The time fraction at which the eased progress reaches `progress`, for an easing that never overshoots
    func fraction(reaching progress: Double) -> Double {
        var low = 0.0, high = 1.0
        for _ in 0..<50 {
            let middle = (low + high) / 2
            if Self.bezier(middle, y1, y2) < progress { low = middle } else { high = middle }
        }
        return Self.bezier((low + high) / 2, x1, x2)
    }

    private static func bezier(_ u: Double, _ a: Double, _ b: Double) -> Double {
        3 * (1 - u) * (1 - u) * u * a + 3 * (1 - u) * u * u * b + u * u * u
    }
}

/// A number that moves between stops; each stop's easing leads to the next one
struct PerpsStoryTrack: Sendable {
    struct Stop: Sendable {
        let time: TimeInterval
        let value: Double
        let ease: PerpsStoryEase
    }

    let stops: [Stop]

    init(_ stops: [(TimeInterval, Double, PerpsStoryEase)]) {
        self.stops = stops.map { Stop(time: $0.0, value: $0.1, ease: $0.2) }
    }

    init(_ value: Double) {
        stops = [Stop(time: 0, value: value, ease: .linear)]
    }

    func value(at time: TimeInterval) -> Double {
        guard let first = stops.first else { return 0 }
        if time <= first.time { return first.value }
        for (current, next) in zip(stops, stops.dropFirst()) where current.time <= time && time <= next.time {
            let span = next.time - current.time
            guard span > 1e-9 else { return next.value }
            return current.value + (next.value - current.value) * current.ease((time - current.time) / span)
        }
        return stops[stops.count - 1].value
    }

    /// The times where the value moves, for sampling it into keyframes
    var times: [TimeInterval] { stops.map(\.time) }

    func isMoving(between start: TimeInterval, and end: TimeInterval) -> Bool {
        abs(value(at: start + 1e-5) - value(at: end - 1e-5)) > 1e-6
    }
}

/// One stop of a Core Animation keyframe track; the easing leads to the next stop
struct PerpsStoryKeyframe {
    let time: TimeInterval
    let value: Any
    let ease: PerpsStoryEase

    init(_ time: TimeInterval, _ value: Any, _ ease: PerpsStoryEase = .linear) {
        self.time = time
        self.value = value
        self.ease = ease
    }
}

extension CALayer {
    /// Adds keyframes counted in page time. The first value holds from the page start and the last one to the end.
    func addStoryAnimation(_ keyPath: String, _ keyframes: [PerpsStoryKeyframe], key: String? = nil) {
        var frames = keyframes.enumerated()
            .sorted { ($0.element.time, $0.offset) < ($1.element.time, $1.offset) }
            .map { PerpsStoryKeyframe(max(0, $0.element.time), $0.element.value, $0.element.ease) }
        guard let first = frames.first, let last = frames.last else { return }
        if first.time > 0 { frames.insert(PerpsStoryKeyframe(0, first.value), at: 0) }
        if last.time < PERPS_STORY_DURATION { frames.append(PerpsStoryKeyframe(PERPS_STORY_DURATION, last.value)) }
        let duration = max(PERPS_STORY_DURATION, last.time)
        let animation = CAKeyframeAnimation(keyPath: keyPath)
        animation.values = frames.map(\.value)
        animation.keyTimes = frames.map { NSNumber(value: $0.time / duration) }
        animation.timingFunctions = frames.dropLast().map(\.ease.timingFunction)
        animation.calculationMode = .linear
        animation.beginTime = STORY_TIME_ZERO
        animation.duration = duration
        animation.fillMode = .both
        animation.isRemovedOnCompletion = false
        add(animation, forKey: key ?? "story.\(keyPath).\(animationKeys()?.count ?? 0)")
    }

    /// Samples `value` where any of `tracks` moves, as the boards do for properties that combine several tracks
    func addSampledStoryAnimation(_ keyPath: String, tracks: [PerpsStoryTrack], value: (TimeInterval) -> Any) {
        addStoryAnimation(keyPath, PerpsStoryMotion.sampleTimes(tracks).map { PerpsStoryKeyframe($0, value($0)) })
    }

    func addStoryOpacity(_ stops: [(TimeInterval, Double, PerpsStoryEase)], key: String? = nil) {
        addStoryAnimation("opacity", stops.map { PerpsStoryKeyframe($0.0, NSNumber(value: $0.1), $0.2) }, key: key)
    }

    func addStoryTransform(_ stops: [(TimeInterval, CATransform3D, PerpsStoryEase)], key: String? = nil) {
        addStoryAnimation("transform", stops.map { PerpsStoryKeyframe($0.0, NSValue(caTransform3D: $0.1), $0.2) }, key: key)
    }

    /// Hands the layer over to code that sets it on every frame: keyframes would override what it sets
    func removeStoryAnimations() {
        for key in animationKeys() ?? [] where key.hasPrefix("story.") { removeAnimation(forKey: key) }
    }

    /// Hands one property of the layer over to code, keeping the keyframes of the others
    func removeStoryAnimations(of keyPath: String) {
        for key in animationKeys() ?? [] where key.hasPrefix("story.") && (animation(forKey: key) as? CAPropertyAnimation)?.keyPath == keyPath {
            removeAnimation(forKey: key)
        }
    }

    /// A scene's time stands still, so an implicit animation added inside it would never finish
    func setStoryFrame(_ frame: CGRect) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        self.frame = frame
        CATransaction.commit()
    }
}

enum PerpsStoryMotion {
    /// Sampling step where a combined property moves
    static let sampleStep: TimeInterval = 1.0 / 60

    static func sampleTimes(_ tracks: [PerpsStoryTrack]) -> [TimeInterval] {
        let stops = Set([0, PERPS_STORY_DURATION] + tracks.flatMap(\.times)).sorted()
        var times: [TimeInterval] = []
        for (start, end) in zip(stops, stops.dropFirst()) where end - start > 1e-6 {
            let isMoving = tracks.contains { $0.isMoving(between: start, and: end) }
            let count = isMoving ? max(1, Int(((end - start) / sampleStep).rounded())) : 1
            for step in 0...count {
                let time = start + (end - start) * Double(step) / Double(count)
                if let last = times.last, abs(last - time) < 1e-4 { continue }
                times.append(time)
            }
        }
        return times
    }

    /// A press of an iOS interactive glass control: it grows over 0.12 s, holds until +0.36 s and settles by +0.6 s
    static func press(at time: TimeInterval, scale: Double = 1.05) -> PerpsStoryTrack {
        PerpsStoryTrack([(0, 1, .linear), (time, 1, .easeOut), (time + 0.12, scale, .linear),
                         (time + 0.36, scale, .easeOut), (time + 0.6, 1, .linear)])
    }

    static func scale(_ value: Double) -> CATransform3D {
        CATransform3DMakeScale(value, value, 1)
    }

    static func move(_ x: Double, _ y: Double, scale: Double = 1) -> CATransform3D {
        CATransform3DScale(CATransform3DMakeTranslation(x, y, 0), scale, scale, 1)
    }
}

/// Values that follow the chart's tip: the price and the P&L switch to every n-th point of the series, and to its last
/// point, when the eased tip reaches it
struct PerpsStoryTicks<Value> {
    let values: [Value]
    let times: [TimeInterval]

    init(series count: Int, from start: TimeInterval, to end: TimeInterval, every step: Int, value: (Int) -> Value) {
        var indices = Array(stride(from: 0, to: count, by: step))
        if indices.last != count - 1 { indices.append(count - 1) }
        values = indices.map(value)
        times = indices.map { index in
            index == count - 1 ? end : start + (end - start) * PerpsStoryEase.draw.fraction(reaching: Double(index) / Double(count - 1))
        }
    }

    /// The value of the last point the tip has reached
    func value(at time: TimeInterval) -> Value {
        values[index(at: time)]
    }

    func index(at time: TimeInterval) -> Int {
        times.lastIndex { $0 <= time } ?? 0
    }
}

/// Motion of a scene's own controls as the person works with them, on the screen's clock rather than the scene's, which
/// stands still: `step` runs on every frame with the eased progress, and at once with 1 while motion is reduced
@MainActor final class PerpsStoryFrameAnimation: NSObject {
    private let duration: TimeInterval
    private let ease: PerpsStoryEase
    private let step: (CGFloat) -> Void
    private var link: CADisplayLink?
    private var start: CFTimeInterval?

    init(duration: TimeInterval, ease: PerpsStoryEase = .easeOut, step: @escaping (CGFloat) -> Void) {
        self.duration = duration
        self.ease = ease
        self.step = step
        super.init()
        guard TradeMotion.enabled, duration > 0 else {
            step(1)
            return
        }
        let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    func cancel() {
        link?.invalidate()
        link = nil
    }

    @objc private func tick(_ link: CADisplayLink) {
        let start = self.start ?? link.timestamp
        self.start = start
        let fraction = min(1, (link.targetTimestamp - start) / duration)
        step(CGFloat(ease(fraction)))
        if fraction >= 1 { cancel() }
    }
}
