import MetalKit
import UIComponents
import UIKit
import WalletContext

/// What the pages of one recap draw with. The pages hold it, so its memory goes when the stories close.
@MainActor final class YearRecapStudio {
    private(set) lazy var renderer: GlassRenderer? = {
        guard let device = MTLCreateSystemDefaultDevice(), let library = try? device.makeDefaultLibrary(bundle: .module) else { return nil }
        return GlassRenderer(library: library, fonts: Self.fonts)
    }()
    private let skyClock = YearRecapSkyClock()

    /// `value` is what the artwork shows, for VoiceOver
    func scene(_ makeArtwork: @escaping @Sendable (GlassRenderer) -> (any GlassArtwork)?, value: String,
               layout: YearRecapSceneView.Layout = .init(share: 1, lift: 0)) -> YearRecapSceneView {
        YearRecapSceneView(renderer: renderer, skyClock: skyClock, makeArtwork: makeArtwork, value: value, layout: layout)
    }

    /// The app's logo in white on a blue disc, `side` pixels wide
    nonisolated static func logo(side: CGFloat) -> CGImage? { IS_GRAMWALLET ? gramLogo : picture(of: .airBundle("LogoCoin"), height: side) }

    /// The logo of the GRAM token
    nonisolated static var gramLogo: CGImage? { picture(of: .airBundle("PerpsStoryGram"), height: 512) }

    /// The white diamond of that logo
    nonisolated static var gramMark: CGImage? { picture(of: .airBundle("GramMark")) }

    nonisolated static var starsMark: CGImage? { picture(of: .airBundle("TelegramStarsMark")) }

    /// The paper plane of Telegram
    nonisolated static var telegramMark: CGImage? { picture(of: .airBundle("TelegramMark")) }

    private static var fonts: GlassFonts {
        func font(_ weight: UIFont.Weight) -> CTFont { YearRecapFont.font(ofSize: 64, weight: weight) as CTFont }
        return GlassFonts(number: numberFont as CTFont, title: font(.bold), label: font(.semibold), row: font(.regular), boldRow: font(.semibold))
    }

    /// The font of the app's amounts, which has Latin letters alone, with the system's rounded one for the rest
    private static var numberFont: UIFont {
        let amounts = UIFont.compactRounded(ofSize: 64, weight: .bold)
        let system = UIFont.systemFont(ofSize: 64, weight: .bold).fontDescriptor
        let fallback = system.withDesign(.rounded) ?? system
        return UIFont(descriptor: amounts.fontDescriptor.addingAttributes([.cascadeList: [fallback]]), size: 64)
    }

    /// `image` for figures to be raised from or to show as it is, `height` pixels tall
    nonisolated static func picture(of image: UIImage, height: CGFloat = 256) -> CGImage? {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.preferredRange = .standard
        let size = CGSize(width: height * image.size.width / image.size.height, height: height)
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }.cgImage
    }
}

/// The longest step of a page's time that is felt. A page that starts over or shows its last frame at once jumps further.
private let LONGEST_STEP: TimeInterval = 0.25

/// The time in the sky that all the pages share, so that the snow falls on as one page gives way to another
@MainActor private final class YearRecapSkyClock {
    private(set) var time: TimeInterval = 0
    private var lastStep: TimeInterval = 0
    private weak var page: YearRecapSceneView?
    private weak var previousPage: YearRecapSceneView?

    /// Moves the time on by one more frame of `page`, unless the stories were held before it
    func step(on page: YearRecapSceneView) {
        let now = CACurrentMediaTime()
        if now - lastStep < LONGEST_STEP { time += now - lastStep }
        lastStep = now
        if page !== self.page { (previousPage, self.page) = (self.page, page) }
        // It still shows through until the sweep to the page is over
        previousPage?.showSky()
    }
}

/// A page of the recap: its artwork on the sky all the pages share
final class YearRecapSceneView: UIView, StoryScene, MTKViewDelegate {
    /// How large everything but the number and the titles is, and how many points higher than in the middle of its room
    struct Layout {
        let share: CGFloat
        let lift: CGFloat
    }

    private let renderer: GlassRenderer?
    private let makeArtwork: @Sendable (GlassRenderer) -> (any GlassArtwork)?
    private var making: Task<Void, Never>?
    private var isMakingInterrupted = false
    private var artwork: (any GlassArtwork)?
    private let layout: Layout
    private var taps: [GlassTap] = []
    private let canvas: MTKView
    private var time: TimeInterval = 0
    private let skyClock: YearRecapSkyClock
    private var skyTime: TimeInterval = 0
    /// Once the artwork has been made, or could not be
    private(set) var isReady = false
    let sharesBackground = true

