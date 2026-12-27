import Foundation

public struct UniversalSearchContext: Codable, Hashable, Sendable {
    public let scopeID: String?
    public let network: String?
    public let localeIdentifier: String

    public init(
        scopeID: String?,
        network: String?,
        localeIdentifier: String
    ) {
        self.scopeID = scopeID
        self.network = network
        self.localeIdentifier = localeIdentifier
    }
}

public struct SearchSignalContribution: Codable, Hashable, Sendable {
    public let entityID: SearchEntityID
    public let signals: SearchSignals

    public init(entityID: SearchEntityID, signals: SearchSignals) {
        self.entityID = entityID
        self.signals = signals
    }
}

/// Results a source gives in its own order. The documents may come from other sources.
public struct SearchEntityList: Codable, Hashable, Sendable {
    public enum Purpose: String, Codable, Hashable, Sendable {
        case recent
        case trending
        /// Matched by the source itself, so their texts need not match the query
        case matched
    }

    public let purpose: Purpose
    public let sectionID: SearchSectionID
    public let entityIDs: [SearchEntityID]

    public init(_ purpose: Purpose, in sectionID: SearchSectionID, _ entityIDs: [SearchEntityID]) {
        self.purpose = purpose
        self.sectionID = sectionID
        self.entityIDs = entityIDs
    }
}

/// A provider's complete current contribution, not a delta.
///
/// A source may contribute authoritative documents, signals for documents owned
/// by another source, or both. Replacing snapshots makes removal and feed expiry
/// deterministic and avoids signals lingering after a refresh.
public struct UniversalSearchSourceSnapshot: Codable, Hashable, Sendable {
    public let sourceID: SearchSourceID
    public let authority: Int
    public let revision: String?
    public let generatedAt: Date
    public let expiresAt: Date?
    public let staleUntil: Date?
    public let documents: [SearchDocument]
    public let signalContributions: [SearchSignalContribution]
    public let lists: [SearchEntityList]

    public init(
        sourceID: SearchSourceID,
        authority: Int = 0,
        revision: String? = nil,
        generatedAt: Date,
        expiresAt: Date? = nil,
        staleUntil: Date? = nil,
        documents: [SearchDocument] = [],
        signalContributions: [SearchSignalContribution] = [],
        lists: [SearchEntityList] = []
    ) {
        self.sourceID = sourceID
        self.authority = authority
        self.revision = revision
        self.generatedAt = generatedAt
        self.expiresAt = expiresAt
        self.staleUntil = staleUntil
        self.documents = documents
        self.signalContributions = signalContributions
        self.lists = lists
    }

    public func isUsable(at date: Date) -> Bool {
        guard let expiresAt, date > expiresAt else { return true }
        return staleUntil.map { date <= $0 } ?? false
    }
}

/// The context fields a source's snapshot depends on.
///
/// A snapshot stays valid while those fields are unchanged, so an account switch keeps every
/// snapshot that the new account shares instead of discarding it.
public enum UniversalSearchSourceScoping: Hashable, Sendable {
    /// Depends only on the locale
    case global
    /// Depends on the network and locale
    case network
    /// Depends on the account, network, and locale
    case account

    public func scopeKey(for context: UniversalSearchContext) -> String {
        switch self {
        case .global:
            "locale=\(context.localeIdentifier)"
        case .network:
            "locale=\(context.localeIdentifier)|network=\(context.network ?? "")"
        case .account:
            "locale=\(context.localeIdentifier)|network=\(context.network ?? "")|scope=\(context.scopeID ?? "")"
        }
    }
}

public protocol UniversalSearchSource: Sendable {
    var sourceID: SearchSourceID { get }
    var scoping: UniversalSearchSourceScoping { get }

    func snapshot(for context: UniversalSearchContext) async throws -> UniversalSearchSourceSnapshot
}

extension UniversalSearchSource {
    public var scoping: UniversalSearchSourceScoping { .account }
}

/// Replaces complete source snapshots and produces one deduplicated search corpus.
///
/// Documents with the same identifier become one, found by the fields of each. The highest-authority source owns the
/// display and routing data. Signals from every live source are merged independently.
public struct UniversalSearchCorpus: Sendable {
    public private(set) var snapshots: [SearchSourceID: UniversalSearchSourceSnapshot]

    public init(snapshots: [UniversalSearchSourceSnapshot] = []) {
        self.snapshots = Dictionary(
            snapshots.map { ($0.sourceID, $0) },
            uniquingKeysWith: { _, latest in latest }
        )
    }

