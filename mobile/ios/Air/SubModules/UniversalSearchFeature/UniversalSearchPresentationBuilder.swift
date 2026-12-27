import UIKit
import UIUniversalSearch
import UniversalSearchCore
import WalletContext

@MainActor
struct UniversalSearchPresentationBuilder {
    static let rowsPerPage = 3

    private let query: String
    private let hasBestMatch: Bool
    private var sections: [UniversalSearchSection] = []
    private var routesByItemID: [String: UniversalSearchFeatureRoute] = [:]
    private var failedLookupsByItemID: [String: SearchLookup] = [:]

    init(query: String, hasBestMatch: Bool) {
        self.query = query
        self.hasBestMatch = hasBestMatch
    }

    static func linkItemID(_ url: URL) -> String {
        "web-action:open:\(url.absoluteString)"
    }

    mutating func append(
        _ results: [UniversalSearchResolvedResult],
        id: String,
        title: String,
        headerAccessory: UniversalSearchSection.HeaderAccessory? = nil,
        rowHeight: CGFloat? = nil,
        showsLeadingSeparator: Bool = false,
        lookup: SearchLookup? = nil,
        lookupState: SearchLookupState? = nil
    ) {
        var items = results.map(\.item)
        for result in results { routesByItemID[result.item.id] = result.route }
        switch lookupState {
        case .loading:
            items.append(makeLoadingItem(sectionID: id))
        case .failed:
            let item = makeFailedItem(sectionID: id)
            items.append(item)
            failedLookupsByItemID[item.id] = lookup
        case nil:
            break
        }

        guard !items.isEmpty else { return }

        sections.append(UniversalSearchSection(
            id: id,
            title: title,
            headerAccessory: headerAccessory,
            layout: items.count > Self.rowsPerPage ? .paged(rowsPerPage: Self.rowsPerPage) : .list,
            rowHeight: rowHeight,
            // The row of the best match stays joined to the first section under it
            showsLeadingSeparator: showsLeadingSeparator || sections.count > (hasBestMatch ? 1 : 0),
            items: items
        ))
    }

    mutating func appendLoading(_ lookup: SearchLookup, id: String, title: String) {
        append([], id: id, title: title, lookup: lookup, lookupState: .loading)
    }

    mutating func appendAskAgent() {
        append(
            [.init(item: UniversalSearchItem(id: agentItemID, content: .askAgent(query: query)), route: .agent(query: query))],
            id: "ask-agent",
            title: lang("Ask Agent")
        )
    }

    mutating func appendGoogle() {
        append(
            [.init(item: UniversalSearchItem(id: googleItemID, content: .google(query: query)), route: .google(query: query))],
            id: "search-google",
            title: lang("Search in Google"),
            rowHeight: 52,
            showsLeadingSeparator: true
        )
    }

    mutating func appendSecretNote() {
        sections.append(UniversalSearchSection(
            id: "secret-note",
            title: "",
            showsHeader: false,
            items: [UniversalSearchItem(
                id: "secret-note",
                content: .note(lang("$search_request_blocked_by_security_policy"))
            )]
        ))
    }

    func build(defaultAction: UniversalSearchDefaultAction) -> UniversalSearchPresentation {
        let preselectedItemID: String? = switch defaultAction {
        case .none: nil
        case .open(let id): id.rawValue
        case .openLink: sections.first?.items.first?.id
        case .askAgent: agentItemID
        case .searchWeb: googleItemID
        }

        return UniversalSearchPresentation(
            sections: sections,
            preselectedItemID: preselectedItemID,
            routesByItemID: routesByItemID,
            failedLookupsByItemID: failedLookupsByItemID
        )
    }

    private var agentItemID: String { "agent-action:\(query.lowercased())" }
    private var googleItemID: String { "web-action:google:\(query.lowercased())" }

    private func makeLoadingItem(sectionID: String) -> UniversalSearchItem {
        UniversalSearchItem(id: "\(sectionID):loading", content: .loading(query))
    }

    private func makeFailedItem(sectionID: String) -> UniversalSearchItem {
        UniversalSearchItem(
            id: "\(sectionID):failed",
            content: .app(UniversalSearchAppResult(
                icon: UniversalSearchIconConfiguration(systemName: "exclamationmark.circle", foregroundColor: .label),
                title: lang("Failed to Load"),
                subtitle: query,
                actionTitle: lang("Retry")
            ))
        )
    }
}
