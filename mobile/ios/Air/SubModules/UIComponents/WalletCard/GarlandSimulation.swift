import Foundation

/// Physics and lights of the New Year garland over the card, in units of a card 378 wide with `y` pointing down.
/// A port of Classic's `src/components/mintCard/helpers/GarlandSimulation.ts`.
@MainActor
final class GarlandSimulation {
    enum Feedback { case toggle, mode, snap, clink, breakWire, tear }

    enum Mode: Int, CaseIterable { case steady, wave, chase, twinkle, breathe, alternate, flash, rainbow, warm }

    private struct SettledRope {
        let x: [Float]
        let y: [Float]
        let prevX: [Float]
        let prevY: [Float]
    }

    static let cardWidth: Float = 378
    static let bulbCount = 13
    /// The bulbs and the box are drawn at this share of their sprites' size, which is in units of the bulb sprite
    static let bulbScale: Float = 0.84
    static let socketLength: Float = 5.5 * bulbScale
    static let glassLength: Float = 20 * bulbScale
    /// Sprite order: yellow, red, lime, cyan, purple, warm white
    static let paletteSize = 6
    static let lightColors: [SIMD3<Float>] = [
        [1, 0.62, 0.1], [1, 0.06, 0.08], [0.45, 1, 0.05], [0.05, 0.72, 1], [0.66, 0.2, 1], [1, 0.8, 0.45],
    ]
    static let boxX: Float = 16
    static let boxY: Float = 11
    static let boxAngle: Float = 4 * .pi / 180

    private static let bulbRadius: Float = 7.2 * bulbScale
    private static let bodyLength = socketLength + glassLength * 0.5
    // Even bulbs take red, green and purple and odd ones orange and blue, as on a two-channel string, so in the
    // alternate mode each color lights in one phase only
    private static let bulbColors = [1, 0, 2, 3, 4, 0, 1, 3, 2, 0, 4, 3, 1]
    private static let rainbowColors = [1, 0, 2, 3, 4]
    private static let warmColor = 5
    // 13 bulbs at an equal step from 26 to 352, and a hook between every few of them so the wire hangs low only a little
    private static let socketX: [Float] = (0..<bulbCount).map { 26 + Float($0) * (326 / Float(bulbCount - 1)) }
    private static let ropeAnchors: [(Float, Float)] = [(22, 9), (66.75, 1.5), (148.25, 1.5), (229.75, 1.5), (311.25, 1.5), (368, 7)]
    private static let ropeSegment: Float = 4.6
    private static let ropeSag: Float = 3
    private static let softAnchorWeight: Float = 0.3
    private static let softAnchorPull: Float = 0.3
    private static let bulbWeight: Float = 0.45

    private static let gravity: Float = 1500
    private static let gravityTiltBias: Float = 0.3
    private static let gravityRate: Float = 10
    private static let inertiaScale: Float = 60
    private static let inertiaDecay: Float = 6
    private static let inertiaRate: Float = 20
    private static let shakeAcceleration: Float = 14
    private static let step: Float = 1 / 120
    private static let maxStepsPerFrame = 5
    private static let maxFrameTime: Float = 0.05
    private static let iterations = 12
    private static let ropeDamping: Float = 0.993
    private static let bulbDamping: Float = 0.9955
    private static let maxSpeed: Float = 5
    private static let maxGrabSpeed: Float = 20
    private static let settleSteps = 300
    private static let settleDamping: Float = 0.95
    // A wire torn the same way always settles the same way, so each way settles once
    private static var settledRopes: [[Int]: SettledRope] = [:]

    // Below these the garland counts as at rest
    private static let restStep: Float = 0.002
    private static let restSpringOffset: Float = 1e-3
    private static let restSpringVelocity: Float = 1e-2
    private static let restFlex: Float = 1e-4
    private static let restGravity: Float = 5e-3
    private static let restInertia: Float = 30
    private static let restFlash: Float = 0.01
    private static let restLightChange: Float = 1e-4

    private static let touchRadius: Float = 13
    private static let fingerReach: Float = 6
    private static let fingerMaxStep: Float = 6
    private static let fingerDrag: Float = 0.55
    private static let maxPushedSpeed: Float = 2.6
    private static let contactDistance: Float = 7
    private static let contactReleaseDistance: Float = 11
    private static let swipeThreshold: Float = 6
    private static let swipeLeaveThreshold: Float = 3
    private static let bulbHitDistance = bulbRadius + 11
    private static let wireHitDistance: Float = 12
    private static let boxHitRadiusX: Float = 30
    private static let boxHitRadiusY: Float = 24
    // The strip along the bulbs, from over the wire to under the glass, where a swipe that lights or puts out the bulbs
    // may begin, and which no swipe of the card takes over
    private static let stripMarginX: Float = 12
    private static let stripMarginTop: Float = 8
    private static let stripMarginBottom: Float = 10
    private static let grabStartDistance: Float = 5
    private static let grabSnapDistance: Float = 110
    private static let grabPull: Float = 0.45
    private static let moveDistance: Float = 7
    private static let tapTime: Float = 0.32
    private static let tapKick: Float = 0.7
    private static let startKick: Float = 1.2

    private static let sweepDelay: Float = 0.7
    private static let sweepInterval: Float = 0.055
    private static let powerFlash: Float = 0.9
    private static let flashDecay: Float = 7
    private static let flashInterval: Float = 0.09
    private static let flashChance: Float = 0.32
    private static let lightRiseRate: Float = 26
    private static let lightFallRate: Float = 8
    private static let colorRate: Float = 5
    private static let looseContactSpeed: Float = 430
    private static let clinkSpeed: Float = 90
    private static let clinkInterval: Float = 0.09
    private static let snapFlicker: Float = 0.25
    private static let modeFlicker: Float = 0.07
    private static let ledFlashDecay: Float = 5
    // The bulbs lag behind a card tilt and swing, then come to rest while the tilt holds
    private static let tiltSpring = GlassSpring(dampingRatio: 1, response: 2 * .pi / 32)
    private static let tiltSwing: Float = 2
    private static let shimmerDepth: Float = 0.03
    private static let shimmerMinPeriod: Float = 1.7
    private static let shimmerPeriodRange: Float = 1.2
    // A held bulb rises towards the viewer and stays up for at least 0.22 s
    private static let liftSpring = GlassSpring(dampingRatio: 1, response: 0.25)
    private static let liftMinTime: Float = 0.22
    // A finger that rests on a bulb this long lifts it, even before the bulb is pulled
    private static let liftHoldTime: Float = 0.12
    // A moving lifted bulb stretches along its motion and narrows across it
    private static let flexMax: Float = 0.08
    private static let flexPerSpeed: Float = 0.0002
    private static let flexSpring = GlassSpring(dampingRatio: 0.56, response: 0.444)

