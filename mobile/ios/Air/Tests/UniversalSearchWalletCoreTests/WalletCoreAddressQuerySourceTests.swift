import Foundation
import Testing
import UniversalSearchCore
import UniversalSearchWalletCore
import WalletCore
import WalletCoreTypes

/// The names of the tests follow the scenarios of `home.search.address` in `docs/features/home/6-search.md`
@MainActor
@Suite("WalletCore address query source")
struct WalletCoreAddressQuerySourceTests {
    private static let jetton = ApiToken.TON_USDT.tokenAddress!
    /// The same account in the bounceable and in the non-bounceable form
    private static let bounceable = "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c"
    private static let nonBounceable = "UQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJKZ"
    /// The same account marked as one for the test network only
    private static let testOnly = "0QAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACkT"
    private static let privateKey = String(repeating: "0123456789abcdef", count: 4)
    private static let raw = "0:\(String(repeating: "0", count: 64))"
    private static let bitcoinCash = "qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a"
    private static let legacyBitcoin = "1BpEi6DfDAUFd7GtittLSdBeYJvcoaVggu"
    private static let evmAddress = "0xAbCdEf0123456789aBcDeF0123456789abcdef01"

    private let context = UniversalSearchContext(scopeID: "account-mainnet", network: "mainnet", localeIdentifier: "en")

    @Test(arguments: [
        (jetton, true), ("mwme.ton", true), ("Alice.TON", true), ("wolf.t.me", true), (evmAddress, true),
        (raw, true), ("1:\(privateKey)", false), ("12:\(privateKey)", false),
        ("fragment.com", false), ("https://wallet.ton/path", false), ("0xAbCdEf", false), ("toncoin", false),
    ])
    func `complete addresses and bare wallet domains are looked up`(text: String, isLookedUp: Bool) {
        let source = makeSource(network: Network())

        #expect((source.lookups(for: UniversalSearchQuery(text), context: context) != nil) == isLookedUp)
        #expect(WalletCoreAddressQuerySource.isAddress(text) == isLookedUp)
    }

    @Test
    func `one-wallet - an address valid on several EVM chains is one wallet covering them`() async throws {
        let network = Network(wallets: { .init(resolvedAddress: $0) })
        let source = makeSource(network: network, chains: [.ton, .ethereum, .base, .solana])
        let last = try #require(await collect(source, Self.evmAddress).last)
        let document = try #require(last.snapshot.documents.first)

        #expect(last.lookups.isEmpty)
        #expect(last.snapshot.documents.count == 1)
        #expect(document.id == SearchEntityID("external-wallet:evm:\(Self.evmAddress.lowercased())"))
        #expect(document.attributeValue(for: WalletCoreSearchAttributeKey.compatibleChains) == "ethereum,base")
        #expect(document.signals.traits.contains(.external))
        #expect(await network.walletRequests.count == 2)
    }

    @Test
    func `an ENS domain is checked on Ethereum alone`() async throws {
        let network = Network(wallets: { _ in .init(resolvedAddress: Self.evmAddress) }, token: { _ in nil })
        let source = makeSource(network: network, chains: [.ton, .ethereum, .base, .solana])
        let document = try #require(await collect(source, "Vitalik.ETH").last?.snapshot.documents.first)

        #expect(await network.walletRequests == ["vitalik.eth"])
        #expect(document.attributeValue(for: WalletCoreSearchAttributeKey.compatibleChains) == "ethereum")
        #expect(document.attributeValue(for: WalletCoreSearchAttributeKey.domain) == "vitalik.eth")
    }

    @Test
    func `an address is checked on chains the current wallet lacks`() async throws {
        let source = makeSource(network: Network(wallets: { .init(resolvedAddress: $0) }), chains: [.ton, .ethereum], tokenChains: [.ton])

        let last = await collect(source, Self.evmAddress).last
        #expect(last?.snapshot.documents.map(\.kind) == [.wallet])
    }

