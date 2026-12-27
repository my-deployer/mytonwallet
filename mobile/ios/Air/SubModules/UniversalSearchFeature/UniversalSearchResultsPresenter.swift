import UIComponents
import UIKit
import UIUniversalSearch
import UniversalSearchCore
import UniversalSearchWalletCore
import WalletContext
import WalletCore
import WalletCoreTypes

@MainActor
public struct UniversalSearchResultsPresenter {
    static let startAgentConversationItemID = "agent-chat:start"

    public typealias Resolver = @MainActor (
        SearchDocument,
        UniversalSearchContext
    ) -> UniversalSearchResolvedResult?
    public typealias TokenResolver = @MainActor (
        String,
        String
    ) -> ApiToken?
    public typealias TokenBalanceResolver = @MainActor (
        String,
        String
    ) -> MTokenBalance?

    private let resolver: Resolver

    public init() {
        self.init(tokenResolver: { _, tokenId in
            TokenStore.getToken(tokenId: tokenId)
        })
    }

    public init(tokenResolver: @escaping TokenResolver) {
        self.init(
            tokenResolver: tokenResolver,
            tokenBalanceResolver: { accountID, tokenId in
                BalanceDataStore.walletTokensData(accountId: accountID)?
                    .allTokenBalances
                    .first { $0.tokenId == tokenId && !$0.isStaking }
                    ?? _BalancesStore.liveValue.getAccountBalances(accountId: accountID)[tokenId]
                    .map { MTokenBalance(tokenId: tokenId, balance: $0, isStaking: false) }
            }
        )
    }

    public init(
        tokenResolver: @escaping TokenResolver,
        tokenBalanceResolver: @escaping TokenBalanceResolver
    ) {
        self.resolver = { document, context in
            Self.resolveLiveResult(
                document,
                context: context,
                tokenResolver: tokenResolver,
                tokenBalanceResolver: tokenBalanceResolver
            )
        }
    }

    public init(resolver: @escaping Resolver) {
        self.resolver = resolver
    }

    /// A query that `hasSecret` gets no row that sends it out of the app, and a note tells why. `origin` is the section
    /// of the screen the search opened from.
    public func presentation(
        for snapshot: UniversalSearchResultSnapshot,
        lookups: [SearchLookup: SearchLookupState] = [:],
        origin: SearchSectionID? = nil,
        context: UniversalSearchContext,
        hasSecret: Bool = false
    ) -> UniversalSearchPresentation {
        let query = snapshot.query
        guard !query.isEmpty else { return .empty }

        let intent = hasSecret ? nil : UniversalSearchWebIntent(query.trimmedText)
        let target = UniversalSearchQueryTarget(query, intent: intent)
        let results = switch intent {
        case .openWebsite(let page, _): snapshot.filter { $0.opens(page) }
        case .openInApp: snapshot.filter { _ in false }
        case .searchGoogle, nil: snapshot
        }

        var resultsByID: [SearchEntityID: UniversalSearchResolvedResult?] = [:]
        func resolve(_ document: SearchDocument) -> UniversalSearchResolvedResult? {
            if let result = resultsByID[document.id] { return result }

            var result = resolver(document, context)
            if case .openWebsite(let page, _) = intent { result = result?.opening(page) }
            resultsByID[document.id] = .some(result)
            return result
        }

        let addons = target == .words || target == .address ? UniversalSearchPresentationAddons.hooks.all : []
        let composition = UniversalSearchComposer(addonSectionIDs: addons.map(\.sectionID)) { resolve($0) != nil }.compose(
            results,
            target: target,
            lookups: lookups,
            origin: origin,
            hasSecret: hasSecret
        )

        var builder = UniversalSearchPresentationBuilder(
            query: query.trimmedText,
            hasBestMatch: composition.bestMatch != nil
        )
        switch composition.bestMatch {
        case .document(let document):
            builder.append(
                resolve(document).map { [$0] } ?? [],
                id: "top-hit",
                title: topHitTitle(for: document),
                headerAccessory: clearAction(for: [document])
            )
        case .loading(let lookup):
            builder.appendLoading(lookup, id: "top-hit", title: lang(lookup == .token ? "Token" : "View Wallet"))
        case .link:
            if let intent { builder.append(makeLinkResult(intent), id: "open-link", title: linkTitle(intent)) }
        case .askAgent:
            builder.appendAskAgent()
        case nil:
            break
        }

        for section in composition.sections {
            var results = section.documents.compactMap(resolve)
            if !results.isEmpty, !hasSecret,
               let footer = addons.first(where: { $0.sectionID == section.id })?.makeSectionFooter(query.trimmedText) {
                results.append(footer)
            }

            builder.append(
                results,
                id: section.id.rawValue,
                title: sectionTitle(for: section),
                headerAccessory: clearAction(for: section.documents),
                rowHeight: section.id == .actions ? 52 : 56,
                lookup: section.lookup,
                lookupState: section.lookupState
            )
        }

        if hasSecret {
            builder.appendSecretNote()
        } else {
            if composition.bestMatch != .askAgent { builder.appendAskAgent() }
            if target != .appLink { builder.appendGoogle() }
        }

        return builder.build(defaultAction: composition.defaultAction)
    }

