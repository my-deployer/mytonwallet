import UIKit
import UIComponents

/// A streamed table cell's text coming in as an answer's text does (`AgentStreamedCharacterAppearance`): each character
/// out of a glow in the Agent's blue and transparent, sharp within `sharpenDuration`, then turning from the blue through
/// violet into its own colour within `colorDuration`. A character keeps its font and alignment, and a link its colour;
/// the links take taps once the whole text has come in. Characters wait unseen until `reveal(_:at:)` brings them in.
@MainActor
final class AgentTableTextReveal {
    /// The text as it shows once it has come in, links included
    let text: NSAttributedString
    /// When each character that has come in started to, the ones that showed before the reveal at `-infinity`; the
    /// characters past them still wait
    private(set) var startTimes: [CFTimeInterval]
    private let textView: UITextView
    /// The text without its links, whose colour UIKit would draw over the reveal's
    private let linklessText: NSAttributedString
    private let characterRanges: [NSRange]
    /// The characters before this one have settled in their own colours
    private var settledCount = 0

    var waitingCount: Int { characterRanges.count - startTimes.count }
    /// None of the characters has come in yet
    var isWaitingWhole: Bool { startTimes.isEmpty && !characterRanges.isEmpty }
    var isFinished: Bool { settledCount == characterRanges.count }

    /// Reveals the text `textView` shows past the characters of `startTimes`, which carry on as they were
    init(textView: UITextView, keeping startTimes: [CFTimeInterval]) {
        self.textView = textView
        text = textView.attributedText ?? NSAttributedString()
        let linkless = NSMutableAttributedString(attributedString: text)
        linkless.removeAttribute(.link, range: NSRange(location: 0, length: linkless.length))
        linklessText = linkless
        let string = text.string
        characterRanges = string.indices.map { NSRange($0..<string.index(after: $0), in: string) }
        self.startTimes = Array(startTimes.prefix(characterRanges.count))
        textView.attributedText = linklessText
        if let firstWaiting = characterRanges.dropFirst(self.startTimes.count).first {
            let waiting = NSRange(location: firstWaiting.location, length: linkless.length - firstWaiting.location)
            textView.textStorage.addAttribute(.foregroundColor, value: UIColor.clear, range: waiting)
        }
        update(at: CACurrentMediaTime())
    }

    /// Brings in the next `count` waiting characters from `time`
    func reveal(_ count: Int, at time: CFTimeInterval) {
        startTimes += Array(repeating: time, count: min(count, waitingCount))
    }

    /// Shows the characters that have come in as far as they have by `time`
    func update(at time: CFTimeInterval) {
        let storage = textView.textStorage
        let traits = textView.traitCollection
        let duration = AgentStreamedCharacterAppearance.sharpenDuration + AgentStreamedCharacterAppearance.colorDuration
        storage.beginEditing()
        defer { storage.endEditing() }
        while settledCount < startTimes.count, time - startTimes[settledCount] >= duration {
            let range = characterRanges[settledCount]
            storage.addAttribute(.foregroundColor, value: getOwnColor(at: range), range: range)
            storage.removeAttribute(.shadow, range: range)
            settledCount += 1
        }
        for index in settledCount..<startTimes.count {
            let range = characterRanges[index]
            let attributes = AgentStreamedCharacterAppearance.getTextAttributes(
                age: time - startTimes[index],
                ownColor: getOwnColor(at: range),
                traits: traits
            )
            storage.addAttributes(attributes, range: range)
            if attributes[.shadow] == nil {
                storage.removeAttribute(.shadow, range: range)
            }
        }
    }

    /// Shows the whole text as it is, links included
    func finish() {
        textView.attributedText = text
    }

    private func getOwnColor(at range: NSRange) -> UIColor {
        linklessText.attribute(.foregroundColor, at: range.location, effectiveRange: nil) as? UIColor ?? .label
    }
}
