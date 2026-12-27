import Combine
import CoreMotion
import UIKit
import WalletContext
import WalletCore

/// The New Year garland over the card: glass bulbs on a wire that the finger, gravity and shakes move. Its parts hang
/// above the card at their own heights and shift against it as the card tilts, and their light adds to the card under
/// them from a layer of its own in `lightHost`. A held bulb rises, grows and shows the card through its glass as a lens.
/// Layers sit in card units, 378 to the card width, and reach past the view's bounds.
final class NewYearGarlandView: UIView, UIGestureRecognizerDelegate {
    private typealias Simulation = GarlandSimulation

    private struct Sprite {
        // The sprite atlas holds 4 px per card unit
        static let atlasScale: CGFloat = 4
        static let atlasSize = CGSize(width: 480, height: 420)

        let x: CGFloat, y: CGFloat, width: CGFloat, height: CGFloat
        var size: CGSize { CGSize(width: width / Self.atlasScale, height: height / Self.atlasScale) }
        var contentsRect: CGRect {
            CGRect(x: x / Self.atlasSize.width, y: y / Self.atlasSize.height,
                   width: width / Self.atlasSize.width, height: height / Self.atlasSize.height)
        }
    }

    private static let bulbSprite = Sprite(x: 0, y: 0, width: 80, height: 128)
    private static let bulbAnchor = CGPoint(x: 40 / Sprite.atlasScale, y: 12 / Sprite.atlasScale)
    private static let bulbOnY: CGFloat = 128
    private static let socketSprite = Sprite(x: 0, y: 0, width: 80, height: 34)
    private static let bulbShadowSprite = Sprite(x: 0, y: 256, width: 116, height: 164)
    private static let bulbShadowAnchor = CGPoint(x: 58 / Sprite.atlasScale, y: 30 / Sprite.atlasScale)
    private static let boxSprite = Sprite(x: 116, y: 256, width: 88, height: 64)
    private static let boxShadowSprite = Sprite(x: 204, y: 256, width: 136, height: 112)
    // The glass in the bulb's own units, which are the sprite's, from the top of the socket with the axis down. The bulb's
    // transform scales them by `bulbScale` into card units.
    private static let glassCenterY: CGFloat = 15.5
    private static let glassRadii = CGSize(width: 7.1, height: 9.8)
    private static let cardHeight: CGFloat = 238
    private static var bulbScale: CGFloat { CGFloat(Simulation.bulbScale) }

    // Heights above the card in card units, which set how far a part shifts when the card tilts
    private static let wireDepth: CGFloat = 6
    private static let socketDepth: CGFloat = 7
    private static let glassDepth: CGFloat = 10
    private static let boxDepth: CGFloat = 4
    private static let parallax: CGFloat = 0.45
    private static let shadowTilt: CGFloat = 0.12
    private static let perspective: CGFloat = 0.004
    // A held bulb rises by these heights, grows around the middle of its glass and casts a farther, fainter shadow
    private static let liftSocketDepth: CGFloat = 5
    private static let liftGlassDepth: CGFloat = 10
    private static let liftScale: CGFloat = 2
    private static let liftShadowAlpha: Float = 0.3
    private static let liftShadowShift: CGFloat = 0.8
    private static let liftShadowScale: CGFloat = 0.25
    // A held bulb's glass keeps this much of its sprite and color over the lens, as a tint
    private static let lensGlassAlpha: Float = 0.08
    private static let lensFilamentFade: Float = 0.4
    private static let minLift: Float = 0.01

    private static let minWeight: Float = 0.01
    private static let minIntensity: Float = 0.01
    // Light of a small source falls off steeply near it and leaves a long faint tail, white-hot in the middle
    private static let haloRadius: CGFloat = 34
    private static let haloAlpha: Float = 0.9
    private static let haloLocations: [NSNumber] = [0, 0.06, 0.12, 0.25, 0.45, 0.7, 1]
    private static let haloShares: [Float] = [1, 0.85, 0.55, 0.25, 0.09, 0.03, 0]
    private static let haloWhiteness: [Float] = [0.55, 0.35, 0.15, 0, 0, 0, 0]
    private static var poolOffset: CGPoint { CGPoint(x: 1.5 * bulbScale, y: 5 * bulbScale) }
    private static var poolRadii: CGSize { CGSize(width: 20 * bulbScale, height: 13 * bulbScale) }
    private static let poolLocations: [NSNumber] = [0, 0.5, 1]
    private static let poolShares: [Float] = [0.45, 0.15, 0]
    private static let filamentCenter = CGPoint(x: 0, y: 13)
    private static let filamentRadius: CGFloat = 5
    private static let filamentLocations: [NSNumber] = [0, 0.35, 1]
    private static let filamentShares: [Float] = [0.9, 0.405, 0]
    private static let filamentWhiteness: [Float] = [0.85, 0.4, 0]
    // A light card shows colored light as a tint, since adding light to it would only wash it out
    private static let lightCardHalo: Float = 0.7
    private static let lightCardPool: Float = 1.3
    // The lit glass is deeply colored except for the hot middle, which the pale sprite alone does not show
    private static let tintLocations: [NSNumber] = [0, 0.55, 0.9, 1]
    private static let tintShares: [Float] = [0.15, 0.55, 0.6, 0]
    private static let glintCenter = CGPoint(x: 0.6, y: 18.6)
    private static let glintRadius: CGFloat = 1.1
    private static let glintAlpha: Float = 0.35
    private static let glintTilt: CGFloat = 0.8
    private static let lightColorTolerance: Float = 0.004
    // Shares of each light by palette color: the warm white bulb keeps its pale glass and a yellowish white glow with
    // no red in it, while the colored ones would look pastel without the tint
    private static let glassTints: [Float] = [1, 1, 1, 1, 1, 0.45]
    private static let haloWhites: [Float] = [1, 1, 1, 1, 1, 0.2]
    private static let filamentStrengths: [Float] = [1, 1, 1, 1, 1, 0.35]

