import UIKit
import WalletContext

private let STORY_CARD_CORNER_RADIUS: CGFloat = 24
private let STORY_REGULAR_MINIMUM_DIMENSION: CGFloat = 600
private let STORY_COPY_BOTTOM_INSET: CGFloat = 6
private let STORY_TITLE_SIZE: CGFloat = 28
private let STORY_CAPTION_SIZE: CGFloat = 26
private let STORY_CAPTION_OPACITY: CGFloat = 0.88
private let STORY_COPY_SIDE_INSET: CGFloat = 24
/// The smallest the copy gets as it follows the artwork into a small card
private let STORY_COPY_MINIMUM_SCALE: CGFloat = 0.5
private let ACTION_HEIGHT: CGFloat = 52
private let BACK_BUTTON_GAP: CGFloat = 8
/// How near a button a tap on a page that waits for the person turns nothing, as it was meant for the button
private let BUTTON_MISS_DISTANCE: CGFloat = 12
private let BACK_BUTTON_DURATION: TimeInterval = 0.28
/// Of the clear buttons where the system has no Liquid Glass
private let STORY_CLEAR_TINT = UIColor.white.withAlphaComponent(0.17)
/// A scene's copy and action sit 32 pt higher than other stories', unless all the pages have an action
private let STORY_SCENE_COPY_BOTTOM_INSET: CGFloat = 38
/// From the progress to a scene's artwork, where no close button stands between them
private let STORY_SCENE_TOP_GAP: CGFloat = 20
/// The dragged stories shrink to the first scale half the screen down, and on toward the second the further they go
private let STORY_DRAG_SCALE: (halfway: CGFloat, limit: CGFloat) = (0.7, 0.5)
/// The dragged stories never leave the screen: their bottom keeps this far above the screen's, a margin it takes over
/// the drag's first points, as do their sides once there is room, and they slow down over this much before their limits
private let STORY_DRAG_SCREEN_MARGIN: CGFloat = 16
private let STORY_DRAG_MARGIN_REACH: CGFloat = 60
private let STORY_DRAG_RUBBER: CGFloat = 60
/// A finger that has gone on over the dragged stories shrinks them around itself, to half for a finger half the
/// screen's height on
private let STORY_DRAG_FINGER_SHRINK: CGFloat = 2
/// On a page change the old copy, frozen where it was, fades out over this time
private let COPY_OUT_DURATION: TimeInterval = 0.06
/// and the new copy fades in over this time, from this moment, rising into place from this far below
private let COPY_IN_DURATION: TimeInterval = 0.1
private let COPY_IN_DELAY: TimeInterval = 0.05
private let COPY_RISE: CGFloat = 8
/// A page changed by hand sweeps in over this time
private let PAGE_SWEEP_DURATION: TimeInterval = 0.2
/// A press this soon after a page turned was meant for the page before it, and opens no screen
private let ACTION_DELAY: TimeInterval = 0.4

/// What the height of the tallest copy among the pages depends on
private struct SharedCopy: Hashable {
    let width: CGFloat
    let category: UIContentSizeCategory
    let hasAction: Bool
    let scale: CGFloat
}

public final class StoriesViewController: UIViewController, UIGestureRecognizerDelegate, UIScrollViewDelegate, UIViewControllerTransitioningDelegate {
    public static var defaultBackgroundColors: [UIColor] {
        [UIColor(red: 0, green: 0.718, blue: 1, alpha: 1),
         UIColor(red: 0.039, green: 0.447, blue: 0.957, alpha: 1),
         UIColor(red: 0, green: 0.408, blue: 0.933, alpha: 1)]
    }

    public let pages: [StoryPage]
    public var presentationSource: StoriesPresentationSource?
    /// Whether the stories' window is still opening, while the next page waits to be prepared
    private(set) var isOpening = false
    private let backgroundView: UIView?
    private let backgroundColors: [UIColor]
    private let turnsByTime: Bool
    /// From the copy to the bottom of the action under it
    private let actionRoom: CGFloat
    private let sceneBoard: CGSize?
    private let onCompletion: (() -> Void)?
    private(set) var playback: StoryPlaybackState
    private let gradient = CAGradientLayer()
    private let mediaContainer = StoryMediaContainerView()
    private var media: StoryMediaView?
    private var preparedMedia: (index: Int, view: StoryMediaView)?
    private var mediaAnimator: UIViewPropertyAnimator?
    private let progressView: StoryProgressView
    private let contentBlock = UIView()
    private let copyScrollView = UIScrollView()
    private let copyStack = UIStackView()
    private let titleLabel = UILabel()
    private let bodyLabel = UILabel()
    /// Measures the copy of pages other than the shown one
    private let copySizingLabel = UILabel()
    /// The text the shown page's scene has put in place of the page's body
    private var bodyOverride: String?
    /// Pictures of the copy of the pages left, frozen where they were as they fade out, with how they showed when frozen
    private var outgoingCopy: [(view: UIView, alpha: CGFloat)] = []
    private var copyChange: StoriesFrameDriver?
    private var sharedCopyHeights: [SharedCopy: CGFloat] = [:]
    /// How large the copy is next to its size on a phone
    private var copyScale: CGFloat = 1
    private let nextButton = WInteractiveGlassButton(style: .secondary)
    private let backButton = WInteractiveGlassButton(style: .secondary)
    private var nextButtonLeading: NSLayoutConstraint!
    private var actionAnimator: UIViewPropertyAnimator?
    private let closeButton = WInteractiveGlassButton(style: .secondary)
    /// Whether the close button stands in the bar at the side of a closed Duo's screen, beside the page
    private var isCloseButtonAside = false
    private var blockHeight: NSLayoutConstraint!
    private var copyBottomConstraint: NSLayoutConstraint!
    private var blockBottomConstraint: NSLayoutConstraint!
    private var displayLink: CADisplayLink?
    private var previousTimestamp: CFTimeInterval?
    private var lastTurn: CFTimeInterval?
    /// The stories under the finger, or springing back after it
    private(set) var drag: StoriesDragWindow?
    private(set) var dismissalCornerRadius: CGFloat = 0
    /// How far the screen behind is blurred, from 1 while the stories rest to 0 as they are dragged away
    private(set) var dismissalBackdrop: CGFloat = 1
    /// The window the stories open in or close in, while it moves
    var flight: StoriesFlight?
    /// What is left of a source drawn of parts, its card, fading out over the page once the stories have opened out of it
    var leavingMorph: UIView?
    /// Whether the stories move as they open, close and change pages: unless motion is reduced, animations are off, the
    /// app is inactive or saves power
    var isMotionEnabled: () -> Bool = { TradeMotion.enabled }
    /// Runs the stories' transitions this much faster, or slower below 1, as UI Lab does to record them; 1 in the app
    var transitionTimeScale: Double = 1
    private weak var presentation: StoriesPresentationController?
    /// The screen behind, which blurs, dims and recedes as the stories open
    var backdrop: StoriesBackdrop? { presentation?.backdrop }
    private var isDragging = false
    private let contentSafeArea = UILayoutGuide()
    private var safeAreaConstraints: [NSLayoutConstraint] = []
    private var completionDelivered = false
    private var isClosing = false

