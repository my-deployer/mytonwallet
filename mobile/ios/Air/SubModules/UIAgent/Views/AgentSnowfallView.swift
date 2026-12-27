import Combine
import CoreMotion
import UIKit
import UIComponents
import WalletContext
import WalletCore

/// The phrases with which the user brings snow to a chat and takes it away, each in any of the app's languages
enum AgentSnowPhrase {
    case start
    case stop

    /// The phrase `text` is, in any case, with or without accents and with any spacing, punctuation or emoji around
    /// its words
    init?(_ text: String) {
        let letters = Self.letters(of: text)
        if Self.startPhrases.contains(letters) {
            self = .start
        } else if Self.stopPhrases.contains(letters) {
            self = .stop
        } else {
            return nil
        }
    }

    var text: String {
        switch self {
        case .start: lang("$agent_snow_start")
        case .stop: lang("$agent_snow_stop")
        }
    }

    private static let startPhrases = makeLettersInEveryLanguage(of: .start)
    private static let stopPhrases = makeLettersInEveryLanguage(of: .stop)

    private static func makeLettersInEveryLanguage(of phrase: AgentSnowPhrase) -> Set<String> {
        Set(Language.supportedLanguages.map { language in
            letters(of: withMessageLanguage(language.langCode) { phrase.text })
        })
    }

    /// The letters of `text` alone, in lower case and without accents or vowel marks, so that "Que nieve" and
    /// "¡Qué  NIEVE!" are the same and so are phrases of the languages that write their words together, with spaces or
    /// without. A letter typed in more than one way is taken in one of them.
    private static func letters(of text: String) -> String {
        let folded = text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
        var scalars = String.UnicodeScalarView()
        for scalar in folded.unicodeScalars where scalar.properties.generalCategory != .nonspacingMark {
            scalars.append(sameLetters[scalar] ?? scalar)
        }
        return String(String(scalars).filter(\.isLetter))
    }

    /// Letters and the ones typed in their place: Turkish "ı" as "i", as capitals and keyboards without it write it, and
    /// the forms of alef, kaf and yeh that Arabic and Persian keyboards differ in
    private static let sameLetters: [Unicode.Scalar: Unicode.Scalar] = [
        "ı": "i",
        "أ": "ا",
        "إ": "ا",
        "آ": "ا",
        "ٱ": "ا",
        "ك": "ک",
        "ي": "ی",
        "ى": "ی",
    ]
}

/// Whether a chat's snow falls, from its timeline. The user's "let it snow" brings the snow and "stop the snow" takes
/// it away, each once the Agent starts on the message: as it begins to think it over, or, in a chat that opens, as its
/// answer shows.
struct AgentSnowState {
    private(set) var isFalling = false
    /// The phrase of the user's latest message, while the Agent hasn't started on it
    private(set) var pendingPhrase: AgentSnowPhrase?
    /// The Agent is still at work on the phrase that took effect last, so the snow it brought began just now
    private(set) var isTakingEffect = false
    /// When the user sent the phrases that began and stopped the chat's snow, in turn from a beginning, so the snow
    /// falls while there is an odd number of them
    private(set) var changeDates: [Date] = []
    /// The timeline has messages of the user or the Agent, which tell whether the snow falls
    private(set) var hasMessages = false
    private var pendingPhraseDate: Date?

    init() {}

    /// The state of the chat whose loaded messages are `timeline`. `earlierChangeDates` are the saved `changeDates` of
    /// the chat, for a chat that may have messages older than `timeline`: those older than its first message tell
    /// whether the snow falls as it begins.
    init(of timeline: [AgentTimelineItem], earlierChangeDates: [Date]) {
        let firstMessageDate = timeline.lazy.compactMap { item -> Date? in
            guard case .message(let message) = item,
                  message.role == .user || Self.isAgentAnswer(message) else { return nil }
            return message.timestamp
        }.first
        guard let firstMessageDate else { return }
        hasMessages = true
        changeDates = earlierChangeDates.filter { $0 < firstMessageDate }
        isFalling = !changeDates.count.isMultiple(of: 2)
        for item in timeline {
            switch item {
            case .message(let message) where message.role == .user:
                // A phrase the Agent never started on, as when it was stopped first, is gone with the next message
                pendingPhrase = AgentSnowPhrase(message.text)
                pendingPhraseDate = message.timestamp
            case .message(let message) where Self.isAgentAnswer(message):
                takeEffect(isAgentAtWork: message.isStreaming)
            case .typingIndicator:
                takeEffect(isAgentAtWork: true)
            case .message:
                break
            }
        }
    }

    private static func isAgentAnswer(_ message: AgentMessage) -> Bool {
        message.role == .assistant && message.author == .agent && message.systemStyle == nil
    }

    private mutating func takeEffect(isAgentAtWork: Bool) {
        guard let pendingPhrase else { return }
        let willFall = pendingPhrase == .start
        if willFall != isFalling, let pendingPhraseDate {
            changeDates.append(pendingPhraseDate)
        }
        isFalling = willFall
        isTakingEffect = isAgentAtWork
        self.pendingPhrase = nil
    }
}

/// When the user sent the phrases that began and stopped the snow of each chat, so that a chat's snow goes on once
/// they are older than the messages the chat loads
@MainActor
final class AgentSnowRequests {
    static let shared = AgentSnowRequests(userDefaults: .standard)

    private static let storageKey = "agent-snow-requests"
    /// Chats beyond this many, those whose snow changed longest ago first, are forgotten
    private static let limit = 100

    private let userDefaults: UserDefaults
    private var changeDatesByThreadId: [String: [Date]]

    init(userDefaults: UserDefaults) {
        self.userDefaults = userDefaults
        changeDatesByThreadId = userDefaults.dictionary(forKey: Self.storageKey) as? [String: [Date]] ?? [:]
    }

    func getChangeDates(threadId: String) -> [Date] {
        changeDatesByThreadId[threadId] ?? []
    }

