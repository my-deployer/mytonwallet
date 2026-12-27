import UIComponents
import UIKit
import WalletContext

/// The boards draw every page on a 402 pt wide screen; scenes keep that space and scale it to the screen's width, or
/// their group of surfaces down to fit the room above the copy
let PERPS_STORY_WIDTH: CGFloat = 402
/// Surfaces stand 40 pt from both screen edges
let PERPS_STORY_CONTENT_X: CGFloat = 40
let PERPS_STORY_CONTENT_WIDTH: CGFloat = 322
/// When a page has run out, the next one turns its last frame into its own first one over this long
let PERPS_STORY_HAND_OFF: TimeInterval = 0.35
/// The previous page's content fades out over this first part of the hand-off, as the next page's fades in after it
let PERPS_STORY_HAND_OFF_FADE: TimeInterval = 0.15
/// The previous page's own surfaces that don't turn into the next page's fade out over this first part of the hand-off
let PERPS_STORY_HAND_OFF_LEAVE: TimeInterval = 0.2
/// A page opened by hand springs its surfaces in over this long
let PERPS_STORY_ENTRANCE: TimeInterval = 0.3
/// The group of surfaces is centered between the close button and this far above the copy
private let CONTENT_COPY_GAP: CGFloat = 24
/// The tallest group, a chart card with the buttons under it, and the room of its entrance, which every page's group
/// scales down to fit alike, as on Android
private let FIT_HEIGHT: CGFloat = 446
private let ENTRANCE_OPACITY_KEY = "story.entrance.opacity"
private let ENTRANCE_TRANSFORM_KEY = "story.entrance.transform"

/// A page of the Futures stories, drawn natively from the approved boards.
///
/// Its content is built once in the boards' space, where x runs over the 402 pt screen and y = 0 is the center of the
/// page's group of surfaces, and the space is scaled to the screen and centered above the copy. The scene's clocks stand
/// still and show the moment the stories give them, so Core Animation keyframes pause with the story and start over with
/// the page. Liquid Glass keeps a live clock, so it lives in `overlay` and is updated in `render(at:)`.
///
/// A page that takes over from the previous one when that one has run out adopts the previous scene: it starts from that
/// scene's last frame and turns it into its own over the hand-off, instead of springing in.
class PerpsStorySceneView: UIView, StoryScene {
    /// The page's main glass surface, which the next page turns into its own
    @MainActor struct HandOffSurface {
        let wrapper: UIView
        let surface: PerpsStoryGlassSurface
        /// Where the surface stands as the page starts and as it ends, in the scene's space
        let start: CGRect
        let end: CGRect
        /// How the surface looks as the page ends, zoomed by `endScale`
        let endStyle: PerpsStoryGlassStyle

        /// `surface` placed in `wrapper`, whose top follows `top`, and zoomed by `endScale` at the page's end
        init(_ surface: PerpsStoryGlassSurface, in wrapper: UIView, top: PerpsStoryTrack, endScale: CGFloat = 1) {
            self.wrapper = wrapper
            self.surface = surface
            let size = surface.bounds.size
            start = CGRect(origin: CGPoint(x: wrapper.frame.minX, y: CGFloat(top.value(at: 0))), size: size)
            end = CGRect(origin: CGPoint(x: wrapper.frame.minX, y: CGFloat(top.value(at: PERPS_STORY_DURATION))), size: size)
                .insetBy(dx: size.width * (1 - endScale) / 2, dy: size.height * (1 - endScale) / 2)
            endStyle = surface.style.scaled(by: endScale)
        }
    }

