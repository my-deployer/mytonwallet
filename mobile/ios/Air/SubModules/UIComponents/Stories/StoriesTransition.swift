import UIKit

let STORIES_OPEN_SPRING = StoriesSpring(damping: 0.86, response: 0.42)
let STORIES_CLOSE_SPRING = StoriesSpring(damping: 0.9, response: 0.36)
/// The window takes the screen's shape over this first part of its way out of the source, and the source's shape over the
/// same last part of its way back
private let ASPECT_BLEND: Double = 0.25
/// The source's picture crossfades into the story in the window, as an app's icon into the app, over this long from the
/// first frame of an open, however fast the window moves
private let OPEN_CROSSFADE: TimeInterval = 0.15
/// A close fits both its fades into its flight, from its first frame, by the time it foresees the window to land on the
/// source: the story's content fades out, easing out so it shows at once, over this share of that time, within these
/// bounds, leaving the story's own background
private let CLOSE_CONTENT_FADE: (share: Double, shortest: TimeInterval, longest: TimeInterval) = (0.5, 0.06, 0.12)
/// and from when the content is half gone, the story crossfades into the source's picture over this share of that
/// time, within these bounds, ending by the last share of it unless that would make it shorter than its shortest
private let CLOSE_CROSSFADE: (share: Double, shortest: TimeInterval, longest: TimeInterval, end: Double) = (0.6, 0.08, 0.15, 0.9)
/// A close's landing is foreseen by running its flight ahead in steps this long, at most this far
private let LANDING_FORESIGHT: (step: TimeInterval, limit: TimeInterval) = (1.0 / 120, 3)
/// A corner heading straight the way the window travels responds this much faster, and one heading away this much slower,
/// so the window flows: the leading corners run well ahead, and the window tilts away in perspective
private let CORNER_LEAD: Double = 0.56
/// The dragged window's corners follow the finger with this spring
private let DRAG_RESPONSE: Double = 0.25
private let DRAG_DAMPING: CGFloat = 0.86
/// A swipe's speed carries into the close up to this many ways per second
private let MAXIMUM_SWIPE_VELOCITY: Double = 3
/// A close the finger lets go of flies faster the faster the finger goes toward the source or down: the corners'
/// response goes from the first, for a finger at rest, to the second, for a finger as fast as this many points a second
private let RELEASE_RESPONSE: (resting: Double, flicked: Double) = (0.42, 0.26)
private let FLICK_SPEED: CGFloat = 2000
/// A finger at least this share as fast carries the window on past the source's size, uniformly, as it arrives: a narrow
/// source's down to the first scale, a wide one's, such as a banner, to the second, and any other's to the third, for the
/// fastest flick
private let FLICK_START: CGFloat = 0.25
private let FLICK_SCALE: (narrow: CGFloat, wide: CGFloat, other: CGFloat) = (0.88, 0.94, 0.75)
/// The source picks up from a flicked window's scale and speed with this spring
private let FLICK_LANDING = StoriesSpring(damping: 0.7, response: 0.3)
/// Without a source on screen, the stories shrink to this scale as they fade out
private let AWAY_SCALE: CGFloat = 0.92
private let AWAY_DURATION: TimeInterval = 0.25
private let CROSSFADE_DURATION: TimeInterval = 0.2
/// The closing window gives way to the source, which it shows a picture of, over a frame
private let HAND_OVER_DURATION: TimeInterval = 1.0 / 60
/// A frame moves a motion on by this much at most, however late it comes
private let MAXIMUM_FRAME_STEP: TimeInterval = 1.0 / 30
/// A source wider than this many times its height and round at its ends, a pill, opens and closes as itself; a banner as
/// wide does not: the window starts and
/// ends as the source, and the window's width grows steadily
private let NARROW_SOURCE_SHAPE: CGFloat = 3
/// A window larger than a narrow source by more than the first multiple, either way, shows the source without its
/// outline and rim, everything inside them, with its edge feathered over this many points, over the source's color; the
/// whole source shows over it, rim and all, as the window comes down to the second multiple, and at the latest as the
/// source takes over
private let PILL_INTERIOR: (interior: CGFloat, full: CGFloat, feather: CGFloat) = (1.15, 1.03, 4)
/// Over the quarter of the way next to the source, a narrow window keeps the source's proportions but this much taller,
/// so its height starts softly, and then catches up with the way
private let NARROW_HEIGHT_START: (extra: Double, way: Double) = (0.1, 0.25)
/// Out of a narrow source and back, the corners lead less, so the capsule never bulges
private let NARROW_CORNER_LEAD: Double = 0.25
/// The open window is in place once every corner stands this close to its place, in points, and moves slower than
/// this, in points per second
private let OPEN_IN_PLACE: (distance: CGFloat, speed: Double) = (0.5, 20)
/// The closing window hands over to the source once its content is gone, it has crossfaded into the source's picture
/// and every corner stands this close to the source and moves slower than this, so the source takes over without moving
private let CLOSE_IN_PLACE: (distance: CGFloat, speed: Double) = (1, 150)

/// The stories open out of the card or button they start from and close back into it, as iOS opens and closes an app, or
/// fade where it is gone
final class StoriesTransition: NSObject, UIViewControllerAnimatedTransitioning {
    private let isPresenting: Bool
    private var away: StoriesFrameDriver?

    init(isPresenting: Bool) { self.isPresenting = isPresenting }

    func transitionDuration(using context: (any UIViewControllerContextTransitioning)?) -> TimeInterval {
        guard let context, let controller = stories(in: context) else { return CROSSFADE_DURATION }
        guard controller.isMotionEnabled() else { return CROSSFADE_DURATION }
        guard controller.flight != nil || controller.presentationSource?.resolve(in: context.containerView) != nil else { return AWAY_DURATION }
        return (isPresenting ? STORIES_OPEN_SPRING : STORIES_CLOSE_SPRING).duration
    }

    func animateTransition(using context: any UIViewControllerContextTransitioning) {
        guard let controller = stories(in: context), let view = controller.view else {
            context.completeTransition(false)
            return
        }
        let container = context.containerView
        let screen = isPresenting ? context.finalFrame(for: controller) : context.initialFrame(for: controller)
        if isPresenting {
            view.frame = screen
            container.addSubview(view)
            view.layoutIfNeeded()
        }
        let source = controller.presentationSource
        guard controller.isMotionEnabled() else {
            if let flight = controller.flight {
                flight.release(into: container, frame: screen)
                controller.flight = nil
                controller.setOpening(false)
            }
            crossfade(controller, source: source, context: context)
            return
        }
        // A close while the stories still open turns the window back from where it is, at the speed it has
        if !isPresenting, let flight = controller.flight {
            if let source, let anchor = source.resolve(in: container) { source.hide(anchor, evenIfKept: true) }
            flight.fly(to: 0, spring: STORIES_CLOSE_SPRING) { [self] in land(controller, flight: flight, context: context) }
            return
        }
        // The source is measured where it rests: the screen behind is back to its full size by the end of a close
        let measure = { () -> (StoriesPresentationSource.Anchor, UIView)? in
            guard let source, let anchor = source.resolve(in: container), let snapshot = source.makeSnapshot(anchor) else { return nil }
            return (anchor, snapshot)
        }
        guard let source, let measured = controller.backdrop?.atRest(measure) ?? measure() else {
            fade(controller, context: context)
            return
        }
        fly(controller, screen: screen, source: source, anchor: measured.0, snapshot: measured.1, context: context)
    }

    private func stories(in context: any UIViewControllerContextTransitioning) -> StoriesViewController? {
        context.viewController(forKey: isPresenting ? .to : .from) as? StoriesViewController
    }

