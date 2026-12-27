import Foundation

public enum SearchRankingOrder: Hashable, Sendable {
    /// The chain of a trusted stablecoin or a native coin precedes what the user holds
    case universal
    /// A list to pick a token from, where the user's own tokens precede the order of chains
    case tokenPicker
}

public struct UniversalSearchRankingPolicy: Hashable, Sendable {
    public let version: String
    public let matching: UniversalSearchMatchingPolicy
    public let order: SearchRankingOrder

    public init(
        version: String,
        matching: UniversalSearchMatchingPolicy = .default,
        order: SearchRankingOrder = .universal
    ) {
        self.version = version
        self.matching = matching
        self.order = order
    }

    public static let initial = Self(version: "6")
    public static let tokenPicker = Self(version: "6", order: .tokenPicker)
}

public enum SearchRelevanceBand: Int, Hashable, Sendable, Comparable {
    case weak
    case partial
    case term
    case phrase
    case exactName
    case exactIdentifier

    init(kind: SearchMatchKind, field: SearchFieldKind) {
        if kind == .exactIdentifier {
            self = .exactIdentifier
        } else if field == .keyword || field == .description {
            self = .weak
        } else {
            self = switch kind {
            case .exactIdentifier: .exactIdentifier
            case .exactPhrase: .exactName
            case .phrasePrefix: .phrase
            case .exactWord, .wordPrefix: .term
            case .substring, .fuzzy: .partial
            }
        }
    }

    public static func < (lhs: Self, rhs: Self) -> Bool {
        lhs.rawValue < rhs.rawValue
    }
}

public enum SearchTrustTier: Int, Hashable, Sendable, Comparable {
    case unknown
    case priced
    case curated

    public static func < (lhs: Self, rhs: Self) -> Bool {
        lhs.rawValue < rhs.rawValue
    }
}

public enum SearchResultPriority: Int, Hashable, Sendable, Comparable {
    case externalWallet
    case connectedApp
    case heldToken
    case trackedToken
    case collectible
    case collection
    case ownWallet
    case viewOnlyWallet
    case agentChat
    case action
    case setting
    case recentToken
    case popularToken
    case catalogueApp
    case site
    case webSearch
    case otherToken
    case heldFuturesMarket
    case futuresMarket
    /// Tokens without a market price that nothing else speaks for, such as unasked airdrops
    case heldUnpricedToken
    case unpricedToken
    case unranked

    public static func < (lhs: Self, rhs: Self) -> Bool {
        lhs.rawValue < rhs.rawValue
    }

    var isUnpricedToken: Bool { self == .heldUnpricedToken || self == .unpricedToken }

    init(_ document: SearchDocument, wasRecentlySelected: Bool) {
        let traits = document.signals.traits
        self = switch document.kind {
        case .wallet:
            if traits.contains(.external) { .externalWallet } else if traits.contains(.viewOnly) { .viewOnlyWallet } else { .ownWallet }
        case .application:
            traits.contains(.connected) ? .connectedApp : .catalogueApp
        case .token, .stock:
            if traits.contains(.held), !traits.isDisjoint(with: [.hasMarketData, .popular, .tracked]) {
                .heldToken
            } else if traits.contains(.tracked) {
                .trackedToken
            } else if wasRecentlySelected {
                .recentToken
            } else if traits.contains(.popular) {
                .popularToken
            } else if traits.contains(.hasMarketData) {
                .otherToken
            } else {
                traits.contains(.held) ? .heldUnpricedToken : .unpricedToken
            }
        case .collectible: .collectible
        case .collection: .collection
        case .agentChat: .agentChat
        case .walletAction: .action
        case .setting: .setting
        case .site: .site
        case .webSearchHistory: .webSearch
        case .futuresMarket: traits.contains(.held) ? .heldFuturesMarket : .futuresMarket
        case .addonItem, .agentAction: .unranked
        }
    }
}