    /// Unless `turnsByTime`, the pages wait for the person, who turns them with taps on the sides, their buttons, the back button that
    /// every page but the first has before its own, and VoiceOver. The last page then stays until the person closes the stories.
    /// Such stories take no other gestures: no drag closes them and no hold pauses them.
    /// `actionGap` is between a page's copy and its button.
    /// `sceneBoard` is the size at which the scenes are drawn, for scenes that fit it into their content area. They fill the window behind
    /// a bar at its side too, and in a card or beside such a bar the copy is as much larger or smaller than on a phone as the artwork.
    public init(pages: [StoryPage], backgroundView: UIView? = nil,
                backgroundColors: [UIColor] = StoriesViewController.defaultBackgroundColors,
                turnsByTime: Bool = true, actionGap: CGFloat = 24, sceneBoard: CGSize? = nil,
                onCompletion: (() -> Void)? = nil) {
        self.pages = pages
        self.backgroundView = backgroundView
        self.backgroundColors = backgroundColors.isEmpty ? Self.defaultBackgroundColors : backgroundColors
        self.turnsByTime = turnsByTime
        actionRoom = ACTION_HEIGHT + actionGap
        self.sceneBoard = sceneBoard
        self.onCompletion = onCompletion
        playback = StoryPlaybackState(pages: pages, turnsByTime: turnsByTime)
        progressView = StoryProgressView(count: pages.count)
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .custom
        modalPresentationCapturesStatusBarAppearance = true
        transitioningDelegate = self
        overrideUserInterfaceStyle = .light
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    /// Scenes draw on saturated colors, where light content reads
    public override var preferredStatusBarStyle: UIStatusBarStyle {
        pages.indices.contains(playback.index) && pages[playback.index].makeScene != nil ? .lightContent : .darkContent
    }

    var isCardLayout: Bool {
        let traits = viewIfLoaded?.window?.traitCollection ?? presentingViewController?.view.window?.traitCollection ?? traitCollection
        let size = viewIfLoaded?.window?.bounds.size ?? presentingViewController?.view.window?.bounds.size ?? viewIfLoaded?.bounds.size ?? .zero
        // A card where the app lays out for a large screen, as the split layout does, and the whole window where it lays
        // out as on a phone, as a narrow iPad window does
        return traits.horizontalSizeClass == .regular && min(size.width, size.height) >= STORY_REGULAR_MINIMUM_DIMENSION
    }

    /// An iPad turns its windows, whatever their width, as before; a phone shows the stories upright
    private var turnsWithDevice: Bool {
        let traits = viewIfLoaded?.window?.traitCollection ?? presentingViewController?.view.window?.traitCollection ?? traitCollection
        return traits.userInterfaceIdiom == .pad || isCardLayout
    }

    public override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        turnsWithDevice ? .all : .portrait
    }

    public override var preferredInterfaceOrientationForPresentation: UIInterfaceOrientation {
        turnsWithDevice ? super.preferredInterfaceOrientationForPresentation : .portrait
    }

    public override func loadView() {
        let root = StoriesRootView()
        root.onAccessibilityScroll = { [weak self] direction in
            guard let self else { return false }
            switch direction {
            case .left, .right:
                let forward = (direction == .left) != (view.effectiveUserInterfaceLayoutDirection == .rightToLeft)
                navigate(forward: forward)
                return true
            default: return false
            }
        }
        root.onAccessibilityEscape = { [weak self] in self?.close(); return true }
        view = root
    }