    // An overpulled bulb that snaps back wears the wire: it sparks now and then, and in the end breaks with a burst of
    // sparks, after which the bulbs stay dark
    private static let sparkMinInterval: Float = 0.6
    private static let sparkIntervalRange: Float = 1.6
    private static let sparkCounts = 6...14
    private static let sparkMinSpeed: Float = 60
    private static let sparkSpeedRange: Float = 100
    private static let sparkMinLife: Float = 0.25
    private static let sparkLifeRange: Float = 0.35
    private static let sparkGravity: Float = 400
    // Sparks fly upwards twice as often as downwards
    private static let sparkUpShare: Float = 2.0 / 3
    private static let sparkFlashRadius: Float = 16
    private static let sparkFlashTime: Float = 0.12
    private static let sparkFlashAlpha: Float = 1
    private static let sparkFlickerTime: Float = 0.15
    private static let sparkFlickerInterval: Float = 0.03
    private static let sparkFlickerMin: Float = 0.3
    private static let breakBurstTime: Float = 0.8
    private static let breakWaveTimes: [Float] = [0, 0.25, 0.5]
    private static let breakWaveCounts = 24...30
    private static let breakMinSpeed: Float = 100
    private static let breakSpeedRange: Float = 160
    private static let breakMinLife: Float = 0.3
    private static let breakLifeRange: Float = 0.5
    private static let breakFlashRadius: Float = 40
    private static let breakFlashTime: Float = 0.25
    private static let breakDripStart: Float = 0.5
    private static let breakDripTime: Float = 0.4
    private static let breakDripInterval: Float = 0.04
    private static let dripMinSpeed: Float = 20
    private static let dripSpeedRange: Float = 40
    private static let dripMinLife: Float = 0.3
    private static let dripLifeRange: Float = 0.2
    private static let breakFlickerInterval: Float = 0.025
    private static let breakFlickerMax: Float = 1.3
    // A part of a torn wire that nothing holds falls, fading out over this time, and is gone
    private static let fallFadeTime: Float = 0.4
    private static let deadLedColor = SIMD3<Float>(0.2, 0.2, 0.2)
    static let maxSparks = 160
    static let maxFlashes = 8

    private static let modeLedColors: [SIMD3<Float>] = [
        [1, 0.79, 0.24], [0, 0.7, 0.91], [1, 0.16, 0.24], [0.56, 0.83, 0.23],
        [0.6, 0.3, 1], [0.2, 0.9, 0.75], [1, 0.42, 0.66], [1, 1, 1], [1, 0.68, 0.35],
    ]
    private static let hueOffsets: [Float] = [5, 3, 1]

    let ropeCount: Int
    /// Rope nodes come first, then one node per bulb center
    private(set) var x: [Float]
    private(set) var y: [Float]
    let attach: [Int]
    private(set) var intensity = [Float](repeating: 0, count: GarlandSimulation.bulbCount)
    private(set) var colorWeights = [Float](repeating: 0, count: GarlandSimulation.bulbCount * GarlandSimulation.paletteSize)
    /// A slight unsteadiness of each lit filament, as a factor of its brightness
    private(set) var shimmer = [Float](repeating: 1, count: GarlandSimulation.bulbCount)
    /// How far each bulb is lifted towards the viewer, from 0 to 1
    private(set) var lift = [Float](repeating: 0, count: GarlandSimulation.bulbCount)
    /// Stretch of each bulb along an angle θ, kept as amount * (cos 2θ, sin 2θ) so opposite directions blend smoothly
    private(set) var flexX = [Float](repeating: 0, count: GarlandSimulation.bulbCount)
    private(set) var flexY = [Float](repeating: 0, count: GarlandSimulation.bulbCount)
    private(set) var ledColor = SIMD3<Float>(1, 1, 1)
    private(set) var mode = Mode.wave
    private(set) var boxPress: Float = 0
    private(set) var ledLevel: Float = 0
    /// Live sparks in card units, their velocity per second, age and life in seconds: the first `sparkCount` of each
    private(set) var sparkX = [Float](repeating: 0, count: GarlandSimulation.maxSparks)
    private(set) var sparkY = [Float](repeating: 0, count: GarlandSimulation.maxSparks)
    private(set) var sparkVX = [Float](repeating: 0, count: GarlandSimulation.maxSparks)
    private(set) var sparkVY = [Float](repeating: 0, count: GarlandSimulation.maxSparks)
    private(set) var sparkAge = [Float](repeating: 0, count: GarlandSimulation.maxSparks)
    private(set) var sparkLife = [Float](repeating: 1, count: GarlandSimulation.maxSparks)
    private(set) var sparkCount = 0
    /// Glows where sparks burst out, fading over their time: the first `flashCount` of each
    private(set) var flashX = [Float](repeating: 0, count: GarlandSimulation.maxFlashes)
    private(set) var flashY = [Float](repeating: 0, count: GarlandSimulation.maxFlashes)
    private(set) var flashRadius = [Float](repeating: 0, count: GarlandSimulation.maxFlashes)
    private(set) var flashAlpha = [Float](repeating: 0, count: GarlandSimulation.maxFlashes)
    private(set) var flashAge = [Float](repeating: 0, count: GarlandSimulation.maxFlashes)
    private(set) var flashTime = [Float](repeating: 1, count: GarlandSimulation.maxFlashes)
    private(set) var flashCount = 0
    var onFeedback: (@MainActor (Feedback) -> Void)?
    /// The rope links that broke, as the indices of their first nodes, in the order they broke
    private(set) var brokenLinks: [Int] = []
    /// Whether each rope link broke, by the index of its first node
    private(set) var isLinkBroken: [Bool]
    /// How much of each node is seen: 1, less while a part of the wire that nothing holds falls, and 0 once it is gone
    private(set) var opacity: [Float]
    var isSparking: Bool { damage.isSparking }
    var isBroken: Bool { !brokenLinks.isEmpty }

    private var prevX: [Float]
    private var prevY: [Float]
    private var weight: [Float]
    private let restX: [Float]
    private let restY: [Float]
    private let restLength: [Float]
    private var softAnchors: [Int] = []
    /// The rope nodes that hold the wire: its hard ends and soft hooks
    private let isSupport: [Bool]
    /// When each node of a part that nothing holds began to fall, or -1
    private var fallTime: [Float]
    private let damage: GarlandDamage
    /// When this garland broke, or -1 when it was made broken
    private var breakTime: Float = -1
    /// The link that broke with a burst of sparks
    private var burstLink = -1
    private var nextBreakWave = 0
    private var nextDripTime: Float = 0
    private var nextSparkTime: Float = 0
    /// The smoothed brightness of each bulb's mode, which sparks multiply into `intensity` without feeding back into it
    private var level = [Float](repeating: 0, count: GarlandSimulation.bulbCount)
    private var sparkFlicker = [Float](repeating: 0, count: GarlandSimulation.bulbCount)
    private var crackleFactor = [Float](repeating: 1, count: GarlandSimulation.bulbCount)
    private var crackleTimer = [Float](repeating: 0, count: GarlandSimulation.bulbCount)
    private var power = [Bool](repeating: false, count: GarlandSimulation.bulbCount)
    private var flash = [Float](repeating: 0, count: GarlandSimulation.bulbCount)
    private var flicker = [Float](repeating: 0, count: GarlandSimulation.bulbCount)
    private var flashOn = [Bool](repeating: false, count: GarlandSimulation.bulbCount)
    private var lastClink = [Float](repeating: 0, count: GarlandSimulation.bulbCount)
    private var contact = [UInt8](repeating: 0, count: GarlandSimulation.bulbCount)
    private var contactX = [Float](repeating: 0, count: GarlandSimulation.bulbCount)
    private let twinkleRate = GarlandSimulation.randomArray(from: 1.4, range: 2.4)
    private let twinklePhase = GarlandSimulation.randomArray(from: 0, range: .pi * 2)
    private let twinkleRate2 = GarlandSimulation.randomArray(from: 2.2, range: 3)
    private let twinklePhase2 = GarlandSimulation.randomArray(from: 0, range: .pi * 2)

