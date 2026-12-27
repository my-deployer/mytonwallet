import Foundation
import Testing
import UIKit
import UIUniversalSearch
import UniversalSearchCore
import UniversalSearchWalletCore
import WalletContext
@testable import UniversalSearchFeature

/// What an open search shows while its requests are out and after they answer
@MainActor
@Suite("Universal Search requests")
struct UniversalSearchLookupTests {
    private static let domain = "mwme.ton"
    private let context = UniversalSearchContext(scopeID: "account", network: "mainnet", localeIdentifier: "en")

    @Test
    func `enter-during-lookup - Return does nothing until the check ends and is not replayed`() async throws {
        let source = ManualSource(lookups: [.wallet])
        let search = try await openSearch(Self.domain, source: source)
        defer { search.session.stop() }

        #expect(search.sectionIDs == ["top-hit", "ask-agent", "search-google"])
        #expect(!search.results.selectPreselectedItem())
        #expect(search.openedCount == 0)

        source.send([makeDocument("external-wallet:1", kind: .wallet, traits: [.external])])
        try await waitUntil { search.results.preselectedItemID == "external-wallet:1" }
        #expect(search.openedCount == 0)
        #expect(search.results.selectPreselectedItem())
        #expect(search.openedCount == 1)
    }

    @Test
    func `Return before the results of the typed text opens nothing and is not replayed`() async throws {
        let search = try await openSearch(
            "gold", source: ManualSource(lookups: []), documents: [makeDocument("token:gold", kind: .token)]
        )
        defer { search.session.stop() }
        #expect(search.results.preselectedItemID == "token:gold")

        search.session.updateQuery("silver")
        _ = search.results.selectPreselectedItem()
        try await waitUntil { search.results.preselectedItemID == "web-action:google:silver" }
        #expect(search.openedCount == 0)
    }

