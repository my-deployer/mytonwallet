import Foundation
import UniversalSearchCore
import WalletCore
import WalletCoreTypes

public struct WalletCoreAddressSearchInput: Sendable {
    public let accountID: String
    public let network: ApiNetwork
    /// The chains an address or a domain is checked on
    public let chains: [ApiChain]
    /// The chains whose tokens the current wallet holds
    public let tokenChains: [ApiChain]
    public let accounts: [MAccount]
    public let knownTokens: [ApiToken]

    public init(
        accountID: String,
        network: ApiNetwork,
        chains: [ApiChain] = ApiChain.allCases,
        tokenChains: [ApiChain] = ApiChain.allCases,
        accounts: [MAccount] = [],
        knownTokens: [ApiToken] = []
    ) {
        self.accountID = accountID
        self.network = network
        self.chains = chains
        self.tokenChains = tokenChains
        self.accounts = accounts
        self.knownTokens = knownTokens
    }
}

public struct WalletCoreWalletAddressResolution: Equatable, Sendable {
    public let addressName: String?
    public let resolvedAddress: String?
    public let error: String?

    public init(
        addressName: String? = nil,
        resolvedAddress: String? = nil,
        error: String? = nil
    ) {
        self.addressName = addressName
        self.resolvedAddress = resolvedAddress
        self.error = error
    }
}

public enum WalletCoreExternalWalletIdentity {
    /// One EVM address is the same wallet on every EVM chain
    public static func entityID(chain: ApiChain, address: String) -> SearchEntityID {
        SearchEntityID("external-wallet:\(chain.isEvm ? "evm" : chain.rawValue):\(chain.canonicalAddress(address))")
    }
}

/// The checks of one typed address or domain: which requests it needs, what their replies confirm and which to repeat.
struct WalletCoreAddressLookup {
    enum Request: Hashable, Sendable {
        case wallet(ApiChain)
        case token(ApiChain, address: String)

        var lookup: SearchLookup {
            switch self {
            case .wallet: .wallet
            case .token: .token
            }
        }
    }

    enum Reply: Sendable {
        case wallet(WalletCoreWalletAddressResolution)
        /// `nil` when the contract at the address is not a token
        case token(ApiToken?)
        case failed
    }

    private enum State {
        case loading
        case done
        case failed
    }

    private struct ExternalWallet {
        let chain: ApiChain
        let address: String
        let name: String?
    }

    /// The chain does not accept the address after all, and a repeated check would say the same
    private static let addressErrors: Set<String> = [
        ApiCommonError.invalidAddress.rawValue, ApiTransactionDraftError.invalidAddressFormat.rawValue,
    ]

    let typedText: String
    /// The typed address or domain as the SDK takes it
    let text: String
    let input: WalletCoreAddressSearchInput
    private let accounts: [MAccount]
    private let accountIDsByWallet: [SearchEntityID: Set<String>]
    private let knownTokens: [ApiToken]
    private var states: [Request: State] = [:]
    private var savedAccountIDs: Set<String> = []
    private var externalWallets: [ApiChain: ExternalWallet] = [:]
    private var tokens: [ApiToken] = []

    init(typedText: String, input: WalletCoreAddressSearchInput) {
        self.typedText = typedText
        self.text = Self.sdkText(typedText, chains: input.chains, network: input.network)
        self.input = input
        let accounts = input.accounts.filter { $0.network == input.network && !$0.isTemporaryView }
        self.accounts = accounts
        self.accountIDsByWallet = accounts.reduce(into: [:]) { accountIDs, account in
            for (chain, info) in account.orderedChains {
                let walletID = WalletCoreExternalWalletIdentity.entityID(chain: chain, address: info.address)
                accountIDs[walletID, default: []].insert(account.id)
            }
        }
        self.knownTokens = input.knownTokens.filter { !TokenSearchMetadata.isOfOtherNetwork($0, than: input.network) }
    }

    static func isAddress(_ text: String, chains: [ApiChain] = ApiChain.allCases) -> Bool {
        let text = sdkText(text, chains: chains, network: .mainnet)
        return chains.contains { $0.isValidAddressOrDomain(text) }
    }

    /// The SDK knows the zones of domains in lower case and TON addresses in the Base64 for URLs
    private static func sdkText(_ text: String, chains: [ApiChain], network: ApiNetwork) -> String {
        if chains.contains(where: { $0.isValidDomain(text) }) { return text.lowercased() }

        return chains.lazy.compactMap { $0.sdkAddress(text, network: network) }.first ?? text
    }

    /// The first requests. A wallet that is already saved needs no check, while a domain may have moved since, and
    /// another chain may have a wallet of its own at the same address.
    mutating func start() -> [Request] {
        let chains = ApiChain.lookupChains(for: text, in: input.chains).filter {
            $0.isAddress(text, usableIn: input.network)
        }
        let addressChains = chains.filter { !$0.isValidDomain(text) }
        savedAccountIDs = Set(addressChains.flatMap { findAccountIDs(at: text, chain: $0) })
        let walletChains = chains.filter { $0.isValidDomain(text) || findAccountIDs(at: text, chain: $0).isEmpty }
        return begin(walletChains.map(Request.wallet) + addressChains.compactMap { findToken(at: text, chain: $0) })
    }