    private var time: Float = 0
    private var accumulator: Float = 0
    private var flashTimer: Float = 0
    private var ledFlash: Float = 0
    private var gravityX: Float = 0
    private var gravityY: Float = 1
    private var targetGravityX: Float = 0
    private var targetGravityY: Float = 1
    private var inertiaX: Float = 0
    private var inertiaY: Float = 0
    private var targetInertiaX: Float = 0
    private var targetInertiaY: Float = 0
    private var tiltX: Float = 0
    private var tiltY: Float = 0
    private var smoothTiltX: Float = 0
    private var smoothTiltY: Float = 0
    private var tiltVelocityX: Float = 0
    private var tiltVelocityY: Float = 0
    private var swingX: Float = 0
    private var swingY: Float = 0
    private var liftVelocity = [Float](repeating: 0, count: GarlandSimulation.bulbCount)
    // The largest change of a bulb's level and of its color in the last frame
    private var levelChange: Float = 0
    private var colorChange: Float = 0
    private var liftSince = [Float](repeating: -1, count: GarlandSimulation.bulbCount)
    private var flexVelocityX = [Float](repeating: 0, count: GarlandSimulation.bulbCount)
    private var flexVelocityY = [Float](repeating: 0, count: GarlandSimulation.bulbCount)
    private var fingerX: Float = 0
    private var fingerY: Float = 0
    private var fingerTargetX: Float = 0
    private var fingerTargetY: Float = 0
    private var isFingerOn = false
    private var isFingerPressed = false
    private var grab = -1
    private var grabOffsetX: Float = 0
    private var grabOffsetY: Float = 0
    private var downBulb = -1
    private var downTime: Float = 0
    private var downX: Float = 0
    private var downY: Float = 0
    private var isDown = false
    private var isDownOnBox = false
    private var isDownMoved = false
    private var isGrabPending = false
    private var sweepTime: Float = -1
    private var sweepIndex = GarlandSimulation.bulbCount
    private var isSweepOn = false

    /// A garland of a wire that already broke hangs broken from the start, without a burst
    init(damage: GarlandDamage = .shared) {
        self.damage = damage
        var xs: [Float] = []
        var ys: [Float] = []
        var lengths: [Float] = []
        var pinned: [Bool] = []
        for s in 0..<(Self.ropeAnchors.count - 1) {
            let (x0, y0) = Self.ropeAnchors[s]
            let (x1, y1) = Self.ropeAnchors[s + 1]
            let span = hypot(x1 - x0, y1 - y0)
            let length = span + 8 * Self.ropeSag * Self.ropeSag / (3 * span)
            let count = Int((length / Self.ropeSegment).rounded(.up))
            for k in (s == 0 ? 0 : 1)...count {
                let t = Float(k) / Float(count)
                xs.append(x0 + (x1 - x0) * t)
                ys.append(y0 + (y1 - y0) * t + 4 * Self.ropeSag * t * (1 - t))
                pinned.append(k == 0 || k == count)
                if k > 0 { lengths.append(length / Float(count)) }
            }
        }

        ropeCount = xs.count
        let count = ropeCount + Self.bulbCount
        x = [Float](repeating: 0, count: count)
        y = [Float](repeating: 0, count: count)
        weight = [Float](repeating: 0, count: count)
        restX = xs
        restY = ys
        restLength = lengths
        isSupport = pinned
        isLinkBroken = [Bool](repeating: false, count: ropeCount - 1)
        opacity = [Float](repeating: 1, count: count)
        fallTime = [Float](repeating: -1, count: count)
        for i in 0..<ropeCount {
            let isSoft = pinned[i] && i > 0 && i < ropeCount - 1
            x[i] = xs[i]
            y[i] = ys[i]
            weight[i] = pinned[i] ? (isSoft ? Self.softAnchorWeight : 0) : 1
            if isSoft { softAnchors.append(i) }
        }
        let ropeCount = ropeCount
        attach = Self.socketX.map { socketX in
            var best = 1
            var bestDistance = Float.infinity
            for i in 1..<(ropeCount - 1) where !pinned[i] && abs(xs[i] - socketX) < bestDistance {
                bestDistance = abs(xs[i] - socketX)
                best = i
            }
            return best
        }
        for b in 0..<Self.bulbCount {
            let k = ropeCount + b
            x[k] = x[attach[b]]
            y[k] = y[attach[b]] + Self.bodyLength
            weight[k] = Self.bulbWeight
            colorWeights[b * Self.paletteSize + Self.bulbColors[b]] = 1
        }
        prevX = x
        prevY = y
        for link in damage.breakLinks { markLinkBroken(link) }
        dropLooseParts(isFalling: false)

        settle()
        for b in 0..<Self.bulbCount { kick(b, Self.startKick) }
        updateLed()
    }

    /// Whether nothing moves: no touch, sweep, sparks or falling pieces, and the wire, bulbs and springs at rest
    var isAtRest: Bool {
        if isDown || isFingerOn || sweepIndex < Self.bulbCount || sparkCount > 0 || flashCount > 0 { return false }
        if isBursting || (breakTime >= 0 && nextDripTime < breakTime + Self.breakDripStart + Self.breakDripTime) { return false }
        if ledFlash > Self.restFlash { return false }
        if !Self.isSpringAtRest(smoothTiltX, tiltVelocityX, tiltX) || !Self.isSpringAtRest(smoothTiltY, tiltVelocityY, tiltY) {
            return false
        }
        if abs(targetGravityX - gravityX) > Self.restGravity || abs(targetGravityY - gravityY) > Self.restGravity { return false }
        if hypot(inertiaX, inertiaY) > Self.restInertia || hypot(targetInertiaX, targetInertiaY) > Self.restInertia { return false }
        for i in x.indices {
            if fallTime[i] >= 0 { return false }
            guard weight[i] != 0 else { continue }
            let stepX = x[i] - prevX[i]
            let stepY = y[i] - prevY[i]
            if stepX * stepX + stepY * stepY > Self.restStep * Self.restStep { return false }
        }
        for b in 0..<Self.bulbCount {
            if flicker[b] > 0 || flash[b] > Self.restFlash || sparkFlicker[b] > 0 { return false }
            if !Self.isSpringAtRest(lift[b], liftVelocity[b], 0) { return false }
            if abs(flexX[b]) > Self.restFlex || abs(flexY[b]) > Self.restFlex { return false }
            if abs(flexVelocityX[b]) > Self.restFlex || abs(flexVelocityY[b]) > Self.restFlex { return false }
        }
        return true
    }