    public func browsePresentation(
        for snapshot: UniversalSearchBrowseSnapshot,
        trendingFutures: [SearchDocument] = [],
        selectedModes: [String: UniversalSearchBrowseMode] = [:],
        context: UniversalSearchContext
    ) -> UniversalSearchPresentation {
        func resolve(
            _ documents: [SearchDocument],
            limit: Int = UniversalSearchComposer.maximumSectionResults
        ) -> [UniversalSearchResolvedResult] {
            var results: [UniversalSearchResolvedResult] = []
            for document in documents where results.count < limit {
                if let result = resolver(document, context) { results.append(result) }
            }

            return results
        }

        var routesByItemID: [String: UniversalSearchFeatureRoute] = [:]
        var sections = [makeChatsSection(
            recentConversations: resolve(snapshot.documents(in: .chats, for: .recent)),
            suggestions: resolve(
                snapshot.documents(in: .chats, for: .trending),
                limit: UniversalSearchAgentSuggestionSource.maximumSuggestions
            ),
            preferredMode: selectedModes[SearchSectionID.chats.rawValue],
            routesByItemID: &routesByItemID
        )]

        let groups: [(id: SearchSectionID, title: String)] = [
            (.tokens, lang("Tokens and Stocks")),
            (.apps, lang("Apps")),
            (.futures, lang("Futures")),
        ] + UniversalSearchPresentationAddons.hooks.all.map { ($0.sectionID, $0.sectionTitle()) }
        for group in groups {
            let recent = resolve(snapshot.documents(in: group.id, for: .recent))
            let trending = resolve(group.id == .futures ? trendingFutures : snapshot.documents(in: group.id, for: .trending))
            guard !recent.isEmpty || !trending.isEmpty else { continue }

            let preferredMode = selectedModes[group.id.rawValue] ?? .recent
            let selectedMode: UniversalSearchBrowseMode = switch preferredMode {
            case .recent: recent.isEmpty ? .trending : .recent
            case .trending: trending.isEmpty ? .recent : .trending
            }
            let selectedResults = selectedMode == .recent ? recent : trending
            let selectedItems = selectedResults.map(\.item)
            for result in selectedResults {
                routesByItemID[result.item.id] = result.route
            }
            let headerAccessory: UniversalSearchSection.HeaderAccessory = if recent.isEmpty {
                .text(lang("Trending"))
            } else if trending.isEmpty {
                .text(lang("$universal_search_recent"))
            } else {
                .toggle(
                    primary: lang("$universal_search_recent"),
                    secondary: lang("Trending"),
                    selected: selectedMode == .recent ? .primary : .secondary
                )
            }
            sections.append(UniversalSearchSection(
                id: group.id.rawValue,
                title: group.title,
                headerAccessory: headerAccessory,
                layout: selectedItems.count > UniversalSearchPresentationBuilder.rowsPerPage
                    ? .paged(rowsPerPage: UniversalSearchPresentationBuilder.rowsPerPage)
                    : .list,
                showsLeadingSeparator: !sections.isEmpty,
                items: selectedItems
            ))
        }

        return UniversalSearchPresentation(
            sections: sections,
            preselectedItemID: nil,
            routesByItemID: routesByItemID
        )
    }