    @Test
    func `unresolved-domain - a wallet appears only once its domain is resolved`() async throws {
        let network = Network(wallets: { _ in .init(addressName: "Treasury", resolvedAddress: Self.bounceable) }, token: { _ in nil })
        let updates = await collect(makeSource(network: network), "MWME.ton")
        let document = try #require(updates.last?.snapshot.documents.first)

        #expect(updates.first?.snapshot.documents.isEmpty == true)
        #expect(updates.first?.lookups == [.wallet: .loading])
        #expect(updates.last?.lookups.isEmpty == true)
        #expect(document.attributeValue(for: WalletCoreSearchAttributeKey.address) == Self.bounceable)
        #expect(document.attributeValue(for: WalletCoreSearchAttributeKey.addressName) == "Treasury")
        #expect(UniversalSearchEngine().search("mwme.ton", in: [document]).first?.match.kind == .exactIdentifier)
    }

    @Test(arguments: [("Alice.TON", "alice.ton"), (" Wolf.T.me ", "wolf.t.me"), (evmAddress, evmAddress), (bounceable, bounceable)])
    func `a domain is checked in lower case and an address as typed`(typed: String, sent: String) async {
        let network = Network(wallets: { _ in .init(resolvedAddress: Self.jetton) })
        let source = makeSource(network: network, chains: [.ton, .ethereum])
        let last = await collect(source, typed).last

        #expect(await network.walletRequests == [sent])
        #expect(UniversalSearchEngine().search(typed, in: last?.snapshot.documents ?? []).first?.match.kind == .exactIdentifier)
    }

    @Test
    func `a domain and its resolved address are the same wallet`() async throws {
        let network = Network(wallets: { _ in .init(resolvedAddress: Self.bounceable) }, token: { _ in nil })
        let byDomain = await collect(makeSource(network: network), "mwme.ton").last?.snapshot.documents
        let byAddress = await collect(makeSource(network: network), Self.nonBounceable).last?.snapshot.documents

        #expect(byDomain?.count == 1)
        #expect(byDomain?.map(\.id) == byAddress?.map(\.id))
    }

