import CoreImage
import UIKit
import WalletContext
import WalletCore

public final class WalletCardSeasonalView: UIControl {
    public var onDisable: (() -> Void)?
    private let artwork = UIImageView()
    private let particleContainer = UIView()
    private let blurredArtwork = UIImageView()
    private let blurredParticles = UIImageView()
    private static let blurContext = CIContext()
    private var artworkRaster: UIImage?
    private var rasterSize = CGSize.zero
    private var theme: ApiUpdate.UpdateConfig.SeasonalTheme?
    private var garland: NewYearGarlandView?
    private var cardTilt = CGPoint.zero
    /// Whether the card is light, so the garland's light tints it instead of adding to it
    public var isOnLightCard = false {
        didSet { garland?.isOnLightCard = isOnLightCard }
    }
    /// Whether the garland stops where it is, while the card can't show it
    public var isGarlandPaused = false {
        didSet { garland?.isPaused = isGarlandPaused }
    }
    /// A control under the garland that keeps its touches, such as the promotion button
    public weak var controlUnderneath: UIView? {
        didSet { garland?.controlUnderneath = controlUnderneath }
    }
    private weak var garlandHost: UIView?
    private weak var garlandLightHost: UIView?
    private weak var garlandCard: UIView?
    private weak var garlandFrameReference: UIView?
    private var isAnimating = false
    private var displayLink: CADisplayLink?
    private var started: CFTimeInterval = 0
    private var particles: [Particle] = []