    public override func viewDidLoad() {
        super.viewDidLoad()
        view.accessibilityViewIsModal = true
        view.backgroundColor = backgroundColors.last
        gradient.colors = backgroundColors.map(\.cgColor)
        gradient.startPoint = CGPoint(x: 0.5, y: 0)
        gradient.endPoint = CGPoint(x: 0.5, y: 1)
        view.layer.addSublayer(gradient)
        if let backgroundView {
            backgroundView.isUserInteractionEnabled = false
            backgroundView.accessibilityElementsHidden = true
            view.addSubview(backgroundView)
        }
        view.addSubview(mediaContainer)

        for child in [progressView, contentBlock] {
            child.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(child)
        }
        view.addSubview(closeButton)
        closeButton.accessibilityLabel = lang("Close")
        closeButton.accessibilityIdentifier = "Stories.Close"
        progressView.accessibilityIdentifier = "Stories.Progress"
        contentBlock.accessibilityIdentifier = "Stories.Content"
        nextButton.accessibilityIdentifier = "Stories.Next"
        titleLabel.accessibilityIdentifier = "Stories.Title"
        bodyLabel.accessibilityIdentifier = "Stories.Body"

        copyScrollView.translatesAutoresizingMaskIntoConstraints = false
        copyScrollView.showsVerticalScrollIndicator = false
        copyScrollView.alwaysBounceVertical = false
        copyScrollView.contentInsetAdjustmentBehavior = .never
        copyScrollView.delegate = self
        copyScrollView.panGestureRecognizer.addTarget(self, action: #selector(copyScrollPanned(_:)))
        contentBlock.addSubview(copyScrollView)
        copyStack.axis = .vertical
        copyStack.spacing = 12
        copyStack.translatesAutoresizingMaskIntoConstraints = false
        copyScrollView.addSubview(copyStack)
        for label in [titleLabel, bodyLabel] {
            label.numberOfLines = 0
            label.textColor = .white
            copyStack.addArrangedSubview(label)
        }
        copySizingLabel.numberOfLines = 0
        titleLabel.accessibilityTraits.insert(.header)
        titleLabel.accessibilityCustomActions = [
            UIAccessibilityCustomAction(name: lang("Previous"), target: self, selector: #selector(accessibilityPrevious)),
            UIAccessibilityCustomAction(name: lang("Next"), target: self, selector: #selector(accessibilityNext)),
        ]
        nextButton.translatesAutoresizingMaskIntoConstraints = false
        nextButton.customTintColor = .black
        nextButton.customTitleFont = WTypography.uiFont(.capsuleButton)
        setButtonStyle(.pale)
        closeButton.setImage(UIImage(systemName: "xmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 19, weight: .medium)), for: .normal)
        closeButton.configureInteractiveGlass(tintColor: STORY_CLEAR_TINT, foregroundColor: .white)
        closeButton.setGlassClear(true)
        closeButton.addAction(UIAction { [weak self] _ in self?.close() }, for: .touchUpInside)
        nextButton.addTarget(self, action: #selector(nextPressed), for: .touchUpInside)
        contentBlock.addSubview(nextButton)
        backButton.translatesAutoresizingMaskIntoConstraints = false
        // Its line is as thick as those of the images after the action's title
        let backSymbol = UIImage.SymbolConfiguration(pointSize: 16, weight: .medium)
        backButton.setImage(UIImage(systemName: "chevron.backward", withConfiguration: backSymbol), for: .normal)
        backButton.configureInteractiveGlass(tintColor: STORY_CLEAR_TINT, foregroundColor: .white)
        backButton.setGlassClear(true)
        backButton.setGlassMaterialized(false)
        backButton.isHidden = true
        backButton.accessibilityLabel = lang("Back")
        backButton.accessibilityIdentifier = "Stories.Back"
        backButton.addAction(UIAction { [weak self] _ in
            // The button takes touches while it fades out, or they would go on to the action that comes to its place
            guard let self, hasBackButton else { return }
            navigate(forward: false)
        }, for: .touchUpInside)
        contentBlock.addSubview(backButton)

        view.addLayoutGuide(contentSafeArea)
        safeAreaConstraints = [
            contentSafeArea.leftAnchor.constraint(equalTo: view.leftAnchor),
            contentSafeArea.topAnchor.constraint(equalTo: view.topAnchor),
            contentSafeArea.rightAnchor.constraint(equalTo: view.rightAnchor),
            contentSafeArea.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ]
        NSLayoutConstraint.activate(safeAreaConstraints)
        blockHeight = contentBlock.heightAnchor.constraint(equalToConstant: 233)
        blockBottomConstraint = contentBlock.bottomAnchor.constraint(equalTo: contentSafeArea.bottomAnchor, constant: -STORY_COPY_BOTTOM_INSET)
        let fittingContentHeight = copyScrollView.contentLayoutGuide.heightAnchor.constraint(equalTo: copyScrollView.frameLayoutGuide.heightAnchor)
        fittingContentHeight.priority = .defaultLow
        nextButtonLeading = nextButton.leadingAnchor.constraint(equalTo: contentBlock.leadingAnchor)
        copyBottomConstraint = copyScrollView.bottomAnchor.constraint(equalTo: contentBlock.bottomAnchor, constant: -actionRoom)
        NSLayoutConstraint.activate([
            progressView.leadingAnchor.constraint(equalTo: contentSafeArea.leadingAnchor, constant: 24),
            progressView.trailingAnchor.constraint(equalTo: contentSafeArea.trailingAnchor, constant: -24),
            progressView.topAnchor.constraint(equalTo: contentSafeArea.topAnchor, constant: 4),
            progressView.heightAnchor.constraint(equalToConstant: 3),
            contentBlock.leadingAnchor.constraint(equalTo: contentSafeArea.leadingAnchor, constant: STORY_COPY_SIDE_INSET),
            contentBlock.trailingAnchor.constraint(equalTo: contentSafeArea.trailingAnchor, constant: -STORY_COPY_SIDE_INSET),
            blockBottomConstraint,
            blockHeight,
            nextButtonLeading,
            nextButton.trailingAnchor.constraint(equalTo: contentBlock.trailingAnchor),
            nextButton.bottomAnchor.constraint(equalTo: contentBlock.bottomAnchor),
            nextButton.heightAnchor.constraint(equalToConstant: ACTION_HEIGHT),
            backButton.leadingAnchor.constraint(equalTo: contentBlock.leadingAnchor),
            backButton.bottomAnchor.constraint(equalTo: contentBlock.bottomAnchor),
            backButton.widthAnchor.constraint(equalToConstant: ACTION_HEIGHT),
            backButton.heightAnchor.constraint(equalToConstant: ACTION_HEIGHT),
            copyScrollView.leadingAnchor.constraint(equalTo: contentBlock.leadingAnchor),
            copyScrollView.trailingAnchor.constraint(equalTo: contentBlock.trailingAnchor),
            copyScrollView.topAnchor.constraint(equalTo: contentBlock.topAnchor),
            copyBottomConstraint,
            copyStack.leadingAnchor.constraint(equalTo: copyScrollView.contentLayoutGuide.leadingAnchor),
            copyStack.trailingAnchor.constraint(equalTo: copyScrollView.contentLayoutGuide.trailingAnchor),
            copyStack.topAnchor.constraint(greaterThanOrEqualTo: copyScrollView.contentLayoutGuide.topAnchor),
            copyStack.bottomAnchor.constraint(equalTo: copyScrollView.contentLayoutGuide.bottomAnchor),
            copyStack.widthAnchor.constraint(equalTo: copyScrollView.frameLayoutGuide.widthAnchor),
            // Short copy rests on the bottom of its space, next to the action
            copyScrollView.contentLayoutGuide.heightAnchor.constraint(greaterThanOrEqualTo: copyScrollView.frameLayoutGuide.heightAnchor),
            fittingContentHeight,
        ])

        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        // A long press is not a tap
        let others = turnsByTime ? makePlaybackGestures() : [UILongPressGestureRecognizer()]
        for recognizer in others + [tap] {
            recognizer.delegate = self
            view.addGestureRecognizer(recognizer)
        }
        for recognizer in others { tap.require(toFail: recognizer) }

        let center = NotificationCenter.default
        for name in [UIApplication.willResignActiveNotification, UIApplication.didBecomeActiveNotification,
                     UIAccessibility.voiceOverStatusDidChangeNotification, UIAccessibility.reduceMotionStatusDidChangeNotification] {
            center.addObserver(self, selector: #selector(environmentChanged), name: name, object: nil)
        }
        center.addObserver(self, selector: #selector(textSizeChanged), name: UIContentSizeCategory.didChangeNotification, object: nil)
        showCurrentPage(animated: false)
        environmentChanged()
    }

    /// Dragging the stories down, which closes them, holding, which pauses the page, and swipes to the sides, which turn the pages
    private func makePlaybackGestures() -> [UIGestureRecognizer] {
        let dismissPan = UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))
        let hold = UILongPressGestureRecognizer(target: self, action: #selector(held(_:)))
        hold.minimumPressDuration = 0.15
        hold.allowableMovement = 20
        hold.cancelsTouchesInView = false
        let swipes = [UISwipeGestureRecognizer.Direction.left, .right].map { direction in
            let swipe = UISwipeGestureRecognizer(target: self, action: #selector(swiped(_:)))
            swipe.direction = direction
            return swipe
        }
        return [dismissPan, hold] + swipes
    }

    public override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        updateContentSafeArea()
    }

    private func updateContentSafeArea() {
        guard safeAreaConstraints.count == 4 else { return }
        let insets: UIEdgeInsets
        if isCardLayout {
            insets = .init(top: 20, left: 0, bottom: 16, right: 0)
        } else {
            insets = view.window?.safeAreaInsets ?? view.safeAreaInsets
        }
        for (constraint, value) in zip(safeAreaConstraints, [insets.left, insets.top, -insets.right, -insets.bottom]) {
            constraint.constant = value
        }
    }

    public override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        updateContentSafeArea()
        updateCloseButtonLayout()
        if drag == nil { updatePresentationAppearance() }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        gradient.frame = view.bounds
        CATransaction.commit()
        let safeFrame = contentSafeArea.layoutFrame
        let mediaFrame = safeMediaFrame
        backgroundView?.frame = sceneBoard == nil ? mediaFrame : view.bounds
        mediaContainer.frame = view.bounds
        for case let media as StoryMediaView in mediaContainer.subviews { media.frame = makeMediaFrame(for: media) }
        let page = pages.indices.contains(playback.index) ? pages[playback.index] : nil
        let hasAction = page?.buttonTitle != nil
        let mediaHeight = preferredContentSize.width > 0
            ? mediaFrame.width * preferredContentSize.height / preferredContentSize.width : mediaFrame.height
        let reclaimedHeight: CGFloat
        if page?.makeScene != nil {
            // A scene lays its artwork out above the copy, so the copy takes the space of a missing action
            reclaimedHeight = hasAction ? 0 : actionRoom
        } else {
            // Reclaim unused button space when aspect-fill cropping brings the artwork closer to the copy
            reclaimedHeight = !isCardLayout && !hasAction ? min(actionRoom, max(0, (mediaHeight - mediaFrame.height) / 2)) : 0
        }
        let actionHeight: CGFloat = isCardLayout && !hasAction ? 0 : actionRoom - reclaimedHeight
        copyBottomConstraint.constant = -actionHeight
        let isRaised = page?.makeScene != nil && pages.contains { $0.buttonTitle == nil }
        let bottomInset = isRaised ? STORY_SCENE_COPY_BOTTOM_INSET : STORY_COPY_BOTTOM_INSET
        if blockBottomConstraint.constant != -bottomInset { blockBottomConstraint.constant = -bottomInset }
        // The button's place at rest, whatever a flight's transform does with it
        let closeBottom = closeButton.center.y + closeButton.bounds.height / 2
        let sceneTop = sceneBoard != nil && isCloseButtonAside ? progressView.frame.maxY + STORY_SCENE_TOP_GAP : closeBottom
        updateCopyScale(room: CGSize(width: safeFrame.width, height: safeFrame.maxY - bottomInset - actionHeight - sceneTop), hasAction: hasAction)
        let width = max(1, safeFrame.width - 2 * STORY_COPY_SIDE_INSET)
        let copyHeight = ceil(copyStack.systemLayoutSizeFitting(CGSize(width: width, height: 0),
            withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel).height)
        let available = max(actionRoom, safeFrame.height - 91 - bottomInset)
        let targetHeight = min(available, max(233 - reclaimedHeight, copyHeight + actionHeight))
        if blockHeight.constant != targetHeight { blockHeight.constant = targetHeight }
        // Scenes of pages with an action, as well as of those without one, share the free region above the tallest copy
        // among them, so the artwork keeps its place from page to page
        var regionCopyHeight = copyHeight
        if page?.makeScene != nil {
            var sharedHeight = sharedSceneCopyHeight(width: width, hasAction: hasAction, scale: copyScale)
            if titleLabel.isHidden, bodyLabel.isHidden {
                // A page with no copy has nothing that grows with the text size, so its artwork does not give way to the copy that
                // the other pages have at a larger one
                let traits = UITraitCollection(traitsFrom: [traitCollection, UITraitCollection(preferredContentSizeCategory: .large)])
                sharedHeight = min(sharedHeight, sharedSceneCopyHeight(width: width, hasAction: hasAction, scale: copyScale, traits: traits))
            }
            regionCopyHeight = max(copyHeight, sharedHeight)
        }
        let copyTop = safeFrame.maxY - bottomInset - actionHeight - min(available - actionHeight, regionCopyHeight)
        let sceneArea = CGRect(x: safeFrame.minX, y: sceneTop, width: safeFrame.width, height: max(0, copyTop - sceneTop))
        media?.sceneContentArea = sceneArea
        preparedMedia?.view.sceneContentArea = sceneArea
    }

    /// Keeps the copy in proportion to the artwork, whose board takes the `room` for the two of them that the copy leaves. A phone's copy
    /// has the size the person has set.
    private func updateCopyScale(room: CGSize, hasAction: Bool) {
        var scale: CGFloat = 1
        if let sceneBoard, isCardLayout || isCloseButtonAside {
            let copyHeight = sharedSceneCopyHeight(width: sceneBoard.width - 2 * STORY_COPY_SIDE_INSET, hasAction: hasAction, scale: 1)
            scale = max(STORY_COPY_MINIMUM_SCALE, min(room.width / sceneBoard.width, room.height / (sceneBoard.height + copyHeight)))
        }
        guard abs(scale - copyScale) > 0.001 else { return }
        copyScale = scale
        updateCopy()
    }

    /// A scene draws a background of its own, which covers the window beside the safe area as well
    private func makeMediaFrame(for media: StoryMediaView) -> CGRect {
        media.hasScene ? view.bounds : safeMediaFrame
    }

    private var safeMediaFrame: CGRect {
        let safeFrame = contentSafeArea.layoutFrame
        return CGRect(x: safeFrame.minX, y: 0, width: safeFrame.width, height: view.bounds.height)
    }

    private func updateCloseButtonLayout() {
        isCloseButtonAside = false
        if #available(iOS 27.1, *), !isCardLayout {
            let edge: NSDirectionalRectEdge
            switch traitCollection.verticalBarEdge {
            case .leading: edge = .leading
            case .trailing: edge = .trailing
            default: edge = []
            }
            if !edge.isEmpty {
                // The page has no region while a flight or a drag moves it, which must not lay it out anew: the screen's window keeps one
                isCloseButtonAside = true
                let resting: UIView = sceneBoard == nil ? view : view.window ?? view
                let region = resting.layoutGuide(for: .bar(onEdge: edge, extent: 48)).layoutFrame
                if !region.isEmpty {
                    placeCloseButton(CGRect(x: region.midX - 24, y: max(region.minY, view.bounds.minY + 24), width: 48, height: 48))
                    return
                }
            }
        }
        let safeFrame = contentSafeArea.layoutFrame
        let isRtl = view.effectiveUserInterfaceLayoutDirection == .rightToLeft
        placeCloseButton(CGRect(x: isRtl ? safeFrame.minX + 24 : safeFrame.maxX - 68, y: safeFrame.minY + 23, width: 44, height: 44))
    }

    /// Places the close button by its middle and size rather than its frame, which would undo the transform a source's
    /// close button turns into it by: the stories lay out again on every frame of their flight, as their safe area moves
    private func placeCloseButton(_ frame: CGRect) {
        closeButton.bounds = CGRect(origin: .zero, size: frame.size)
        closeButton.center = CGPoint(x: frame.midX, y: frame.midY)
    }

    /// The close button's cross, in the button's own space: the part a source's cross turns into
    private var closeGlyphRect: CGRect {
        let bounds = closeButton.bounds
        let size = closeButton.image(for: .normal)?.size ?? bounds.size
        return CGRect(x: bounds.midX - size.width / 2, y: bounds.midY - size.height / 2, width: size.width, height: size.height)
    }

    public override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if let source = presentationSource, let anchor = source.resolve(in: view) { source.hide(anchor) }
        isClosing = false
        setPaused(false, for: .hidden)
        setPaused(false, for: .dismissal)
        // The app's lock takes the screen over the stories away without its answer
        setPaused(false, for: .actionScreen)
        if displayLink == nil {
            let link = CADisplayLink(target: StoriesClockTarget(controller: self), selector: #selector(StoriesClockTarget.tick(_:)))
            link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 60, preferred: 60)
            link.add(to: .main, forMode: .common)
            displayLink = link
        }
        environmentChanged()
        prepareNextMedia()
        if pages.isEmpty { close() }
    }

    public override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        setPaused(true, for: .hidden)
        setPaused(false, for: .scrolling)
        setPaused(false, for: .touch)
    }

    public override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        // Once the stories have gone, the source shows again, however they went; a flight hands it over itself
        if (isBeingDismissed || presentingViewController == nil) && flight == nil { presentationSource?.restore() }
        displayLink?.invalidate()
        displayLink = nil
    }

    deinit { displayLink?.invalidate() }

    fileprivate func tick(_ link: CADisplayLink) {
        let interval = previousTimestamp.map { link.timestamp - $0 } ?? 0
        previousTimestamp = link.timestamp
        advance(by: interval)
    }

    /// Starts the current page `elapsed` seconds in, as UI Lab does to show a page running out into the next one
    func start(at elapsed: TimeInterval) {
        playback.seek(to: elapsed)
        progressView.update(index: playback.index, progress: playback.progress)
        media?.showScene(at: playback.elapsed)
    }

    /// Moves the stories on by `interval`. A page that runs out hands over to the next one.
    func advance(by interval: TimeInterval) {
        apply(playback.advance(by: interval, isWaitingForMedia: media?.isWaitingForFirstFrame == true), isAutomatic: true)
        progressView.update(index: playback.index, progress: playback.progress)
        media?.showScene(at: playback.elapsed)
    }

    private func setPaused(_ paused: Bool, for reason: StoryPlaybackState.PauseReason) {
        playback.setPaused(paused, for: reason)
        previousTimestamp = nil
        displayLink?.isPaused = playback.isPaused
        media?.setPlaying(!playback.isPaused)
    }

    @objc private func environmentChanged() {
        setPaused(UIApplication.shared.applicationState != .active, for: .background)
        setPaused(UIAccessibility.isVoiceOverRunning, for: .voiceOver)
    }

    @objc private func textSizeChanged() {
        updateCopy()
        view.setNeedsLayout()
    }

    /// Shows the page the playback is on. A page that follows one which has run out continues its scene where the
    /// scene supports it, so the pages swap in one frame; other changes sweep the new page in.
    private func showCurrentPage(animated: Bool, forward: Bool = true, continues: Bool = false) {
        guard pages.indices.contains(playback.index) else { nextButton.isHidden = true; return }
        let shouldAnimate = animated && isMotionEnabled() && !mediaContainer.bounds.isEmpty
        if shouldAnimate { freezeCopy() } else { finishCopyChange() }
        setPaused(false, for: .scrolling)
        setPaused(false, for: .interaction)
        mediaAnimator?.stopAnimation(false)
        mediaAnimator?.finishAnimation(at: .end)
        let previous = media
        previous?.setPlaying(false)
        previous?.isCurrent = false
        let next = preparedMedia?.index == playback.index ? preparedMedia!.view : StoryMediaView(page: pages[playback.index])
        if preparedMedia?.view !== next { preparedMedia?.view.removeFromSuperview() }
        preparedMedia = nil
        next.frame = makeMediaFrame(for: next)
        next.alpha = 1
        next.contentAlpha = contentAlpha
        mediaContainer.addSubview(next)
        media = next
        next.isCurrent = true
        // Holding the scene's own controls keeps the stories on its page while they are held
        next.onSceneHold = { [weak self, weak next] isHeld in
            guard let self, let next, media === next else { return }
            setPaused(isHeld, for: .interaction)
        }
        bodyOverride = nil
        next.onSceneBodyChange = { [weak self, weak next] body in
            guard let self, let next, media === next, body != bodyOverride else { return }
            bodyOverride = body
            updateCopy()
            view.setNeedsLayout()
        }
        next.preparePlayback()
        next.setPlaying(!playback.isPaused)
        next.layoutIfNeeded()
        let isContinued = continues && previous.map { next.continueScene(from: $0) } == true
        next.showScene(at: playback.elapsed)
        if isContinued {
            previous?.removeFromSuperview()
            // The next page's scene is built once the hand-off has played
            Task { @MainActor [weak self, index = playback.index] in
                try? await Task.sleep(for: .seconds(1))
                if self?.playback.index == index { self?.prepareNextMedia() }
            }
        } else if shouldAnimate, let previous {
            let isRTL = (view.effectiveUserInterfaceLayoutDirection == .rightToLeft) != !forward
            let width = next.bounds.width
            let mask = StorySweepMaskView(size: next.bounds.size, isRTL: isRTL)
            mask.frame.origin.x = isRTL ? -4 * width : width
            next.mask = mask
            let animator = UIViewPropertyAnimator(duration: PAGE_SWEEP_DURATION, curve: .easeInOut) {
                mask.frame.origin.x = isRTL ? 0 : -3 * width
                // A page that fades lets through the color behind the pages
                if !next.sharesBackground { previous.alpha = 0 }
            }
            animator.addCompletion { [weak self, weak next, weak previous, index = playback.index] _ in
                next?.mask = nil
                previous?.removeFromSuperview()
                if self?.playback.index == index { self?.prepareNextMedia() }
            }
            mediaAnimator = animator
            animator.startAnimation()
        } else {
            previous?.removeFromSuperview()
            if !turnsByTime { prepareNextMedia() }
        }
        updateCopy()
        updateButton(animated: shouldAnimate)
        setNeedsStatusBarAppearanceUpdate()
        copyScrollView.setContentOffset(.zero, animated: false)
        progressView.update(index: playback.index, progress: playback.progress)
        view.setNeedsLayout()
        if shouldAnimate {
            // The new copy takes its place while hidden, so it never moves once it shows
            view.layoutIfNeeded()
            revealCopy()
        }
        if animated, UIAccessibility.isVoiceOverRunning {
            UIAccessibility.post(notification: .screenChanged, argument: titleLabel.isHidden ? nil : titleLabel)
        }
    }

    /// The stories play from the first frame of their open, as an app shows its live content while it opens, but the
    /// next page's media is prepared only once the window has opened, so the open moves smoothly
    func setOpening(_ isOpening: Bool) {
        if !isOpening { setPaused(false, for: .morph) }
        guard self.isOpening != isOpening else { return }
        self.isOpening = isOpening
        if !isOpening { prepareNextMedia() }
    }

    /// The stories open out of a source drawn of parts, which turn into the page's: the page shows its surfaces in place
    /// from its first frame and waits for the window to open
    func prepareMorph() {
        media?.skipSceneEntrance()
        setPaused(true, for: .morph)
    }

    /// Ends a page's sweep at once, as the stories start closing into a source drawn of parts: the parts the source's
    /// turn into are then the page's that shows, whole, and nothing of the page before stays behind them
    func finishPageSweep() {
        guard let mediaAnimator, mediaAnimator.state == .active else { return }
        mediaAnimator.stopAnimation(false)
        mediaAnimator.finishAnimation(at: .end)
    }

    /// The page's parts that a source's parts turn into, as they stand at rest: its copy, its close button and its scene's
    /// parts, measured as the screen shows them if `isPresented`, their scene's animations and all
    func morphTargets(isPresented: Bool) -> [StoryPartName: StoriesMorph.Target] {
        guard let story = viewIfLoaded else { return [:] }
        var targets: [StoryPartName: StoriesMorph.Target] = [:]
        for (name, label) in [(StoryPartName.title, titleLabel), (.body, bodyLabel)] where (label.attributedText?.length ?? 0) > 0 {
            targets[name] = .init(view: label, shown: label.storiesTextRect, in: story, fontSize: label.storiesFontSize,
                                  isPresented: isPresented)
        }
        if !closeButton.isHidden {
            targets[.close] = .init(view: closeButton, shown: closeGlyphRect, in: story, isPresented: isPresented)
        }
        if let card = media?.storyPart(.card) {
            targets[.card] = .init(view: card, shown: media?.storyPartShown(.card) ?? card.bounds, in: story,
                                   isLikeSource: media?.storyPartIsLikeSource(.card) ?? true,
                                   companions: media?.storyPartCompanions(.card) ?? [], isPresented: isPresented)
        }
        return targets
    }

    /// Takes away at once what is left of a source's parts over the page, before another flight starts
    func removeLeavingMorph() {
        leavingMorph?.layer.removeAllAnimations()
        leavingMorph?.removeFromSuperview()
        leavingMorph = nil
    }

    /// Pages that wait for the person are prepared without motion too, as one that shows at once with no sweep would lack a scene that
    /// is not ready yet
    private func prepareNextMedia() {
        let index = playback.index + 1
        guard pages.indices.contains(index), preparedMedia?.index != index, let media,
              !turnsByTime || !UIAccessibility.isReduceMotionEnabled,
              !isOpening, !playback.pauseReasons.contains(.hidden) else { return }
        preparedMedia?.view.removeFromSuperview()
        let next = StoryMediaView(page: pages[index])
        next.frame = makeMediaFrame(for: next)
        next.alpha = 0
        next.contentAlpha = contentAlpha
        mediaContainer.insertSubview(next, belowSubview: media)
        preparedMedia = (index, next)
        next.preparePlayback()
    }

    /// Leaves a picture of the copy as it shows now, frozen in place, to fade out as the new copy comes; copy still
    /// fading out from an earlier change fades on from where it is
    private func freezeCopy() {
        copyChange?.stop()
        copyChange = nil
        outgoingCopy = outgoingCopy.compactMap { copy in
            guard copy.view.alpha > 0.01 else { copy.view.removeFromSuperview(); return nil }
            return (copy.view, copy.view.alpha)
        }
        guard copyScrollView.alpha > 0.01, !copyScrollView.bounds.isEmpty,
              let picture = copyScrollView.snapshotView(afterScreenUpdates: false) else { return }
        picture.frame = contentBlock.convert(copyScrollView.frame, to: view)
        picture.alpha = copyScrollView.alpha
        picture.isUserInteractionEnabled = false
        picture.accessibilityElementsHidden = true
        picture.accessibilityIdentifier = "Stories.OutgoingCopy"
        view.insertSubview(picture, aboveSubview: contentBlock)
        outgoingCopy.append((picture, picture.alpha))
    }

    /// The old copy fades out over 60 ms as it stands, and the new one fades in over 100 ms from 50 ms, rising 8 pt
    private func revealCopy() {
        let outgoing = outgoingCopy
        copyScrollView.alpha = 0
        copyScrollView.transform = CGAffineTransform(translationX: 0, y: COPY_RISE)
        let driver = StoriesFrameDriver(timeScale: transitionTimeScale) { [weak self] time in
            guard let self else { return true }
            let fading = CGFloat(max(0, 1 - time / COPY_OUT_DURATION))
            for copy in outgoing { copy.view.alpha = copy.alpha * fading }
            let progress = storiesEaseOut(CGFloat(min(1, max(0, (time - COPY_IN_DELAY) / COPY_IN_DURATION))))
            copyScrollView.alpha = progress
            copyScrollView.transform = CGAffineTransform(translationX: 0, y: COPY_RISE * (1 - progress))
            return time >= COPY_IN_DELAY + COPY_IN_DURATION
        }
        driver.onEnd = { [weak self] in self?.finishCopyChange() }
        copyChange = driver
        driver.start()
    }

    private func finishCopyChange() {
        copyChange?.stop()
        copyChange = nil
        for copy in outgoingCopy { copy.view.removeFromSuperview() }
        outgoingCopy = []
        copyScrollView.alpha = 1
        copyScrollView.transform = .identity
    }

    private func updateCopy() {
        guard pages.indices.contains(playback.index) else { return }
        let copy = makeCopy(pages[playback.index], body: bodyOverride, scale: copyScale)
        titleLabel.attributedText = copy.title
        titleLabel.isHidden = copy.title.length == 0
        bodyLabel.attributedText = copy.body
        bodyLabel.isHidden = copy.body.length == 0
    }

    /// A page's title and body, or `body` in place of the page's, as the copy shows them at `scale` of its size on a phone, at the text size
    /// of `traits` where it is not the screen's own
    private func makeCopy(_ page: StoryPage, body: String? = nil, scale: CGFloat,
                          traits: UITraitCollection? = nil) -> (title: NSAttributedString, body: NSAttributedString) {
        let styles = [(page.title, WTextStyle.screenTitle, UIFont.Weight.semibold, 34.0, -0.65), (body ?? page.body, .body, .regular, 23.0, -0.43)]
        let texts = styles.map { text, style, weight, lineHeight, tracking in
            var font = WTypography.uiFont(style, scaling: .dynamic, compatibleWith: traits ?? traitCollection)
            if let makeFont = page.makeFont { font = makeFont(font.pointSize, weight) }
            if page.isTitleCaption, style == .screenTitle { font = font.withSize(font.pointSize * STORY_CAPTION_SIZE / STORY_TITLE_SIZE) }
            if scale != 1 { font = font.withSize(font.pointSize * scale) }
            let paragraph = NSMutableParagraphStyle()
            paragraph.minimumLineHeight = max(font.lineHeight, lineHeight * font.pointSize / (style == .screenTitle ? STORY_TITLE_SIZE : 17))
            paragraph.maximumLineHeight = paragraph.minimumLineHeight
            paragraph.alignment = .center
            if page.isTitleCaption { paragraph.lineBreakStrategy = .pushOut }
            return NSAttributedString(string: text, attributes: [
                .font: font, .foregroundColor: UIColor.white.withAlphaComponent(page.isTitleCaption ? STORY_CAPTION_OPACITY : 1),
                .paragraphStyle: paragraph, .kern: page.isTitleCaption ? 0 : tracking,
            ])
        }
        return (texts[0], texts[1])
    }

    /// The tallest copy among the pages that have a scene and an action, or a scene and no action, at `width`, with the copy at `scale`
    /// and at the text size of `traits` where it is not the screen's own
    private func sharedSceneCopyHeight(width: CGFloat, hasAction: Bool, scale: CGFloat, traits: UITraitCollection? = nil) -> CGFloat {
        let traits = traits ?? traitCollection
        let key = SharedCopy(width: width, category: traits.preferredContentSizeCategory, hasAction: hasAction, scale: scale)
        if let height = sharedCopyHeights[key] { return height }
        let fitting = CGSize(width: width, height: .greatestFiniteMagnitude)
        let height = pages.filter { $0.makeScene != nil && ($0.buttonTitle != nil) == hasAction }.map { page in
            let copy = makeCopy(page, scale: scale, traits: traits)
            let texts = [copy.title, copy.body].filter { $0.length > 0 }
            return texts.reduce(copyStack.spacing * CGFloat(texts.count - 1)) { height, text in
                copySizingLabel.attributedText = text
                return height + copySizingLabel.sizeThatFits(fitting).height
            }
        }.max() ?? 0
        sharedCopyHeights[key] = ceil(height)
        return ceil(height)
    }

    private func setButtonStyle(_ style: StoryPage.ButtonStyle) {
        let (tint, title, isClear, isSolid): (UIColor, UIColor, Bool, Bool) = switch style {
        case .pale: (.white.withAlphaComponent(0.5), .black, false, false)
        case .clear: (STORY_CLEAR_TINT, .white, true, false)
        case .filled(let color): (color, .white, false, true)
        }
        nextButton.configureInteractiveGlass(tintColor: tint, foregroundColor: title)
        nextButton.setGlassClear(isClear)
        nextButton.setGlassSolid(isSolid)
    }

    /// The action stays where both pages have one, its title crossfading in place. Otherwise it leaves with the old copy,
    /// fading out where it stands, or comes with the new copy, rising with it.
    private func updateButton(animated: Bool) {
        finishActionTransition()
        let page = pages[playback.index], title = page.buttonTitle
        let isVisible = title != nil
        let wasVisible = !nextButton.isHidden
        if let title {
            nextButton.setTitle(title, animated: animated && wasVisible)
            nextButton.setImage(page.buttonImage, for: .normal)
            setButtonStyle(page.buttonStyle)
        }
        nextButton.accessibilityLabel = title
        nextButton.isUserInteractionEnabled = isVisible
        nextButton.accessibilityElementsHidden = !isVisible
        updateBackButton(animated: animated)
        guard wasVisible != isVisible else { return }
        let changes = { self.nextButton.setGlassMaterialized(isVisible) }
        guard animated, isMotionEnabled(), nextButton.window != nil else {
            UIView.performWithoutAnimation(changes)
            nextButton.isHidden = !isVisible
            return
        }
        nextButton.isHidden = false
        nextButton.layoutIfNeeded()
        let animator: UIViewPropertyAnimator
        if isVisible {
            nextButton.transform = CGAffineTransform(translationX: 0, y: COPY_RISE)
            animator = UIViewPropertyAnimator(duration: COPY_IN_DURATION, timingParameters: UICubicTimingParameters(
                controlPoint1: CGPoint(x: 0.33, y: 1), controlPoint2: CGPoint(x: 0.68, y: 1)))
            animator.addAnimations {
                changes()
                self.nextButton.transform = .identity
            }
        } else {
            animator = UIViewPropertyAnimator(duration: COPY_OUT_DURATION, curve: .linear, animations: changes)
        }
        animator.addCompletion { [weak self] _ in
            self?.nextButton.isHidden = !isVisible
            self?.nextButton.transform = .identity
            self?.actionAnimator = nil
        }
        actionAnimator = animator
        animator.startAnimation(afterDelay: isVisible ? COPY_IN_DELAY : 0)
    }

    private var hasBackButton: Bool { !turnsByTime && playback.index > 0 }

    /// Shows or hides the back button before the action, which makes room for it
    private func updateBackButton(animated: Bool) {
        let isVisible = hasBackButton, room = isVisible ? ACTION_HEIGHT + BACK_BUTTON_GAP : 0
        guard nextButtonLeading.constant != room else { return }
        // The action's new title and image take their places before it makes room, and do not fly there
        contentBlock.layoutIfNeeded()
        nextButtonLeading.constant = room
        backButton.isHidden = false
        backButton.accessibilityElementsHidden = !isVisible
        let changes = {
            self.backButton.setGlassMaterialized(isVisible)
            self.contentBlock.layoutIfNeeded()
        }
        guard animated, isMotionEnabled(), backButton.window != nil else {
            UIView.performWithoutAnimation(changes)
            backButton.isHidden = !isVisible
            return
        }
        UIView.animate(withDuration: BACK_BUTTON_DURATION, delay: 0, options: [.allowUserInteraction, .beginFromCurrentState, .curveEaseInOut],
                       animations: changes) { [weak self] _ in
            guard let self else { return }
            backButton.isHidden = !hasBackButton
        }
    }

    func finishActionTransition() {
        actionAnimator?.stopAnimation(false)
        actionAnimator?.finishAnimation(at: .end)
        actionAnimator = nil
    }

    /// How much of the stories shows over their page's own background, from 0 to 1: the scene's surfaces and copy, the
    /// copy, the progress and the buttons, which the window fades as it nears the source it closes into or opens out of
    var contentAlpha: CGFloat = 1 {
        didSet {
            for view in [progressView, contentBlock, closeButton] as [UIView] { view.alpha = contentAlpha }
            for case let media as StoryMediaView in mediaContainer.subviews { media.contentAlpha = contentAlpha }
        }
    }

    /// Where the finger has taken the stories: the rectangle they flow toward, their corners and how fast each moves,
    /// and how fast the finger moves
    var dismissalWindow: (rect: CGRect, corners: [CGPoint], velocities: [CGPoint], fingerVelocity: CGPoint)? {
        drag.map { ($0.target, $0.corners, $0.velocities, $0.fingerVelocity) }
    }

    func resetDismissalGeometry() {
        drag?.stop()
        drag = nil
        view.layer.transform = CATransform3DIdentity
        view.transform = .identity
        updatePresentationAppearance()
        dismissalCornerRadius = 0
        dismissalBackdrop = 1
        isDragging = false
    }

    func updatePresentationAppearance() {
        let radius = isCardLayout ? STORY_CARD_CORNER_RADIUS : 0
        view.clipsToBounds = isCardLayout
        view.layer.cornerCurve = .continuous
        view.layer.cornerRadius = radius
        if #available(iOS 26, *) { view.cornerConfiguration = .corners(radius: .fixed(radius)) }
    }

    var presentationCornerRadius: CGFloat {
        isCardLayout ? STORY_CARD_CORNER_RADIUS : StoriesTransition.deviceCornerRadius(for: view)
    }

    private func navigate(forward: Bool) {
        // While a source turns into the first page, the page stays as the source's parts land on it
        guard !isClosing, !isDragging, drag == nil, !playback.pauseReasons.contains(.morph) else { return }
        previousTimestamp = nil
        apply(forward ? playback.next() : playback.previous(), forward: forward)
    }

    private func apply(_ change: StoryPlaybackState.Change, forward: Bool = true, isAutomatic: Bool = false) {
        switch change {
        case .none: break
        case .page:
            lastTurn = CACurrentMediaTime()
            showCurrentPage(animated: true, forward: forward, continues: isAutomatic)
        case .completed:
            close()
            if !completionDelivered { completionDelivered = true; onCompletion?() }
        }
    }

    @objc private func nextPressed() {
        guard pages.indices.contains(playback.index), let makeScreen = pages[playback.index].makeActionScreen else {
            navigate(forward: true)
            return
        }
        let isMeantForPage = lastTurn.map { CACurrentMediaTime() - $0 > ACTION_DELAY } ?? true
        guard !isClosing, presentedViewController == nil, isMeantForPage, let screen = makeScreen() else { return }
        // A sheet leaves the stories on the screen, so they do not learn that they are covered
        setPaused(true, for: .actionScreen)
        screen.onPresentationDismissed = { [weak self] in self?.setPaused(false, for: .actionScreen) }
        present(screen, animated: true)
    }

    @objc private func accessibilityNext() -> Bool { navigate(forward: true); return true }
    @objc private func accessibilityPrevious() -> Bool { navigate(forward: false); return true }

    /// Closes the stories as their close button does, then runs `completion`, as a page that leads elsewhere does
    public func close(then completion: @escaping () -> Void) {
        close(completion: completion)
    }

    private func close(completion: (() -> Void)? = nil) {
        guard !isClosing else { return }
        // A close while the stories spring back from a drag starts from where they are
        drag?.freeze()
        isDragging = false
        isClosing = true
        setPaused(true, for: .dismissal)
        dismiss(animated: true, completion: completion)
    }

    func resumeAfterCancelledDismissal() {
        isClosing = false
        setPaused(false, for: .dismissal)
        setPaused(false, for: .hidden)
        setPaused(false, for: .touch)
        environmentChanged()
    }

    @objc private func tapped(_ gesture: UITapGestureRecognizer) {
        // The second of two quick taps on what the stories open from must not turn the first page
        guard turnsByTime || flight == nil else { return }
        let isLeading = gesture.location(in: view).x < view.bounds.midX
        navigate(forward: isLeading == (view.effectiveUserInterfaceLayoutDirection == .rightToLeft))
    }

    @objc private func held(_ gesture: UILongPressGestureRecognizer) {
        setPaused(gesture.state == .began || gesture.state == .changed, for: .touch)
    }

    @objc private func swiped(_ gesture: UISwipeGestureRecognizer) {
        guard gesture.state == .ended else { return }
        let forward = (gesture.direction == .left) != (view.effectiveUserInterfaceLayoutDirection == .rightToLeft)
        navigate(forward: forward)
    }

    public func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        setPaused(true, for: .scrolling)
    }

    public func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { setPaused(false, for: .scrolling) }
    }