    @Test
    func `a resolved domain is checked for a token like a typed address`() async throws {
        let network = Network(wallets: { _ in .init(resolvedAddress: Self.jetton) }, token: { _ in Self.token(at: Self.jetton) })
        let last = try #require(await collect(makeSource(network: network), "jetton.ton").last)

        #expect(await network.tokenRequests == [Self.jetton])
        #expect(last.snapshot.documents.map(\.kind) == [.token, .wallet])
        #expect(UniversalSearchEngine().search("jetton.ton", in: last.snapshot.documents).allSatisfy {
            $0.match.kind == .exactIdentifier
        })
    }

    @Test(arguments: [bounceable, nonBounceable, raw])
    func `a saved wallet is found by every spelling of its address without a wallet check`(text: String) async throws {
        let network = Network()
        let account = makeAccount()
        let updates = await collect(makeSource(network: network, accounts: [account]), text)
        let local = try await WalletCoreWalletSearchSource(loader: { _ in [account] }).snapshot(for: context)
        let documents = UniversalSearchCorpus(snapshots: [local] + updates.map(\.snapshot)).documents()

        #expect(updates.map(\.lookups) == [[.token: .loading], [:]])
        #expect(await network.walletRequests.isEmpty)
        #expect(documents.map(\.id) == [SearchEntityID("wallet:\(account.id)")])
        #expect(UniversalSearchEngine().search(text, in: documents).first?.match.kind == .exactIdentifier)
    }

    @Test
    func `a saved view-only wallet does not hide the token at its address`() async throws {
        let account = makeAccount(isView: true)
        let network = Network(token: { _ in Self.token(at: Self.bounceable) })
        let last = try #require(await collect(makeSource(network: network, accounts: [account]), Self.nonBounceable).last)

        #expect(last.snapshot.documents.map(\.kind) == [.wallet, .token])
        #expect(last.snapshot.documents.first?.id == SearchEntityID("wallet:\(account.id)"))
    }

    @Test(arguments: [true, false])
    func `a saved domain that moved or cannot be checked does not open the wallet it was saved with`(isResolved: Bool) async throws {
        let account = makeAccount(domain: "saved.ton")
        let network = Network(wallets: { _ in
            guard isResolved else { throw TestError.unavailable }
            return .init(resolvedAddress: Self.jetton)
        })
        let query = UniversalSearchQuery(" SAVED.ton ")
        let update = try #require(await firstSettled(makeSource(network: network, accounts: [account]), query.text))
        let coordinator = UniversalSearchCoordinator(sources: [WalletCoreWalletSearchSource(loader: { _ in [account] })])
        try await coordinator.refresh(context: context)
        await coordinator.replace(update.snapshot)
        let results = await coordinator.search(query)
        let composition = UniversalSearchComposer().compose(results, target: .address, lookups: update.lookups)

        let present = WalletCoreExternalWalletIdentity.entityID(chain: .ton, address: Self.jetton)
        #expect(composition.defaultAction == (isResolved ? .open(present) : .none))
        #expect(composition.sections.first { $0.id == .wallets }?.documents.map(\.id) == [SearchEntityID("wallet:\(account.id)")])
    }

    @Test
    func `a TON address typed in plain Base64 is the same address`() async throws {
        let address = "UQBeMaC8Hy__d9i8UfmKCPx_Liw_pfwUwBd3Qz-0mMQMOxRO"
        let typed = "UQBeMaC8Hy//d9i8UfmKCPx/Liw/pfwUwBd3Qz+0mMQMOxRO"
        let network = Network(wallets: { .init(resolvedAddress: $0) }, token: { _ in nil })
        let last = try #require(await collect(makeSource(network: network), typed).last)

        #expect(WalletCoreAddressQuerySource.isAddress(typed))
        #expect(await network.walletRequests == [address])
        #expect(UniversalSearchEngine().search(typed, in: last.snapshot.documents).first?.match.kind == .exactIdentifier)

        var account = makeAccount()
        account.byChain = ["ton": AccountChain(address: address)]
        let saved = await collect(makeSource(network: network, accounts: [account]), typed).last
        #expect(saved?.snapshot.documents.map(\.id) == [SearchEntityID("wallet:\(account.id)")])
    }

    /// The SDK checks only the Base64 for URLs and calls the other spellings a wrong format
    @Test(arguments: [(ApiNetwork.mainnet, bounceable), (.testnet, "kQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHTW")])
    func `a raw TON address offers its wallet`(apiNetwork: ApiNetwork, sent: String) async throws {
        let network = Network(wallets: { .init(resolvedAddress: $0, error: $0.contains(":") ? "InvalidAddressFormat" : nil) })
        let update = try #require(await firstSettled(makeSource(network: network, apiNetwork: apiNetwork), Self.raw))

        #expect(await network.walletRequests == [sent])
        #expect(update.lookups.isEmpty)
        #expect(update.snapshot.documents.map(\.id) == [WalletCoreExternalWalletIdentity.entityID(chain: .ton, address: Self.bounceable)])
        #expect(UniversalSearchEngine().search(Self.raw, in: update.snapshot.documents).first?.match.kind == .exactIdentifier)
    }

    @Test(arguments: [testOnly, "kQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHTW"])
    func `an address of the test network finds nothing on the main network, and there is nothing to repeat`(
        text: String
    ) async throws {
        let account = makeAccount()
        let token = Self.token(at: Self.bounceable)
        let network = Network(wallets: { .init(resolvedAddress: $0, error: "InvalidAddressFormat") }, token: { _ in token })
        let source = makeSource(network: network, accounts: [account], knownTokens: [token])
        let coordinator = UniversalSearchCoordinator(sources: [WalletCoreWalletSearchSource(loader: { _ in [account] })])
        try await coordinator.refresh(context: context)

        let query = UniversalSearchQuery(text)
        let update = try #require(await firstSettled(source, text))
        await coordinator.replace(update.snapshot)
        let results = await coordinator.search(query)
        let composition = UniversalSearchComposer().compose(results, target: .address, lookups: update.lookups)

        #expect(source.lookups(for: query, context: context) == [])
        #expect(update.lookups.isEmpty)
        #expect(composition.sections.isEmpty)
        #expect(composition.bestMatch == nil)
        #expect(composition.defaultAction == .none)
    }

    @Test
    func `an address of the test network is the saved wallet there`() async throws {
        let account = makeAccount(id: "saved-testnet")
        let network = Network()
        let last = await collect(makeSource(network: network, apiNetwork: .testnet, accounts: [account]), Self.testOnly).last

        #expect(await network.walletRequests.isEmpty)
        #expect(last?.snapshot.documents.map(\.id) == [SearchEntityID("wallet:\(account.id)")])
    }

    /// Two Solana addresses that differ in one letter's case belong to different accounts, while EVM ones are the same
    @Test(arguments: [
        (ApiChain.solana, "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", "es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", false),
        (.tron, "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t", "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6T", false),
        (.ethereum, evmAddress, "0xabcdef0123456789abcdef0123456789abcdef01", true),
    ])
    func `the letter case tells addresses apart where the chain does`(
        chain: ApiChain, address: String, typed: String, isSame: Bool
    ) async throws {
        var account = makeAccount(isView: true)
        account.byChain = [chain.rawValue: AccountChain(address: address)]
        let token = ApiToken(
            tokenId: "\(chain.rawValue):\(address)", name: "Token", symbol: "TKN", decimals: 6, chain: chain, tokenAddress: address
        )
        let network = Network(wallets: { .init(resolvedAddress: $0) }, token: { _ in nil })
        let source = makeSource(network: network, accounts: [account], knownTokens: [token])
        let coordinator = UniversalSearchCoordinator(sources: [WalletCoreWalletSearchSource(loader: { _ in [account] })])
        try await coordinator.refresh(context: context)
        await coordinator.replace(.init(
            sourceID: .init("test:tokens"), generatedAt: Date(), documents: [WalletCoreTokenSearchDocuments.document(token: token)]
        ))

        for (text, isFound) in [(address, true), (typed, isSame)] {
            let query = UniversalSearchQuery(text)
            await coordinator.replace(try #require(await collect(source, text).last).snapshot)
            let results = await coordinator.search(query)
            let composition = UniversalSearchComposer().compose(results, target: .address)
            let ids = [SearchEntityID("wallet:\(account.id)"), TokenSearchMetadata.entityID(tokenId: token.tokenId)]
            #expect(results.hits.map(\.id).filter(ids.contains).count == (isFound ? 2 : 0))
            #expect((composition.defaultAction == .open(ids[0])) == isFound)
        }
    }

    @Test
    func `an address with a wrong checksum is not the saved wallet it resembles`() async throws {
        let account = makeAccount()
        let network = Network(wallets: { _ in .init(error: "InvalidAddress") })
        let typed = String(Self.nonBounceable.dropLast()) + "Y"
        let update = try #require(await firstSettled(makeSource(network: network, accounts: [account]), typed))

        #expect(await network.walletRequests == [typed])
        #expect(update.snapshot.documents.isEmpty)
        #expect(update.lookups.isEmpty)
    }

    @Test(arguments: [bitcoinCash, "bitcoincash:\(bitcoinCash)", bitcoinCash.uppercased()])
    func `a saved Bitcoin Cash wallet is found by every spelling of its address`(text: String) async throws {
        var account = makeAccount()
        account.byChain = ["bitcoincash": AccountChain(address: Self.bitcoinCash)]
        let network = Network()
        let update = try #require(await firstSettled(makeSource(network: network, accounts: [account]), text))

        #expect(await network.walletRequests.isEmpty)
        #expect(update.lookups.isEmpty)
        #expect(update.snapshot.documents.map(\.id) == [SearchEntityID("wallet:\(account.id)")])
        #expect(UniversalSearchEngine().search(text, in: update.snapshot.documents).first?.match.kind == .exactIdentifier)
    }

    /// Bitcoin and Bitcoin Cash share the old format, which only the SDK converts for the latter
    @Test(arguments: [
        (ApiChain.bitcoincash, bitcoinCash, "external-wallet:bitcoin:\(legacyBitcoin)"),
        (.bitcoin, legacyBitcoin, "external-wallet:bitcoincash:\(bitcoinCash)"),
    ])
    func `a saved wallet leaves View Wallet to the wallet of another chain at its address`(
        chain: ApiChain, address: String, otherWallet: String
    ) async throws {
        var account = makeAccount()
        account.byChain = [chain.rawValue: AccountChain(address: address)]
        let network = Network(walletsByChain: { chain, address in
            switch chain {
            case .bitcoin: .init(resolvedAddress: address)
            case .bitcoincash: .init(resolvedAddress: Self.bitcoinCash)
            default: .init(error: "InvalidAddress")
            }
        })
        let query = UniversalSearchQuery(Self.legacyBitcoin)
        let update = try #require(await firstSettled(makeSource(network: network, accounts: [account]), query.text))
        let coordinator = UniversalSearchCoordinator(sources: [WalletCoreWalletSearchSource(loader: { _ in [account] })])
        try await coordinator.refresh(context: context)
        await coordinator.replace(update.snapshot)
        let results = await coordinator.search(query)
        let composition = UniversalSearchComposer().compose(results, target: .address, lookups: update.lookups)

        #expect(composition.defaultAction == .open(SearchEntityID("wallet:\(account.id)")))
        #expect(composition.sections.map(\.id) == [.wallets])
        #expect(composition.sections.first?.documents.map(\.id) == [SearchEntityID(otherWallet)])
    }

    @Test(arguments: [evmAddress, evmAddress.lowercased()])
    func `one-wallet - a wallet saved on one EVM chain is the same wallet on the others`(text: String) async throws {
        var account = makeAccount(isView: true)
        account.byChain = ["ethereum": AccountChain(address: Self.evmAddress)]
        let network = Network(wallets: { .init(resolvedAddress: $0) }, token: { _ in nil })
        let update = try #require(await firstSettled(makeSource(network: network, accounts: [account]), text))

        #expect(update.lookups.isEmpty)
        #expect(update.snapshot.documents.map(\.id) == [SearchEntityID("wallet:\(account.id)")])
    }

    @Test(arguments: [(ApiNetwork.mainnet, "bchtest:\(bitcoinCash)"), (.testnet, "BITCOINCASH:\(bitcoinCash)")])
    func `a Bitcoin Cash address of the other network is not the saved wallet`(apiNetwork: ApiNetwork, text: String) async throws {
        var account = makeAccount(id: "saved-\(apiNetwork.rawValue)")
        account.byChain = ["bitcoincash": AccountChain(address: Self.bitcoinCash)]
        let source = makeSource(network: Network(), apiNetwork: apiNetwork, accounts: [account])
        let update = try #require(await firstSettled(source, text))

        #expect(update.lookups.isEmpty)
        #expect(update.snapshot.documents.isEmpty)
    }

    @Test(arguments: [false, true])
    func `a domain that resolves to a saved wallet opens that wallet`(isView: Bool) async throws {
        let account = makeAccount(isView: isView)
        let network = Network(wallets: { _ in .init(resolvedAddress: Self.nonBounceable) })
        let last = try #require(await collect(makeSource(network: network, accounts: [account]), "alias.ton").last)

        #expect(last.lookups.isEmpty)
        #expect(last.snapshot.documents.map(\.id) == [SearchEntityID("wallet:\(account.id)")])
        #expect(last.snapshot.documents.first?.signals.traits == (isView ? .viewOnly : []))
    }

    @Test(arguments: ["network", "chain", "temporary"], [bounceable, "saved.ton"])
    func `an account that is not saved in this network does not take the address`(mismatch: String, text: String) async throws {
        var account = makeAccount(
            id: mismatch == "network" ? "saved-testnet" : "saved-mainnet",
            domain: "saved.ton",
            chain: mismatch == "chain" ? .solana : .ton
        )
        if mismatch == "temporary" { account.isTemporary = true }
        let network = Network(wallets: { _ in .init(resolvedAddress: Self.bounceable) }, token: { _ in nil })
        let last = await collect(makeSource(network: network, accounts: [account]), text).last

        #expect(last?.snapshot.documents.first?.signals.traits.contains(.external) == true)
    }

    @Test
    func `contract-and-wallet - a token of the catalogue needs no request and leaves the wallet available`() async throws {
        let network = Network(wallets: { .init(resolvedAddress: $0) })
        let last = try #require(await collect(makeSource(network: network, knownTokens: [.TON_USDT]), Self.jetton).last)

        #expect(await network.tokenRequests.isEmpty)
        #expect(last.snapshot.documents.map(\.kind) == [.token, .wallet])
    }

    @Test
    func `the test network's token is not offered at its address on the main network`() async throws {
        let network = Network(wallets: { .init(resolvedAddress: $0) }, token: { _ in nil })
        let source = makeSource(network: network, knownTokens: [.TON_USDT_TESTNET])
        let last = try #require(await collect(source, "EQD0GKBM8ZbryVk2aESmzfU6b9b_8era_IkvBSELujFZPnc4").last)

        #expect(last.snapshot.documents.map(\.kind) == [.wallet])
    }

    @Test
    func `a found token is kept for its row to open`() async throws {
        let registry = WalletCoreSearchEntityRegistry()
        let token = Self.token(at: Self.jetton)
        let network = Network(wallets: { .init(resolvedAddress: $0) }, token: { _ in token })
        let last = await collect(makeSource(registry: registry, network: network), Self.jetton).last

        #expect(last?.lookups.isEmpty == true)
        #expect(registry.token(accountID: "account-mainnet", tokenId: token.tokenId) == token)
    }

    @Test
    func `check-failed - a retry repeats only the failed check and keeps the confirmed result`() async throws {
        let network = Network(wallets: { .init(resolvedAddress: $0) }, token: { _ in throw TestError.unavailable })
        let source = makeSource(network: network)
        var updates = source.updates(for: UniversalSearchQuery(Self.jetton), context: context).makeAsyncIterator()
        var update = try #require(await updates.next())
        while update.lookups.values.contains(.loading) { update = try #require(await updates.next()) }

        #expect(update.lookups == [.token: .failed])
        #expect(update.snapshot.documents.map(\.kind) == [.wallet])

        await network.setToken { _ in Self.token(at: Self.jetton) }
        update.retry(.token)
        var last = update
        while let next = await updates.next() { last = next }

        #expect(last.lookups.isEmpty)
        #expect(last.snapshot.documents.map(\.kind) == [.token, .wallet])
        #expect(await network.walletRequests.count == 1)
        #expect(await network.tokenRequests.count == 2)
    }

    @Test(arguments: [
        ("mwme.ton", "DomainNotResolved", nil), ("mwme.ton", "ServerError", nil),
        ("mwme.ton", "InvalidAddressFormat", bounceable), (nonBounceable, "ServerError", nonBounceable),
    ])
    func `check-failed - a check that answers with an error confirms nothing and can be repeated`(
        text: String, error: String, address: String?
    ) async {
        let network = Network(wallets: { _ in .init(resolvedAddress: address, error: error) })
        let update = await firstSettled(makeSource(network: network), text)

        #expect(update?.lookups == [.wallet: .failed])
        #expect(update?.snapshot.documents.isEmpty == true)
    }

    @Test
    func `check-failed - a check that does not answer in time fails even if it ignores cancellation`() async {
        let network = Network(wallets: { _ in
            await withCheckedContinuation { continuation in
                DispatchQueue.global().asyncAfter(deadline: .now() + 2) { continuation.resume() }
            }
            return .init(resolvedAddress: Self.bounceable)
        })
        let started = ContinuousClock.now
        let update = await firstSettled(makeSource(network: network, timeout: .milliseconds(50)), "mwme.ton")

        #expect(update?.lookups == [.wallet: .failed])
        #expect(ContinuousClock.now - started < .seconds(1))
    }

    @Test
    func `a chain that rejects the address leaves the result of the others`() async throws {
        let network = Network(walletsByChain: { chain, address in
            chain == .ethereum ? .init(resolvedAddress: address) : .init(error: "InvalidAddress")
        })
        let update = try #require(await firstSettled(makeSource(network: network, chains: [.ethereum, .base]), Self.evmAddress))

        #expect(update.lookups.isEmpty)
        #expect(update.snapshot.documents.first?.attributeValue(for: WalletCoreSearchAttributeKey.compatibleChains) == "ethereum")
    }

    @Test
    func `an address every chain rejects finds nothing, and there is nothing to repeat`() async throws {
        let source = makeSource(network: Network(wallets: { _ in .init(error: "InvalidAddress") }), chains: [.ethereum, .base])
        let update = try #require(await firstSettled(source, Self.evmAddress))

        #expect(update.lookups.isEmpty)
        #expect(update.snapshot.documents.isEmpty)
    }

    @Test
    func `cancelling the query cancels its requests`() async throws {
        let network = Network(wallets: { _ in
            try await Task.sleep(for: .seconds(30))
            return .init()
        })
        let source = makeSource(network: network)
        let consumer = Task { await collect(source, "mwme.ton") }
        try await waitUntil { await network.walletRequests.count == 1 }
        consumer.cancel()

        try await waitUntil { await network.cancelledCount == 1 }
    }

    // MARK: - Helpers

    private func makeSource(
        registry: WalletCoreSearchEntityRegistry = .init(),
        network: Network,
        apiNetwork: ApiNetwork = .mainnet,
        chains: [ApiChain] = ApiChain.allCases,
        tokenChains: [ApiChain] = ApiChain.allCases,
        accounts: [MAccount] = [],
        knownTokens: [ApiToken] = [],
        timeout: Duration = .seconds(5)
    ) -> WalletCoreAddressQuerySource {
        WalletCoreAddressQuerySource(
            registry: registry,
            inputLoader: { _ in
                WalletCoreAddressSearchInput(
                    accountID: "account-mainnet", network: apiNetwork, chains: chains, tokenChains: tokenChains,
                    accounts: accounts, knownTokens: knownTokens
                )
            },
            walletResolver: { chain, _, address in try await network.resolve(address, chain: chain) },
            tokenFetcher: { _, _, address in try await network.fetchToken(address) },
            timeout: timeout
        )
    }

    /// The updates up to the state with nothing left to wait for
    private func collect(_ source: WalletCoreAddressQuerySource, _ text: String) async -> [UniversalSearchQueryUpdate] {
        var updates: [UniversalSearchQueryUpdate] = []
        for await update in source.updates(for: UniversalSearchQuery(text), context: context) { updates.append(update) }
        return updates
    }

    private func firstSettled(_ source: WalletCoreAddressQuerySource, _ text: String) async -> UniversalSearchQueryUpdate? {
        for await update in source.updates(for: UniversalSearchQuery(text), context: context)
            where !update.lookups.values.contains(.loading) {
            return update
        }

        return nil
    }

    private func waitUntil(_ condition: () async -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(2)
        while !(await condition()), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(5)) }
        #expect(await condition())
    }

    private func makeAccount(
        id: String = "saved-mainnet",
        domain: String? = nil,
        chain: ApiChain = .ton,
        isView: Bool = false
    ) -> MAccount {
        MAccount(
            id: id,
            title: "Saved Wallet",
            type: isView ? .view : .mnemonic,
            byChain: [chain: AccountChain(address: Self.nonBounceable, domain: domain)]
        )
    }

    private nonisolated static func token(at address: String) -> ApiToken {
        ApiToken(tokenId: "ton:\(address)", name: "Discovered", symbol: "DISC", decimals: 9, chain: .ton, tokenAddress: address)
    }
}

