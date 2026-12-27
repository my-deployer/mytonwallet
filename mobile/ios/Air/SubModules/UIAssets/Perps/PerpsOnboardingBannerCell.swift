import Combine
import ContextMenuKit
import UIComponents
import UIKit
import WalletContext

/// The onboarding banner of the Futures home without positions: the intro story's blue mesh, the title, the line under
/// it and a clear button on one side, and the intro's chart card on the other, cut by the banner's corner. It grows into
/// the stories when tapped.
final class PerpsOnboardingBannerCell: UICollectionViewCell, UIGestureRecognizerDelegate, StoriesMorphSource {
    private struct Metrics {
        let isWide: Bool
        let textX: CGFloat
        let textWidth: CGFloat
        /// On a phone the title runs on over the card's side, up to the close button, as the card starts under it
        let titleWidth: CGFloat
        let cardX: CGFloat
        let cardTop: CGFloat
        let cardOverhang: CGFloat
        let cardScale: CGFloat
        let minimumHeight: CGFloat

        init(width: CGFloat) {
            isWide = width >= 560
            if isWide {
                textX = 28
                cardX = max(width / 2, width - 328)
                textWidth = max(1, min(300, cardX - textX - 64))
                titleWidth = textWidth
                cardTop = 52
                cardOverhang = 32
                cardScale = 0.85
                minimumHeight = 204
            } else {
                textX = 20
                cardX = (width * 206 / 370).rounded()
                textWidth = max(1, cardX - textX - 12)
                titleWidth = max(textWidth, width - textX - 5 - 44)
                cardTop = 54
                cardOverhang = 26
                cardScale = 0.75
                minimumHeight = 182
            }
        }

        /// The text block: title, description, the gap and the button
        func blockHeight(textHeight: CGFloat) -> CGFloat {
            textHeight + PerpsOnboardingBannerCell.buttonGap + PerpsOnboardingBannerCell.buttonHeight
        }

        func height(textHeight: CGFloat) -> CGFloat {
            max(minimumHeight, blockHeight(textHeight: textHeight) + (isWide ? 82 : 40))
        }

        /// The card starts 6 pt under a title that takes more than one line
        func cardY(titleBottom: CGFloat) -> CGFloat {
            isWide ? cardTop : max(cardTop, titleBottom + 6)
        }
    }

    private static let cornerRadius: CGFloat = 28
    private static let titleGap: CGFloat = 4
    private static let buttonGap: CGFloat = 30
    private static let buttonHeight: CGFloat = 40
    /// The mesh spreads this far beyond each edge before its blur, and keeps this much more around the banner to drift in
    private static let meshDriftMargin: CGFloat = 20

    var onOpen: (() -> Void)?
    var onDismiss: (() -> Void)?
    private let mesh = CALayer()
    private let pattern = CALayer()
    private let card = PerpsOnboardingBannerCard()
    private let titleLabel = UILabel()
    private let descriptionLabel = UILabel()
    private let closeButton = UIButton(type: .custom)
    private var layoutWidth: CGFloat?
    private var meshSize: CGSize?
    private var patternKey: String?
    private let button = WInteractiveGlassButton(style: .primary)
    private let bannerTap = PerpsOnboardingPressGestureRecognizer(target: nil, action: nil)
    private var contentIdentity = UUID()
    private var isPreparingPresentation = false
    /// The open button as it showed at rest when a finger last came down on it
    private var restingButtonPicture: UIImage?
    private var motionSubscription: AnyCancellable?

    func presentationSource() -> StoriesPresentationSource {
        let identity = contentIdentity
        let source = StoriesPresentationSource(view: contentView, cornerRadius: contentView.layer.cornerRadius, prepareForPresentation: { [weak self] in
            guard let self, contentIdentity == identity else { return {} }
            let visibleTransform = layer.presentation()?.sublayerTransform ?? layer.sublayerTransform
            resetPressAnimation(to: visibleTransform)
            isPreparingPresentation = true
            return { [weak self] in
                guard let self, contentIdentity == identity else { return }
                resetPressAnimation()
                isPreparingPresentation = false
            }
        }) { [weak self] in
            self?.contentIdentity == identity && self?.onOpen != nil
        }
        // The banner turns into the intro story part by part
        source.morph = self
        return source
    }