    /// The window opens out of the source, or closes back into it from where the close or the drag leaves it. An open
    /// completes the presentation at once, so a close can turn it back halfway; the stories start once it has settled.
    private func fly(_ controller: StoriesViewController, screen: CGRect, source: StoriesPresentationSource,
                     anchor: StoriesPresentationSource.Anchor, snapshot: UIView, context: any UIViewControllerContextTransitioning) {
        let view = controller.view!
        let container = context.containerView
        let screenRadius = controller.presentationCornerRadius
        // A dragged story is smaller, rounder and shows more of the screen behind, its corners where the finger left them
        let drag = isPresenting ? nil : controller.dismissalWindow
        let shown = drag?.rect ?? screen
        let shownRadius = (drag != nil ? controller.dismissalCornerRadius : screenRadius) * shown.width / max(1, screen.width)
        let shownBackdrop = isPresenting ? 1 : controller.dismissalBackdrop
        let deviations = drag.map { drag in
            drag.corners.indices.map { index in
                let corner = StoriesFlight.corner(index, of: drag.rect)
                return CGPoint(x: drag.corners[index].x - corner.x, y: drag.corners[index].y - corner.y)
            }
        }
        controller.resetDismissalGeometry()
        // Even a source that stays in place under the open stories hides while the window flies over it, so it never
        // shows twice: under the opening window, and as only its picture lands
        source.hide(anchor, evenIfKept: true)
        let flight = StoriesFlight(story: view, screenSize: screen.size, picture: (snapshot as? UIImageView)?.image, backdrop: controller.backdrop,
                                   source: .init(frame: anchor.frame, radius: source.cornerRadius, backdrop: 0),
                                   open: .init(frame: shown, radius: shownRadius, backdrop: shownBackdrop),
                                   openness: isPresenting ? 0 : 1, deviations: deviations, in: container)
        flight.timeScale = controller.transitionTimeScale
        flight.showContent = { [weak controller] alpha in controller?.contentAlpha = alpha }
        // The source shows in the window as the screen showed it at rest, over what is behind it, and a pill over the
        // color it shows there
        flight.sourceColor = source.fillColor(anchor, picture: snapshot)
        if let picture = source.screenPicture { flight.picture = picture }
        controller.flight = flight
        controller.removeLeavingMorph()
        // A source drawn of parts turns into the page part by part; the page waits for the window to open to play. A page
        // still sweeping in as the stories close shows whole at once, so its parts are the ones that turn into the source's.
        if !isPresenting, !flight.isNarrow { controller.finishPageSweep() }
        let morph = flight.isNarrow ? nil : makeMorph(controller, source: source, anchor: anchor)
        guard isPresenting else {
            // Each corner's speed around the window's middle as the finger let go carries on along its way to the source
            let velocities = drag.map { drag in
                flight.progressVelocities(for: drag.velocities).map { max(-MAXIMUM_SWIPE_VELOCITY, min(MAXIMUM_SWIPE_VELOCITY, $0)) }
            } ?? Array(repeating: 0, count: 4)
            // The faster the finger, the quicker the flight, and a flick carries the window on past the source's size
            let flick = drag.map { min(1, flight.releaseSpeed(for: $0.fingerVelocity) / FLICK_SPEED) } ?? 0
            let spring = drag == nil ? STORIES_CLOSE_SPRING
                : StoriesSpring(damping: STORIES_CLOSE_SPRING.damping,
                                response: RELEASE_RESPONSE.resting + (RELEASE_RESPONSE.flicked - RELEASE_RESPONSE.resting) * Double(flick))
            let smallest = flight.isNarrow ? FLICK_SCALE.narrow : flight.isWide ? FLICK_SCALE.wide : FLICK_SCALE.other
            let depth = (1 - smallest) * max(0, (flick - FLICK_START) / (1 - FLICK_START))
            // The window's middle goes on at the finger's speed both ways, so a sideways flick bends its way
            flight.fly(to: 0, spring: spring, velocities: velocities, squash: depth, glide: drag?.fingerVelocity) { [self] in
                land(controller, flight: flight, context: context)
            }
            // The parts are handed over once the window flies back, so the frame drawn before the flight's first step
            // already shows the page's parts where they stand, never the open's last frame
            flight.morph = morph
            return
        }
        if let morph {
            flight.morph = morph
            controller.prepareMorph()
        }
        controller.setOpening(true)
        flight.fly(to: 1, spring: STORIES_OPEN_SPRING) { [weak controller, weak flight, weak container] in
            guard let controller, let flight, let container, controller.flight === flight else { return }
            flight.release(into: container, frame: screen)
            controller.flight = nil
            // What is left of the source's parts, its card, gives way to the page's own
            if let morph = flight.morph, let story = controller.view { controller.leavingMorph = morph.leave(into: story) }
            // The stories cover the source now, which shows again under them if it stays in place; a card leaves the
            // screen around it in view, so there the source stays hidden until the stories close into it
            if !controller.isCardLayout { source.reveal() }
            controller.updatePresentationAppearance()
            controller.backdrop?.show(1)
            controller.backdrop?.settle()
            controller.setOpening(false)
        }
        context.completeTransition(true)
    }

    /// The source's parts and their counterparts in the page shown, for a source drawn of parts
    private func makeMorph(_ controller: StoriesViewController, source: StoriesPresentationSource,
                           anchor: StoriesPresentationSource.Anchor) -> StoriesMorph? {
        guard let pictures = source.morphPictures, !pictures.isEmpty, let parts = source.morph else { return nil }
        // The page is measured as it stands at rest, its scene laid out for the room the copy leaves it
        controller.view.layoutIfNeeded()
        controller.view.layoutIfNeeded()
        return StoriesMorph(pictures: pictures, card: parts.makeMorphCard(in: anchor.view), sourceSize: anchor.view.bounds.size,
                            targets: controller.morphTargets(isPresented: !isPresenting))
    }

    /// The stories have closed into the source, which takes over from the picture of it they end on, where and as large
    /// as it stands, and settles. The screen behind is all back by then, so the source shows as its picture did, and the
    /// window gives way to it over a frame. The source and the window's fade start in one commit, made at once, so they
    /// play on the render server whatever the main thread does next, and the stories are taken down only after the fade.
    private func land(_ controller: StoriesViewController, flight: StoriesFlight, context: any UIViewControllerContextTransitioning) {
        controller.backdrop?.show(0)
        // The source takes over where it stands, as large as the window its picture fills: only a flicked window's scale
        // and its speed go on, never a place
        controller.presentationSource?.restore(landingFrom: flight.landingScale, velocity: flight.landingVelocity,
                                               spring: flight.isFlicked ? FLICK_LANDING : nil)
        UIView.animate(withDuration: HAND_OVER_DURATION, delay: 0, options: [.curveLinear, .beginFromCurrentState]) {
            flight.view.alpha = 0
        } completion: { _ in
            flight.view.isHidden = true
            UIView.performWithoutAnimation {
                flight.release(into: nil, frame: context.initialFrame(for: controller))
                controller.view.removeFromSuperview()
                flight.view.removeFromSuperview()
            }
            controller.flight = nil
            controller.setOpening(false)
            context.completeTransition(true)
        }
        CATransaction.flush()
    }

    /// Without the source on screen, the stories fade in from 92 % or fade out as they shrink to it, as the screen behind
    /// blurs or comes back
    private func fade(_ controller: StoriesViewController, context: any UIViewControllerContextTransitioning) {
        let view = controller.view!
        // A dragged story shrinks on from the rectangle the finger took it to
        var base = CGAffineTransform.identity
        if let drag = controller.dismissalWindow {
            let rest = view.bounds.size
            base = CGAffineTransform(translationX: drag.rect.midX - view.center.x, y: drag.rect.midY - view.center.y)
                .scaledBy(x: drag.rect.width / max(1, rest.width), y: drag.rect.height / max(1, rest.height))
        }
        let isPresenting = isPresenting
        let shownBackdrop = isPresenting ? 0 : controller.dismissalBackdrop
        if !isPresenting {
            view.layer.transform = CATransform3DIdentity
            view.transform = base
        }
        let backdrop = controller.backdrop
        let driver = StoriesFrameDriver(timeScale: controller.transitionTimeScale) { time in
            let progress = CGFloat(min(1, time / AWAY_DURATION))
            let eased = 1 - pow(1 - progress, 3)
            let shown = isPresenting ? eased : 1 - eased
            let scale = AWAY_SCALE + (1 - AWAY_SCALE) * shown
            view.alpha = shown
            view.transform = base.scaledBy(x: scale, y: scale)
            backdrop?.show(isPresenting ? eased : shownBackdrop * (1 - eased))
            return progress >= 1
        }
        driver.onEnd = { [self] in
            away = nil
            if !isPresenting { view.removeFromSuperview() }
            controller.resetDismissalGeometry()
            if isPresenting { backdrop?.settle() }
            view.alpha = 1
            context.completeTransition(true)
        }
        away = driver
        driver.start()
    }

    /// While motion is reduced, the stories crossfade over the source, which shows under them as they close, and the screen
    /// behind only dims
    private func crossfade(_ controller: StoriesViewController, source: StoriesPresentationSource?,
                          context: any UIViewControllerContextTransitioning) {
        let view = controller.view!
        if let source, let anchor = source.resolve(in: context.containerView) {
            // A pill that stays in place under full-screen stories hides around a card until the stories close
            if isPresenting { source.hide(anchor, evenIfKept: controller.isCardLayout) } else { source.restore() }
        }
        let backdrop = controller.backdrop
        backdrop?.isReduced = true
        if isPresenting { view.alpha = 0 }
        let animator = UIViewPropertyAnimator(duration: CROSSFADE_DURATION, curve: .linear) { [isPresenting] in
            view.alpha = isPresenting ? 1 : 0
            backdrop?.show(isPresenting ? 1 : 0)
        }
        animator.addCompletion { [isPresenting] _ in
            if !isPresenting { view.removeFromSuperview() }
            controller.resetDismissalGeometry()
            view.alpha = 1
            context.completeTransition(true)
        }
        animator.startAnimation()
    }