    var contentArea: CGRect = .zero {
        didSet { canvas.setNeedsDisplay() }
    }

    /// The sky is the background, which stays as the stories open and close
    var contentAlpha: CGFloat = 1 {
        didSet { canvas.setNeedsDisplay() }
    }

    fileprivate init(renderer: GlassRenderer?, skyClock: YearRecapSkyClock, makeArtwork: @escaping @Sendable (GlassRenderer) -> (any GlassArtwork)?,
                     value: String, layout: Layout) {
        self.renderer = renderer
        self.makeArtwork = makeArtwork
        self.skyClock = skyClock
        self.layout = layout
        canvas = MTKView(frame: .zero, device: renderer?.device)
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        isAccessibilityElement = true
        accessibilityLabel = value
        // Shows where the device has no Metal to draw with
        backgroundColor = UIColor(hex: "#1F55CC")
        canvas.isHidden = renderer == nil
        canvas.colorPixelFormat = GlassRenderer.pixelFormat
        // The stories set the time and with it the moment to draw at
        canvas.isPaused = true
        canvas.enableSetNeedsDisplay = true
        canvas.delegate = self
        addSubview(canvas)
        NotificationCenter.default.addObserver(self, selector: #selector(appDidEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(appDidBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
        make()
    }

    private func make() {
        guard let renderer else { isReady = true; return }
        making?.cancel()
        making = Task { [weak self, makeArtwork] in
            // On the main thread it would stop the page shown now for a few frames
            let artwork = await Task.detached(priority: .userInitiated) { makeArtwork(renderer) }.value
            guard !Task.isCancelled else { return }
            self?.show(artwork)
            await artwork?.load()
            guard !Task.isCancelled else { return }
            self?.redraw()
            self?.making = nil
        }
    }

    /// The GPU refuses what an app in the background asks it for, so the artwork made meanwhile lacks parts of its textures
    @objc private func appDidEnterBackground() {
        if making != nil { isMakingInterrupted = true }
    }

    @objc private func appDidBecomeActive() {
        if isMakingInterrupted {
            isMakingInterrupted = false
            make()
        }
        // An app in the background draws nothing
        redraw()
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    private func show(_ artwork: (any GlassArtwork)?) {
        self.artwork = artwork
        taps = (artwork?.taps ?? []).sorted { $0.time < $1.time }
        isReady = true
        redraw()
    }

    private func redraw() { canvas.setNeedsDisplay() }

    func show(at time: TimeInterval) {
        playTaps(until: time)
        // A page prepared ahead is not on the screen yet, and one that waits for its artwork stays at its start under the falling snow
        if window != nil, time != self.time || time == 0 && !isReady { skyClock.step(on: self) }
        if time != self.time {
            self.time = time
            canvas.setNeedsDisplay()
        }
        showSky()
    }

    /// Brings the sky up to the time that all the pages share
    fileprivate func showSky() {
        guard window != nil, skyTime != skyClock.time else { return }
        skyTime = skyClock.time
        canvas.setNeedsDisplay()
    }

    private func playTaps(until end: TimeInterval) {
        // One that finds the engine asleep can come late or not at all
        if time == 0 || end < time {
            for feel in GlassTap.Feel.allCases { taps.first { $0.feel == feel }.map { Haptics.prepare($0.haptic) } }
        }
        // Two at once would blur into one, so the stronger one stands for both
        guard end - time < LONGEST_STEP,
              let tap = taps.filter({ $0.time > time && $0.time <= end }).max(by: { $0.strength < $1.strength }) else { return }
        Haptics.play(tap.haptic)
        taps.first { $0.time > end }.map { Haptics.prepare($0.haptic) }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        canvas.frame = bounds
    }

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) { view.setNeedsDisplay() }

    func draw(in view: MTKView) {
        guard let renderer, !contentArea.isEmpty, let drawable = view.currentDrawable else { return }
        let board = GlassBoard(in: contentArea, on: bounds.size, hasCopy: true, share: layout.share, lift: layout.lift)
        let moment = GlassMoment(turningAt: time, skyTime: skyClock.time), frame = artwork?.frame(at: moment, on: board) ?? .sky(at: moment, on: board)
        renderer.draw(frame, on: board.stage(contentAlpha: contentAlpha), into: drawable.texture) { $0.present(drawable) }
    }
}

private extension GlassTap {
    var haptic: HapticType {
        let strength = CGFloat(strength)
        return switch feel {
        case .tick: .tick(strength: strength)
        case .thump: .thump(strength: strength)
        case .landing: .landing(strength: strength)
        }
    }
}