    private static let bulbShadowOffset = CGPoint(x: 1.5, y: 3.2)
    private static let boxShadowOffset = CGPoint(x: 1.5, y: 3.5)
    private static let boxPressScale: CGFloat = 0.05
    private static let ledCenter = CGPoint(x: 4.2, y: -1.6)
    private static let ledRadius: CGFloat = 1
    private static let ledGlowRadius: CGFloat = 4.5
    private static let wireColor = UIColor(red: 0x12 / 255, green: 0x20 / 255, blue: 0x1a / 255, alpha: 1).cgColor
    private static let wireWidth: CGFloat = 1.6
    private static let wireShineColor = UIColor.white.withAlphaComponent(0.25).cgColor
    private static let wireShineWidth: CGFloat = 0.55
    private static let wireShineDash: [NSNumber] = [1.4, 1.9]
    private static let wireShineOffset = CGPoint(x: -0.25, y: -0.35)
    private static let capSize = CGSize(width: 2.2, height: 1.6)
    // A torn end of the wire shows its copper core
    private static let coreColor = UIColor(red: 0xd0 / 255, green: 0x8a / 255, blue: 0x4a / 255, alpha: 1).cgColor
    private static let coreLength: CGFloat = 1.3
    private static let coreWidth: CGFloat = 0.7
    // Sparks of a worn wire: a hot head in a soft glow with a tail along its flight, from white to orange as it burns
    // out, the heads and tails drawn in a few batches by age
    private static let sparkBatches = 6
    private static let sparkHeadRadius: CGFloat = 1.5
    private static let sparkGlowRadius: CGFloat = 4.5
    private static let sparkGlowAlpha: Float = 0.4
    private static let sparkTailWidth: CGFloat = 1
    private static let sparkTailTime: CGFloat = 0.045
    private static let sparkTailAlpha: Float = 0.8
    private static let sparkHotColor = SIMD3<Float>(1, 1, 0.9)
    private static let sparkCoolColor = SIMD3<Float>(1, 0.7, 0.25)
    // A spark flash is white in the middle and orange where it fades out
    private static let flashLocations: [NSNumber] = [0, 0.4, 1]
    private static let flashCoolAlpha: Float = 0.35
    private static let frameRate = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
    // A garland at rest only twinkles, so it draws less often, and less again in the steady mode. With its lights set
    // as well it only reads the motion that could move it
    private static let idleFrameRate = CAFrameRateRange(minimum: 30, maximum: 30, preferred: 30)
    private static let steadyIdleFrameRate = CAFrameRateRange(minimum: 15, maximum: 15, preferred: 15)
    private static let stillFrameRate = CAFrameRateRange(minimum: 10, maximum: 10, preferred: 10)
    private static let standardGravity: Double = 9.81
    private static let clinkInterval: CFTimeInterval = 0.06

    private let simulation = Simulation()
    private let stage = CALayer()
    private let lightStage = CALayer()
    private let wire = CAShapeLayer()
    private let fallingWire = CAShapeLayer()
    private let tornEnds = CAShapeLayer()
    private let wireShine = CAShapeLayer()
    private let cap = CAShapeLayer()
    private let capShine = CAShapeLayer()
    private let boxShadow = CALayer()
    private let boxContainer = CALayer()
    private let led = CALayer()
    private let ledContainer = CALayer()
    private let ledGlow = CAGradientLayer()
    private var bulbShadows: [CALayer] = []
    private var bulbs: [CALayer] = []
    private var glassGroups: [CALayer] = []
    private var sockets: [CALayer] = []
    private var offSprites: [[CALayer]] = []
    private var onSprites: [[CALayer]] = []
    private var tints: [CAGradientLayer] = []
    private var glints: [CAGradientLayer] = []
    private var pools: [CAGradientLayer] = []
    private var halos: [CAGradientLayer] = []
    private var lightBulbs: [CALayer] = []
    private var filaments: [CAGradientLayer] = []
    private var lightColors: [SIMD3<Float>] = []
    private var sparkTails: [CAShapeLayer] = []
    private var sparkHeads: [CAShapeLayer] = []
    private var sparkGlows: [CAGradientLayer] = []
    private var sparkGlowColors: [[CGColor]] = []
    /// The age batch whose colors each glow shows, or -1 while it is hidden
    private var sparkGlowBatches = [Int](repeating: -1, count: Simulation.maxSparks)
    private var sparkFlashes: [CAGradientLayer] = []
    private var isShowingSparks = false
    private let lens: GarlandLens
    private var lensBulb = -1
    private let motion = CMMotionManager()
    private var displayLink: CADisplayLink?
    private var lastTimestamp: CFTimeInterval = 0
    private var lastClinkAt: CFTimeInterval = 0
    private var isStill = false
    private var pace = Pace.moving
    private var environmentSubscription: AnyCancellable?
    /// Whether the card stops the garland where it is while it can't be seen: no frames and no motion updates
    var isPaused = false {
        didSet {
            guard isPaused != oldValue else { return }
            updateRunning()
        }
    }
    /// A control under the garland that keeps its touches, such as the promotion button
    weak var controlUnderneath: UIView?
    private var cardTilt = CGPoint.zero
    weak var refractionSource: UIView?
    /// Whether the card under the garland is light: its light then tints the card instead of adding to it
    var isOnLightCard = false {
        didSet {
            guard isOnLightCard != oldValue else { return }
            updateLightBlending()
        }
    }
    /// The view the light draws in while the garland hangs on the card: a subview of the card's view over its background,
    /// with the geometry of the garland's host. A blend reaches only the layers under it in the same superlayer, so
    /// without this host the light stays in the garland and covers the card instead of adding to it.
    weak var lightHost: UIView? {
        didSet {
            guard lightHost !== oldValue else { return }
            oldValue?.layer.compositingFilter = nil
            placeLight()
        }
    }

    override var frame: CGRect {
        didSet {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            updateLightPosition()
            CATransaction.commit()
        }
    }

    override var isHidden: Bool {
        didSet {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            lightStage.isHidden = isHidden
            CATransaction.commit()
        }
    }

