import Foundation
import Testing
import UIUniversalSearch
import UniversalSearchCore
import UniversalSearchWalletCore
import WalletCore
@testable import UniversalSearchFeature

/// A query with a private key or a part of a recovery phrase stays on the device
@MainActor
@Suite("Universal Search queries with a secret")
struct UniversalSearchSecretTests {
    private static let words = "abandon ability able about above absent"
    private static let noteSectionID = "secret-note"

    @Test(arguments: [words, "https://example.com/?q=\(words.replacing(" ", with: "%20"))", String(repeating: "0123456789abcdef", count: 4)])
    func `a query with a secret asks no source and offers nothing that sends it`(query: String) async throws {
        let source = RecordingSource()
        let (session, results) = try await search(query, hasSecret: true, source: source)
        defer { session.stop() }

        #expect(results.sections.map(\.id) == [Self.noteSectionID])
        #expect(results.selectPreselectedItem() == false)
        // The sources start right after the results show
        try await Task.sleep(for: .milliseconds(100))
        #expect(await source.queries.isEmpty)
    }

    /// The part before the colon turns the key into an address, which the check of the secret would not recognize
    @Test(arguments: ["1", "-1", "12"])
    func `a private key typed like a raw TON address is not looked up`(prefix: String) async throws {
        let typed = "\(prefix):\(String(repeating: "0123456789abcdef", count: 4))"
        let requests = Requests()
        let context = UniversalSearchContext(scopeID: "account", network: "mainnet", localeIdentifier: "en")
        let coordinator = UniversalSearchCoordinator(sources: [])
        try await coordinator.refresh(context: context)
        let screen = UniversalSearchScreenViewController()
        screen.loadViewIfNeeded()
        let results = try #require(screen.children.first as? UniversalSearchViewController)
        let other = RecordingSource()
        let session = UniversalSearchFeatureSession(
            screen: screen, coordinator: coordinator,
            querySources: [
                WalletCoreAddressQuerySource(
                    registry: .init(),
                    inputLoader: { _ in WalletCoreAddressSearchInput(accountID: "account", network: .mainnet) },
                    walletResolver: { _, _, address in
                        await requests.add(address)
                        return .init(resolvedAddress: address)
                    },
                    tokenFetcher: { _, _, address in
                        await requests.add(address)
                        return nil
                    }
                ),
                UniversalSearchAgentConversationQuerySource(
                    hasConsent: { true },
                    loader: {
                        await requests.add($0 ?? "")
                        return []
                    },
                    debounce: .zero
                ),
                other,
            ],
            contextProvider: { context }, secretCheck: { $0 == typed }
        )
        session.start(initialQuery: typed)
        defer { session.stop() }
        try await waitUntil { !results.sections.isEmpty }
        try await Task.sleep(for: .milliseconds(200))

        #expect(await requests.texts.isEmpty)
        #expect(await other.queries.isEmpty)
        #expect(results.sections.map(\.id) == [Self.noteSectionID])
    }

    @Test
    func `a query without a secret asks the sources and offers the agent and Google`() async throws {
        let source = RecordingSource()
        let (session, results) = try await search(Self.words, hasSecret: false, source: source)
        defer { session.stop() }

        #expect(results.sections.map(\.id) == ["ask-agent", "search-google"])
        try await waitUntil { await source.queries == [Self.words] }
    }

    @Test
    func `results on the device still show for a query with a secret`() throws {
        let wallet = SearchDocument(id: SearchEntityID("wallet:words"), kind: .wallet, fields: [.init(Self.words, kind: .title)])
        let presenter = UniversalSearchResultsPresenter { document, _ in
            UniversalSearchResolvedResult(
                item: UniversalSearchItem(id: document.id.rawValue, content: .chat(UniversalSearchChatResult(title: "", subtitle: ""))),
                route: .settings(.appearance)
            )
        }
        let query = UniversalSearchQuery(Self.words)
        let hits = UniversalSearchEngine().search(query, in: [wallet])
        let presentation = presenter.presentation(
            for: UniversalSearchResultSnapshot(
                query: query, hits: hits,
                corpusRevision: 1, rankingPolicyVersion: "test", generatedAt: Date()
            ),
            context: UniversalSearchContext(scopeID: "account", network: "mainnet", localeIdentifier: "en"),
            hasSecret: true
        )

        #expect(presentation.sections.map(\.id) == ["top-hit", Self.noteSectionID])
        #expect(presentation.preselectedItemID == nil)
    }

