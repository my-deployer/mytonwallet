import Foundation
import SwiftNavigation
import UIComponents
import UIInAppBrowser
import UIUniversalSearch
import UniversalSearchCore
import UniversalSearchWalletCore
import WalletContext
import WalletCore

private let log = Log("UniversalSearch")
private let BROWSE_SELECTED_MODES_KEY = "universalSearch.browseSelectedModes"

@MainActor
public final class UniversalSearchFeatureSession: @unchecked Sendable {
    private enum ResultsUpdateStyle: Equatable {
        case none
        case diffable

        var animatesDifferences: Bool { self == .diffable }
    }

    private enum QueryTrigger: String {
        case input
        case sourceUpdate = "source_update"
        case querySource = "query_source"

        var updateStyle: ResultsUpdateStyle {
            switch self {
            case .input, .sourceUpdate:
                .none
            case .querySource:
                .diffable
            }
        }

        var isSourceUpdate: Bool { self == .sourceUpdate }
    }

    private enum BrowseTrigger {
        case input
        case sourceUpdate
        case modeToggle

        var updateStyle: ResultsUpdateStyle {
            switch self {
            case .input, .sourceUpdate:
                .none
            case .modeToggle:
                .diffable
            }
        }

        var isSourceUpdate: Bool {
            if case .sourceUpdate = self { true } else { false }
        }
    }

    public var onSelectRoute: ((UniversalSearchFeatureRoute) -> Void)?
    public var onAutocompleteChange: ((UniversalSearchAutocomplete?) -> Void)?

    private let screen: UniversalSearchScreenViewController
    private let coordinator: UniversalSearchCoordinator
    private let indexService: UniversalSearchIndexService?
    private let presenter: UniversalSearchResultsPresenter
    private let querySources: [any UniversalSearchQuerySource]
    private let interactionStore: WalletCoreSearchInteractionStore
    private let userDefaults: UserDefaults
    private let perpsStore: PerpsStore
    private let contextProvider: @MainActor () -> UniversalSearchContext
    private let clearSearches: @MainActor (_ accountID: String) -> Void
    private let secretCheck: @concurrent @Sendable (String) async -> Bool

    private var origin: SearchSectionID?
    private var hasSecretQuery = false
    private var routesByItemID: [String: UniversalSearchFeatureRoute] = [:]
    private var failedLookupsByItemID: [String: SearchLookup] = [:]
    private var lookupsBySourceID: [SearchSourceID: [SearchLookup: SearchLookupState]] = [:]
    private var retriesBySourceID: [SearchSourceID: @Sendable (SearchLookup) -> Void] = [:]
    private var queryTask: Task<Void, Never>?
    private var renderTask: Task<Void, Never>?
    /// Opens a result once its text is checked, unless the query changes or another result is picked before
    private var openingTask: Task<Void, Never>?
    private var querySourceTasks: [Task<Void, Never>] = []
    private var querySourcesGeneration: UInt64?
    private var queryGeneration: UInt64 = 0
    private var renderGeneration: UInt64 = 0
    private var currentQuery = ""
    private var queriedAt = Date()
    /// What had been opened when the query was typed. Its results keep their order however the history changes after that.
    private var selections: [SearchEntityID: SearchInteractionSignal] = [:]
    private var currentContext: UniversalSearchContext?
    private var browseSelectedModes: [String: UniversalSearchBrowseMode] {
        get {
            (userDefaults.dictionary(forKey: BROWSE_SELECTED_MODES_KEY) ?? [:]).compactMapValues {
                ($0 as? String).flatMap(UniversalSearchBrowseMode.init(rawValue:))
            }
        }
        set {
            userDefaults.set(newValue.mapValues(\.rawValue), forKey: BROWSE_SELECTED_MODES_KEY)
        }
    }
    /// The query whose results the list shows, which stays the earlier one until the first results of the typed one
    private var presentedQuery: String?
    private var lastAutocomplete: UniversalSearchAutocomplete?
    private var hasPresentedBrowseContent = false
    private var isStarted = false
    private var futuresRowsObservation: ObserveToken?
    private var shownFuturesRows: [String: FuturesRowValues] = [:]
    private var trendingFutures: [SearchDocument] = []