private enum TestError: Error {
    case unavailable
}

/// Stands for the SDK, whose calls the source makes
private actor Network {
    typealias Wallets = @Sendable (ApiChain, String) async throws -> WalletCoreWalletAddressResolution
    typealias Token = @Sendable (String) async throws -> ApiToken?

    private let wallets: Wallets
    private var token: Token
    private(set) var walletRequests: [String] = []
    private(set) var tokenRequests: [String] = []
    private(set) var cancelledCount = 0

    init(walletsByChain: @escaping Wallets) {
        self.wallets = walletsByChain
        self.token = { _ in nil }
    }

    init(
        wallets: @escaping @Sendable (String) async throws -> WalletCoreWalletAddressResolution = { _ in throw TestError.unavailable },
        token: @escaping Token = { _ in nil }
    ) {
        self.wallets = { _, address in try await wallets(address) }
        self.token = token
    }

    func setToken(_ token: @escaping Token) { self.token = token }

    func resolve(_ address: String, chain: ApiChain) async throws -> WalletCoreWalletAddressResolution {
        walletRequests.append(address)
        do {
            return try await wallets(chain, address)
        } catch is CancellationError {
            cancelledCount += 1
            throw CancellationError()
        }
    }

    func fetchToken(_ address: String) async throws -> ApiToken? {
        tokenRequests.append(address)
        return try await token(address)
    }
}
