import Foundation
import UIAgent
import UIInAppBrowser
import UniversalSearchCore
import UniversalSearchPersistence
import UniversalSearchWalletCore
import WalletContext
import WalletCore

enum UniversalSearchFeatureAttributeKey {
    static let agentThread = SearchAttributeKey("universal-search.agent-thread")
    static let agentHintID = SearchAttributeKey("universal-search.agent-hint-id")
    static let agentHintCatalogVersion = SearchAttributeKey("universal-search.agent-hint-catalog-version")
    static let query = SearchAttributeKey("universal-search.query")
    static let subtitle = SearchAttributeKey("universal-search.subtitle")
    static let title = SearchAttributeKey("universal-search.title")
    static let updatedAt = SearchAttributeKey("universal-search.updated-at")
}

struct UniversalSearchAgentSuggestionSource: UniversalSearchSource {
    /// Loads the suggestions of the account with the given id
    typealias Loader = @Sendable (String?) async throws -> [AgentSuggestion]

    static let id = SearchSourceID("feature:agent-suggestions")
    static let maximumSuggestions = 6
    static let supportID = SearchEntityID("agent-support")
    let sourceID = Self.id
    /// The hints are picked for the active account
    var scoping: UniversalSearchSourceScoping { .account }
    private let loader: Loader
    private let isSupportAvailable: @Sendable () async -> Bool

    init(
        isSupportAvailable: @escaping @Sendable () async -> Bool = AgentSearchProvider.isSupportAvailable,
        loader: @escaping Loader = Self.loadLiveSuggestions
    ) {
        self.isSupportAvailable = isSupportAvailable
        self.loader = loader
    }

    func snapshot(
        for context: UniversalSearchContext
    ) async throws -> UniversalSearchSourceSnapshot {
        // The suggestions belong to the account of the context they are indexed under. A failed load replaces the hints
        // shown before with none.
        async let hasSupport = isSupportAvailable()
        let suggestions = (try? await loader(context.scopeID)) ?? []
        let showsSupport = await hasSupport
        let hints = suggestions.prefix(Self.maximumSuggestions - (showsSupport ? 1 : 0))
        var documents = hints.map(Self.document)
        if showsSupport {
            documents.append(SearchDocument(
                id: Self.supportID,
                kind: .agentAction,
                fields: [SearchField(lang("$agent_support_contact"), kind: .title)]
            ))
        }
        try Task.checkCancellation()
        return UniversalSearchSourceSnapshot(
            sourceID: sourceID,
            authority: 100,
            generatedAt: Date(),
            documents: documents,
            lists: [SearchEntityList(.trending, in: .chats, documents.map(\.id))]
        )
    }

    private static func document(suggestion: AgentSuggestion) -> SearchDocument {
        SearchDocument(
            id: SearchEntityID("agent-suggestion:\(suggestion.id)"),
            kind: .agentAction,
            fields: [
                SearchField(suggestion.title, kind: .title),
                SearchField(suggestion.prompt, kind: .keyword),
            ],
            attributes: [
                SearchAttribute(
                    key: UniversalSearchFeatureAttributeKey.agentHintID,
                    value: suggestion.id
                ),
                SearchAttribute(
                    key: UniversalSearchFeatureAttributeKey.agentHintCatalogVersion,
                    value: suggestion.catalogVersion
                ),
                SearchAttribute(
                    key: UniversalSearchFeatureAttributeKey.title,
                    value: suggestion.title
                ),
                SearchAttribute(
                    key: UniversalSearchFeatureAttributeKey.query,
                    value: suggestion.prompt
                ),
            ]
        )
    }

    private static func loadLiveSuggestions(accountId: String?) async throws -> [AgentSuggestion] {
        try await AgentSearchProvider.shared.loadSuggestions(accountId: accountId)
    }
}

struct UniversalSearchAgentConversationSource: UniversalSearchSource {
    typealias Loader = @Sendable (String?) async throws -> [ApiAgentV2ThreadListItem]

    static let id = SearchSourceID("feature:agent-conversation")
    let sourceID = Self.id
    var scoping: UniversalSearchSourceScoping { .global }
    private let loader: Loader

    init(loader: @escaping Loader = Self.loadLiveThreads) {
        self.loader = loader
    }

    func snapshot(
        for context: UniversalSearchContext
    ) async throws -> UniversalSearchSourceSnapshot {
        let threads = try await loader(nil).sorted(by: Self.precedes)
        let documents = try threads.enumerated().map { position, thread in
            var document = try Self.document(thread)
            document.signals.sourcePosition = position
            return document
        }
        return UniversalSearchSourceSnapshot(
            sourceID: sourceID,
            authority: 100,
            generatedAt: Date(),
            documents: documents,
            lists: [SearchEntityList(.recent, in: .chats, documents.map(\.id))]
        )
    }