    public init(
        screen: UniversalSearchScreenViewController,
        coordinator: UniversalSearchCoordinator? = nil,
        indexService: UniversalSearchIndexService? = nil,
        presenter: UniversalSearchResultsPresenter? = nil,
        entityRegistry: WalletCoreSearchEntityRegistry = .init(),
        querySources: [any UniversalSearchQuerySource]? = nil,
        interactionStore: WalletCoreSearchInteractionStore = .shared,
        userDefaults: UserDefaults = .standard,
        perpsStore: PerpsStore = .shared,
        contextProvider: @escaping @MainActor () -> UniversalSearchContext = { WalletCoreUniversalSearchFactory.currentContext() },
        clearSearches: (@MainActor (_ accountID: String) -> Void)? = nil,
        // Without `@concurrent` in the type, Swift doesn't return to the main actor after the default check
        secretCheck: @escaping @concurrent @Sendable (String) async -> Bool = SearchSecret.isContained(in:)
    ) {
        let indexService = indexService ?? (coordinator == nil
            ? UniversalSearchFeatureFactory.sharedIndexService
            : nil)
        self.screen = screen
        self.coordinator = coordinator
            ?? indexService?.coordinator
            ?? UniversalSearchFeatureFactory.sharedCoordinator
        self.indexService = indexService
        self.presenter = presenter ?? UniversalSearchResultsPresenter(tokenResolver: { accountID, tokenId in
            TokenStore.getToken(tokenId: tokenId)
                ?? entityRegistry.token(accountID: accountID, tokenId: tokenId)
        })
        self.querySources = querySources ?? [
            UniversalSearchAgentConversationQuerySource(),
            WalletCoreAddressQuerySource(registry: entityRegistry),
        ] + UniversalSearchSourceAddons.hooks.all.flatMap { $0.makeQuerySources() }
        self.interactionStore = interactionStore
        self.userDefaults = userDefaults
        self.perpsStore = perpsStore
        self.contextProvider = contextProvider
        self.clearSearches = clearSearches ?? UniversalSearchBrowserHistorySource.clearSearches
        self.secretCheck = secretCheck

        screen.onSelect = { [weak self] item in
            guard let self else { return }
            if let lookup = failedLookupsByItemID[item.id] {
                retriesBySourceID.values.forEach { $0(lookup) }
                return
            }

            guard let route = routesByItemID[item.id] else { return }

            openingTask?.cancel()
            guard let text = route.sentText, SearchSecret.canBeContained(in: text) else {
                open(item, route: route)
                return
            }

            // A search or a page saved by an older version may hold a secret, which then stays closed
            openingTask = Task { [weak self] in
                guard let self, await !secretCheck(text), !Task.isCancelled else { return }
                open(item, route: route)
            }
        }
        screen.onHeaderAccessoryTap = { [weak self] section in
            guard let self else { return }
            if case .action = section.headerAccessory {
                clearRecentSearches()
            } else {
                toggleBrowseMode(for: section)
            }
        }
    }

    deinit {
        queryTask?.cancel()
        renderTask?.cancel()
        querySourceTasks.forEach { $0.cancel() }
    }

    /// `origin` is the section of the screen the search opened from, which stays until the search closes
    public func start(initialQuery: String = "", origin: SearchSectionID? = nil) {
        guard !isStarted else { return }
        isStarted = true
        self.origin = origin
        indexService?.add(observer: self)
        currentContext = contextProvider()
        updateQuery(initialQuery)
        observeFuturesRows()
        UniversalSearchPresentationAddons.hooks.all.forEach { $0.searchDidOpen() }
    }

    public func stop() {
        guard isStarted else { return }
        isStarted = false
        indexService?.remove(observer: self)
        futuresRowsObservation = nil
        shownFuturesRows = [:]
        trendingFutures = []
        queryTask?.cancel()
        renderTask?.cancel()
        querySourceTasks.forEach { $0.cancel() }
        queryTask = nil
        renderTask = nil
        querySourceTasks = []
        resetQueryState()
        let sourceIDs = querySources.map(\.sourceID)
        Task { [coordinator] in
            for sourceID in sourceIDs {
                await coordinator.remove(sourceID: sourceID)
            }
        }
    }

