import Foundation
import OSLog

private let log = Logger(subsystem: "io.mywallet.air", category: "UniversalSearchCoordinator")

public enum UniversalSearchRefreshDisposition: String, Hashable, Sendable {
    case applied
    case superseded
}

public struct UniversalSearchSourceFailure: Hashable, Sendable {
    public let sourceID: SearchSourceID
    public let description: String

    public init(sourceID: SearchSourceID, description: String) {
        self.sourceID = sourceID
        self.description = description
    }
}

public struct UniversalSearchRefreshResult: Hashable, Sendable {
    public let disposition: UniversalSearchRefreshDisposition
    public let corpusRevision: UInt64
    public let refreshedSourceIDs: [SearchSourceID]
    public let failures: [UniversalSearchSourceFailure]

    public init(
        disposition: UniversalSearchRefreshDisposition,
        corpusRevision: UInt64,
        refreshedSourceIDs: [SearchSourceID],
        failures: [UniversalSearchSourceFailure]
    ) {
        self.disposition = disposition
        self.corpusRevision = corpusRevision
        self.refreshedSourceIDs = refreshedSourceIDs
        self.failures = failures
    }
}

public struct UniversalSearchRefreshProgress: Hashable, Sendable {
    public let sourceID: SearchSourceID
    public let corpusRevision: UInt64
    public let sourceDocumentCount: Int
    public let corpusDocumentCount: Int
    public let sourceElapsedMilliseconds: Double
    public let indexElapsedMilliseconds: Double

    public init(
        sourceID: SearchSourceID,
        corpusRevision: UInt64,
        sourceDocumentCount: Int = 0,
        corpusDocumentCount: Int = 0,
        sourceElapsedMilliseconds: Double = 0,
        indexElapsedMilliseconds: Double = 0
    ) {
        self.sourceID = sourceID
        self.corpusRevision = corpusRevision
        self.sourceDocumentCount = sourceDocumentCount
        self.corpusDocumentCount = corpusDocumentCount
        self.sourceElapsedMilliseconds = sourceElapsedMilliseconds
        self.indexElapsedMilliseconds = indexElapsedMilliseconds
    }
}

public struct UniversalSearchResultSnapshot: Hashable, Sendable {
    public let query: UniversalSearchQuery
    public let hits: [UniversalSearchHit]
    /// One letter matches thousands of documents, so they are grouped here, off the main thread
    let documentsBySection: [SearchSectionID: [SearchDocument]]
    /// What the sources of remote results matched themselves, in their order
    public let matchedDocuments: [SearchSectionID: [SearchDocument]]
    public let corpusRevision: UInt64
    public let corpusDocumentCount: Int
    public let rankingPolicyVersion: String
    public let generatedAt: Date
    public let engineElapsedMilliseconds: Double

    public init(
        query: UniversalSearchQuery,
        hits: [UniversalSearchHit],
        matchedDocuments: [SearchSectionID: [SearchDocument]] = [:],
        corpusRevision: UInt64,
        corpusDocumentCount: Int = 0,
        rankingPolicyVersion: String,
        generatedAt: Date,
        engineElapsedMilliseconds: Double = 0
    ) {
        self.query = query
        self.hits = hits
        self.documentsBySection = UniversalSearchComposer.groupDocuments(hits)
        self.matchedDocuments = matchedDocuments
        self.corpusRevision = corpusRevision
        self.corpusDocumentCount = corpusDocumentCount
        self.rankingPolicyVersion = rankingPolicyVersion
        self.generatedAt = generatedAt
        self.engineElapsedMilliseconds = engineElapsedMilliseconds
    }

    public func filter(_ isIncluded: (SearchDocument) -> Bool) -> Self {
        Self(
            query: query, hits: hits.filter { isIncluded($0.document) }, matchedDocuments: matchedDocuments,
            corpusRevision: corpusRevision, corpusDocumentCount: corpusDocumentCount,
            rankingPolicyVersion: rankingPolicyVersion, generatedAt: generatedAt,
            engineElapsedMilliseconds: engineElapsedMilliseconds
        )
    }
}