    func setChangeDates(_ dates: [Date], threadId: String) {
        guard getChangeDates(threadId: threadId) != dates else { return }
        changeDatesByThreadId[threadId] = dates.isEmpty ? nil : dates
        if changeDatesByThreadId.count > Self.limit, let oldest = changeDatesByThreadId.min(by: {
            ($0.value.last ?? .distantPast) < ($1.value.last ?? .distantPast)
        }) {
            changeDatesByThreadId[oldest.key] = nil
        }
        userDefaults.set(changeDatesByThreadId, forKey: Self.storageKey)
    }

    func removeAll() {
        changeDatesByThreadId = [:]
        userDefaults.removeObject(forKey: Self.storageKey)
    }
}

/// Snow falling behind the messages of a chat the user asked to "let it snow".
///
/// The snow the user's phrase brings begins at the top: a few flakes come in first, more follow, and once the slowest
/// has fallen across the screen the snow falls as it does from then on. The snow of a chat that opens is already falling.
/// When the snow stops, no more flakes come in, those in sight fall out at the bottom, and the slow few still on the
/// screen after `fallOutDuration` fade away over `lastFlakesFadeDuration`.
/// The flakes also show over the backdrops of the chat's header and composer, through `headerView` and `footerView`, so
/// they come in at the very top of the screen and fall out at its very bottom.
///
/// Each flake is a layer whose fall, sway, wandering and turns are Core Animation animations, so they run on the render
/// server and keep going smoothly while a streaming answer keeps the main thread busy. Tilting the phone makes the snow
/// drift toward its lower side: the main thread then only changes each flake's sideways speed, 15 times a second at
/// most and not at all while the phone is held still.
final class AgentSnowfallView: UIView {

    static var isAvailable: Bool {
        !AppStorageHelper.isSeasonalThemingDisabled && ConfigStore.shared.config?.seasonalTheme == .newYear
    }

    static var canFall: Bool {
        AppStorageHelper.animations && !UIAccessibility.isReduceMotionEnabled && !ProcessInfo.processInfo.isLowPowerModeEnabled
    }

    /// Calls `onChange` each time `canFall` changes, as the app's animations, Reduce Motion or Low Power Mode turn on or
    /// off, until the returned subscription goes
    static func observeCanFall(_ onChange: @escaping @MainActor () -> Void) -> AnyCancellable {
        let environment = CardBackgroundAnimationEnvironment.shared
        return Publishers.CombineLatest3(environment.$animationsEnabled, environment.$lowPowerMode, environment.$reduceMotion)
            .receive(on: DispatchQueue.main)
            .map { _ in MainActor.assumeIsolated { canFall } }
            .removeDuplicates()
            .dropFirst()
            .sink { _ in MainActor.assumeIsolated { onChange() } }
    }

    private enum FlakeStyle {
        /// A soft dot swaying from side to side
        case swaying
        /// A soft dot circling as it falls, as if caught in an eddy
        case spiraling
        /// A crystal turning flat to the screen
        case spinning
        /// A crystal turning over in the air, so it narrows and widens again
        case tumbling

        var isCrystal: Bool { self == .spinning || self == .tumbling }
    }

    private struct Flake {
        /// 0 is the farthest flake, the smallest, faintest and slowest; 1 the nearest
        let depth: CGFloat
        let style: FlakeStyle
        let shape: CrystalShape
        let x: CGFloat
        let fallPhase: Double
        let swayPhase: Double
        let swayHalfPeriod: Double
        let driftPhase: Double
        let driftHalfPeriod: Double
        let spinDuration: Double
        let tumbleDuration: Double
        /// The points of the flake's own loop of wandering, from -1 to 1 across and along its fall, so that it hurries,
        /// lingers and veers on its way down as if in eddies of air, unlike the flakes around it
        let wanderPoints: [CGPoint]
        let wanderDuration: Double
        let wanderPhase: Double
        /// A random value from 0 to 1. A flake that would first come in within `thickeningDuration` waits one more fall
        /// when this value is at least its share of that time.
        let entryChance: Double

        var isCrystal: Bool { style.isCrystal }
    }

    private enum CrystalShape: CaseIterable {
        /// Six arms, each with two pairs of twigs
        case dendrite
        /// A hexagon in the middle with six short spokes
        case plate
        /// Six arms feathered with three pairs of short twigs
        case fern
        /// Six forked arms with six short ones between them
        case star
    }

    /// A flake's layers and the line they travel across the screen, which the tilt of the phone speeds up or turns. Its
    /// times are in the snow's time.
    private struct Track {
        let flake: Flake
        /// The flake behind the messages
        let layer: CALayer
        /// The same flake over each backdrop, in step with `layer`
        let copies: [CALayer]
        /// The fall the flake is on, from above the top to below the bottom, with its begin time in the snow's time: over
        /// and over, or once as the snow stops
        var fall: CABasicAnimation
        let fallSpeed: CGFloat
        /// How far above the top the flake's fall begins and below the bottom it ends
        let fallMargin: CGFloat
        /// The flake wraps around past either edge, between `minX` and `minX + span`
        let minX: CGFloat
        private(set) var span: CGFloat
        private var x: CGFloat
        private var time: CFTimeInterval = 0
        private var velocity: CGFloat = 0

        init(
            flake: Flake,
            layer: CALayer,
            copies: [CALayer],
            fall: CABasicAnimation,
            fallSpeed: CGFloat,
            fallMargin: CGFloat,
            minX: CGFloat,
            span: CGFloat,
            x: CGFloat
        ) {
            self.flake = flake
            self.layer = layer
            self.copies = copies
            self.fall = fall
            self.fallSpeed = fallSpeed
            self.fallMargin = fallMargin
            self.minX = minX
            self.span = span
            self.x = x
            for layer in layers {
                layer.position.x = x
            }
        }