    public func updateQuery(_ text: String) {
        currentQuery = text
        queriedAt = Date()
        queryGeneration &+= 1
        let generation = queryGeneration
        queryTask?.cancel()
        renderTask?.cancel()
        querySourceTasks.forEach { $0.cancel() }
        querySourceTasks = []
        resetQueryState()
        shownFuturesRows = [:]

        let query = UniversalSearchQuery(text)
        trendingFutures = query.isEmpty ? readTrendingFutures() : []

        let context = contextProvider()
        selections = readSelections(for: context)
        let inputStartedAt = CFAbsoluteTimeGetCurrent()
        queryTask = Task { [weak self] in
            guard let self else { return }
            await removeQuerySourceSnapshots()
            guard generation == queryGeneration,
                  text == currentQuery,
                  context == contextProvider() else {
                return
            }
            if query.isEmpty {
                scheduleBrowse(
                    context: context,
                    queryGeneration: generation,
                    trigger: .input
                )
                return
            }
            try? await Task.sleep(for: .milliseconds(40))
            guard !Task.isCancelled else { return }
            scheduleSearch(
                text,
                context: context,
                queryGeneration: generation,
                trigger: .input,
                inputStartedAt: inputStartedAt
            )
        }
    }

    private func resetQueryState() {
        openingTask?.cancel()
        openingTask = nil
        querySourcesGeneration = nil
        routesByItemID = [:]
        failedLookupsByItemID = [:]
        lookupsBySourceID = [:]
        retriesBySourceID = [:]
        hasSecretQuery = false
    }

    private func refreshVisibleResults(for context: UniversalSearchContext) async {
        guard isStarted,
              context == currentContext else {
            return
        }

        if UniversalSearchQuery(currentQuery).isEmpty {
            scheduleBrowse(
                context: context,
                queryGeneration: queryGeneration,
                trigger: .sourceUpdate
            )
            return
        }

        scheduleSearch(
            currentQuery,
            context: context,
            queryGeneration: queryGeneration,
            trigger: .sourceUpdate,
            inputStartedAt: nil
        )
    }

    private func scheduleBrowse(
        context: UniversalSearchContext,
        queryGeneration: UInt64,
        trigger: BrowseTrigger
    ) {
        renderGeneration &+= 1
        let renderGeneration = renderGeneration
        renderTask?.cancel()
        renderTask = Task { [weak self] in
            if trigger.isSourceUpdate {
                try? await Task.sleep(for: .milliseconds(80))
                guard !Task.isCancelled else { return }
            }
            await self?.performBrowse(
                context: context,
                queryGeneration: queryGeneration,
                renderGeneration: renderGeneration,
                trigger: trigger
            )
        }
    }

    private func performBrowse(
        context: UniversalSearchContext,
        queryGeneration expectedQueryGeneration: UInt64,
        renderGeneration expectedRenderGeneration: UInt64,
        trigger: BrowseTrigger
    ) async {
        guard await coordinator.currentContext() == context else { return }
        let snapshot = await coordinator.browse()
        guard !Task.isCancelled,
              isStarted,
              expectedQueryGeneration == queryGeneration,
              expectedRenderGeneration == renderGeneration,
              UniversalSearchQuery(currentQuery).isEmpty,
              context == contextProvider() else {
            return
        }

        let presentation = presenter.browsePresentation(
            for: snapshot,
            trendingFutures: trendingFutures,
            selectedModes: browseSelectedModes,
            context: context
        )
        let hasContent = !presentation.sections.isEmpty
        let updateStyle: ResultsUpdateStyle = if hasContent, !hasPresentedBrowseContent {
            .diffable
        } else {
            trigger.updateStyle
        }
        hasPresentedBrowseContent = hasPresentedBrowseContent || hasContent
        apply(presentation, updateStyle: updateStyle)
    }