    public func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        setPaused(false, for: .scrolling)
    }

    @objc private func copyScrollPanned(_ gesture: UIPanGestureRecognizer) {
        if gesture.state == .cancelled || gesture.state == .failed {
            setPaused(false, for: .scrolling)
        }
    }

    @objc private func panned(_ gesture: UIPanGestureRecognizer) {
        let translation = gesture.translation(in: view.superview)
        let distance = max(0, translation.y)
        switch gesture.state {
        case .began:
            guard !isClosing, drag == nil, flight == nil else { return }
            isDragging = true
            setPaused(true, for: .dismissal)
            // The source hides as soon as the stories are dragged, even one that stays in place under them, so it
            // never shows twice beside the shrinking stories
            if let source = presentationSource, let anchor = source.resolve(in: view) { source.hide(anchor, evenIfKept: true) }
            // Every system rounds the dragged stories, also where the screen's own radius is unknown
            dismissalCornerRadius = max(presentationCornerRadius, STORY_CARD_CORNER_RADIUS)
            view.clipsToBounds = true
            view.layer.cornerCurve = .continuous
            if #available(iOS 26, *) {
                view.cornerConfiguration = .corners(radius: .fixed(dismissalCornerRadius))
            } else { view.layer.cornerRadius = dismissalCornerRadius }
            let window = StoriesDragWindow(view: view)
            window.timeScale = transitionTimeScale
            window.onDraw = { [weak self] scale in
                guard let self else { return }
                // The screen behind comes back as far as the stories have shrunk on their way to 70 %
                dismissalBackdrop = 1 - min(1, max(0, (1 - scale) / (1 - STORY_DRAG_SCALE.halfway)))
                backdrop?.show(dismissalBackdrop)
            }
            drag = window
            follow(translation, finger: gesture.location(in: view.superview))
            window.fingerVelocity = gesture.velocity(in: view.superview)
        case .changed:
            guard isDragging else { return }
            follow(translation, finger: gesture.location(in: view.superview))
            drag?.fingerVelocity = gesture.velocity(in: view.superview)
        case .ended, .cancelled:
            guard isDragging, let drag else { return }
            drag.fingerVelocity = gesture.velocity(in: view.superview)
            let velocity = drag.fingerVelocity.y
            isDragging = false
            if gesture.state == .ended && (distance > view.bounds.height * 0.2 || velocity > 700) {
                drag.freeze()
                close()
            } else {
                // Let go before it closes, the window flows back to the screen, and the screen behind away again
                drag.springBack { [weak self] in
                    guard let self else { return }
                    if !isCardLayout { presentationSource?.reveal() }
                    resetDismissalGeometry()
                    backdrop?.show(1)
                    backdrop?.settle()
                    resumeAfterCancelledDismissal()
                }
            }
        default: break
        }
    }

    /// The stories flow after the finger, which has moved `translation` since it took hold of them and stands at `finger`
    private func follow(_ translation: CGPoint, finger: CGPoint) {
        guard let drag else { return }
        drag.follow(Self.draggedFrame(rest: drag.rest, translation: translation, finger: finger), finger: finger)
    }

    /// The window the stories flow toward under the finger, which has moved `translation` since it took hold of them and
    /// stands at `finger`. The window follows the finger both ways and shrinks around it as it goes down, to 70 % half
    /// the screen down and on toward half its size, but it never leaves the screen: its bottom slows down as it nears
    /// the screen's, which it stays 16 pt above, so the finger moves on over the window, and the further it does, the
    /// more it shrinks the window around itself instead. Its sides slow down as they near the screen's too.
    private static func draggedFrame(rest: CGRect, translation: CGPoint, finger: CGPoint) -> CGRect {
        let distance = max(0, translation.y), half = max(1, rest.height / 2)
        let (halfway, limit) = STORY_DRAG_SCALE
        let hold = CGPoint(x: finger.x - translation.x, y: finger.y - translation.y)
        let point = CGPoint(x: finger.x, y: hold.y + distance)
        // Beyond half the screen the scale goes on shrinking at the pace it had, ever slower, toward its limit
        let scale = distance <= half ? 1 - (1 - halfway) * distance / half
            : limit + (halfway - limit) * exp(-(1 - halfway) / (halfway - limit) * (distance - half) / half)
        var frame = CGRect(x: point.x + (rest.minX - hold.x) * scale, y: point.y + (rest.minY - hold.y) * scale,
                           width: rest.width * scale, height: rest.height * scale)
        let reach = min(1, distance / STORY_DRAG_MARGIN_REACH)
        frame.origin.y = rubberBand(frame.maxY, limit: rest.maxY - STORY_DRAG_SCREEN_MARGIN * reach,
                                    range: STORY_DRAG_RUBBER * reach) - frame.height
        // How far the finger has gone on past the point of the window it took hold of
        let lag = max(0, point.y - (frame.minY + (hold.y - rest.minY) / max(1, rest.height) * frame.height))
        let shrink = max(limit / scale, 1 / (1 + STORY_DRAG_FINGER_SHRINK * lag / max(1, rest.height)))
        let pivot = CGPoint(x: min(max(point.x, frame.minX), frame.maxX), y: min(point.y, frame.maxY))
        frame = CGRect(x: pivot.x + (frame.minX - pivot.x) * shrink, y: pivot.y + (frame.minY - pivot.y) * shrink,
                       width: frame.width * shrink, height: frame.height * shrink)
        let room = (rest.width - frame.width) / 2, reachable = max(0, room - min(STORY_DRAG_SCREEN_MARGIN, room / 2))
        let offset = frame.midX - rest.midX
        let held = rubberBand(abs(offset), limit: reachable, range: min(STORY_DRAG_RUBBER, reachable / 2))
        frame.origin.x = rest.midX + (offset < 0 ? -held : held) - frame.width / 2
        return frame
    }

    /// `value` as a rubber band lets it near `limit`: as it is up to `range` short of it, then ever slower, never past it
    private static func rubberBand(_ value: CGFloat, limit: CGFloat, range: CGFloat) -> CGFloat {
        guard range > 0 else { return min(value, limit) }
        let start = limit - range
        guard value > start else { return value }
        return start + range * (1 - exp(-(value - start) / range))
    }

    public func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard !isClosing, drag == nil else { return false }
        if let pan = gestureRecognizer as? UIPanGestureRecognizer {
            // The stories are dragged away once their window has opened
            guard flight == nil else { return false }
            let translation = pan.translation(in: view.superview)
            let velocity = pan.velocity(in: view.superview)
            let direction = translation == .zero ? velocity : translation
            return direction.y > abs(direction.x)
        }
        return true
    }

    public func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard let touched = touch.view else { return true }
        // Only a scene's own controls take touches inside the media
        if touched.isDescendant(of: mediaContainer) { return false }
        let buttons = [nextButton, backButton, closeButton]
        if buttons.contains(where: touched.isDescendant) { return false }
        if !turnsByTime, buttons.contains(where: {
            $0.bounds.insetBy(dx: -BUTTON_MISS_DISTANCE, dy: -BUTTON_MISS_DISTANCE).contains(touch.location(in: $0))
        }) { return false }
        if touched.isDescendant(of: copyScrollView), copyScrollView.contentSize.height > copyScrollView.bounds.height + 1 {
            return gestureRecognizer is UILongPressGestureRecognizer || gestureRecognizer is UISwipeGestureRecognizer
        }
        return true
    }

    public func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                                  shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        if gestureRecognizer is UISwipeGestureRecognizer {
            return otherGestureRecognizer is UILongPressGestureRecognizer || otherGestureRecognizer === copyScrollView.panGestureRecognizer
        }
        if otherGestureRecognizer is UISwipeGestureRecognizer {
            return gestureRecognizer is UILongPressGestureRecognizer || gestureRecognizer === copyScrollView.panGestureRecognizer
        }
        if gestureRecognizer is UILongPressGestureRecognizer, otherGestureRecognizer is UIPanGestureRecognizer {
            return otherGestureRecognizer === copyScrollView.panGestureRecognizer || otherGestureRecognizer.view === view
        }
        if otherGestureRecognizer is UILongPressGestureRecognizer, gestureRecognizer is UIPanGestureRecognizer {
            return gestureRecognizer === copyScrollView.panGestureRecognizer || gestureRecognizer.view === view
        }
        return false
    }

    public func animationController(forPresented presented: UIViewController, presenting: UIViewController,
                                    source: UIViewController) -> (any UIViewControllerAnimatedTransitioning)? {
        StoriesTransition(isPresenting: true)
    }

    public func animationController(forDismissed dismissed: UIViewController) -> (any UIViewControllerAnimatedTransitioning)? {
        StoriesTransition(isPresenting: false)
    }

    public func presentationController(forPresented presented: UIViewController, presenting: UIViewController?,
                                       source: UIViewController) -> UIPresentationController? {
        let presentation = StoriesPresentationController(presentedViewController: presented, presenting: presenting)
        self.presentation = presentation
        return presentation
    }
}