    private static func precedes(_ lhs: ApiAgentV2ThreadListItem, _ rhs: ApiAgentV2ThreadListItem) -> Bool {
        let (left, right) = (lhs.thread, rhs.thread)
        if (left.isPinned == true) != (right.isPinned == true) { return left.isPinned == true }

        let (leftDate, rightDate) = (activityDate(left), activityDate(right))
        return leftDate == rightDate ? entityID(threadID: left.id) < entityID(threadID: right.id) : leftDate > rightDate
    }

    private static func activityDate(_ thread: ApiAgentV2ThreadSummary) -> Date {
        (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(thread.lastActivityAt))
            ?? (try? Date.ISO8601FormatStyle().parse(thread.lastActivityAt))
            ?? .distantPast
    }

    static func entityID(threadID: String) -> SearchEntityID {
        SearchEntityID("agent-chat:\(threadID)")
    }

    static func document(_ item: ApiAgentV2ThreadListItem) throws -> SearchDocument {
        let thread = item.thread
        let title = thread.title?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? lang("New Chat")
        let subtitle = (item.preview ?? "")
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        let threadJSON = String(decoding: try JSONEncoder().encode(thread), as: UTF8.self)
        return SearchDocument(
            id: entityID(threadID: thread.id),
            kind: .agentChat,
            fields: [
                SearchField(title, kind: .title),
                SearchField(subtitle, kind: .description),
            ],
            attributes: [
                SearchAttribute(key: UniversalSearchFeatureAttributeKey.agentThread, value: threadJSON),
                SearchAttribute(key: UniversalSearchFeatureAttributeKey.title, value: title),
                SearchAttribute(key: UniversalSearchFeatureAttributeKey.subtitle, value: subtitle),
            ]
        )
    }

    static func loadLiveThreads(query: String?) async throws -> [ApiAgentV2ThreadListItem] {
        guard try await Api.getAgentV2Consent() else { return [] }
        return try await Api.listAgentV2Threads(query: query).threads
    }
}

struct UniversalSearchAgentConversationQuerySource: UniversalSearchQuerySource {
    static let id = SearchSourceID("feature:agent-conversation-query")
    let sourceID = Self.id
    private let hasConsent: @MainActor @Sendable () -> Bool
    private let loader: UniversalSearchAgentConversationSource.Loader
    private let debounce: Duration
    private let timeout: Duration

    init(
        hasConsent: @escaping @MainActor @Sendable () -> Bool = { AgentSearchProvider.shared.isConsentKnownGiven },
        loader: @escaping UniversalSearchAgentConversationSource.Loader = UniversalSearchAgentConversationSource.loadLiveThreads,
        debounce: Duration = .milliseconds(250),
        timeout: Duration = SearchDeadline.default
    ) {
        self.hasConsent = hasConsent
        self.loader = loader
        self.debounce = debounce
        self.timeout = timeout
    }

    func lookups(for query: UniversalSearchQuery, context: UniversalSearchContext) -> Set<SearchLookup>? {
        guard !query.isEmpty, !query.requiresExactIdentifierMatch else { return nil }

        // Without consent the search is over before a request, so nothing holds its place
        return hasConsent() ? [.matches(.chats)] : []
    }

    func updates(
        for query: UniversalSearchQuery,
        context: UniversalSearchContext
    ) -> AsyncStream<UniversalSearchQueryUpdate> {
        AsyncStream { continuation in
            let task = Task {
                if let documents = try? await load(query) {
                    continuation.yield(UniversalSearchQueryUpdate(snapshot: UniversalSearchSourceSnapshot(
                        sourceID: sourceID,
                        authority: 110,
                        generatedAt: Date(),
                        documents: documents,
                        lists: [SearchEntityList(.matched, in: .chats, documents.map(\.id))]
                    )))
                }
                continuation.finish()
            }
            continuation.onTermination = { @Sendable _ in
                task.cancel()
            }
        }
    }

    private func load(_ query: UniversalSearchQuery) async throws -> [SearchDocument] {
        try await Task.sleep(for: debounce)
        let threads = try await SearchDeadline.run(timeout) { [loader] in try await loader(query.trimmedText) }
        return try threads.map(UniversalSearchAgentConversationSource.document)
    }
}

/// The current wallet's visited sites and its searches in Google, which the browser keeps in one history
struct UniversalSearchBrowserHistorySource: UniversalSearchSource {
    struct Input: Sendable {
        let items: [BrowserHistoryItem]
        let catalogue: [ApiSite]
    }

    typealias Loader = @Sendable (UniversalSearchContext) async -> Input

    static let id = SearchSourceID("feature:browser-history")
    static let historyTag = "explore"
    private static let searchIDPrefix = "web-search-history:"

    let sourceID = Self.id
    private let loader: Loader

    init(loader: @escaping Loader = Self.loadLiveHistory) {
        self.loader = loader
    }