    private func scheduleSearch(
        _ text: String,
        context: UniversalSearchContext,
        queryGeneration: UInt64,
        trigger: QueryTrigger,
        inputStartedAt: CFAbsoluteTime?
    ) {
        renderGeneration &+= 1
        let renderGeneration = renderGeneration
        renderTask?.cancel()
        renderTask = Task { [weak self] in
            if trigger.isSourceUpdate {
                try? await Task.sleep(for: .milliseconds(80))
                guard !Task.isCancelled else { return }
            }
            await self?.performSearch(
                text,
                context: context,
                queryGeneration: queryGeneration,
                renderGeneration: renderGeneration,
                trigger: trigger,
                inputStartedAt: inputStartedAt
            )
        }
    }

    private func performSearch(
        _ text: String,
        context: UniversalSearchContext,
        queryGeneration expectedQueryGeneration: UInt64,
        renderGeneration expectedRenderGeneration: UInt64,
        trigger: QueryTrigger,
        inputStartedAt: CFAbsoluteTime?
    ) async {
        guard await coordinator.currentContext() == context else { return }
        let hasSecret = await secretCheck(text)
        guard !Task.isCancelled,
              expectedQueryGeneration == queryGeneration,
              context == contextProvider() else { return }

        hasSecretQuery = hasSecret
        let query = makeQuery(text)
        // The sources send the query out of the app. Their requests show as pending from the first results on.
        if !hasSecret {
            startQuerySources(query: query, context: context, generation: expectedQueryGeneration)
        }

        let actorSearchStartedAt = CFAbsoluteTimeGetCurrent()
        let snapshot = await coordinator.search(query, origin: origin, selections: selections, queriedAt: queriedAt)
        let actorSearchMilliseconds = elapsedMilliseconds(since: actorSearchStartedAt)
        guard !Task.isCancelled,
              expectedQueryGeneration == queryGeneration,
              expectedRenderGeneration == renderGeneration,
              text == currentQuery,
              context == contextProvider() else {
            return
        }

        let projectionStartedAt = CFAbsoluteTimeGetCurrent()
        let presentation = presenter.presentation(
            for: snapshot,
            lookups: lookupsBySourceID.values.reduce(into: [:]) { $0.merge($1) { state, _ in state } },
            origin: origin,
            context: context,
            hasSecret: hasSecret
        )
        let projectionMilliseconds = elapsedMilliseconds(since: projectionStartedAt)
        let transitionStartedAt = CFAbsoluteTimeGetCurrent()
        apply(
            presentation,
            updateStyle: trigger.updateStyle
        ) { [weak self] in
            guard let self,
                  expectedQueryGeneration == queryGeneration,
                  expectedRenderGeneration == renderGeneration else { return }
#if DEBUG
            let inputToVisibleMilliseconds = inputStartedAt.map(elapsedMilliseconds(since:))
            log.info(
                "query visible trigger=\(trigger.rawValue, .public) chars=\(text.count, .public) corpus=\(snapshot.corpusDocumentCount, .public) hits=\(snapshot.hits.count, .public) sections=\(presentation.sections.count, .public) engine_top=\(snapshot.hits.first?.id.rawValue ?? "none", .public) engine_match=\(String(describing: snapshot.hits.first?.match.kind), .public) engine_field=\(String(describing: snapshot.hits.first?.match.fieldKind), .public) visible_top=\(presentation.preselectedItemID ?? "none", .public) engine_ms=\(formatted(snapshot.engineElapsedMilliseconds), .public) actor_search_ms=\(formatted(actorSearchMilliseconds), .public) projection_ms=\(formatted(projectionMilliseconds), .public) transition_ms=\(formatted(elapsedMilliseconds(since: transitionStartedAt)), .public) input_to_visible_ms=\(formatted(inputToVisibleMilliseconds), .public)"
            )
#endif
        }
#if DEBUG
        let inputToScheduleMilliseconds = inputStartedAt.map(elapsedMilliseconds(since:))
        log.info(
            "query scheduled trigger=\(trigger.rawValue, .public) chars=\(text.count, .public) corpus=\(snapshot.corpusDocumentCount, .public) hits=\(snapshot.hits.count, .public) engine_top=\(snapshot.hits.first?.id.rawValue ?? "none", .public) visible_top=\(presentation.preselectedItemID ?? "none", .public) engine_ms=\(formatted(snapshot.engineElapsedMilliseconds), .public) actor_search_ms=\(formatted(actorSearchMilliseconds), .public) projection_ms=\(formatted(projectionMilliseconds), .public) input_to_schedule_ms=\(formatted(inputToScheduleMilliseconds), .public)"
        )
#endif
    }