    let kind: PerpsStoryKind
    let isRTL: Bool
    let stage = UIView()
    let overlay = UIView()
    var handOffSurface: HandOffSurface?
    var onHold: ((Bool) -> Void)?
    var onBodyChange: ((String) -> Void)?
    /// How much shows over the background: the page's surfaces and copy, and the previous page's during a hand-off
    var contentAlpha: CGFloat = 1 {
        didSet { showContent() }
    }
    /// The scene's own controls, which alone take touches, the last added first
    private var touchAreas: [UIView] = []
    /// The previous page's scene during the hand-off
    private(set) var previous: PerpsStorySceneView?
    private let backgroundClock = UIView()
    private let previousBackground = UIView()
    /// Under the previous scene during a hand-off: the glass that turns one page's surface into the next one's
    private let underlay = UIView()
    private var morphingGlass: PerpsStoryGlassView?
    private let clock = UIView()
    private let background: PerpsStoryBackgroundView
    /// The group's final height, which the background's pattern flanks
    private let groupHeight: CGFloat
    private var entranceLayers: [CALayer] = []
    private var contentScale: CGFloat = 0
    /// The moment of the page the scene shows
    private(set) var time: TimeInterval = 0
    private var groupCenterX: CGFloat = 0
    /// The group's center on the screen
    private(set) var groupCenterY: CGFloat = 0
    /// The scale of the boards' space for the group: the screen's width's, or less to fit the room above the copy
    private(set) var groupScale: CGFloat = 1

    var contentArea: CGRect = .zero {
        didSet {
            if contentArea != oldValue { setNeedsLayout() }
        }
    }

    /// Moves the content by this many points on the screen, as when the previous page's content glides into the next's
    var contentShift: CGFloat = 0 {
        didSet { placeContent() }
    }

    /// Scenes build their content once, before they join a window, in the app's layout direction
    static var isLayoutRTL: Bool {
        UIView.userInterfaceLayoutDirection(for: .unspecified) == .rightToLeft
    }

    init(kind: PerpsStoryKind, groupHeight: CGFloat) {
        self.kind = kind
        self.groupHeight = groupHeight
        isRTL = Self.isLayoutRTL
        background = PerpsStoryBackgroundView(kind: kind)
        super.init(frame: .zero)
        clipsToBounds = true
        for frozen in [backgroundClock, previousBackground, clock] { frozen.layer.speed = 0 }
        backgroundClock.addSubview(background)
        clock.addSubview(stage)
        for view in [backgroundClock, previousBackground, underlay, clock, overlay] { addSubview(view) }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    func show(at time: TimeInterval) {
        self.time = time
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        backgroundClock.layer.timeOffset = time
        clock.layer.timeOffset = time
        UIView.performWithoutAnimation { renderFrame() }
        CATransaction.commit()
        renderGlass(at: time)
    }

    /// Updates what keyframes cannot draw, such as counters and Liquid Glass, without animation
    func render(at time: TimeInterval) {}

    // MARK: - Touches

    /// Makes `view` take the touches on it while it shows; every other touch goes to the stories. A passive area, such as
    /// a card around controls, takes only the touches no control takes.
    func addTouchArea(_ view: UIView, isPassive: Bool = false) {
        if isPassive {
            touchAreas.insert(view, at: 0)
        } else {
            touchAreas.append(view)
        }
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        for area in touchAreas.reversed() where isShown(area) {
            let local = convert(point, to: area)
            if area.point(inside: local, with: event) { return area }
        }
        return nil
    }

    /// VoiceOver reaches the scene's controls that show, in the order they were added, and none of its artwork. A
    /// control that can't be used now, such as a market with no data yet, is still read.
    override var accessibilityElements: [Any]? {
        get { touchAreas.filter { $0.isAccessibilityElement && isShown($0, requiresTouches: false) } }
        set {}
    }

    /// Whether `view` shows on the screen, as the scene's clocks have it now, and takes touches where `requiresTouches`
    private func isShown(_ view: UIView, requiresTouches: Bool = true) -> Bool {
        var current: UIView? = view
        while let view = current, view !== self {
            if view.isHidden || (requiresTouches && !view.isUserInteractionEnabled) || (view.layer.presentation() ?? view.layer).opacity < 0.5 {
                return false
            }
            current = view.superview
        }
        return current === self
    }

    /// Liquid Glass appears and disappears by gaining and losing its effect inside an animation block
    func renderGlass(at time: TimeInterval) {}

    /// The page's chart card, which the onboarding banner's card turns into as the stories open out of the banner
    var chartCard: PerpsStoryChartCard? { nil }

    /// The page's main card, which turns into the onboarding banner's card as the stories close into the banner: the
    /// chart card, or else the main surface. While the page takes over from the one before, the surface's glass shows
    /// only once the hand-off ends, and the glass turning into it is the card that shows.
    var morphCard: UIView? { chartCard ?? morphingGlass ?? handOffSurface?.surface }

    func storyPart(_ name: StoryPartName) -> UIView? {
        name == .card ? morphCard : nil
    }

    /// Only a chart card looks as the banner's card does; the banner's turns into any other
    func storyPartIsLikeSource(_ name: StoryPartName) -> Bool {
        name != .card || chartCard != nil
    }

    /// What goes along with the card from outside it: the background's columns of icons beside it, which show as the
    /// source's background gives way, with those of the previous page while this one takes over from it, and the glass a
    /// page lays over its card, which shows as the card does
    var morphCardCompanions: [StoryPartCompanion] {
        [background, previous?.background].compactMap { $0 }.map { StoryPartCompanion($0.patternLayer, visibility: .unchanged) }
    }

    func storyPartCompanions(_ name: StoryPartName) -> [StoryPartCompanion] {
        name == .card ? morphCardCompanions : []
    }

    /// What shows of the card, in its own space, where it is more than its view, or `nil` for its bounds
    var morphCardShown: CGRect? { nil }

    func storyPartShown(_ name: StoryPartName) -> CGRect? {
        name == .card ? morphCardShown : nil
    }

    /// The surfaces stand in place from the page's first frame, as the banner's parts turn into them
    func skipEntrance() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for layer in entranceLayers {
            layer.removeAnimation(forKey: ENTRANCE_OPACITY_KEY)
            layer.removeAnimation(forKey: ENTRANCE_TRANSFORM_KEY)
        }
        CATransaction.commit()
    }

