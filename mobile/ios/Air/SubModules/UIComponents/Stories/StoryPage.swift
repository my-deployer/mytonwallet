import UIKit

private let MAXIMUM_MEDIA_WAIT: TimeInterval = 2

public struct StoryPage {
    /// What the page's button is made of
    public enum ButtonStyle {
        /// Pale glass under a black title
        case pale
        /// Clear glass under a white title, like the close button
        case clear
        /// A color under a white title
        case filled(UIColor)
    }

    public let id: String
    /// Empty where the artwork says it all
    public let title: String
    /// Empty where the title says it all
    public let body: String
    public let buttonTitle: String?
    public let duration: TimeInterval
    public let image: UIImage?
    public let reducedMotionImage: UIImage?
    public let videoURL: URL?
    /// Draws the page's artwork natively, in place of `image` and `videoURL`
    public let makeScene: (@MainActor () -> any StoryScene)?
    /// Makes the screen the page's button opens over the stories, in place of moving them on. The stories wait under it.
    public let makeActionScreen: (@MainActor () -> WNavigationController?)?
    /// Stands after the button's title
    public let buttonImage: UIImage?
    public let buttonStyle: ButtonStyle
    /// Sets the title as a caption to a large number in the scene: a little smaller and paler, in the font's own letter spacing and with
    /// no word alone on its last line
    public let isTitleCaption: Bool
    /// Makes the font of the page's title and body of a size and weight, in place of the app's
    public let makeFont: (@MainActor (CGFloat, UIFont.Weight) -> UIFont)?

    public init(id: String, title: String, body: String, buttonTitle: String? = nil,
                duration: TimeInterval = 10, image: UIImage? = nil, reducedMotionImage: UIImage? = nil, videoURL: URL? = nil,
                makeScene: (@MainActor () -> any StoryScene)? = nil, makeActionScreen: (@MainActor () -> WNavigationController?)? = nil,
                buttonImage: UIImage? = nil, buttonStyle: ButtonStyle = .pale, isTitleCaption: Bool = false,
                makeFont: (@MainActor (CGFloat, UIFont.Weight) -> UIFont)? = nil) {
        self.id = id
        self.title = title
        self.body = body
        self.buttonTitle = buttonTitle
        self.duration = duration.isFinite && duration > 0 ? duration : 10
        self.image = image
        self.reducedMotionImage = reducedMotionImage
        self.videoURL = videoURL
        self.makeScene = makeScene
        self.makeActionScreen = makeActionScreen
        self.buttonImage = buttonImage
        self.buttonStyle = buttonStyle
        self.isTitleCaption = isTitleCaption
        self.makeFont = makeFont
    }
}

/// A page's artwork drawn natively. The stories show it at their own progress on every frame, so it pauses with them,
/// starts over whenever its page is shown again and holds its last frame when motion is reduced.
@MainActor public protocol StoryScene: UIView {
    /// Whether the scene has what it draws its artwork with. Its page waits at its start until then, for a short time at most.
    var isReady: Bool { get }
    /// Whether the pages next to it have the same background, which then stays as it is while one page gives way to another
    var sharesBackground: Bool { get }
    /// Shows the scene `time` seconds into its page
    func show(at time: TimeInterval)
    /// The free space between the close button and the copy, in the scene's coordinates
    var contentArea: CGRect { get set }
    /// Takes over from `previous`, the scene of the page before, which has just run out: the scene starts from its last
    /// frame and turns it into its own, instead of entering. The scene may move `previous` into itself. Returns false
    /// for a scene that enters as usual.
    func handOff(from previous: any StoryScene) -> Bool
    /// Set by the stories, and called by a scene with controls of its own with true as the person starts holding one of
    /// them and with false as they let it go: the stories wait on its page while it is held, and play on after. Such a
    /// scene hit-tests to its controls alone, so its touches never count as the stories' taps, holds or swipes, and
    /// touches anywhere else still do.
    var onHold: ((Bool) -> Void)? { get set }
    /// Set by the stories, and called by a scene whose page's text follows what the person sets in it, with the text
    /// to show in place of the page's body until the page is left
    var onBodyChange: ((String) -> Void)? { get set }
    /// How much of the scene shows over its own background, from 0 to 1: everything it draws on it, which the stories
    /// fade out as they close into their source and in as they open out of it, while the background stays
    var contentAlpha: CGFloat { get set }
    /// The scene's part that a source's part of the same name turns into as the stories open out of a source drawn of
    /// parts, or `nil` where it has none
    func storyPart(_ name: StoryPartName) -> UIView?
    /// Whether the scene's part of that name looks as the source's does, so the source's can cover it at once, rather
    /// than turn into it
    func storyPartIsLikeSource(_ name: StoryPartName) -> Bool
    /// What shows of the scene's part of that name, in the part's own space, where it is more than the part's view, as
    /// a grid of tiles is of its first tile's, or `nil` for the view's bounds
    func storyPartShown(_ name: StoryPartName) -> CGRect?
    /// What the scene shows with its part of that name from outside it, as a glass control laid over the page or the
    /// background's pattern beside the part is, which goes along with the part wherever a source's part takes it
    func storyPartCompanions(_ name: StoryPartName) -> [StoryPartCompanion]
    /// Shows the scene's surfaces in place from its first frame, without their entrance, as the stories open out of a
    /// source whose parts turn into them
    func skipEntrance()
}