    private func startQuerySources(
        query: UniversalSearchQuery,
        context: UniversalSearchContext,
        generation: UInt64
    ) {
        guard querySourcesGeneration != generation else { return }
        querySourcesGeneration = generation
        // A page or a link names what to open, and a query without words, such as `!!!`, has nothing to look for
        guard query.termCount > 0,
              [.words, .address].contains(UniversalSearchQueryTarget(query, intent: .init(query.trimmedText))) else { return }

        querySourceTasks = querySources.compactMap { source in
            guard let lookups = source.lookups(for: query, context: context) else { return nil }

            lookupsBySourceID[source.sourceID] = lookups.reduce(into: [:]) { $0[$1] = .loading }
            return Task { [weak self] in
                for await update in source.updates(for: query, context: context) {
                    guard let self, await apply(update, of: source, context: context, generation: generation) else { return }
                }
                self?.finish(source, context: context, generation: generation)
            }
        }
    }

    /// Returns whether the source may go on: a reply to an earlier query changes nothing, even if the same text is
    /// typed again
    private func apply(
        _ update: UniversalSearchQueryUpdate,
        of source: any UniversalSearchQuerySource,
        context: UniversalSearchContext,
        generation: UInt64
    ) async -> Bool {
        guard isCurrent(context: context, generation: generation), update.snapshot.sourceID == source.sourceID else {
            return false
        }

        let snapshot = stamped(update.snapshot, queryGeneration: generation)
        guard await coordinator.replace(snapshot, ifContext: context) else { return true }
        guard isCurrent(context: context, generation: generation) else {
            await coordinator.remove(sourceID: snapshot.sourceID, ifRevision: snapshot.revision)
            return false
        }

        lookupsBySourceID[source.sourceID] = update.lookups
        retriesBySourceID[source.sourceID] = update.retry
        scheduleSearch(
            currentQuery,
            context: context,
            queryGeneration: generation,
            trigger: .querySource,
            inputStartedAt: nil
        )
        return true
    }

    private func finish(_ source: any UniversalSearchQuerySource, context: UniversalSearchContext, generation: UInt64) {
        guard isCurrent(context: context, generation: generation),
              lookupsBySourceID[source.sourceID]?.isEmpty == false else { return }

        lookupsBySourceID[source.sourceID] = [:]
        scheduleSearch(
            currentQuery,
            context: context,
            queryGeneration: generation,
            trigger: .querySource,
            inputStartedAt: nil
        )
    }

    private func isCurrent(context: UniversalSearchContext, generation: UInt64) -> Bool {
        !Task.isCancelled && isStarted && generation == queryGeneration
            && context == contextProvider()
    }

    private func makeQuery(_ text: String) -> UniversalSearchQuery {
        guard case .openWebsite(let page, _) = UniversalSearchWebIntent(text) else { return UniversalSearchQuery(text) }

        return UniversalSearchQuery(text, identifier: WalletCorePageIdentity.canonicalURL(page))
    }

    private func removeQuerySourceSnapshots() async {
        for source in querySources {
            await coordinator.remove(sourceID: source.sourceID)
        }
    }

    private func readSelections(for context: UniversalSearchContext) -> [SearchEntityID: SearchInteractionSignal] {
        context.scopeID.map(interactionStore.selections(scopeID:)) ?? [:]
    }

    /// The identifiers of past searches hold their text, so the selections of them go as well
    private func clearRecentSearches() {
        guard let accountID = currentContext?.scopeID else { return }

        clearSearches(accountID)
        interactionStore.removeSelections(scopeID: accountID, where: UniversalSearchBrowserHistorySource.isSearchID)
        selections = selections.filter { !UniversalSearchBrowserHistorySource.isSearchID($0.key) }
    }