        var layers: [CALayer] { [layer] + copies }

        func isInSight(within height: CGFloat) -> Bool {
            guard let place = layer.presentation()?.position.y else { return false }
            let halfSize = layer.bounds.height / 2
            return place + halfSize > 0 && place - halfSize < height
        }

        /// The flake's fall from where it is at `time`, in the snow's time, on out below the bottom, with none after
        /// it, or `nil` while it waits above the top for its first
        func lastFall(at time: CFTimeInterval) -> CABasicAnimation? {
            let fallen = time - fall.beginTime + fall.timeOffset
            guard fallen >= 0 else { return nil }
            let lastFall = CABasicAnimation(keyPath: "position.y")
            lastFall.isAdditive = true
            lastFall.fromValue = fall.fromValue
            lastFall.toValue = fall.toValue
            lastFall.duration = fall.duration
            // As the fall the flake is on, so it goes on from where it is, and then stays below the bottom
            lastFall.beginTime = time - fallen.truncatingRemainder(dividingBy: fall.duration)
            lastFall.fillMode = .forwards
            lastFall.isRemovedOnCompletion = false
            lastFall.preferredFrameRateRange = AgentSnowfallView.frameRate
            return lastFall
        }

        private func x(at time: CFTimeInterval) -> CGFloat {
            let travelled = x - minX + velocity * CGFloat(time - self.time)
            return minX + travelled - span * (travelled / span).rounded(.down)
        }

        /// Keeps the flake at the same share of its way across as the snow takes the new `width`
        mutating func resize(toWidth width: CGFloat, at time: CFTimeInterval) {
            let share = (x(at: time) - minX) / span
            span = width - 2 * minX
            x = minX + share * span
            self.time = time
            setVelocity(velocity, at: time)
        }

        /// Keeps the flake where it is and as fast as the snow takes the new `height`, so it falls on to the new bottom. A
        /// flake that waits above the top comes in when it would.
        mutating func resize(toHeight height: CGFloat, at time: CFTimeInterval) {
            let distance = height + 2 * fallMargin
            guard (fall.toValue as? CGFloat) != distance, let resized = fall.copy() as? CABasicAnimation else { return }
            resized.toValue = distance
            resized.duration = distance / fallSpeed
            let fallen = time - fall.beginTime + fall.timeOffset
            // A falling flake goes on from where it is in the fall it is on. The last fall of the snow that stops, and
            // the fall a flake waits above the top for, keep their begin times.
            if fall.repeatCount > 0, fallen >= 0 {
                let fallenThisTime = fallen.truncatingRemainder(dividingBy: fall.duration)
                resized.timeOffset = 0
                // Below the bottom of a shorter screen, the flake waits above the top until its fall would have ended
                resized.beginTime = fallenThisTime < resized.duration
                    ? time - fallenThisTime
                    : time - fallenThisTime + fall.duration
            }
            fall = resized
            for layer in layers {
                layer.add(resized, forKey: "fall")
            }
        }

        /// Carries the flake on from where it is now at `velocity` points a second, rightward when positive
        mutating func setVelocity(_ velocity: CGFloat, at time: CFTimeInterval) {
            x = x(at: time)
            self.time = time
            self.velocity = velocity
            guard velocity != 0 else {
                for layer in layers {
                    layer.removeAnimation(forKey: "wind")
                    layer.position.x = x
                }
                return
            }
            // Additive, as the sway and drift are, so the order the layer holds its animations in doesn't matter
            let isRightward = velocity > 0
            let speed = abs(velocity)
            let wind = CABasicAnimation(keyPath: "position.x")
            wind.isAdditive = true
            wind.fromValue = isRightward ? 0 : span
            wind.toValue = isRightward ? span : 0
            wind.duration = span / speed
            wind.repeatCount = .infinity
            wind.beginTime = time
            wind.timeOffset = (isRightward ? x - minX : minX + span - x) / speed
            wind.isRemovedOnCompletion = false
            wind.preferredFrameRateRange = AgentSnowfallView.frameRate
            for layer in layers {
                layer.position.x = minX
                layer.add(wind, forKey: "wind")
            }
        }
    }

    private static let areaPerFlake: CGFloat = 5000
    private static let flakeCountRange = 24...120
    /// The share of the tilt change the snow takes at each motion update, 30 times a second, so it reaches a new tilt
    /// in about 0.5 s
    private static let tiltSmoothing: CGFloat = 0.2
    /// The tilt that leaves the snow falling straight, about 3°, as no hand holds a phone quite level
    private static let levelTilt: CGFloat = 0.05
    /// How fast the snow drifts sideways for the tilt, in parts of each flake's fall speed: it slants more than
    /// the phone leans, 46° for 30°, so that the drift shows at the slight tilts of a phone in the hand
    private static let windPerTilt: CGFloat = 2.3
    /// The most it drifts, a slant of 54°, so that it never flies across
    private static let maxWind: CGFloat = 1.4
    private static let windUpdateInterval: CFTimeInterval = 1.0 / 15
    /// The flakes move a few points between frames at most at this rate, so the snow keeps the screen, and the blurred
    /// backdrops over it, from redrawing at the display's full rate while the chat is still
    private static let frameRate = CAFrameRateRange(minimum: 24, maximum: 30, preferred: 30)
    /// How long the snow takes to thicken to its full fall at the top as it begins
    private static let thickeningDuration: CFTimeInterval = 2
    /// How long the flakes of the snow that stops fall on before the few still on the screen fade, by when most have
    /// fallen out
    private static let fallOutDuration: CFTimeInterval = 9
    /// How long those last flakes take to fade away, slowly, so they seem to melt
    private static let lastFlakesFadeDuration: CFTimeInterval = 4
    private static let fadeInDuration: TimeInterval = 0.3
    /// How long a flake the snow drops for a narrower screen takes to fade away
    private static let droppedFlakeFadeDuration: CFTimeInterval = 0.3

