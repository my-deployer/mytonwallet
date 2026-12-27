import UIKit
import WalletContext
import WalletCore

private let HALO_KEY = "halo"
/// The circle the halo of the step under way grows from and fades
private let HALO_SIZE: CGFloat = 16
private let DASH_COUNT: CGFloat = 6
private let LINE_WIDTH: CGFloat = 2

/// A step of an operation's plan as a dot: filled while it is done, under way or to come, a ring while it waits for the
/// user, a dashed ring where the operation stopped without knowing how it ended, and red where it failed. The step under
/// way sends out a halo, unless motion is reduced.
@MainActor
final class OperationStepDotView: UIView {
    /// The largest dot, which a dot view is at least as large as
    static let size: CGFloat = 12

    struct Appearance {
        enum Paint {
            case tint
            /// The track of the status ring
            case track
            case error
        }

        let diameter: CGFloat
        let paint: Paint
        /// The line of a ring; nil for a filled dot
        let ringWidth: CGFloat?
        let isDashed: Bool

        init(_ state: OperationDisplayData.Step.State) {
            switch state {
            case .done, .active: self.init(diameter: 8, paint: .tint)
            case .pending: self.init(diameter: 8, paint: .track)
            case .needsAction: self.init(diameter: 12, paint: .tint, ringWidth: 3)
            case .unknown: self.init(diameter: 12, paint: .tint, ringWidth: 2, isDashed: true)
            case .failed: self.init(diameter: 12, paint: .error)
            }
        }

        private init(diameter: CGFloat, paint: Paint, ringWidth: CGFloat? = nil, isDashed: Bool = false) {
            self.diameter = diameter
            self.paint = paint
            self.ringWidth = ringWidth
            self.isDashed = isDashed
        }
    }

    var state: OperationDisplayData.Step.State = .pending {
        didSet {
            guard state != oldValue else { return }
            setNeedsDisplay()
            updateHalo()
        }
    }
    private let halo = CAShapeLayer()

    init() {
        super.init(frame: CGRect(x: 0, y: 0, width: Self.size, height: Self.size))
        isOpaque = false
        backgroundColor = .clear
        contentMode = .redraw
        isUserInteractionEnabled = false
        halo.fillColor = UIColor.clear.cgColor
        halo.lineWidth = 2
        halo.opacity = 0
        layer.addSublayer(halo)
        for name in [UIAccessibility.reduceMotionStatusDidChangeNotification, AppStorageHelper.animationsChangedNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(updateHalo), name: name, object: nil)
        }
        updateColors()
    }
    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    static func makeColor(_ paint: Appearance.Paint, tint: UIColor) -> UIColor {
        switch paint {
        case .tint: tint
        case .track: tint.withAlphaComponent(OperationStatusView.trackOpacity)
        case .error: .air.error
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        halo.bounds = CGRect(x: 0, y: 0, width: HALO_SIZE, height: HALO_SIZE)
        halo.position = CGPoint(x: bounds.midX, y: bounds.midY)
        halo.path = UIBezierPath(ovalIn: halo.bounds.insetBy(dx: halo.lineWidth / 2, dy: halo.lineWidth / 2)).cgPath
        CATransaction.commit()
    }

    override func draw(_ rect: CGRect) {
        let appearance = Appearance(state)
        let diameter = appearance.diameter
        let frame = CGRect(x: bounds.midX - diameter / 2, y: bounds.midY - diameter / 2, width: diameter, height: diameter)
        let color = Self.makeColor(appearance.paint, tint: tintColor)
        guard let ringWidth = appearance.ringWidth else {
            color.setFill()
            UIBezierPath(ovalIn: frame).fill()
            return
        }
        // The ring stays empty, showing what it is on
        let ring = UIBezierPath(ovalIn: frame.insetBy(dx: ringWidth / 2, dy: ringWidth / 2))
        ring.lineWidth = ringWidth
        if appearance.isDashed {
            // Dashes that go round evenly
            let period = .pi * (diameter - ringWidth) / DASH_COUNT
            ring.setLineDash([period * 0.6, period * 0.4], count: 2, phase: 0)
        }
        color.setStroke()
        ring.stroke()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        // Core Animation drops a layer's animations when it leaves the window
        updateHalo()
    }

    override func tintColorDidChange() {
        super.tintColorDidChange()
        updateColors()
        setNeedsDisplay()
    }

    override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        updateColors()
        setNeedsDisplay()
    }

    private func updateColors() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        halo.strokeColor = tintColor.resolvedColor(with: traitCollection).cgColor
        CATransaction.commit()
    }

    /// A ring that grows from 0.6 to 1.4 times its size while it fades, every 1.4 s
    @objc private func updateHalo() {
        guard state == .active, window != nil, AppStorageHelper.animations, !UIAccessibility.isReduceMotionEnabled else {
            halo.removeAnimation(forKey: HALO_KEY)
            return
        }
        guard halo.animation(forKey: HALO_KEY) == nil else { return }
        let grow = CABasicAnimation(keyPath: "transform.scale")
        grow.fromValue = 0.6
        grow.toValue = 1.4
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 0.7
        fade.toValue = 0
        let pulse = CAAnimationGroup()
        pulse.animations = [grow, fade]
        pulse.duration = 1.4
        pulse.timingFunction = CAMediaTimingFunction(name: .easeOut)
        pulse.repeatCount = .infinity
        pulse.isRemovedOnCompletion = false
        halo.add(pulse, forKey: HALO_KEY)
    }
}