    static func deviceCornerRadius(for view: UIView) -> CGFloat {
        guard #available(iOS 26, *) else { return 0 }
        let previous = view.cornerConfiguration
        view.cornerConfiguration = .uniformCorners(radius: .containerConcentric())
        let radius = view.effectiveRadius(corner: .allCorners)
        view.cornerConfiguration = previous
        return radius
    }

    static func setCornerRadius(_ radius: CGFloat, on view: UIView) {
        if #available(iOS 26, *) { view.cornerConfiguration = .corners(radius: .fixed(radius)) }
        else { view.layer.cornerRadius = radius }
    }
}

/// One open or close of the stories, as iOS opens and closes an app. A window moves between the source's rect and
/// corners and the screen's, and flows rather than scales: each of its four corners runs its own spring, the ones in
/// the direction of travel faster, so in flight the window is a tapered quad that settles into a rectangle. All it
/// holds is drawn through the perspective of its corners: the story, filling it uniformly from its top and cropped at
/// its bottom where the window is wider than the screen's shape, and the source's picture in its middle, filling it or,
/// for a pill, exactly as at rest over the pill's color. Along its way the window has the screen's shape but over the
/// quarter of the way next to the source, where it takes the source's. The source's picture and the story crossfade
/// into each other on a clock of their own, as an app and its icon do: from the first frame of the open, and on the
/// close within its flight, timed from the landing it foresees, once the story's content is half faded out over its own
/// background, so mostly the background crossfades; the source takes over only once the window shows its picture alone.
/// The close is the open played backwards, by the same shape and the same corners' lead. A source far wider than tall,
/// such as a pill, flies as itself: the window starts and ends exactly as the source, and its height starts softly. A
/// close the finger flings, as iOS closes an app into its icon, runs the window's size on a spring of its own with the
/// finger's speed, which a flick carries past the source's size, and the source goes on with that spring from the
/// window's scale and speed, where it stands. Its middle flies to the source's on a spring of its own too, with the
/// finger's speed both ways, so a sideways flick bends its way, never past the screen's edges. The screen behind blurs,
/// dims and recedes.
@MainActor final class StoriesFlight {
    /// Where the window rests at either end of its way, and how far the screen behind has blurred there, from 0 to 1
    struct Window {
        let frame: CGRect
        let radius: CGFloat
        let backdrop: CGFloat
    }

    /// The window's corners in order, and the directions they point in from its center
    static let cornerDirections: [CGPoint] = {
        let unit = 1 / CGFloat(2).squareRoot()
        return [CGPoint(x: -unit, y: -unit), CGPoint(x: unit, y: -unit), CGPoint(x: -unit, y: unit), CGPoint(x: unit, y: unit)]
    }()

    /// Holds the window
    let view = StoriesFlightView()
    /// The window, drawn through the perspective of its corners with all it holds: the story, with its own background,
    /// and the source's picture over it, which crossfade into each other
    let clip = UIView()
    /// The source as the window shows it, over the whole window, which crossfades with the story as one: its picture,
    /// and for a narrow source its color under it
    let pictureLayer = UIView()
    /// The color a narrow source shows at rest, which fills the window under its picture
    let pictureBackground = UIView()
    /// A narrow source without its outline and rim, in the window's middle at its own size, its edge feathered, over its
    /// color
    let interior = UIImageView()
    /// The source's picture, in the window's middle: filling it, or for a narrow source at its own size over its
    /// interior, rim and all, only once the window is about the source's size
    let inside = UIImageView()
    /// The source as the screen shows it at rest
    var picture: UIImage? {
        get { inside.image }
        set { inside.image = newValue; interior.image = newValue }
    }
    /// The color a narrow source shows at rest
    var sourceColor: UIColor? { didSet { show() } }
    /// A source drawn of parts turns into the story part by part in place of its picture, laid over the story in its own
    /// space
    var morph: StoriesMorph? {
        didSet {
            oldValue?.container.removeFromSuperview()
            if let morph { clip.insertSubview(morph.container, aboveSubview: story) }
            show()
        }
    }
    /// Whether the source is far wider than tall, so the window flies as it
    let isNarrow: Bool
    /// Whether the source, not a narrow one, is wider than half the screen, as a banner is, so its picture is only as
    /// wide as the window and a flick carries the window on past it only a little
    let isWide: Bool
    private let story: UIView
    private let storyResizing: UIView.AutoresizingMask
    private let screenSize: CGSize
    /// The screen the window flies over, in its own space: the container's bounds, larger than the story around a card
    private let screenBounds: CGRect
    private let backdrop: StoriesBackdrop?
    private let source: Window
    private let open: Window
    /// Each corner's offset from its place on the open window, as a drag left it, which fades as the corner nears the
    /// source
    private let deviations: [CGPoint]
    /// How far along its way each corner is, from 0 at the source to 1 open
    private(set) var progress: [Double]
    /// Where the window's corners stand, in the order of `cornerDirections`
    private(set) var corners: [CGPoint] = []
    private var legs: [(from: Double, to: Double, spring: StoriesSpring, elapsed: TimeInterval)] = []
    /// Runs the flight this much faster, or slower below 1, as UI Lab does to record it
    var timeScale: Double = 1
    /// Whether the window flies back into the source
    private(set) var isClosing = false
    /// How much smaller than the source a flicked window ends, which it shrinks to uniformly over the quarter of the way
    /// next to the source
    private var squash: CGFloat = 0
    /// How far the window has crossfaded from the story into the source's picture, from 0 to 1: which way it goes, 1
    /// toward the picture or -1 toward the story, from what time of the flight, and the time it last moved at
    private var crossfade: StoriesFade
    /// How far a close has faded the story's content out, from 0 to 1: which way it goes, 1 out or -1 back in, from
    /// what time of the flight, and the time it last moved at
    private var contentFade = StoriesFade(share: 0, duration: CLOSE_CONTENT_FADE.longest)
    /// When the closing window lands on the source, in the flight's time, as its flight foresees it as it starts
    private(set) var foreseenLanding: TimeInterval?
    /// Whether the closing window has landed on the source, which takes over from it
    private var hasArrived = false
    /// Shows this much of the story's content over its own background, from 0 to 1
    var showContent: ((CGFloat) -> Void)? { didSet { show() } }
    /// A close the finger let go of moves the window's middle to the source's on a critically damped spring of its own,
    /// from where the finger left it and at the finger's speed: where the middle started from the source's, how fast it
    /// moved then, the spring's rate, and where it stands from the source's now and how fast it moves
    private var glide: (start: CGPoint, velocity: CGPoint, rate: CGFloat, offset: CGPoint, speed: CGPoint)?
    private var driver: StoriesFrameDriver?
    /// The window's corner radius as last drawn
    private(set) var radius: CGFloat = 0
    /// The open window's corner radius
    var openRadius: CGFloat { self.open.radius }

    /// How far along its way the window is as a whole
    var openness: Double { progress.reduce(0, +) / Double(max(1, progress.count)) }
    /// How long the current flight takes, until its slowest corner rests
    var duration: TimeInterval { legs.map { $0.spring.duration }.max() ?? 0 }

    /// The scale the source settles from as it takes over from the closing window, whose picture of it fills the window:
    /// its own size, as the window ends exactly on it, unless a flick carried the window past it
    var landingScale: CGFloat? {
        isFlicked ? scale(of: Self.size(of: corners)) : nil
    }

    /// How fast a flicked window's scale changes as the source takes over from it, per second, which the source goes on
    /// with
    var landingVelocity: CGFloat {
        guard isFlicked, !legs.isEmpty else { return 0 }
        let pace = legs.map { ($0.to - $0.from) * $0.spring.velocity(at: $0.elapsed) }.reduce(0, +) / Double(legs.count)
        let step = 0.001
        return (squashScale(at: openness + step) - squashScale(at: openness)) / CGFloat(step) * CGFloat(pace)
    }

    /// Whether a flick carries the window past the source's size
    var isFlicked: Bool { squash > 0 }

    /// Where the window's middle stands from the source's, as the closing window hands over to it
    var windowOffset: CGPoint {
        let xs = corners.map(\.x), ys = corners.map(\.y)
        guard let left = xs.min(), let right = xs.max(), let top = ys.min(), let bottom = ys.max() else { return .zero }
        return CGPoint(x: (left + right) / 2 - source.frame.midX, y: (top + bottom) / 2 - source.frame.midY)
    }

