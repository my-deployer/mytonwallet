import Foundation
import UniversalSearchCore
import WalletCore

public struct WalletCoreConnectedAppSearchSource: UniversalSearchSource {
    public typealias Loader = @Sendable (UniversalSearchContext) async throws -> [ApiDapp]

    public static let id = SearchSourceID("wallet-core:connected-apps")

    public let sourceID = Self.id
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
        let apps = try await loader(context)
        return UniversalSearchSourceSnapshot(
            sourceID: sourceID,
            authority: WalletCoreSearchSourceAuthority.connectedApps,
            generatedAt: clock(),
            documents: Self.documents(apps: apps)
        )
    }

    /// Connections of one app share an identifier. The first of them in URL order opens an app missing from the catalogue.
    public static func documents(apps: [ApiDapp]) -> [SearchDocument] {
        apps
            .sorted { $0.url.utf8.lexicographicallyPrecedes($1.url.utf8) }
            .map { app in
                SearchDocument(
                    id: WalletCoreApplicationIdentity.entityID(url: app.url),
                    kind: .application,
                    fields: makeSearchFields([
                        (app.name, .title, .text),
                        (app.url, .url, .text),
                        (WalletCoreApplicationIdentity.host(url: app.url), .domain, .exact),
                        (WalletCorePageIdentity.canonicalURL(app.url), .identifier, .exact),
                    ]),
                    attributes: makeSearchAttributes([
                        (WalletCoreSearchAttributeKey.iconURL, app.iconUrl),
                        (WalletCoreSearchAttributeKey.url, app.url),
                    ]),
                    signals: SearchSignals(traits: .connected)
                )
            }
    }

    private static func loadLiveApps(
        context: UniversalSearchContext
    ) async throws -> [ApiDapp] {
        guard let accountID = context.scopeID else { return [] }
        return try await Api.getDapps(accountId: accountID)
    }
}