    @Test(arguments: [true, false])
    func `a result opened from a query with a secret is not counted as a selection`(hasSecret: Bool) async throws {
        let suiteName = "UniversalSearchSecretTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let store = WalletCoreSearchInteractionStore(userDefaults: defaults, storageKey: "test")
        let saved = SearchEntityID("setting:words")
        let coordinator = UniversalSearchCoordinator(sources: [])
        let context = UniversalSearchContext(scopeID: "account", network: "mainnet", localeIdentifier: "en")
        try await coordinator.refresh(context: context)
        await coordinator.replace(UniversalSearchSourceSnapshot(
            sourceID: .init("test"), generatedAt: Date(),
            documents: [SearchDocument(id: saved, kind: .setting, fields: [.init(Self.words, kind: .title)])]
        ))
        let screen = UniversalSearchScreenViewController()
        screen.loadViewIfNeeded()
        let results = try #require(screen.children.first as? UniversalSearchViewController)
        let session = UniversalSearchFeatureSession(
            screen: screen, coordinator: coordinator, presenter: UniversalSearchResultsPresenter { document, _ in
                UniversalSearchResolvedResult(
                    item: UniversalSearchItem(id: document.id.rawValue, content: .chat(.init(title: "", subtitle: ""))),
                    route: .settings(.appearance)
                )
            }, querySources: [], interactionStore: store, contextProvider: { context }, secretCheck: { _ in hasSecret }
        )
        session.start(initialQuery: Self.words)
        defer { session.stop() }
        try await waitUntil { results.sections.flatMap(\.items).contains { $0.id == saved.rawValue } }
        var openedCount = 0
        session.onSelectRoute = { _ in openedCount += 1 }
        results.onSelect?(try #require(results.sections.first?.items.first))

        #expect(openedCount == 1)
        #expect(store.records(scopeID: "account").map(\.entityID) == (hasSecret ? [] : [saved]))
    }

    @Test(arguments: [true, false])
    func `a search saved with a secret is not sent again`(hasSecret: Bool) async throws {
        let saved = SearchEntityID("history:saved")
        let presenter = UniversalSearchResultsPresenter { document, _ in
            UniversalSearchResolvedResult(
                item: UniversalSearchItem(id: document.id.rawValue, content: .recentSearch(UniversalSearchHistoryResult(title: Self.words, subtitle: ""))),
                route: .google(query: Self.words)
            )
        }
        let source = RecordingSource(documents: [SearchDocument(id: saved, kind: .webSearchHistory, fields: [.init(Self.words, kind: .title)])])
        let checkedTexts = Requests()
        // The typed start of the saved phrase is no secret itself
        let (session, results) = try await search("abandon", source: source, presenter: presenter) { text in
            await checkedTexts.add(text)
            return text == Self.words && hasSecret
        }
        defer { session.stop() }
        var openedQueries: [String] = []
        session.onSelectRoute = { route in
            if case .google(let query) = route { openedQueries.append(query) }
        }
        try await waitUntil { results.sections.flatMap(\.items).contains { $0.id == saved.rawValue } }

        #expect(results.selectPreselectedItem())
        // The saved phrase is checked before it opens
        try await waitUntil { await checkedTexts.texts.contains(Self.words) }
        if !hasSecret { try await waitUntil { !openedQueries.isEmpty } }
        try await Task.sleep(for: .milliseconds(100))
        #expect(openedQueries == (hasSecret ? [] : [Self.words]))
    }

    @Test(arguments: [
        UniversalSearchFeatureRoute.google(query: words),
        .website(url: URL(string: "https://example.com/?q=abandon%20ability%20able%20about%20above%20absent")!, title: nil),
    ], [true, false])
    func `a search or a site saved with a secret opens nothing and is no selection`(
        route: UniversalSearchFeatureRoute, hasSecret: Bool
    ) async throws {
        let context = UniversalSearchContext(scopeID: "account", network: "mainnet", localeIdentifier: "en")
        let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
        let store = WalletCoreSearchInteractionStore(userDefaults: defaults, storageKey: "test")
        let saved = SearchEntityID("site:saved")
        let coordinator = UniversalSearchCoordinator(sources: [])
        try await coordinator.refresh(context: context)
        await coordinator.replace(.init(
            sourceID: .init("test:history"), generatedAt: Date(),
            documents: [SearchDocument(id: saved, kind: .site, fields: [.init(Self.words, kind: .title)])]
        ))
        let screen = UniversalSearchScreenViewController()
        screen.loadViewIfNeeded()
        let results = try #require(screen.children.first as? UniversalSearchViewController)
        let checkedTexts = Requests()
        let session = UniversalSearchFeatureSession(
            screen: screen, coordinator: coordinator, presenter: UniversalSearchResultsPresenter { document, _ in
                UniversalSearchResolvedResult(
                    item: UniversalSearchItem(id: document.id.rawValue, content: .site(.init(title: "", subtitle: ""))), route: route
                )
            }, querySources: [], interactionStore: store, contextProvider: { context },
            // The typed word is no secret itself
            secretCheck: { text in
                await checkedTexts.add(text)
                return text != "abandon" && hasSecret
            }
        )
        session.start(initialQuery: "abandon")
        defer { session.stop() }
        try await waitUntil { results.preselectedItemID == saved.rawValue }
        var openedCount = 0
        session.onSelectRoute = { _ in openedCount += 1 }

        #expect(results.selectPreselectedItem())
        // The saved search or address is checked before it opens
        try await waitUntil { await checkedTexts.texts.contains { $0 != "abandon" } }
        if !hasSecret { try await waitUntil { openedCount > 0 } }
        try await Task.sleep(for: .milliseconds(100))
        #expect(openedCount == (hasSecret ? 0 : 1))
        #expect(store.records(scopeID: "account").map(\.entityID) == (hasSecret ? [] : [saved]))
    }

    @Test
    func `a result picked before the query changed does not open once its text is checked`() async throws {
        let context = UniversalSearchContext(scopeID: "account", network: "mainnet", localeIdentifier: "en")
        let saved = SearchEntityID("web-search-history:saved")
        let coordinator = UniversalSearchCoordinator(sources: [])
        try await coordinator.refresh(context: context)
        await coordinator.replace(.init(
            sourceID: .init("test:history"), generatedAt: Date(),
            documents: [SearchDocument(id: saved, kind: .webSearchHistory, fields: [.init(Self.words, kind: .title)])]
        ))
        let screen = UniversalSearchScreenViewController()
        screen.loadViewIfNeeded()
        let results = try #require(screen.children.first as? UniversalSearchViewController)
        let session = UniversalSearchFeatureSession(
            screen: screen, coordinator: coordinator, presenter: UniversalSearchResultsPresenter { document, _ in
                UniversalSearchResolvedResult(
                    item: UniversalSearchItem(id: document.id.rawValue, content: .chat(.init(title: "", subtitle: ""))),
                    route: .google(query: Self.words)
                )
            }, querySources: [], contextProvider: { context },
            secretCheck: {
                if $0 == Self.words { try? await Task.sleep(for: .milliseconds(150)) }
                return false
            }
        )
        session.start(initialQuery: "abandon")
        defer { session.stop() }
        try await waitUntil { results.preselectedItemID == saved.rawValue }
        var openedCount = 0
        session.onSelectRoute = { _ in openedCount += 1 }

        #expect(results.selectPreselectedItem())
        session.updateQuery("abandon ability")
        try await Task.sleep(for: .milliseconds(400))
        #expect(openedCount == 0)

        // The rows of the previous query open nothing until the new ones show
        try await waitUntil { results.sections.flatMap(\.items).contains { $0.id == "web-action:google:abandon ability" } }
        // Picked twice in a row, it opens once
        #expect(results.selectPreselectedItem())
        #expect(results.selectPreselectedItem())
        try await waitUntil { openedCount > 0 }
        try await Task.sleep(for: .milliseconds(300))
        #expect(openedCount == 1)
    }

    private func search(
        _ query: String, hasSecret: Bool, source: RecordingSource
    ) async throws -> (UniversalSearchFeatureSession, UniversalSearchViewController) {
        try await search(query, source: source) { _ in hasSecret }
    }

    private func search(
        _ query: String, source: RecordingSource, presenter: UniversalSearchResultsPresenter? = nil,
        secretCheck: @escaping @Sendable (String) async -> Bool
    ) async throws -> (UniversalSearchFeatureSession, UniversalSearchViewController) {
        let coordinator = UniversalSearchCoordinator(sources: [])
        try await coordinator.refresh(context: WalletCoreUniversalSearchFactory.currentContext())
        let screen = UniversalSearchScreenViewController()
        screen.loadViewIfNeeded()
        let results = try #require(screen.children.first as? UniversalSearchViewController)
        let session = UniversalSearchFeatureSession(
            screen: screen, coordinator: coordinator, presenter: presenter, querySources: [source], secretCheck: secretCheck
        )
        session.start(initialQuery: query)
        try await waitUntil { !results.sections.isEmpty }
        return (session, results)
    }
}

private actor Requests {
    private(set) var texts: [String] = []

    func add(_ text: String) { texts.append(text) }
}

private actor RecordingSource: UniversalSearchQuerySource {
    nonisolated let sourceID = SearchSourceID("test:recording")
    private let documents: [SearchDocument]
    private(set) var queries: [String] = []

    init(documents: [SearchDocument] = []) { self.documents = documents }

    nonisolated func lookups(for query: UniversalSearchQuery, context: UniversalSearchContext) -> Set<SearchLookup>? { [] }

    nonisolated func updates(
        for query: UniversalSearchQuery,
        context: UniversalSearchContext
    ) -> AsyncStream<UniversalSearchQueryUpdate> {
        AsyncStream { continuation in
            Task {
                await record(query.text)
                if !documents.isEmpty {
                    continuation.yield(.init(snapshot: .init(sourceID: sourceID, generatedAt: Date(), documents: documents)))
                }
                continuation.finish()
            }
        }
    }

    private func record(_ query: String) { queries.append(query) }
}