    /// Builds the flight in `container`, then takes the story into its window. The window is in the container's window
    /// first, so the story never leaves the screen's window on its way in: a story that left it would tell its controller
    /// it had disappeared, and that would show the source again under the stories.
    init(story: UIView, screenSize: CGSize, picture: UIImage?, backdrop: StoriesBackdrop?, source: Window, open: Window,
         openness: Double, deviations: [CGPoint]? = nil, in container: UIView) {
        self.story = story
        self.screenSize = screenSize
        screenBounds = container.bounds
        self.backdrop = backdrop
        self.source = source
        self.open = open
        self.deviations = deviations ?? Array(repeating: .zero, count: 4)
        progress = Array(repeating: openness, count: 4)
        isNarrow = source.frame.width > source.frame.height * NARROW_SOURCE_SHAPE && source.radius * 2 >= source.frame.height - 1
        isWide = !isNarrow && source.frame.width > screenSize.width / 2
        crossfade = StoriesFade(share: openness > 0 ? 0 : 1, duration: OPEN_CROSSFADE)
        storyResizing = story.autoresizingMask
        // The window casts no shadow: the screen behind, dimmed, blurred and receding, sets it apart
        clip.layer.anchorPoint = .zero
        clip.layer.position = .zero
        clip.clipsToBounds = true
        clip.layer.cornerCurve = .continuous
        view.addSubview(clip)
        pictureLayer.isUserInteractionEnabled = false
        clip.addSubview(pictureLayer)
        pictureBackground.isUserInteractionEnabled = false
        pictureLayer.addSubview(pictureBackground)
        for view in [interior, inside] {
            view.image = picture
            view.bounds = CGRect(origin: .zero, size: source.frame.size)
            view.isUserInteractionEnabled = false
            pictureLayer.addSubview(view)
        }
        interior.isHidden = !isNarrow
        if isNarrow {
            let mask = CALayer()
            mask.frame = interior.bounds
            mask.contents = Self.interiorMask(size: source.frame.size, radius: min(source.radius, source.frame.height / 2))
            interior.layer.mask = mask
        }
        view.frame = container.bounds
        container.addSubview(view)
        story.autoresizingMask = []
        story.transform = .identity
        story.bounds = CGRect(origin: .zero, size: screenSize)
        clip.insertSubview(story, belowSubview: pictureLayer)
        show()
    }

    /// Springs the window to `target`, 0 at the source or 1 open, each corner from where it is and at the speed it has
    /// unless given one, in ways per second, and calls `landing` once all four rest there. The corners in the direction
    /// of travel respond faster and the ones behind slower. A close given a `squash` ends that much smaller than the
    /// source, uniformly. A close given a `glide`, the speed of the window's middle in points per second, moves the
    /// middle to the source's on a critically damped spring of its own from there, with the corners' lead around it.
    /// The story crossfades into the source's picture before a close lands, its content faded out first, timed from the
    /// landing its flight foresees, and the picture into the whole story from the first frame of an open; a flight that
    /// turns back turns each fade back from where it is.
    func fly(to target: Double, spring: StoriesSpring, velocities: [Double]? = nil, squash: CGFloat = 0,
             glide velocity: CGPoint? = nil, landing: @escaping () -> Void) {
        let speeds = velocities ?? legs.map { ($0.to - $0.from) * $0.spring.velocity(at: $0.elapsed) }
        let destination = target >= 0.5 ? open.frame : source.frame
        let center = corners.reduce(CGPoint.zero) { CGPoint(x: $0.x + $1.x / 4, y: $0.y + $1.y / 4) }
        var direction = CGPoint(x: destination.midX - center.x, y: destination.midY - center.y)
        let length = (direction.x * direction.x + direction.y * direction.y).squareRoot()
        direction = length > 1 ? CGPoint(x: direction.x / length, y: direction.y / length) : .zero
        let middle = windowCenter
        isClosing = target < openness
        self.squash = isClosing ? min(1, max(0, squash)) : 0
        if let velocity, isClosing {
            let start = CGPoint(x: middle.x - source.frame.midX, y: middle.y - source.frame.midY)
            // The speed toward the source and the speed across the way are each held to as many ways per second as the
            // corners' speed, on a way at least half the screen long
            let length = hypot(start.x, start.y), limit = CGFloat(MAXIMUM_SWIPE_VELOCITY) * max(length, screenSize.height / 2)
            let toward = length > 1 ? CGPoint(x: -start.x / length, y: -start.y / length) : .zero
            let along = velocity.x * toward.x + velocity.y * toward.y
            let across = CGPoint(x: velocity.x - along * toward.x, y: velocity.y - along * toward.y)
            let acrossSpeed = hypot(across.x, across.y), share = acrossSpeed > limit ? limit / acrossSpeed : 1
            let heldAlong = min(limit, max(-limit, along))
            var held = CGPoint(x: heldAlong * toward.x + across.x * share, y: heldAlong * toward.y + across.y * share)
            // A wide window goes up and down only along its way, whose edges close in on the source: a middle on a spring
            // of its own would reach the source's while the window is still tall, and stretch the window past the source
            var from = start
            if isWide { (from.y, held.y) = (0, 0) }
            glide = (from, held, CGFloat(2 * Double.pi / spring.response), from, held)
        } else {
            glide = nil
        }
        let leadShare = isNarrow ? NARROW_CORNER_LEAD : CORNER_LEAD
        legs = progress.indices.map { index in
            let lead = Self.cornerDirections[index].x * direction.x + Self.cornerDirections[index].y * direction.y
            var corner = StoriesSpring(damping: spring.damping, response: spring.response * (1 - leadShare * Double(lead)))
            let span = target - progress[index]
            let speed = speeds.indices.contains(index) ? speeds[index] : 0
            corner.initialVelocity = abs(span) > 0.0001 ? speed / span : 0
            return (progress[index], target, corner, 0)
        }
        hasArrived = false
        foreseenLanding = isClosing ? foreseeLanding() : nil
        if let landing = foreseenLanding {
            // Both fades fit into the flight from its first frame, so the window lands already as the source: the
            // content fades out, and from when it is half gone the story crossfades into the picture. A fade already
            // under way goes on from where it is.
            let content = min(CLOSE_CONTENT_FADE.longest, max(CLOSE_CONTENT_FADE.shortest, CLOSE_CONTENT_FADE.share * landing))
            var cross = min(CLOSE_CROSSFADE.longest, max(CLOSE_CROSSFADE.shortest, CLOSE_CROSSFADE.share * landing))
            if content / 2 + cross > CLOSE_CROSSFADE.end * landing {
                cross = max(CLOSE_CROSSFADE.shortest, CLOSE_CROSSFADE.end * landing - content / 2)
            }
            let halfway = max(0, 0.5 - contentFade.share) * content
            let isMidway = crossfade.share > 0 && crossfade.share < 1
            contentFade.restart(toward: 1, from: 0, over: content)
            crossfade.restart(toward: 1, from: isMidway ? 0 : halfway, over: cross)
        } else {
            contentFade.restart(toward: -1, from: 0)
            crossfade.restart(toward: -1, from: 0)
        }
        driver?.stop()
        let driver = StoriesFrameDriver(timeScale: timeScale) { [weak self] time in self?.update(at: time) ?? true }
        driver.onEnd = { [weak self] in
            self?.driver = nil
            landing()
        }
        self.driver = driver
        driver.start()
    }

    /// Draws the current flight `time` seconds in, and tells whether the window is in place. It is once every corner
    /// stands within half a point of its place and hardly moves: the rest of the springs' tails is too small to see, so
    /// the window takes its place then rather than waiting for them. A closing window lands only once it has faded into
    /// the source's picture, resting on the source until then.
    @discardableResult
    func update(at time: TimeInterval) -> Bool {
        guard !legs.isEmpty else { return true }
        let hasLanded = move(to: time)
        let isInPlace = isWindowInPlace(drawnCorners(), at: time)
        // The fades run on the flight's clock, however fast the window moves
        crossfade.move(to: time)
        contentFade.move(to: time)
        // The open window settles exactly on the screen; the closing one hands over from where it is
        if (isInPlace && !isClosing) || hasLanded {
            for index in legs.indices { progress[index] = legs[index].to }
            if hasLanded { glide?.offset = .zero }
        }
        let faded: Double = isClosing ? 1 : 0
        let isDone = (isInPlace || hasLanded) && crossfade.share == faded && contentFade.share == faded
        hasArrived = isClosing && isDone
        show()
        return isDone
    }