    public mutating func replace(_ snapshot: UniversalSearchSourceSnapshot) {
        snapshots[snapshot.sourceID] = snapshot
    }

    public mutating func remove(sourceID: SearchSourceID) {
        snapshots[sourceID] = nil
    }

    public func documents(at date: Date = Date()) -> [SearchDocument] {
        let usableSnapshots = snapshots.values
            .filter { $0.isUsable(at: date) }
            .sorted(by: snapshotPrecedes)

        var documentsByID: [SearchEntityID: SearchDocument] = [:]
        var signalCandidates: [SearchEntityID: [SignalCandidate]] = [:]

        for snapshot in usableSnapshots {
            for document in snapshot.documents {
                if documentsByID[document.id] == nil {
                    documentsByID[document.id] = document
                } else {
                    documentsByID[document.id]?.merge(document)
                }
                signalCandidates[document.id, default: []].append(
                    SignalCandidate(
                        authority: snapshot.authority,
                        sourceID: snapshot.sourceID,
                        precedenceWithinSource: 1,
                        signals: document.signals
                    )
                )
            }
            for contribution in snapshot.signalContributions {
                signalCandidates[contribution.entityID, default: []].append(
                    SignalCandidate(
                        authority: snapshot.authority,
                        sourceID: snapshot.sourceID,
                        precedenceWithinSource: 0,
                        signals: contribution.signals
                    )
                )
            }
        }

        return documentsByID.values.map { document in
            var document = document
            document.signals = mergedSignals(signalCandidates[document.id] ?? [])
            return document
        }.sorted { $0.id < $1.id }
    }

    func listedEntityIDs(_ purpose: SearchEntityList.Purpose, at date: Date) -> [SearchSectionID: [SearchEntityID]] {
        let lists = snapshots.values
            .filter { $0.isUsable(at: date) }
            .sorted(by: snapshotPrecedes)
            .flatMap(\.lists)
            .filter { $0.purpose == purpose }
        return Dictionary(grouping: lists, by: \.sectionID).mapValues { lists in
            var seen = Set<SearchEntityID>()
            return lists.flatMap(\.entityIDs).filter { seen.insert($0).inserted }
        }
    }

    /// The corpus projection stays stable through this instant. Snapshots are
    /// still usable at their expiration boundary, so callers should rebuild
    /// only after the returned date has passed.
    public func nextUsabilityBoundary(after date: Date) -> Date? {
        snapshots.values.compactMap { snapshot in
            guard let expiresAt = snapshot.expiresAt else { return nil }
            let boundary = max(expiresAt, snapshot.staleUntil ?? expiresAt)
            return boundary >= date ? boundary : nil
        }.min()
    }

    private func snapshotPrecedes(
        _ lhs: UniversalSearchSourceSnapshot,
        _ rhs: UniversalSearchSourceSnapshot
    ) -> Bool {
        if lhs.authority != rhs.authority {
            return lhs.authority > rhs.authority
        }
        return lhs.sourceID < rhs.sourceID
    }

    private func mergedSignals(_ candidates: [SignalCandidate]) -> SearchSignals {
        let ordered = candidates.sorted()
        var result = SearchSignals()
        for candidate in ordered {
            let signals = candidate.signals
            result.traits.formUnion(signals.traits)
            result.baseCurrencyValue = result.baseCurrencyValue ?? signals.baseCurrencyValue
            result.stablecoinPosition = result.stablecoinPosition ?? signals.stablecoinPosition
            result.nativePosition = result.nativePosition ?? signals.nativePosition
            result.sourcePosition = result.sourcePosition ?? signals.sourcePosition
        }
        return result
    }
}

private extension SearchDocument {
    mutating func merge(_ other: SearchDocument) {
        addTexts(of: other)
        attributes += other.attributes.filter { attributeValue(for: $0.key) == nil }
    }
}

private struct SignalCandidate: Comparable {
    let authority: Int
    let sourceID: SearchSourceID
    let precedenceWithinSource: Int
    let signals: SearchSignals

    static func < (lhs: Self, rhs: Self) -> Bool {
        if lhs.authority != rhs.authority {
            return lhs.authority > rhs.authority
        }
        if lhs.sourceID != rhs.sourceID {
            return lhs.sourceID < rhs.sourceID
        }
        return lhs.precedenceWithinSource < rhs.precedenceWithinSource
    }
}
