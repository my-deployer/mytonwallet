import Foundation

/// Immutable normalized corpus used for repeated type-ahead queries.
public struct UniversalSearchIndex: Hashable, Sendable {
    public let documents: [SearchDocument]
    let entries: [IndexedSearchDocument]
    private let lookup: Lookup

    private struct Lookup: Hashable, Sendable {
        let words: [SearchWord]
        let entryIndicesByWord: [[Int]]
        let entryIndicesByIdentifier: [String: [Int]]
        let fragmentEntryIndices: [Int]
        let entryIndexByID: [SearchEntityID: Int]
    }

    /// Builds the index, reusing normalization from a previous index for every document whose
    /// searchable fields are unchanged. Signal-only updates, such as balances, therefore rebuild
    /// without re-normalizing any text. When every document keeps its position and fields, the
    /// lookups keyed by position are reused as well.
    public init(documents: [SearchDocument] = [], reusing previous: UniversalSearchIndex? = nil) {
        self.documents = documents
        if let previous,
           previous.entries.count == documents.count,
           zip(previous.entries, documents).allSatisfy({ $0.document.id == $1.id && $0.document.fields == $1.fields }) {
            self.entries = zip(previous.entries, documents).map {
                IndexedSearchDocument(document: $1, reusingPreparationOf: $0)
            }
            self.lookup = previous.lookup
            return
        }

        if let previous {
            self.entries = documents.map { document in
                if let priorIndex = previous.lookup.entryIndexByID[document.id],
                   previous.entries[priorIndex].document.fields == document.fields {
                    return IndexedSearchDocument(document: document, reusingPreparationOf: previous.entries[priorIndex])
                }
                return IndexedSearchDocument(document)
            }
        } else {
            self.entries = documents.map(IndexedSearchDocument.init)
        }

        self.lookup = Self.makeLookup(entries: entries)
    }

    func document(id: SearchEntityID) -> SearchDocument? {
        lookup.entryIndexByID[id].map { documents[$0] }
    }

    /// Every document that can match the query. The query is compared with each distinct word of the corpus once, so a
    /// typo in the first letters finds its word too, whatever the other documents match.
    func candidateEntries(for query: UniversalSearchQuery, matcher: UniversalSearchMatcher) -> [IndexedSearchDocument] {
        var indices = Set(lookup.entryIndicesByIdentifier[query.normalizedIdentifier] ?? [])
        for term in query.normalizedText.terms {
            let isStopWord = query.isStopWord(term)
            for (position, word) in lookup.words.enumerated() {
                let isMatched = term.words.contains { queryWord in
                    isStopWord ? queryWord == word : queryWord.matchKind(in: word, policy: matcher.policy) != nil
                }
                if isMatched { indices.formUnion(lookup.entryIndicesByWord[position]) }
            }
        }

        let fragments = [SearchWord(query.normalizedIdentifier.unicodeScalars)] + query.normalizedText.terms.flatMap(\.words)
        indices.formUnion(lookup.fragmentEntryIndices.filter { index in
            entries[index].fields.contains { field in fragments.contains { matcher.hasFragment($0, in: field) } }
        })

        return indices.sorted().map { entries[$0] }
    }

    private static func makeLookup(entries: [IndexedSearchDocument]) -> Lookup {
        var words: [SearchWord] = []
        var positionByWord: [SearchWord: Int] = [:]
        var entryIndicesByWord: [[Int]] = []
        var entryIndicesByIdentifier: [String: [Int]] = [:]
        var fragmentEntryIndices: [Int] = []
        var entryIndexByID = [SearchEntityID: Int](minimumCapacity: entries.count)

        for (index, entry) in entries.enumerated() {
            entryIndexByID[entry.document.id] = index
            for word in entry.words {
                if let position = positionByWord[word] {
                    entryIndicesByWord[position].append(index)
                } else {
                    positionByWord[word] = words.count
                    words.append(word)
                    entryIndicesByWord.append([index])
                }
            }

            for identifier in entry.identifiers {
                entryIndicesByIdentifier[identifier, default: []].append(index)
            }

            if entry.fields.contains(where: { $0.field.matchPolicy == .fragment }) {
                fragmentEntryIndices.append(index)
            }
        }

        return Lookup(
            words: words,
            entryIndicesByWord: entryIndicesByWord,
            entryIndicesByIdentifier: entryIndicesByIdentifier,
            fragmentEntryIndices: fragmentEntryIndices,
            entryIndexByID: entryIndexByID
        )
    }
}

struct IndexedSearchDocument: Hashable, Sendable {
    let document: SearchDocument
    let fields: [PreparedSearchField]
    let words: Set<SearchWord>
    let identifiers: Set<String>

    init(_ document: SearchDocument) {
        self.document = document
        let fields = document.fields
            .filter { !$0.value.isEmpty }
            .map(PreparedSearchField.init)
        self.fields = fields
        self.words = Set(fields.flatMap { $0.normalizedText.terms.flatMap(\.words) })
        self.identifiers = Set(fields.filter { $0.isIdentifier && !$0.normalizedIdentifier.isEmpty }.map(\.normalizedIdentifier))
    }

    /// The document carries updated signals while its searchable fields — and therefore all
    /// normalization and derived keys — are taken from the previously prepared entry
    init(document: SearchDocument, reusingPreparationOf previous: IndexedSearchDocument) {
        self.document = document
        self.fields = previous.fields
        self.words = previous.words
        self.identifiers = previous.identifiers
    }
}