    // MARK: - Parts

    func morphPictures(in view: UIView) -> [StoriesMorphPicture] {
        guard view === contentView else { return [] }
        let bounds = contentView.bounds
        var pictures: [StoriesMorphPicture] = []
        // The background: the banner's color and its mesh where its drift has taken it
        let format = UIGraphicsImageRendererFormat.preferred()
        format.opaque = true
        let background = UIGraphicsImageRenderer(bounds: bounds, format: format).image { context in
            let cg = context.cgContext
            cg.setFillColor(PerpsStoryPalette.blue.base.cgColor)
            cg.fill(bounds)
            let shown = mesh.presentation() ?? mesh
            cg.translateBy(x: shown.position.x, y: shown.position.y)
            cg.concatenate(CATransform3DGetAffineTransform(shown.transform))
            cg.translateBy(x: -shown.bounds.width * shown.anchorPoint.x, y: -shown.bounds.height * shown.anchorPoint.y)
            mesh.render(in: cg)
        }
        pictures.append(.init(name: .background, frame: bounds, image: background))
        // The icons between the text and the card on an iPad
        if let icons = pattern.sublayers, !icons.isEmpty {
            let frame = icons.map(\.frame).reduce(icons[0].frame) { $0.union($1) }.insetBy(dx: -2, dy: -2)
            let image = Self.picture(of: frame) { pattern.render(in: $0) }
            pictures.append(.init(name: .pattern, frame: frame, image: image))
        }
        for (name, label) in [(StoryPartName.title, titleLabel), (.body, descriptionLabel)] where !label.isHidden {
            let shown = label.storiesTextRect
            let frame = shown.offsetBy(dx: label.frame.minX, dy: label.frame.minY)
            let image = Self.picture(of: shown) { label.layer.render(in: $0) }
            pictures.append(.init(name: name, frame: frame, image: image, fontSize: label.storiesFontSize))
        }
        // The open button as it rests, its glass and all, even when a finger has just pressed it
        if !button.isHidden {
            let image = restingButtonPicture.flatMap { $0.size == button.bounds.size ? $0 : nil } ?? Self.picture(of: button, in: button.bounds)
            pictures.append(.init(name: .button, frame: button.frame, image: image))
        }
        // Of the close button, its cross alone, which turns into the stories' cross
        if !closeButton.isHidden {
            let glyph = closeButton.imageView.map(\.frame).flatMap { $0.isEmpty ? nil : $0 } ?? closeButton.bounds
            pictures.append(.init(name: .close, frame: glyph.offsetBy(dx: closeButton.frame.minX, dy: closeButton.frame.minY),
                                  image: Self.picture(of: closeButton, in: glyph)))
        }
        return pictures
    }

    /// `rect` of `view`, in the view's own space, as the screen shows it
    private static func picture(of view: UIView, in rect: CGRect) -> UIImage {
        UIGraphicsImageRenderer(bounds: rect).image { context in
            if !view.drawHierarchy(in: view.bounds, afterScreenUpdates: false) { view.layer.render(in: context.cgContext) }
        }
    }

    /// The open button's glass swells and brightens under a finger, and a picture of it then shows it cut square by its
    /// edges, so its picture is taken as the finger comes down, while the screen still shows it at rest. The picture is
    /// kept until the next touch, and a resized button takes a fresh one.
    private func keepRestingButtonPicture() {
        restingButtonPicture = Self.picture(of: button, in: button.bounds)
    }

