import Foundation

/// A character a dictation brought into a text
public struct DictationCharacter: Equatable {
    public let text: String
    /// New for every character that comes in, also one in another's place
    public let key: Int
    /// When the character comes into the text
    public let dueAt: TimeInterval
    /// Recognition may still revise it, so it shows dimmed
    public var isTentative = false
    /// When recognition committed it after it showed dimmed
    public var confirmedAt: TimeInterval = -.infinity
}

/// The text: what the user typed, and runs of the characters the dictation brought, which come and go
public enum DictationTextPart: Equatable {
    case typed(String)
    case dictated([DictationCharacter])
}

public struct DictationTextSnapshot {
    public let text: String
    public let parts: [DictationTextPart]
    /// In UTF-16 code units, as `UITextView.selectedRange` has it
    public let selection: NSRange
}

/// The text of a field the user dictates into while typing, as system dictation on the iPhone keeps it, and as the
/// web app's `DictationText` and Android's `AgentDictationText` do: what the recording hears goes where the caret is,
/// and the user may type, delete and move the caret meanwhile. Words the recording hears differently later take the
/// place of the earlier ones letter by letter: the letters they share stay, and only the others go and come. Words
/// recognition may still revise show dimmed until it commits them. Text the user has edited or left behind by moving
/// the caret is no longer rewritten. Until the dictation ends, the text it brought stays apart from the user's, so that
/// cancelling takes only it away.
public final class DictationText {
    /// Characters of a batch come this far apart, closer for a long batch, whose last one comes within the cap
    public static let characterStep: TimeInterval = 0.006
    public static let batchMaxDuration: TimeInterval = 0.8

    private final class Word {
        let token: String
        let characters: [DictationCharacter]
        /// Recognition may still revise the word
        var isTentative = false
        /// The parts of a word the caret split share it: an edit to either part makes the whole word the user's
        var splitId: Int?

        init(token: String, characters: [DictationCharacter]) {
            self.token = token
            self.characters = characters
        }
    }

    private class Piece {}

    private final class TypedPiece: Piece {
        var text: String

        init(_ text: String) {
            self.text = text
        }
    }

    private final class DictatedPiece: Piece {
        var words: [Word] = []
        /// The spaces that keep the dictated text apart from the text around it, decided as its first word shows
        var leading: String?
        var trailing: String?
    }

    /// A place in the text that keeps to its piece as the text around it changes, or to the end of the live piece
    private struct Locator {
        let piece: Piece
        let offset: Int
        var isLiveEnd = false
    }

    private struct Span {
        let start: Int
        let end: Int
        let text: String
    }

    private struct Layout {
        let text: String
        let spans: [ObjectIdentifier: Span]

        func span(of piece: Piece) -> Span {
            spans[ObjectIdentifier(piece)]!
        }
    }

    private enum Kind {
        case keep, delete, insert
    }

    private struct Operation {
        var kind: Kind
        var token: String
    }

    private var pieces: [Piece]
    private var live: DictatedPiece?
    /// The recording's transcript as last heard, as words and the spaces between them
    private var transcript: [String] = []
    /// How many of the transcript's tokens are no longer the live piece's: the user moved on from them
    private var frozenCount = 0
    private var selectionStart: Locator
    private var selectionEnd: Locator
    private var nextKey = 0
    private let isInstant: Bool
    /// The keys of the characters that show dimmed, and when recognition committed those it no longer revises
    private var tentativeKeys: Set<Int> = []
    private var confirmedAt: [Int: TimeInterval] = [:]

    /// Starts a dictation into `text` at the caret, or at the selection's end. With `isInstant`, as without motion,
    /// what it hears comes all at once.
    public init(text: String, selection: NSRange, isInstant: Bool = false) {
        let length = text.utf16.count
        let end = min(max(0, selection.location + selection.length), length)
        let start = min(max(0, selection.location), end)
        let before = TypedPiece(Self.substring(text, from: 0, to: end))
        let after = TypedPiece(Self.substring(text, from: end, to: length))
        let live = DictatedPiece()
        self.live = live
        pieces = [before, live, after]
        selectionEnd = start == end
            ? Locator(piece: live, offset: 0, isLiveEnd: true)
            : Locator(piece: before, offset: end)
        selectionStart = start == end ? selectionEnd : Locator(piece: before, offset: start)
        self.isInstant = isInstant
    }