    /// Moves the corners and the window's middle on to `time` of the flight, and tells whether all of them rest
    private func move(to time: TimeInterval) -> Bool {
        var hasLanded = true
        for index in legs.indices {
            let leg = legs[index]
            let isResting = time >= leg.spring.duration
            hasLanded = hasLanded && isResting
            legs[index].elapsed = time
            progress[index] = leg.from + (leg.to - leg.from) * (isResting ? 1 : leg.spring.value(at: time))
        }
        if let glide {
            // The middle springs to the source's, critically damped: from where it started, at the speed it had
            let decay = exp(-glide.rate * CGFloat(time))
            let move = { (start: CGFloat, velocity: CGFloat) -> (offset: CGFloat, speed: CGFloat) in
                let pace = velocity + glide.rate * start
                return ((start + pace * CGFloat(time)) * decay, (velocity - glide.rate * pace * CGFloat(time)) * decay)
            }
            let x = move(glide.start.x, glide.velocity.x), y = move(glide.start.y, glide.velocity.y)
            let isResting = hypot(x.offset, y.offset) < 0.1 && hypot(x.speed, y.speed) < 1
            hasLanded = hasLanded && isResting
            self.glide?.offset = isResting ? .zero : CGPoint(x: x.offset, y: y.offset)
            self.glide?.speed = isResting ? .zero : CGPoint(x: x.speed, y: y.speed)
        }
        return hasLanded
    }

    /// Whether the window drawn on `corners` at `time` of the flight is in place: every corner close to its place, and
    /// slow, and its middle slow
    private func isWindowInPlace(_ corners: [CGPoint], at time: TimeInterval) -> Bool {
        let place = isClosing ? CLOSE_IN_PLACE : OPEN_IN_PLACE
        if let glide, Double(hypot(glide.speed.x, glide.speed.y)) >= place.speed { return false }
        return legs.indices.allSatisfy { index in
            let leg = legs[index]
            let goal = cornerPosition(index, at: leg.to, center: straightCenter(at: leg.to), mean: leg.to)
            let way = cornerPosition(index, at: 1, center: straightCenter(at: 1), mean: 1)
            let start = cornerPosition(index, at: 0, center: straightCenter(at: 0), mean: 0)
            let length = ((way.x - start.x) * (way.x - start.x) + (way.y - start.y) * (way.y - start.y)).squareRoot()
            let speed = abs((leg.to - leg.from) * leg.spring.velocity(at: time)) * Double(length)
            return abs(corners[index].x - goal.x) < place.distance && abs(corners[index].y - goal.y) < place.distance
                && speed < place.speed
        }
    }

    /// When the window will land on the source, in the flight's time: its flight run ahead without drawing, until the
    /// window is in place or all of it rests
    private func foreseeLanding() -> TimeInterval {
        let saved = (progress, legs, glide)
        defer { (progress, legs, glide) = saved }
        var time: TimeInterval = 0
        while time < LANDING_FORESIGHT.limit {
            if move(to: time) || isWindowInPlace(drawnCorners(), at: time) { return time }
            time += LANDING_FORESIGHT.step
        }
        return time
    }

    /// The speed along its way each corner would need, in ways per second, to move at `velocities`, in points per second
    /// at the open window, around the window's middle: the middle's own speed is the glide's, which a close goes on with
    func progressVelocities(for velocities: [CGPoint]) -> [Double] {
        let count = CGFloat(max(1, velocities.count))
        let middle = velocities.reduce(CGPoint.zero) { CGPoint(x: $0.x + $1.x / count, y: $0.y + $1.y / count) }
        let step = 0.01
        let end = windowSize(at: 1), before = windowSize(at: 1 - step)
        return velocities.indices.map { index in
            // How fast the corner moves away from the middle as the window grows along its way
            let direction = Self.cornerDirections[index]
            let along = CGPoint(x: (end.width - before.width) / 2 / CGFloat(step) * (direction.x < 0 ? -1 : 1),
                                y: (end.height - before.height) / 2 / CGFloat(step) * (direction.y < 0 ? -1 : 1))
            let squared = along.x * along.x + along.y * along.y
            guard squared > 1 else { return 0 }
            let relative = CGPoint(x: velocities[index].x - middle.x, y: velocities[index].y - middle.y)
            return Double((relative.x * along.x + relative.y * along.y) / squared)
        }
    }

    /// How fast a finger moving at `velocity`, in points per second, goes toward the source or down, whichever is faster
    func releaseSpeed(for velocity: CGPoint) -> CGFloat {
        guard !corners.isEmpty else { return 0 }
        let center = corners.reduce(CGPoint.zero) { CGPoint(x: $0.x + $1.x / 4, y: $0.y + $1.y / 4) }
        let toward = CGPoint(x: source.frame.midX - center.x, y: source.frame.midY - center.y)
        let distance = (toward.x * toward.x + toward.y * toward.y).squareRoot()
        let speed = distance > 1 ? (velocity.x * toward.x + velocity.y * toward.y) / distance : 0
        return max(0, speed, velocity.y)
    }

    /// Ends the flight with the story at rest at `frame`, in `container` if one is given
    func release(into container: UIView?, frame: CGRect) {
        driver?.stop()
        driver = nil
        morph?.releaseStoryParts()
        story.transform = .identity
        story.alpha = 1
        showContent?(1)
        story.autoresizingMask = storyResizing
        story.frame = frame
        if let container {
            container.addSubview(story)
            view.removeFromSuperview()
        }
    }

    /// The window `openness` along its way, were all its corners there, on the straight way between the source and the
    /// open window. A flicked window shrinks past the source's size uniformly, as a whole.
    func frame(at openness: Double) -> CGRect {
        let full = windowSize(at: openness), squashed = squashScale(at: self.openness)
        let size = CGSize(width: full.width * squashed, height: full.height * squashed)
        let center = straightCenter(at: openness)
        let top = isWide ? wideTop(at: openness) + full.height * (1 - squashed) / 2 : center.y - size.height / 2
        return CGRect(x: center.x - size.width / 2, y: top, width: size.width, height: size.height)
    }

    /// A mask over a narrow source's picture of `size`, rounded by `radius`, that shows everything inside its rim, the
    /// label and the icon whole, and fades out over the feather toward the rim
    private static func interiorMask(size: CGSize, radius: CGFloat) -> CGImage? {
        let rim = CGFloat(PILL_RIM)
        let inner = CGRect(origin: .zero, size: size).insetBy(dx: rim, dy: rim)
        guard inner.width > 0, inner.height > 0 else { return nil }
        let feather = min(PILL_INTERIOR.feather, inner.width / 2, inner.height / 2)
        let steps = max(1, Int((feather * 4).rounded(.up)))
        let format = UIGraphicsImageRendererFormat.preferred()
        format.opaque = false
        return UIGraphicsImageRenderer(size: size, format: format).image { context in
            let cg = context.cgContext
            cg.setBlendMode(.copy)
            // Capsules ever further inside the rim, each more opaque, the innermost fully
            for step in 0...steps {
                let inset = feather * CGFloat(step) / CGFloat(steps)
                let shape = inner.insetBy(dx: inset, dy: inset)
                cg.setFillColor(UIColor(white: 0, alpha: CGFloat(step) / CGFloat(steps)).cgColor)
                cg.addPath(UIBezierPath(roundedRect: shape, cornerRadius: max(0, radius - rim - inset)).cgPath)
                cg.fillPath()
            }
        }.cgImage
    }

    /// The size of the rectangle a window with these corners is drawn as: its edges' average lengths, so the content
    /// mapped onto the corners keeps its proportions
    private static func size(of corners: [CGPoint]) -> CGSize {
        guard corners.count == 4 else { return .zero }
        let length = { (a: CGPoint, b: CGPoint) in ((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y)).squareRoot() }
        return CGSize(width: (length(corners[0], corners[1]) + length(corners[2], corners[3])) / 2,
                      height: (length(corners[0], corners[2]) + length(corners[1], corners[3])) / 2)
    }

    /// The window's middle `openness` along the straight way between the source and the open window
    private func straightCenter(at openness: Double) -> CGPoint {
        let a = source.frame, b = open.frame, way = CGFloat(openness)
        return CGPoint(x: a.midX + (b.midX - a.midX) * way, y: a.midY + (b.midY - a.midY) * way)
    }

    /// The window's middle now: on the straight way, or where a released close has carried it
    private var windowCenter: CGPoint {
        guard let glide else { return straightCenter(at: openness) }
        return CGPoint(x: source.frame.midX + glide.offset.x, y: source.frame.midY + glide.offset.y)
    }

    /// The window's size `openness` along its way, out of the source or back into it: it grows from the source's size to
    /// the screen's and takes the screen's shape over the first quarter of its way, but for a wide window, whose edges go
    /// straight. Out of a narrow source, its width grows steadily and its height starts softly, then catches up.
    private func windowSize(at openness: Double) -> CGSize {
        let a = source.frame, b = open.frame
        let width = a.width + (b.width - a.width) * CGFloat(openness)
        // A narrow window never gets smaller than the source, however its corners spring past it
        if isNarrow { return CGSize(width: max(a.width, width), height: narrowHeight(at: max(0, openness))) }
        return CGSize(width: width, height: width * windowShape(at: openness))
    }