    public init() {
        super.init(frame: .zero)
        artwork.contentMode = .scaleAspectFit
        isHidden = true
        addSubview(artwork)
        addSubview(blurredArtwork)
        addSubview(particleContainer)
        addSubview(blurredParticles)
        for view in [artwork, blurredArtwork, particleContainer, blurredParticles] {
            view.isUserInteractionEnabled = false
        }
        addTarget(self, action: #selector(tapped), for: .touchUpInside)
        addInteraction(UIContextMenuInteraction(delegate: self))
        // Silent for VoiceOver, yet reachable by its identifier in UI tests, which a hidden subtree is not
        isAccessibilityElement = false
    }

    public required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    public func configure(theme: ApiUpdate.UpdateConfig.SeasonalTheme?) {
        isHidden = theme == nil
        guard self.theme != theme else { return }
        removeDecoration()
        self.theme = theme
        isHidden = theme == nil
        switch theme {
        case .newYear:
            let garland = NewYearGarlandView()
            garland.setCardTilt(cardTilt)
            garland.isOnLightCard = isOnLightCard
            garland.isPaused = isGarlandPaused
            garland.controlUnderneath = controlUnderneath
            // The hosted garland is outside this view, so it carries its own menu
            garland.addInteraction(UIContextMenuInteraction(delegate: self))
            self.garland = garland
            place(garland)
        case .valentine:
            artwork.image = .airBundle("ValentinesHearts")
        case nil:
            artwork.image = nil
        }
        setNeedsLayout()
    }

    /// The direction of the card's tilt in screen axes from -1 to 1: the side of the card that moves away from the viewer
    public func setCardTilt(_ tilt: CGPoint) {
        cardTilt = tilt
        garland?.setCardTilt(tilt)
    }

    /// Hosts the garland in `host`, outside the card's rounded clip, so a bulb flying past the card's edge stays whole,
    /// and lets it show `card` through a held bulb. Its light draws in `lightHost`, a subview of `card` over the card's
    /// background with the host's geometry, so that it adds to the card. `frameReference` is the view whose space
    /// matches the host's while the host has no transform of its own, so a move of the reference, such as the collapse
    /// of the card content, leaves the garland to the host and its transform.
    public func setGarlandHost(_ host: UIView?, lightHost: UIView?, card: UIView?, frameReference: UIView? = nil) {
        garlandHost = host
        garlandLightHost = lightHost
        garlandCard = card
        garlandFrameReference = frameReference
        if let garland { place(garland) }
    }

    /// Keeps a hosted garland over this view as the card's layers move it
    public func updateGarlandFrame() {
        guard let garland else { return }
        if let host = garland.superview, host !== self {
            garland.frame = (garlandFrameReference ?? host).convert(bounds, from: self)
        } else {
            garland.frame = bounds
        }
    }

    public override var isHidden: Bool {
        didSet { garland?.isHidden = isHidden }
    }

    private func place(_ garland: NewYearGarlandView) {
        garland.refractionSource = garlandCard
        garland.lightHost = garlandLightHost
        (garlandHost ?? self).addSubview(garland)
        garland.isHidden = isHidden
        updateGarlandFrame()
    }

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            finishParticles()
        }
    }

    /// Stops the hearts and keeps the decoration for the next account: a garland takes a while to hang and keeps its mode
    public func prepareForReuse() {
        finishParticles()
    }

    private func removeDecoration() {
        finishParticles()
        garland?.removeFromSuperview()
        garland = nil
        theme = nil
        artwork.image = nil
        artworkRaster = nil
        isHidden = true
    }

    @objc private func tapped() {
        guard !isAnimating, theme == .valentine else { return }
        startParticles()
    }

    private struct Particle {
        let view: UIImageView
        let heart: Bool
        let x = CGFloat.random(in: 0.06...0.94)
        let y = CGFloat.random(in: 0.14...0.86)
        let scale = CGFloat.random(in: 0.5...1.1)
        let rotation = Double.random(in: -10...10)
        let driftX = CGFloat.random(in: -0.06...0.06)
        let driftY = CGFloat.random(in: -0.35...0.12)
        let wiggleX = CGFloat.random(in: 0.008...0.024)
        let wiggleY = CGFloat.random(in: 0.02...0.06)
        let wiggleRotation = Double.random(in: 2...8)
        let speed = Double.random(in: 1.2...2.2)
        let phase = Double.random(in: 0...(Double.pi * 2))
    }

    private func startParticles() {
        guard AppStorageHelper.animations, !UIAccessibility.isReduceMotionEnabled else { return }
        isAnimating = true
        for heart in [true, false] {
            for _ in 0..<Int.random(in: 8...12) {
                let view = UIImageView(image: .airBundle(heart ? "ValentinesHeart" : "ValentinesSparkle"))
                view.contentMode = .scaleAspectFit
                view.isUserInteractionEnabled = false
                particleContainer.addSubview(view)
                particles.append(Particle(view: view, heart: heart))
            }
        }
        started = CACurrentMediaTime()
        displayLink = .makeWeak(owner: self) { owner, _ in owner.updateParticles() }
        updateParticles()
    }

    private func updateParticles() {
        let elapsed = CACurrentMediaTime() - started
        guard elapsed < 3.6 else { finishParticles(); return }
        let progress = min(1, elapsed / 3.2)
        let visibility = easeInOut(min(1, elapsed / 0.4)) * easeInOut(min(1, (3.6 - elapsed) / 0.4))
        for particle in particles {
            let phase = elapsed * particle.speed + particle.phase
            let scale = particle.scale * (1 + 0.05 * sin(phase * 1.5))
            let width = bounds.height * (particle.heart ? 0.52 : 0.36) * scale
            let imageSize = particle.view.image!.size
            particle.view.bounds.size = CGSize(width: width, height: width * imageSize.height / imageSize.width)
            particle.view.center = CGPoint(x: (particle.x + particle.driftX * progress + particle.wiggleX * sin(phase)) * bounds.width,
                                           y: (particle.y + particle.driftY * progress + particle.wiggleY * cos(phase * 1.2)) * bounds.height)
            particle.view.transform = CGAffineTransform(rotationAngle: (particle.rotation + particle.wiggleRotation * sin(phase * 1.1)) * .pi / 180)
            particle.view.alpha = 1
        }
        updateBlur(visibility: visibility)
    }

    // Match SwiftUI's easeInOut curve during the two 0.4 s blur swaps. Rendering
    // is confined to these swaps; the 3.2 s particle motion uses ordinary layers.
    private func easeInOut(_ x: Double) -> Double {
        var low = 0.0, high = 1.0
        for _ in 0..<14 {
            let t = (low + high) / 2, u = 1 - t
            let value = 3 * u * u * t * 0.42 + 3 * u * t * t * 0.58 + t * t * t
            if value < x { low = t } else { high = t }
        }
        let t = (low + high) / 2
        return 3 * (1 - t) * t * t + t * t * t
    }

    private func updateBlur(visibility: CGFloat) {
        let padding: CGFloat = 24
        let paddedBounds = bounds.insetBy(dx: -padding, dy: -padding)
        blurredArtwork.frame = paddedBounds
        blurredParticles.frame = paddedBounds
        let format = UIGraphicsImageRendererFormat()
        format.scale = traitCollection.displayScale
        let renderer = UIGraphicsImageRenderer(size: paddedBounds.size, format: format)
        if artworkRaster == nil || rasterSize != bounds.size {
            rasterSize = bounds.size
            artworkRaster = renderer.image { context in
                context.cgContext.translateBy(x: padding, y: padding)
                artwork.image?.draw(in: artwork.frame)
            }
        }
        func blurred(_ image: UIImage, radius: CGFloat) -> UIImage? {
            guard let source = image.cgImage else { return nil }
            let input = CIImage(cgImage: source)
            let output = input.applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: radius * image.scale])
            guard let result = Self.blurContext.createCGImage(output, from: input.extent) else { return nil }
            return UIImage(cgImage: result, scale: image.scale, orientation: .up)
        }
        artwork.isHidden = true
        blurredArtwork.alpha = 1 - visibility
        if visibility < 0.999, let artworkRaster {
            blurredArtwork.image = blurred(artworkRaster, radius: 8 * visibility)
        }
        particleContainer.isHidden = false
        particleContainer.alpha = 1
        if visibility < 0.999 {
            let raster = renderer.image { context in
                context.cgContext.translateBy(x: padding, y: padding)
                particleContainer.layer.render(in: context.cgContext)
            }
            blurredParticles.image = blurred(raster, radius: 8 * (1 - visibility))
            blurredParticles.alpha = visibility
            particleContainer.isHidden = true
        } else {
            blurredParticles.image = nil
        }
    }

    private func finishParticles() {
        displayLink?.invalidate()
        displayLink = nil
        particles.forEach { $0.view.removeFromSuperview() }
        particles = []
        artwork.alpha = 1
        artwork.isHidden = false
        blurredArtwork.image = nil
        blurredParticles.image = nil
        particleContainer.isHidden = false
        isAnimating = false
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        let imageSize = artwork.image?.size ?? bounds.size
        artwork.frame = CGRect(x: 0, y: 0, width: bounds.width,
                               height: bounds.width * imageSize.height / max(1, imageSize.width))
        particleContainer.frame = bounds
        updateGarlandFrame()
        if !particles.isEmpty { updateParticles() }
    }

    public override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
        guard theme != nil else { return nil }
        return UIContextMenuConfiguration(actionProvider: { [weak self] _ in
            UIMenu(children: [UIAction(title: lang("Disable Seasonal Theming"), image: UIImage(systemName: "eye.slash")) { _ in self?.onDisable?() }])
        })
    }

    deinit { displayLink?.invalidate() }
}