    /// Puts the recording's whole `transcript` as heard into the text in place of what it heard before. Recognition may
    /// still revise the words after its first `stableLength` UTF-16 units, all of it by default committed.
    public func hear(_ transcript: String, at now: TimeInterval, stableLength: Int? = nil) {
        let tokens = Self.tokenize(transcript)
        let boundary = Self.findFrozenBoundary(Self.diffTokens(self.transcript, tokens), frozenCount: frozenCount)
        // Recognition may take back the last of the user's words for a while, as "one two" heard as "one" before
        // "one two three": they stay the user's, so that they don't come in again when it hears them once more
        let frozen = Array(self.transcript[..<frozenCount])
        let isWithdrawn = boundary < frozen.count && Array(tokens[..<boundary]) == Array(frozen[..<boundary])
        self.transcript = isWithdrawn ? frozen + tokens[boundary...] : tokens
        frozenCount = isWithdrawn ? frozen.count : boundary
        guard let live else { return }

        var first = boundary
        var last = tokens.count
        while first < last, Self.isSeparator(tokens[first]) { first += 1 }
        while last > first, Self.isSeparator(tokens[last - 1]) { last -= 1 }
        // The first word that starts past the committed text, and every one after it, may still change
        let stableLength = stableLength ?? transcript.utf16.count
        var offset = 0
        var tentativeFrom = last
        for (index, token) in tokens.enumerated() {
            if index >= first, offset >= stableLength {
                tentativeFrom = index
                break
            }
            offset += token.utf16.count
        }
        updateWords(live, heard: Array(tokens[first..<last]), at: now)
        for (index, word) in live.words.enumerated() {
            word.isTentative = first + index >= tentativeFrom
        }
        noteTentative(live, at: now)
    }

    /// The user changed the text to `text`, and the selection to `selection`
    public func edit(text: String, selection: NSRange, at now: TimeInterval) {
        let before = layout(at: now)
        let change = Self.findChange(from: before.text, to: text, endingAt: selection.location + selection.length)
        let start = change.start
        let end = change.oldEnd
        let inserted = Self.substring(text, from: start, to: change.newEnd)
        // The characters on either side of the edit once made
        let previous = inserted.last ?? Self.character(in: before.text, at: start - 1)
        let next = inserted.first ?? Self.character(in: before.text, at: end)

        // An edit inside dictated text makes the words it changes the user's, as does a word typed on at its edge
        var edited: [Piece] = []
        var takenSplitIds = Set<Int>()
        for (index, piece) in pieces.enumerated() {
            let span = before.span(of: piece)
            let isInside = start == end
                ? (start > span.start && start < span.end) || Self.continuesWord(span, at: start, inserted: inserted)
                : start < span.end && end > span.start
            guard let dictated = piece as? DictatedPiece, isInside else {
                edited.append(piece)
                continue
            }
            if dictated === live { freezeLive(at: now) }
            edited += takeEditedWords(
                dictated,
                start: start - span.start,
                end: end - span.start,
                previous: previous,
                next: next,
                keptBefore: Self.getTypedText(edited),
                keptAfter: Self.getTypedText(Array(pieces[(index + 1)...])),
                takenSplitIds: &takenSplitIds,
                at: now
            )
        }
        // The other part of a word the caret split goes with the part the user edited
        if !takenSplitIds.isEmpty {
            edited = edited.flatMap { piece -> [Piece] in
                guard let dictated = piece as? DictatedPiece else { return [piece] }
                return Self.takeSplitParts(dictated, splitIds: takenSplitIds, at: now)
            }
        }
        pieces = edited
        pieces = applyEdit(layout(at: now), start: start, end: end, inserted: inserted)
        select(selection, at: now)
    }

    /// Where `old` and `new` differ, in UTF-16 units as `NSRange` counts them: from `start` to `oldEnd` in `old`, and
    /// to `newEnd` in `new`. The change takes in whole characters, so that neither text is cut inside an emoji or a
    /// letter with its marks, whose UTF-16 units the two may share in part, as 😀 and 😃 share their first. Where
    /// `caret` gives where the caret is after the change, the change ends there, which tells repeated text apart:
    /// deleting the first "one " of "one one" leaves the caret before the second.
    static func findChange(
        from old: String,
        to new: String,
        endingAt caret: Int? = nil
    ) -> (start: Int, oldEnd: Int, newEnd: Int) {
        let oldUnits = Array(old.utf16)
        let newUnits = Array(new.utf16)
        let shortest = min(oldUnits.count, newUnits.count)
        func isSameFromEnd(_ suffix: Int) -> Bool {
            oldUnits[oldUnits.count - 1 - suffix] == newUnits[newUnits.count - 1 - suffix]
        }
        var start = 0
        var suffix = 0
        if let caret {
            let suffixLimit = min(shortest, newUnits.count - min(max(caret, 0), newUnits.count))
            while suffix < suffixLimit, isSameFromEnd(suffix) { suffix += 1 }
            while start < shortest - suffix, oldUnits[start] == newUnits[start] { start += 1 }
        } else {
            while start < shortest, oldUnits[start] == newUnits[start] { start += 1 }
            while suffix < shortest - start, isSameFromEnd(suffix) { suffix += 1 }
        }

        let texts = [old as NSString, new as NSString]
        for text in texts where start < text.length {
            start = min(start, text.rangeOfComposedCharacterSequence(at: start).location)
        }
        // Taking in the rest of a character in one text can end the change inside a character of the other
        var isWhole = false
        while !isWhole {
            isWhole = true
            for text in texts where suffix > 0 {
                let end = text.length - suffix
                let character = text.rangeOfComposedCharacterSequence(at: end)
                guard character.location < end else { continue }
                suffix = text.length - (character.location + character.length)
                isWhole = false
            }
        }
        return (start, oldUnits.count - suffix, newUnits.count - suffix)
    }