    /// The scene's bounds in the boards' space, for content that covers the whole screen
    func layoutScreen(_ screen: CGRect) {}

    // MARK: - Hand-off

    func handOff(from scene: any StoryScene) -> Bool {
        guard let previous = scene as? PerpsStorySceneView, let index = PerpsStoryKind.allCases.firstIndex(of: kind),
              index > 0, PerpsStoryKind.allCases[index - 1] == previous.kind else { return false }
        // An implicit animation would run on the stopped clock and hide what changes here on the swap frame
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        UIView.performWithoutAnimation {
            for layer in entranceLayers {
                layer.removeAnimation(forKey: ENTRANCE_OPACITY_KEY)
                layer.removeAnimation(forKey: ENTRANCE_TRANSFORM_KEY)
            }
            previous.releasePrevious()
            previous.removeFromSuperview()
            previous.background.removeFromSuperview()
            previousBackground.addSubview(previous.background)
            insertSubview(previous, aboveSubview: underlay)
            previous.contentAlpha = 1
            previous.frame = bounds
            previous.background.frame = bounds
            previous.show(at: PERPS_STORY_DURATION)
            self.previous = previous
            showContent()
            prepareHandOff(from: previous)
        }
        CATransaction.commit()
        setNeedsLayout()
        return true
    }

    /// Replaces the entrance with what this page needs to continue from `previous`, in page time
    func prepareHandOff(from previous: PerpsStorySceneView) {}

    /// Turns `previous` into this page at `time`, before the hand-off has ended
    func renderHandOff(at time: TimeInterval, from previous: PerpsStorySceneView) {}

    /// Whether the page's own content shows at `time` of a hand-off, or only once the previous page has turned into it
    func showsOwnContent(duringHandOffAt time: TimeInterval) -> Bool { true }