    static func rankTrendingFutures(in market: ApiPerpsMarketSnapshot?) -> [SearchDocument] {
        var seenAssetIDs = Set<String>()
        let volumes = (market?.assets ?? []).compactMap { asset -> (id: String, volume: Double)? in
            guard seenAssetIDs.insert(asset.id).inserted,
                  let volume = asset.context.dayNtlVlm.flatMap(Double.init),
                  volume.isFinite, volume > 0 else { return nil }
            return (asset.id, volume)
        }
        return volumes
            .sorted { lhs, rhs in
                lhs.volume == rhs.volume
                    ? WalletCoreFuturesSearchSource.entityID(assetID: lhs.id) < WalletCoreFuturesSearchSource.entityID(assetID: rhs.id)
                    : lhs.volume > rhs.volume
            }
            .prefix(UniversalSearchComposer.maximumSectionResults)
            .map { asset in
                SearchDocument(
                    id: WalletCoreFuturesSearchSource.entityID(assetID: asset.id),
                    kind: .futuresMarket,
                    fields: [],
                    attributes: [SearchAttribute(key: WalletCoreSearchAttributeKey.futuresAssetID, value: asset.id)]
                )
            }
    }

    /// Agent chats and suggestions share one section whose header switches between them. Without chats,
    /// Recent offers to start one and Suggest is shown until a mode is chosen.
    private func makeChatsSection(
        recentConversations: [UniversalSearchResolvedResult],
        suggestions: [UniversalSearchResolvedResult],
        preferredMode: UniversalSearchBrowseMode?,
        routesByItemID: inout [String: UniversalSearchFeatureRoute]
    ) -> UniversalSearchSection {
        let conversations = recentConversations.isEmpty
            ? [startAgentConversationResult()]
            : recentConversations
        let selectedMode: UniversalSearchBrowseMode = if suggestions.isEmpty {
            .recent
        } else {
            preferredMode ?? (recentConversations.isEmpty ? .trending : .recent)
        }
        let selectedResults = selectedMode == .recent ? conversations : suggestions
        for result in selectedResults {
            routesByItemID[result.item.id] = result.route
        }
        let headerAccessory: UniversalSearchSection.HeaderAccessory? = if !suggestions.isEmpty {
            .toggle(
                primary: lang("$universal_search_recent"),
                secondary: lang("Suggest"),
                selected: selectedMode == .recent ? .primary : .secondary
            )
        } else if !recentConversations.isEmpty {
            .text(lang("$universal_search_recent"))
        } else {
            nil
        }
        let layout: UniversalSearchSection.Layout = if selectedMode == .trending {
            .promptPages(rowsPerPage: UniversalSearchPresentationBuilder.rowsPerPage)
        } else if conversations.count > UniversalSearchPresentationBuilder.rowsPerPage {
            .paged(rowsPerPage: UniversalSearchPresentationBuilder.rowsPerPage)
        } else {
            .list
        }
        return UniversalSearchSection(
            id: SearchSectionID.chats.rawValue,
            title: lang("Chats"),
            headerAccessory: headerAccessory,
            layout: layout,
            showsLeadingSeparator: false,
            items: selectedResults.map(\.item)
        )
    }

    private func startAgentConversationResult() -> UniversalSearchResolvedResult {
        UniversalSearchResolvedResult(
            item: UniversalSearchItem(
                id: Self.startAgentConversationItemID,
                content: .chat(UniversalSearchChatResult(
                    title: lang("Ask Agent"),
                    subtitle: lang("$universal_search_start_conversation")
                ))
            ),
            route: .agent(query: nil)
        )
    }

    /// Clears every past search from the header of any section that shows one
    private func clearAction(for documents: [SearchDocument]) -> UniversalSearchSection.HeaderAccessory? {
        documents.contains { $0.kind == .webSearchHistory } ? .action(lang("Clear All")) : nil
    }