    /// A wide window's top `openness` along its way: straight from the source's to the open window's, so that its edges
    /// only ever close in on the source or open out from it
    private func wideTop(at openness: Double) -> CGFloat {
        source.frame.minY + (open.frame.minY - source.frame.minY) * CGFloat(openness)
    }

    /// A window's height against its width `openness` along its way: the source's, turning into the screen's over the
    /// quarter of the way next to the source, or a wide window's as its edges go straight
    private func windowShape(at openness: Double) -> CGFloat {
        let sourceShape = source.frame.height / max(1, source.frame.width), screenShape = screenSize.height / max(1, screenSize.width)
        let shape = sourceShape + (screenShape - sourceShape) * smoothStep(openness / ASPECT_BLEND)
        guard isWide else { return shape }
        // A wide window's bottom goes straight from the source's to the open window's, as its top does, so the window
        // grows only as fast as the parts inside it go their ways, and its edges only ever close in on the source or open
        // out from it, wherever the source stands
        let width = max(1, source.frame.width + (open.frame.width - source.frame.width) * CGFloat(openness))
        let bottom = source.frame.maxY + (open.frame.maxY - source.frame.maxY) * CGFloat(min(1, max(0, openness)))
        return (bottom - wideTop(at: openness)) / width
    }

    /// The size of the rectangle a window with these corners is drawn as, mapped onto them: as large as their edges are
    /// long on average and, but for a narrow window, exactly in the shape the window has at this point of its way, so
    /// once it has the screen's shape the whole story fills it, as large as it on both sides
    private func drawnSize(of corners: [CGPoint]) -> CGSize {
        let edges = Self.size(of: corners)
        guard !isNarrow else { return edges }
        let shape = windowShape(at: openness)
        let width = (edges.width * edges.height / max(0.0001, shape)).squareRoot()
        return CGSize(width: width, height: width * shape)
    }

    /// A narrow window's height `openness` along its way: over the quarter of the way next to the source it keeps the
    /// source's proportions, a little taller further out, so it starts softly; then it runs on to the open window's
    /// height on a curve that meets the way's own pace at the end
    private func narrowHeight(at openness: Double) -> CGFloat {
        let a = source.frame, b = open.frame
        let shape = Double(a.height / max(1, a.width)), part = NARROW_HEIGHT_START.way, extra = NARROW_HEIGHT_START.extra
        let width = { (way: Double) in Double(a.width + (b.width - a.width) * CGFloat(way)) }
        guard openness > part else { return CGFloat(width(openness) * shape * (1 + extra * Double(smoothStep(openness / part)))) }
        let start = Double(a.height), end = Double(b.height)
        guard openness < 1 else { return CGFloat(end + (end - start) * (openness - 1)) }
        // The cubic Hermite curve from the end of the soft start, at its pace, to the open window, at the way's
        let joint = width(part) * shape * (1 + extra), pace = Double(b.width - a.width) * shape * (1 + extra), length = 1 - part
        let s = (openness - part) / length
        let h00 = 2 * s * s * s - 3 * s * s + 1, h10 = s * s * s - 2 * s * s + s
        let h01 = -2 * s * s * s + 3 * s * s, h11 = s * s * s - s * s
        return CGFloat(h00 * joint + h10 * length * pace + h01 * end + h11 * length * (end - start))
    }

    /// How much of its size a flicked window keeps `openness` along its way: all of it but over the quarter of the way
    /// next to the source, where it shrinks to the squashed size, and goes on getting smaller as it arrives
    private func squashScale(at openness: Double) -> CGFloat {
        guard squash > 0 else { return 1 }
        let left = 1 - CGFloat(min(1, max(0, openness)) / ASPECT_BLEND)
        return 1 - squash * max(0, left) * max(0, left)
    }

    /// How far along its way the corner `index` is drawn. A narrow window brings its corners in line as it nears the
    /// quarter of the way next to the source, and keeps them so there, so it has the source's proportions, never a taper.
    private func drawnProgress(_ index: Int) -> Double {
        guard isNarrow else { return progress[index] }
        let mean = openness
        return mean + (progress[index] - mean) * Double(smoothStep((mean - ASPECT_BLEND) / ASPECT_BLEND))
    }

    /// How large `size` is against the source: the larger of its width's and its height's shares of the source's
    private func scale(of size: CGSize) -> CGFloat {
        max(size.width / max(1, source.frame.width), size.height / max(1, source.frame.height))
    }

    private func smoothStep(_ x: Double) -> CGFloat {
        let x = CGFloat(min(1, max(0, x)))
        return x * x * (3 - 2 * x)
    }

    /// Where the corner `index` stands `openness` along its way, on a window whose middle stands at `center` as it is
    /// `mean` along its way as a whole, the window's now unless given. A corner ahead of the whole window stands as much
    /// further along the straight way between the source and the open window.
    private func cornerPosition(_ index: Int, at openness: Double, center: CGPoint? = nil, mean: Double? = nil) -> CGPoint {
        let middle = center ?? windowCenter
        let ahead = straightCenter(at: openness), whole = straightCenter(at: mean ?? self.openness)
        let full = windowSize(at: openness), squashed = squashScale(at: self.openness)
        let size = CGSize(width: full.width * squashed, height: full.height * squashed)
        // A wide window's top goes straight along its way, and a flick squashes the window about its middle
        let top = isWide ? wideTop(at: openness) + full.height * (1 - squashed) / 2 : middle.y + ahead.y - whole.y - size.height / 2
        let corner = Self.corner(index, of: CGRect(x: middle.x + ahead.x - whole.x - size.width / 2, y: top,
                                                   width: size.width, height: size.height))
        // Where the finger left the corner, which matters less the nearer the source, and not at all once the window
        // has the source's shape
        let deviation = deviations[index], fade = smoothStep((openness - ASPECT_BLEND) / (1 - ASPECT_BLEND))
        return CGPoint(x: corner.x + deviation.x * fade, y: corner.y + deviation.y * fade)
    }

    /// Where the window's corners are drawn: each where its way has taken it, all moved back together where a released
    /// close would carry them past the screen's edges. The screen is the whole container, which around a card is larger
    /// than the story and starts away from its corner.
    private func drawnCorners() -> [CGPoint] {
        let corners = progress.indices.map { cornerPosition($0, at: drawnProgress($0)) }
        guard glide != nil else { return corners }
        let xs = corners.map(\.x), ys = corners.map(\.y)
        guard let left = xs.min(), let right = xs.max(), let top = ys.min(), let bottom = ys.max() else { return corners }
        let back = { (low: CGFloat, high: CGFloat, start: CGFloat, end: CGFloat) -> CGFloat in
            guard high - low < end - start else { return 0 }
            return low < start ? start - low : high > end ? end - high : 0
        }
        let shift = CGPoint(x: back(left, right, screenBounds.minX, screenBounds.maxX),
                            y: back(top, bottom, screenBounds.minY, screenBounds.maxY))
        return corners.map { CGPoint(x: $0.x + shift.x, y: $0.y + shift.y) }
    }

    static func corner(_ index: Int, of rect: CGRect) -> CGPoint {
        CGPoint(x: index % 2 == 0 ? rect.minX : rect.maxX, y: index < 2 ? rect.minY : rect.maxY)
    }