    func makeMorphCard(in view: UIView) -> StoriesMorphCard? {
        guard view === contentView, let layout = card.layout else { return nil }
        return PerpsOnboardingBannerCard.makeMorphCopy(layout: layout, frame: card.frame)
    }

    /// `rect` of the banner, drawn by `draw` in the banner's own space
    private static func picture(of rect: CGRect, draw: (CGContext) -> Void) -> UIImage {
        UIGraphicsImageRenderer(bounds: rect).image { draw($0.cgContext) }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        accessibilityIdentifier = "futures_home_onboarding_banner"
        contentView.layer.cornerRadius = Self.cornerRadius
        contentView.layer.cornerCurve = .continuous
        contentView.clipsToBounds = true
        contentView.backgroundColor = PerpsStoryPalette.blue.base
        mesh.magnificationFilter = .linear
        contentView.layer.addSublayer(mesh)
        contentView.layer.addSublayer(pattern)
        card.accessibilityIdentifier = "futures_home_onboarding_illustration"
        contentView.addSubview(card)

        titleLabel.accessibilityTraits.insert(.header)
        titleLabel.accessibilityIdentifier = "futures_home_onboarding_title"
        descriptionLabel.accessibilityIdentifier = "futures_home_onboarding_description"
        for label in [titleLabel, descriptionLabel] { label.numberOfLines = 0 }
        button.setTitle(lang("PerpsOnboardingOpen"), for: .normal)
        button.customTitleFont = WTypography.uiFont(.capsuleButton).withSize(15)
        button.configureInteractiveGlass(tintColor: .white.withAlphaComponent(0.18), foregroundColor: .white)
        button.setGlassClear(true)
        button.accessibilityIdentifier = "futures_home_onboarding_open"
        // The glass button takes its touches with its own glass, so it never sends `.touchDown`: a recognizer that only
        // watches sees the finger come down
        let buttonTouch = PerpsOnboardingTouchDownObserver(target: nil, action: nil)
        buttonTouch.onTouchDown = { [weak self] in self?.keepRestingButtonPicture() }
        button.addGestureRecognizer(buttonTouch)
        button.addAction(UIAction { [weak self] _ in self?.onOpen?() }, for: .touchUpInside)
        // The cross of the banners on the wallet home, white at 60 % on the blue
        closeButton.setImage(UIImage.airBundle("PerpsOnboardingClose").withRenderingMode(.alwaysTemplate), for: .normal)
        closeButton.tintColor = .white.withAlphaComponent(0.6)
        closeButton.accessibilityLabel = lang("Close")
        closeButton.accessibilityIdentifier = "futures_home_onboarding_dismiss"
        closeButton.addAction(UIAction { [weak self] _ in self?.onDismiss?() }, for: .touchUpInside)
        for view in [titleLabel, descriptionLabel, button, closeButton] { contentView.addSubview(view) }
        configureLayout(width: max(frame.width, 1))
        bannerTap.delegate = self
        bannerTap.onPress = { [weak self] pressed in self?.setPressed(pressed) }
        bannerTap.onTap = { [weak self] in self?.onOpen?() }
        addGestureRecognizer(bannerTap)
        accessibilityElements = [titleLabel, descriptionLabel, button, closeButton]
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        motionSubscription = window == nil ? nil : TradeMotion.observeEnabled { [weak self] in self?.startDrift() }
        startDrift()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let bounds = contentView.bounds
        let width = bounds.width
        let metrics = Metrics(width: width)
        configureLayout(width: width)
        let isRTL = effectiveUserInterfaceLayoutDirection == .rightToLeft
        let mirror = { (x: CGFloat, w: CGFloat) in isRTL ? width - x - w : x }
        let (titleHeight, descriptionHeight) = textHeights(metrics)
        let textHeight = titleHeight + Self.titleGap + descriptionHeight
        let blockTop = metrics.isWide ? ((bounds.height - metrics.blockHeight(textHeight: textHeight)) / 2).rounded() : 20
        titleLabel.frame = CGRect(x: mirror(metrics.textX, metrics.titleWidth), y: blockTop, width: metrics.titleWidth, height: titleHeight)
        descriptionLabel.frame = CGRect(x: mirror(metrics.textX, metrics.textWidth), y: titleLabel.frame.maxY + Self.titleGap,
                                        width: metrics.textWidth, height: descriptionHeight)
        let buttonWidth = min(metrics.textWidth, ceil(button.glassTitleLabel.sizeThatFits(.init(width: metrics.textWidth, height: Self.buttonHeight)).width) + 44)
        let buttonTop = metrics.isWide ? descriptionLabel.frame.maxY + Self.buttonGap : bounds.height - 20 - Self.buttonHeight
        button.frame = CGRect(x: mirror(metrics.textX, buttonWidth), y: buttonTop, width: buttonWidth, height: Self.buttonHeight)
        // The cross stands where the home banners keep theirs: a 44 pt button 5 pt in from the top and trailing edges
        closeButton.frame = CGRect(x: mirror(width - 5 - 44, 44), y: 5, width: 44, height: 44)

        let cardWidth = width - metrics.cardX + metrics.cardOverhang
        let cardTop = metrics.cardY(titleBottom: titleLabel.frame.maxY)
        let visibleHeight = bounds.height - cardTop
        card.frame = CGRect(x: mirror(metrics.cardX, cardWidth), y: cardTop, width: cardWidth, height: visibleHeight + 60)
        card.update(.init(size: card.bounds.size, visibleHeight: visibleHeight, scale: metrics.cardScale, isRTL: isRTL))

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let margin = Self.meshDriftMargin
        mesh.bounds = CGRect(x: 0, y: 0, width: width + 2 * margin, height: bounds.height + 2 * margin)
        mesh.position = CGPoint(x: bounds.midX, y: bounds.midY)
        if meshSize != bounds.size {
            meshSize = bounds.size
            mesh.contents = PerpsStoryMeshRenderer.image(palette: .blue, size: bounds.size, overscan: max(width, bounds.height) * 0.3,
                                                         blur: min(width, bounds.height) * 0.2, margin: margin, use: "banner")
        }
        layoutPattern(metrics: metrics, isRTL: isRTL)
        CATransaction.commit()
    }