    private func topHitTitle(for document: SearchDocument) -> String {
        switch document.kind {
        case .token:
            lang("Token")
        case .stock:
            lang("Stock")
        case .collectible:
            lang("Collectible")
        case .collection:
            lang("Collection")
        case .application:
            lang("App")
        case .futuresMarket:
            lang("Futures")
        case .addonItem:
            UniversalSearchPresentationAddons.addon(for: document.addonSectionID)?.sectionTitle() ?? ""
        case .wallet where document.signals.traits.contains(.external):
            lang("View Wallet")
        case .wallet:
            lang("Wallet")
        case .agentChat:
            lang("Recent Chat")
        case .walletAction:
            lang("Action")
        case .setting:
            lang("Settings")
        case .site:
            lang("Site")
        case .webSearchHistory:
            lang("Recent Search")
        default:
            ""
        }
    }

    private func sectionTitle(for section: UniversalSearchComposition.Section) -> String {
        switch section.id {
        case .chats: lang("Chats")
        case .tokens: lang("Tokens and Stocks")
        case .collectibles: lang("Collectibles")
        case .apps: lang("Apps")
        case .futures: lang("Futures")
        // Without saved wallets the section holds only the check of the typed address
        case .wallets: section.documents.isEmpty ? lang("View Wallet") : lang("Wallets")
        case .actions: lang("Actions")
        case .settings: lang("Settings")
        case .recentSearches: lang("Recent Searches")
        case .sites: lang("Sites")
        default: UniversalSearchPresentationAddons.addon(for: section.id)?.sectionTitle() ?? ""
        }
    }

    private func linkTitle(_ intent: UniversalSearchWebIntent) -> String {
        if case .openInApp = intent { lang("Open in App") } else { lang("Open Website") }
    }

    private func makeLinkResult(_ intent: UniversalSearchWebIntent) -> [UniversalSearchResolvedResult] {
        let (url, title, route): (URL, String, UniversalSearchFeatureRoute)
        switch intent {
        case .openWebsite(let page, let displayText): (url, title, route) = (page, displayText, .website(url: page, title: nil))
        case .openInApp(let link): (url, title, route) = (link, link.absoluteString, .appLink(link))
        case .searchGoogle: return []
        }

        return [UniversalSearchResolvedResult(
            item: UniversalSearchItem(
                id: UniversalSearchPresentationBuilder.linkItemID(url),
                content: .openWebsite(UniversalSearchSiteResult(title: title, subtitle: linkTitle(intent)))
            ),
            route: route
        )]
    }

    private static func resolveLiveResult(
        _ document: SearchDocument,
        context: UniversalSearchContext,
        tokenResolver: TokenResolver,
        tokenBalanceResolver: TokenBalanceResolver
    ) -> UniversalSearchResolvedResult? {
        switch document.kind {
        case .walletAction, .setting:
            resolveAppEntry(document, context: context)
        case .token, .stock:
            resolveToken(
                document,
                context: context,
                tokenResolver: tokenResolver,
                tokenBalanceResolver: tokenBalanceResolver
            )
        case .collectible:
            resolveCollectible(document, context: context)
        case .collection:
            resolveCollection(document, context: context)
        case .application:
            resolveApplication(document)
        case .futuresMarket:
            resolveFuturesMarket(document, context: context)
        case .addonItem:
            UniversalSearchPresentationAddons.addon(for: document.addonSectionID)?.resolve(document, context)
        case .wallet:
            if document.signals.traits.contains(.external) {
                resolveExternalWallet(document)
            } else {
                resolveWallet(document)
            }
        case .agentChat:
            resolveAgentChat(document)
        case .agentAction:
            resolveAgentSuggestion(document)
        case .site:
            resolveSite(document)
        case .webSearchHistory:
            resolveWebSearchHistory(document)
        default:
            nil
        }
    }

    private static func resolveAgentChat(
        _ document: SearchDocument
    ) -> UniversalSearchResolvedResult? {
        guard let title = document.attributeValue(for: UniversalSearchFeatureAttributeKey.title),
              let subtitle = document.attributeValue(for: UniversalSearchFeatureAttributeKey.subtitle),
              let threadJSON = document.attributeValue(for: UniversalSearchFeatureAttributeKey.agentThread),
              let thread = try? JSONDecoder().decode(
                  ApiAgentV2ThreadSummary.self,
                  from: Data(threadJSON.utf8)
              ),
              document.id == UniversalSearchAgentConversationSource.entityID(threadID: thread.id) else {
            return nil
        }
        return UniversalSearchResolvedResult(
            item: UniversalSearchItem(
                id: document.id.rawValue,
                content: .chat(UniversalSearchChatResult(
                    title: title,
                    subtitle: subtitle,
                    icon: thread.icon?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
                ))
            ),
            route: .agentThread(thread)
        )
    }

