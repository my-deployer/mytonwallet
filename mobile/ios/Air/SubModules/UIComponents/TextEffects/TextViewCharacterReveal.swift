import UIKit

/// Brings a dictation's text into a text view character by character, where the caret was when it started, as
/// `DictationText` keeps it: what a recording hears as it is heard (`hear`), and its transcript in place of that
/// (`commit`), while the user may type and move the caret (`textDidChange`, `selectionDidChange`). Each character
/// comes out of a blur in the view's tint colour, transparent and blurred, sharp within `sharpenDuration`, and then
/// turns to the text colour, unless the caller gives its characters another look. Characters come
/// `DictationText.characterStep` apart, closer for a long batch so the last starts within
/// `DictationText.batchMaxDuration`, and the field grows with them. A correction keeps the letters it shares with
/// what was heard, so only the letters it changes come in. Words recognition may still revise show at
/// `tentativeOpacity`, and brighten within `confirmDuration` as it commits them.
@MainActor
public final class TextViewCharacterReveal {
    public static let sharpenDuration: TimeInterval = 0.15
    public static let colorDuration: TimeInterval = 0.5
    public static let tentativeOpacity: CGFloat = 0.5
    public static let confirmDuration: TimeInterval = 0.2

    /// The attributes of a character `age` seconds after it came, in the text colour, which it settles in
    /// `sharpenDuration + colorDuration` after it came
    public typealias CharacterLook = @MainActor (
        _ age: TimeInterval,
        _ textColor: UIColor,
        _ tintColor: UIColor,
        _ traits: UITraitCollection
    ) -> [NSAttributedString.Key: Any]

    private let textView: UITextView
    private let text: DictationText
    private let isAnimated: Bool
    private let baseAttributes: [NSAttributedString.Key: Any]
    private let look: CharacterLook
    private let onTextChanged: () -> Void
    private let onFinished: () -> Void
    /// The view's text as the reveal last wrote it: a different one is the user's edit, not yet taken in
    private var renderedText: String
    /// When the text the reveal last wrote was taken: the user's edits and caret moves are in that text, without the
    /// characters that have come since and that the view shows only on its next frame
    private var renderedAt = CACurrentMediaTime()
    /// The characters that have a look of their own, by key
    private var styledKeys = Set<Int>()
    private var isEnded = false
    /// The reveal is changing the view's text, which a caller watching the view's selection can tell from the user's
    public private(set) var isEditingText = false
    /// The recognized transcript is in, and the reveal ends once its characters settle
    public private(set) var isCommitted = false
    /// What the recording heard came into the view as it was heard
    public private(set) var isHeard = false
    /// The view shows what the recording has heard
    public private(set) var showsHeardText = false
    private lazy var clock = GlassMotionClock(frameRateRange: nil) { [weak self] _ in self?.advance() }

    /// Starts a dictation into `textView` at its caret, or after its text where it has no focus. Without `isAnimated`,
    /// as with Reduce Motion, the text comes in at once. `onTextChanged` follows each frame the text changes in, and
    /// `onFinished` the end, when the view holds the whole text as plain text again.
    public init(
        in textView: UITextView,
        isAnimated: Bool,
        look: CharacterLook? = nil,
        onTextChanged: @escaping () -> Void,
        onFinished: @escaping () -> Void
    ) {
        self.textView = textView
        let current = textView.text ?? ""
        let end = (current as NSString).length
        let selection = textView.isFirstResponder ? textView.selectedRange : NSRange(location: end, length: 0)
        text = DictationText(text: current, selection: selection, isInstant: !isAnimated)
        self.isAnimated = isAnimated
        self.look = look ?? Self.getTintLook
        self.onTextChanged = onTextChanged
        self.onFinished = onFinished
        baseAttributes = textView.typingAttributes
        renderedText = current
    }

    /// The view's text without what the recording heard, as cancelling leaves it
    public var typedText: String {
        isCommitted ? textView.text ?? "" : text.typedText
    }

    /// Shows what the recording has `heard` so far, where the caret was. Recognition may still revise what follows its
    /// first `stableLength` UTF-16 units, which shows dimmed.
    public func hear(_ heard: String, stableLength: Int? = nil) {
        guard !isCommitted, !isEnded else { return }
        guard isHeard || heard.contains(where: { !$0.isWhitespace }) else { return }
        isHeard = true
        text.hear(heard, at: CACurrentMediaTime(), stableLength: stableLength ?? heard.utf16.count)
        advance()
    }

    /// Puts the recognized `transcript` in place of what the recording showed: the characters it showed stay, and the
    /// rest come in. The reveal ends once they settle.
    public func commit(_ transcript: String) {
        guard !isCommitted, !isEnded else { return }
        isCommitted = true
        text.hear(transcript, at: CACurrentMediaTime())
        advance()
    }

    /// Ends the dictation with the view's text and the recording's `transcript` in it, for a recording sent at once
    public func takeText(with transcript: String) -> String {
        guard !isCommitted else {
            complete()
            return textView.text ?? ""
        }
        text.hear(transcript, at: CACurrentMediaTime())
        let result = text.snapshot(at: .infinity).text
        end()
        return result
    }