    /// The hand-off's eased progress at `time`, from 0 at `start` to 1 after `duration`
    func handOffProgress(_ time: TimeInterval, from start: TimeInterval = 0, duration: TimeInterval = PERPS_STORY_HAND_OFF,
                         ease: PerpsStoryEase = .easeInOut) -> CGFloat {
        CGFloat(ease(min(1, max(0, (time - start) / duration))))
    }

    /// The glass of the previous page's main surface turns into this page's over the hand-off, in the underlay
    func morphSurface(from previous: PerpsStorySceneView, at time: TimeInterval) {
        guard let source = previous.handOffSurface, let target = handOffSurface, bounds.width > 0 else { return }
        let scale = groupScale
        let progress = handOffProgress(time)
        let start = source.end.offsetBy(dx: 0, dy: (previous.groupCenterY - groupCenterY) / scale)
        let end = target.start.offsetBy(dx: 0, dy: contentOffset(at: time) / scale)
        let rect = CGRect(x: start.minX + (end.minX - start.minX) * progress, y: start.minY + (end.minY - start.minY) * progress,
                          width: start.width + (end.width - start.width) * progress,
                          height: start.height + (end.height - start.height) * progress)
        let glass = morphingGlass ?? PerpsStoryGlassView(size: rect.size, style: source.endStyle)
        if morphingGlass == nil {
            underlay.addSubview(glass)
            morphingGlass = glass
        }
        glass.frame = rect
        glass.draw(source.endStyle.mixed(with: target.surface.style, fraction: progress))
    }

    /// As the next page: the main surface draws its glass once the hand-off has ended, and its content fades in over the
    /// hand-off's second half
    func revealSurfaceAfterHandOff() {
        guard let surface = handOffSurface?.surface else { return }
        surface.glass.layer.addStoryOpacity([(PERPS_STORY_HAND_OFF - 0.001, 0, .linear), (PERPS_STORY_HAND_OFF, 1, .linear)])
        surface.content.layer.addStoryOpacity([(PERPS_STORY_HAND_OFF_FADE, 0, .shared), (PERPS_STORY_HAND_OFF, 1, .linear)])
    }

    /// As the previous page: the next page's glass takes over from this one's, and the content fades out first
    func fadeSurfaceContent(at time: TimeInterval) {
        guard let surface = handOffSurface?.surface else { return }
        surface.glass.isHidden = true
        surface.content.layer.removeStoryAnimations()
        surface.content.alpha = 1 - handOffProgress(time, duration: PERPS_STORY_HAND_OFF_FADE, ease: .shared)
    }

    /// As the previous page: the whole main surface fades out and shrinks
    func fadeSurface(alpha: CGFloat, scale: CGFloat) {
        guard let wrapper = handOffSurface?.wrapper else { return }
        wrapper.layer.removeAnimation(forKey: ENTRANCE_OPACITY_KEY)
        wrapper.layer.removeAnimation(forKey: ENTRANCE_TRANSFORM_KEY)
        wrapper.alpha = alpha
        wrapper.transform = CGAffineTransform(scaleX: scale, y: scale)
    }

    private func showContent() {
        for view in [underlay, clock, overlay] { view.alpha = contentAlpha }
        previous?.alpha = contentAlpha
    }

    private func releasePrevious() {
        guard let previous else { return }
        previous.removeFromSuperview()
        previousBackground.subviews.forEach { $0.removeFromSuperview() }
        morphingGlass?.removeFromSuperview()
        morphingGlass = nil
        self.previous = nil
        placeContent()
    }

    /// How far this page's content stands from its own place on the screen at `time` of the hand-off: it starts where
    /// the previous page's group was, as the copy under the two differs
    private func contentOffset(at time: TimeInterval) -> CGFloat {
        guard let previous else { return 0 }
        return (previous.groupCenterY - groupCenterY) * (1 - handOffProgress(time))
    }

    private func renderFrame() {
        if let previous {
            if time < PERPS_STORY_HAND_OFF {
                previousBackground.layer.timeOffset = PERPS_STORY_DURATION + time
                previousBackground.alpha = 1 - handOffProgress(time)
                placeContent()
                renderHandOff(at: time, from: previous)
            } else {
                releasePrevious()
            }
        }
        let hidesContent = previous != nil && !showsOwnContent(duringHandOffAt: time)
        if stage.isHidden != hidesContent {
            stage.isHidden = hidesContent
            overlay.isHidden = hidesContent
        }
        render(at: time)
    }