    init() {
        lens = GarlandLens(frame: CGRect(origin: CGPoint(x: -Self.bulbAnchor.x, y: -Self.bulbAnchor.y), size: Self.bulbSprite.size),
                           glassCenter: CGPoint(x: 0, y: Self.glassCenterY), glassRadii: Self.glassRadii)
        super.init(frame: .zero)
        isAccessibilityElement = false
        for stage in [stage, lightStage] {
            stage.anchorPoint = .zero
            layer.addSublayer(stage)
        }
        buildLayers()
        updateLightBlending()
        simulation.onFeedback = { [weak self] in self?.playFeedback($0) }
        simulation.startSweep()

        let press = UILongPressGestureRecognizer(target: self, action: #selector(handlePress(_:)))
        press.minimumPressDuration = 0
        press.allowableMovement = .greatestFiniteMagnitude
        press.cancelsTouchesInView = false
        press.delegate = self
        addGestureRecognizer(press)

        let environment = CardBackgroundAnimationEnvironment.shared
        environmentSubscription = Publishers.CombineLatest4(environment.$animationsEnabled, environment.$lowPowerMode,
                                                            environment.$reduceMotion, environment.$applicationActive)
            .dropFirst().sink { [weak self] _ in
                // Read the settings after @Published completes its write
                DispatchQueue.main.async { [weak self] in self?.updateRunning() }
            }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    /// The direction of the card's tilt in screen axes from -1 to 1: the side of the card that moves away from the
    /// viewer. Applies at once, so the garland moves in the same frame as the card.
    func setCardTilt(_ tilt: CGPoint) {
        guard tilt != cardTilt else { return }
        cardTilt = tilt
        simulation.setCardTilt(x: Float(tilt.x), y: Float(tilt.y))
        guard !isStill, window != nil else { return }
        setPace(.moving)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        render()
        CATransaction.commit()
    }

    override func didMoveToSuperview() {
        super.didMoveToSuperview()
        placeLight()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        updateRunning()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let scale = bounds.width / CGFloat(Simulation.cardWidth)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for stage in [stage, lightStage] {
            stage.bounds = CGRect(x: 0, y: 0, width: CGFloat(Simulation.cardWidth), height: bounds.height / max(scale, 0.01))
            stage.transform = CATransform3DMakeScale(scale, scale, 1)
        }
        stage.position = .zero
        updateLightPosition()
        let contentsScale = traitCollection.displayScale * scale
        let shapes: [CALayer] = [wire, fallingWire, tornEnds, wireShine, cap, capShine, ledGlow] + sparkTails + sparkHeads
        let gradients: [CAGradientLayer] = tints + glints + pools + halos + filaments + sparkGlows + sparkFlashes
        for drawnLayer in shapes + gradients.map({ $0 as CALayer }) { drawnLayer.contentsScale = contentsScale }
        render()
        CATransaction.commit()
    }

    /// Only touches on the bulbs, the wire, the box or the strip along the bulbs belong to the garland, the rest go to the
    /// card under it
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        guard !isStill, bounds.width > 0 else { return false }
        if let control = controlUnderneath, !control.isHidden, control.alpha > 0, control.window === window,
           control.bounds.contains(control.convert(point, from: self)) {
            return false
        }
        let unit = toCardUnits(point)
        return simulation.hitTest(x: unit.x, y: unit.y)
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        // A touch that took hold of the garland does not scroll or tap what lies under it, yet the menu opens on a long press
        !(other is UIPanGestureRecognizer || other is UITapGestureRecognizer)
    }

    @objc private func handlePress(_ recognizer: UILongPressGestureRecognizer) {
        let unit = toCardUnits(recognizer.location(in: self))
        setPace(.moving)
        switch recognizer.state {
        case .began:
            simulation.pointerDown(x: unit.x, y: unit.y)
        case .changed:
            simulation.pointerMove(x: unit.x, y: unit.y)
        case .ended:
            simulation.pointerUp()
        case .cancelled, .failed:
            simulation.pointerCancel()
        default:
            break
        }
    }

    // MARK: - Frame loop

    /// The garland stands still and lit with animations off, Reduce Motion or Low Power Mode, and moves again once they end.
    /// While the app is inactive or the card is paused it waits where it is.
    private func updateRunning() {
        isStill = !AppStorageHelper.animations || UIAccessibility.isReduceMotionEnabled || ProcessInfo.processInfo.isLowPowerModeEnabled
        if isStill {
            simulation.lightUp()
            setNeedsLayout()
        }
        let isActive = CardBackgroundAnimationEnvironment.shared.applicationActive
        if window != nil && !isStill && !isPaused && isActive {
            guard displayLink == nil else { return }
            // The first frame only starts the clock, as the link's timestamp can come before now
            lastTimestamp = 0
            pace = .moving
            displayLink = .makeWeak(owner: self, frameRateRange: Self.frameRate) { owner, link in owner.tick(link) }
            if motion.isDeviceMotionAvailable {
                motion.deviceMotionUpdateInterval = 1 / 60
                motion.startDeviceMotionUpdates()
            }
        } else {
            displayLink?.invalidate()
            displayLink = nil
            motion.stopDeviceMotionUpdates()
            simulation.pointerCancel()
        }
    }

    private func tick(_ link: CADisplayLink) {
        let now = link.timestamp
        let dt = lastTimestamp == 0 ? 0 : max(0, now - lastTimestamp)
        lastTimestamp = now
        // Off screen, as when the home list scrolls the card away, the garland waits without work
        guard let window, window.bounds.intersects(convert(bounds.insetBy(dx: 0, dy: -bounds.height), to: window)) else { return }

        readMotion(window: window)
        simulation.advance(Float(dt))
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        render()
        CATransaction.commit()
        if !simulation.isAtRest {
            setPace(.moving)
        } else if simulation.areLightsStatic {
            setPace(.still)
        } else {
            setPace(simulation.mode == .steady ? .steadyIdle : .idle)
        }
    }

    private enum Pace { case moving, idle, steadyIdle, still }

    private func setPace(_ newPace: Pace) {
        guard newPace != pace, let displayLink else { return }
        pace = newPace
        displayLink.preferredFrameRateRange = switch newPace {
        case .moving: Self.frameRate
        case .idle: Self.idleFrameRate
        case .steadyIdle: Self.steadyIdleFrameRate
        case .still: Self.stillFrameRate
        }
    }

    private func readMotion(window: UIWindow) {
        guard let sample = motion.deviceMotion else { return }
        let angle = screenAngle(window.windowScene?.interfaceOrientation ?? .portrait)
        let gravity = rotateToScreen(x: sample.gravity.x, y: -sample.gravity.y, angle: angle)
        simulation.setGravity(x: Float(gravity.x), y: Float(gravity.y), z: Float(sample.gravity.z))
        // Core Motion gives the acceleration with the sign opposite to the device's motion, in g
        let acceleration = rotateToScreen(x: -sample.userAcceleration.x * Self.standardGravity,
                                          y: sample.userAcceleration.y * Self.standardGravity, angle: angle)
        simulation.setAcceleration(x: Float(acceleration.x), y: Float(acceleration.y))
    }

    private func playFeedback(_ kind: Simulation.Feedback) {
        switch kind {
        case .toggle:
            Haptics.play(.selection)
        case .mode, .snap, .breakWire:
            Haptics.play(.drag)
        case .tear:
            Haptics.play(.lightTap)
        case .clink:
            let now = CACurrentMediaTime()
            guard now - lastClinkAt > Self.clinkInterval else { return }
            lastClinkAt = now
            Haptics.play(.lightTap)
        }
    }

    // MARK: - Layers

    private func buildLayers() {
        let atlas = UIImage.airBundle("NewYearGarlandSprites").cgImage
        func spriteLayer(_ sprite: Sprite, origin: CGPoint = .zero) -> CALayer {
            let layer = CALayer()
            layer.contents = atlas
            layer.contentsRect = sprite.contentsRect
            layer.frame = CGRect(origin: origin, size: sprite.size)
            return layer
        }
        func radialLayer(radii: CGSize, locations: [NSNumber]) -> CAGradientLayer {
            let layer = CAGradientLayer()
            layer.type = .radial
            layer.startPoint = CGPoint(x: 0.5, y: 0.5)
            layer.endPoint = CGPoint(x: 1, y: 1)
            layer.bounds = CGRect(x: 0, y: 0, width: radii.width * 2, height: radii.height * 2)
            layer.locations = locations
            return layer
        }
        let bulbOrigin = CGPoint(x: -Self.bulbAnchor.x, y: -Self.bulbAnchor.y)

        for _ in 0..<Simulation.bulbCount {
            let shadow = CALayer()
            shadow.bounds = .zero
            shadow.addSublayer(spriteLayer(Self.bulbShadowSprite,
                                           origin: CGPoint(x: -Self.bulbShadowAnchor.x, y: -Self.bulbShadowAnchor.y)))
            stage.addSublayer(shadow)
            bulbShadows.append(shadow)
        }

        boxShadow.bounds = .zero
        boxShadow.transform = CATransform3DScale(CATransform3DMakeRotation(CGFloat(Simulation.boxAngle), 0, 0, 1),
                                                 Self.bulbScale, Self.bulbScale, 1)
        let boxShadowSize = Self.boxShadowSprite.size
        boxShadow.addSublayer(spriteLayer(Self.boxShadowSprite, origin: CGPoint(x: -boxShadowSize.width / 2, y: -boxShadowSize.height / 2)))
        stage.addSublayer(boxShadow)

        for shape in [wire, fallingWire, tornEnds, wireShine] {
            shape.fillColor = nil
            shape.lineCap = .round
            shape.lineJoin = .round
            stage.addSublayer(shape)
        }
        for wireLayer in [wire, fallingWire] {
            wireLayer.strokeColor = Self.wireColor
            wireLayer.lineWidth = Self.wireWidth
        }
        tornEnds.strokeColor = Self.coreColor
        tornEnds.lineWidth = Self.coreWidth
        wireShine.strokeColor = Self.wireShineColor
        wireShine.lineWidth = Self.wireShineWidth
        wireShine.lineDashPattern = Self.wireShineDash

        // The sealed end of the wire at the card's right corner
        let capRect = CGRect(x: -Self.capSize.width / 2, y: -Self.capSize.height / 2, width: Self.capSize.width, height: Self.capSize.height)
        cap.path = UIBezierPath(roundedRect: capRect, cornerRadius: Self.capSize.height / 2).cgPath
        cap.fillColor = Self.wireColor
        stage.addSublayer(cap)
        capShine.path = CGPath(rect: CGRect(x: capRect.minX + Self.wireShineWidth, y: -Self.wireShineWidth / 2,
                                            width: Self.capSize.width - Self.wireShineWidth * 2, height: Self.wireShineWidth), transform: nil)
        capShine.fillColor = Self.wireShineColor
        stage.addSublayer(capShine)

        lens.layer.mask = spriteLayer(Self.bulbSprite)
        for _ in 0..<Simulation.bulbCount {
            let bulb = CALayer()
            bulb.bounds = .zero
            // The color sprites fade together over the lens of a held bulb
            let glass = CALayer()
            glass.bounds = .zero
            bulb.addSublayer(glass)
            glassGroups.append(glass)
            let makeSprites = { (y: CGFloat) in
                (0..<Simulation.paletteSize).map { color in
                    let sprite = Sprite(x: CGFloat(color) * Self.bulbSprite.width, y: y, width: Self.bulbSprite.width, height: Self.bulbSprite.height)
                    let layer = spriteLayer(sprite, origin: bulbOrigin)
                    layer.isHidden = true
                    glass.addSublayer(layer)
                    return layer
                }
            }
            offSprites.append(makeSprites(0))
            onSprites.append(makeSprites(Self.bulbOnY))
            // The socket is the same in every color and stays solid over the faded glass
            let socket = spriteLayer(Self.socketSprite, origin: bulbOrigin)
            socket.isHidden = true
            bulb.addSublayer(socket)
            sockets.append(socket)

            let tint = radialLayer(radii: Self.glassRadii, locations: Self.tintLocations)
            tint.position = CGPoint(x: 0, y: Self.glassCenterY)
            tint.isHidden = true
            bulb.addSublayer(tint)
            tints.append(tint)

            let glint = radialLayer(radii: CGSize(width: Self.glintRadius, height: Self.glintRadius), locations: [0, 1])
            glint.colors = [UIColor.white.cgColor, UIColor.white.withAlphaComponent(0).cgColor]
            glint.opacity = Self.glintAlpha
            bulb.addSublayer(glint)
            glints.append(glint)

            stage.addSublayer(bulb)
            bulbs.append(bulb)
        }

        boxContainer.bounds = .zero
        let boxSize = Self.boxSprite.size
        boxContainer.addSublayer(spriteLayer(Self.boxSprite, origin: CGPoint(x: -boxSize.width / 2, y: -boxSize.height / 2)))
        led.frame = CGRect(x: Self.ledCenter.x - Self.ledRadius, y: Self.ledCenter.y - Self.ledRadius,
                           width: Self.ledRadius * 2, height: Self.ledRadius * 2)
        led.cornerRadius = Self.ledRadius
        boxContainer.addSublayer(led)
        stage.addSublayer(boxContainer)

        // The light, added to what lies under it
        for _ in 0..<Simulation.bulbCount {
            let pool = radialLayer(radii: Self.poolRadii, locations: Self.poolLocations)
            pool.isHidden = true
            lightStage.addSublayer(pool)
            pools.append(pool)
            lightColors.append(SIMD3(-1, -1, -1))
        }
        for _ in 0..<Simulation.bulbCount {
            let halo = radialLayer(radii: CGSize(width: Self.haloRadius, height: Self.haloRadius), locations: Self.haloLocations)
            halo.isHidden = true
            lightStage.addSublayer(halo)
            halos.append(halo)
        }
        for _ in 0..<Simulation.bulbCount {
            let lightBulb = CALayer()
            lightBulb.bounds = .zero
            let filament = radialLayer(radii: CGSize(width: Self.filamentRadius, height: Self.filamentRadius), locations: Self.filamentLocations)
            filament.position = Self.filamentCenter
            filament.isHidden = true
            lightBulb.addSublayer(filament)
            lightStage.addSublayer(lightBulb)
            lightBulbs.append(lightBulb)
            filaments.append(filament)
        }
        ledContainer.bounds = .zero
        ledGlow.type = .radial
        ledGlow.startPoint = CGPoint(x: 0.5, y: 0.5)
        ledGlow.endPoint = CGPoint(x: 1, y: 1)
        ledGlow.frame = CGRect(x: Self.ledCenter.x - Self.ledGlowRadius, y: Self.ledCenter.y - Self.ledGlowRadius,
                               width: Self.ledGlowRadius * 2, height: Self.ledGlowRadius * 2)
        ledContainer.addSublayer(ledGlow)
        lightStage.addSublayer(ledContainer)

        for _ in 0..<Simulation.maxSparks {
            let glow = radialLayer(radii: CGSize(width: Self.sparkGlowRadius, height: Self.sparkGlowRadius), locations: [0, 1])
            glow.isHidden = true
            lightStage.addSublayer(glow)
            sparkGlows.append(glow)
        }
        for batch in 0..<Self.sparkBatches {
            let age = (Float(batch) + 0.5) / Float(Self.sparkBatches)
            let sparkColor = Self.sparkHotColor + (Self.sparkCoolColor - Self.sparkHotColor) * age
            sparkGlowColors.append([color(sparkColor, alpha: Self.sparkGlowAlpha), color(sparkColor, alpha: 0)])
            let tail = CAShapeLayer()
            tail.fillColor = nil
            tail.strokeColor = color(sparkColor, alpha: (1 - age) * Self.sparkTailAlpha)
            tail.lineWidth = Self.sparkTailWidth
            tail.lineCap = .round
            lightStage.addSublayer(tail)
            sparkTails.append(tail)
            let head = CAShapeLayer()
            head.fillColor = color(sparkColor, alpha: 1 - age)
            lightStage.addSublayer(head)
            sparkHeads.append(head)
        }
        for _ in 0..<Simulation.maxFlashes {
            let flash = radialLayer(radii: CGSize(width: 1, height: 1), locations: Self.flashLocations)
            flash.colors = [color(Self.sparkHotColor, alpha: 1), color(Self.sparkCoolColor, alpha: Self.flashCoolAlpha),
                            color(Self.sparkCoolColor, alpha: 0)]
            flash.isHidden = true
            lightStage.addSublayer(flash)
            sparkFlashes.append(flash)
        }
    }

    /// Keeps the light in `lightHost` while the garland hangs on the card, or in the garland itself without a host
    private func placeLight() {
        guard superview != nil else {
            lightStage.removeFromSuperlayer()
            lightHost?.layer.compositingFilter = nil
            return
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        (lightHost?.layer ?? layer).addSublayer(lightStage)
        lightStage.isHidden = isHidden
        CATransaction.commit()
        updateLightBlending()
    }

    /// The light's stage lies over the garland's own, as the light host shares the geometry of the garland's host
    private func updateLightPosition() {
        lightStage.position = lightStage.superlayer?.convert(CGPoint.zero, from: layer) ?? .zero
    }

    /// The light adds to the card, or tints a light card, where adding would only wash it out. The lights add up in their
    /// stage, and the light host adds them to the card under it.
    private func updateLightBlending() {
        let filter: Any? = isOnLightCard ? nil : "plusL"
        let lights: [CALayer] = pools + halos + filaments + [ledGlow] + sparkGlows + sparkTails + sparkHeads + sparkFlashes
        for light in lights { light.compositingFilter = filter }
        if let lightHost, lightStage.superlayer === lightHost.layer { lightHost.layer.compositingFilter = filter }
        // The colors carry the light card's strengths, so they are built again
        for b in lightColors.indices { lightColors[b] = SIMD3(-1, -1, -1) }
        setNeedsLayout()
    }

    private func render() {
        let x = simulation.x
        let y = simulation.y
        let ropeCount = simulation.ropeCount
        let intensity = simulation.intensity
        let shimmer = simulation.shimmer
        let weights = simulation.colorWeights
        let tilt = isStill ? CGPoint.zero : cardTilt
        // The glint stays where the light is while the card turns under it
        let glintCenter = CGPoint(x: Self.glintCenter.x - tilt.x * Self.glintTilt, y: Self.glintCenter.y - tilt.y * Self.glintTilt)
        let lift = simulation.lift
        let lensTarget = lift.indices.max { lift[$0] < lift[$1] }.flatMap { lift[$0] > Self.minLift ? $0 : nil } ?? -1
        if lensTarget != lensBulb { switchLens(to: lensTarget) }

        let opacity = simulation.opacity
        for b in 0..<Simulation.bulbCount {
            let socket = simulation.attach[b]
            let k = ropeCount + b
            // A bulb fades out as its part of a torn wire falls, and is gone after it
            let bulbOpacity = opacity[k]
            for bulbLayer in [bulbShadows[b], bulbs[b], lightBulbs[b]] { bulbLayer.isHidden = bulbOpacity == 0 }
            guard bulbOpacity > 0 else { continue }
            bulbs[b].opacity = bulbOpacity
            lightBulbs[b].opacity = bulbOpacity
            let socketPoint = CGPoint(x: CGFloat(x[socket]), y: CGFloat(y[socket]))
            let glassPoint = CGPoint(x: CGFloat(x[k]), y: CGFloat(y[k]))
            let lifted = CGFloat(lift[b])
            let grow = 1 + lifted * (Self.liftScale - 1)
            let flex = (x: CGFloat(simulation.flexX[b]), y: CGFloat(simulation.flexY[b]))

            let shadowShift = 1 + lifted * Self.liftShadowShift
            let shadowOffset = CGPoint(x: Self.bulbShadowOffset.x * shadowShift, y: Self.bulbShadowOffset.y * shadowShift)
            let shadow = bulbPose(socket: socketPoint, glass: glassPoint, tilt: tilt, depth: Self.shadowTilt, offset: shadowOffset, lift: lifted)
            bulbShadows[b].position = shadow.socket
            bulbShadows[b].transform = bulbTransform(angle: shadow.angle, scale: (1 + lifted * Self.liftShadowScale) * Self.bulbScale,
                                                     grow: grow, flex: flex)
            bulbShadows[b].opacity = (1 - Float(lifted) * Self.liftShadowAlpha) * bulbOpacity

            let pose = bulbPose(socket: socketPoint, glass: glassPoint, tilt: tilt, depth: Self.parallax, offset: .zero, lift: lifted)
            let scale = perspectiveScale(depth: Self.glassDepth, at: pose.glass, tilt: tilt) * Self.bulbScale
            let transform = bulbTransform(angle: pose.angle, scale: scale, grow: grow, flex: flex)
            bulbs[b].position = pose.socket
            bulbs[b].transform = transform
            lightBulbs[b].position = pose.socket
            lightBulbs[b].transform = transform
            glints[b].position = glintCenter
            let glassAlpha = lens.hasSnapshot ? 1 - Float(lifted) * (1 - Self.lensGlassAlpha) : 1
            glassGroups[b].opacity = glassAlpha
            sockets[b].isHidden = glassAlpha >= 1
            if b == lensBulb {
                renderLens(socket: pose.socket, angle: pose.angle, scale: scale, grow: grow, flex: flex, opacity: Float(lifted))
            }

            let level = intensity[b]
            let isLit = level >= Self.minIntensity
            var light = SIMD3<Float>(0, 0, 0)
            var sum: Float = 0
            for c in 0..<Simulation.paletteSize {
                let weight = weights[b * Simulation.paletteSize + c]
                let isShown = weight >= Self.minWeight
                offSprites[b][c].isHidden = !isShown
                onSprites[b][c].isHidden = !isShown || !isLit
                guard isShown else { continue }
                // Each next sprite covers the sum so far in its share of it, which blends the sprites by their weights
                sum += weight
                offSprites[b][c].opacity = weight / sum
                // Bright moments push the level above 1
                onSprites[b][c].opacity = min(1, level * weight / sum)
                light += Simulation.lightColors[c] * weight
            }

            let glow = min(1, level * shimmer[b])
            let isGlowing = glow >= Self.minIntensity
            for lightLayer in [tints[b], pools[b], halos[b], filaments[b]] { lightLayer.isHidden = !isGlowing }
            guard isGlowing else { continue }
            updateLightColors(b, light: light)
            tints[b].opacity = glow * glassAlpha
            filaments[b].opacity = lens.hasSnapshot ? glow * (1 - Self.lensFilamentFade * Float(lifted)) : glow
            pools[b].position = CGPoint(x: glassPoint.x + Self.poolOffset.x, y: glassPoint.y + Self.poolOffset.y)
            pools[b].opacity = glow
            halos[b].position = CGPoint(x: pose.socket.x - Self.glassCenterY * scale * sin(pose.angle),
                                        y: pose.socket.y + Self.glassCenterY * scale * cos(pose.angle))
            let haloScale = scale * grow
            halos[b].transform = CATransform3DMakeScale(haloScale, haloScale, 1)
            halos[b].opacity = glow
        }

        let wireShift = CGPoint(x: tilt.x * Self.wireDepth * Self.parallax, y: tilt.y * Self.wireDepth * Self.parallax)
        let boxPoint = CGPoint(x: CGFloat(Simulation.boxX) + tilt.x * Self.boxDepth * Self.parallax,
                               y: CGFloat(Simulation.boxY) + tilt.y * Self.boxDepth * Self.parallax)
        func ropePoint(_ i: Int) -> CGPoint {
            CGPoint(x: CGFloat(x[i]) + wireShift.x, y: CGFloat(y[i]) + wireShift.y)
        }
        renderSparks(shift: wireShift)
        func midPoint(_ i: Int) -> CGPoint {
            let point = ropePoint(i)
            let next = ropePoint(i + 1)
            return CGPoint(x: (point.x + next.x) / 2, y: (point.y + next.y) / 2)
        }
        // Curves through the midpoints between rope nodes, with the nodes as control points, from the box or from the
        // torn end of a part of the wire
        func trace(_ path: CGMutablePath, from start: Int, to end: Int) {
            if start == 0 {
                path.move(to: boxPoint)
                path.addLine(to: ropePoint(0))
            } else {
                path.move(to: ropePoint(start))
                if end > start { path.addLine(to: midPoint(start)) }
            }
            for i in stride(from: start + 1, to: end, by: 1) { path.addQuadCurve(to: midPoint(i), control: ropePoint(i)) }
            path.addLine(to: ropePoint(end))
        }
        // A torn wire is drawn part by part, and a part that nothing holds fades out as it falls
        let isLinkBroken = simulation.isLinkBroken
        let path = CGMutablePath()
        let fallingPath = CGMutablePath()
        var fallingOpacity: Float = 0
        var start = 0
        while start < ropeCount {
            var end = start
            while end < ropeCount - 1 && !isLinkBroken[end] { end += 1 }
            let partOpacity = opacity[start]
            if partOpacity >= 1 {
                trace(path, from: start, to: end)
            } else if partOpacity > 0 {
                trace(fallingPath, from: start, to: end)
                fallingOpacity = max(fallingOpacity, partOpacity)
            }
            start = end + 1
        }
        wire.path = path
        wireShine.path = path
        wireShine.position = Self.wireShineOffset
        fallingWire.path = fallingPath.isEmpty ? nil : fallingPath
        fallingWire.opacity = fallingOpacity
        tornEnds.path = simulation.isBroken ? tornEndsPath(point: ropePoint) : nil
        let end = ropePoint(ropeCount - 1)

        let beforeEnd = ropePoint(ropeCount - 2)
        let capRotation = CATransform3DMakeRotation(atan2(end.y - beforeEnd.y, end.x - beforeEnd.x), 0, 0, 1)
        cap.position = end
        cap.transform = capRotation
        capShine.position = CGPoint(x: end.x + Self.wireShineOffset.x, y: end.y + Self.wireShineOffset.y)
        capShine.transform = capRotation

        boxShadow.position = CGPoint(x: CGFloat(Simulation.boxX) + Self.boxShadowOffset.x + tilt.x * Self.boxDepth * Self.shadowTilt,
                                     y: CGFloat(Simulation.boxY) + Self.boxShadowOffset.y + tilt.y * Self.boxDepth * Self.shadowTilt)
        let boxScale = (1 - CGFloat(simulation.boxPress) * Self.boxPressScale) * perspectiveScale(depth: Self.boxDepth, at: boxPoint, tilt: tilt)
            * Self.bulbScale
        let boxTransform = CATransform3DScale(CATransform3DMakeRotation(CGFloat(Simulation.boxAngle), 0, 0, 1), boxScale, boxScale, 1)
        for container in [boxContainer, ledContainer] {
            container.position = boxPoint
            container.transform = boxTransform
        }
        let ledLevel = simulation.ledLevel
        ledGlow.colors = [color(simulation.ledColor, alpha: ledLevel * 0.7), color(simulation.ledColor, alpha: 0)]
        led.backgroundColor = color(simulation.ledColor, alpha: 0.4 + ledLevel * 0.6)
    }

    /// Copper strands sticking out of the torn ends of the hanging parts of the wire, along them
    private func tornEndsPath(point: (Int) -> CGPoint) -> CGPath {
        let ropeCount = simulation.ropeCount
        let isLinkBroken = simulation.isLinkBroken
        let opacity = simulation.opacity
        let path = CGMutablePath()
        for link in simulation.brokenLinks {
            // Each end points away from the node before it, if the link to that node holds
            for (end, inner) in [(link, link - 1), (link + 1, link + 2)] {
                guard inner >= 0, inner < ropeCount, !isLinkBroken[min(end, inner)], opacity[end] >= 1 else { continue }
                let endPoint = point(end)
                let innerPoint = point(inner)
                let dx = endPoint.x - innerPoint.x
                let dy = endPoint.y - innerPoint.y
                let length = max(hypot(dx, dy), 0.001)
                path.move(to: endPoint)
                path.addLine(to: CGPoint(x: endPoint.x + dx / length * Self.coreLength, y: endPoint.y + dy / length * Self.coreLength))
            }
        }
        return path
    }

    /// Draws the sparks, their heads and tails in batches by age, and the flashes where they burst out, and clears them
    /// once they are gone
    private func renderSparks(shift: CGPoint) {
        let sparkCount = simulation.sparkCount
        let flashCount = simulation.flashCount
        guard sparkCount > 0 || flashCount > 0 || isShowingSparks else { return }
        isShowingSparks = sparkCount > 0 || flashCount > 0

        let batches = Self.sparkBatches
        let tails = (0..<batches).map { _ in CGMutablePath() }
        let heads = (0..<batches).map { _ in CGMutablePath() }
        let sparkX = simulation.sparkX, sparkY = simulation.sparkY
        let sparkVX = simulation.sparkVX, sparkVY = simulation.sparkVY
        let sparkAge = simulation.sparkAge, sparkLife = simulation.sparkLife
        let radius = Self.sparkHeadRadius
        for i in 0..<sparkCount {
            let batch = min(batches - 1, Int(sparkAge[i] / sparkLife[i] * Float(batches)))
            let head = CGPoint(x: CGFloat(sparkX[i]) + shift.x, y: CGFloat(sparkY[i]) + shift.y)
            tails[batch].move(to: head)
            tails[batch].addLine(to: CGPoint(x: head.x - CGFloat(sparkVX[i]) * Self.sparkTailTime,
                                             y: head.y - CGFloat(sparkVY[i]) * Self.sparkTailTime))
            heads[batch].addEllipse(in: CGRect(x: head.x - radius, y: head.y - radius, width: radius * 2, height: radius * 2))
            let glow = sparkGlows[i]
            if sparkGlowBatches[i] != batch {
                if sparkGlowBatches[i] < 0 { glow.isHidden = false }
                glow.colors = sparkGlowColors[batch]
                sparkGlowBatches[i] = batch
            }
            glow.position = head
            glow.opacity = 1 - sparkAge[i] / sparkLife[i]
        }
        for i in sparkCount..<Simulation.maxSparks where sparkGlowBatches[i] >= 0 {
            sparkGlows[i].isHidden = true
            sparkGlowBatches[i] = -1
        }
        for batch in 0..<batches {
            sparkTails[batch].path = tails[batch].isEmpty ? nil : tails[batch]
            sparkHeads[batch].path = heads[batch].isEmpty ? nil : heads[batch]
        }

        for f in sparkFlashes.indices {
            let flash = sparkFlashes[f]
            guard f < flashCount else {
                flash.isHidden = true
                continue
            }
            let flashRadius = CGFloat(simulation.flashRadius[f])
            flash.isHidden = false
            flash.bounds = CGRect(x: 0, y: 0, width: flashRadius * 2, height: flashRadius * 2)
            flash.position = CGPoint(x: CGFloat(simulation.flashX[f]) + shift.x, y: CGFloat(simulation.flashY[f]) + shift.y)
            flash.opacity = simulation.flashAlpha[f] * (1 - simulation.flashAge[f] / simulation.flashTime[f])
        }
    }

    /// The tint, the pool, the halo and the filament keep their colors while the bulb's color stays, and change
    /// brightness by opacity
    private func updateLightColors(_ b: Int, light: SIMD3<Float>) {
        let difference = light - lightColors[b]
        guard max(abs(difference.x), abs(difference.y), abs(difference.z)) > Self.lightColorTolerance else { return }
        lightColors[b] = light
        let white = SIMD3<Float>(1, 1, 1)
        let haloAlpha = Self.haloAlpha * (isOnLightCard ? Self.lightCardHalo : 1)
        let haloWhite = paletteShare(b, Self.haloWhites)
        let poolStrength: Float = isOnLightCard ? Self.lightCardPool : 1
        let filamentStrength = paletteShare(b, Self.filamentStrengths)
        let tintStrength = paletteShare(b, Self.glassTints)
        halos[b].colors = Self.haloShares.indices.map { i in
            color(light + (white - light) * Self.haloWhiteness[i] * haloWhite, alpha: Self.haloShares[i] * haloAlpha)
        }
        pools[b].colors = Self.poolShares.map { color(light, alpha: $0 * poolStrength) }
        filaments[b].colors = Self.filamentShares.indices.map { i in
            color(light + (white - light) * Self.filamentWhiteness[i], alpha: Self.filamentShares[i] * filamentStrength)
        }
        tints[b].colors = Self.tintShares.map { color(light, alpha: $0 * tintStrength) }
    }

    // MARK: - Helpers

    /// A bulb's socket and glass middle over the card: each shifts towards the side of the card that moves away, by its
    /// height times `depth`, so the bulb leans that way. A held bulb rises higher.
    private func bulbPose(socket: CGPoint, glass: CGPoint, tilt: CGPoint, depth: CGFloat, offset: CGPoint, lift: CGFloat)
        -> (socket: CGPoint, glass: CGPoint, angle: CGFloat) {
        let socketShift = (Self.socketDepth + lift * Self.liftSocketDepth) * depth
        let glassShift = (Self.glassDepth + lift * Self.liftGlassDepth) * depth
        let drawnSocket = CGPoint(x: socket.x + offset.x + tilt.x * socketShift, y: socket.y + offset.y + tilt.y * socketShift)
        let drawnGlass = CGPoint(x: glass.x + offset.x + tilt.x * glassShift, y: glass.y + offset.y + tilt.y * glassShift)
        return (drawnSocket, drawnGlass, atan2(drawnSocket.x - drawnGlass.x, drawnGlass.y - drawnSocket.y))
    }

    /// A part over the side of the card that moves away looks a little smaller, and over the side that comes closer larger
    private func perspectiveScale(depth: CGFloat, at point: CGPoint, tilt: CGPoint) -> CGFloat {
        let nx = 2 * point.x / CGFloat(Simulation.cardWidth) - 1
        let ny = 2 * point.y / Self.cardHeight - 1
        return 1 - depth * Self.perspective * (tilt.x * nx + tilt.y * ny)
    }

    /// A bulb turned by `angle` and scaled by `scale` around its socket, grown by `grow` around the middle of its glass
    /// and stretched by `flex`, an amount times (cos 2θ, sin 2θ) of the motion's angle θ on the card, keeping its area
    private func bulbTransform(angle: CGFloat, scale: CGFloat, grow: CGFloat, flex: (x: CGFloat, y: CGFloat)) -> CATransform3D {
        var transform = CATransform3DScale(CATransform3DMakeRotation(angle, 0, 0, 1), scale, scale, 1)
        transform = CATransform3DTranslate(transform, 0, Self.glassCenterY, 0)
        transform = CATransform3DScale(transform, grow, grow, 1)
        let amount = hypot(flex.x, flex.y)
        if amount > 0 {
            let theta = atan2(flex.y, flex.x) / 2 - angle
            transform = CATransform3DRotate(transform, theta, 0, 0, 1)
            transform = CATransform3DScale(transform, 1 + amount, 1 / (1 + amount), 1)
            transform = CATransform3DRotate(transform, -theta, 0, 0, 1)
        }
        return CATransform3DTranslate(transform, 0, -Self.glassCenterY, 0)
    }

    /// Moves the lens to the bulb lifted the most, and takes the card's background when a bulb starts rising
    private func switchLens(to b: Int) {
        let wasLifted = lensBulb >= 0
        lensBulb = b
        guard b >= 0 else {
            lens.layer.isHidden = true
            return
        }
        bulbs[b].insertSublayer(lens.layer, at: 0)
        guard !wasLifted, let source = refractionSource else { return }
        // The garland stays out of the card it shows; the change never reaches the screen
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let wasHidden = layer.isHidden
        layer.isHidden = true
        lightStage.isHidden = true
        lens.capture(source, origin: source.convert(CGPoint.zero, from: self))
        layer.isHidden = wasHidden
        lightStage.isHidden = wasHidden
        CATransaction.commit()
    }

    /// Points the lens at the card under the held bulb: bulb units to garland view points, as the bulb's transform does
    private func renderLens(socket: CGPoint, angle: CGFloat, scale: CGFloat, grow: CGFloat, flex: (x: CGFloat, y: CGFloat),
                            opacity: Float) {
        lens.layer.isHidden = false
        lens.layer.opacity = opacity
        let unitScale = bounds.width / CGFloat(Simulation.cardWidth)
        let amount = hypot(flex.x, flex.y)
        let theta = atan2(flex.y, flex.x) / 2 - angle
        let along = 1 + amount, across = 1 / (1 + amount)
        let stretchCos = cos(theta), stretchSin = sin(theta)
        let f11 = along * stretchCos * stretchCos + across * stretchSin * stretchSin
        let f12 = (along - across) * stretchCos * stretchSin
        let f22 = along * stretchSin * stretchSin + across * stretchCos * stretchCos
        let turnCos = cos(angle), turnSin = sin(angle)
        let k = scale * grow * unitScale
        let axes = CGAffineTransform(a: k * (turnCos * f11 - turnSin * f12), b: k * (turnSin * f11 + turnCos * f12),
                                     c: k * (turnCos * f12 - turnSin * f22), d: k * (turnSin * f12 + turnCos * f22),
                                     tx: 0, ty: 0)
        let center = CGPoint(x: (socket.x - Self.glassCenterY * scale * turnSin) * unitScale,
                             y: (socket.y + Self.glassCenterY * scale * turnCos) * unitScale)
        lens.render(center: center, axes: axes)
    }

    /// A bulb's share of a light, mixed from `shares` by its palette colors
    private func paletteShare(_ b: Int, _ shares: [Float]) -> Float {
        var share: Float = 0
        for c in 0..<Simulation.paletteSize { share += shares[c] * simulation.colorWeights[b * Simulation.paletteSize + c] }
        return share
    }

    private func toCardUnits(_ point: CGPoint) -> (x: Float, y: Float) {
        let scale = CGFloat(Simulation.cardWidth) / max(bounds.width, 1)
        return (Float(point.x * scale), Float(point.y * scale))
    }

    private func color(_ rgb: SIMD3<Float>, alpha: Float) -> CGColor {
        CGColor(srgbRed: CGFloat(rgb.x), green: CGFloat(rgb.y), blue: CGFloat(rgb.z), alpha: CGFloat(alpha))
    }

    private func screenAngle(_ orientation: UIInterfaceOrientation) -> Double {
        switch orientation {
        case .landscapeRight: .pi / 2
        case .portraitUpsideDown: .pi
        case .landscapeLeft: -.pi / 2
        default: 0
        }
    }

    private func rotateToScreen(x: Double, y: Double, angle: Double) -> (x: Double, y: Double) {
        (x * cos(angle) + y * sin(angle), -x * sin(angle) + y * cos(angle))
    }
}