    /// The user changed the view's text while dictating: the edit goes beside what the recording hears. A transcript
    /// whose characters are all in but still settle leaves the edited text as it is and stops.
    public func textDidChange() {
        guard !isEditingText, !isEnded else { return }
        let current = textView.text ?? ""
        guard current != renderedText else { return }
        guard !isCommitted else {
            settleStyles()
            end()
            onFinished()
            return
        }
        renderedText = current
        text.edit(text: current, selection: textView.selectedRange, at: renderedAt)
        advance()
    }

    /// The user moved the caret: what the recording hears next goes there
    public func selectionDidChange() {
        // While the user's edit is changing the text, the selection moves with it, which the edit itself tells
        guard !isEditingText, !isEnded, (textView.text ?? "") == renderedText else { return }
        text.select(textView.selectedRange, at: renderedAt)
        textView.typingAttributes = baseAttributes
        advance()
    }

    /// Stops the reveal where it is, leaving the view to whoever changes its text next
    public func cancel() {
        end()
    }

    /// Ends the reveal at once: a transcript's whole text shows as plain text, in the text colour and sharp, and what
    /// is typed next too; what a recording heard goes, leaving what the user typed
    public func complete() {
        guard !isEnded else { return }
        if isCommitted {
            render(at: .infinity)
            settleStyles()
        } else {
            drop()
            return
        }
        end()
        onFinished()
    }

    /// The recording ended without a transcript: the view keeps what the user typed, and only that
    public func drop() {
        guard !isEnded, !isCommitted else { return }
        let storage = textView.textStorage
        isEditingText = true
        storage.beginEditing()
        Self.replaceChanged(in: storage, with: text.typedText, attributes: baseAttributes)
        storage.setAttributes(baseAttributes, range: NSRange(location: 0, length: storage.length))
        storage.endEditing()
        textView.typingAttributes = baseAttributes
        isEditingText = false
        end()
        onTextChanged()
        onFinished()
    }

    private func end() {
        isEnded = true
        clock.stop()
    }

    private func advance() {
        guard !isEnded else { return }
        let now = CACurrentMediaTime()
        let isSettling = render(at: now)
        if text.isMoving(at: now) || isSettling {
            clock.start()
        } else if isCommitted {
            settleStyles()
            end()
            onFinished()
        } else {
            // Everything heard so far has settled; the clock waits for more
            clock.pause()
        }
    }

    /// Writes the text as it shows at `now` into the view, with the look of each character that moves, and tells
    /// whether any still does
    @discardableResult
    private func render(at now: TimeInterval) -> Bool {
        let snapshot = text.snapshot(at: now)
        let storage = textView.textStorage
        let tint = textView.tintColor ?? .systemBlue
        let textColor = (baseAttributes[.foregroundColor] as? UIColor) ?? .label
        let traits = textView.traitCollection
        isEditingText = true
        defer { isEditingText = false }
        storage.beginEditing()
        let hasChanged = Self.replaceChanged(in: storage, with: snapshot.text, attributes: baseAttributes)
        // Characters that showed a look and are now the user's, as the letters the user left in a heard word they
        // corrected, take the text's own look again
        let dictatedKeys = Set(snapshot.parts.flatMap { part -> [Int] in
            guard case .dictated(let characters) = part else { return [] }
            return characters.map(\.key)
        })
        let isTypedRestyled = !styledKeys.isSubset(of: dictatedKeys)
        var location = 0
        var styled = Set<Int>()
        var isMoving = false
        var hasHeardText = false
        for part in snapshot.parts {
            switch part {
            case .typed(let typed):
                let length = (typed as NSString).length
                if isTypedRestyled, length > 0 {
                    storage.setAttributes(baseAttributes, range: NSRange(location: location, length: length))
                }
                location += length
            case .dictated(let characters):
                for character in characters {
                    let range = NSRange(location: location, length: (character.text as NSString).length)
                    location += range.length
                    hasHeardText = true
                    guard let look = getLook(of: character, at: now, textColor, tint, traits) else {
                        if styledKeys.contains(character.key) { storage.setAttributes(baseAttributes, range: range) }
                        continue
                    }
                    styled.insert(character.key)
                    if look.isChanging { isMoving = true }
                    storage.setAttributes(baseAttributes.merging(look.attributes) { $1 }, range: range)
                }
            }
        }
        storage.endEditing()
        styledKeys = styled
        showsHeardText = isHeard && hasHeardText
        renderedText = snapshot.text
        renderedAt = now
        if textView.selectedRange != snapshot.selection {
            textView.selectedRange = snapshot.selection
        }
        // Typing next to a character that still moves takes the text's own look
        textView.typingAttributes = baseAttributes
        if hasChanged { onTextChanged() }
        return isMoving
    }