    /// The user moved the caret: what the recording hears next goes there, and what it heard before stays where it
    /// is. While text is selected, the recording goes on where it was.
    public func select(_ selection: NSRange, at now: TimeInterval) {
        let layout = layout(at: now)
        let length = layout.text.utf16.count
        let start = min(max(0, selection.location), length)
        let end = min(max(start, selection.location + selection.length), length)
        let isCaret = start == end
        if let live, !isCaret || end == layout.span(of: live).end {
            selectionStart = isCaret ? Locator(piece: live, offset: 0, isLiveEnd: true) : locate(start, at: now)
            selectionEnd = isCaret ? selectionStart : locate(end, at: now)
            return
        }

        if let live {
            if live.words.isEmpty { pieces.removeAll { $0 === live } }
            freezeLive(at: now)
        }
        let newLive = DictatedPiece()
        pieces = insert(newLive, at: locate(end, at: now), now: now)
        live = newLive
        selectionEnd = Locator(piece: newLive, offset: 0, isLiveEnd: true)
        selectionStart = isCaret ? selectionEnd : locate(start, at: now)
    }

    /// The text without what the dictation brought, as cancelling leaves it
    public var typedText: String {
        Self.getTypedText(pieces)
    }

    /// Whether characters still come in or fade out by `now`
    public func isMoving(at now: TimeInterval) -> Bool {
        pieces.contains { piece in
            guard let piece = piece as? DictatedPiece else { return false }
            return piece.words.contains { word in word.characters.contains { $0.dueAt > now } }
        }
    }

    /// The text at `now`, with the dictated characters that show then and the selection
    public func snapshot(at now: TimeInterval) -> DictationTextSnapshot {
        let layout = layout(at: now)
        var parts: [DictationTextPart] = []
        for piece in pieces where !layout.span(of: piece).text.isEmpty {
            if let piece = piece as? TypedPiece {
                parts.append(.typed(piece.text))
            } else if let piece = piece as? DictatedPiece {
                if let leading = piece.leading, !leading.isEmpty { parts.append(.typed(leading)) }
                parts.append(.dictated(getSnapshotCharacters(piece, at: now)))
                if let trailing = piece.trailing, !trailing.isEmpty { parts.append(.typed(trailing)) }
            }
        }
        let start = resolve(selectionStart, in: layout)
        let end = resolve(selectionEnd, in: layout)
        return DictationTextSnapshot(
            text: layout.text,
            parts: parts,
            selection: NSRange(location: start, length: max(0, end - start))
        )
    }