    /// Whether the lights stay as they are: all off, or the garland gone dark
    var areLightsStatic: Bool {
        if mode == .rainbow || colorChange > Self.restLightChange { return false }
        if isBroken && !isBursting { return true }
        return !power.contains(true) && !isSparking && levelChange <= Self.restLightChange
    }

    private static func isSpringAtRest(_ value: Float, _ velocity: Float, _ target: Float) -> Bool {
        abs(value - target) <= restSpringOffset && abs(velocity) <= restSpringVelocity
    }

    /// Hangs the wire as it comes to rest, with extra damping so it gets there sooner
    private func settle() {
        let key = damage.breakLinks
        if let settled = Self.settledRopes[key] {
            x = settled.x
            y = settled.y
            prevX = settled.prevX
            prevY = settled.prevY
        } else {
            for _ in 0..<Self.settleSteps { step(0, 0, 0, 0, extraDamping: Self.settleDamping) }
            Self.settledRopes[key] = SettledRope(x: x, y: y, prevX: prevX, prevY: prevY)
        }
    }

    /// Lights all bulbs in the steady mode, for a garland that stands still
    func lightUp() {
        mode = .steady
        if !isBroken {
            power = power.map { _ in true }
            level = level.map { _ in 1 }
            intensity = intensity.map { _ in 1 }
        }
        updateLed()
    }

    func startSweep() {
        sweepTime = time + Self.sweepDelay
        sweepIndex = 0
        isSweepOn = true
    }

    func nextMode() {
        mode = Mode(rawValue: (mode.rawValue + 1) % Mode.allCases.count)!
        ledFlash = 1
        flicker = flicker.map { _ in Self.modeFlicker }
        if !power.contains(true) {
            sweepTime = time
            sweepIndex = 0
            isSweepOn = true
        }
        onFeedback?(.mode)
    }

    /// Screen-space gravity: `x` to the right, `y` down, `z` towards the viewer, of any length
    func setGravity(x: Float, y: Float, z: Float) {
        let biasedY = y + Self.gravityTiltBias * (x * x + y * y + z * z).squareRoot()
        let length = (x * x + biasedY * biasedY + z * z).squareRoot()
        guard length > 0 else { return }
        targetGravityX = x / length
        targetGravityY = biasedY / length
    }

    /// The direction of the card tilt in screen axes from -1 to 1: the side of the card that moves away from the viewer.
    /// The card raises its layers towards it, and the garland draws its parts over the card the same way.
    func setCardTilt(x: Float, y: Float) {
        tiltX = x
        tiltY = y
    }

    /// Screen-space acceleration of the device in m/s², `y` down
    func setAcceleration(x: Float, y: Float) {
        targetInertiaX = -x * Self.inertiaScale
        targetInertiaY = -y * Self.inertiaScale
        guard hypot(x, y) > Self.shakeAcceleration else { return }
        for b in 0..<Self.bulbCount where Float.random(in: 0..<1) < 0.15 {
            flicker[b] = 0.08 + Float.random(in: 0..<0.1)
        }
    }

    /// Whether a touch at the point lands on the garland and belongs to it rather than to the card under it
    func hitTest(x: Float, y: Float) -> Bool {
        isOverBox(x, y) || findBulb(x, y) >= 0 || isOverWire(x, y) || isOverStrip(x, y)
    }

    @discardableResult
    func pointerDown(x: Float, y: Float) -> Bool {
        guard !isDown, hitTest(x: x, y: y) else { return false }
        isDown = true
        isDownMoved = false
        downTime = time
        downX = x
        downY = y
        fingerX = x
        fingerY = y
        fingerTargetX = x
        fingerTargetY = y
        if isOverBox(x, y) {
            isDownOnBox = true
            isFingerOn = false
            boxPress = 1
            return true
        }
        isDownOnBox = false
        isFingerOn = true
        isFingerPressed = true
        downBulb = findBulb(x, y)
        isGrabPending = downBulb >= 0
        return true
    }

    func pointerMove(x: Float, y: Float) {
        guard isDown else { return }
        fingerTargetX = x
        fingerTargetY = y
        if isDownOnBox && !isOverBox(x, y) {
            isDownMoved = true
            boxPress = 0
        }
        if isGrabPending && hypot(x - downX, y - downY) > Self.grabStartDistance {
            isGrabPending = false
            if abs(x - downX) < 1.5 * abs(y - downY) {
                let k = ropeCount + downBulb
                grab = downBulb
                grabOffsetX = self.x[k] - x
                grabOffsetY = self.y[k] - y
            }
        }
        if hypot(x - downX, y - downY) > Self.moveDistance { isDownMoved = true }
    }

    func pointerUp() {
        guard isDown else { return }
        if isDownOnBox {
            boxPress = 0
            // A broken garland has no power to switch its modes
            if !isDownMoved && !isBroken { nextMode() }
        } else if downBulb >= 0 && !isDownMoved && time - downTime < Self.tapTime {
            setPower(downBulb, !power[downBulb])
            kick(downBulb, Self.tapKick)
        }
        pointerCancel()
    }

    func pointerCancel() {
        isDown = false
        isDownOnBox = false
        isGrabPending = false
        isFingerOn = false
        isFingerPressed = false
        boxPress = 0
        grab = -1
        contact = contact.map { _ in 0 }
    }

    func advance(_ frameTime: Float) {
        // A step back in time would make a negative number of steps
        let dt = max(0, min(Self.maxFrameTime, frameTime))
        time += dt
        // Another garland's wire broke: this one hangs broken the same way, without a burst of its own
        if brokenLinks.count < damage.breakLinks.count {
            for link in damage.breakLinks[brokenLinks.count...] { markLinkBroken(link) }
            dropLooseParts(isFalling: false)
        }

        let gravityK = 1 - exp(-dt * Self.gravityRate)
        gravityX += (targetGravityX - gravityX) * gravityK
        gravityY += (targetGravityY - gravityY) * gravityK
        updateTilt(dt)
        let decay = exp(-dt * Self.inertiaDecay)
        targetInertiaX *= decay
        targetInertiaY *= decay
        let inertiaK = 1 - exp(-dt * Self.inertiaRate)
        inertiaX += (targetInertiaX - inertiaX) * inertiaK
        inertiaY += (targetInertiaY - inertiaY) * inertiaK

        let x0 = fingerX
        let y0 = fingerY

        accumulator += dt
        var steps = Int(accumulator / Self.step)
        if steps > Self.maxStepsPerFrame {
            steps = Self.maxStepsPerFrame
            accumulator = 0
        } else {
            accumulator -= Float(steps) * Self.step
        }
        for s in 0..<steps {
            let from = Float(s) / Float(steps)
            let to = Float(s + 1) / Float(steps)
            fingerX = x0 + (fingerTargetX - x0) * to
            fingerY = y0 + (fingerTargetY - y0) * to
            step(x0 + (fingerTargetX - x0) * from, y0 + (fingerTargetY - y0) * from, fingerX, fingerY)
        }

        updateSparks(dt)
        updateFalling()
        updateSweep()
        updateLights(dt)
        updateLift(dt)
        updateLed()
        ledFlash *= exp(-dt * Self.ledFlashDecay)
    }