    private static func resolveAppEntry(
        _ document: SearchDocument,
        context: UniversalSearchContext
    ) -> UniversalSearchResolvedResult? {
        guard let accountID = context.scopeID,
              accountID == AccountStore.accountId,
              let account = AccountStore.accountsById[accountID],
              let entry = UniversalSearchAppEntries.available(in: .current(account: account))
                .first(where: { $0.id == document.id.rawValue }),
              let image = UniversalSearchAppEntryIcon.image(for: entry) else { return nil }
        return UniversalSearchResolvedResult(
            item: UniversalSearchItem(
                id: entry.id,
                content: .shortcut(UniversalSearchShortcutResult(
                    icon: UniversalSearchIcon(.init(image: image, shape: .square)),
                    title: lang(entry.titleKey),
                    subtitle: entry.subtitleKey.map { lang($0) }
                ))
            ),
            route: entry.route
        )
    }

    private static func resolveAgentSuggestion(
        _ document: SearchDocument
    ) -> UniversalSearchResolvedResult? {
        if document.id == UniversalSearchAgentSuggestionSource.supportID {
            return UniversalSearchResolvedResult(
                item: UniversalSearchItem(
                    id: document.id.rawValue,
                    content: .prompt(.init(text: lang("$agent_support_contact")))
                ),
                route: .agentSupport
            )
        }
        guard let title = document.attributeValue(for: UniversalSearchFeatureAttributeKey.title),
              let prompt = document.attributeValue(for: UniversalSearchFeatureAttributeKey.query),
              let hintID = document.attributeValue(for: UniversalSearchFeatureAttributeKey.agentHintID),
              let catalogVersion = document.attributeValue(for: UniversalSearchFeatureAttributeKey.agentHintCatalogVersion) else {
            return nil
        }
        return UniversalSearchResolvedResult(
            item: UniversalSearchItem(
                id: document.id.rawValue,
                content: .prompt(UniversalSearchPrompt(text: title))
            ),
            route: .agent(query: prompt, entryPoint: .emptyState(hintId: hintID, catalogVersion: catalogVersion))
        )
    }

    private static func resolveSite(
        _ document: SearchDocument
    ) -> UniversalSearchResolvedResult? {
        guard let title = document.attributeValue(for: UniversalSearchFeatureAttributeKey.title),
              let urlString = document.attributeValue(for: WalletCoreSearchAttributeKey.url),
              let url = URL(string: urlString) else {
            return nil
        }
        let host = url.host(percentEncoded: false) ?? url.host ?? urlString
        let subtitle = historySubtitle(
            prefix: host,
            dateString: document.attributeValue(for: UniversalSearchFeatureAttributeKey.updatedAt)
        )
        return UniversalSearchResolvedResult(
            item: UniversalSearchItem(
                id: document.id.rawValue,
                content: .site(UniversalSearchSiteResult(title: title, subtitle: subtitle))
            ),
            route: .website(url: url, title: title)
        )
    }

    private static func resolveWebSearchHistory(
        _ document: SearchDocument
    ) -> UniversalSearchResolvedResult? {
        guard let query = document.attributeValue(for: UniversalSearchFeatureAttributeKey.query) else {
            return nil
        }
        return UniversalSearchResolvedResult(
            item: UniversalSearchItem(
                id: document.id.rawValue,
                content: .recentSearch(UniversalSearchHistoryResult(
                    title: query,
                    subtitle: historySubtitle(
                        prefix: lang("Google"),
                        dateString: document.attributeValue(
                            for: UniversalSearchFeatureAttributeKey.updatedAt
                        )
                    )
                ))
            ),
            route: .google(query: query)
        )
    }

    private static func historySubtitle(prefix: String, dateString: String?) -> String {
        guard let dateString,
              let date = ISO8601DateFormatter().date(from: dateString) else {
            return prefix
        }
        let formatter = RelativeDateTimeFormatter()
        formatter.dateTimeStyle = .named
        formatter.unitsStyle = .full
        return "\(prefix) · \(formatter.localizedString(for: date, relativeTo: Date()))"
    }