    /// The words of a dictated piece that an edit from `start` to `end` in its text changes become the user's, as do
    /// those it reaches at their end or start where it joins them with the `previous` or `next` character around it
    /// once made, or carries them on; the rest stays the dictation's, to go if it is cancelled. The space before those
    /// words goes with them where the user's text before would otherwise run into them, and the space after them
    /// where the user's text after would.
    private func takeEditedWords(
        _ piece: DictatedPiece,
        start: Int,
        end: Int,
        previous: Character?,
        next: Character?,
        keptBefore: String,
        keptAfter: String,
        takenSplitIds: inout Set<Int>,
        at now: TimeInterval
    ) -> [Piece] {
        func makeSeparator(_ separator: String?) -> [Word] {
            guard let separator, !separator.isEmpty else { return [] }
            let characters = separator.map { character in
                defer { nextKey += 1 }
                return DictationCharacter(text: String(character), key: nextKey, dueAt: -.infinity)
            }
            return [Word(token: separator, characters: characters)]
        }
        let words = makeSeparator(piece.leading) + piece.words + makeSeparator(piece.trailing)
        var offset = 0
        let shownWords = words.map { word -> Span in
            let text = word.characters.filter { $0.dueAt <= now }.map(\.text).joined()
            let length = text.utf16.count
            defer { offset += length }
            return Span(start: offset, end: offset + length, text: text)
        }
        func isTouched(_ word: Span) -> Bool {
            if word.text.isEmpty { return false }
            let isOverlapped = start == end
                ? word.start < start && start < word.end
                : word.start < end && word.end > start
            if isOverlapped || Self.isSpace(word.text) { return isOverlapped }
            if Self.isUnspaced(word.text.first) { return false }
            return (word.end == start && Self.isWordCharacter(next) && !Self.isUnspaced(next))
                || (word.start == end && Self.isWordCharacter(previous) && !Self.isUnspaced(previous))
        }
        func makeDictated(_ part: ArraySlice<Word>) -> [Piece] {
            guard part.contains(where: { !$0.characters.isEmpty }) else { return [] }
            let dictated = DictatedPiece()
            dictated.leading = ""
            dictated.trailing = ""
            dictated.words = Array(part)
            return [dictated]
        }
        guard var first = shownWords.firstIndex(where: isTouched),
              var last = shownWords.lastIndex(where: isTouched) else {
            // A space or a mark typed between heard words changes none of them: it goes between them as the user's
            let index = shownWords.filter { !$0.text.isEmpty && $0.end <= start }.count
            return makeDictated(words[..<index]) + [TypedPiece("")] + makeDictated(words[index...])
        }
        if first > 0, Self.isSpace(shownWords[first - 1].text), keptBefore.last?.isWhitespace == false {
            first -= 1
        }
        if last < words.count - 1, Self.isSpace(shownWords[last + 1].text),
           let following = keptAfter.first, !following.isWhitespace, !Self.closingPunctuation.contains(following) {
            last += 1
        }

        takenSplitIds.formUnion(words[first...last].compactMap(\.splitId))

        return makeDictated(words[..<first])
            + [TypedPiece(shownWords[first...last].map(\.text).joined())]
            + makeDictated(words[(last + 1)...])
    }

    /// The words the user moved on from are no longer revised
    private func freezeLive(at now: TimeInterval) {
        if let live {
            for word in live.words { word.isTentative = false }
            noteTentative(live, at: now)
        }
        live = nil
        frozenCount = transcript.count
    }

    /// Characters that showed dimmed and that recognition has now committed brighten from `now`
    private func noteTentative(_ piece: DictatedPiece, at now: TimeInterval) {
        for word in piece.words {
            for character in word.characters {
                if word.isTentative {
                    tentativeKeys.insert(character.key)
                    confirmedAt[character.key] = nil
                } else if tentativeKeys.remove(character.key) != nil {
                    confirmedAt[character.key] = now
                }
            }
        }
    }

    private func getSnapshotCharacters(_ piece: DictatedPiece, at now: TimeInterval) -> [DictationCharacter] {
        piece.words.flatMap { word in
            word.characters.filter { $0.dueAt <= now }.map { character in
                var character = character
                character.isTentative = word.isTentative
                character.confirmedAt = confirmedAt[character.key] ?? -.infinity
                return character
            }
        }
    }

    // Words the transcript keeps keep their characters. Where it hears words differently, the letters the old and new
    // words share stay, the other old ones go at once, and the new ones come in one after another, so a correction
    // shows only in the letters it changes: "muc" becoming "much" or "здесь." becoming "здесь," brings in one letter.
    private func updateWords(_ piece: DictatedPiece, heard: [String], at now: TimeInterval) {
        enum Block {
            case kept(Word)
            /// The characters of the words the transcript took back, the letters of the words in their place, and for
            /// each of those the index of the character it keeps, or nil for one that comes in
            case changed(removed: [DictationCharacter], inserted: [[String]], matches: [Int?])
        }
        var blocks: [Block] = []
        var removed: [DictationCharacter] = []
        var inserted: [[String]] = []
        var addedCount = 0
        func closeBlock() {
            if !inserted.isEmpty {
                let matches = Self.matchCharacters(removed.map(\.text), inserted.flatMap { $0 })
                addedCount += matches.filter { $0 == nil }.count
                blocks.append(.changed(removed: removed, inserted: inserted, matches: matches))
            }
            removed = []
            inserted = []
        }
        var oldIndex = 0
        for operation in Self.diffTokens(piece.words.map(\.token), heard) {
            switch operation.kind {
            case .keep:
                closeBlock()
                blocks.append(.kept(piece.words[oldIndex]))
                oldIndex += 1
            case .delete:
                removed += piece.words[oldIndex].characters
                oldIndex += 1
            case .insert:
                inserted.append(operation.token.map(String.init))
            }
        }
        closeBlock()

        let step: TimeInterval
        if isInstant {
            step = 0
        } else if addedCount > 1 {
            step = min(Self.characterStep, Self.batchMaxDuration / Double(addedCount - 1))
        } else {
            step = Self.characterStep
        }
        var nextDueAt = now
        var words: [Word] = []
        for block in blocks {
            switch block {
            case .kept(let word):
                words.append(word)
            case .changed(let removed, let inserted, let matches):
                var index = 0
                for texts in inserted {
                    let characters = texts.map { text -> DictationCharacter in
                        defer { index += 1 }
                        if let match = matches[index] { return removed[match] }
                        defer {
                            nextKey += 1
                            nextDueAt += step
                        }
                        return DictationCharacter(text: text, key: nextKey, dueAt: nextDueAt)
                    }
                    words.append(Word(token: texts.joined(), characters: characters))
                }
            }
        }
        piece.words = words
    }