    private let header = Overlay(edge: .top, edgeSize: WViewController.customNavigationBarBackgroundEdgeSize)
    private let footer = Overlay(edge: .bottom, edgeSize: AgentVCLayout.bottomEdgeEffectSize)
    private var overlays: [Overlay] { [header, footer] }

    var headerView: UIView { header }
    var footerView: UIView { footer }

    private var flakes: [Flake] = []
    private var tracks: [Track] = []
    private var laidOutSize: CGSize = .zero
    private var isUserInterfaceDark: Bool?
    private var dotImage: CGImage?
    private var crystalImages: [CrystalShape: CGImage] = [:]
    /// When the snow began. Flakes made again count their animations from it, so they keep their places.
    private var startTime: CFTimeInterval?
    /// Whether the snow has stopped, so that no flakes are made again while those in sight fall out
    private var isStopped = false
    /// When the snow stopped, in the snow's time
    private var stopTime: CFTimeInterval?
    /// The removal of the stopped snow, while it waits to begin
    private var removal: DispatchWorkItem?
    private var subscriptions: Set<AnyCancellable> = []
    private let motionManager = CMMotionManager()
    /// The phone's lean within the screen's plane, smoothed: negative when it leans to the left
    private var tilt: CGFloat = 0
    /// The sideways speed of the snow, in parts of each flake's fall speed
    private var wind: CGFloat = 0
    private var lastWindUpdateTime: CFTimeInterval = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        clipsToBounds = true
        for overlay in overlays {
            overlay.snowfall = self
        }
        let environment = CardBackgroundAnimationEnvironment.shared
        Publishers.CombineLatest4(
            environment.$animationsEnabled,
            environment.$lowPowerMode,
            environment.$reduceMotion,
            environment.$applicationActive
        )
        .dropFirst()
        .sink { [weak self] _ in
            // Read the settings after `@Published` completes its write
            DispatchQueue.main.async { [weak self] in self?.updateVisibility() }
        }
        .store(in: &subscriptions)
        updateVisibility()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        // An overlay that only moves as the screen resizes, as the composer's does, doesn't lay out by itself
        for overlay in overlays {
            overlay.setNeedsLayout()
        }
        guard bounds.size != laidOutSize, bounds.width > 0, bounds.height > 0 else { return }
        laidOutSize = bounds.size
        if tracks.isEmpty {
            rebuildFlakes()
        } else {
            resizeTracks()
        }
    }

    override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        if traitCollection.hasDifferentColorAppearance(comparedTo: previousTraitCollection) {
            applyTheme()
        }
    }

    /// Whether the snow begins at the top. It begins the first time the chat is on screen, so the user sees it begin.
    var fallsIn = false

    /// Whether the chat is on screen. The snow follows the phone's tilt only while it is.
    var isChatShown = false {
        didSet {
            guard isChatShown != oldValue else { return }
            if isChatShown, fallsIn, startTime == nil {
                startTime = CACurrentMediaTime()
                rebuildFlakes()
            }
            updateTiltUpdates()
        }
    }

    /// Stops the snow, and takes it off the screen once its last flakes are gone
    func stopAndRemove() {
        isStopped = true
        isChatShown = false
        let now = snowTime
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        tracks = tracks.compactMap { track in
            guard track.isInSight(within: bounds.height), let lastFall = track.lastFall(at: now) else {
                track.layers.forEach { $0.removeFromSuperlayer() }
                return nil
            }
            var track = track
            track.fall = lastFall
            for layer in track.layers {
                layer.add(lastFall, forKey: "fall")
            }
            return track
        }
        CATransaction.commit()
        stopTime = now
        scheduleRemoval()
    }

    /// Takes the snow off the screen once its last flakes have fallen out, or fades away the few still on it
    /// `fallOutDuration` after the stop
    private func scheduleRemoval() {
        guard let stopTime else { return }
        removal?.cancel()
        let now = snowTime
        let end = tracks.map { $0.fall.beginTime + $0.fall.duration }.max() ?? now
        let fadeTime = stopTime + Self.fallOutDuration
        let isFading = end > fadeTime
        let removal = DispatchWorkItem { [weak self] in
            self?.removal = nil
            if isFading {
                self?.fadeLastFlakesAway()
            } else {
                self?.removeFromScreen()
            }
        }
        self.removal = removal
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0, min(end, fadeTime) - now), execute: removal)
    }

    /// Fades the snow in, for snow that shows on a chat already on screen without falling in from the top
    func fadeIn() {
        let views: [UIView] = [self] + overlays
        for view in views {
            view.alpha = 0
        }
        UIView.animate(withDuration: Self.fadeInDuration, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
            for view in views {
                view.alpha = 1
            }
        }
    }

    private func fadeLastFlakesAway() {
        UIView.animate(
            withDuration: Self.lastFlakesFadeDuration,
            delay: 0,
            options: [.curveEaseInOut, .beginFromCurrentState, .allowUserInteraction]
        ) {
            self.alpha = 0
            for overlay in self.overlays {
                overlay.alpha = 0
            }
        } completion: { _ in
            self.removeFromScreen()
        }
    }

    private func removeFromScreen() {
        removeFromSuperview()
        for overlay in overlays {
            overlay.removeFromSuperview()
        }
    }

    private func updateVisibility() {
        let isHidden = !Self.canFall
        if isHidden != self.isHidden {
            self.isHidden = isHidden
            if isHidden {
                removeTracks()
            } else {
                rebuildFlakes()
                if window != nil {
                    fadeIn()
                }
            }
        }
        updateTiltUpdates()
    }

    /// The flakes again over a backdrop at the screen's `edge`, which would veil them: in full where the backdrop is,
    /// and fading out where it fades out over `edgeSize`, into the flakes beneath it
    private final class Overlay: UIView {
        weak var snowfall: AgentSnowfallView?
        /// Holds the flakes where the snow's own are, wherever the backdrop is
        let flakesView = UIView()
        private let edge: EdgeEffectView.Edge
        private let edgeSize: CGFloat
        private let solid = UIView()
        private let fade = EdgeGradientView()

        init(edge: EdgeEffectView.Edge, edgeSize: CGFloat) {
            self.edge = edge
            self.edgeSize = edgeSize
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
            addSubview(flakesView)
            solid.backgroundColor = .black
            fade.color = .black
            fade.direction = edge == .top ? .top : .bottom
            // A mask view, so that it moves with the backdrop in the composer's animations
            let mask = UIView()
            mask.addSubview(solid)
            mask.addSubview(fade)
            self.mask = mask
        }

        required init?(coder: NSCoder) {
            fatalError("init(coder:) has not been implemented")
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            if let snowfall {
                flakesView.frame = convert(snowfall.bounds, from: snowfall)
            }
            mask?.frame = bounds
            let fadeHeight = min(edgeSize, bounds.height)
            let fadingEdge: CGRectEdge = edge == .top ? .maxYEdge : .minYEdge
            (fade.frame, solid.frame) = bounds.divided(atDistance: fadeHeight, from: fadingEdge)
        }
    }

    // MARK: - Tilt

    private func updateTiltUpdates() {
        let isNeeded = isChatShown && !isHidden && CardBackgroundAnimationEnvironment.shared.applicationActive
        guard isNeeded != motionManager.isDeviceMotionActive else { return }
        guard isNeeded else {
            motionManager.stopDeviceMotionUpdates()
            return
        }
        guard motionManager.isDeviceMotionAvailable else { return }
        motionManager.deviceMotionUpdateInterval = 1.0 / 30
        motionManager.startDeviceMotionUpdates(to: .main) { [weak self] motion, _ in
            guard let gravity = motion?.gravity else { return }
            MainActor.assumeIsolated {
                guard let self else { return }
                self.follow(gravity, in: self.window?.windowScene?.effectiveGeometry.interfaceOrientation)
            }
        }
    }

    /// How the phone leans within the screen's plane, as the sine of its lean from upright, however far the screen is
    /// tilted back: a phone read in the hand leans as one held up does. It fades out as the phone lies flat, where gravity
    /// hardly pulls along the screen and leans it nowhere.
    private static func screenTilt(of gravity: CMAcceleration, in orientation: UIInterfaceOrientation?) -> CGFloat {
        // Along the screen's width and up it: CoreMotion measures gravity along the device's own axes, which turn with
        // the interface in landscape
        let (across, up): (Double, Double) = switch orientation {
        case .landscapeLeft: (gravity.y, -gravity.x)
        case .landscapeRight: (-gravity.y, gravity.x)
        case .portraitUpsideDown: (-gravity.x, -gravity.y)
        default: (gravity.x, gravity.y)
        }
        let pull = hypot(across, up)
        guard pull > 0 else { return 0 }
        return CGFloat(across / pull * min(1, pull / flatPull))
    }

    /// Gravity along the screen weaker than this, with the phone tilted back more than about 70°, leans the snow less
    /// and less
    private static let flatPull = 0.35

    /// Turns the snow toward the side of the screen `gravity` pulls to
    func follow(_ gravity: CMAcceleration, in orientation: UIInterfaceOrientation?) {
        tilt += (Self.screenTilt(of: gravity, in: orientation) - tilt) * Self.tiltSmoothing
        let strength = min(max(0, abs(tilt) - Self.levelTilt) * Self.windPerTilt, Self.maxWind)
        let wind = tilt < 0 ? -strength : strength
        let now = CACurrentMediaTime()
        guard abs(wind - self.wind) > 0.01 || (wind == 0) != (self.wind == 0),
              now - lastWindUpdateTime >= Self.windUpdateInterval else { return }
        self.wind = wind
        lastWindUpdateTime = now
        let time = snowTime
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for index in tracks.indices {
            tracks[index].setVelocity(wind * tracks[index].fallSpeed, at: time)
        }
        CATransaction.commit()
    }

    // MARK: - Flakes

    private func applyTheme() {
        let isDark = traitCollection.userInterfaceStyle == .dark
        guard isDark != isUserInterfaceDark || dotImage == nil else { return }
        isUserInterfaceDark = isDark
        // Dimmed on the dark background, where white flakes would be as bright as the messages' text
        let color = isDark
            ? UIColor(red: 0.7, green: 0.76, blue: 0.86, alpha: 0.6)
            : UIColor(red: 0.56, green: 0.7, blue: 0.9, alpha: 1)
        let scale = window?.screen.scale ?? traitCollection.displayScale
        dotImage = Self.renderDot(color: color, scale: scale)
        crystalImages = Dictionary(uniqueKeysWithValues: CrystalShape.allCases.map { shape in
            (shape, Self.renderCrystal(shape, color: color, scale: scale))
        }).compactMapValues { $0 }
        for track in tracks {
            for layer in track.layers {
                layer.contents = image(for: track.flake)
            }
        }
    }

    private func image(for flake: Flake) -> CGImage? {
        flake.isCrystal ? crystalImages[flake.shape] : dotImage
    }

    private func removeTracks() {
        for track in tracks {
            track.layers.forEach { $0.removeFromSuperlayer() }
        }
        tracks = []
    }

    private var flakeCount: Int {
        let areaCount = Int(laidOutSize.width * laidOutSize.height / Self.areaPerFlake)
        return min(max(areaCount, Self.flakeCountRange.lowerBound), Self.flakeCountRange.upperBound)
    }

    private func rebuildFlakes() {
        removeTracks()
        guard !isStopped, !isHidden, laidOutSize.width > 0, !fallsIn || startTime != nil else { return }

        let count = flakeCount
        // The flakes stay the same ones, so the snow keeps its look as the screen resizes
        if flakes.count > count {
            flakes.removeLast(flakes.count - count)
        } else {
            flakes += (flakes.count..<count).map { _ in Self.makeFlake() }
        }
        applyTheme()

        if startTime == nil {
            startTime = CACurrentMediaTime()
        }
        let now = snowTime
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for flake in flakes {
            addTrack(for: flake, at: now)
        }
        CATransaction.commit()
    }

    /// Keeps every flake falling where it is as the screen resizes, and adds or drops only the flakes the new size needs.
    /// A dropped flake fades away quickly, and a new one waits above the top until it comes in.
    private func resizeTracks() {
        let now = snowTime
        var droppedLayers: [CALayer] = []
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if isStopped {
            // The flakes of the stopped snow that have fallen out are gone, so a taller screen doesn't bring them back
            let hasFallenOut = { (track: Track) in now >= track.fall.beginTime + track.fall.duration }
            tracks.filter(hasFallenOut).flatMap(\.layers).forEach { $0.removeFromSuperlayer() }
            tracks.removeAll(where: hasFallenOut)
        }
        let count = isStopped ? tracks.count : flakeCount
        for index in tracks.indices {
            tracks[index].resize(toWidth: laidOutSize.width, at: now)
            tracks[index].resize(toHeight: laidOutSize.height, at: now)
        }
        if tracks.count > count {
            droppedLayers = tracks[count...].flatMap(\.layers)
            tracks.removeLast(tracks.count - count)
            flakes.removeLast(flakes.count - count)
        }
        for _ in tracks.count..<count {
            let flake = Self.makeFlake()
            flakes.append(flake)
            addTrack(for: flake, at: now, entersFromNow: true)
        }
        for layer in droppedLayers {
            let opacity = CGFloat(layer.opacity)
            layer.opacity = 0
            layer.animateAlpha(
                from: opacity,
                to: 0,
                duration: Self.droppedFlakeFadeDuration,
                timingFunction: CAMediaTimingFunctionName.linear.rawValue
            ) { _ in
                layer.removeFromSuperlayer()
            }
        }
        CATransaction.commit()
        // The last flakes of the stopped snow fall out at the new bottom
        if removal != nil {
            scheduleRemoval()
        }
    }

    private var snowTime: CFTimeInterval {
        layer.convertTime(CACurrentMediaTime(), from: nil)
    }

    private func addTrack(for flake: Flake, at time: CFTimeInterval, entersFromNow: Bool = false) {
        var track = makeTrack(for: flake, entersFromNow: entersFromNow)
        layer.addSublayer(track.layer)
        for (overlay, copy) in zip(overlays, track.copies) {
            overlay.flakesView.layer.addSublayer(copy)
        }
        track.setVelocity(wind * track.fallSpeed, at: time)
        tracks.append(track)
    }

    private static func makeFlake() -> Flake {
        // Most flakes are far away and small, as a few big ones pass close by
        let depth = pow(CGFloat.random(in: 0...1), 1.7)
        let style: FlakeStyle = if depth > 0.62 && Bool.random() {
            Bool.random() ? .tumbling : .spinning
        } else {
            Double.random(in: 0..<1) < 0.3 ? .spiraling : .swaying
        }
        return Flake(
            depth: depth,
            style: style,
            shape: CrystalShape.allCases.randomElement()!,
            x: .random(in: 0...1),
            fallPhase: .random(in: 0..<1),
            swayPhase: .random(in: 0..<1),
            swayHalfPeriod: .random(in: 1.4...2.6),
            driftPhase: .random(in: 0..<1),
            driftHalfPeriod: .random(in: 9...17),
            spinDuration: .random(in: 7...14) * (Bool.random() ? 1 : -1),
            tumbleDuration: .random(in: 2.6...4.2),
            wanderPoints: (0..<7).map { _ in CGPoint(x: .random(in: -1...1), y: .random(in: -1...1)) },
            wanderDuration: .random(in: 6...10),
            wanderPhase: .random(in: 0..<1),
            entryChance: .random(in: 0..<1)
        )
    }

    /// With `entersFromNow`, the flake waits above the top from now, as when the snow begins
    private func makeTrack(for flake: Flake, entersFromNow: Bool) -> Track {
        let depth = flake.depth
        let size = flake.isCrystal ? 10 + 8 * depth : 3 + 6 * depth
        let fallSpeed = 24 + 46 * depth
        let swayAmplitude = 4 + 12 * depth
        let spiralRadius = 8 + 10 * depth
        let driftAmplitude = 10 + 26 * depth
        let wanderAcross = 5 + 9 * depth
        let wanderAlong = 2 + 7 * depth
        let height = laidOutSize.height

        // Past the top and bottom by as far as the flake circles and wanders along its fall, so it comes in and goes
        // out of sight
        let fallMargin = size
            + (flake.style == .spiraling ? spiralRadius * 0.8 : 0)
            + wanderAlong * Self.wanderReach

        let flakeLayer = CALayer()
        flakeLayer.contents = image(for: flake)
        flakeLayer.contentsGravity = .resizeAspect
        flakeLayer.bounds = CGRect(x: 0, y: 0, width: size, height: size)
        flakeLayer.position.y = -fallMargin
        flakeLayer.opacity = Float(0.55 + 0.4 * depth)

        // Every animation counts from when the snow began, so the flake goes on where it was when it is made again
        let snowBeginTime = layer.convertTime(startTime ?? CACurrentMediaTime(), from: nil)
        func animate(_ animation: CAAnimation, forKey key: String) {
            if animation.beginTime == 0 {
                animation.beginTime = snowBeginTime
            }
            animation.preferredFrameRateRange = Self.frameRate
            flakeLayer.add(animation, forKey: key)
        }

        // Additive, as the flake's other motions are: Core Animation applies a layer's animations in the order of their
        // begin times, so a fall that began later would otherwise override them
        let fall = CABasicAnimation(keyPath: "position.y")
        fall.isAdditive = true
        fall.fromValue = 0
        fall.toValue = height + 2 * fallMargin
        fall.duration = (height + 2 * fallMargin) / fallSpeed
        fall.repeatCount = .infinity
        if fallsIn || entersFromNow {
            // Until then the flake waits above the top
            let entryStart = entersFromNow ? layer.convertTime(CACurrentMediaTime(), from: nil) : snowBeginTime
            fall.beginTime = entryStart + Self.entryDelay(of: flake, fallDuration: fall.duration)
        } else {
            fall.timeOffset = flake.fallPhase * fall.duration
        }
        fall.isRemovedOnCompletion = false
        animate(fall, forKey: "fall")

        // A quick sway on a slow drift, with periods unlike the fall's, so a flake takes a new line every time
        // it falls again
        if flake.style == .spiraling {
            // A swing across and one along the fall a quarter turn later make a circle
            let halfPeriod = flake.swayHalfPeriod * 0.6
            animate(
                Self.makeSwing(keyPath: "position.x", amplitude: spiralRadius, halfPeriod: halfPeriod, phase: flake.swayPhase),
                forKey: "sway"
            )
            animate(
                Self.makeSwing(
                    keyPath: "position.y",
                    amplitude: spiralRadius * 0.8,
                    halfPeriod: halfPeriod,
                    phase: flake.swayPhase + 0.25
                ),
                forKey: "circle"
            )
        } else {
            animate(
                Self.makeSwing(
                    keyPath: "position.x",
                    amplitude: swayAmplitude,
                    halfPeriod: flake.swayHalfPeriod,
                    phase: flake.swayPhase
                ),
                forKey: "sway"
            )
        }
        animate(
            Self.makeSwing(
                keyPath: "position.x",
                amplitude: driftAmplitude,
                halfPeriod: flake.driftHalfPeriod,
                phase: flake.driftPhase
            ),
            forKey: "drift"
        )
        animate(Self.makeWander(of: flake, across: wanderAcross, along: wanderAlong), forKey: "wander")

        if flake.isCrystal {
            let spin = CABasicAnimation(keyPath: "transform.rotation.z")
            spin.fromValue = 0
            spin.toValue = flake.spinDuration > 0 ? CGFloat.pi * 2 : -CGFloat.pi * 2
            spin.duration = abs(flake.spinDuration)
            spin.repeatCount = .infinity
            spin.timeOffset = flake.fallPhase * spin.duration
            spin.isRemovedOnCompletion = false
            animate(spin, forKey: "spin")
        }
        if flake.style == .tumbling {
            let tumble = CABasicAnimation(keyPath: "transform.rotation.y")
            tumble.isAdditive = true
            tumble.fromValue = 0
            tumble.toValue = CGFloat.pi * 2
            tumble.duration = flake.tumbleDuration
            tumble.repeatCount = .infinity
            tumble.timeOffset = flake.swayPhase * tumble.duration
            tumble.isRemovedOnCompletion = false
            animate(tumble, forKey: "tumble")
        }

        // Past either edge by as far as the flake swings, so it wraps around out of sight
        let margin = driftAmplitude + max(swayAmplitude, spiralRadius) + wanderAcross * Self.wanderReach + size
        let span = laidOutSize.width + 2 * margin
        return Track(
            flake: flake,
            layer: flakeLayer,
            copies: overlays.map { _ in Self.makeCopy(of: flakeLayer) },
            fall: fall,
            fallSpeed: fallSpeed,
            fallMargin: fallMargin,
            minX: -margin,
            span: span,
            x: -margin + flake.x * span
        )
    }

    private static func makeCopy(of flakeLayer: CALayer) -> CALayer {
        let copy = CALayer()
        copy.contents = flakeLayer.contents
        copy.contentsGravity = flakeLayer.contentsGravity
        copy.bounds = flakeLayer.bounds
        copy.position = flakeLayer.position
        copy.opacity = flakeLayer.opacity
        for key in flakeLayer.animationKeys() ?? [] {
            if let animation = flakeLayer.animation(forKey: key) {
                copy.add(animation, forKey: key)
            }
        }
        return copy
    }

    /// How long after the snow begins `flake` first comes in at the top: when it would come in again had the snow been
    /// falling all along, so that the snow falls as always once the flake's first fall is over. Of the flakes that would
    /// come in while the snow thickens, fewer come in the earlier they would, and the rest wait one fall more.
    private static func entryDelay(of flake: Flake, fallDuration: CFTimeInterval) -> CFTimeInterval {
        let delay = (1 - flake.fallPhase) * fallDuration
        guard delay < thickeningDuration, flake.entryChance >= delay / thickeningDuration else { return delay }
        return delay + fallDuration
    }

    /// How far a flake wanders past the farthest point of its loop: the curve through the points goes up to a third of
    /// their reach beyond them
    private static let wanderReach: CGFloat = 4.0 / 3
    /// How many places along each stretch of the loop between two of its points the flake's wandering passes through
    private static let wanderStepsPerStretch = 16

    /// The flake's wandering, along a smooth closed curve through its loop's points: each stretch between two of them
    /// takes as long, so the flake moves faster along the longer ones
    private static func makeWander(of flake: Flake, across: CGFloat, along: CGFloat) -> CAKeyframeAnimation {
        let points = flake.wanderPoints.map { CGPoint(x: $0.x * across, y: $0.y * along) }
        var places: [NSValue] = []
        for index in points.indices {
            // A Catmull-Rom curve, which turns smoothly at every point, the one where the loop closes included
            let previous = points[(index + points.count - 1) % points.count]
            let start = points[index]
            let end = points[(index + 1) % points.count]
            let next = points[(index + 2) % points.count]
            for step in 0..<wanderStepsPerStretch {
                let t = CGFloat(step) / CGFloat(wanderStepsPerStretch)
                func place(_ p0: CGFloat, _ p1: CGFloat, _ p2: CGFloat, _ p3: CGFloat) -> CGFloat {
                    let square = t * t
                    return 0.5 * (
                        2 * p1
                            + (p2 - p0) * t
                            + (2 * p0 - 5 * p1 + 4 * p2 - p3) * square
                            + (3 * p1 - p0 - 3 * p2 + p3) * square * t
                    )
                }
                places.append(NSValue(cgPoint: CGPoint(
                    x: place(previous.x, start.x, end.x, next.x),
                    y: place(previous.y, start.y, end.y, next.y)
                )))
            }
        }
        places.append(places[0])
        let wander = CAKeyframeAnimation(keyPath: "position")
        wander.values = places
        wander.isAdditive = true
        wander.duration = flake.wanderDuration
        wander.repeatCount = .infinity
        wander.timeOffset = flake.wanderPhase * wander.duration
        wander.isRemovedOnCompletion = false
        return wander
    }

    private static func makeSwing(
        keyPath: String,
        amplitude: CGFloat,
        halfPeriod: Double,
        phase: Double
    ) -> CABasicAnimation {
        let swing = CABasicAnimation(keyPath: keyPath)
        swing.isAdditive = true
        swing.fromValue = -amplitude
        swing.toValue = amplitude
        swing.duration = halfPeriod
        swing.autoreverses = true
        swing.repeatCount = .infinity
        swing.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        swing.timeOffset = phase * halfPeriod * 2
        swing.isRemovedOnCompletion = false
        return swing
    }

    // MARK: - Images

    /// A soft round flake, dense in the middle and fading out to its edge
    private static func renderDot(color: UIColor, scale: CGFloat) -> CGImage? {
        let side: CGFloat = 16
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        let image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { context in
            let colors = [color.cgColor, color.withAlphaComponent(color.cgColor.alpha * 0.85).cgColor, color.withAlphaComponent(0).cgColor]
            guard let gradient = CGGradient(
                colorsSpace: CGColorSpaceCreateDeviceRGB(),
                colors: colors as CFArray,
                locations: [0, 0.45, 1]
            ) else { return }
            let center = CGPoint(x: side / 2, y: side / 2)
            context.cgContext.drawRadialGradient(
                gradient,
                startCenter: center,
                startRadius: 0,
                endCenter: center,
                endRadius: side / 2,
                options: []
            )
        }
        return image.cgImage
    }

    private static func renderCrystal(_ shape: CrystalShape, color: UIColor, scale: CGFloat) -> CGImage? {
        let side: CGFloat = 32
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        let image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { context in
            let cgContext = context.cgContext
            cgContext.translateBy(x: side / 2, y: side / 2)
            cgContext.setStrokeColor(color.cgColor)
            cgContext.setFillColor(color.cgColor)
            cgContext.setLineWidth(1.8)
            cgContext.setLineCap(.round)
            cgContext.setLineJoin(.round)
            // Drawn into a transparency layer, so strokes crossing in the middle don't add up their alpha
            cgContext.beginTransparencyLayer(auxiliaryInfo: nil)
            let radius = side / 2 - 1.5
            switch shape {
            case .dendrite:
                drawArms(in: cgContext, length: radius, twigs: [(0.45, 0.3), (0.7, 0.22)], twigAngle: .pi / 3)
            case .plate:
                let plateRadius = radius * 0.4
                let plate = CGMutablePath()
                for corner in 0..<6 {
                    let angle = CGFloat(corner) * .pi / 3 - .pi / 2
                    let point = CGPoint(x: plateRadius * cos(angle), y: plateRadius * sin(angle))
                    if corner == 0 {
                        plate.move(to: point)
                    } else {
                        plate.addLine(to: point)
                    }
                }
                plate.closeSubpath()
                cgContext.addPath(plate)
                cgContext.strokePath()
                drawArms(in: cgContext, from: plateRadius, length: radius, twigs: [(0.78, 0.18)], twigAngle: .pi / 4)
            case .fern:
                drawArms(
                    in: cgContext,
                    length: radius,
                    twigs: [(0.32, 0.2), (0.52, 0.24), (0.72, 0.18)],
                    twigAngle: .pi / 4
                )
                cgContext.fillEllipse(in: CGRect(x: -2.4, y: -2.4, width: 4.8, height: 4.8))
            case .star:
                drawArms(in: cgContext, length: radius * 0.82, twigs: [(1, 0.22)], twigAngle: .pi / 5)
                cgContext.saveGState()
                cgContext.rotate(by: .pi / 6)
                drawArms(in: cgContext, length: radius * 0.42, twigs: [], twigAngle: 0)
                cgContext.restoreGState()
            }
            cgContext.endTransparencyLayer()
        }
        return image.cgImage
    }

    /// Six arms from `start` out to `length`, each with pairs of twigs: a twig at `along` of the arm's length is
    /// `size` of it long and points outward at `twigAngle` from the arm
    private static func drawArms(
        in cgContext: CGContext,
        from start: CGFloat = 0,
        length: CGFloat,
        twigs: [(along: CGFloat, size: CGFloat)],
        twigAngle: CGFloat
    ) {
        for arm in 0..<6 {
            cgContext.saveGState()
            cgContext.rotate(by: CGFloat(arm) * .pi / 3)
            cgContext.move(to: CGPoint(x: 0, y: -start))
            cgContext.addLine(to: CGPoint(x: 0, y: -length))
            for twig in twigs {
                let base = CGPoint(x: 0, y: -length * twig.along)
                let twigLength = length * twig.size
                for direction in [-1.0, 1.0] as [CGFloat] {
                    cgContext.move(to: base)
                    cgContext.addLine(to: CGPoint(
                        x: base.x + direction * twigLength * sin(twigAngle),
                        y: base.y - twigLength * cos(twigAngle)
                    ))
                }
            }
            cgContext.strokePath()
            cgContext.restoreGState()
        }
    }
}