    private func step(_ x0: Float, _ y0: Float, _ x1: Float, _ y1: Float, extraDamping: Float = 1) {
        let count = x.count
        let ax = (gravityX * Self.gravity + inertiaX + swingX) * Self.step * Self.step
        let ay = (gravityY * Self.gravity + inertiaY + swingY) * Self.step * Self.step
        let maxSpeed = grab >= 0 ? Self.maxGrabSpeed : Self.maxSpeed

        for i in 0..<count where weight[i] != 0 {
            let damping = (i < ropeCount ? Self.ropeDamping : Self.bulbDamping) * extraDamping
            var vx = (x[i] - prevX[i]) * damping
            var vy = (y[i] - prevY[i]) * damping
            let speed = hypot(vx, vy)
            if speed > maxSpeed {
                vx *= maxSpeed / speed
                vy *= maxSpeed / speed
            }
            prevX[i] = x[i]
            prevY[i] = y[i]
            x[i] += vx + ax
            y[i] += vy + ay
        }

        if grab >= 0 {
            let k = ropeCount + grab
            x[k] += (x1 + grabOffsetX - x[k]) * Self.grabPull
            y[k] += (y1 + grabOffsetY - y[k]) * Self.grabPull
        }
        if isFingerOn && isFingerPressed { pushFinger(x0, y0, x1, y1) }

        for iteration in 0..<Self.iterations {
            for i in 0..<(ropeCount - 1) where !isLinkBroken[i] { constrain(i, i + 1, restLength[i], 1, false) }
            if iteration % 2 == 1 {
                for i in 0..<(ropeCount - 2) where !isLinkBroken[i] && !isLinkBroken[i + 1] {
                    constrain(i, i + 2, (restLength[i] + restLength[i + 1]) * 0.975, 0.15, true)
                }
            }
            for b in 0..<Self.bulbCount { constrain(attach[b], ropeCount + b, Self.bodyLength, 1, false) }
            for i in softAnchors {
                x[i] += (restX[i] - x[i]) * Self.softAnchorPull
                y[i] += (restY[i] - y[i]) * Self.softAnchorPull
            }
        }

        collideBulbs()
        if grab >= 0 {
            let k = ropeCount + grab
            if hypot(x1 + grabOffsetX - x[k], y1 + grabOffsetY - y[k]) > Self.grabSnapDistance { snap() }
        }
    }

    private func constrain(_ a: Int, _ b: Int, _ rest: Float, _ stiffness: Float, _ onlyShorter: Bool) {
        let wa = weight[a]
        let wb = weight[b]
        let sum = wa + wb
        guard sum != 0 else { return }
        let dx = x[b] - x[a]
        let dy = y[b] - y[a]
        var distance = hypot(dx, dy)
        if distance == 0 { distance = 1e-6 }
        if onlyShorter && distance >= rest { return }
        let c = (distance - rest) / (distance * sum) * stiffness
        x[a] += dx * c * wa
        y[a] += dy * c * wa
        x[b] -= dx * c * wb
        y[b] -= dy * c * wb
    }

    /// The finger drags what it passes towards its own velocity instead of pushing it away, so bulbs follow it softly
    private func pushFinger(_ x0: Float, _ y0: Float, _ x1: Float, _ y1: Float) {
        let ex = x1 - x0
        let ey = y1 - y0
        let el = ex * ex + ey * ey
        let fvx = max(-Self.fingerMaxStep, min(Self.fingerMaxStep, ex)) * Self.fingerDrag
        let fvy = max(-Self.fingerMaxStep, min(Self.fingerMaxStep, ey)) * Self.fingerDrag

        for i in 0..<x.count where weight[i] != 0 && isHanging(i) {
            let isBulb = i >= ropeCount
            let b = i - ropeCount
            if isBulb && b == grab { continue }

            var t = el > 0 ? ((x[i] - x0) * ex + (y[i] - y0) * ey) / el : 0
            t = max(0, min(1, t))
            var dx = x[i] - (x0 + ex * t)
            var dy = y[i] - (y0 + ey * t)
            let distance = hypot(dx, dy)
            let reach = Self.touchRadius + (isBulb ? Self.bulbRadius * 0.9 : 1)
            let outerReach = reach + Self.fingerReach

            if distance < outerReach {
                let k = (isBulb ? 0.09 : 0.035) * (1 - distance / outerReach)
                var vx = x[i] - prevX[i]
                var vy = y[i] - prevY[i]
                vx += (fvx - vx) * k
                vy += (fvy - vy) * k
                if distance < reach {
                    if distance < 1e-3 {
                        dx = ey == 0 ? 1 : -ey
                        dy = ex
                    }
                    let dl = max(hypot(dx, dy), 1e-6)
                    let push = (reach - distance) * (isBulb ? 0.025 : 0.01)
                    vx += dx / dl * push
                    vy += dy / dl * push
                }
                let speed = hypot(vx, vy)
                if speed > Self.maxPushedSpeed {
                    vx *= Self.maxPushedSpeed / speed
                    vy *= Self.maxPushedSpeed / speed
                }
                prevX[i] = x[i] - vx
                prevY[i] = y[i] - vy
            }

            guard isBulb else { continue }
            if distance < reach + Self.contactDistance {
                if contact[b] == 0 {
                    contact[b] = 2
                    contactX[b] = x1
                }
                if contact[b] == 2 && swipeBulb(b, x1, Self.swipeThreshold) { contact[b] = 1 }
            } else if distance > reach + Self.contactReleaseDistance {
                if contact[b] == 2 { swipeBulb(b, x1, Self.swipeLeaveThreshold) }
                contact[b] = 0
            }
        }
    }

    /// A pressed finger crossing a bulb to the right lights it, to the left puts it out
    @discardableResult
    private func swipeBulb(_ b: Int, _ fingerX: Float, _ threshold: Float) -> Bool {
        guard isFingerPressed, grab < 0 else { return true }
        let dx = fingerX - contactX[b]
        guard abs(dx) > threshold else { return false }
        setPower(b, dx > 0)
        return true
    }

    private func collideBulbs() {
        let minDistance = Self.bulbRadius * 1.9
        for b in 0..<(Self.bulbCount - 1) {
            let a = ropeCount + b
            let c = a + 1
            guard isHanging(a) && isHanging(c) else { continue }
            let dx = x[c] - x[a]
            let dy = y[c] - y[a]
            let distance = hypot(dx, dy)
            if distance >= minDistance || distance < 1e-4 { continue }

            let nx = dx / distance
            let ny = dy / distance
            let half = (minDistance - distance) * 0.5
            let relativeX = (x[c] - prevX[c]) - (x[a] - prevX[a])
            let relativeY = (y[c] - prevY[c]) - (y[a] - prevY[a])
            let approach = -(relativeX * nx + relativeY * ny)
            x[a] -= nx * half
            y[a] -= ny * half
            x[c] += nx * half
            y[c] += ny * half
            if approach / Self.step > Self.clinkSpeed && time - lastClink[b] > Self.clinkInterval {
                lastClink[b] = time
                onFeedback?(.clink)
            }
        }
    }