    func snapshot(
        for context: UniversalSearchContext
    ) async throws -> UniversalSearchSourceSnapshot {
        let input = await loader(context)
        let items = input.items
            .filter { $0.tag == Self.historyTag }
            .sorted { $0.visitDate == $1.visitDate ? $0.url < $1.url : $0.visitDate > $1.visitDate }
        let nameByPage = Dictionary(
            input.catalogue.map { (WalletCorePageIdentity.canonicalURL($0.url), $0.name) },
            uniquingKeysWith: { first, _ in first }
        )

        var visitedAppIDs: [SearchEntityID] = []
        var documentByID: [SearchEntityID: SearchDocument] = [:]
        for item in items {
            guard let url = URL(string: item.url) else { continue }

            let document: SearchDocument
            if let query = UniversalSearchWebIntent.googleSearchQuery(from: url) {
                document = Self.makeSearchDocument(query: query, item: item)
            } else {
                document = Self.makeSiteDocument(
                    url: url,
                    item: item,
                    catalogueName: nameByPage[WalletCorePageIdentity.canonicalURL(url)]
                )
                visitedAppIDs.append(WalletCoreApplicationIdentity.entityID(url: item.url))
            }
            if documentByID[document.id] == nil { documentByID[document.id] = document }
        }

        return UniversalSearchSourceSnapshot(
            sourceID: sourceID,
            authority: 100,
            generatedAt: Date(),
            documents: documentByID.values.sorted { $0.id < $1.id },
            lists: [SearchEntityList(.recent, in: .apps, visitedAppIDs)]
        )
    }

    @MainActor static func clearSearches(accountID: String) {
        BrowserHistoryStore.shared.removeVisits(accountId: accountID, tag: historyTag, where: isSearch)
    }

    @Sendable static func isSearch(_ url: String) -> Bool {
        URL(string: url).flatMap(UniversalSearchWebIntent.googleSearchQuery) != nil
    }

    static func isSearchID(_ id: SearchEntityID) -> Bool { id.rawValue.hasPrefix(searchIDPrefix) }

    private static func makeSearchDocument(query: String, item: BrowserHistoryItem) -> SearchDocument {
        SearchDocument(
            id: SearchEntityID(searchIDPrefix + query.lowercased()),
            kind: .webSearchHistory,
            fields: [SearchField(query, kind: .title)],
            attributes: [
                SearchAttribute(key: UniversalSearchFeatureAttributeKey.query, value: query),
                SearchAttribute(
                    key: UniversalSearchFeatureAttributeKey.updatedAt,
                    value: item.visitDate.ISO8601Format()
                ),
            ]
        )
    }

    private static func makeSiteDocument(url: URL, item: BrowserHistoryItem, catalogueName: String?) -> SearchDocument {
        let host = url.host(percentEncoded: false) ?? url.host ?? item.url
        let pageTitle = item.title.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        return SearchDocument(
            id: WalletCorePageIdentity.entityID(url: url),
            kind: .site,
            fields: [
                SearchField(catalogueName ?? host, kind: .title),
                pageTitle.map { SearchField($0, kind: .title) },
                SearchField(item.url, kind: .url),
                SearchField(WalletCorePageIdentity.canonicalURL(url) ?? item.url, kind: .identifier, matchPolicy: .exact),
            ].compactMap { $0 },
            attributes: [
                SearchAttribute(key: WalletCoreSearchAttributeKey.url, value: item.url),
                SearchAttribute(key: UniversalSearchFeatureAttributeKey.title, value: catalogueName ?? pageTitle ?? host),
                SearchAttribute(
                    key: UniversalSearchFeatureAttributeKey.updatedAt,
                    value: item.visitDate.ISO8601Format()
                ),
            ]
        )
    }

    private static func loadLiveHistory(context: UniversalSearchContext) async -> Input {
        await MainActor.run {
            Input(
                items: BrowserHistoryStore.shared.items.filter { $0.accountId == context.scopeID },
                catalogue: Api.getCachedExploreSites(langCode: context.localeIdentifier)?.sites ?? []
            )
        }
    }
}

public enum UniversalSearchFeatureFactory {
    public static let sharedCoordinator = makeCoordinator(indexStore: GRDBUniversalSearchIndexStore())
    @MainActor public static let sharedIndexService = UniversalSearchIndexService(
        coordinator: sharedCoordinator
    )

    static func makeCoordinator(
        rankingPolicy: UniversalSearchRankingPolicy = .initial,
        indexStore: (any UniversalSearchIndexStore)? = nil
    ) -> UniversalSearchCoordinator {
        UniversalSearchCoordinator(
            sources: WalletCoreUniversalSearchFactory.makeSources() + [
                UniversalSearchAppEntrySource(),
                UniversalSearchAgentSuggestionSource(),
                UniversalSearchAgentConversationSource(),
                UniversalSearchBrowserHistorySource(),
            ],
            engine: UniversalSearchEngine(policy: rankingPolicy),
            indexStore: indexStore,
            persistedSourceIDs: [
                WalletCoreTokenSearchSource.id,
                WalletCoreWalletSearchSource.id,
                WalletCoreConnectedAppSearchSource.id,
            ]
        )
    }
}