    private func layout(at now: TimeInterval) -> Layout {
        var spans: [ObjectIdentifier: Span] = [:]
        var text = ""
        var length = 0
        for (index, piece) in pieces.enumerated() {
            if let piece = piece as? TypedPiece {
                let pieceLength = piece.text.utf16.count
                spans[ObjectIdentifier(piece)] = Span(start: length, end: length + pieceLength, text: piece.text)
                text += piece.text
                length += pieceLength
                continue
            }
            guard let piece = piece as? DictatedPiece else { continue }
            let shown = getShownCharacters(piece, at: now).map(\.text).joined()
            guard !shown.isEmpty else {
                spans[ObjectIdentifier(piece)] = Span(start: length, end: length, text: "")
                continue
            }
            if piece.leading == nil {
                let previous = text.last
                let next = getTextAfter(index, at: now).first
                // No space keeps it apart from text in a script written without spaces
                let isUnspacedBefore = Self.isUnspaced(previous) || Self.isUnspaced(shown.first)
                let isUnspacedAfter = Self.isUnspaced(shown.last) || Self.isUnspaced(next)
                piece.leading = previous.map { $0.isWhitespace || isUnspacedBefore ? "" : " " } ?? ""
                piece.trailing = next.map {
                    $0.isWhitespace || Self.closingPunctuation.contains($0) || isUnspacedAfter ? "" : " "
                } ?? ""
            }
            let pieceText = (piece.leading ?? "") + shown + (piece.trailing ?? "")
            let pieceLength = pieceText.utf16.count
            spans[ObjectIdentifier(piece)] = Span(start: length, end: length + pieceLength, text: pieceText)
            text += pieceText
            length += pieceLength
        }
        return Layout(text: text, spans: spans)
    }

    private func getShownCharacters(_ piece: DictatedPiece, at now: TimeInterval) -> [DictationCharacter] {
        piece.words.flatMap(\.characters).filter { $0.dueAt <= now }
    }

    private func getTextAfter(_ index: Int, at now: TimeInterval) -> String {
        for piece in pieces[(index + 1)...] {
            if let piece = piece as? TypedPiece {
                if !piece.text.isEmpty { return piece.text }
            } else if let piece = piece as? DictatedPiece, let first = getShownCharacters(piece, at: now).first {
                return (piece.leading ?? "") + first.text
            }
        }
        return ""
    }

    private func locate(_ position: Int, at now: TimeInterval) -> Locator {
        let layout = layout(at: now)
        var fallback: Locator?
        for piece in pieces {
            let span = layout.span(of: piece)
            guard position >= span.start, position <= span.end else { continue }
            // A place between two pieces belongs to the typed one, where typing goes
            if piece is TypedPiece { return Locator(piece: piece, offset: position - span.start) }
            if fallback == nil { fallback = Locator(piece: piece, offset: position - span.start) }
        }
        let last = pieces[pieces.count - 1]
        return fallback ?? Locator(piece: last, offset: layout.span(of: last).text.utf16.count)
    }

    private func resolve(_ locator: Locator, in layout: Layout) -> Int {
        guard let span = layout.spans[ObjectIdentifier(locator.piece)] else { return layout.text.utf16.count }
        // The caret at the end of the piece the recording speaks into stays at its end
        if locator.isLiveEnd { return span.end }
        return span.start + min(locator.offset, span.text.utf16.count)
    }

