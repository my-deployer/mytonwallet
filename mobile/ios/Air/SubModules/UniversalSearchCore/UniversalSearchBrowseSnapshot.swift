import Foundation

public enum UniversalSearchBrowseMode: String, Hashable, Sendable {
    case recent
    case trending
}

public struct UniversalSearchBrowseSnapshot: Hashable, Sendable {
    private let recentDocuments: [SearchSectionID: [SearchDocument]]
    private let trendingDocuments: [SearchSectionID: [SearchDocument]]

    public init(
        recentDocuments: [SearchSectionID: [SearchDocument]] = [:],
        trendingDocuments: [SearchSectionID: [SearchDocument]] = [:]
    ) {
        self.recentDocuments = recentDocuments
        self.trendingDocuments = trendingDocuments
    }

    public func documents(in sectionID: SearchSectionID, for mode: UniversalSearchBrowseMode) -> [SearchDocument] {
        switch mode {
        case .recent:
            recentDocuments[sectionID] ?? []
        case .trending:
            trendingDocuments[sectionID] ?? []
        }
    }
}
