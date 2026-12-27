@testable import UniversalSearchCore

/// A hit of an exact name, whatever the fields of the document
func makeSearchHit(_ document: SearchDocument) -> UniversalSearchHit {
    let match = SearchMatch(kind: .exactPhrase, fieldKind: .title, matchedTermCount: 1, totalTermCount: 1)
    return UniversalSearchHit(
        document: document,
        match: match,
        rank: SearchRankKey(
            relevanceBand: match.relevanceBand,
            wordMatchCount: 1,
            matchedTermCount: 1,
            stablecoinPosition: nil,
            nativePosition: nil,
            matchKind: match.kind,
            isFromOrigin: false,
            priority: SearchResultPriority(document, wasRecentlySelected: false),
            ownership: .other,
            selectionCount: 0,
            lastSelectedAt: nil,
            baseCurrencyValue: 0,
            trustTier: .unknown,
            fieldPriority: match.fieldKind.rankingPriority
        )
    )
}
