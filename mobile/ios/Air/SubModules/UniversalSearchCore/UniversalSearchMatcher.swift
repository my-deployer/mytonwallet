import Foundation

public enum SearchMatchKind: Int, Hashable, Sendable, Comparable {
    case fuzzy = 100
    case substring = 200
    case wordPrefix = 300
    case exactWord = 400
    case phrasePrefix = 500
    case exactPhrase = 600
    case exactIdentifier = 700

    public static func < (lhs: Self, rhs: Self) -> Bool {
        lhs.rawValue < rhs.rawValue
    }
}

public struct SearchMatch: Hashable, Sendable {
    public let kind: SearchMatchKind
    public let fieldKind: SearchFieldKind
    public let matchedTermCount: Int
    public let totalTermCount: Int
    /// Query terms matched as whole words or word prefixes, including metadata qualifiers.
    public let wordMatchCount: Int

    public init(
        kind: SearchMatchKind,
        fieldKind: SearchFieldKind,
        matchedTermCount: Int,
        totalTermCount: Int,
        wordMatchCount: Int? = nil
    ) {
        self.kind = kind
        self.fieldKind = fieldKind
        self.matchedTermCount = matchedTermCount
        self.totalTermCount = totalTermCount
        self.wordMatchCount = wordMatchCount ?? (kind >= .wordPrefix ? matchedTermCount : 0)
    }

    public var relevanceBand: SearchRelevanceBand {
        SearchRelevanceBand(kind: kind, field: fieldKind)
    }

    /// Whether every query term is a whole word or the beginning of one, with the strongest match no weaker than that
    public var coversEveryWord: Bool {
        relevanceBand >= .term && wordMatchCount == totalTermCount
    }
}

public struct UniversalSearchMatchingPolicy: Hashable, Sendable {
    public let minimumPrefixLength: Int
    public let minimumSubstringLength: Int
    public let minimumFuzzyLength: Int
    public let minimumFragmentLength: Int

    public init(
        minimumPrefixLength: Int = 1,
        minimumSubstringLength: Int = 2,
        minimumFuzzyLength: Int = 4,
        minimumFragmentLength: Int = 4
    ) {
        self.minimumPrefixLength = max(1, minimumPrefixLength)
        self.minimumSubstringLength = max(1, minimumSubstringLength)
        self.minimumFuzzyLength = max(1, minimumFuzzyLength)
        self.minimumFragmentLength = max(1, minimumFragmentLength)
    }

    public static let `default` = Self()
}

public struct UniversalSearchMatcher: Sendable {
    public let policy: UniversalSearchMatchingPolicy

    public init(policy: UniversalSearchMatchingPolicy = .default) {
        self.policy = policy
    }

    public func match(
        _ document: SearchDocument,
        query: UniversalSearchQuery
    ) -> SearchMatch? {
        match(IndexedSearchDocument(document), query: query)
    }

    func match(
        _ indexedDocument: IndexedSearchDocument,
        query: UniversalSearchQuery
    ) -> SearchMatch? {
        let document = indexedDocument.document
        let fields = indexedDocument.fields

        if let exactIdentifier = bestExactIdentifier(in: fields, query: query) {
            return makeWholeQueryMatch(exactIdentifier, query: query)
        }

        guard !query.normalizedText.isEmpty else { return nil }

        if query.requiresExactIdentifierMatch {
            guard document.isSavedWallet else { return nil }

            let names = fields.filter { $0.field.kind == .title || $0.field.kind == .alias }
            return bestPhraseMatch(in: names, query: query).map { makeWholeQueryMatch($0, query: query) }
        }

        let phraseMatch = [bestPhraseMatch(in: fields, query: query), bestFragmentMatch(in: fields, query: query)]
            .compactMap { $0 }
            .max()
        if let phraseMatch, phraseMatch.relevanceBand >= .phrase {
            return makeWholeQueryMatch(phraseMatch, query: query)
        }

        var termMatches: [MatchCandidate] = []
        var wordMatchCount = 0
        var hasMeaningfulMatch = false
        for term in query.normalizedText.terms {
            let isStopWord = query.isStopWord(term)
            guard let match = bestMatch(
                for: term, in: fields, requiresExactWord: isStopWord
            ) else { continue }
            termMatches.append(match.candidate)
            if match.hasWordMatch { wordMatchCount += 1 }
            hasMeaningfulMatch = hasMeaningfulMatch || !isStopWord
        }
        let strongest = hasMeaningfulMatch ? termMatches.max() : nil
        // Metadata phrases must not mask stronger name/symbol matches on this entity.
        if let phraseMatch, strongest.map({ $0 < phraseMatch }) ?? true {
            return makeWholeQueryMatch(phraseMatch, query: query)
        }
        guard let strongest else { return nil }

        return SearchMatch(
            kind: strongest.kind,
            fieldKind: strongest.fieldKind,
            matchedTermCount: termMatches.count,
            totalTermCount: query.termCount,
            wordMatchCount: wordMatchCount
        )
    }