    private func open(_ item: UniversalSearchItem, route: UniversalSearchFeatureRoute) {
        if shouldRecordSelection(of: item, route: route), let accountID = contextProvider().scopeID {
            interactionStore.recordSelection(of: SearchEntityID(item.id), scopeID: accountID)
        }

        onSelectRoute?(route)
    }

    /// Only results that search found count, not its own actions, and nothing opened from a query with a secret
    private func shouldRecordSelection(of item: UniversalSearchItem, route: UniversalSearchFeatureRoute) -> Bool {
        if hasSecretQuery || item.id == UniversalSearchResultsPresenter.startAgentConversationItemID { return false }
        if case .tabSearch = route { return false }

        return switch item.content {
        case .askAgent, .google, .openWebsite, .prompt: false
        default: true
        }
    }

    private func toggleBrowseMode(for section: UniversalSearchSection) {
        guard UniversalSearchQuery(currentQuery).isEmpty,
              case .toggle(_, _, let selected) = section.headerAccessory else {
            return
        }
        browseSelectedModes[section.id] = selected == .primary ? .trending : .recent
        scheduleBrowse(
            context: contextProvider(),
            queryGeneration: queryGeneration,
            trigger: .modeToggle
        )
    }

    /// Live row values and trending order are read from `PerpsStore` outside the index
    private func observeFuturesRows() {
        futuresRowsObservation = observe { [weak self] in
            guard let self else { return }
            let rows = readFuturesRows()
            let trending = UniversalSearchQuery(currentQuery).isEmpty ? readTrendingFutures() : []
            guard rows != shownFuturesRows || trending != trendingFutures,
                  let context = currentContext else { return }
            shownFuturesRows = rows
            trendingFutures = trending
            Task { [weak self] in
                await self?.refreshVisibleResults(for: context)
            }
        }
    }

    private func readTrendingFutures() -> [SearchDocument] {
        UniversalSearchResultsPresenter.rankTrendingFutures(in: perpsStore.isSupported ? perpsStore.market : nil)
    }

    private func readFuturesRows() -> [String: FuturesRowValues] {
        guard perpsStore.isSupported else { return [:] }
        // Both are read even without futures rows, so the observation keeps tracking them
        _ = perpsStore.market
        let snapshots = perpsStore.snapshots
        var rows: [String: FuturesRowValues] = [:]
        for (itemID, route) in routesByItemID {
            guard case .futuresMarket(let accountID, let assetID) = route else { continue }
            rows[itemID] = FuturesRowValues(
                markPx: perpsStore.asset(id: assetID)?.context.markPx,
                position: snapshots[accountID]?.positions.first { $0.assetId == assetID }
            )
        }
        return rows
    }

    private func stamped(
        _ snapshot: UniversalSearchSourceSnapshot,
        queryGeneration: UInt64
    ) -> UniversalSearchSourceSnapshot {
        UniversalSearchSourceSnapshot(
            sourceID: snapshot.sourceID,
            authority: snapshot.authority,
            revision: "query:\(queryGeneration):\(snapshot.revision ?? "")",
            generatedAt: snapshot.generatedAt,
            expiresAt: snapshot.expiresAt,
            staleUntil: snapshot.staleUntil,
            documents: snapshot.documents,
            signalContributions: snapshot.signalContributions,
            lists: snapshot.lists
        )
    }

    private func apply(
        _ presentation: UniversalSearchPresentation,
        updateStyle: ResultsUpdateStyle,
        completion: (() -> Void)? = nil
    ) {
        routesByItemID = presentation.routesByItemID
        failedLookupsByItemID = presentation.failedLookupsByItemID
        shownFuturesRows = readFuturesRows()
        let autocomplete = autocomplete(for: presentation)
        if autocomplete != lastAutocomplete {
            lastAutocomplete = autocomplete
            onAutocompleteChange?(autocomplete)
        }

        let isNewQuery = currentQuery != presentedQuery
        presentedQuery = currentQuery
        screen.setSections(
            presentation.sections,
            preselectedItemID: presentation.preselectedItemID,
            animated: updateStyle.animatesDifferences,
            scrollsToTop: isNewQuery
        ) {
            completion?()
        }
    }