public enum SearchOwnership: Int, Hashable, Sendable, Comparable {
    case held
    case tracked
    case other

    init(_ traits: SearchTraits) {
        self = traits.contains(.held) ? .held : traits.contains(.tracked) ? .tracked : .other
    }

    public static func < (lhs: Self, rhs: Self) -> Bool {
        lhs.rawValue < rhs.rawValue
    }
}

/// The criteria that order results, compared from the first to the last. The identifier of the result settles a tie.
public struct SearchRankKey: Hashable, Sendable {
    public let relevanceBand: SearchRelevanceBand
    public let wordMatchCount: Int
    public let matchedTermCount: Int
    public let stablecoinPosition: Int?
    public let nativePosition: Int?
    public let matchKind: SearchMatchKind
    public let isFromOrigin: Bool
    public let priority: SearchResultPriority
    public let ownership: SearchOwnership
    public let selectionCount: Int
    public let lastSelectedAt: Date?
    public let baseCurrencyValue: Double
    public let trustTier: SearchTrustTier
    public let fieldPriority: Int

    /// Whether the key ranks above the other one, or nil when every criterion ties
    func outranks(_ other: Self, in order: SearchRankingOrder) -> Bool? {
        if relevanceBand != other.relevanceBand { return relevanceBand > other.relevanceBand }
        if wordMatchCount != other.wordMatchCount { return wordMatchCount > other.wordMatchCount }
        if matchedTermCount != other.matchedTermCount { return matchedTermCount > other.matchedTermCount }
        switch order {
        case .universal:
            if let result = outranksByChain(other) { return result }
        case .tokenPicker:
            if isStablecoin != other.isStablecoin { return isStablecoin }
            if isNative != other.isNative { return isNative }
        }

        if matchKind != other.matchKind { return matchKind > other.matchKind }
        if isFromOrigin != other.isFromOrigin { return isFromOrigin }
        switch order {
        case .universal:
            if priority != other.priority { return priority < other.priority }
        case .tokenPicker:
            if ownership != other.ownership { return ownership < other.ownership }
        }

        if selectionCount != other.selectionCount { return selectionCount > other.selectionCount }
        if lastSelectedAt != other.lastSelectedAt {
            return (lastSelectedAt ?? .distantPast) > (other.lastSelectedAt ?? .distantPast)
        }

        if baseCurrencyValue != other.baseCurrencyValue { return baseCurrencyValue > other.baseCurrencyValue }
        if order == .tokenPicker, let result = outranksByChain(other) { return result }
        if trustTier != other.trustTier { return trustTier > other.trustTier }
        if fieldPriority != other.fieldPriority { return fieldPriority > other.fieldPriority }

        return nil
    }

    private var isStablecoin: Bool { stablecoinPosition != nil }
    private var isNative: Bool { nativePosition != nil }

    private func outranksByChain(_ other: Self) -> Bool? {
        if stablecoinPosition != other.stablecoinPosition {
            return (stablecoinPosition ?? .max) < (other.stablecoinPosition ?? .max)
        }
        if nativePosition != other.nativePosition {
            return (nativePosition ?? .max) < (other.nativePosition ?? .max)
        }

        return nil
    }
}

public struct UniversalSearchHit: Hashable, Sendable, Identifiable {
    public var id: SearchEntityID { document.id }

    public let document: SearchDocument
    public let match: SearchMatch
    public let rank: SearchRankKey

    public init(
        document: SearchDocument,
        match: SearchMatch,
        rank: SearchRankKey
    ) {
        self.document = document
        self.match = match
        self.rank = rank
    }

    func outranks(_ other: Self, in order: SearchRankingOrder) -> Bool {
        rank.outranks(other.rank, in: order) ?? (id < other.id)
    }
}

public struct UniversalSearchEngine: Sendable {
    public let policy: UniversalSearchRankingPolicy
    private let matcher: UniversalSearchMatcher

