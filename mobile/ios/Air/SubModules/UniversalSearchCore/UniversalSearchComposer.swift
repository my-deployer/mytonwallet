import Foundation

/// What the typed text names, which decides the best match and what Return does
public enum UniversalSearchQueryTarget: Hashable, Sendable {
    case words
    case address
    /// A web page, for which the hits hold only the results that open it
    case page
    case appLink
}

/// What Return does before the user selects another row
public enum UniversalSearchDefaultAction: Hashable, Sendable {
    case none
    case open(SearchEntityID)
    case openLink
    case askAgent
    case searchWeb
}

public struct UniversalSearchComposition: Hashable, Sendable {
    public enum BestMatch: Hashable, Sendable {
        case document(SearchDocument)
        case loading(SearchLookup)
        case link
        case askAgent
    }

    public struct Section: Hashable, Sendable {
        public let id: SearchSectionID
        public let documents: [SearchDocument]
        /// The state of the section's own request, which has a row after the documents
        public let lookup: SearchLookup?
        public let lookupState: SearchLookupState?
    }

    public let bestMatch: BestMatch?
    public let sections: [Section]
    public let defaultAction: UniversalSearchDefaultAction
}

public struct UniversalSearchComposer {
    public static let maximumSectionResults = 9

    private let addonSectionIDs: [SearchSectionID]
    private let isAvailable: (SearchDocument) -> Bool

    /// `isAvailable` tells whether the current wallet can open the document. It is asked only about documents that would
    /// otherwise be shown, in the order they would take their places.
    public init(
        addonSectionIDs: [SearchSectionID] = [],
        isAvailable: @escaping (SearchDocument) -> Bool = { _ in true }
    ) {
        self.addonSectionIDs = addonSectionIDs
        self.isAvailable = isAvailable
    }

    /// Return does nothing for a query that `hasSecret`, as such a query is never sent anywhere
    public func compose(
        _ results: UniversalSearchResultSnapshot,
        target: UniversalSearchQueryTarget = .words,
        lookups: [SearchLookup: SearchLookupState] = [:],
        origin: SearchSectionID? = nil,
        hasSecret: Bool = false
    ) -> UniversalSearchComposition {
        let bestMatch = findBestMatch(results, target: target, lookups: lookups, hasSecret: hasSecret)
        let bestDocumentID: SearchEntityID? = if case .document(let document) = bestMatch { document.id } else { nil }

        var sections = (SearchSectionID.leading + addonSectionIDs + SearchSectionID.trailing).compactMap {
            makeSection($0, results: results, bestMatch: bestMatch, bestDocumentID: bestDocumentID, lookups: lookups)
        }
        if let index = sections.firstIndex(where: { $0.id == origin && !$0.documents.isEmpty }) {
            sections.insert(sections.remove(at: index), at: 0)
        }

        return UniversalSearchComposition(
            bestMatch: bestMatch,
            sections: sections,
            defaultAction: hasSecret ? .none : findDefaultAction(target: target, bestMatch: bestMatch)
        )
    }

    static func groupDocuments(_ hits: [UniversalSearchHit]) -> [SearchSectionID: [SearchDocument]] {
        var documents: [SearchSectionID: [SearchDocument]] = [:]
        var otherTokens: [SearchDocument] = []
        for hit in hits {
            // Suggestions belong to an empty query
            guard hit.document.kind != .agentAction, let sectionID = hit.document.sectionID else { continue }

            // The section pages three rows at a time, so the user's own token, such as USDT0 for `usdt`, leads
            // the tokens that match the query more exactly but sit on no balance
            if sectionID == .tokens, !isHeldWordMatch(hit) {
                otherTokens.append(hit.document)
            } else {
                documents[sectionID, default: []].append(hit.document)
            }
        }

        if !otherTokens.isEmpty { documents[.tokens, default: []] += otherTokens }
        documents[.chats]?.sort {
            ($0.signals.sourcePosition ?? .max, $0.id) < ($1.signals.sourcePosition ?? .max, $1.id)
        }

        return documents
    }

    private func findBestMatch(
        _ results: UniversalSearchResultSnapshot,
        target: UniversalSearchQueryTarget,
        lookups: [SearchLookup: SearchLookupState],
        hasSecret: Bool
    ) -> UniversalSearchComposition.BestMatch? {
        switch target {
        case .words:
            if let hit = findWordMatch(results) { return .document(hit.document) }

            return results.query.isMultiword && !hasSecret ? .askAgent : nil

        case .address:
            if let pending = [SearchLookup.wallet, .token].first(where: { lookups[$0] == .loading }) {
                return .loading(pending)
            }

            return findAddressMatch(results).map { .document($0.document) }

        case .page:
            return findFirst(in: results.hits).map { .document($0.document) } ?? .link

        case .appLink:
            return .link
        }
    }