    // MARK: - Layout

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0 else { return }
        let area = contentArea.isEmpty ? bounds : contentArea
        // The area keeps its sides also where long copy leaves it no height
        let sides = contentArea.width > 0 ? contentArea : bounds
        let scale = sides.width / PERPS_STORY_WIDTH
        groupCenterX = sides.midX
        groupCenterY = (area.minY + area.maxY - CONTENT_COPY_GAP) / 2
        groupScale = min(scale, max(1, area.height - CONTENT_COPY_GAP) / FIT_HEIGHT)
        // The background keeps the area's width; the group may stand smaller on it
        let groupShare = groupScale / scale
        let groupWidth = PERPS_STORY_CONTENT_WIDTH * groupShare
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        UIView.performWithoutAnimation {
            for view in [backgroundClock, previousBackground, clock] { view.frame = bounds }
            background.frame = bounds
            previousBackground.subviews.forEach { $0.frame = bounds }
            previous?.frame = bounds
            placeContent()
        }
        background.update(scale: scale, originX: sides.minX,
                          content: CGRect(x: (PERPS_STORY_WIDTH - groupWidth) / 2,
                                          y: groupCenterY / scale - groupHeight * groupShare / 2,
                                          width: groupWidth, height: groupHeight * groupShare),
                          copyTop: area.maxY / scale)
        layoutScreen(CGRect(x: PERPS_STORY_WIDTH / 2 - groupCenterX / groupScale, y: -groupCenterY / groupScale,
                            width: bounds.width / groupScale, height: bounds.height / groupScale))
        CATransaction.commit()
        let contentScale = traitCollection.displayScale * groupScale
        if contentScale > 0, contentScale != self.contentScale {
            self.contentScale = contentScale
            sharpen(stage)
            sharpen(overlay)
        }
        if previous != nil { show(at: time) }
    }

    /// The stage and the overlay at the group's center, moved during a hand-off; the underlay keeps the group's own place
    private func placeContent() {
        guard bounds.width > 0 else { return }
        let scale = groupScale
        let offset = contentOffset(at: time) + contentShift
        UIView.performWithoutAnimation {
            for (view, shift) in [(stage, offset), (overlay, offset), (underlay, 0)] {
                view.transform = .identity
                view.bounds = CGRect(x: 0, y: 0, width: PERPS_STORY_WIDTH, height: 0)
                view.center = CGPoint(x: groupCenterX, y: groupCenterY + shift)
                view.transform = CGAffineTransform(scaleX: scale, y: scale)
            }
        }
    }

    override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        if previousTraitCollection?.displayScale != traitCollection.displayScale { setNeedsLayout() }
    }

    /// Text and images are drawn for the scaled size, so they stay sharp on screens other than the boards' width
    private func sharpen(_ view: UIView) {
        if view is UILabel || view is UIImageView {
            view.contentScaleFactor = contentScale
        }
        for subview in view.subviews { sharpen(subview) }
    }

    /// The x of a frame in the boards' layout, mirrored for right-to-left languages as the app mirrors its rows
    func mirroredX(_ x: CGFloat, width: CGFloat, in container: CGFloat) -> CGFloat {
        isRTL ? container - x - width : x
    }

    /// Adds a surface riding the group: its top follows the group's height, and its entrance springs it in unless the
    /// page takes over from the previous one
    @discardableResult
    func place(_ view: UIView, x: CGFloat, motion: PerpsStorySurfaceMotion) -> UIView {
        let size = view.bounds.size
        let wrapper = UIView(frame: CGRect(x: x, y: CGFloat(motion.top.value(at: 0)), width: size.width, height: size.height))
        view.frame = wrapper.bounds
        wrapper.addSubview(view)
        let half = Double(size.height / 2)
        wrapper.layer.addStoryAnimation("position.y", motion.top.stops.map { PerpsStoryKeyframe($0.time, NSNumber(value: $0.value + half), $0.ease) })
        if motion.hasEntrance {
            wrapper.layer.addStoryOpacity([(0, 0, .spring), (PERPS_STORY_ENTRANCE, 1, .linear)], key: ENTRANCE_OPACITY_KEY)
            wrapper.layer.addStoryTransform([(0, PerpsStoryMotion.move(0, 24, scale: 0.97), .spring),
                                             (PERPS_STORY_ENTRANCE, CATransform3DIdentity, .linear)], key: ENTRANCE_TRANSFORM_KEY)
            entranceLayers.append(wrapper.layer)
        }
        motion.applyExtras(to: view)
        stage.addSubview(wrapper)
        return wrapper
    }
}