    // A character that has come takes its look from its age in samples, and from how dimmed it shows, and tells
    // whether that still changes. A character that has settled, or comes without motion, and shows in full has no look
    // of its own.
    private func getLook(
        of character: DictationCharacter,
        at now: TimeInterval,
        _ textColor: UIColor,
        _ tint: UIColor,
        _ traits: UITraitCollection
    ) -> (attributes: [NSAttributedString.Key: Any], isChanging: Bool)? {
        guard character.text.contains(where: { !$0.isWhitespace }) else { return nil }
        let age = now - character.dueAt
        let isComing = isAnimated && age < Self.sharpenDuration + Self.colorDuration
        let sinceConfirmed = now - character.confirmedAt
        let isBrightening = isAnimated && !character.isTentative && sinceConfirmed < Self.confirmDuration
        let opacity: CGFloat
        if character.isTentative {
            opacity = Self.tentativeOpacity
        } else if isBrightening {
            // Sampled as the look is, and eased out
            let progress = Double(Int((sinceConfirmed / Self.sampleInterval).rounded())) * Self.sampleInterval
                / Self.confirmDuration
            let eased = 1 - pow(1 - min(1, max(0, progress)), 2)
            opacity = Self.tentativeOpacity + (1 - Self.tentativeOpacity) * CGFloat(eased)
        } else {
            opacity = 1
        }
        guard isComing || opacity < 1 else { return nil }
        var attributes: [NSAttributedString.Key: Any]
        if isComing {
            let sample = Double(Int((max(0, age) / Self.sampleInterval).rounded())) * Self.sampleInterval
            attributes = look(sample, textColor, tint, traits)
        } else {
            attributes = [.foregroundColor: textColor]
        }
        if opacity < 1, let color = attributes[.foregroundColor] as? UIColor {
            let resolved = color.resolvedColor(with: traits)
            attributes[.foregroundColor] = resolved.withAlphaComponent(resolved.cgColor.alpha * opacity)
        }
        // A dimmed character's glow dims with it
        if opacity < 1,
           let glow = (attributes[.shadow] as? NSShadow)?.copy() as? NSShadow,
           let color = glow.shadowColor as? UIColor {
            let resolved = color.resolvedColor(with: traits)
            glow.shadowColor = resolved.withAlphaComponent(resolved.cgColor.alpha * opacity)
            attributes[.shadow] = glow
        }
        return (attributes, isComing || isBrightening)
    }

    private func settleStyles() {
        let storage = textView.textStorage
        isEditingText = true
        storage.setAttributes(baseAttributes, range: NSRange(location: 0, length: storage.length))
        textView.typingAttributes = baseAttributes
        isEditingText = false
        styledKeys = []
    }

    /// Writes only what changed, so the rest keeps its look and the keyboard its word. It tells whether anything did.
    @discardableResult
    private static func replaceChanged(
        in storage: NSTextStorage,
        with newText: String,
        attributes: [NSAttributedString.Key: Any]
    ) -> Bool {
        guard !storage.string.utf16.elementsEqual(newText.utf16) else { return false }
        // Whole characters, so that a replaced emoji doesn't come in as half of one
        let change = DictationText.findChange(from: storage.string, to: newText)
        let replacement = (newText as NSString).substring(
            with: NSRange(location: change.start, length: change.newEnd - change.start)
        )
        storage.replaceCharacters(
            in: NSRange(location: change.start, length: change.oldEnd - change.start),
            with: NSAttributedString(string: replacement, attributes: attributes)
        )
        return true
    }

    /// A character's look is sampled this often, as the answer's is
    private static let sampleInterval: TimeInterval = 0.025

    /// A character `age` seconds in: transparent and blurred in the tint colour while it sharpens, then turning to the
    /// text colour
    private static func getTintLook(
        age: TimeInterval,
        textColor: UIColor,
        tint: UIColor,
        traits: UITraitCollection
    ) -> [NSAttributedString.Key: Any] {
        let sharpness = CGFloat(min(1, max(0, age / sharpenDuration)))
        let toText = CGFloat(min(1, max(0, (age - sharpenDuration) / colorDuration)))
        let color = blend(tint.resolvedColor(with: traits), textColor.resolvedColor(with: traits), toText)
        var attributes: [NSAttributedString.Key: Any] = [
            .foregroundColor: color.withAlphaComponent(color.cgColor.alpha * (0.15 + 0.85 * sharpness))
        ]
        if sharpness < 1 {
            let shadow = NSShadow()
            shadow.shadowColor = tint.withAlphaComponent(0.9 * (1 - sharpness))
            shadow.shadowBlurRadius = 6 * (1 - sharpness)
            shadow.shadowOffset = .zero
            attributes[.shadow] = shadow
        }
        return attributes
    }

    private static func blend(_ from: UIColor, _ to: UIColor, _ progress: CGFloat) -> UIColor {
        var r1: CGFloat = 0, g1: CGFloat = 0, b1: CGFloat = 0, a1: CGFloat = 0
        var r2: CGFloat = 0, g2: CGFloat = 0, b2: CGFloat = 0, a2: CGFloat = 0
        from.getRed(&r1, green: &g1, blue: &b1, alpha: &a1)
        to.getRed(&r2, green: &g2, blue: &b2, alpha: &a2)
        return UIColor(
            red: r1 + (r2 - r1) * progress,
            green: g1 + (g2 - g1) * progress,
            blue: b1 + (b2 - b1) * progress,
            alpha: a1 + (a2 - a1) * progress
        )
    }
}
