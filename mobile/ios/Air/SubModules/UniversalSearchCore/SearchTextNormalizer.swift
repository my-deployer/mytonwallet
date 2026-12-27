import Foundation

public struct NormalizedSearchTerm: Hashable, Sendable {
    /// The spellings of a word: as typed and, for Cyrillic, in Latin letters. They have equal priority.
    public let alternatives: [String]
    let words: [SearchWord]

    init(alternatives: [String]) {
        self.alternatives = alternatives
        self.words = alternatives.map { Array($0.unicodeScalars) }
    }
}

public struct NormalizedSearchText: Hashable, Sendable {
    public let terms: [NormalizedSearchTerm]
    public let phraseAlternatives: [String]

    init(terms: [NormalizedSearchTerm]) {
        self.terms = terms
        guard !terms.isEmpty else {
            self.phraseAlternatives = []
            return
        }

        let original = terms.map { $0.alternatives[0] }.joined(separator: " ")
        let latin = terms.map { $0.alternatives[$0.alternatives.count - 1] }.joined(separator: " ")
        self.phraseAlternatives = original == latin ? [original] : [original, latin]
    }

    public var isEmpty: Bool { terms.isEmpty }
}

public struct UniversalSearchQuery: Hashable, Sendable {
    static let longQueryLength = 24

    public let text: String
    public let trimmedText: String
    public let normalizedText: NormalizedSearchText
    let identifier: String
    public let normalizedIdentifier: String
    public let isMultiword: Bool

    /// `identifier` is what the query names in the sources' own form, such as the full URL of a page typed without a
    /// scheme. Without it the query itself is the identifier.
    public init(_ text: String, identifier: String? = nil) {
        let trimmedText = text.trimmingCharacters(in: .whitespacesAndNewlines)
        self.text = text
        self.trimmedText = trimmedText
        self.normalizedText = SearchTextNormalizer.normalize(trimmedText)
        self.identifier = identifier ?? trimmedText
        self.normalizedIdentifier = SearchTextNormalizer.normalizeIdentifier(self.identifier)
        self.isMultiword = trimmedText.split(whereSeparator: \.isWhitespace).lazy
            .filter { !SearchTextNormalizer.normalize(String($0)).isEmpty }
            .prefix(2).count > 1
    }

    /// A query without letters or digits, such as `!!!`, is still a query
    public var isEmpty: Bool { trimmedText.isEmpty }
    public var termCount: Int { normalizedText.terms.count }

    func isStopWord(_ term: NormalizedSearchTerm) -> Bool {
        isMultiword && Self.stopWords.contains(term.alternatives[0])
    }

    private static let stopWords = Set([
        "a", "an", "are", "as", "at", "be", "by", "can", "could", "do", "does",
        "for", "from", "how", "i", "in", "is", "it", "of", "on", "or", "the",
        "to", "was", "were", "what", "when", "where", "which", "who", "why", "with",
        "а", "в", "во", "для", "и", "из", "как", "какие", "какой", "когда",
        "кто", "ли", "на", "о", "об", "от", "по", "почему", "с", "со",
        "такое", "у", "что", "это",
    ].map(SearchTextNormalizer.normalizeIdentifier))

    /// Long, unbroken input is much more likely to be an address or another identifier than human-language text.
    /// It matches only a complete identifier or the beginning of a saved wallet's name.
    public var requiresExactIdentifierMatch: Bool {
        trimmedText.unicodeScalars.count >= Self.longQueryLength && !trimmedText.contains(where: \.isWhitespace)
    }
}

public enum SearchTextNormalizer {
    private static let locale = Locale(identifier: "en_US_POSIX")
    /// Tether writes the T of its tickers with the tugrik sign, which is not a letter
    private static let tugrikSign: Unicode.Scalar = "₮"

    private static let latinByCyrillic: [Unicode.Scalar: String] = [
        "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "e", "ж": "zh", "з": "z", "и": "i", "й": "y",
        "к": "k", "л": "l", "м": "m", "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f",
        "х": "kh", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "shch", "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu",
        "я": "ya", "ґ": "g", "є": "ye", "і": "i", "ї": "yi", "ў": "u",
    ]

    public static func normalize(_ text: String) -> NormalizedSearchText {
        NormalizedSearchText(terms: splitWords(lowercase(text)).compactMap { word in
            let original = removeAccents(word)
            guard !original.isEmpty else { return nil }
            guard let latin = transliterate(word).map(removeAccents), !latin.isEmpty, latin != original else {
                return NormalizedSearchTerm(alternatives: [original])
            }

            return NormalizedSearchTerm(alternatives: [original, latin])
        })
    }

    public static func normalizeIdentifier(_ text: String) -> String {
        removeAccents(lowercase(text)).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Lowercases the text in its composed form, so that `й` is still one letter, and drops width differences
    private static func lowercase(_ text: String) -> String {
        if text.utf8.allSatisfy({ $0 < 0x80 }) { return text.lowercased() }

        var result = String.UnicodeScalarView()
        let composed = text.precomposedStringWithCompatibilityMapping
            .lowercased(with: locale)
            .precomposedStringWithCanonicalMapping
        for scalar in composed.unicodeScalars {
            result.append(scalar == tugrikSign ? "t" : scalar)
        }

        return String(result)
    }

    private static func splitWords(_ text: String) -> [String] {
        text.unicodeScalars
            .split { !CharacterSet.alphanumerics.contains($0) }
            .map { String(String.UnicodeScalarView($0)) }
    }

    private static func removeAccents(_ text: String) -> String {
        if text.utf8.allSatisfy({ $0 < 0x80 }) { return text }

        let folded = text
            .folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: locale)
            .lowercased(with: locale)
        return String(String.UnicodeScalarView(folded.unicodeScalars))
    }

    private static func transliterate(_ word: String) -> String? {
        guard word.unicodeScalars.contains(where: { latinByCyrillic[$0] != nil }) else { return nil }

        return word.unicodeScalars.reduce(into: "") { result, scalar in
            if let latin = latinByCyrillic[scalar] {
                result += latin
            } else {
                result.unicodeScalars.append(scalar)
            }
        }
    }
}