/// Owns source refreshes and publishes immutable, revisioned search results.
///
/// Sources refresh concurrently, and a successful source replaces its complete previous snapshot
/// while a failed source keeps its last usable one. Snapshots are cached per scope — the slice of
/// the context each source declares it depends on — so a context change never discards data: the
/// corpus a context sees is assembled from the slots matching that context, account-scoped data
/// from other accounts is simply never assembled into it, and returning to a recently used
/// context reuses its cached snapshots and index.
public actor UniversalSearchCoordinator {
    private struct Lists {
        var recent: [SearchSectionID: [SearchDocument]] = [:]
        var trending: [SearchSectionID: [SearchDocument]] = [:]
        var matched: [SearchSectionID: [SearchDocument]] = [:]
    }

    private struct SlotKey: Hashable {
        let sourceID: SearchSourceID
        let scopeKey: String
    }

    private struct IndexCacheEntry {
        var index: UniversalSearchIndex
        var lists: Lists
        /// The slot stamps the index was assembled from; unchanged stamps mean the corpus this
        /// context sees is byte-identical, so the cached index is served without any assembly
        var fingerprint: [SlotKey: UInt64]
        var indexedAt: Date
        var validThrough: Date?
        var lastUsedAt: Date
    }

    private let sources: [any UniversalSearchSource]
    private let engine: UniversalSearchEngine
    private let indexStore: (any UniversalSearchIndexStore)?
    private let persistedSourceIDs: Set<SearchSourceID>
    private let scopingBySourceID: [SearchSourceID: UniversalSearchSourceScoping]

    /// Sources whose snapshots depend on the current account — the only ones an account switch
    /// can invalidate
    public nonisolated let accountScopedSourceIDs: Set<SearchSourceID>

    private var context: UniversalSearchContext?
    private var snapshotsBySlot: [SlotKey: UniversalSearchSourceSnapshot] = [:]
    private var stampsBySlot: [SlotKey: UInt64] = [:]
    private var slotStampCounter: UInt64 = 0
    private var hydratedScopeKeys: Set<String> = []
    private var indexCache: [UniversalSearchContext: IndexCacheEntry] = [:]
    private var corpusRevision: UInt64 = 0
    private var refreshGeneration: UInt64 = 0

    private static let maxCachedIndexes = 4
    /// Snapshots a source may keep cached for scopes beyond the one currently in use
    private static let maxScopesPerSource = 4

    public init(
        sources: [any UniversalSearchSource],
        engine: UniversalSearchEngine = .init(),
        indexStore: (any UniversalSearchIndexStore)? = nil,
        persistedSourceIDs: Set<SearchSourceID>? = nil
    ) {
        self.sources = sources
        self.engine = engine
        self.indexStore = indexStore
        self.persistedSourceIDs = if indexStore == nil {
            []
        } else {
            persistedSourceIDs ?? Set(sources.map(\.sourceID))
        }
        self.scopingBySourceID = Dictionary(
            sources.map { ($0.sourceID, $0.scoping) },
            uniquingKeysWith: { first, _ in first }
        )
        self.accountScopedSourceIDs = Set(
            sources.filter { $0.scoping == .account }.map(\.sourceID)
        )
    }

    public func refresh(
        context newContext: UniversalSearchContext,
        sourceIDs requestedSourceIDs: Set<SearchSourceID>? = nil,
        onUpdate: (@Sendable (UniversalSearchRefreshProgress) async -> Void)? = nil
    ) async throws -> UniversalSearchRefreshResult {
        refreshGeneration &+= 1
        let generation = refreshGeneration

        let contextChanged = context != newContext
        context = newContext
        if contextChanged {
            let missingScopeKeys = activeScopeKeys(for: newContext).subtracting(hydratedScopeKeys)
            if let indexStore, !missingScopeKeys.isEmpty {
                hydratedScopeKeys.formUnion(missingScopeKeys)
                let hydrationStartedAt = CFAbsoluteTimeGetCurrent()
                do {
                    let snapshots = try await indexStore.snapshots(forScopeKeys: missingScopeKeys)
                        .filter { persistedSourceIDs.contains($0.sourceID) }
                    guard generation == refreshGeneration, context == newContext else {
                        return UniversalSearchRefreshResult(
                            disposition: .superseded,
                            corpusRevision: corpusRevision,
                            refreshedSourceIDs: [],
                            failures: []
                        )
                    }
                    var hydratedSnapshots: [UniversalSearchSourceSnapshot] = []
                    for snapshot in snapshots {
                        let key = slotKey(sourceID: snapshot.sourceID, context: newContext)
                        // In-memory slots (possibly filled while in another context sharing this
                        // scope) are fresher than their persisted rows
                        if snapshotsBySlot[key] == nil {
                            setSlot(key: key, snapshot: snapshot)
                            hydratedSnapshots.append(snapshot)
                        }
                    }

                    if !hydratedSnapshots.isEmpty {
                        let corpusDocumentCount = activeDocumentCount(for: newContext)
                        let hydrationElapsed = Self.elapsedMilliseconds(since: hydrationStartedAt)
                        for snapshot in hydratedSnapshots {
                            await onUpdate?(UniversalSearchRefreshProgress(
                                sourceID: snapshot.sourceID,
                                corpusRevision: corpusRevision,
                                sourceDocumentCount: snapshot.documents.count,
                                corpusDocumentCount: corpusDocumentCount,
                                sourceElapsedMilliseconds: hydrationElapsed
                            ))
                        }
                    }
                } catch {
                    log.error("reading the saved index failed error=\(String(describing: error), privacy: .public)")
                }
            }
        }

        let sourcesToRefresh = if let requestedSourceIDs {
            sources.filter { requestedSourceIDs.contains($0.sourceID) }
        } else {
            sources
        }

        var refreshedSourceIDs: [SearchSourceID] = []
        var failures: [UniversalSearchSourceFailure] = []
        let wasSuperseded = try await withThrowingTaskGroup(
            of: SourceRefreshOutcome.self,
            returning: Bool.self
        ) { group in
            for source in sourcesToRefresh {
                group.addTask {
                    let startedAt = CFAbsoluteTimeGetCurrent()
                    do {
                        let snapshot = try await source.snapshot(for: newContext)
                        try Task.checkCancellation()
                        guard snapshot.sourceID == source.sourceID else {
                            return .failure(.init(
                                sourceID: source.sourceID,
                                description: "Source returned snapshot for \(snapshot.sourceID)"
                            ))
                        }
                        return .success(
                            snapshot,
                            elapsedMilliseconds: Self.elapsedMilliseconds(since: startedAt)
                        )
                    } catch is CancellationError {
                        return .cancelled(source.sourceID)
                    } catch {
                        return .failure(.init(
                            sourceID: source.sourceID,
                            description: String(describing: error)
                        ))
                    }
                }
            }

            for try await outcome in group {
                try Task.checkCancellation()
                guard generation == refreshGeneration, context == newContext else {
                    group.cancelAll()
                    return true
                }

                switch outcome {
                case .success(let snapshot, let elapsedMilliseconds):
                    let previous = storeSnapshot(snapshot, context: newContext)
                    if !Self.persistableContentEquals(previous, snapshot) {
                        await persistReplacementIfNeeded(snapshot, context: newContext)
                    }
                    guard generation == refreshGeneration, context == newContext else {
                        group.cancelAll()
                        return true
                    }
                    refreshedSourceIDs.append(snapshot.sourceID)
                    await onUpdate?(UniversalSearchRefreshProgress(
                        sourceID: snapshot.sourceID,
                        corpusRevision: corpusRevision,
                        sourceDocumentCount: snapshot.documents.count,
                        corpusDocumentCount: activeDocumentCount(for: newContext),
                        sourceElapsedMilliseconds: elapsedMilliseconds
                    ))
                case .failure(let failure):
                    failures.append(failure)
                case .cancelled:
                    throw CancellationError()
                }
            }
            return false
        }

        try Task.checkCancellation()

        guard !wasSuperseded,
              generation == refreshGeneration,
              context == newContext else {
            return UniversalSearchRefreshResult(
                disposition: .superseded,
                corpusRevision: corpusRevision,
                refreshedSourceIDs: [],
                failures: []
            )
        }

        // One index build per refresh pass keeps the first search after it instant
        _ = cachedIndex(for: newContext, at: Date())

        return UniversalSearchRefreshResult(
            disposition: .applied,
            corpusRevision: corpusRevision,
            refreshedSourceIDs: refreshedSourceIDs.sorted(),
            failures: failures.sorted { $0.sourceID < $1.sourceID }
        )
    }

    /// `origin` is the section of the screen the search opened from. `selections` are what the user had opened from search
    /// by `queriedAt`, when the query was typed.
    public func search(
        _ query: UniversalSearchQuery,
        origin: SearchSectionID? = nil,
        selections: [SearchEntityID: SearchInteractionSignal] = [:],
        queriedAt: Date = Date(),
        now: Date = Date()
    ) -> UniversalSearchResultSnapshot {
        let cached = Task.isCancelled ? nil : context.map { cachedIndex(for: $0, at: now) }
        let engineStartedAt = CFAbsoluteTimeGetCurrent()
        let hits = cached.map { engine.search(query, in: $0.index, origin: origin, selections: selections, now: queriedAt) } ?? []
        return UniversalSearchResultSnapshot(
            query: query,
            hits: hits,
            matchedDocuments: cached?.lists.matched ?? [:],
            corpusRevision: corpusRevision,
            corpusDocumentCount: cached?.index.documents.count ?? 0,
            rankingPolicyVersion: engine.policy.version,
            generatedAt: now,
            engineElapsedMilliseconds: Self.elapsedMilliseconds(since: engineStartedAt)
        )
    }

    public func browse(now: Date = Date()) -> UniversalSearchBrowseSnapshot {
        let lists = context.map { cachedIndex(for: $0, at: now).lists } ?? Lists()
        return UniversalSearchBrowseSnapshot(recentDocuments: lists.recent, trendingDocuments: lists.trending)
    }

    public func replace(_ snapshot: UniversalSearchSourceSnapshot) async {
        guard let context else { return }
        let previous = storeSnapshot(snapshot, context: context)
        if !Self.persistableContentEquals(previous, snapshot) {
            await persistReplacementIfNeeded(snapshot, context: context)
        }
    }

    @discardableResult
    public func replace(
        _ snapshot: UniversalSearchSourceSnapshot,
        ifContext expectedContext: UniversalSearchContext
    ) async -> Bool {
        guard context == expectedContext else { return false }
        await replace(snapshot)
        return true
    }

    public func remove(sourceID: SearchSourceID) async {
        guard let context else { return }
        let key = slotKey(sourceID: sourceID, context: context)
        guard snapshotsBySlot[key] != nil else { return }
        clearSlot(key: key)
        corpusRevision &+= 1
        await persistRemovalIfNeeded(sourceID: sourceID, context: context)
    }

    public func remove(sourceID: SearchSourceID, ifRevision revision: String?) async {
        guard let context,
              snapshotsBySlot[slotKey(sourceID: sourceID, context: context)]?.revision == revision
        else { return }
        await remove(sourceID: sourceID)
    }

    /// Drops an entity from every cached snapshot of every scope, query snapshots included, e.g. after the entity is
    /// deleted. Returns whether any snapshot contained it.
    @discardableResult
    public func removeDocument(id: SearchEntityID) async -> Bool {
        var replacements: [(scopeKey: String, snapshot: UniversalSearchSourceSnapshot)] = []
        for (key, snapshot) in snapshotsBySlot where snapshot.documents.contains(where: { $0.id == id }) {
            let replacement = UniversalSearchSourceSnapshot(
                sourceID: snapshot.sourceID,
                authority: snapshot.authority,
                revision: snapshot.revision,
                generatedAt: snapshot.generatedAt,
                expiresAt: snapshot.expiresAt,
                staleUntil: snapshot.staleUntil,
                documents: snapshot.documents.filter { $0.id != id },
                signalContributions: snapshot.signalContributions,
                lists: snapshot.lists
            )
            setSlot(key: key, snapshot: replacement)
            replacements.append((scopeKey: key.scopeKey, snapshot: replacement))
        }
        guard !replacements.isEmpty else { return false }
        for replacement in replacements {
            await persistReplacementIfNeeded(replacement.snapshot, scopeKey: replacement.scopeKey)
        }
        return true
    }

    /// Drops cached snapshots scoped to the account, e.g. after the account is deleted
    public func removeAccountScopedSlots(scopeID: String) {
        removeSlots(where: { $0.hasSuffix("|scope=\(scopeID)") })
        indexCache = indexCache.filter { $0.key.scopeID != scopeID }
        hydratedScopeKeys = hydratedScopeKeys.filter { !$0.hasSuffix("|scope=\(scopeID)") }
    }

    public func removeAllAccountScopedSlots() {
        removeSlots(where: { $0.contains("|scope=") })
        indexCache.removeAll()
        hydratedScopeKeys = hydratedScopeKeys.filter { !$0.contains("|scope=") }
    }

    public func currentContext() -> UniversalSearchContext? {
        context
    }

    // MARK: - Scoped snapshot slots

    private func scopeKey(sourceID: SearchSourceID, context: UniversalSearchContext) -> String {
        (scopingBySourceID[sourceID] ?? .account).scopeKey(for: context)
    }

    private func slotKey(sourceID: SearchSourceID, context: UniversalSearchContext) -> SlotKey {
        SlotKey(sourceID: sourceID, scopeKey: scopeKey(sourceID: sourceID, context: context))
    }

    @discardableResult
    private func storeSnapshot(
        _ snapshot: UniversalSearchSourceSnapshot,
        context: UniversalSearchContext
    ) -> UniversalSearchSourceSnapshot? {
        let key = slotKey(sourceID: snapshot.sourceID, context: context)
        let previous = snapshotsBySlot[key]
        setSlot(key: key, snapshot: snapshot)
        evictExcessScopes(sourceID: snapshot.sourceID, keeping: key.scopeKey)
        return previous
    }

    private func setSlot(key: SlotKey, snapshot: UniversalSearchSourceSnapshot) {
        let previous = snapshotsBySlot[key]
        snapshotsBySlot[key] = snapshot
        // A refresh that produced identical content must not invalidate index fingerprints
        if !Self.strictContentEquals(previous, snapshot) {
            slotStampCounter &+= 1
            stampsBySlot[key] = slotStampCounter
            corpusRevision &+= 1
        }
    }

    /// Whether two snapshots are identical in everything the corpus can observe — only
    /// `generatedAt` may differ
    private static func strictContentEquals(
        _ previous: UniversalSearchSourceSnapshot?,
        _ snapshot: UniversalSearchSourceSnapshot
    ) -> Bool {
        guard let previous else { return false }
        return previous.documents == snapshot.documents
            && previous.signalContributions == snapshot.signalContributions
            && previous.lists == snapshot.lists
            && previous.authority == snapshot.authority
            && previous.revision == snapshot.revision
            && previous.expiresAt == snapshot.expiresAt
            && previous.staleUntil == snapshot.staleUntil
    }

    private func clearSlot(key: SlotKey) {
        snapshotsBySlot[key] = nil
        stampsBySlot[key] = nil
    }

    /// Whether a persisted snapshot may stay as it is. Volatile signal values, such as balances, change constantly and
    /// must not force a persistence rewrite
    private static func persistableContentEquals(
        _ previous: UniversalSearchSourceSnapshot?,
        _ snapshot: UniversalSearchSourceSnapshot
    ) -> Bool {
        guard let previous else { return false }
        return previous.authority == snapshot.authority
            && previous.revision == snapshot.revision
            && previous.expiresAt == snapshot.expiresAt
            && previous.staleUntil == snapshot.staleUntil
            && previous.documents.count == snapshot.documents.count
            && previous.signalContributions == snapshot.signalContributions
            && previous.lists == snapshot.lists
            && zip(previous.documents, snapshot.documents).allSatisfy { lhs, rhs in
                lhs.id == rhs.id
                    && lhs.kind == rhs.kind
                    && lhs.fields == rhs.fields
                    && lhs.attributes == rhs.attributes
                    && lhs.signals.traits == rhs.signals.traits
            }
    }

    private func activeScopeKeys(for context: UniversalSearchContext) -> Set<String> {
        Set(
            [UniversalSearchSourceScoping.global, .network, .account]
                .map { $0.scopeKey(for: context) }
        )
    }

    private func evictExcessScopes(sourceID: SearchSourceID, keeping scopeKey: String) {
        let keys = snapshotsBySlot.keys.filter { $0.sourceID == sourceID }
        let excess = keys.count - Self.maxScopesPerSource
        guard excess > 0 else { return }
        let evictable = keys
            .filter { $0.scopeKey != scopeKey }
            .sorted {
                (snapshotsBySlot[$0]?.generatedAt ?? .distantPast)
                    < (snapshotsBySlot[$1]?.generatedAt ?? .distantPast)
            }
            .prefix(excess)
        for key in evictable {
            clearSlot(key: key)
        }
    }

    private func removeSlots(where scopeKeyMatches: (String) -> Bool) {
        let keys = snapshotsBySlot.keys.filter { scopeKeyMatches($0.scopeKey) }
        guard !keys.isEmpty else { return }
        for key in keys {
            clearSlot(key: key)
        }
        corpusRevision &+= 1
    }

    private func activeSnapshots(for context: UniversalSearchContext) -> [UniversalSearchSourceSnapshot] {
        let sourceIDs = Set(snapshotsBySlot.keys.map(\.sourceID))
        return sourceIDs.compactMap { sourceID in
            snapshotsBySlot[slotKey(sourceID: sourceID, context: context)]
        }
    }

    private func activeCorpus(for context: UniversalSearchContext) -> UniversalSearchCorpus {
        UniversalSearchCorpus(snapshots: activeSnapshots(for: context))
    }

    private func activeDocumentCount(for context: UniversalSearchContext) -> Int {
        activeSnapshots(for: context).reduce(0) { $0 + $1.documents.count }
    }

    // MARK: - Per-context index cache

    private func cachedIndex(for context: UniversalSearchContext, at date: Date) -> IndexCacheEntry {
        let fingerprint = activeFingerprint(for: context)
        if var entry = indexCache[context],
           entry.fingerprint == fingerprint,
           date >= entry.indexedAt,
           entry.validThrough.map({ date <= $0 }) ?? true {
            entry.lastUsedAt = date
            indexCache[context] = entry
            return entry
        }

        let corpus = activeCorpus(for: context)
        let documents = corpus.documents(at: date)
        let index: UniversalSearchIndex
        if let previous = indexCache[context], previous.index.documents == documents {
            index = previous.index
        } else {
            // Reuse normalization from this context's previous index, or from the most recently
            // used one — across accounts most documents share identical searchable fields
            let donor = indexCache[context]?.index
                ?? indexCache.values.max(by: { $0.lastUsedAt < $1.lastUsedAt })?.index
            index = UniversalSearchIndex(documents: documents, reusing: donor)
        }
        func listedDocuments(_ purpose: SearchEntityList.Purpose) -> [SearchSectionID: [SearchDocument]] {
            corpus.listedEntityIDs(purpose, at: date).mapValues { $0.compactMap(index.document(id:)) }
        }

        let entry = IndexCacheEntry(
            index: index,
            lists: Lists(
                recent: listedDocuments(.recent),
                trending: listedDocuments(.trending),
                matched: listedDocuments(.matched)
            ),
            fingerprint: fingerprint,
            indexedAt: date,
            validThrough: corpus.nextUsabilityBoundary(after: date),
            lastUsedAt: date
        )
        indexCache[context] = entry
        evictIndexCacheIfNeeded(keeping: context)
        return entry
    }

    private func activeFingerprint(for context: UniversalSearchContext) -> [SlotKey: UInt64] {
        var fingerprint: [SlotKey: UInt64] = [:]
        for sourceID in Set(snapshotsBySlot.keys.map(\.sourceID)) {
            let key = slotKey(sourceID: sourceID, context: context)
            if let stamp = stampsBySlot[key] {
                fingerprint[key] = stamp
            }
        }
        return fingerprint
    }

    private func evictIndexCacheIfNeeded(keeping context: UniversalSearchContext) {
        let excess = indexCache.count - Self.maxCachedIndexes
        guard excess > 0 else { return }
        let evictable = indexCache
            .filter { $0.key != context }
            .sorted { $0.value.lastUsedAt < $1.value.lastUsedAt }
            .prefix(excess)
        for (key, _) in evictable {
            indexCache[key] = nil
        }
    }

    // MARK: - Persistence

    private func persistReplacementIfNeeded(
        _ snapshot: UniversalSearchSourceSnapshot,
        context: UniversalSearchContext
    ) async {
        await persistReplacementIfNeeded(snapshot, scopeKey: scopeKey(sourceID: snapshot.sourceID, context: context))
    }

    private func persistReplacementIfNeeded(_ snapshot: UniversalSearchSourceSnapshot, scopeKey: String) async {
        guard persistedSourceIDs.contains(snapshot.sourceID), let indexStore else { return }
        do {
            try await indexStore.replace(snapshot, scopeKey: scopeKey)
        } catch {
            log.error("saving the index failed error=\(String(describing: error), privacy: .public)")
        }
    }

    private func persistRemovalIfNeeded(
        sourceID: SearchSourceID,
        context: UniversalSearchContext
    ) async {
        guard persistedSourceIDs.contains(sourceID), let indexStore else { return }
        do {
            try await indexStore.removeSnapshot(
                sourceID: sourceID,
                scopeKey: scopeKey(sourceID: sourceID, context: context)
            )
        } catch {
            log.error("removing from the saved index failed error=\(String(describing: error), privacy: .public)")
        }
    }

    private static func elapsedMilliseconds(since startedAt: CFAbsoluteTime) -> Double {
        (CFAbsoluteTimeGetCurrent() - startedAt) * 1_000
    }
}

private enum SourceRefreshOutcome: Sendable, Comparable {
    case success(UniversalSearchSourceSnapshot, elapsedMilliseconds: Double)
    case failure(UniversalSearchSourceFailure)
    case cancelled(SearchSourceID)

    private var sourceID: SearchSourceID {
        switch self {
        case .success(let snapshot, _): snapshot.sourceID
        case .failure(let failure): failure.sourceID
        case .cancelled(let sourceID): sourceID
        }
    }

    static func < (lhs: Self, rhs: Self) -> Bool {
        lhs.sourceID < rhs.sourceID
    }
}