    private func updateSweep() {
        while sweepIndex < Self.bulbCount && time >= sweepTime + Float(sweepIndex) * Self.sweepInterval {
            let k = sweepIndex
            setPower(isSweepOn ? k : Self.bulbCount - 1 - k, isSweepOn, isQuiet: k % 2 == 1)
            sweepIndex += 1
        }
    }

    private func updateLights(_ dt: Float) {
        levelChange = 0
        colorChange = 0
        if mode == .flash {
            flashTimer -= dt
            if flashTimer <= 0 {
                flashTimer = Self.flashInterval
                for b in 0..<Self.bulbCount { flashOn[b] = Float.random(in: 0..<1) < Self.flashChance }
            }
        }

        let isBursting = self.isBursting
        let colorK = 1 - exp(-dt * Self.colorRate)
        for b in 0..<Self.bulbCount {
            let k = ropeCount + b
            let speed = hypot(x[k] - prevX[k], y[k] - prevY[k]) / Self.step
            if speed > Self.looseContactSpeed && Float.random(in: 0..<1) < 0.05 {
                flicker[b] = 0.06 + Float.random(in: 0..<0.1)
            }

            var loose: Float = 1
            if flicker[b] > 0 {
                flicker[b] -= dt
                loose = Bool.random() ? 0.08 : 1
            }
            flash[b] *= exp(-dt * Self.flashDecay)
            if isBroken && !isBursting {
                level[b] = 0
            } else {
                let target = (power[b] ? 1 : 0) * (modeLevel(b) * loose + flash[b] * 0.8)
                let rate = target > level[b] ? Self.lightRiseRate : Self.lightFallRate
                let change = (target - level[b]) * (1 - exp(-rate * dt))
                level[b] += change
                levelChange = max(levelChange, abs(change))
            }
            if isBursting {
                // The breaking wire flashes every bulb wildly, lit or not
                intensity[b] = crackle(b, dt, interval: Self.breakFlickerInterval, from: 0, to: Self.breakFlickerMax)
            } else if sparkFlicker[b] > 0 {
                sparkFlicker[b] -= dt
                intensity[b] = level[b] * crackle(b, dt, interval: Self.sparkFlickerInterval, from: Self.sparkFlickerMin, to: 1)
            } else {
                intensity[b] = level[b]
            }
            let shimmerPeriod = Self.shimmerMinPeriod + Self.shimmerPeriodRange * (Float(b) * 0.618).truncatingRemainder(dividingBy: 1)
            shimmer[b] = 1 + Self.shimmerDepth * sin(time * 2 * .pi / shimmerPeriod + Float(b) * 2.399)

            updateColor(b, colorK)
        }
    }

    private func modeLevel(_ b: Int) -> Float {
        let t = time
        let index = Float(b)
        switch mode {
        case .wave:
            return 0.08 + 0.92 * pow(0.5 + 0.5 * sin(t * 3.4 - index * 0.62), 1.6)
        case .chase:
            return ((Int((t * 6).rounded(.down)) - b) % 3 + 3) % 3 == 0 ? 1 : 0.04
        case .twinkle:
            let p = 0.5 + 0.5 * sin(t * twinkleRate[b] + twinklePhase[b])
            let q = 0.5 + 0.5 * sin(t * twinkleRate2[b] + twinklePhase2[b])
            return 0.15 + 0.85 * pow(p * q, 0.8)
        case .breathe:
            return 0.06 + 0.94 * (0.5 - 0.5 * cos(t * 1.6))
        case .alternate:
            return 0.04 + 0.96 * (0.5 - 0.5 * cos(t * 1.6 + Float(b % 2) * .pi))
        case .flash:
            return flashOn[b] ? 1 : 0.03
        case .warm:
            return 0.93 + 0.07 * sin(t * 7.3 + index * 2.1) * sin(t * 4.1 + index)
        case .steady, .rainbow:
            return 1
        }
    }

    /// Each bulb blends the sprites of the palette: its own color, the warm white or a hue running along the rainbow
    private func updateColor(_ b: Int, _ k: Float) {
        let offset = b * Self.paletteSize
        var first = Self.bulbColors[b]
        var second = first
        var mix: Float = 0
        if mode == .warm {
            first = Self.warmColor
            second = Self.warmColor
        } else if mode == .rainbow {
            let phase = (time * 0.11 + Float(b) / Float(Self.bulbCount)).truncatingRemainder(dividingBy: 1)
            let position = phase * Float(Self.rainbowColors.count)
            let index = Int(position)
            first = Self.rainbowColors[index]
            second = Self.rainbowColors[(index + 1) % Self.rainbowColors.count]
            mix = position - Float(index)
        }
        for c in 0..<Self.paletteSize {
            let target = (c == first ? 1 - mix : 0) + (c == second ? mix : 0)
            let change = (target - colorWeights[offset + c]) * k
            colorWeights[offset + c] += change
            colorChange = max(colorChange, abs(change))
        }
    }

    private func updateTilt(_ dt: Float) {
        (smoothTiltX, tiltVelocityX) = Self.advance(Self.tiltSpring, smoothTiltX, tiltVelocityX, to: tiltX, dt)
        (smoothTiltY, tiltVelocityY) = Self.advance(Self.tiltSpring, smoothTiltY, tiltVelocityY, to: tiltY, dt)
        swingX = (smoothTiltX - tiltX) * Self.tiltSwing * Self.gravity
        swingY = (smoothTiltY - tiltY) * Self.tiltSwing * Self.gravity
    }

    /// Whether the bulb is held: pulled by a finger, or pressed without moving for a moment
    private func isHeld(_ b: Int) -> Bool {
        grab == b || (isDown && isGrabPending && downBulb == b && time - downTime >= Self.liftHoldTime)
    }

    private func updateLift(_ dt: Float) {
        for b in 0..<Self.bulbCount {
            let isBulbHeld = isHeld(b)
            if isBulbHeld && liftSince[b] < 0 { liftSince[b] = time }
            let isUp = isBulbHeld || (liftSince[b] >= 0 && time - liftSince[b] < Self.liftMinTime)
            if !isUp { liftSince[b] = -1 }

            (lift[b], liftVelocity[b]) = Self.advance(Self.liftSpring, lift[b], liftVelocity[b], to: isUp ? 1 : 0, dt)

            let k = ropeCount + b
            let velocityX = (x[k] - prevX[k]) / Self.step
            let velocityY = (y[k] - prevY[k]) / Self.step
            let speed = hypot(velocityX, velocityY)
            let amount = min(Self.flexMax, speed * Self.flexPerSpeed) * lift[b]
            // cos 2θ and sin 2θ of the motion's angle θ
            let targetX = speed > 0 ? amount * (velocityX * velocityX - velocityY * velocityY) / (speed * speed) : 0
            let targetY = speed > 0 ? amount * 2 * velocityX * velocityY / (speed * speed) : 0
            (flexX[b], flexVelocityX[b]) = Self.advance(Self.flexSpring, flexX[b], flexVelocityX[b], to: targetX, dt)
            (flexY[b], flexVelocityY[b]) = Self.advance(Self.flexSpring, flexY[b], flexVelocityY[b], to: targetY, dt)
        }
    }