    private func show() {
        let openness = openness
        corners = drawnCorners()
        // The window is drawn as a rectangle as large as its corners stand apart, mapped onto them, so it is never
        // stretched, only drawn in perspective
        let size = drawnSize(of: corners)
        let transform = storiesQuadTransform(from: CGRect(origin: .zero, size: size), to: corners)
        if isNarrow {
            // A narrow window is a capsule until it is taller than the open window's corners are round, and has their
            // radius from there: its corners are as round as they can be all the way. Where the open window's corners
            // are square, the capsule's roundness goes with the way.
            let reach = max(open.radius, source.frame.height / 2 * CGFloat(1 - min(1, max(0, openness))))
            radius = min(size.height / 2, size.width / 2, reach)
        } else {
            radius = min(max(0, source.radius + (open.radius - source.radius) * CGFloat(openness)), min(size.width, size.height) / 2)
        }
        clip.layer.transform = CATransform3DIdentity
        clip.bounds = CGRect(origin: .zero, size: size)
        clip.layer.transform = transform
        StoriesTransition.setCornerRadius(radius, on: clip)
        // The story fills the window uniformly from its top, centered across, as iOS shows an app in its window: a window
        // wider than the screen's shape crops the story's bottom, a taller one its sides evenly, and nothing ever shows
        // beside it. Like all the window holds, it is drawn through the window's perspective.
        let storyScale = max(size.width / max(1, screenSize.width), size.height / max(1, screenSize.height))
        story.transform = .identity
        story.bounds = CGRect(origin: .zero, size: screenSize)
        story.center = CGPoint(x: size.width / 2, y: screenSize.height * storyScale / 2)
        story.transform = CGAffineTransform(scaleX: storyScale, y: storyScale)
        if let container = morph?.container {
            container.transform = .identity
            container.bounds = story.bounds
            container.center = story.center
            container.transform = story.transform
        }
        clip.alpha = 1
        // The source's picture stands in the window's middle, as iOS shows an app's icon in its window: a small card's
        // fills the window, cropped by it, a wide one's, such as a banner's, is as wide as the window, so its content
        // never grows far past its size, and a pill shows exactly as at rest over its color, at its own size, uniformly
        // smaller only in a window smaller than it; at the source each is the source itself. The story and the picture
        // crossfade into each other, easing in and out.
        let fill = scale(of: size)
        let fit = min(1, size.width / max(1, source.frame.width), size.height / max(1, source.frame.height))
        let shown = isNarrow ? fit : isWide ? size.width / max(1, source.frame.width) : fill
        for view in [interior, inside] {
            view.transform = CGAffineTransform(scaleX: shown, y: shown)
            view.center = CGPoint(x: size.width / 2, y: size.height / 2)
        }
        pictureLayer.frame = CGRect(origin: .zero, size: size)
        pictureBackground.frame = pictureLayer.bounds
        pictureBackground.backgroundColor = isNarrow ? sourceColor : nil
        // A narrow source shows without its outline and rim while the window is well larger than it, so neither shows
        // as a band across the window, and whole as the window comes to its size, by the time it hands over at the latest
        let whole = (PILL_INTERIOR.interior - fill) / (PILL_INTERIOR.interior - PILL_INTERIOR.full)
        inside.alpha = !isNarrow || hasArrived ? 1 : min(1, max(0, whole))
        let picture = smoothStep(crossfade.share)
        if let morph {
            // The source's parts stand in for its picture over the whole story, and say how much of its content shows
            pictureLayer.alpha = 0
            story.alpha = 1
            let mapping = morphMapping(transform, storyScale: storyScale, size: size)
            let squashed = squashScale(at: openness), frame = source.frame
            let sourceRect = CGRect(x: frame.midX - frame.width * squashed / 2, y: frame.midY - frame.height * squashed / 2,
                                    width: frame.width * squashed, height: frame.height * squashed)
            let visible = CGRect(x: screenSize.width / 2 - size.width / storyScale / 2, y: 0,
                                 width: size.width / storyScale, height: size.height / storyScale)
            showContent?(morph.apply(progress: openness, isOpening: !isClosing, sourceRect: sourceRect, restFrame: open.frame,
                                     storyWidth: screenSize.width, visible: visible, mapping: mapping))
        } else {
            pictureLayer.alpha = picture
            story.alpha = 1 - picture
            // Closing, the story's content fades out first, over its own background, easing out so it shows at once
            showContent?(1 - storiesEaseOut(CGFloat(contentFade.share)))
        }
        backdrop?.show(open.backdrop * CGFloat(min(1, max(0, openness))))
    }

    /// How the window, drawn by `transform` from its own space `size` large with the story in it `storyScale` times its
    /// size from its top, carries the story's own space onto the screen
    private func morphMapping(_ transform: CATransform3D, storyScale: CGFloat, size: CGSize) -> StoriesMorphMapping {
        let width = size.width, storyWidth = screenSize.width, scale = max(0.0001, storyScale)
        let t = transform
        return StoriesMorphMapping(
            toScreen: { point in
                let x = width / 2 + scale * (point.x - storyWidth / 2), y = scale * point.y
                let w = x * t.m14 + y * t.m24 + t.m44
                return CGPoint(x: (x * t.m11 + y * t.m21 + t.m41) / w, y: (x * t.m12 + y * t.m22 + t.m42) / w)
            },
            toStory: { point in
                // The point of the window's own space the transform draws at `point`
                let a = t.m11 - point.x * t.m14, b = t.m21 - point.x * t.m24, c = point.x * t.m44 - t.m41
                let d = t.m12 - point.y * t.m14, e = t.m22 - point.y * t.m24, f = point.y * t.m44 - t.m42
                let determinant = a * e - b * d
                guard abs(determinant) > 1e-12 else { return point }
                let x = (c * e - b * f) / determinant, y = (a * f - c * d) / determinant
                return CGPoint(x: (x - width / 2) / scale + storyWidth / 2, y: y / scale)
            })
    }
}

/// The projective transform that maps `rect`, in a layer's own space around its anchor, onto `quad` (top left, top
/// right, bottom left, bottom right) in the same space: the homography of the rectangle onto the quad
func storiesQuadTransform(from rect: CGRect, to quad: [CGPoint]) -> CATransform3D {
    guard quad.count == 4, rect.width > 0, rect.height > 0 else { return CATransform3DIdentity }
    let p0 = quad[0], p1 = quad[1], p2 = quad[2], p3 = quad[3]
    let dx1 = p1.x - p3.x, dx2 = p2.x - p3.x, dx3 = p0.x - p1.x + p3.x - p2.x
    let dy1 = p1.y - p3.y, dy2 = p2.y - p3.y, dy3 = p0.y - p1.y + p3.y - p2.y
    let det = dx1 * dy2 - dx2 * dy1
    var g: CGFloat = 0, h: CGFloat = 0
    if abs(dx3) > 1e-9 || abs(dy3) > 1e-9, abs(det) > 1e-9 {
        g = (dx3 * dy2 - dx2 * dy3) / det
        h = (dx1 * dy3 - dx3 * dy1) / det
    }
    // The unit square onto the quad, then the rectangle onto the unit square
    let a = p1.x - p0.x + g * p1.x, b = p2.x - p0.x + h * p2.x, c = p0.x
    let d = p1.y - p0.y + g * p1.y, e = p2.y - p0.y + h * p2.y, f = p0.y
    let x0 = rect.minX / rect.width, y0 = rect.minY / rect.height
    let w = 1 - g * x0 - h * y0
    var transform = CATransform3DIdentity
    transform.m11 = a / rect.width / w
    transform.m21 = b / rect.height / w
    transform.m41 = (c - a * x0 - b * y0) / w
    transform.m12 = d / rect.width / w
    transform.m22 = e / rect.height / w
    transform.m42 = (f - d * x0 - e * y0) / w
    transform.m14 = g / rect.width / w
    transform.m24 = h / rect.height / w
    transform.m44 = 1
    return transform
}

/// The stories under the finger: each corner of the window chases its place on the dragged rectangle with its own
/// spring, the ones nearest the finger faster, so the window flows after the finger as it does when it opens and closes
@MainActor final class StoriesDragWindow {
    private weak var view: UIView?
    /// The window at rest, in its superview
    let rest: CGRect
    private(set) var target: CGRect
    private(set) var corners: [CGPoint]
    /// How fast each corner moves, in points per second
    private(set) var velocities: [CGPoint] = Array(repeating: .zero, count: 4)
    /// How fast the finger moves, in points per second
    var fingerVelocity: CGPoint = .zero
    /// Called with how large the window is now, from 1 at rest
    var onDraw: ((CGFloat) -> Void)?
    /// Runs the window's motion this much faster, or slower below 1, as UI Lab does to record it
    var timeScale: Double = 1
    private var finger: CGPoint
    private var driver: StoriesFrameDriver?
    private var lastTime: TimeInterval = 0
    private var onRest: (() -> Void)?

    init(view: UIView) {
        self.view = view
        rest = view.frame
        target = rest
        finger = CGPoint(x: rest.midX, y: rest.midY)
        corners = (0..<4).map { StoriesFlight.corner($0, of: view.frame) }
    }

    /// The window flows toward `target`, led by the corners nearest `finger`
    func follow(_ target: CGRect, finger: CGPoint) {
        self.target = target
        if finger.x.isFinite, finger.y.isFinite { self.finger = finger }
        start()
    }

