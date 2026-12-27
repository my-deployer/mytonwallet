import Foundation
import UniversalSearchCore
import WalletCore

public struct WalletCoreWalletSearchSource: UniversalSearchSource {
    public typealias Loader = @Sendable (UniversalSearchContext) async throws -> [MAccount]

    public static let id = SearchSourceID("wallet-core:wallets")

    public let sourceID = Self.id
    public var scoping: UniversalSearchSourceScoping { .network }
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
        self.init(loader: Self.loadLiveAccounts)
    }

    public func snapshot(
        for context: UniversalSearchContext
    ) async throws -> UniversalSearchSourceSnapshot {
        let accounts = try await loader(context)
        return UniversalSearchSourceSnapshot(
            sourceID: sourceID,
            authority: WalletCoreSearchSourceAuthority.local,
            generatedAt: clock(),
            documents: Self.documents(accounts: accounts)
        )
    }

    /// The saved wallets. A temporary account is a wallet outside them, which its address finds.
    public static func documents(accounts: [MAccount]) -> [SearchDocument] {
        accounts.filter { !$0.isTemporaryView }.map { account in
            var fields = makeSearchFields([(account.displayName, .title, .text)])
            for (chain, info) in account.orderedChains {
                fields += makeSearchFields([(info.domain, .domain, .text)])
                    + makeAddressField(info.address, chain: chain, matchPolicy: .fragment)
            }

            return SearchDocument(
                id: SearchEntityID("wallet:\(account.id)"),
                kind: .wallet,
                fields: fields,
                attributes: makeSearchAttributes([
                    (WalletCoreSearchAttributeKey.accountID, account.id),
                ]),
                signals: SearchSignals(traits: account.isView ? .viewOnly : [])
            )
        }.sorted { $0.id < $1.id }
    }

    private static func loadLiveAccounts(
        context: UniversalSearchContext
    ) async throws -> [MAccount] {
        let accountsByID = AccountStore.accountsById
        return AccountStore.orderedAccountIds
            .compactMap { accountsByID[$0] }
            .filter { account in
                context.network == nil || account.network.rawValue == context.network
            }
    }
}