    public init(policy: UniversalSearchRankingPolicy = .initial) {
        self.policy = policy
        self.matcher = UniversalSearchMatcher(policy: policy.matching)
    }

    public func search(
        _ query: UniversalSearchQuery,
        in documents: [SearchDocument],
        origin: SearchSectionID? = nil,
        selections: [SearchEntityID: SearchInteractionSignal] = [:],
        now: Date = Date()
    ) -> [UniversalSearchHit] {
        search(query, in: UniversalSearchIndex(documents: documents), origin: origin, selections: selections, now: now)
    }

    /// `origin` is the section of the screen the search opened from, whose results win a tie of relevance
    public func search(
        _ query: UniversalSearchQuery,
        in index: UniversalSearchIndex,
        origin: SearchSectionID? = nil,
        selections: [SearchEntityID: SearchInteractionSignal] = [:],
        now: Date = Date()
    ) -> [UniversalSearchHit] {
        guard !query.isEmpty else { return [] }

        var bestHitByID: [SearchEntityID: UniversalSearchHit] = [:]
        for entry in index.candidateEntries(for: query, matcher: matcher) {
            guard !Task.isCancelled else { return [] }
            guard let match = matcher.match(entry, query: query) else { continue }

            let hit = makeHit(
                document: entry.document, match: match, origin: origin, selections: selections[entry.document.id], now: now
            )
            if bestHitByID[hit.id].map({ hit.outranks($0, in: policy.order) }) ?? true {
                bestHitByID[hit.id] = hit
            }
        }

        return bestHitByID.values.sorted { $0.outranks($1, in: policy.order) }
    }

    public func search(
        _ text: String,
        in documents: [SearchDocument],
        origin: SearchSectionID? = nil,
        selections: [SearchEntityID: SearchInteractionSignal] = [:],
        now: Date = Date()
    ) -> [UniversalSearchHit] {
        search(UniversalSearchQuery(text), in: documents, origin: origin, selections: selections, now: now)
    }

    public func search(
        _ text: String,
        in index: UniversalSearchIndex,
        selections: [SearchEntityID: SearchInteractionSignal] = [:],
        now: Date = Date()
    ) -> [UniversalSearchHit] {
        search(UniversalSearchQuery(text), in: index, selections: selections, now: now)
    }

    private func makeHit(
        document: SearchDocument,
        match: SearchMatch,
        origin: SearchSectionID?,
        selections: SearchInteractionSignal?,
        now: Date
    ) -> UniversalSearchHit {
        let signals = document.signals
        let selections = selections?.recentSelections(at: now) ?? (count: 0, latest: nil)
        let priority = SearchResultPriority(document, wasRecentlySelected: selections.count > 0)
        return UniversalSearchHit(
            document: document,
            match: match,
            rank: SearchRankKey(
                relevanceBand: match.relevanceBand,
                wordMatchCount: match.wordMatchCount,
                matchedTermCount: match.matchedTermCount,
                stablecoinPosition: match.fieldKind.isOwnName ? signals.stablecoinPosition : nil,
                nativePosition: signals.nativePosition,
                matchKind: match.kind,
                isFromOrigin: origin != nil && document.sectionID == origin && !priority.isUnpricedToken,
                priority: priority,
                ownership: SearchOwnership(signals.traits),
                selectionCount: selections.count,
                lastSelectedAt: selections.latest,
                baseCurrencyValue: finiteNonnegative(signals.baseCurrencyValue),
                trustTier: trustTier(for: document),
                fieldPriority: match.fieldKind.rankingPriority
            )
        )
    }

    private func trustTier(for document: SearchDocument) -> SearchTrustTier {
        guard document.kind == .token || document.kind == .stock else { return .unknown }

        let traits = document.signals.traits
        if traits.contains(.popular) { return .curated }
        return traits.contains(.hasMarketData) ? .priced : .unknown
    }

    private func finiteNonnegative(_ value: Double?) -> Double {
        guard let value, value.isFinite else { return 0 }
        return max(0, value)
    }
}