    private static func advance(_ spring: GlassSpring, _ value: Float, _ velocity: Float, to target: Float,
                                _ dt: Float) -> (Float, Float) {
        let next = spring.advance(value: CGFloat(value), velocity: CGFloat(velocity), target: CGFloat(target),
                                  time: CGFloat(dt))
        return (Float(next.value), Float(next.velocity))
    }

    private func updateLed() {
        if isBroken {
            ledColor = isBursting ? SIMD3(1, 1, 1) : Self.deadLedColor
            ledLevel = isBursting ? Float.random(in: 0..<1) : 0
            return
        }
        if mode == .rainbow {
            let hue = (time * 0.3).truncatingRemainder(dividingBy: 1)
            ledColor = SIMD3(Self.hueOffsets.map { offset in
                let k = (hue * 6 + offset).truncatingRemainder(dividingBy: 6)
                return 1 - max(0, min(1, min(k, 4 - k)))
            })
        } else {
            ledColor = Self.modeLedColors[mode.rawValue]
        }
        ledLevel = power.contains(true) ? min(1, 0.75 + 0.2 * sin(time * 3) + ledFlash) : 0.2
    }

    private func setPower(_ b: Int, _ isOn: Bool, isQuiet: Bool = false) {
        guard !isBroken, power[b] != isOn else { return }
        power[b] = isOn
        if isOn { flash[b] = Self.powerFlash }
        if !isQuiet { onFeedback?(.toggle) }
    }

    private func kick(_ b: Int, _ strength: Float) {
        let k = ropeCount + b
        prevX[k] += (Float.random(in: 0..<1) - 0.5) * strength
        prevY[k] += (Float.random(in: 0..<1) - 0.7) * strength * 0.5
    }

    private func snap() {
        let b = grab
        flicker[b] = Self.snapFlicker
        grab = -1
        onFeedback?(.snap)
        switch damage.recordSnap(of: b) {
        case .quiet:
            break
        case .spark:
            sparkBurst(at: b)
        case .breaks:
            breakWire(near: b)
        case .tears:
            tearWire(near: b)
        }
    }

    // MARK: - Sparks

    private var isBursting: Bool { breakTime >= 0 && time - breakTime < Self.breakBurstTime }

    /// A random factor of a bulb's brightness that changes every `interval` while sparks crackle by it
    private func crackle(_ b: Int, _ dt: Float, interval: Float, from: Float, to: Float) -> Float {
        crackleTimer[b] -= dt
        if crackleTimer[b] <= 0 {
            crackleTimer[b] = interval
            crackleFactor[b] = from + Float.random(in: 0..<1) * (to - from)
        }
        return crackleFactor[b]
    }

    /// Sparks out of the wire at a bulb's socket, which makes it and its neighbors flicker
    private func sparkBurst(at b: Int) {
        let i = attach[b]
        spawnSparks(Int.random(in: Self.sparkCounts), x: x[i], y: y[i], minSpeed: Self.sparkMinSpeed,
                    speedRange: Self.sparkSpeedRange, minLife: Self.sparkMinLife, lifeRange: Self.sparkLifeRange)
        spawnFlash(x: x[i], y: y[i], radius: Self.sparkFlashRadius, alpha: Self.sparkFlashAlpha, time: Self.sparkFlashTime)
        for neighbor in max(0, b - 1)...min(Self.bulbCount - 1, b + 1) { sparkFlicker[neighbor] = Self.sparkFlickerTime }
        nextSparkTime = time + Self.sparkMinInterval + Float.random(in: 0..<1) * Self.sparkIntervalRange
    }

    /// Breaks the wire by the bulb with a burst of sparks, after which the bulbs stay dark
    private func breakWire(near b: Int) {
        guard let link = linkToBreak(near: b) else { return }
        burstLink = link
        markLinkBroken(link)
        damage.markBroken(link: link)
        dropLooseParts(isFalling: true)
        breakTime = time
        nextBreakWave = 0
        nextDripTime = time + Self.breakDripStart
        sparkFlicker = sparkFlicker.map { _ in 0 }
        let (midX, midY) = breakPoint()
        spawnFlash(x: midX, y: midY, radius: Self.breakFlashRadius, alpha: 1, time: Self.breakFlashTime)
        onFeedback?(.breakWire)
    }

    /// Tears the dark wire once more by the bulb, without sparks
    private func tearWire(near b: Int) {
        guard let link = linkToBreak(near: b) else { return }
        markLinkBroken(link)
        damage.markBroken(link: link)
        dropLooseParts(isFalling: true)
        onFeedback?(.tear)
    }

    private func breakPoint() -> (Float, Float) {
        ((x[burstLink] + x[burstLink + 1]) / 2, (y[burstLink] + y[burstLink + 1]) / 2)
    }

    // MARK: - Breaks

    /// The link next to the bulb's socket towards the hold of its part of the wire that is farther from the bulb, or
    /// towards its only hold when all of them lie on one side of the bulb
    private func linkToBreak(near b: Int) -> Int? {
        let node = attach[b]
        var start = node
        while start > 0 && !isLinkBroken[start - 1] { start -= 1 }
        var end = node
        while end < ropeCount - 1 && !isLinkBroken[end] { end += 1 }
        let left = (start..<node).first { isSupport[$0] }
        let right = ((node + 1)..<(end + 1)).last { isSupport[$0] }
        let isTowardsLeft: Bool
        switch (left, right) {
        case let (left?, right?):
            // Counted in links of the wire and towards the left on a tie
            isTowardsLeft = node - left >= right - node
        case (.some, nil):
            isTowardsLeft = true
        case (nil, .some):
            isTowardsLeft = false
        case (nil, nil):
            return nil
        }
        return isTowardsLeft ? node - 1 : node
    }

    private func markLinkBroken(_ link: Int) {
        isLinkBroken[link] = true
        brokenLinks.append(link)
    }

    /// Lets every part of the wire that no hook or end holds fall and fade out with its bulbs, or takes it away at once
    private func dropLooseParts(isFalling: Bool) {
        var start = 0
        while start < ropeCount {
            var end = start
            while end < ropeCount - 1 && !isLinkBroken[end] { end += 1 }
            let part = start...end
            if isHanging(start) && !part.contains(where: { isSupport[$0] }) {
                let nodes = Array(part) + (0..<Self.bulbCount).filter { part.contains(attach[$0]) }.map { ropeCount + $0 }
                for i in nodes {
                    if isFalling { fallTime[i] = time } else { takeAway(i) }
                }
            }
            start = end + 1
        }
    }

    private func updateFalling() {
        for i in fallTime.indices where fallTime[i] >= 0 {
            let fade = 1 - (time - fallTime[i]) / Self.fallFadeTime
            if fade > 0 { opacity[i] = fade } else { takeAway(i) }
        }
    }

