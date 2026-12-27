import UIKit
import WalletCore

/// A one-line label whose changes roll as the balance on Home rolls, with `.contentTransition(.numericText())`.
///
/// The label keeps its text, so layout and sizing stay a label's. While a change rolls, a `NumericTextView` above the
/// label draws the glyphs and the label draws nothing.
public class NumericTransitionLabel: UILabel {
    private var rolling: NumericTextView?
    private var finish: DispatchWorkItem?

    /// Rolls as the balance on Home does: with animations on and without Reduce Motion
    @MainActor public static var isEnabled: Bool { AppStorageHelper.animations && !UIAccessibility.isReduceMotionEnabled }

    /// Shows `text` in the label's font and color, rolling the change when `animated`
    public func setText(_ text: String?, animated: Bool) {
        setAttributedText(text.map { NSAttributedString(string: $0, attributes: attributes) }, animated: animated)
    }

    /// Shows `text`, rolling the change when `animated`, something was shown before and the line fits unscaled
    public func setAttributedText(_ text: NSAttributedString?, animated: Bool) {
        let shownText = attributedText.map(withLabelAttributes)
        let nextText = text.map(withLabelAttributes)
        guard animated, Self.isEnabled, window != nil, numberOfLines == 1, let shown = shownText, let next = nextText,
              !shown.string.isEmpty, next.string != shown.string, fits(shown), fits(next) else {
            // The same characters let a roll in flight finish; any other change shows at once
            if nextText?.string != shownText?.string { endRolling() }
            attributedText = nextText
            return
        }
        let view = rolling ?? makeRollingView(showing: shown)
        attributedText = next
        view.setAttributedText(next, animated: true)
        setNeedsDisplay()
        finish?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.endRolling() }
        finish = work
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.rollDuration, execute: work)
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        rolling?.frame = bounds
    }

    public override func drawText(in rect: CGRect) {
        guard rolling == nil else { return }
        super.drawText(in: rect)
    }

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { endRolling() }
    }

    /// How long a roll takes to settle: the glyphs' springs, with their stagger
    private static let rollDuration: TimeInterval = 0.7

    private var attributes: [NSAttributedString.Key: Any] {
        var attributes: [NSAttributedString.Key: Any] = [.font: font as Any, .foregroundColor: textColor as Any]
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = textAlignment
        paragraph.lineBreakMode = lineBreakMode
        attributes[.paragraphStyle] = paragraph
        return attributes
    }

    /// The label's font, color and alignment where `text` sets none, as the label draws it, for the view to draw alike
    private func withLabelAttributes(_ text: NSAttributedString) -> NSAttributedString {
        let result = NSMutableAttributedString(attributedString: text)
        let range = NSRange(location: 0, length: result.length)
        for (key, value) in attributes {
            text.enumerateAttribute(key, in: range) { existing, subrange, _ in
                if existing == nil { result.addAttribute(key, value: value, range: subrange) }
            }
        }
        return result
    }

    /// A label that shrinks its font to fit draws smaller glyphs than the view would
    private func fits(_ text: NSAttributedString) -> Bool {
        !adjustsFontSizeToFitWidth || ceil(text.size().width) <= bounds.width
    }

    private func makeRollingView(showing text: NSAttributedString) -> NumericTextView {
        let view = NumericTextView(frame: bounds)
        view.isAccessibilityElement = false
        view.isUserInteractionEnabled = false
        // The view turns leading and trailing around in a right-to-left layout itself
        let isRightToLeft = effectiveUserInterfaceLayoutDirection == .rightToLeft
        view.alignment = switch textAlignment {
        case .center: .center
        case .left: isRightToLeft ? .trailing : .leading
        case .right: isRightToLeft ? .leading : .trailing
        default: .leading
        }
        view.setAttributedText(text, animated: false)
        addSubview(view)
        rolling = view
        return view
    }

    private func endRolling() {
        finish?.cancel()
        finish = nil
        guard let rolling else { return }
        rolling.removeFromSuperview()
        self.rolling = nil
        setNeedsDisplay()
    }
}