/// A layer a scene shows with one of its parts from outside the part, which goes along with the part
public struct StoryPartCompanion {
    /// How it shows while a source's part turns into the scene's
    public enum Visibility {
        /// As it is, as what lies beside the part does
        case unchanged
        /// As the part itself does, as what the source's part covers along with it does
        case withPart
        /// Fading as the source's part comes over the part, as what lies on the part or across its edge does
        case withPartsContent
    }

    let layer: CALayer
    let visibility: Visibility

    public init(_ layer: CALayer, visibility: Visibility) {
        self.layer = layer
        self.visibility = visibility
    }
}

public extension StoryScene {
    var isReady: Bool { true }

    var sharesBackground: Bool { false }

    func handOff(from previous: any StoryScene) -> Bool { false }

    func storyPart(_ name: StoryPartName) -> UIView? { nil }

    func storyPartIsLikeSource(_ name: StoryPartName) -> Bool { true }

    func storyPartShown(_ name: StoryPartName) -> CGRect? { nil }

    func storyPartCompanions(_ name: StoryPartName) -> [StoryPartCompanion] { [] }

    func skipEntrance() {}

    var onHold: ((Bool) -> Void)? {
        get { nil }
        set {}
    }

    var onBodyChange: ((String) -> Void)? {
        get { nil }
        set {}
    }

    var contentAlpha: CGFloat {
        get { 1 }
        set {}
    }
}

struct StoryPlaybackState {
    enum PauseReason: Hashable { case hidden, background, touch, scrolling, voiceOver, dismissal, interaction, morph, actionScreen }
    enum Change: Equatable { case none, page, completed }

    private let durations: [TimeInterval]
    /// Unless it does, the pages wait for the person, and the last one stays until the stories are closed
    private let turnsByTime: Bool
    private(set) var index = 0
    private(set) var elapsed: TimeInterval = 0
    private var mediaWaitElapsed: TimeInterval = 0
    private var hasStartedProgress = false
    private(set) var isCompleted = false
    private(set) var pauseReasons: Set<PauseReason> = [.hidden]

    var isPaused: Bool { !pauseReasons.isEmpty || isCompleted || durations.isEmpty }
    var progress: CGFloat {
        guard durations.indices.contains(index) else { return 0 }
        return turnsByTime ? min(1, CGFloat(elapsed / durations[index])) : 1
    }

    init(pages: [StoryPage], turnsByTime: Bool = true) {
        durations = pages.map(\.duration)
        self.turnsByTime = turnsByTime
    }

    /// Moves the current page to `elapsed` seconds in, within its duration
    mutating func seek(to elapsed: TimeInterval) {
        guard durations.indices.contains(index), elapsed.isFinite else { return }
        self.elapsed = min(durations[index], max(0, elapsed))
        hasStartedProgress = true
    }

    mutating func setPaused(_ paused: Bool, for reason: PauseReason) {
        if paused { pauseReasons.insert(reason) } else { pauseReasons.remove(reason) }
    }

    mutating func advance(by interval: TimeInterval, isWaitingForMedia: Bool = false) -> Change {
        guard !isPaused, interval.isFinite, interval > 0 else { return .none }
        var progressInterval = interval
        if !hasStartedProgress, isWaitingForMedia {
            let wait = min(interval, max(0, MAXIMUM_MEDIA_WAIT - mediaWaitElapsed))
            mediaWaitElapsed += wait
            progressInterval -= wait
            guard mediaWaitElapsed >= MAXIMUM_MEDIA_WAIT else { return .none }
        }
        hasStartedProgress = true
        elapsed += progressInterval
        guard turnsByTime else { return .none }
        elapsed = min(durations[index], elapsed)
        return progress >= 1 ? next() : .none
    }

    mutating func next() -> Change {
        guard !isCompleted, !durations.isEmpty else { return .none }
        guard index + 1 < durations.count else {
            guard turnsByTime else { return .none }
            elapsed = durations[index]
            isCompleted = true
            return .completed
        }
        index += 1
        elapsed = 0
        mediaWaitElapsed = 0
        hasStartedProgress = false
        return .page
    }

    mutating func previous() -> Change {
        guard !isCompleted, !durations.isEmpty else { return .none }
        index = max(0, index - 1)
        elapsed = 0
        mediaWaitElapsed = 0
        hasStartedProgress = false
        return .page
    }
}
