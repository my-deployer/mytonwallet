import Foundation
import UniversalSearchCore
import WalletCore

public struct WalletCoreExploreAppSearchInput: Sendable {
    public let sites: [ApiSite]
    public let shouldRestrictSites: Bool

    public init(
        sites: [ApiSite],
        shouldRestrictSites: Bool
    ) {
        self.sites = sites
        self.shouldRestrictSites = shouldRestrictSites
    }

    var availableSites: [ApiSite] {
        sites.filter { !shouldRestrictSites || !$0.canBeRestricted }
    }
}

public struct WalletCoreExploreAppSearchSource: UniversalSearchSource {
    public typealias Loader = @Sendable (
        UniversalSearchContext
    ) async throws -> WalletCoreExploreAppSearchInput

    public static let id = SearchSourceID("wallet-core:explore-apps")

    public let sourceID = Self.id
    public var scoping: UniversalSearchSourceScoping { .global }
    private let loader: Loader
    private let clock: @Sendable () -> Date

    public init(
        loader: @escaping Loader,
        clock: @escaping @Sendable () -> Date = Date.init
    ) {
        self.loader = loader
        self.clock = clock
    }

    public init() {
        self.init(loader: Self.loadLiveApps)
    }

    public func snapshot(
        for context: UniversalSearchContext
    ) async throws -> UniversalSearchSourceSnapshot {
        let input = try await loader(context)
        return UniversalSearchSourceSnapshot(
            sourceID: sourceID,
            authority: WalletCoreSearchSourceAuthority.catalog,
            generatedAt: clock(),
            documents: Self.documents(input: input),
            lists: [SearchEntityList(
                .trending,
                in: .apps,
                input.availableSites
                    .filter { $0.isFeatured == true }
                    .map { WalletCoreApplicationIdentity.entityID(url: $0.url) }
            )]
        )
    }

    /// Entries of one app share an identifier, and the first of them in the catalogue opens the app
    public static func documents(input: WalletCoreExploreAppSearchInput) -> [SearchDocument] {
        input.availableSites.map { site in
            SearchDocument(
                id: WalletCoreApplicationIdentity.entityID(url: site.url),
                kind: .application,
                fields: makeSearchFields([
                    (site.name, .title, .text),
                    (site.description, .description, .text),
                    (site.url, .url, .text),
                    (WalletCoreApplicationIdentity.host(url: site.url), .domain, .exact),
                    (WalletCorePageIdentity.canonicalURL(site.url), .identifier, .exact),
                ]),
                attributes: makeSearchAttributes([
                    (WalletCoreSearchAttributeKey.iconURL, site.icon),
                    (WalletCoreSearchAttributeKey.url, site.url),
                    (
                        WalletCoreSearchAttributeKey.opensExternally,
                        String(site.shouldOpenExternally)
                    ),
                ])
            )
        }
    }

    private static func loadLiveApps(
        context: UniversalSearchContext
    ) async throws -> WalletCoreExploreAppSearchInput {
        let result = try await Api.loadExploreSites(langCode: context.localeIdentifier)
        return WalletCoreExploreAppSearchInput(
            sites: result.sites,
            shouldRestrictSites: ConfigStore.shared.shouldRestrictSites
        )
    }
}
