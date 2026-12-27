import Foundation
import UniversalSearchCore

/// The token and futures market screens opened in the current wallet from any entry point
public struct WalletCoreOpeningHistorySource: UniversalSearchSource {
    public static let id = SearchSourceID("wallet-core:openings")

    public let sourceID = Self.id
    private let store: WalletCoreSearchInteractionStore
    private let clock: @Sendable () -> Date

    public init(
        store: WalletCoreSearchInteractionStore = .openings,
        clock: @escaping @Sendable () -> Date = Date.init
    ) {
        self.store = store
        self.clock = clock
    }

    public func snapshot(for context: UniversalSearchContext) async throws -> UniversalSearchSourceSnapshot {
        let openedIDs = (context.scopeID.map(store.records(scopeID:)) ?? []).map(\.entityID)
        let openedMarketIDs = openedIDs.filter(WalletCoreFuturesSearchSource.isEntityID)
        return UniversalSearchSourceSnapshot(
            sourceID: sourceID,
            authority: WalletCoreSearchSourceAuthority.local,
            generatedAt: clock(),
            lists: [
                SearchEntityList(.recent, in: .tokens, openedIDs.filter { !openedMarketIDs.contains($0) }),
                SearchEntityList(.recent, in: .futures, openedMarketIDs),
            ]
        )
    }
}