    // Replaces the text from `start` to `end` with `inserted`, in typed pieces only: the edit has made the dictated
    // words it reaches typed, and an edit at the edge of dictated text goes into the typed text beside it
    private func applyEdit(_ layout: Layout, start: Int, end: Int, inserted: String) -> [Piece] {
        var result: [Piece] = []
        var isInserted = false
        for piece in pieces {
            let span = layout.span(of: piece)
            if piece is DictatedPiece {
                if !isInserted, start == span.start, span.start == span.end, !(result.last is TypedPiece) {
                    result.append(TypedPiece(inserted))
                    isInserted = true
                }
                result.append(piece)
                continue
            }
            guard let piece = piece as? TypedPiece else { continue }
            var text = piece.text
            if start <= span.end, end >= span.start {
                let pieceLength = text.utf16.count
                let from = max(start, span.start) - span.start
                let to = min(end, span.end) - span.start
                text = Self.substring(text, from: 0, to: from) + (isInserted ? "" : inserted)
                    + Self.substring(text, from: max(to, from), to: pieceLength)
                isInserted = true
            }
            if let last = result.last as? TypedPiece {
                last.text += text
            } else {
                result.append(TypedPiece(text))
            }
        }
        return result
    }

    // Puts `inserted` at the locator's offset in its piece's text, which may be anywhere, inside a word too. A
    // dictated piece splits there, and the spaces that kept it apart from the text around it become its characters,
    // which the halves share.
    private func insert(_ inserted: DictatedPiece, at locator: Locator, now: TimeInterval) -> [Piece] {
        pieces.flatMap { current -> [Piece] in
            guard current === locator.piece else { return [current] }
            if let typed = current as? TypedPiece {
                let length = typed.text.utf16.count
                let offset = min(max(0, locator.offset), length)
                return [
                    TypedPiece(Self.substring(typed.text, from: 0, to: offset)),
                    inserted,
                    TypedPiece(Self.substring(typed.text, from: offset, to: length)),
                ]
            }
            guard let dictated = current as? DictatedPiece else { return [current] }
            return split(dictated, at: locator.offset, around: inserted, now: now)
        }
    }

    private func split(
        _ piece: DictatedPiece,
        at offset: Int,
        around inserted: DictatedPiece,
        now: TimeInterval
    ) -> [Piece] {
        guard offset > 0, !getShownCharacters(piece, at: now).isEmpty else { return [inserted, piece] }
        func makeCharacters(_ separator: String?) -> [DictationCharacter] {
            (separator ?? "").map { character in
                defer { nextKey += 1 }
                return DictationCharacter(text: String(character), key: nextKey, dueAt: -.infinity)
            }
        }
        let characters = makeCharacters(piece.leading)
            + piece.words.flatMap(\.characters)
            + makeCharacters(piece.trailing)
        // The split goes after the characters that show up to `offset`, with any still to come among them
        var length = 0
        var index = characters.count
        for (i, character) in characters.enumerated() {
            if length >= offset {
                index = i
                break
            }
            if character.dueAt <= now { length += character.text.utf16.count }
        }
        guard index < characters.count else { return [piece, inserted] }
        var splitIds: [Int: Int] = [:]
        for word in piece.words {
            guard let splitId = word.splitId else { continue }
            for character in word.characters { splitIds[character.key] = splitId }
        }
        let before = Self.makeDictatedPiece(Array(characters[..<index]), splitIds: splitIds)
        let after = Self.makeDictatedPiece(Array(characters[index...]), splitIds: splitIds)
        // A word the caret splits stays one word, which an edit to either part takes whole
        if let head = before.words.last, let tail = after.words.first, !Self.isSpace(head.token),
           !Self.isSpace(tail.token), !Self.isUnspaced(head.token.first), !Self.isUnspaced(tail.token.first) {
            if head.splitId == nil, tail.splitId == nil {
                head.splitId = nextKey
                nextKey += 1
            }
            let splitId = head.splitId ?? tail.splitId
            head.splitId = splitId
            tail.splitId = splitId
        }
        return [before, inserted, after]
    }

    // A piece of `characters` as its words and the spaces between them, as `tokenize` has them, which an edit takes
    // one by one, each word keeping the `splitIds` of its characters' word. The recording no longer rewrites a piece
    // the user has split.
    private static func makeDictatedPiece(_ characters: [DictationCharacter], splitIds: [Int: Int]) -> DictatedPiece {
        let piece = DictatedPiece()
        piece.leading = ""
        piece.trailing = ""
        var runs: [[DictationCharacter]] = []
        for character in characters {
            if let last = runs.last?.first, isSpace(last.text) == isSpace(character.text),
               !isUnspaced(last.text.first), !isUnspaced(character.text.first) {
                runs[runs.count - 1].append(character)
            } else {
                runs.append([character])
            }
        }
        piece.words = runs.map { run in
            let word = Word(token: run.map(\.text).joined(), characters: run)
            word.splitId = run.first.flatMap { splitIds[$0.key] }
            return word
        }
        return piece
    }