    @Test
    func `check-failed - Retry repeats the check alone, opens nothing and is not a selection`() async throws {
        let source = ManualSource(lookups: [.wallet])
        let search = try await openSearch(Self.domain, source: source)
        defer { search.session.stop() }

        source.send([], lookups: [.wallet: .failed])
        try await waitUntil { search.sectionIDs == ["wallets", "ask-agent", "search-google"] }
        #expect(!search.results.selectPreselectedItem())
        search.results.onSelect?(try #require(search.results.sections.first?.items.first))

        #expect(source.retried == [.wallet])
        #expect(search.openedCount == 0)
        #expect(search.store.records(scopeID: "account").isEmpty)
    }

    @Test
    func `a remote source holds a place in its section until it answers or fails`() async throws {
        let source = ManualSource(lookups: [.matches(.chats)])
        let search = try await openSearch("gold", source: source)
        defer { search.session.stop() }
        #expect(search.sectionIDs == ["chats", "ask-agent", "search-google"])
        #expect(search.results.preselectedItemID == "web-action:google:gold")

        source.finish()
        try await waitUntil { search.sectionIDs == ["ask-agent", "search-google"] }
    }

    @Test
    func `a reply to an earlier query changes nothing even when the same text is typed again`() async throws {
        let source = ManualSource(lookups: [.matches(.chats)])
        let otherSource = ManualSource("test:other", lookups: [])
        let search = try await openSearch("gold", source: source, otherSources: [otherSource])
        defer { search.session.stop() }
        search.session.updateQuery("golden")
        try await waitUntil { source.requestCount == 2 }
        search.session.updateQuery("gold")
        try await waitUntil { otherSource.requestCount == 3 }

        source.send([makeDocument("token:late", kind: .token)], toRequest: 0)
        try await Task.sleep(for: .milliseconds(100))
        otherSource.send([makeDocument("token:answer", kind: .token)])
        try await waitUntil { search.itemIDs.contains("token:answer") }
        #expect(!search.itemIDs.contains("token:late"))
        #expect(search.sectionIDs.contains("chats"))
    }

    @Test
    func `a reply to a query typed over leaves with it`() async throws {
        let source = ManualSource(lookups: [.matches(.chats)])
        let search = try await openSearch("gold", source: source)
        defer { search.session.stop() }
        source.send([makeDocument("token:gold", kind: .token)])
        try await waitUntil { search.itemIDs.contains("token:gold") }

        search.session.updateQuery("gold ")
        try await waitUntil { source.requestCount == 2 && search.sectionIDs.first == "chats" }
        #expect(!search.itemIDs.contains("token:gold"))
    }

    @Test(arguments: [("https://example.org/page", "open-link"), ("mtw://swap", "open-link"), ("!!!", "ask-agent")])
    func `a page, an app link or a query without words asks no source`(query: String, firstSectionID: String) async throws {
        let source = ManualSource(lookups: [.matches(.chats)])
        let search = try await openSearch(query, source: source)
        defer { search.session.stop() }

        #expect(search.sectionIDs.first == firstSectionID)
        try await Task.sleep(for: .milliseconds(100))
        #expect(source.requestCount == 0)
    }

    private static var addonOpeningCount = 0

    @Test
    func `an add-on learns that search opened`() {
        // Add-ons of a process stay installed, and this one has nothing to show in the other tests
        UniversalSearchPresentationAddons.hooks.install(.init(
            sectionID: .addon("opening"), sectionTitle: { "" }, resolve: { _, _ in nil }, makeSectionFooter: { _ in nil },
            observeSources: { _ in nil }, searchDidOpen: { Self.addonOpeningCount += 1 }
        ))
        let context = context
        let session = UniversalSearchFeatureSession(
            screen: UniversalSearchScreenViewController(), coordinator: UniversalSearchCoordinator(sources: []),
            querySources: [], contextProvider: { context }
        )
        let countBefore = Self.addonOpeningCount
        session.start()
        session.updateQuery("gold")
        session.stop()

        #expect(Self.addonOpeningCount == countBefore + 1)
    }

    @Test
    func `explore-tie - the origin given at the start lasts through the queries`() async throws {
        let source = ManualSource(lookups: [])
        let search = try await openSearch("app", source: source, origin: .apps, documents: [
            makeDocument("setting:a", kind: .setting, title: "Appearance"),
            makeDocument("application:b", kind: .application, title: "Appearance"),
        ])
        defer { search.session.stop() }
        #expect(search.results.preselectedItemID == "application:b")

        search.session.updateQuery("appe")
        try await Task.sleep(for: .milliseconds(200))
        #expect(search.results.preselectedItemID == "application:b")
    }

    @Test
    func `an opened result counts once and Search in Google does not count`() async throws {
        let source = ManualSource(lookups: [])
        let search = try await openSearch("gold", source: source, documents: [makeDocument("token:gold", kind: .token)])
        defer { search.session.stop() }
        #expect(search.results.selectPreselectedItem())
        for id in ["ask-agent", "search-google"] {
            search.results.onSelect?(try #require(search.results.sections.first { $0.id == id }?.items.first))
        }

        #expect(search.openedCount == 3)
        #expect(search.store.records(scopeID: "account").map { ($0.entityID.rawValue) } == ["token:gold"])
        #expect(search.store.records(scopeID: "account").first?.selectedAt.count == 1)
    }

    @Test
    func `an opened result keeps the order of its query and leads the next one`() async throws {
        let source = ManualSource(lookups: [])
        let search = try await openSearch("gold", source: source, documents: ["a", "b", "c"].map { makeDocument("token:\($0)", kind: .token) })
        defer { search.session.stop() }
        func tokenIDs() -> [String] { search.itemIDs.filter { $0.hasPrefix("token:") } }
        #expect(tokenIDs() == ["token:a", "token:b", "token:c"])

        let last = try #require(search.results.sections.flatMap(\.items).first { $0.id == "token:c" })
        search.results.onSelect?(last)
        source.send([])
        try await Task.sleep(for: .milliseconds(300))
        #expect(tokenIDs() == ["token:a", "token:b", "token:c"])

        search.session.updateQuery("gold ")
        try await waitUntil { tokenIDs() == ["token:c", "token:a", "token:b"] }
    }

    @Test
    func `an opened result that pushes another one out of the full history keeps the order of its query`() async throws {
        let source = ManualSource(lookups: [])
        let search = try await openSearch("gold", source: source, documents: ["a", "b", "c"].map { makeDocument("token:\($0)", kind: .token) })
        defer { search.session.stop() }
        func tokenIDs() -> [String] { search.itemIDs.filter { $0.hasPrefix("token:") } }
        let ids = ["token:b"] + (1..<100).map { "setting:\($0)" }
        for (index, id) in ids.enumerated() {
            search.store.recordSelection(of: SearchEntityID(id), scopeID: "account", at: Date() - Double(1_000 - index))
        }

        search.session.updateQuery("gold ")
        try await waitUntil { tokenIDs() == ["token:b", "token:a", "token:c"] && source.requestCount == 2 }

        search.results.onSelect?(try #require(search.results.sections.flatMap(\.items).first { $0.id == "token:c" }))
        #expect(search.store.records(scopeID: "account").contains { $0.entityID.rawValue == "token:b" } == false)
        source.send([])
        try await Task.sleep(for: .milliseconds(300))
        #expect(tokenIDs() == ["token:b", "token:a", "token:c"])

        search.session.updateQuery("gold")
        try await waitUntil { tokenIDs() == ["token:c", "token:a", "token:b"] }
    }

    @Test(arguments: ["top-hit", "recent-searches"])
    func `clear-all - Clear All of either header forgets the searches of the current wallet`(sectionID: String) async throws {
        let search = try await openSearch("gold", source: ManualSource(lookups: []), documents: [
            makeDocument("web-search-history:gold", kind: .webSearchHistory),
            makeDocument("web-search-history:gold bar", kind: .webSearchHistory, title: "gold bar"),
        ])
        defer { search.session.stop() }
        #expect(search.sectionIDs == ["top-hit", "recent-searches", "ask-agent", "search-google"])
        for id in ["web-search-history:gold", "web-search-history:gold bar", "token:gold"] {
            search.store.recordSelection(of: SearchEntityID(id), scopeID: "account")
        }

        let section = try #require(search.results.sections.first { $0.id == sectionID })
        search.results.onHeaderAccessoryTap?(section)

        #expect(search.clearedAccountIDs == ["account"])
        #expect(search.store.records(scopeID: "account").map(\.entityID.rawValue) == ["token:gold"])
        #expect(search.openedCount == 0)
    }

    @Test(arguments: ["", "gold"])
    func `a changed query shows its results from the top`(initialQuery: String) async throws {
        let search = try await openSearch(initialQuery, source: ManualSource(lookups: []), documents: Self.tallDocuments)
        defer { search.session.stop() }
        let (window, list) = try show(search)
        defer { window.isHidden = true }
        list.contentOffset.y = 120

        search.session.updateQuery("gol")
        try await waitUntil { search.results.preselectedItemID != nil && search.itemIDs.contains("web-action:google:gol") }

        #expect(list.adjustedContentInset.top == 40)
        #expect(list.contentOffset.y == -40)
    }

    @Test
    func `results of the same query leave a scrolled list in place`() async throws {
        let source = ManualSource(lookups: [])
        let search = try await openSearch("gold", source: source, documents: Self.tallDocuments)
        defer { search.session.stop() }
        let (window, list) = try show(search)
        defer { window.isHidden = true }
        list.contentOffset.y = 120

        source.send([makeDocument("late:1", kind: .collectible)])
        try await waitUntil { search.itemIDs.contains("late:1") }
        list.layoutIfNeeded()
        #expect(list.contentOffset.y == 120)

        search.session.updateQuery("gold")
        try await waitUntil { source.requestCount == 2 && !search.itemIDs.contains("late:1") }
        list.layoutIfNeeded()
        #expect(list.contentOffset.y == 120)
    }

    // MARK: - Helpers

    @MainActor
    private final class OpenSearch {
        let session: UniversalSearchFeatureSession
        let screen = UniversalSearchScreenViewController()
        let results: UniversalSearchViewController
        let store: WalletCoreSearchInteractionStore
        fileprivate(set) var openedCount = 0
        fileprivate(set) var clearedAccountIDs: [String] = []

        init(
            context: UniversalSearchContext, coordinator: UniversalSearchCoordinator,
            presenter: UniversalSearchResultsPresenter, sources: [ManualSource]
        ) throws {
            screen.loadViewIfNeeded()
            results = try #require(screen.children.first as? UniversalSearchViewController)
            let suiteName = "UniversalSearchLookupTests.\(UUID().uuidString)"
            let defaults = try #require(UserDefaults(suiteName: suiteName))
            store = WalletCoreSearchInteractionStore(userDefaults: defaults, storageKey: "test")
            let cleared = Cleared()
            session = UniversalSearchFeatureSession(
                screen: screen, coordinator: coordinator, presenter: presenter, querySources: sources,
                interactionStore: store, userDefaults: defaults, contextProvider: { context },
                clearSearches: { cleared.accountIDs.append($0) }, secretCheck: { _ in false }
            )
            session.onSelectRoute = { [weak self] _ in self?.openedCount += 1 }
            cleared.onChange = { [weak self] in self?.clearedAccountIDs = $0 }
        }

        var sectionIDs: [String] { results.sections.map(\.id) }
        var itemIDs: [String] { results.sections.flatMap(\.items).map(\.id) }
    }

    @MainActor
    private final class Cleared {
        var onChange: (([String]) -> Void)?
        var accountIDs: [String] = [] {
            didSet { onChange?(accountIDs) }
        }
    }

    private func openSearch(
        _ query: String,
        source: ManualSource,
        otherSources: [ManualSource] = [],
        origin: SearchSectionID? = nil,
        documents: [SearchDocument] = []
    ) async throws -> OpenSearch {
        let coordinator = UniversalSearchCoordinator(sources: [])
        try await coordinator.refresh(context: context)
        await coordinator.replace(.init(
            sourceID: .init("test:local"), generatedAt: Date(), documents: documents,
            lists: [SearchSectionID.tokens, .apps].map { sectionID in
                .init(.trending, in: sectionID, documents.filter { $0.id.rawValue.hasPrefix(sectionID.rawValue) }.map(\.id))
            }
        ))
        let presenter = UniversalSearchResultsPresenter { document, _ in
            UniversalSearchResolvedResult(
                item: UniversalSearchItem(id: document.id.rawValue, content: .chat(.init(title: document.id.rawValue, subtitle: ""))),
                route: .settings(.appearance)
            )
        }
        let search = try OpenSearch(
            context: context, coordinator: coordinator, presenter: presenter, sources: [source] + otherSources
        )
        search.session.start(initialQuery: query, origin: origin)
        try await waitUntil { !search.results.sections.isEmpty }
        return search
    }

    /// Enough rows to scroll the window of `show`, with an empty query as well
    private static let tallDocuments: [SearchDocument] = [("tokens", SearchEntityKind.token), ("apps", .application)]
        .flatMap { prefix, kind in
            (1...3).map { .init(id: .init("\(prefix):\($0)"), kind: kind, fields: [.init("gold \($0)", kind: .title)]) }
        }

    /// Lays the search out under a bar 40 pt high
    private func show(_ search: OpenSearch) throws -> (window: UIWindow, list: UICollectionView) {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 300))
        window.rootViewController = search.screen
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        search.screen.additionalSafeAreaInsets.top = 40 - search.screen.view.safeAreaInsets.top
        window.layoutIfNeeded()
        let list = try #require(search.results.view.subviews.lazy.compactMap { $0 as? UICollectionView }.first)
        return (window, list)
    }

    /// A document that matches any query of these tests
    private func makeDocument(
        _ id: String,
        kind: SearchEntityKind,
        title: String = "gold",
        traits: SearchTraits = []
    ) -> SearchDocument {
        SearchDocument(
            id: SearchEntityID(id), kind: kind,
            fields: [.init(title, kind: .title), .init(Self.domain, kind: .domain, matchPolicy: .exact)],
            signals: .init(traits: traits)
        )
    }
}

/// Answers when a test tells it to
private final class ManualSource: UniversalSearchQuerySource, @unchecked Sendable {
    let sourceID: SearchSourceID
    private let pendingLookups: Set<SearchLookup>
    private let lock = NSLock()
    private var continuations: [AsyncStream<UniversalSearchQueryUpdate>.Continuation] = []
    private var retriedLookups: [SearchLookup] = []