    private func findDefaultAction(
        target: UniversalSearchQueryTarget,
        bestMatch: UniversalSearchComposition.BestMatch?
    ) -> UniversalSearchDefaultAction {
        switch bestMatch {
        case .document(let document): .open(document.id)
        case .loading: .none
        case .link: .openLink
        case .askAgent: .askAgent
        // A failed or unanswered address check never sends the address out
        case nil: target == .words ? .searchWeb : .none
        }
    }

    /// A futures market gives the best match to the token of the same asset, unless nothing but its name speaks for the token
    private func findWordMatch(_ results: UniversalSearchResultSnapshot) -> UniversalSearchHit? {
        // The Agent's own search decides which chats match once it answers
        let matchedChatIDs = results.matchedDocuments[.chats].map { Set($0.map(\.id)) }
        func isCandidate(_ hit: UniversalSearchHit) -> Bool {
            switch hit.document.kind {
            // An add-on's item may answer later than the rest, so it never takes the best match from under the user
            case .agentAction, .addonItem: false
            case .agentChat where matchedChatIDs?.contains(hit.id) == false: false
            default: !results.query.isMultiword || hit.match.coversEveryWord
            }
        }

        let first = findFirst(in: results.hits, where: isCandidate)
        guard let first, first.document.kind == .futuresMarket, let marketAsset = first.document.asset else { return first }

        return findFirst(in: results.hits) {
            ($0.document.kind == .token || $0.document.kind == .stock)
                && !$0.rank.priority.isUnpricedToken
                && $0.match.relevanceBand >= .term
                && isCandidate($0)
                && $0.document.asset?.isSame(as: marketAsset) == true
        } ?? first
    }

    private func findAddressMatch(_ results: UniversalSearchResultSnapshot) -> UniversalSearchHit? {
        // A saved wallet may keep a domain that has moved to another address since
        let confirmedIDs = Set([.wallets, .tokens].flatMap { results.matchedDocuments[$0] ?? [] }.map(\.id))
        let hits = results.hits.prefix { $0.match.relevanceBand == .exactIdentifier }.filter { confirmedIDs.contains($0.id) }
        return findFirst(in: hits) { $0.document.kind == .wallet && $0.rank.priority != .externalWallet }
            ?? findFirst(in: hits) { $0.document.kind == .token || $0.document.kind == .stock }
            ?? findFirst(in: hits) { $0.document.kind == .wallet }
    }

    private func findFirst(
        in hits: [UniversalSearchHit],
        where isMatching: (UniversalSearchHit) -> Bool = { _ in true }
    ) -> UniversalSearchHit? {
        hits.first { isMatching($0) && isAvailable($0.document) }
    }

    private func makeSection(
        _ id: SearchSectionID,
        results: UniversalSearchResultSnapshot,
        bestMatch: UniversalSearchComposition.BestMatch?,
        bestDocumentID: SearchEntityID?,
        lookups: [SearchLookup: SearchLookupState]
    ) -> UniversalSearchComposition.Section? {
        let ranked = results.documentsBySection[id] ?? []
        let matched = results.matchedDocuments[id]
        let ordered = if id == .chats {
            matched ?? ranked
        } else if addonSectionIDs.contains(id) {
            orderAddonItems(ranked: ranked, matched: matched ?? [])
        } else {
            ranked
        }
        let documents = Array(
            ordered.lazy.filter { $0.id != bestDocumentID && isAvailable($0) }.prefix(Self.maximumSectionResults)
        )

        let lookup: SearchLookup = switch id {
        case .wallets: .wallet
        case .tokens: .token
        default: .matches(id)
        }
        let isReserved = bestMatch == .loading(lookup)
        let lookupState = isReserved ? nil : lookups[lookup]
        guard !documents.isEmpty || lookupState != nil else { return nil }

        return .init(id: id, documents: documents, lookup: lookupState.map { _ in lookup }, lookupState: lookupState)
    }

    /// The featured items the query matches by relevance, then the rest the add-on's own search matched in its order,
    /// the featured ones first
    private func orderAddonItems(ranked: [SearchDocument], matched: [SearchDocument]) -> [SearchDocument] {
        let isFeatured = { (document: SearchDocument) in document.signals.traits.contains(.featured) }
        let matchedByText = ranked.filter(isFeatured)
        let shownIDs = Set(matchedByText.map(\.id))
        let rest = matched.filter { !shownIDs.contains($0.id) }
        return matchedByText + rest.filter(isFeatured) + rest.filter { !isFeatured($0) }
    }

    /// A held token with a market price that matches every word of the query as a word or better. One that only
    /// resembles the query, as USDC does `usdt`, is not one, and neither is an airdrop without a price.
    private static func isHeldWordMatch(_ hit: UniversalSearchHit) -> Bool {
        hit.document.signals.traits.isSuperset(of: [.held, .hasMarketData]) && hit.match.coversEveryWord
    }
}