    /// The window flows back to rest, its middle at the finger's speed, held to as many ways per second as a close's,
    /// and its corners around it at their own, and `completion` runs once all its corners are there
    func springBack(then completion: @escaping () -> Void) {
        let count = CGFloat(max(1, velocities.count))
        let middle = velocities.reduce(CGPoint.zero) { CGPoint(x: $0.x + $1.x / count, y: $0.y + $1.y / count) }
        let center = corners.reduce(CGPoint.zero) { CGPoint(x: $0.x + $1.x / count, y: $0.y + $1.y / count) }
        let limit = CGFloat(MAXIMUM_SWIPE_VELOCITY) * hypot(rest.midX - center.x, rest.midY - center.y)
        let speed = hypot(fingerVelocity.x, fingerVelocity.y), share = speed > limit ? limit / max(1, speed) : 1
        let carried = CGPoint(x: fingerVelocity.x * share, y: fingerVelocity.y * share)
        velocities = velocities.map { CGPoint(x: $0.x - middle.x + carried.x, y: $0.y - middle.y + carried.y) }
        target = rest
        onRest = completion
        start()
    }

    /// Holds the window where it is, as a close takes it from here
    func freeze() {
        driver?.stop()
        driver = nil
    }

    /// Moves the corners on to `time` since the window started flowing, draws them, and tells whether they rest on the
    /// target after a spring back
    @discardableResult
    func step(to time: TimeInterval) -> Bool {
        let interval = min(1.0 / 20, max(0, time - lastTime))
        lastTime = time
        let center = corners.reduce(CGPoint.zero) { CGPoint(x: $0.x + $1.x / 4, y: $0.y + $1.y / 4) }
        var toFinger = CGPoint(x: finger.x - center.x, y: finger.y - center.y)
        let length = (toFinger.x * toFinger.x + toFinger.y * toFinger.y).squareRoot()
        toFinger = length > 1 ? CGPoint(x: toFinger.x / length, y: toFinger.y / length) : .zero
        let steps = max(1, Int((interval * 240).rounded(.up)))
        let step = CGFloat(interval) / CGFloat(steps)
        var isResting = true
        for index in corners.indices {
            let direction = StoriesFlight.cornerDirections[index]
            let lead = Double(direction.x * toFinger.x + direction.y * toFinger.y)
            let omega = CGFloat(2 * Double.pi / (DRAG_RESPONSE * (1 - CORNER_LEAD * lead)))
            let goal = StoriesFlight.corner(index, of: target)
            var position = corners[index], velocity = velocities[index]
            for _ in 0..<steps {
                let acceleration = CGPoint(x: omega * omega * (goal.x - position.x) - 2 * DRAG_DAMPING * omega * velocity.x,
                                           y: omega * omega * (goal.y - position.y) - 2 * DRAG_DAMPING * omega * velocity.y)
                velocity = CGPoint(x: velocity.x + acceleration.x * step, y: velocity.y + acceleration.y * step)
                position = CGPoint(x: position.x + velocity.x * step, y: position.y + velocity.y * step)
            }
            corners[index] = position
            velocities[index] = velocity
            isResting = isResting && abs(goal.x - position.x) < 0.5 && abs(goal.y - position.y) < 0.5
                && abs(velocity.x) < 5 && abs(velocity.y) < 5
        }
        if isResting, onRest != nil { corners = (0..<4).map { StoriesFlight.corner($0, of: target) } }
        draw()
        return isResting && onRest != nil
    }

    func stop() {
        driver?.stop()
        driver = nil
        onRest = nil
    }

    private func start() {
        guard driver == nil else { return }
        lastTime = 0
        let driver = StoriesFrameDriver(timeScale: timeScale) { [weak self] time in self?.step(to: time) ?? true }
        driver.onEnd = { [weak self] in
            guard let self else { return }
            self.driver = nil
            let completion = onRest
            onRest = nil
            completion?()
        }
        self.driver = driver
        driver.start()
    }

    private func draw() {
        guard let view else { return }
        let size = rest.size
        let center = CGPoint(x: rest.midX, y: rest.midY)
        view.layer.transform = storiesQuadTransform(from: CGRect(x: -size.width / 2, y: -size.height / 2, width: size.width, height: size.height),
                                                    to: corners.map { CGPoint(x: $0.x - center.x, y: $0.y - center.y) })
        let width = (corners[1].x - corners[0].x + corners[3].x - corners[2].x) / 2
        onDraw?(width / max(1, size.width))
    }
}

/// Lets touches through to the story in the window, so it can be closed while it still opens
final class StoriesFlightView: UIView {
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        return hit === self ? nil : hit
    }
}

/// Calls `frame` on every frame of the display with the time the motion has run, until it tells that it has ended. A
/// frame that comes late moves the motion on by a thirtieth of a second at most, so a slow frame, such as the first one
/// of a heavy page, slows the motion down rather than skipping part of it.
@MainActor final class StoriesFrameDriver {
    var onEnd: (() -> Void)?
    /// Runs the motion this much faster, or slower below 1, as UI Lab does to record it; 1 in the app
    private let timeScale: Double
    private let frame: (TimeInterval) -> Bool
    private var link: CADisplayLink?
    private var lastTimestamp: CFTimeInterval?
    /// How long the motion has run
    private(set) var elapsed: TimeInterval = 0

    init(timeScale: Double = 1, _ frame: @escaping (TimeInterval) -> Bool) {
        self.timeScale = timeScale
        self.frame = frame
    }

    func start() {
        guard link == nil else { return }
        lastTimestamp = nil
        let link = CADisplayLink(target: StoriesFrameTarget(driver: self), selector: #selector(StoriesFrameTarget.tick(_:)))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    func stop() {
        link?.invalidate()
        link = nil
    }

    /// Moves the motion on to the frame the display shows at `timestamp`, and ends it once it has ended
    func step(timestamp: CFTimeInterval) {
        if let lastTimestamp {
            elapsed += min(MAXIMUM_FRAME_STEP, max(0, timestamp - lastTimestamp)) * timeScale
        }
        lastTimestamp = timestamp
        guard frame(elapsed) else { return }
        stop()
        let end = onEnd
        onEnd = nil
        end?()
    }
}

@MainActor private final class StoriesFrameTarget: NSObject {
    weak var driver: StoriesFrameDriver?
    init(driver: StoriesFrameDriver) { self.driver = driver }
    @objc func tick(_ link: CADisplayLink) {
        guard let driver else { link.invalidate(); return }
        driver.step(timestamp: link.targetTimestamp)
    }
}

/// A fade between two looks, from 0 to 1, on the flight's clock: it goes `direction` from time `start`, at a whole
/// fade in `duration`, and remembers the time it last moved at
struct StoriesFade {
    var share: Double
    var duration: TimeInterval
    var direction: Double = 0
    var start: TimeInterval = 0
    var time: TimeInterval = 0

    init(share: Double, duration: TimeInterval) {
        self.share = share
        self.duration = duration
    }

    /// Turns the fade `direction` from `start` of a flight that starts now, at a whole fade in `duration`, or at the
    /// pace it had
    mutating func restart(toward direction: Double, from start: TimeInterval, over duration: TimeInterval? = nil) {
        self.direction = direction
        self.start = start
        if let duration { self.duration = duration }
        time = 0
    }

    /// Moves the fade on to `time`, as far as it went since it last moved and since its start
    mutating func move(to time: TimeInterval) {
        let span = max(0, time - max(self.time, start))
        share = min(1, max(0, share + direction * span / max(0.001, duration)))
        self.time = time
    }
}

/// The iOS spring with a damping ratio and a response, as `UISpringTimingParameters` animates it, from 0 to 1
struct StoriesSpring {
    let damping: Double
    let response: TimeInterval
    /// The progress per second the motion starts with
    var initialVelocity: Double = 0

    func value(at time: TimeInterval) -> Double {
        let omega = 2 * .pi / response
        let decay = exp(-damping * omega * time)
        guard damping < 1 else { return 1 - decay * (1 + (omega - initialVelocity) * time) }
        let damped = omega * (1 - damping * damping).squareRoot()
        return 1 - decay * (cos(damped * time) + (damping * omega - initialVelocity) / damped * sin(damped * time))
    }

    /// The progress per second at `time`
    func velocity(at time: TimeInterval) -> Double {
        let omega = 2 * .pi / response
        let decay = exp(-damping * omega * time)
        guard damping < 1 else { return decay * (initialVelocity + omega * (omega - initialVelocity) * time) }
        let damped = omega * (1 - damping * damping).squareRoot()
        let sine = (damping * omega - initialVelocity) / damped
        return decay * (initialVelocity * cos(damped * time) + (damping * omega * sine + damped) * sin(damped * time))
    }

    /// How long the motion takes to come within 0.1 % of its end
    var duration: TimeInterval {
        let omega = 2 * .pi / response
        let amplitude: Double
        if damping < 1 {
            let damped = omega * (1 - damping * damping).squareRoot()
            amplitude = (1 + pow((damping * omega - initialVelocity) / damped, 2)).squareRoot()
        } else {
            amplitude = 1 + abs(omega - initialVelocity)
        }
        return max(0, log(amplitude / 0.001) / (damping * omega))
    }
}
