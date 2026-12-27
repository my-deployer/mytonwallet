import UIComponents
import UIKit
import WalletContext

/// The page's beats start this much later than the boards', to leave a moment after the hand-off from the previous page
private let BEATS: TimeInterval = 0.3
private let DRAG_START: TimeInterval = BEATS + 0.9
private let DRAG_END: TimeInterval = BEATS + 3.1
/// The scripted drag ends at this leverage
private let SCRIPTED_LEVERAGE: Double = 5
/// The amount put into the position, which is also its size per leverage
private let AMOUNT: Int = 10

/// Page 4: the leverage control of the trade sheet. The slider is dragged from 1x to 5x, the value and the position size
/// step with it, and the amount stays $10. The slider is the system's own, whose thumb turns to glass under the finger on
/// iOS 26, on the trade sheet's scale: the script sets its value frame by frame until the person touches it, and from
/// then on it works as on the trade sheet and the page's text follows the leverage they set. The stories wait on the
/// page only while the person holds the slider or Min or Max, and play on once they let go.
final class PerpsStoryLeverageScene: PerpsStorySceneView {
    /// The Bitcoin leverage range of the trade sheet, 1x to 40x, with the stops of `PerpsLeverageVC`'s slider at 2x, 5x,
    /// 10x and 20x
    static let scale = TradeSliderScale(minimum: 1, maximum: 40, presets: [1, 2, 5, 10, 20],
                                        roundValue: { min(max($0.rounded(), 1), 40) },
                                        stepValue: { value, increasing in min(max(value.rounded() + (increasing ? 1 : -1), 1), 40) })
    private static let panelSize = CGSize(width: PERPS_STORY_CONTENT_WIDTH, height: 316)
    private static let sliderX: CGFloat = 32
    private static let sliderWidth: CGFloat = 258
    private static let sliderCenterY: CGFloat = 158
    private static let valueFont = UIFont.compactRounded(ofSize: 40, weight: .bold)
    private let panel: PerpsStoryGlassSurface
    /// The system slider, its value the position along the trade sheet's scale. It lives on the screen's clock, over the
    /// panel, so its own press and settling play.
    let slider: UISlider
    private let scriptedValue = UIView()
    private let valueLabel = UILabel()
    private let scriptedSize: UIView
    private let sizeLabel: UILabel
    /// The leverage the person has set, once they work with the slider
    private(set) var leverage: Int?
    private var shownBodyLeverage = Int(SCRIPTED_LEVERAGE)
    /// The stop the person's drag holds the thumb at, until they drag it clear
    private var capturedPreset: Int?
    /// Whether the page took over from the previous one, so the slider shows with the panel's content rather than with
    /// the panel's entrance
    private var isHandedOff = false

    /// The page's text for `leverage`, the scripted drag's 5x unless the person has set another
    static func body(leverage: Int = Int(SCRIPTED_LEVERAGE)) -> String {
        L10n.perpsstoryleveragebody(leverage: leverage, position: positionSize(leverage: leverage))
    }

    private static func positionSize(leverage: Int) -> String { "$\(leverage * AMOUNT)" }