    // The parts of a dictated `piece` that belong to a word the user edited another part of, with `splitIds`, become
    // the user's typed text, and the rest stays the dictation's
    private static func takeSplitParts(_ piece: DictatedPiece, splitIds: Set<Int>, at now: TimeInterval) -> [Piece] {
        func isTaken(_ word: Word) -> Bool {
            word.splitId.map { splitIds.contains($0) } ?? false
        }
        guard piece.words.contains(where: isTaken) else { return [piece] }
        var result: [Piece] = []
        for (index, word) in piece.words.enumerated() {
            if isTaken(word) {
                let text = word.characters.filter { $0.dueAt <= now }.map(\.text).joined()
                if let last = result.last as? TypedPiece {
                    result[result.count - 1] = TypedPiece(last.text + text)
                } else {
                    result.append(TypedPiece(text))
                }
            } else if let last = result.last as? DictatedPiece {
                last.words.append(word)
            } else {
                let dictated = DictatedPiece()
                dictated.leading = index == 0 ? piece.leading : ""
                dictated.trailing = ""
                dictated.words = [word]
                result.append(dictated)
            }
        }
        (result.last as? DictatedPiece)?.trailing = piece.trailing
        return result
    }

    /// A dictated text needs no space before such a character after it
    private static let closingPunctuation: Set<Character> = [
        ".", ",", "!", "?", ";", ":", "…", ")", "]", "}", "»", "\"", "'",
    ]

    private static func isSeparator(_ token: String) -> Bool {
        token.first?.isWhitespace == true
    }

    private static func isSpace(_ text: String) -> Bool {
        !text.isEmpty && text.allSatisfy(\.isWhitespace)
    }

    /// Letters or digits typed right at the end of dictated text that ends in one, as "s" after "cat", or at its start,
    /// carry on its word rather than start one. In a script written without spaces each character is a word of its own.
    private static func continuesWord(_ span: Span, at position: Int, inserted: String) -> Bool {
        (position == span.end && joinsWord(span.text.last, inserted.first))
            || (position == span.start && joinsWord(inserted.last, span.text.first))
    }

    private static func joinsWord(_ previous: Character?, _ next: Character?) -> Bool {
        isWordCharacter(previous) && isWordCharacter(next) && !isUnspaced(previous) && !isUnspaced(next)
    }

    /// Scripts written without spaces between words, whose characters are a word each
    private static let unspacedScript = try? NSRegularExpression(
        pattern: "[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}"
            + "\\p{Script=Khmer}\\p{Script=Myanmar}]"
    )

    /// Whether `text` holds a character of a script written without spaces, or starts with one with `isAnchored`
    private static func hasUnspaced(_ text: String, isAnchored: Bool = false) -> Bool {
        let range = NSRange(location: 0, length: (text as NSString).length)
        return unspacedScript?.firstMatch(in: text, options: isAnchored ? .anchored : [], range: range) != nil
    }

    private static func isUnspaced(_ character: Character?) -> Bool {
        guard let character else { return false }
        return hasUnspaced(String(character), isAnchored: true)
    }

    /// The character at UTF-16 `offset` in `text`, or nil past either end
    private static func character(in text: String, at offset: Int) -> Character? {
        let string = text as NSString
        guard offset >= 0, offset < string.length else { return nil }
        return Character(string.substring(with: string.rangeOfComposedCharacterSequence(at: offset)))
    }

    private static func isWordCharacter(_ character: Character?) -> Bool {
        guard let character else { return false }
        return character.isLetter || character.isNumber
    }

    private static func getTypedText(_ pieces: [Piece]) -> String {
        pieces.map { ($0 as? TypedPiece)?.text ?? "" }.joined()
    }

    private static func substring(_ text: String, from start: Int, to end: Int) -> String {
        (text as NSString).substring(with: NSRange(location: start, length: max(0, end - start)))
    }

    /// Words and the runs of spaces between them. A character of a script written without spaces is a word of its own,
    /// so that what recognition hears on after the user's words in such a script still comes in.
    private static func tokenize(_ text: String) -> [String] {
        let isUnspacedText = hasUnspaced(text)
        var tokens: [String] = []
        for character in text {
            if let token = tokens.last, let last = token.last, last.isWhitespace == character.isWhitespace,
               !isUnspacedText || character.isWhitespace || (!isUnspaced(token.first) && !isUnspaced(character)) {
                tokens[tokens.count - 1].append(character)
            } else {
                tokens.append(String(character))
            }
        }
        return tokens
    }