    private static func resolveToken(
        _ document: SearchDocument,
        context: UniversalSearchContext,
        tokenResolver: TokenResolver,
        tokenBalanceResolver: TokenBalanceResolver
    ) -> UniversalSearchResolvedResult? {
        guard let accountID = context.scopeID,
              let tokenId = document.attributeValue(for: WalletCoreSearchAttributeKey.tokenId),
              let token = tokenResolver(accountID, tokenId) else {
            return nil
        }

        let balance = tokenBalanceResolver(accountID, tokenId)
            ?? MTokenBalance(tokenId: tokenId, balance: 0, isStaking: false)
        let price = token.price.map {
            BaseCurrencyAmount.fromDouble($0, TokenStore.baseCurrency)
                .formatted(.baseCurrencyEquivalent, roundHalfUp: true)
        } ?? " "
        let amount = TokenAmount(balance.balance, token).formatted(.defaultAdaptive, roundHalfUp: false)
        let balanceValue = balance.toBaseCurrency.map {
            BaseCurrencyAmount.fromDouble($0, TokenStore.baseCurrency)
                .formatted(.baseCurrencyEquivalent, roundHalfUp: true)
        }
        let icon = UniversalSearchIcon { iconView in
            iconView.config(
                with: token,
                isStaking: false,
                isWalletView: false,
                stakingAccessory: nil,
                shouldShowChain: !token.isNative
            )
        }
        let item = UniversalSearchItem(
            id: document.id.rawValue,
            content: .token(UniversalSearchTokenResult(
                icon: icon,
                title: token.displayName(strippingLabelWhenShown: true),
                badge: token.label?.nilIfEmpty,
                badgeStyle: token.isRwaStock ? .stock : .regular,
                price: price,
                amount: amount,
                isAmountSensitive: true,
                balanceValue: balanceValue
            ))
        )
        return UniversalSearchResolvedResult(
            item: item,
            route: .token(accountID: accountID, token: token)
        )
    }

    private static func resolveFuturesMarket(
        _ document: SearchDocument,
        context: UniversalSearchContext
    ) -> UniversalSearchResolvedResult? {
        guard let accountID = context.scopeID,
              let account = AccountStore.accountsById[accountID],
              PerpsAvailability.canRead(account),
              let assetID = document.attributeValue(for: WalletCoreSearchAttributeKey.futuresAssetID),
              let asset = PerpsStore.shared.asset(id: assetID) else {
            return nil
        }

        let token = PerpsFormatting.token(asset)
        let position = PerpsStore.shared.snapshots[accountID]?.positions.first { $0.assetId == assetID }
        let icon = UniversalSearchIcon { iconView in
            iconView.config(
                with: token,
                isStaking: false,
                isWalletView: false,
                stakingAccessory: nil,
                shouldShowChain: false
            )
        }
        let item = UniversalSearchItem(
            id: document.id.rawValue,
            content: .token(UniversalSearchTokenResult(
                icon: icon,
                title: token.displayName(strippingLabelWhenShown: true),
                badge: token.isRwaStock ? token.label : nil,
                price: PerpsFormatting.baseCurrencyText(asset.context.markPx),
                amount: position.map {
                    "\(lang($0.side == .long ? "Long" : "Short")) \($0.raw.leverage.value)x"
                } ?? asset.symbol,
                balanceValue: position.map { PerpsFormatting.positionValueText($0.equity) }
            ))
        )
        return UniversalSearchResolvedResult(
            item: item,
            route: .futuresMarket(accountID: accountID, assetID: assetID)
        )
    }