/// `cubic-bezier(0.33, 1, 0.68, 1)`, the ease-out the stories' copy comes in with, at `x`
func storiesEaseOut(_ x: CGFloat) -> CGFloat {
    let (x1, y1, x2, y2): (CGFloat, CGFloat, CGFloat, CGFloat) = (0.33, 1, 0.68, 1)
    func bezier(_ t: CGFloat, _ a: CGFloat, _ b: CGFloat) -> CGFloat {
        3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t
    }
    var t = x
    for _ in 0..<8 {
        let error = bezier(t, x1, x2) - x
        let slope = 3 * (1 - t) * (1 - t) * x1 + 6 * (1 - t) * t * (x2 - x1) + 3 * t * t * (1 - x2)
        guard abs(error) > 0.0001, abs(slope) > 0.0001 else { break }
        t = min(1, max(0, t - error / slope))
    }
    return bezier(t, y1, y2)
}

@MainActor private final class StoriesClockTarget: NSObject {
    weak var controller: StoriesViewController?
    init(controller: StoriesViewController) { self.controller = controller }
    @objc func tick(_ link: CADisplayLink) {
        guard let controller else { link.invalidate(); return }
        controller.tick(link)
    }
}

/// Takes no touches itself, only through the media it holds
private final class StoryMediaContainerView: UIView {
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        return hit === self ? nil : hit
    }
}

private final class StoriesRootView: UIView {
    var onAccessibilityScroll: ((UIAccessibilityScrollDirection) -> Bool)?
    var onAccessibilityEscape: (() -> Bool)?
    override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
        onAccessibilityScroll?(direction) ?? false
    }
    override func accessibilityPerformEscape() -> Bool { onAccessibilityEscape?() ?? false }
}