    // Where the live text starts in the new tokens, given the operations from the tokens before: the first
    // `frozenCount` of those are the user's, and what recognition hears in their place stays as the user has it
    private static func findFrozenBoundary(_ operations: [Operation], frozenCount: Int) -> Int {
        var oldIndex = 0
        var newIndex = 0
        var index = 0
        while index < operations.count {
            if operations[index].kind == .keep {
                if oldIndex >= frozenCount { break }
                oldIndex += 1
                newIndex += 1
                index += 1
                continue
            }
            if oldIndex >= frozenCount { break }

            // The words recognition took back and those it heard in their place, with the spaces it kept among them,
            // as a space kept between "May" and "Wallet" heard as "MyWallet please"
            var removed: [String] = []
            var heard: [String] = []
            while index < operations.count, operations[index].kind != .keep || isSpace(operations[index].token) {
                let operation = operations[index]
                index += 1
                if operation.kind != .insert { removed.append(operation.token) }
                if operation.kind != .delete { heard.append(operation.token) }
            }
            let frozenRemovedCount = frozenCount - oldIndex
            oldIndex += removed.count
            if oldIndex < frozenCount {
                newIndex += heard.count
                continue
            }
            return newIndex + countUsersTokens(
                Array(removed[..<frozenRemovedCount]),
                liveTokens: Array(removed[frozenRemovedCount...]),
                heard: heard
            )
        }
        return newIndex
    }

    // How many of the `heard` tokens are the user's, heard in place of the user's `usersTokens` and of `liveTokens`
    // after them: those up to the last word that keeps at least half its letters from the user's tokens and none from
    // a live one, so that "MyWallet" heard for the user's "May Wallet" is theirs, and "please" after it is not. Where
    // the first word keeps fewer, as "two three" heard for the user's "one", the heard tokens take the place of the
    // user's one for one, unless that word keeps a live one's letters.
    private static func countUsersTokens(_ usersTokens: [String], liveTokens: [String], heard: [String]) -> Int {
        let usersLetters = usersTokens.flatMap { $0.map(String.init) }
        let heardLetters = heard.map { $0.map(String.init) }
        let matches = matchCharacters(
            usersLetters + liveTokens.flatMap { $0.map(String.init) },
            heardLetters.flatMap { $0 }
        )
        var count = 0
        var offset = 0
        for (index, letters) in heardLetters.enumerated() {
            let kept = matches[offset..<(offset + letters.count)].compactMap { $0 }
            offset += letters.count
            if isSpace(heard[index]) { continue }
            let usersKept = kept.filter { $0 < usersLetters.count }.count
            let keepsLive = usersKept < kept.count
            if usersKept == 0 || usersKept * 2 < letters.count || keepsLive {
                if count == 0, !keepsLive { return min(usersTokens.count, heard.count) }
                break
            }
            count = index + 1
        }
        return count
    }

    // The longest common subsequence of two runs of letters, as the index in `before` of each letter of `after` that
    // stays, or nil for one that comes in
    private static func matchCharacters(_ before: [String], _ after: [String]) -> [Int?] {
        var matches = [Int?](repeating: nil, count: after.count)
        guard !before.isEmpty, !after.isEmpty else { return matches }
        var lengths = Array(repeating: Array(repeating: 0, count: after.count + 1), count: before.count + 1)
        for i in stride(from: before.count - 1, through: 0, by: -1) {
            for j in stride(from: after.count - 1, through: 0, by: -1) {
                lengths[i][j] = before[i] == after[j]
                    ? lengths[i + 1][j + 1] + 1
                    : max(lengths[i + 1][j], lengths[i][j + 1])
            }
        }
        var i = 0
        var j = 0
        while i < before.count, j < after.count {
            if before[i] == after[j] {
                matches[j] = i
                i += 1
                j += 1
            } else if lengths[i + 1][j] >= lengths[i][j + 1] {
                i += 1
            } else {
                j += 1
            }
        }
        return matches
    }

    // The longest common subsequence of two token lists, as the operations that turn `before` into `after`
    private static func diffTokens(_ before: [String], _ after: [String]) -> [Operation] {
        var lengths = Array(repeating: Array(repeating: 0, count: after.count + 1), count: before.count + 1)
        for i in stride(from: before.count - 1, through: 0, by: -1) {
            for j in stride(from: after.count - 1, through: 0, by: -1) {
                lengths[i][j] = before[i] == after[j]
                    ? lengths[i + 1][j + 1] + 1
                    : max(lengths[i + 1][j], lengths[i][j + 1])
            }
        }

        var operations: [Operation] = []
        var i = 0
        var j = 0
        while i < before.count || j < after.count {
            if i < before.count, j < after.count, before[i] == after[j] {
                operations.append(Operation(kind: .keep, token: before[i]))
                i += 1
                j += 1
            } else if j >= after.count || (i < before.count && lengths[i + 1][j] >= lengths[i][j + 1]) {
                // A word heard differently goes before the one that takes its place
                operations.append(Operation(kind: .delete, token: before[i]))
                i += 1
            } else {
                operations.append(Operation(kind: .insert, token: after[j]))
                j += 1
            }
        }
        return operations
    }
}
