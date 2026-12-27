import AVFoundation
import UIKit
import WalletContext
import WalletCore

/// The still image remains visible until the video has a frame to display
final class StoryMediaView: UIView {
    private let imageView = UIImageView()
    private let videoView = StoryVideoView()
    private var videoLayer: AVPlayerLayer { videoView.layer as! AVPlayerLayer }
    private let preview: UIImage?
    private let reducedMotionImage: UIImage?
    private let videoURL: URL?
    private let scene: (any StoryScene)?
    private let duration: TimeInterval
    private var sceneTime: TimeInterval = 0
    /// Scenes hold their last frame, complete, while motion is reduced or animations are off, and while VoiceOver runs,
    /// which stops the stories on every page
    private var showsFinalFrame = UIAccessibility.isReduceMotionEnabled || !AppStorageHelper.animations || UIAccessibility.isVoiceOverRunning
    private var player: AVPlayer?
    private var observations: [NSKeyValueObservation] = []
    private var hasFailed = false
    private var isReducedMotion = UIAccessibility.isReduceMotionEnabled
    private(set) var isPlaybackRequested = false

    var hasScene: Bool { scene != nil }

    var isWaitingForFirstFrame: Bool {
        videoURL != nil && !hasFailed && !isReducedMotion && !videoLayer.isReadyForDisplay
    }

    /// Called with true as the person starts holding one of the scene's own controls, and with false as they let go
    var onSceneHold: ((Bool) -> Void)? {
        didSet { scene?.onHold = onSceneHold }
    }

    /// Called with the text the scene shows in place of its page's body
    var onSceneBodyChange: ((String) -> Void)? {
        didSet { scene?.onBodyChange = onSceneBodyChange }
    }

    /// How much of the scene shows over its own background, from 0 to 1; a picture or a video is the page's background
    var contentAlpha: CGFloat = 1 {
        didSet { scene?.contentAlpha = contentAlpha }
    }

    /// Whether the media is the page shown, the only one whose scene VoiceOver reaches: a scene offers its own controls
    /// to VoiceOver, and everything else of the media stays hidden from it
    var isCurrent = false {
        didSet { accessibilityElementsHidden = !isCurrent || scene == nil }
    }

    /// The space a scene centers its artwork in, between the close button and the copy
    var sceneContentArea: CGRect = .zero {
        didSet {
            guard sceneContentArea != oldValue else { return }
            scene?.contentArea = sceneContentArea
        }
    }

    init(page: StoryPage) {
        preview = page.image
        reducedMotionImage = page.reducedMotionImage ?? page.image
        if let url = page.videoURL, url.isFileURL || ["https", "http"].contains(url.scheme?.lowercased() ?? "") {
            videoURL = url
        } else {
            videoURL = nil
        }
        scene = page.makeScene?()
        duration = page.duration
        super.init(frame: .zero)
        accessibilityElementsHidden = true
        imageView.image = isReducedMotion ? reducedMotionImage : preview
        imageView.contentMode = .scaleAspectFill
        imageView.clipsToBounds = true
        videoLayer.videoGravity = .resizeAspectFill
        addSubview(videoView)
        addSubview(imageView)
        if let scene {
            addSubview(scene)
            showScene(at: 0)
        }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    /// Only a scene's own controls take touches here; the stories take every other touch
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard let scene, !isHidden, alpha > 0.01 else { return nil }
        let hit = scene.hitTest(convert(point, to: scene), with: event)
        return hit === scene ? nil : hit
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        imageView.frame = bounds
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        videoView.frame = bounds
        CATransaction.commit()
        UIView.performWithoutAnimation { scene?.frame = bounds }
    }

    /// Whether a finger dragged across the page moves its artwork
    var takesPans: Bool { scene != nil && !showsFinalFrame }

    /// Passes a finger dragged across the page on to the scene
    func panScene(_ gesture: UIPanGestureRecognizer) { scene?.panned(gesture) }

    /// The scene's part that a source's part of the same name turns into
    func storyPart(_ name: StoryPartName) -> UIView? {
        scene?.storyPart(name)
    }

    /// Whether the scene's part of that name looks as the source's does
    func storyPartIsLikeSource(_ name: StoryPartName) -> Bool {
        scene?.storyPartIsLikeSource(name) ?? true
    }

    /// What shows of the scene's part of that name, in the part's own space, or `nil` for the view's bounds
    func storyPartShown(_ name: StoryPartName) -> CGRect? {
        scene?.storyPartShown(name)
    }

    /// What the scene shows on its part of that name from outside it
    func storyPartCompanions(_ name: StoryPartName) -> [StoryPartCompanion] {
        scene?.storyPartCompanions(name) ?? []
    }

    /// Shows the scene's surfaces in place from its first frame, as the stories open out of a source drawn of parts
    func skipSceneEntrance() {
        scene?.skipEntrance()
    }

    /// Continues from the scene of `previous`, whose page has just run out, unless the scenes show their last frames
    func continueScene(from previous: StoryMediaView) -> Bool {
        guard !showsFinalFrame, let scene, let previousScene = previous.scene else { return false }
        return scene.handOff(from: previousScene)
    }

    /// Shows the scene `time` seconds into the page, or its last frame while motion is reduced or animations are off
    func showScene(at time: TimeInterval) {
        sceneTime = time
        scene?.show(at: showsFinalFrame ? duration : time)
    }