    init(_ id: String = "test:manual", lookups: Set<SearchLookup>) {
        sourceID = SearchSourceID(id)
        pendingLookups = lookups
    }

    var requestCount: Int { lock.withLock { continuations.count } }
    var retried: [SearchLookup] { lock.withLock { retriedLookups } }

    func lookups(for query: UniversalSearchQuery, context: UniversalSearchContext) -> Set<SearchLookup>? { pendingLookups }

    func updates(for query: UniversalSearchQuery, context: UniversalSearchContext) -> AsyncStream<UniversalSearchQueryUpdate> {
        AsyncStream { continuation in lock.withLock { continuations.append(continuation) } }
    }

    func send(_ documents: [SearchDocument], lookups: [SearchLookup: SearchLookupState] = [:], toRequest index: Int? = nil) {
        let continuation = lock.withLock { index.map { continuations[$0] } ?? continuations.last }
        continuation?.yield(UniversalSearchQueryUpdate(
            snapshot: .init(
                sourceID: sourceID, authority: 90, generatedAt: Date(), documents: documents,
                lists: [.init(.matched, in: .wallets, documents.filter { $0.kind == .wallet }.map(\.id))]
            ),
            lookups: lookups,
            retry: { [weak self] lookup in self?.lock.withLock { self?.retriedLookups.append(lookup) } }
        ))
    }

    func finish() {
        lock.withLock { continuations.last }?.finish()
    }
}