    /// A node that is gone is neither moved, drawn nor touched
    private func takeAway(_ i: Int) {
        fallTime[i] = -1
        opacity[i] = 0
        weight[i] = 0
    }

    /// Whether the node is held up by the wire, rather than falling or gone
    private func isHanging(_ i: Int) -> Bool {
        fallTime[i] < 0 && opacity[i] > 0
    }

    private func updateSparks(_ dt: Float) {
        if breakTime >= 0 {
            let elapsed = time - breakTime
            while nextBreakWave < Self.breakWaveTimes.count && elapsed >= Self.breakWaveTimes[nextBreakWave] {
                let (midX, midY) = breakPoint()
                spawnSparks(Int.random(in: Self.breakWaveCounts), x: midX, y: midY, minSpeed: Self.breakMinSpeed,
                            speedRange: Self.breakSpeedRange, minLife: Self.breakMinLife, lifeRange: Self.breakLifeRange)
                nextBreakWave += 1
            }
            // Sparks drip off both torn ends for a moment as the burst dies down
            while time >= nextDripTime && nextDripTime < breakTime + Self.breakDripStart + Self.breakDripTime {
                spawnDrip(x: x[burstLink], y: y[burstLink])
                spawnDrip(x: x[burstLink + 1], y: y[burstLink + 1])
                nextDripTime += Self.breakDripInterval
            }
        } else if isSparking && time >= nextSparkTime {
            sparkBurst(at: damage.sparkBulb(bulbCount: Self.bulbCount))
        }

        var i = 0
        while i < sparkCount {
            sparkAge[i] += dt
            guard sparkAge[i] < sparkLife[i] else {
                removeSpark(i)
                continue
            }
            sparkVY[i] += Self.sparkGravity * dt
            sparkX[i] += sparkVX[i] * dt
            sparkY[i] += sparkVY[i] * dt
            i += 1
        }
        var f = 0
        while f < flashCount {
            flashAge[f] += dt
            guard flashAge[f] < flashTime[f] else {
                removeFlash(f)
                continue
            }
            f += 1
        }
    }

    private func spawnSparks(_ count: Int, x: Float, y: Float, minSpeed: Float, speedRange: Float, minLife: Float, lifeRange: Float) {
        for _ in 0..<count {
            let angle = Float.random(in: 0..<Float.pi)
            let speed = minSpeed + Float.random(in: 0..<1) * speedRange
            let upward: Float = Float.random(in: 0..<1) < Self.sparkUpShare ? -1 : 1
            addSpark(x: x, y: y, vx: cos(angle) * speed, vy: upward * sin(angle) * speed,
                     life: minLife + Float.random(in: 0..<1) * lifeRange)
        }
    }

    private func spawnDrip(x: Float, y: Float) {
        let speed = Self.dripMinSpeed + Float.random(in: 0..<1) * Self.dripSpeedRange
        addSpark(x: x, y: y, vx: Float.random(in: -0.4..<0.4) * speed, vy: Float.random(in: 0.3..<1) * speed,
                 life: Self.dripMinLife + Float.random(in: 0..<1) * Self.dripLifeRange)
    }

    private func addSpark(x: Float, y: Float, vx: Float, vy: Float, life: Float) {
        guard sparkCount < Self.maxSparks else { return }
        let i = sparkCount
        sparkX[i] = x
        sparkY[i] = y
        sparkVX[i] = vx
        sparkVY[i] = vy
        sparkAge[i] = 0
        sparkLife[i] = life
        sparkCount += 1
    }

    private func removeSpark(_ i: Int) {
        let last = sparkCount - 1
        sparkX[i] = sparkX[last]
        sparkY[i] = sparkY[last]
        sparkVX[i] = sparkVX[last]
        sparkVY[i] = sparkVY[last]
        sparkAge[i] = sparkAge[last]
        sparkLife[i] = sparkLife[last]
        sparkCount = last
    }

    private func spawnFlash(x: Float, y: Float, radius: Float, alpha: Float, time: Float) {
        guard flashCount < Self.maxFlashes else { return }
        let f = flashCount
        flashX[f] = x
        flashY[f] = y
        flashRadius[f] = radius
        flashAlpha[f] = alpha
        flashAge[f] = 0
        flashTime[f] = time
        flashCount += 1
    }

    private func removeFlash(_ f: Int) {
        let last = flashCount - 1
        flashX[f] = flashX[last]
        flashY[f] = flashY[last]
        flashRadius[f] = flashRadius[last]
        flashAlpha[f] = flashAlpha[last]
        flashAge[f] = flashAge[last]
        flashTime[f] = flashTime[last]
        flashCount = last
    }

    private func findBulb(_ x: Float, _ y: Float) -> Int {
        var best = -1
        var bestDistance = Self.bulbHitDistance
        for b in 0..<Self.bulbCount where isHanging(ropeCount + b) {
            let k = ropeCount + b
            let distance = hypot(self.x[k] - x, self.y[k] - y)
            if distance < bestDistance {
                bestDistance = distance
                best = b
            }
        }
        return best
    }

    private func isOverWire(_ x: Float, _ y: Float) -> Bool {
        (0..<ropeCount).contains { isHanging($0) && hypot(self.x[$0] - x, self.y[$0] - y) < Self.wireHitDistance }
    }

    /// Between and around the bulbs, so a swipe along them belongs to the garland wherever it begins. A broken garland
    /// lights nothing, and its hanging pieces would make the strip cover the card.
    private func isOverStrip(_ x: Float, _ y: Float) -> Bool {
        guard !isBroken else { return false }
        var left = Float.greatestFiniteMagnitude
        var right = -Float.greatestFiniteMagnitude
        var bottom = -Float.greatestFiniteMagnitude
        for k in ropeCount..<(ropeCount + Self.bulbCount) {
            left = min(left, self.x[k])
            right = max(right, self.x[k])
            bottom = max(bottom, self.y[k] + Self.bulbRadius)
        }
        let top = self.y[0..<ropeCount].min()!
        return x >= left - Self.stripMarginX && x <= right + Self.stripMarginX
            && y >= top - Self.stripMarginTop && y <= bottom + Self.stripMarginBottom
    }

    /// The first bulb hangs next to the box and wins the touches closer to it
    private func isOverBox(_ x: Float, _ y: Float) -> Bool {
        let bx = x - Self.boxX
        let by = y - Self.boxY
        guard pow(bx / Self.boxHitRadiusX, 2) + pow(by / Self.boxHitRadiusY, 2) < 1 else { return false }
        let k = ropeCount
        guard isHanging(k) else { return true }
        let bulbDistance = pow(self.x[k] - x, 2) + pow(self.y[k] - y, 2)
        return bulbDistance > (bx * bx + by * by) * 1.2 || bulbDistance > pow(Self.bulbRadius + 6, 2)
    }

    private static func randomArray(from: Float, range: Float) -> [Float] {
        (0..<bulbCount).map { _ in from + Float.random(in: 0..<range) }
    }
}