    private func autocomplete(
        for presentation: UniversalSearchPresentation
    ) -> UniversalSearchAutocomplete? {
        guard let preselectedItemID = presentation.preselectedItemID,
              let item = presentation.sections.lazy
                .flatMap(\.items)
                .first(where: { $0.id == preselectedItemID }) else {
            return nil
        }

        let typedText = currentQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !typedText.isEmpty else { return nil }
        switch item.content {
        case .askAgent(let query):
            return UniversalSearchAutocomplete(
                suggestion: query,
                actionTitle: lang("Ask Agent"),
                style: .agent
            )
        case .shortcut(let result):
            return standardAutocomplete(
                typedText: typedText,
                suggestion: result.title,
                actionTitle: lang("Open")
            )
        case .openWebsite(let result):
            return UniversalSearchAutocomplete(
                suggestion: typedText,
                actionTitle: result.subtitle
            )
        case .token(let result):
            let isFuturesMarket = if case .futuresMarket = presentation.routesByItemID[preselectedItemID] {
                true
            } else {
                false
            }
            return standardAutocomplete(
                typedText: typedText,
                suggestion: result.title,
                actionTitle: lang(isFuturesMarket ? "Open" : "Open Token")
            )
        case .collectible(let result):
            return standardAutocomplete(
                typedText: typedText,
                suggestion: result.title,
                actionTitle: lang("Open Collectible")
            )
        case .collection(let result):
            return standardAutocomplete(
                typedText: typedText,
                suggestion: result.title,
                actionTitle: lang("Open Collection")
            )
        case .app(let result):
            return standardAutocomplete(
                typedText: typedText,
                suggestion: result.title,
                actionTitle: lang("Open App")
            )
        case .wallet(let result):
            return standardAutocomplete(
                typedText: typedText,
                suggestion: result.title,
                actionTitle: lang("Open Wallet")
            )
        case .chat(let result):
            return standardAutocomplete(
                typedText: typedText,
                suggestion: result.title,
                actionTitle: lang("Open Chat")
            )
        case .recentSearch(let result):
            return standardAutocomplete(
                typedText: typedText,
                suggestion: result.title,
                actionTitle: lang("Search in Google")
            )
        case .site(let result):
            let domain = result.subtitle.components(separatedBy: " · ").first ?? result.subtitle
            return standardAutocomplete(
                typedText: typedText,
                suggestion: domain,
                actionTitle: result.title
            )
        case .google, .prompt, .loading, .note:
            return nil
        }
    }

    private func standardAutocomplete(
        typedText: String,
        suggestion: String,
        actionTitle: String
    ) -> UniversalSearchAutocomplete? {
        guard suggestion.range(
            of: typedText,
            options: [.anchored, .caseInsensitive, .diacriticInsensitive]
        ) != nil else {
            return nil
        }
        return UniversalSearchAutocomplete(
            suggestion: suggestion,
            actionTitle: actionTitle
        )
    }

    private func elapsedMilliseconds(since startedAt: CFAbsoluteTime) -> Double {
        (CFAbsoluteTimeGetCurrent() - startedAt) * 1_000
    }

    private func formatted(_ value: Double?) -> String {
        value.map { String(format: "%.2f", $0) } ?? "n/a"
    }
}

private struct FuturesRowValues: Equatable {
    let markPx: String?
    let position: ApiPerpsAccountPosition?
}

extension UniversalSearchFeatureSession: UniversalSearchIndexServiceObserver {
    func universalSearchIndexService(
        _: UniversalSearchIndexService,
        didUpdate update: UniversalSearchIndexUpdate
    ) {
        guard isStarted else { return }
        if currentContext != update.context {
            currentContext = update.context
            hasPresentedBrowseContent = false
            // The requests for the previous wallet's results end, and the next search starts them again
            querySourceTasks.forEach { $0.cancel() }
            querySourceTasks = []
            resetQueryState()
            selections = readSelections(for: update.context)
            apply(.empty, updateStyle: .none)
        }
        switch update.kind {
        case .source, .documentRemoved:
            break
        case .contextChanged, .completed:
            return
        }
        Task { [weak self] in
            await self?.refreshVisibleResults(for: update.context)
        }
    }
}
