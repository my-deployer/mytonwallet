import Foundation
import UniversalSearchCore
import WalletCore
import WalletCoreTypes

public struct WalletCoreAddressQuerySource: UniversalSearchQuerySource {
    public typealias InputLoader = @MainActor @Sendable (UniversalSearchContext) -> WalletCoreAddressSearchInput?
    public typealias WalletResolver = @Sendable (
        ApiChain,
        ApiNetwork,
        String
    ) async throws -> WalletCoreWalletAddressResolution
    /// Returns `nil` when the contract at the address is not a token
    public typealias TokenFetcher = @Sendable (
        _ accountID: String,
        ApiChain,
        _ address: String
    ) async throws -> ApiToken?

    private enum Event: Sendable {
        case reply(WalletCoreAddressLookup.Reply, WalletCoreAddressLookup.Request)
        case retry(SearchLookup)
    }

    public static let id = SearchSourceID("wallet-core:address-query")

    private static let notATokenErrors: Set<String> = [
        ApiTokenImportError.addressDoesNotExist.rawValue, ApiTokenImportError.notATokenAddress.rawValue,
    ]

    public let sourceID = Self.id
    private let registry: WalletCoreSearchEntityRegistry
    private let inputLoader: InputLoader
    private let walletResolver: WalletResolver
    private let tokenFetcher: TokenFetcher
    private let timeout: Duration

    public init(
        registry: WalletCoreSearchEntityRegistry,
        inputLoader: @escaping InputLoader,
        walletResolver: @escaping WalletResolver,
        tokenFetcher: @escaping TokenFetcher,
        timeout: Duration = SearchDeadline.default
    ) {
        self.registry = registry
        self.inputLoader = inputLoader
        self.walletResolver = walletResolver
        self.tokenFetcher = tokenFetcher
        self.timeout = timeout
    }

    public init(registry: WalletCoreSearchEntityRegistry) {
        self.init(
            registry: registry,
            inputLoader: { Self.loadLiveInput(context: $0, registry: registry) },
            walletResolver: Self.resolveLiveWallet,
            tokenFetcher: Self.fetchLiveToken
        )
    }

    public static func isAddress(_ text: String) -> Bool {
        WalletCoreAddressLookup.isAddress(text)
    }

    public func lookups(for query: UniversalSearchQuery, context: UniversalSearchContext) -> Set<SearchLookup>? {
        guard Self.isAddress(query.trimmedText), let input = inputLoader(context) else { return nil }

        var lookup = WalletCoreAddressLookup(typedText: query.trimmedText, input: input)
        _ = lookup.start()
        return Set(lookup.lookups.keys)
    }

    public func updates(
        for query: UniversalSearchQuery,
        context: UniversalSearchContext
    ) -> AsyncStream<UniversalSearchQueryUpdate> {
        AsyncStream { continuation in
            let task = Task {
                if let input = await inputLoader(context) {
                    await run(WalletCoreAddressLookup(typedText: query.trimmedText, input: input), continuation: continuation)
                }

                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    private func run(
        _ lookup: WalletCoreAddressLookup,
        continuation: AsyncStream<UniversalSearchQueryUpdate>.Continuation
    ) async {
        var lookup = lookup
        let input = lookup.input
        let text = lookup.text
        let (events, eventContinuation) = AsyncStream<Event>.makeStream()

        func publish() {
            let documents = lookup.documents
            continuation.yield(UniversalSearchQueryUpdate(
                snapshot: UniversalSearchSourceSnapshot(
                    sourceID: sourceID,
                    authority: WalletCoreSearchSourceAuthority.local + 1,
                    generatedAt: Date(),
                    documents: documents,
                    lists: [SearchSectionID.wallets, .tokens].map { sectionID in
                        SearchEntityList(.matched, in: sectionID, documents.filter { $0.sectionID == sectionID }.map(\.id))
                    }
                ),
                lookups: lookup.lookups,
                retry: { eventContinuation.yield(.retry($0)) }
            ))
        }

        await withTaskGroup(of: Void.self) { group in
            func send(_ requests: [WalletCoreAddressLookup.Request]) {
                for request in requests {
                    group.addTask { eventContinuation.yield(.reply(await reply(to: request, text: text, input: input), request)) }
                }
            }

            send(lookup.start())
            publish()
            var eventIterator = events.makeAsyncIterator()
            // A failed check can still be repeated, so the stream stays open for it
            while !lookup.lookups.isEmpty, let event = await eventIterator.next() {
                switch event {
                case .reply(let reply, let request):
                    if case .token(let token?) = reply { await registry.store(tokens: [token], accountID: input.accountID) }
                    send(lookup.handle(reply, to: request))
                case .retry(let failedLookup):
                    send(lookup.retry(failedLookup))
                }

                publish()
            }

            group.cancelAll()
        }
    }

    private func reply(
        to request: WalletCoreAddressLookup.Request,
        text: String,
        input: WalletCoreAddressSearchInput
    ) async -> WalletCoreAddressLookup.Reply {
        do {
            switch request {
            case .wallet(let chain):
                return .wallet(try await SearchDeadline.run(timeout) { [walletResolver] in
                    try await walletResolver(chain, input.network, text)
                })
            case .token(let chain, let address):
                let token = try await SearchDeadline.run(timeout) { [tokenFetcher] in
                    try await tokenFetcher(input.accountID, chain, address)
                }
                return .token(token.flatMap { Self.validate($0, at: address, chain: chain) })
            }
        } catch {
            return .failed
        }
    }

    private static func validate(_ token: ApiToken, at address: String, chain: ApiChain) -> ApiToken? {
        var token = token
        if token.tokenAddress?.isEmpty != false { token.tokenAddress = address }
        guard token.chain == chain, token.tokenAddress.map(chain.makeAddressMatcher(address)) == true else { return nil }

        return token
    }

    @MainActor
    private static func loadLiveInput(
        context: UniversalSearchContext,
        registry: WalletCoreSearchEntityRegistry
    ) -> WalletCoreAddressSearchInput? {
        guard let accountID = context.scopeID,
              let account = AccountStore.accountsById[accountID] else { return nil }

        var tokens = TokenStore.tokens
        for token in (TokenStore.swapAssets ?? []) + registry.tokens(accountID: accountID)
            where tokens[token.tokenId] == nil {
            tokens[token.tokenId] = token
        }

        return WalletCoreAddressSearchInput(
            accountID: accountID,
            network: account.network,
            tokenChains: ApiChain.allCases.filter { account.supports(chain: $0) },
            accounts: AccountStore.orderedAccountIds.compactMap { AccountStore.accountsById[$0] },
            knownTokens: Array(tokens.values)
        )
    }

    private static func resolveLiveWallet(
        chain: ApiChain,
        network: ApiNetwork,
        text: String
    ) async throws -> WalletCoreWalletAddressResolution {
        let info = try await Api.getAddressInfo(chain: chain, network: network, address: text)
        return WalletCoreWalletAddressResolution(
            addressName: info.addressName,
            resolvedAddress: info.resolvedAddress,
            error: info.error
        )
    }

    private static func fetchLiveToken(accountID: String, chain: ApiChain, address: String) async throws -> ApiToken? {
        do {
            return try await Api.fetchToken(accountId: accountID, chain: chain, tokenAddress: address)
        } catch SdkError.apiReturnedError(let error, _, _) where notATokenErrors.contains(error) {
            return nil
        }
    }
}