    override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
        let attributes = layoutAttributes.copy() as! UICollectionViewLayoutAttributes
        let metrics = Metrics(width: attributes.size.width)
        configureLayout(width: attributes.size.width)
        let (titleHeight, descriptionHeight) = textHeights(metrics)
        attributes.size.height = metrics.height(textHeight: titleHeight + Self.titleGap + descriptionHeight)
        return attributes
    }

    private func textHeights(_ metrics: Metrics) -> (CGFloat, CGFloat) {
        let fit = { (label: UILabel, width: CGFloat) in ceil(label.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height) }
        return (fit(titleLabel, metrics.titleWidth), fit(descriptionLabel, metrics.textWidth))
    }

    private func configureLayout(width: CGFloat) {
        guard layoutWidth != width else { return }
        layoutWidth = width
        let metrics = Metrics(width: width)
        // The story titles' semibold, at the banner's size; a word too long for the line makes the title smaller rather
        // than break in two
        let title = lang("PerpsOnboardingTitle")
        let titleFontSize: CGFloat = 22
        var titleFont = WTypography.uiFont(.screenTitle).withSize(titleFontSize)
        var words: [String] = []
        title.enumerateSubstrings(in: title.startIndex..<title.endIndex, options: .byWords) { _, _, range, _ in
            words.append(String(title[range]).trimmingCharacters(in: .whitespacesAndNewlines))
        }
        while titleFont.pointSize > 1,
              words.contains(where: { ceil(($0 as NSString).size(withAttributes: [.font: titleFont]).width) > metrics.titleWidth }) {
            titleFont = titleFont.withSize(max(1, titleFont.pointSize - 0.5))
        }
        let titleScale = titleFont.pointSize / titleFontSize
        titleLabel.attributedText = Self.text(title, font: titleFont, lineHeight: 28 * titleScale, tracking: -0.51 * titleScale)
        descriptionLabel.attributedText = Self.text(lang("PerpsOnboardingDescription"), font: WTypography.uiFont(.subheadline),
                                                   lineHeight: 20, tracking: -0.23)
    }

    /// On iPad, the intro story's icons stand in a column beside the card, as they flank the story's card: its middle 32
    /// from the card, level with what shows of the card
    private func layoutPattern(metrics: Metrics, isRTL: Bool) {
        let height = contentView.bounds.height
        let key = metrics.isWide ? "\(metrics.cardX),\(metrics.cardTop),\(height),\(isRTL)" : ""
        guard patternKey != key else { return }
        patternKey = key
        pattern.sublayers?.forEach { $0.removeFromSuperlayer() }
        guard metrics.isWide else { return }
        let width = contentView.bounds.width
        let centerX = metrics.cardX - 32
        let top = (metrics.cardTop + height - 36 * 3) / 2
        let icons = PerpsStoryKind.intro.patternIcons
        for (index, (size, opacity)) in [(12, 0.2), (13, 0.28), (14, 0.37), (15, 0.46)].enumerated() {
            let icon = icons[index % icons.count]
            let shape = CAShapeLayer()
            shape.bounds = CGRect(x: 0, y: 0, width: 24, height: 24)
            shape.position = CGPoint(x: isRTL ? width - centerX : centerX, y: top + 36 * CGFloat(index))
            shape.transform = CATransform3DMakeScale(CGFloat(size) / 24, CGFloat(size) / 24, 1)
            shape.path = icon.strokes.cgPath
            shape.lineWidth = icon.strokeWidth
            shape.strokeColor = UIColor.white.cgColor
            shape.fillColor = nil
            shape.lineCap = .round
            shape.lineJoin = .round
            shape.opacity = Float(opacity)
            pattern.addSublayer(shape)
        }
    }

    /// The mesh drifts as the stories' does, a little at the banner's size, while the banner is on the screen and motion
    /// is on
    private func startDrift() {
        mesh.removeAnimation(forKey: "drift")
        guard TradeMotion.enabled, window != nil else { return }
        let drift = CABasicAnimation(keyPath: "transform")
        drift.fromValue = NSValue(caTransform3D: CATransform3DIdentity)
        drift.toValue = NSValue(caTransform3D: CATransform3DScale(CATransform3DMakeTranslation(-10, 8, 0), 1.04, 1.04, 1))
        drift.duration = 14
        drift.autoreverses = true
        drift.repeatCount = .infinity
        drift.timingFunction = PerpsStoryEase.cssEaseInOut.timingFunction
        mesh.add(drift, forKey: "drift")
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        bannerTap.cancelTracking()
        resetPressAnimation()
        isPreparingPresentation = false
        contentView.transform = .identity
        contentIdentity = UUID()
        restingButtonPicture = nil
        contentView.isHidden = false
        button.isHidden = false
        onOpen = nil
        onDismiss = nil
    }

    func acceptsBannerTouch(on view: UIView) -> Bool {
        onOpen != nil && ![button, closeButton].contains { view === $0 || view.isDescendant(of: $0) }
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard let view = touch.view else { return false }
        return acceptsBannerTouch(on: view)
    }

    private func setPressed(_ pressed: Bool) {
        guard !isPreparingPresentation else { return }
        let settings = PerpsOnboardingPressGestureRecognizer.animation
        let current = layer.presentation()?.sublayerTransform ?? layer.sublayerTransform
        let width = max(bounds.width, 1)
        let scale = pressed && TradeMotion.enabled ? max(settings.minimumScale, (width - settings.scaleInset) / width) : 1
        let target = CATransform3DMakeScale(scale, scale, 1)
        layer.removeAnimation(forKey: "perps.onboarding.press")
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer.sublayerTransform = target
        CATransaction.commit()
        guard TradeMotion.enabled else { return }
        let animation = CABasicAnimation(keyPath: "sublayerTransform")
        animation.fromValue = NSValue(caTransform3D: current)
        animation.toValue = NSValue(caTransform3D: target)
        animation.duration = pressed ? settings.pressInDuration : settings.releaseDuration
        animation.timingFunction = CAMediaTimingFunction(name: pressed ? .linear : .easeOut)
        layer.add(animation, forKey: "perps.onboarding.press")
    }

    private func resetPressAnimation(to transform: CATransform3D = CATransform3DIdentity) {
        layer.removeAnimation(forKey: "perps.onboarding.press")
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer.sublayerTransform = transform
        CATransaction.commit()
    }

    private static func text(_ text: String, font: UIFont, lineHeight: CGFloat, tracking: CGFloat) -> NSAttributedString {
        let paragraph = NSMutableParagraphStyle()
        paragraph.minimumLineHeight = lineHeight
        paragraph.maximumLineHeight = lineHeight
        paragraph.lineBreakStrategy = .standard
        return NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: UIColor.white, .paragraphStyle: paragraph,
                                                             .kern: tracking])
    }
}

