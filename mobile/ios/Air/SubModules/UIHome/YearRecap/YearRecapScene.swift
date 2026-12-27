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

    /// `value` is what the artwork shows, for VoiceOver
    func scene(_ makeArtwork: @MainActor (GlassRenderer) -> (any GlassArtwork)?, value: String,
               layout: YearRecapSceneView.Layout = .init(share: 1, lift: 0)) -> YearRecapSceneView {
        YearRecapSceneView(renderer: renderer, artwork: renderer.flatMap(makeArtwork), value: value, layout: layout)
    }

    /// The app's logo in white on a blue disc, `side` pixels wide
    static func logo(side: CGFloat) -> CGImage? { IS_GRAMWALLET ? gramLogo : picture(of: .airBundle("LogoCoin"), height: side) }

    /// The logo of the GRAM token
    static var gramLogo: CGImage? { picture(of: .airBundle("PerpsStoryGram"), height: 512) }

    /// The white diamond of that logo
    static var gramMark: CGImage? { picture(of: .airBundle("GramMark")) }

    static var starsMark: CGImage? { picture(of: .airBundle("TelegramStarsMark")) }

    /// The paper plane of Telegram
    static var telegramMark: CGImage? { picture(of: .airBundle("TelegramMark")) }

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
    static func picture(of image: UIImage, height: CGFloat = 256) -> CGImage? {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.preferredRange = .standard
        let size = CGSize(width: height * image.size.width / image.size.height, height: height)
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }.cgImage
    }
}

/// The longest step of a page's time that is felt. A page that starts over or shows its last frame at once jumps further.
private let LONGEST_STEP: TimeInterval = 0.25

/// A page of the recap: its artwork on the sky all the pages share
final class YearRecapSceneView: UIView, StoryScene, MTKViewDelegate {
    /// How large everything but the number and the titles is, and how many points higher than in the middle of its room
    struct Layout {
        let share: CGFloat
        let lift: CGFloat
    }

    private let renderer: GlassRenderer?
    private let artwork: (any GlassArtwork)?
    private let layout: Layout
    private let taps: [GlassTap]
    private let canvas: MTKView
    private var time: TimeInterval = 0
    private var swing = GlassSwing()

    var contentArea: CGRect = .zero {
        didSet { canvas.setNeedsDisplay() }
    }

    /// The sky is the background, which stays as the stories open and close
    var contentAlpha: CGFloat = 1 {
        didSet { canvas.setNeedsDisplay() }
    }

    init(renderer: GlassRenderer?, artwork: (any GlassArtwork)?, value: String, layout: Layout) {
        self.renderer = renderer
        self.artwork = artwork
        self.layout = layout
        taps = (artwork?.taps ?? []).sorted { $0.time < $1.time }
        canvas = MTKView(frame: .zero, device: renderer?.device)
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        isAccessibilityElement = true
        accessibilityLabel = value
        // Shows where the device has no Metal to draw with
        backgroundColor = UIColor(hex: "#1F55CC")
        canvas.isHidden = artwork == nil
        canvas.colorPixelFormat = GlassRenderer.pixelFormat
        // The stories set the time and with it the moment to draw at
        canvas.isPaused = true
        canvas.enableSetNeedsDisplay = true
        canvas.delegate = self
        addSubview(canvas)
        // An app in the background draws nothing
        NotificationCenter.default.addObserver(self, selector: #selector(redraw), name: UIApplication.didBecomeActiveNotification, object: nil)
        guard let artwork else { return }
        Task { [weak self] in
            await artwork.load()
            self?.redraw()
        }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    @objc private func redraw() { canvas.setNeedsDisplay() }

    func show(at time: TimeInterval) {
        playTaps(until: time)
        guard time != self.time else { return }
        swing.advance(by: time - self.time)
        self.time = time
        canvas.setNeedsDisplay()
    }

    /// Turns the artwork under the finger
    func panned(_ gesture: UIPanGestureRecognizer) {
        switch gesture.state {
        case .began:
            gesture.setTranslation(.zero, in: self)
            swing.grab()
        case .changed: swing.drag(by: gesture.translation(in: self))
        case .ended: swing.letGo(at: gesture.velocity(in: self))
        case .cancelled: swing.letGo(at: .zero)
        default: break
        }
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
        guard let renderer, let artwork, !contentArea.isEmpty, let drawable = view.currentDrawable else { return }
        let board = GlassBoard(in: contentArea, on: bounds.size, hasCopy: true, share: layout.share, lift: layout.lift)
        let frame = artwork.frame(at: GlassMoment(time: time, turn: swing.turn), on: board)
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