    init() {
        panel = PerpsStoryGlassSurface(size: Self.panelSize, style: .panel)
        slider = PerpsStoryLeverageSlider()
        let figures = PerpsStoryFont.figures(.body)
        scriptedSize = makeStoryRoller((1...5).map { Self.positionSize(leverage: $0) }, times: [0] + Self.crossings, font: figures, lineHeight: 22,
                                       alignment: Self.isLayoutRTL ? .left : .right)
        sizeLabel = makeStoryLabel("", font: figures, color: PerpsStoryColor.label, frame: .zero, alignment: Self.isLayoutRTL ? .left : .right)
        super.init(kind: .leverage, groupHeight: Self.panelSize.height)
        let width = Self.panelSize.width
        panel.content.addSubview(makeStoryLabel(lang("Leverage"), font: PerpsStoryFont.text(.bodyStrong), color: PerpsStoryColor.label,
                                                frame: CGRect(x: 0, y: 18, width: width, height: 22), alignment: .center))
        for (title, x, value) in [(lang("Min"), Self.sliderX, 1), (lang("Max"), Self.sliderX + Self.sliderWidth - 64, 40)] {
            let frame = CGRect(x: mirroredX(x, width: 64, in: width), y: 73, width: 64, height: 26)
            let range = makeStoryLabel(title, font: PerpsStoryFont.text(.supportingEmphasized), color: PerpsStoryColor.label,
                                       frame: frame, alignment: .center)
            range.backgroundColor = PerpsStoryColor.secondary.withAlphaComponent(0.12)
            range.layer.cornerRadius = 13
            range.layer.cornerCurve = .continuous
            range.layer.masksToBounds = true
            panel.content.addSubview(range)
            // Min and Max set the range's ends, as the trade sheet's do
            let button = PerpsStoryTouchArea(frame: frame.insetBy(dx: -6, dy: -8))
            button.accessibilityIdentifier = value == 1 ? "perps_story_leverage_min" : "perps_story_leverage_max"
            button.isAccessibilityElement = true
            button.accessibilityLabel = title
            button.accessibilityTraits = .button
            button.addAction(UIAction { [weak self] _ in
                self?.engage()
                self?.onHold?(true)
            }, for: .touchDown)
            button.addAction(UIAction { [weak self] _ in self?.select(Double(value)) }, for: .touchUpInside)
            button.addAction(UIAction { [weak self] _ in self?.onHold?(false) }, for: [.touchUpInside, .touchUpOutside, .touchCancel])
            panel.content.addSubview(button)
            addTouchArea(button)
        }
        panel.content.addSubview(makeValueField())
        setUpSlider()
        let metrics = PerpsStoryGlassSurface(size: CGSize(width: 298, height: 96), style: .inset)
        metrics.frame.origin = CGPoint(x: 12, y: 208)
        addMetric(lang("Amount"), value: makeStoryRoller(["$\(AMOUNT)"], times: [0], font: figures, lineHeight: 22,
                                                         alignment: isRTL ? .left : .right), y: 0, to: metrics.content)
        addMetric(lang("Position Size"), value: scriptedSize, y: 48, to: metrics.content)
        sizeLabel.frame = CGRect(x: 16, y: 48 + 13, width: 298 - 32, height: 22)
        sizeLabel.isHidden = true
        metrics.content.addSubview(sizeLabel)
        let separator = UIView(frame: CGRect(x: 16, y: 48 - 1 / 3, width: 298 - 32, height: 1 / 3))
        separator.backgroundColor = PerpsStoryColor.separator
        metrics.content.addSubview(separator)
        panel.content.addSubview(metrics)
        let motion = PerpsStorySurfaceMotion(group: PerpsStoryGroup(height: Self.panelSize.height), offset: 0)
        handOffSurface = HandOffSurface(panel, in: place(panel, x: PERPS_STORY_CONTENT_X, motion: motion), top: motion.top)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    /// The chart card's glass turns into the panel's, the chart fading out of it and the leverage control into it
    override func prepareHandOff(from previous: PerpsStorySceneView) {
        isHandedOff = true
        revealSurfaceAfterHandOff()
    }

    override func renderHandOff(at time: TimeInterval, from previous: PerpsStorySceneView) {
        morphSurface(from: previous, at: time)
        previous.fadeSurfaceContent(at: time)
        (previous as? PerpsStoryDirectionScene)?.fadePill(handOffProgress(time, duration: PERPS_STORY_HAND_OFF_FADE, ease: .shared))
    }

    override func render(at time: TimeInterval) {
        placeSlider(at: time)
        // Until the person touches it, the slider follows the scripted drag
        guard leverage == nil else { return }
        slider.setValue(Float(Self.scriptedPosition(at: time)), animated: false)
    }

    /// The slider's glass thumb lives over the page, outside the panel, and goes along with it
    override var morphCardCompanions: [StoryPartCompanion] {
        super.morphCardCompanions + [StoryPartCompanion(slider.layer, visibility: .withPartsContent)]
    }

    /// As the previous page, the slider fades out with the rest of the panel's content
    override func fadeSurfaceContent(at time: TimeInterval) {
        super.fadeSurfaceContent(at: time)
        slider.alpha = handOffSurface?.surface.content.alpha ?? 1
    }

    // MARK: - The person's slider

    /// Where the scripted drag holds the thumb at `time`, from 0 to 1 along the track
    static func scriptedPosition(at time: TimeInterval) -> Double {
        let fraction = min(1, max(0, (time - DRAG_START) / (DRAG_END - DRAG_START)))
        return PerpsStoryEase.draw(fraction) * scale.position(for: SCRIPTED_LEVERAGE)
    }

    /// The leverage the slider stands at, to the nearest whole one
    private var sliderLeverage: Int {
        Int(Self.scale.value(at: Double(slider.value)).rounded())
    }

    /// The person starts working with the slider: it stays where the script left it, and follows them from now on
    private func engage() {
        guard leverage == nil else { return }
        leverage = sliderLeverage
        scriptedValue.isHidden = true
        valueLabel.isHidden = false
        scriptedSize.isHidden = true
        sizeLabel.isHidden = false
        // The panel keeps its touches from now on, so a touch beside the slider doesn't leave the page either
        addTouchArea(panel, isPassive: true)
        showLeverage()
    }

    /// The finger has moved the slider: as on the trade sheet, the thumb holds at a stop it comes near, with a tick, and
    /// takes whole leverages elsewhere
    private func sliderChanged() {
        engage()
        let width = Double(slider.trackRect(forBounds: slider.bounds).width)
        let selection = Self.scale.selection(at: Double(slider.value), trackWidth: width, capturedPreset: capturedPreset)
        if let preset = selection.presetIndex, preset != capturedPreset { Haptics.play(.selection) }
        capturedPreset = selection.presetIndex
        if selection.presetIndex != nil { slider.value = Float(Self.scale.position(for: selection.value)) }
        leverage = Int(selection.value)
        showLeverage()
    }

    /// The finger has let go: the thumb settles on the leverage it set
    private func sliderReleased() {
        capturedPreset = nil
        guard let leverage else { return }
        slider.setValue(Float(Self.scale.position(for: Double(leverage))), animated: true)
    }

    /// VoiceOver moves the leverage a whole one up or down, as on the trade sheet
    private func step(increasing: Bool) {
        engage()
        select(Self.scale.adjustedValue(Double(leverage ?? sliderLeverage), increasing: increasing))
    }

    /// Min or Max: the slider goes to that end, as on the trade sheet
    private func select(_ value: Double) {
        guard leverage != nil else { return }
        leverage = Int(value)
        Haptics.play(.selection)
        slider.setValue(Float(Self.scale.position(for: value)), animated: true)
        showLeverage()
    }

    /// Shows the leverage the person has set and the position size it makes, and tells the page's text
    private func showLeverage() {
        let leverage = leverage ?? Int(SCRIPTED_LEVERAGE)
        let text = NSMutableAttributedString(string: "\(leverage)", attributes: [.font: Self.valueFont, .foregroundColor: PerpsStoryColor.label])
        text.append(NSAttributedString(string: "x", attributes: [.font: Self.valueFont, .foregroundColor: PerpsStoryColor.secondary]))
        if valueLabel.attributedText != text { valueLabel.attributedText = text }
        sizeLabel.setStoryText(Self.positionSize(leverage: leverage))
        if leverage != shownBodyLeverage {
            shownBodyLeverage = leverage
            onBodyChange?(Self.body(leverage: leverage))
        }
    }

    /// Puts the slider over its place on the panel, entering, fading in and out with the panel as the scene's clock
    /// has it
    private func placeSlider(at time: TimeInterval) {
        let entrance = isHandedOff ? PERPS_STORY_DURATION : time
        let scale = CGFloat(PerpsStoryGroup.entranceScale.value(at: entrance))
        var opacity = PerpsStoryGroup.entranceOpacity.value(at: entrance)
        if isHandedOff {
            opacity *= PerpsStoryTrack([(PERPS_STORY_HAND_OFF_FADE, 0, .shared), (PERPS_STORY_HAND_OFF, 1, .linear)]).value(at: time)
        }
        let size = Self.panelSize
        let offset = CGPoint(x: mirroredX(Self.sliderX, width: Self.sliderWidth, in: size.width) + Self.sliderWidth / 2 - size.width / 2,
                             y: Self.sliderCenterY - size.height / 2)
        slider.transform = .identity
        slider.bounds = CGRect(x: 0, y: 0, width: Self.sliderWidth, height: 52)
        slider.center = CGPoint(x: PERPS_STORY_CONTENT_X + size.width / 2 + offset.x * scale,
                                y: offset.y * scale + CGFloat(PerpsStoryGroup.entranceRise.value(at: entrance)))
        slider.transform = CGAffineTransform(scaleX: scale, y: scale)
        slider.alpha = CGFloat(opacity)
    }

    // MARK: - Drawing

    /// The value field: rounded figures that roll up through every whole leverage the scripted drag passes, each right
    /// before the `x`, with the scripted 5x centered; once the person works with the slider, the leverage they set
    private func makeValueField() -> UIView {
        let field = UIView(frame: CGRect(x: (Self.panelSize.width - 92) / 2, y: 56, width: 92, height: 60))
        field.backgroundColor = .white
        field.layer.cornerRadius = 22
        field.layer.cornerCurve = .continuous
        let font = Self.valueFont
        let values = (1...5).map(String.init)
        let digitWidth = values.map { PerpsStoryFont.width(of: $0, font: font) }.max() ?? 0
        let unitWidth = PerpsStoryFont.width(of: "x", font: font)
        let scriptedWidth = PerpsStoryFont.width(of: "5", font: font)
        let unitX = (field.bounds.width - scriptedWidth - unitWidth) / 2 + scriptedWidth
        scriptedValue.frame = field.bounds
        let digits = makeStoryRoller(values, times: [0] + Self.crossings, font: font, lineHeight: 48, alignment: .right)
        digits.frame = CGRect(x: unitX - digitWidth, y: 6, width: digitWidth, height: 48)
        scriptedValue.addSubview(digits)
        scriptedValue.addSubview(makeStoryLabel("x", font: font, color: PerpsStoryColor.secondary,
                                                frame: CGRect(x: unitX, y: 6, width: unitWidth, height: 48)))
        field.addSubview(scriptedValue)
        valueLabel.frame = CGRect(x: 0, y: 6, width: field.bounds.width, height: 48)
        valueLabel.textAlignment = .center
        valueLabel.isHidden = true
        field.addSubview(valueLabel)
        return field
    }

    /// The system slider with its own thumb, its track white where it has filled and faintly white beyond. Its first
    /// touch, a VoiceOver adjustment included, stops the script for good.
    private func setUpSlider() {
        slider.minimumValue = 0
        slider.maximumValue = 1
        slider.minimumTrackTintColor = .white
        slider.maximumTrackTintColor = .white.withAlphaComponent(0.35)
        // VoiceOver reaches the slider as the scene's own control, after Min and Max: it is an adjustable element itself,
        // not only once UIKit's accessibility has loaded
        slider.isAccessibilityElement = true
        slider.accessibilityTraits = .adjustable
        slider.accessibilityLabel = lang("Leverage")
        slider.accessibilityIdentifier = "perps_story_leverage_slider"
        slider.semanticContentAttribute = isRTL ? .forceRightToLeft : .forceLeftToRight
        slider.setValue(Float(Self.scriptedPosition(at: PERPS_STORY_DURATION)), animated: false)
        if let slider = slider as? PerpsStoryLeverageSlider {
            slider.spokenValue = { [weak self] in self.map { "\($0.leverage ?? $0.sliderLeverage)x" } }
            slider.onStep = { [weak self] increasing in self?.step(increasing: increasing) }
        }
        // The stories wait on the page from the touch until the finger lets go
        slider.addAction(UIAction { [weak self] _ in
            self?.engage()
            self?.capturedPreset = self?.leverage.flatMap { Self.scale.presets.firstIndex(of: Double($0)) }
            Haptics.prepare(.selection)
            self?.onHold?(true)
        }, for: .touchDown)
        slider.addAction(UIAction { [weak self] _ in self?.sliderChanged() }, for: .valueChanged)
        slider.addAction(UIAction { [weak self] _ in
            self?.sliderReleased()
            self?.onHold?(false)
        }, for: [.touchUpInside, .touchUpOutside, .touchCancel])
        overlay.addSubview(slider)
        addTouchArea(slider)
    }

    private func addMetric(_ title: String, value: UIView, y: CGFloat, to container: UIView) {
        let width = container.bounds.width
        container.addSubview(makeStoryLabel(title, font: PerpsStoryFont.text(.body), color: PerpsStoryColor.secondary,
                                            frame: CGRect(x: 16, y: y + 13, width: width - 32, height: 22),
                                            alignment: isRTL ? .right : .left))
        value.frame.origin = CGPoint(x: isRTL ? 16 : width - 16 - value.bounds.width, y: y + 13)
        container.addSubview(value)
    }

    /// When the scripted drag passes each whole leverage up to 5x, at which the value and the position size roll on
    private static var crossings: [TimeInterval] {
        let end = scale.position(for: SCRIPTED_LEVERAGE)
        return [2.0, 3, 4, 5].map { DRAG_START + (DRAG_END - DRAG_START) * PerpsStoryEase.draw.fraction(reaching: scale.position(for: $0 - 0.5) / end) }
    }
}

/// Values stacked in a column that rolls up to the next one over 0.18 s at each of `times`
@MainActor func makeStoryRoller(_ values: [String], times: [TimeInterval], font: UIFont, color: UIColor = PerpsStoryColor.label,
                                lineHeight: CGFloat, alignment: NSTextAlignment) -> UIView {
    let width = values.map { PerpsStoryFont.width(of: $0, font: font) }.max() ?? 0
    let clip = UIView(frame: CGRect(x: 0, y: 0, width: width, height: lineHeight))
    clip.clipsToBounds = true
    let column = UIView(frame: CGRect(x: 0, y: 0, width: width, height: lineHeight * CGFloat(values.count)))
    for (index, value) in values.enumerated() {
        column.addSubview(makeStoryLabel(value, font: font, color: color,
                                         frame: CGRect(x: 0, y: lineHeight * CGFloat(index), width: width, height: lineHeight),
                                         alignment: alignment))
    }
    var keyframes = [PerpsStoryKeyframe(0, NSValue(caTransform3D: CATransform3DIdentity))]
    for index in values.indices.dropFirst() {
        let time = times[index]
        keyframes.append(PerpsStoryKeyframe(time, NSValue(caTransform3D: PerpsStoryMotion.move(0, -Double(lineHeight) * Double(index - 1))), .easeOut))
        keyframes.append(PerpsStoryKeyframe(time + 0.18, NSValue(caTransform3D: PerpsStoryMotion.move(0, -Double(lineHeight) * Double(index)))))
    }
    column.layer.addStoryAnimation("transform", keyframes)
    clip.addSubview(column)
    return clip
}

/// The system slider, read by VoiceOver as the leverage it sets and stepped a whole leverage at a time
private final class PerpsStoryLeverageSlider: UISlider {
    var spokenValue: () -> String? = { nil }
    var onStep: (Bool) -> Void = { _ in }

    override var accessibilityValue: String? {
        get { spokenValue() }
        set {}
    }

    override func accessibilityIncrement() { onStep(true) }
    override func accessibilityDecrement() { onStep(false) }
}