    private static func resolveCollectible(
        _ document: SearchDocument,
        context: UniversalSearchContext
    ) -> UniversalSearchResolvedResult? {
        guard let accountID = document.attributeValue(
            for: WalletCoreSearchAttributeKey.accountID
        ) ?? context.scopeID,
              let chainValue = document.attributeValue(for: WalletCoreSearchAttributeKey.chain),
              let chain = ApiChain(rawValue: chainValue),
              let address = document.attributeValue(for: WalletCoreSearchAttributeKey.address),
              let displayNft = NftStore.getNft(accountId: accountID, nftId: ApiNft.id(chain: chain, address: address)),
              !displayNft.shouldHide,
              displayNft.nft.chain == chain,
              displayNft.nft.address == address else {
            return nil
        }
        let nft = displayNft.nft

        let title = nft.name?.nilIfEmpty ?? lang("NFT")
        let imageURL = document.attributeValue(for: WalletCoreSearchAttributeKey.iconURL)
            .flatMap(URL.init(string:))
        let icon = remoteIcon(url: imageURL, title: title, shape: .roundedSquare)
        let item = UniversalSearchItem(
            id: document.id.rawValue,
            content: .collectible(UniversalSearchCollectibleResult(
                icon: icon,
                title: title,
                subtitle: lang("NFT")
            ))
        )
        return UniversalSearchResolvedResult(
            item: item,
            route: .collectible(accountID: accountID, nft: nft)
        )
    }

    private static func resolveCollection(
        _ document: SearchDocument,
        context: UniversalSearchContext
    ) -> UniversalSearchResolvedResult? {
        guard let accountID = document.attributeValue(
            for: WalletCoreSearchAttributeKey.accountID
        ) ?? context.scopeID,
              let chainValue = document.attributeValue(for: WalletCoreSearchAttributeKey.chain),
              let chain = ApiChain(rawValue: chainValue),
              let address = document.attributeValue(for: WalletCoreSearchAttributeKey.address),
              let title = document.fieldValue(for: .title) else {
            return nil
        }

        let collection = NftCollection(chain: chain, address: address, name: title)
        let item = UniversalSearchItem(
            id: document.id.rawValue,
            content: .collection(UniversalSearchCollectionResult(
                title: title,
                subtitle: lang("Collection")
            ))
        )
        return UniversalSearchResolvedResult(
            item: item,
            route: .collection(accountID: accountID, collection: collection)
        )
    }

    private static func resolveApplication(
        _ document: SearchDocument
    ) -> UniversalSearchResolvedResult? {
        guard let title = document.fieldValue(for: .title),
              let urlString = document.attributeValue(for: WalletCoreSearchAttributeKey.url),
              let url = URL(string: urlString) else {
            return nil
        }

        let imageURL = document.attributeValue(for: WalletCoreSearchAttributeKey.iconURL)
        let host = url.host(percentEncoded: false) ?? url.host ?? urlString
        let item = UniversalSearchItem(
            id: document.id.rawValue,
            content: .app(UniversalSearchAppResult(
                icon: UniversalSearchIcon { iconView in
                    iconView.config(withDappIconURL: imageURL)
                },
                title: title,
                subtitle: host,
                showsTelegramBadge: host.hasSuffix(".t.me") || host == "t.me",
                actionTitle: lang("Open")
            ))
        )
        return UniversalSearchResolvedResult(
            item: item,
            route: .application(
                url: url,
                title: title,
                opensExternally: document.attributeValue(
                    for: WalletCoreSearchAttributeKey.opensExternally
                ) == "true"
            )
        )
    }

    private static func resolveWallet(
        _ document: SearchDocument
    ) -> UniversalSearchResolvedResult? {
        guard let accountID = document.attributeValue(for: WalletCoreSearchAttributeKey.accountID),
              let account = AccountStore.accountsById[accountID] else {
            return nil
        }

        let balance = BalanceDataStore.balanceTotals(accountId: accountID)?
            .totalBalance
            .formatted(.baseCurrencyEquivalent, roundHalfUp: true)
        let subtitle = balance
            ?? account.orderedChains.first?.1.domain?.nilIfEmpty
            ?? formatStartEndAddress(account.firstAddress)
        let icon = UniversalSearchIcon { iconView in
            iconView.config(with: account)
        }
        let item = UniversalSearchItem(
            id: document.id.rawValue,
            content: .wallet(UniversalSearchWalletResult(
                icon: icon,
                title: account.displayName,
                subtitle: subtitle,
                isSubtitleSensitive: balance != nil
            ))
        )
        return UniversalSearchResolvedResult(item: item, route: .wallet(account))
    }