@MainActor
/// Tells as a finger comes down on its view, before the screen shows anything of the touch, and never recognizes, so it
/// takes nothing from the view's own recognizers
final class PerpsOnboardingTouchDownObserver: UIGestureRecognizer {
    var onTouchDown: (() -> Void)?

    override init(target: Any?, action: Selector?) {
        super.init(target: target, action: action)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        if numberOfTouches == touches.count { onTouchDown?() }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesEnded(touches, with: event)
        state = .failed
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesCancelled(touches, with: event)
        state = .failed
    }

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
}

final class PerpsOnboardingPressGestureRecognizer: UIGestureRecognizer {
    static let animation = ContextMenuPressAnimation.default(transformMode: .sublayerTransform)
    var onPress: ((Bool) -> Void)?
    var onTap: (() -> Void)?
    private var initialLocation: CGPoint?
    private var delayTimer: Timer?
    private var isPressed = false

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        guard touches.count == 1, let touch = touches.first, let view else {
            cancelTracking()
            state = .failed
            return
        }
        beginTracking(at: touch.location(in: view))
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesMoved(touches, with: event)
        guard let touch = touches.first, let view else { return }
        moveTracking(to: touch.location(in: view))
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesEnded(touches, with: event)
        endTracking()
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesCancelled(touches, with: event)
        cancelTracking()
    }

    override func reset() {
        stopTracking()
        super.reset()
    }

    func beginTracking(at location: CGPoint) {
        guard initialLocation == nil, state == .possible else { return }
        initialLocation = location
        let timer = Timer(timeInterval: Self.animation.beginDelay, repeats: false) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.initialLocation != nil, self.state == .possible else { return }
                self.isPressed = true
                self.onPress?(true)
            }
        }
        delayTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    func moveTracking(to location: CGPoint) {
        guard let initialLocation else { return }
        if hypot(location.x - initialLocation.x, location.y - initialLocation.y) > Self.animation.allowableMovement
            || view?.bounds.contains(location) == false {
            cancelTracking()
        }
    }

    func endTracking() {
        guard initialLocation != nil, state == .possible else { return }
        stopTracking()
        state = .recognized
        onTap?()
    }

    func cancelTracking() {
        guard initialLocation != nil else { return }
        stopTracking()
        if state == .possible { state = .failed }
    }

    private func stopTracking() {
        delayTimer?.invalidate()
        delayTimer = nil
        initialLocation = nil
        if isPressed { isPressed = false; onPress?(false) }
    }
}