    func setPlaying(_ isPlaying: Bool, reduceMotion: Bool = UIAccessibility.isReduceMotionEnabled,
                    isVoiceOverRunning: Bool = UIAccessibility.isVoiceOverRunning) {
        isReducedMotion = reduceMotion
        showsFinalFrame = reduceMotion || !AppStorageHelper.animations || isVoiceOverRunning
        isPlaybackRequested = isPlaying && !reduceMotion
        imageView.image = reduceMotion || hasFailed ? reducedMotionImage : preview
        if isPlaybackRequested {
            preparePlayback()
        }
        updateVideoVisibility()
        showScene(at: sceneTime)
    }

    func preparePlayback() {
        guard !isReducedMotion, !UIAccessibility.isReduceMotionEnabled else { return }
        preparePlayer()
    }

    private func preparePlayer() {
        guard player == nil, !hasFailed, let videoURL else { return }
        guard AudioHelpers.prepareForMutedVideo() else {
            stopVideo()
            return
        }
        let item = AVPlayerItem(url: videoURL)
        let player = AVPlayer(playerItem: item)
        player.isMuted = true
        player.actionAtItemEnd = .pause
        self.player = player
        videoLayer.player = player
        observations.append(videoLayer.observe(\.isReadyForDisplay, options: [.initial, .new]) { [weak self] _, _ in
            Task { @MainActor [weak self] in self?.updateVideoVisibility() }
        })
        observations.append(player.observe(\.status, options: [.new]) { [weak self] player, _ in
            guard player.status == .failed else { return }
            Task { @MainActor [weak self] in self?.stopVideo() }
        })
        observations.append(item.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
            guard item.status == .failed else { return }
            Task { @MainActor [weak self] in self?.stopVideo() }
        })
    }

    private func updateVideoVisibility() {
        let isReady = videoLayer.isReadyForDisplay && !hasFailed
        setVideoVisible(isReady && !isReducedMotion)
        if isPlaybackRequested && isReady && AudioHelpers.prepareForMutedVideo() {
            player?.play()
        } else {
            player?.pause()
        }
    }

    private func setVideoVisible(_ isVisible: Bool) {
        let opacity: Float = isVisible ? 0 : 1
        let layer = imageView.layer
        guard layer.opacity != opacity else { return }
        let previous = layer.presentation()?.opacity ?? layer.opacity
        layer.removeAnimation(forKey: "storyVideoVisibility")
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer.opacity = opacity
        CATransaction.commit()
        if TradeMotion.enabled {
            let animation = CABasicAnimation(keyPath: "opacity")
            animation.fromValue = previous
            animation.toValue = opacity
            animation.duration = 0.2
            layer.add(animation, forKey: "storyVideoVisibility")
        }
    }

    private func stopVideo() {
        hasFailed = true
        player?.pause()
        imageView.image = reducedMotionImage
        setVideoVisible(false)
        videoLayer.player = nil
        player = nil
        observations.removeAll()
    }
}

private final class StoryVideoView: UIView {
    override class var layerClass: AnyClass { AVPlayerLayer.self }
}

final class StoryProgressView: UIView {
    private let tracks: [CALayer]
    private let fills: [CALayer]
    private var index = 0
    private var progress: CGFloat = 0

    init(count: Int) {
        tracks = (0..<count).map { _ in CALayer() }
        fills = (0..<count).map { _ in CALayer() }
        super.init(frame: .zero)
        accessibilityElementsHidden = true
        for (track, fill) in zip(tracks, fills) {
            track.backgroundColor = UIColor.white.withAlphaComponent(0.35).cgColor
            track.cornerRadius = 1.5
            fill.backgroundColor = UIColor.white.cgColor
            fill.cornerRadius = 1.5
            track.addSublayer(fill)
            layer.addSublayer(track)
        }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func update(index: Int, progress: CGFloat) {
        self.index = index
        self.progress = progress
        setNeedsLayout()
        layoutIfNeeded()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard !tracks.isEmpty else { return }
        let gap: CGFloat = 4
        let width = max(0, (bounds.width - CGFloat(tracks.count - 1) * gap) / CGFloat(tracks.count))
        let isRTL = effectiveUserInterfaceLayoutDirection == .rightToLeft
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for i in tracks.indices {
            let visualIndex = isRTL ? tracks.count - 1 - i : i
            tracks[i].frame = CGRect(x: CGFloat(visualIndex) * (width + gap), y: 0, width: width, height: bounds.height)
            let fraction = i < index ? 1 : i == index ? progress : 0
            let fillWidth = width * fraction
            fills[i].frame = CGRect(x: isRTL ? width - fillWidth : 0, y: 0, width: fillWidth, height: bounds.height)
        }
        CATransaction.commit()
    }
}

/// The same broad alpha ramp used by the native NFT page sweep, without image readback.
final class StorySweepMaskView: UIView {
    override class var layerClass: AnyClass { CAGradientLayer.self }

    init(size: CGSize, isRTL: Bool) {
        super.init(frame: CGRect(origin: .zero, size: CGSize(width: size.width * 4, height: size.height)))
        let gradient = layer as! CAGradientLayer
        gradient.colors = [UIColor.clear.cgColor, UIColor.white.cgColor, UIColor.white.cgColor]
        gradient.locations = [0, 0.75, 1]
        gradient.startPoint = CGPoint(x: isRTL ? 1 : 0, y: 0.5)
        gradient.endPoint = CGPoint(x: isRTL ? 0 : 1, y: 0.5)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
}