    private static func resolveExternalWallet(
        _ document: SearchDocument
    ) -> UniversalSearchResolvedResult? {
        guard let networkValue = document.attributeValue(
                  for: WalletCoreSearchAttributeKey.network
              ),
              let network = ApiNetwork(rawValue: networkValue),
              let chainValue = document.attributeValue(
                  for: WalletCoreSearchAttributeKey.chain
              ),
              let chain = ApiChain(rawValue: chainValue),
              let compatibleChains = document.attributeValue(
                  for: WalletCoreSearchAttributeKey.compatibleChains
              ),
              let input = document.attributeValue(
                  for: WalletCoreSearchAttributeKey.inputAddressOrDomain
              ),
              let address = document.attributeValue(
                  for: WalletCoreSearchAttributeKey.address
              ) else {
            return nil
        }

        let addressName = document.attributeValue(
            for: WalletCoreSearchAttributeKey.addressName
        )?.nilIfEmpty
        let domain = document.attributeValue(
            for: WalletCoreSearchAttributeKey.domain
        )?.nilIfEmpty
        let title = addressName ?? domain ?? formatStartEndAddress(address)
        let subtitle: String
        if addressName != nil, let domain {
            subtitle = "\(domain) • \(formatStartEndAddress(address))"
        } else if addressName != nil || domain != nil {
            subtitle = formatStartEndAddress(address)
        } else {
            subtitle = chain.title
        }

        let icon: UniversalSearchIcon
        if let addressName {
            let placeholder = MAccount(
                id: document.id.rawValue,
                title: addressName,
                type: .view,
                byChain: [chain: AccountChain(address: address)],
                isTemporary: true
            )
            icon = UniversalSearchIcon { iconView in
                iconView.config(with: placeholder)
            }
        } else {
            icon = UniversalSearchIcon(UniversalSearchIconConfiguration(
                image: chain.image,
                shape: .roundedSquare
            ))
        }
        let item = UniversalSearchItem(
            id: document.id.rawValue,
            content: .wallet(UniversalSearchWalletResult(
                icon: icon,
                title: title,
                subtitle: subtitle
            ))
        )
        return UniversalSearchResolvedResult(
            item: item,
            route: .externalWallet(
                network: network,
                addressOrDomainByChain: Dictionary(
                    uniqueKeysWithValues: compatibleChains.split(separator: ",").map { (String($0), input) }
                )
            )
        )
    }

    private static func remoteIcon(
        url: URL?,
        title: String,
        shape: UniversalSearchIconConfiguration.Shape
    ) -> UniversalSearchIcon {
        let initials = title.trimmingCharacters(in: .whitespacesAndNewlines)
            .prefix(1)
            .uppercased()
        return UniversalSearchIcon { iconView in
            iconView.config(
                withRemoteImageURL: url,
                placeholder: UniversalSearchIconConfiguration(
                    initials: initials,
                    backgroundColor: AirTintColor.withAlphaComponent(0.65),
                    shape: shape,
                    initialsFont: UIFont.roundedNative(ofSize: 10, weight: .bold)
                )
            )
        }
    }
}

extension UniversalSearchQueryTarget {
    init(_ query: UniversalSearchQuery, intent: UniversalSearchWebIntent?) {
        self = switch intent {
        case .openWebsite: .page
        case .openInApp: .appLink
        case .searchGoogle, nil: WalletCoreAddressQuerySource.isAddress(query.trimmedText) ? .address : .words
        }
    }
}

private extension SearchDocument {
    func fieldValue(for kind: SearchFieldKind) -> String? {
        fields.first { $0.kind == kind }?.value
    }

    func opens(_ page: URL) -> Bool {
        guard let identifier = WalletCorePageIdentity.canonicalURL(page) else { return false }

        return (kind == .application || kind == .site)
            && fields.contains { $0.kind == .identifier && $0.value == identifier }
    }
}

private extension UniversalSearchResolvedResult {
    /// An app or a site found by the typed page opens that page, whatever address its source has
    func opening(_ page: URL) -> Self {
        switch route {
        case .application(_, let title, let opensExternally):
            Self(item: item, route: .application(url: page, title: title, opensExternally: opensExternally))
        case .website(_, let title):
            Self(item: item, route: .website(url: page, title: title))
        default:
            self
        }
    }
}