/// The page's group of surfaces, centered above the copy. When its height changes at a beat, every surface moves so the
/// group grows or shrinks around the same center.
struct PerpsStoryGroup: Sendable {
    struct Step: Sendable {
        let time: TimeInterval
        let height: CGFloat
        let ease: PerpsStoryEase
        let duration: TimeInterval
    }

    let height: CGFloat
    let steps: [Step]

    init(height: CGFloat, steps: [Step] = []) {
        self.height = height
        self.steps = steps
    }

    var finalHeight: CGFloat { steps.last?.height ?? height }

    /// Where the top of an element `offset` below the group's top is, in the scene's space
    func top(offset: CGFloat) -> PerpsStoryTrack {
        var stops: [(TimeInterval, Double, PerpsStoryEase)] = [(0, Double(offset - height / 2), .linear)]
        var previous = height
        for step in steps {
            stops.append((step.time, Double(offset - previous / 2), step.ease))
            stops.append((step.time + step.duration, Double(offset - step.height / 2), .linear))
            previous = step.height
        }
        return PerpsStoryTrack(stops)
    }

    /// A surface the page opens with springs in when the page is opened by hand: it fades in, rises 24 pt and grows
    /// from 97 %
    static let entranceOpacity = PerpsStoryTrack([(0, 0, .spring), (PERPS_STORY_ENTRANCE, 1, .linear)])
    static let entranceRise = PerpsStoryTrack([(0, 24, .spring), (PERPS_STORY_ENTRANCE, 0, .linear)])
    static let entranceScale = PerpsStoryTrack([(0, 0.97, .spring), (PERPS_STORY_ENTRANCE, 1, .linear)])
}

/// The motion of one surface: its top follows the group, and beats of its own combine opacity, shift and scale tracks
@MainActor struct PerpsStorySurfaceMotion {
    var top: PerpsStoryTrack
    var hasEntrance = true
    var opacity: [PerpsStoryTrack] = []
    var shiftX: [PerpsStoryTrack] = []
    var shiftY: [PerpsStoryTrack] = []
    var scale: [PerpsStoryTrack] = []

    init(group: PerpsStoryGroup, offset: CGFloat) {
        top = group.top(offset: offset)
    }

    /// Adds the surface's own beats; the view scales around its center
    func applyExtras(to view: UIView) {
        let layer = view.layer
        if !opacity.isEmpty {
            layer.addSampledStoryAnimation("opacity", tracks: opacity) { time in
                NSNumber(value: min(1, max(0, opacity.reduce(1) { $0 * $1.value(at: time) })))
            }
        }
        let transforms = shiftX + shiftY + scale
        if !transforms.isEmpty {
            layer.addSampledStoryAnimation("transform", tracks: transforms) { time in
                let x = shiftX.reduce(0) { $0 + $1.value(at: time) }
                let y = shiftY.reduce(0) { $0 + $1.value(at: time) }
                let factor = scale.reduce(1) { $0 * $1.value(at: time) }
                return NSValue(caTransform3D: PerpsStoryMotion.move(x, y, scale: factor))
            }
        }
    }
}