    private func makeWholeQueryMatch(_ candidate: MatchCandidate, query: UniversalSearchQuery) -> SearchMatch {
        SearchMatch(
            kind: candidate.kind,
            fieldKind: candidate.fieldKind,
            matchedTermCount: query.termCount,
            totalTermCount: query.termCount
        )
    }

    private func bestExactIdentifier(
        in fields: [PreparedSearchField],
        query: UniversalSearchQuery
    ) -> MatchCandidate? {
        fields
            .filter {
                $0.isIdentifier && $0.normalizedIdentifier == query.normalizedIdentifier
                    && (!$0.field.isCaseSensitive || $0.field.value == query.identifier)
            }
            .map { MatchCandidate(kind: .exactIdentifier, fieldKind: $0.field.kind) }
            .max()
    }

    private func bestPhraseMatch(
        in fields: [PreparedSearchField],
        query: UniversalSearchQuery
    ) -> MatchCandidate? {
        var best: MatchCandidate?
        for field in fields where field.field.matchPolicy == .text {
            for queryPhrase in query.normalizedText.phraseAlternatives {
                for fieldPhrase in field.normalizedText.phraseAlternatives
                    where fieldPhrase.utf8.starts(with: queryPhrase.utf8) {
                    let isWhole = fieldPhrase.utf8.count == queryPhrase.utf8.count
                    let candidate = MatchCandidate(kind: isWhole ? .exactPhrase : .phrasePrefix, fieldKind: field.field.kind)
                    best = best.map { max($0, candidate) } ?? candidate
                }
            }
        }

        return best
    }

    /// Punctuation belongs to an identifier, so a fragment of one is looked for before the query is split into words
    private func bestFragmentMatch(
        in fields: [PreparedSearchField],
        query: UniversalSearchQuery
    ) -> MatchCandidate? {
        let fragment = SearchWord(query.normalizedIdentifier.unicodeScalars)
        return fields
            .filter { hasFragment(fragment, in: $0) }
            .map { MatchCandidate(kind: .substring, fieldKind: $0.field.kind) }
            .max()
    }

    func hasFragment(_ fragment: SearchWord, in field: PreparedSearchField) -> Bool {
        fragment.count >= policy.minimumFragmentLength && field.fragmentSource.hasPart(fragment)
    }

    private func bestMatch(
        for queryTerm: NormalizedSearchTerm,
        in fields: [PreparedSearchField],
        requiresExactWord: Bool
    ) -> (candidate: MatchCandidate, hasWordMatch: Bool)? {
        var best: MatchCandidate?
        var hasWordMatch = false

        func add(_ kind: SearchMatchKind, _ field: PreparedSearchField) {
            hasWordMatch = hasWordMatch || kind >= .wordPrefix
            let candidate = MatchCandidate(kind: kind, fieldKind: field.field.kind)
            best = best.map { max($0, candidate) } ?? candidate
        }

        for field in fields {
            for queryWord in queryTerm.words {
                switch field.field.matchPolicy {
                case .text:
                    for fieldWord in field.normalizedText.terms.lazy.flatMap(\.words) {
                        guard let kind = queryWord.matchKind(in: fieldWord, policy: policy),
                              !requiresExactWord || kind == .exactWord else { continue }
                        add(kind, field)
                    }
                case .fragment:
                    if !requiresExactWord, hasFragment(queryWord, in: field) { add(.substring, field) }
                case .exact:
                    break
                }
            }
        }

        return best.map { ($0, hasWordMatch) }
    }
}

private extension SearchDocument {
    var isSavedWallet: Bool {
        kind == .wallet && !signals.traits.contains(.external)
    }
}

struct PreparedSearchField: Hashable, Sendable {
    let field: SearchField
    let normalizedText: NormalizedSearchText
    let normalizedIdentifier: String
    let fragmentSource: SearchWord

    init(_ field: SearchField) {
        self.field = field
        self.normalizedText = field.matchPolicy == .text
            ? SearchTextNormalizer.normalize(field.value)
            : NormalizedSearchText(terms: [])
        self.normalizedIdentifier = SearchTextNormalizer.normalizeIdentifier(field.value)
        self.fragmentSource = field.matchPolicy == .fragment ? SearchWord(normalizedIdentifier.unicodeScalars) : []
    }

    var isIdentifier: Bool {
        field.matchPolicy != .text || [.identifier, .address, .domain].contains(field.kind)
    }
}

private struct MatchCandidate: Comparable {
    let kind: SearchMatchKind
    let fieldKind: SearchFieldKind

    var relevanceBand: SearchRelevanceBand {
        SearchRelevanceBand(kind: kind, field: fieldKind)
    }

    static func < (lhs: Self, rhs: Self) -> Bool {
        if lhs.relevanceBand != rhs.relevanceBand {
            return lhs.relevanceBand < rhs.relevanceBand
        }
        if lhs.kind != rhs.kind {
            return lhs.kind < rhs.kind
        }
        if lhs.fieldKind.rankingPriority != rhs.fieldKind.rankingPriority {
            return lhs.fieldKind.rankingPriority < rhs.fieldKind.rankingPriority
        }
        return !lhs.fieldKind.isOwnName && rhs.fieldKind.isOwnName
    }
}