    /// Returns the requests the reply leads to: a domain is resolved first, and then its address is checked as if typed
    mutating func handle(_ reply: Reply, to request: Request) -> [Request] {
        switch (request, reply) {
        case (.wallet(let chain), .wallet(let resolution)):
            return handleWallet(resolution, chain: chain)
        case (.token, .token(let token)):
            states[request] = .done
            if let token { tokens.append(token) }
        default:
            states[request] = .failed
        }

        return []
    }

    mutating func retry(_ lookup: SearchLookup) -> [Request] {
        guard state(of: lookup) == .failed else { return [] }

        return begin(states.filter { $0.key.lookup == lookup && $0.value == .failed }.map(\.key))
    }

    var lookups: [SearchLookup: SearchLookupState] {
        [SearchLookup.wallet, .token].reduce(into: [:]) { $0[$1] = state(of: $1) }
    }

    var documents: [SearchDocument] {
        let typedField = SearchField(typedText, kind: isDomain ? .domain : .address, matchPolicy: .exact)
        let savedDocuments = WalletCoreWalletSearchSource.documents(
            accounts: accounts.filter { savedAccountIDs.contains($0.id) }
        )
        return (savedDocuments + tokens.map(WalletCoreTokenSearchDocuments.document)).map {
            var document = $0
            document.addFields([typedField])
            return document
        } + makeExternalWalletDocuments(typedField: typedField)
    }

    private var isDomain: Bool {
        input.chains.contains { $0.isValidDomain(text) }
    }

    private func state(of lookup: SearchLookup) -> SearchLookupState? {
        let states = states.filter { $0.key.lookup == lookup }.values
        if states.contains(.loading) { return .loading }

        return states.contains(.failed) ? .failed : nil
    }

    private mutating func begin(_ requests: [Request]) -> [Request] {
        requests.forEach { states[$0] = .loading }
        return requests
    }

    private mutating func handleWallet(_ resolution: WalletCoreWalletAddressResolution, chain: ApiChain) -> [Request] {
        let request = Request.wallet(chain)
        let isDomain = chain.isValidDomain(text)
        let resolvedAddress = resolution.resolvedAddress?.nilIfEmpty ?? (isDomain ? nil : text)
        guard resolution.error == nil, let address = resolvedAddress else {
            let isRejected = !isDomain && resolution.error.map(Self.addressErrors.contains) == true
            states[request] = isRejected ? .done : .failed
            return []
        }

        states[request] = .done
        let accountIDs = findAccountIDs(at: address, chain: chain)
        savedAccountIDs.formUnion(accountIDs)
        if accountIDs.isEmpty {
            externalWallets[chain] = ExternalWallet(
                chain: chain,
                address: address,
                name: resolution.addressName?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
            )
        }

        return isDomain ? begin([findToken(at: address, chain: chain)].compactMap { $0 }) : []
    }

    private mutating func findToken(at address: String, chain: ApiChain) -> Request? {
        guard input.tokenChains.contains(chain) else { return nil }

        let isSameAddress = chain.makeAddressMatcher(address)
        let foundTokens = knownTokens.filter { $0.chain == chain && $0.tokenAddress.map(isSameAddress) == true }
        tokens += foundTokens
        return foundTokens.isEmpty && chain.canImportTokens ? .token(chain, address: address) : nil
    }

    private func findAccountIDs(at address: String, chain: ApiChain) -> Set<String> {
        accountIDsByWallet[WalletCoreExternalWalletIdentity.entityID(chain: chain, address: address)] ?? []
    }

    private func makeExternalWalletDocuments(typedField: SearchField) -> [SearchDocument] {
        let wallets = input.chains.compactMap { externalWallets[$0] }
        let walletsByID = Dictionary(grouping: wallets) {
            WalletCoreExternalWalletIdentity.entityID(chain: $0.chain, address: $0.address)
        }
        return walletsByID.sorted { $0.key < $1.key }.map { id, wallets in
            SearchDocument(
                id: id,
                kind: .wallet,
                fields: [typedField, SearchField(wallets[0].address, kind: .address, matchPolicy: .exact)],
                attributes: makeSearchAttributes([
                    (WalletCoreSearchAttributeKey.address, wallets[0].address),
                    (WalletCoreSearchAttributeKey.addressName, wallets.lazy.compactMap(\.name).first),
                    (WalletCoreSearchAttributeKey.chain, wallets[0].chain.rawValue),
                    (WalletCoreSearchAttributeKey.compatibleChains, wallets.map(\.chain.rawValue).joined(separator: ",")),
                    (WalletCoreSearchAttributeKey.domain, isDomain ? text : nil),
                    (WalletCoreSearchAttributeKey.inputAddressOrDomain, text),
                    (WalletCoreSearchAttributeKey.network, input.network.rawValue),
                ]),
                signals: SearchSignals(traits: [.external, .viewOnly])
            )
        }
    }
}
