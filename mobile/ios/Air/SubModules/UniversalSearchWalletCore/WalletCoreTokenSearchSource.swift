import Foundation
import UniversalSearchCore
import WalletContext
import WalletCore
import WalletCoreTypes

public struct WalletCoreTokenSearchInput: Sendable {
    public let account: MAccount?
    public let tokens: [ApiToken]
    public let balances: [MTokenBalance]
    public let trackedTokenIds: Set<String>

    public init(
        account: MAccount?,
        tokens: [ApiToken],
        balances: [MTokenBalance],
        trackedTokenIds: Set<String>
    ) {
        self.account = account
        self.tokens = tokens
        self.balances = balances
        self.trackedTokenIds = trackedTokenIds
    }
}

public struct WalletCoreTokenSearchSource: UniversalSearchSource {
    public typealias Loader = @Sendable (UniversalSearchContext) async throws -> WalletCoreTokenSearchInput

    public static let id = SearchSourceID("wallet-core:tokens")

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
        self.init(loader: Self.loadLiveInput)
    }

    public func snapshot(
        for context: UniversalSearchContext
    ) async throws -> UniversalSearchSourceSnapshot {
        let input = try await loader(context)
        let documents = Self.documents(input: input)
        return UniversalSearchSourceSnapshot(
            sourceID: sourceID,
            authority: WalletCoreSearchSourceAuthority.local,
            generatedAt: clock(),
            documents: documents,
            lists: input.account.map {
                [SearchEntityList(.trending, in: .tokens, Self.trendingTokenIDs(network: $0.network))]
            } ?? []
        )
    }

    /// MY, the native coins of the chains and then their stablecoins, in the display order of the chains
    private static func trendingTokenIDs(network: ApiNetwork) -> [SearchEntityID] {
        let chains = ApiChain.allCases
        let tokenIDs = (network == .mainnet ? [MYCOIN_TOKEN_ID] : [])
            + chains.map(\.nativeToken.tokenId)
            + chains.flatMap { [$0.usdtTokenId[network], $0.usdcTokenId[network]].compactMap { $0 } }
        return tokenIDs.map(TokenSearchMetadata.entityID)
    }

    public static func documents(input: WalletCoreTokenSearchInput) -> [SearchDocument] {
        guard let account = input.account else { return [] }

        return WalletCoreTokenSearchDocuments.documents(
            tokens: input.tokens.filter {
                account.supports(chain: $0.chain) && !TokenSearchMetadata.isOfOtherNetwork($0, than: account.network)
            },
            balances: input.balances,
            trackedTokenIds: input.trackedTokenIds
        )
    }

    private static func loadLiveInput(
        context: UniversalSearchContext
    ) async throws -> WalletCoreTokenSearchInput {
        guard let accountID = context.scopeID,
              let account = AccountStore.accountsById[accountID] else {
            return WalletCoreTokenSearchInput(
                account: nil,
                tokens: [],
                balances: [],
                trackedTokenIds: []
            )
        }

        let walletTokensData = await MainActor.run {
            BalanceDataStore.walletTokensData(accountId: accountID)
        }
        let balances = walletTokensData?.allTokenBalances ?? _BalancesStore.liveValue
            .getAccountBalances(accountId: accountID)
            .map { tokenId, balance in
                MTokenBalance(tokenId: tokenId, balance: balance, isStaking: false)
            }
        let trackedTokenIds = AssetsAndActivityDataStore
            .data(accountId: accountID)?
            .importedTokenIds ?? []

        return WalletCoreTokenSearchInput(
            account: account,
            tokens: Array(TokenStore.tokens.values) + (TokenStore.swapAssets ?? []),
            balances: balances,
            trackedTokenIds: trackedTokenIds
        )
    }
}