/// The plan of a long operation as a row of dots, one per step, the first at the leading end and the last at the trailing
/// one. A line joins two dots in the tint once the operation is past the first of them. The row is decoration: the banner
/// it is on says the same in words.
@MainActor
final class OperationStepRailView: UIView {
    static let height: CGFloat = OperationStepDotView.size
    private var states: [OperationDisplayData.Step.State] = []
    private var dots: [OperationStepDotView] = []

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        backgroundColor = .clear
        contentMode = .redraw
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        accessibilityElementsHidden = true
    }
    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    override var intrinsicContentSize: CGSize { CGSize(width: UIView.noIntrinsicMetric, height: Self.height) }

    func configure(_ steps: [OperationDisplayData.Step]) {
        let states = steps.map(\.state)
        guard states != self.states else { return }
        self.states = states
        while dots.count < states.count {
            let dot = OperationStepDotView()
            addSubview(dot)
            dots.append(dot)
        }
        while dots.count > states.count {
            dots.removeLast().removeFromSuperview()
        }
        for (dot, state) in zip(dots, states) {
            dot.state = state
        }
        setNeedsLayout()
        setNeedsDisplay()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        for (index, dot) in dots.enumerated() {
            dot.bounds = CGRect(x: 0, y: 0, width: OperationStepDotView.size, height: OperationStepDotView.size)
            dot.center = makeCenter(index)
        }
    }

    /// The lines between the dots, which stop at their edges so a ring stays empty
    override func draw(_ rect: CGRect) {
        for index in states.indices.dropFirst() {
            let upper = states[index - 1]
            let lower = states[index]
            let start = makeCenter(index - 1).x
            let end = makeCenter(index).x
            let direction: CGFloat = end >= start ? 1 : -1
            let from = start + direction * OperationStepDotView.Appearance(upper).diameter / 2
            let to = end - direction * OperationStepDotView.Appearance(lower).diameter / 2
            guard (to - from) * direction > 0 else { continue }
            let paint: OperationStepDotView.Appearance.Paint = upper == .done && lower != .pending ? .tint : .track
            OperationStepDotView.makeColor(paint, tint: tintColor).setFill()
            UIBezierPath(rect: CGRect(x: min(from, to), y: bounds.midY - LINE_WIDTH / 2, width: abs(to - from), height: LINE_WIDTH)).fill()
        }
    }

    override func tintColorDidChange() {
        super.tintColorDidChange()
        setNeedsDisplay()
    }

    /// The smallest dots touch the ends, and the rest spread evenly between them
    private func makeCenter(_ index: Int) -> CGPoint {
        let inset = OperationStepDotView.Appearance(.pending).diameter / 2
        let offset = states.count > 1 ? (bounds.width - 2 * inset) * CGFloat(index) / CGFloat(states.count - 1) : 0
        let x = effectiveUserInterfaceLayoutDirection == .rightToLeft ? bounds.width - inset - offset : inset + offset
        return CGPoint(x: x, y: bounds.midY)
    }
}
