import Foundation
import WalletContext

public let FALLBACK_CHAIN: ApiChain = .ton
public func isUtxoChain(_ chain: ApiChain) -> Bool {
    switch chain {
    case .bitcoin, .bitcoincash, .litecoin, .dogecoin, .zcash:
        return true
    default:
        return false
    }
}

@dynamicMemberLookup
public enum ApiChain: Equatable, Hashable, Codable, Sendable, CaseIterable {
    case ton
    case tron
    case solana
    case bitcoin
    case litecoin
    case bitcoincash
    case dogecoin
    case zcash
    case ethereum
    case base
    case bnb
    case polygon
    case arbitrum
    case optimism
    case monad
    case avalanche
    case hyperliquid
    case robinhood
    case arc
    case other(String)

    public init?(rawValue: String) {
        let rawValue = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !rawValue.isEmpty else { return nil }
        switch rawValue {
        case "ton":
            self = .ton
        case "tron":
            self = .tron
        case "solana":
            self = .solana
        case "bitcoin":
            self = .bitcoin
        case "litecoin":
            self = .litecoin
        case "bitcoincash":
            self = .bitcoincash
        case "dogecoin":
            self = .dogecoin
        case "zcash":
            self = .zcash
        case "ethereum":
            self = .ethereum
        case "base":
            self = .base
        case "bnb":
            self = .bnb
       case "polygon":
           self = .polygon
        case "arbitrum":
            self = .arbitrum
        case "optimism":
            self = .optimism
       case "monad":
           self = .monad
       case "avalanche":
           self = .avalanche
        case "hyperliquid":
            self = .hyperliquid
        case "robinhood":
            self = .robinhood
        case "arc":
            self = .arc
        default:
            self = .other(rawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .ton:
            "ton"
        case .tron:
            "tron"
        case .solana:
            "solana"
        case .bitcoin:
            "bitcoin"
        case .litecoin:
            "litecoin"
        case .bitcoincash:
            "bitcoincash"
        case .dogecoin:
            "dogecoin"
        case .zcash:
            "zcash"
        case .ethereum:
            "ethereum"
        case .base:
            "base"
        case .bnb:
            "bnb"
       case .polygon:
           "polygon"
        case .arbitrum:
            "arbitrum"
        case .optimism:
            "optimism"
       case .monad:
           "monad"
       case .avalanche:
           "avalanche"
        case .hyperliquid:
            "hyperliquid"
        case .robinhood:
            "robinhood"
        case .arc:
            "arc"
        case .other(let rawValue):
            rawValue
        }
    }

    public var isSupported: Bool {
        isSupportedChain(self)
    }

    public func normalizeAddress(_ address: String) -> String {
        guard self == .bitcoincash else { return address }

        let trimmed = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let separator = trimmed.firstIndex(of: ":") else { return trimmed }

        let prefix = trimmed[..<separator].lowercased()
        guard prefix == "bitcoincash" || prefix == "bchtest" else { return trimmed }

        return String(trimmed[trimmed.index(after: separator)...])
    }

    /// The form that every spelling of one address shares
    public func canonicalAddress(_ address: String) -> String {
        switch self {
        case .ton:
            return TonAddress(address)?.rawForm ?? address
        case .bitcoincash:
            // Its own format ignores the letter case, unlike the one it shares with Bitcoin
            let payload = normalizeAddress(address)
            return payload.first.map("13".contains) == true ? payload : payload.lowercased()
        default:
            return isEvm ? address.lowercased() : address
        }
    }

    /// Tells whether an address is another spelling of the given one. The given address is taken apart once, as it may be
    /// compared with every known token.
    public func makeAddressMatcher(_ address: String) -> (String) -> Bool {
        if self == .ton {
            let spellings = TonAddress(address)?.spellings ?? [address]
            return { spellings.contains($0) }
        }

        let canonicalAddress = canonicalAddress(address)
        return { self.canonicalAddress($0) == canonicalAddress }
    }

    /// The address in the spelling the SDK accepts, or nil when the text needs no other one
    public func sdkAddress(_ address: String, network: ApiNetwork) -> String? {
        self == .ton ? TonAddress.sdkForm(address, network: network) : nil
    }

    /// An address may name the network it belongs to
    public func isAddress(_ address: String, usableIn network: ApiNetwork) -> Bool {
        switch self {
        case .ton: network == .testnet || TonAddress(address)?.isTestOnly != true
        case .bitcoincash: !address.lowercased().hasPrefix(network == .testnet ? "bitcoincash:" : "bchtest:")
        default: true
        }
    }

    public static let allCases: [ApiChain] = getSupportedChains()
    
    public var config: ChainConfig {
        getChainConfig(chain: self)
    }
    
    public subscript<V>(dynamicMember keyPath: KeyPath<ChainConfig, V>) -> V {
        config[keyPath: keyPath]
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let rawValue = try container.decode(String.self)
        guard let chain = ApiChain(rawValue: rawValue) else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "ApiChain raw value cannot be empty")
        }
        self = chain
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

public func getChainByTokenId(_ tokenId: String) -> ApiChain? {
    let parts = tokenId.split(separator: ":", maxSplits: 1)
    guard parts.count == 2, !parts[1].isEmpty,
          let chain = ApiChain(rawValue: String(parts[0])), chain.isSupported else { return nil }
    return chain
}

public func getChainByNativeTokenId(_ tokenId: String) -> ApiChain? {
    ApiChain.allCases.first {
        $0.nativeToken.tokenId == tokenId
    }
}

// MARK: - ChainConfig extensions

public extension ApiChain {
    static let viewAccountEvmParam = "evm"

    static var evmChains: [ApiChain] {
        allCases.filter(\.isEvm)
    }

    var isEvm: Bool {
        config.chainStandard == .ethereum
    }

    var isOfframpSupported: Bool {
        guard isSupported else { return false }
        return config.isOffRampSupported
    }

    /**
     The chains whose wallets a Ledger account can get, one for each standard: a wallet of a chain with a standard, such
     as Ethereum, is also the wallet of the other chains of that standard
     */
    static var ledgerChains: [ApiChain] {
        allCases.filter { chain in
            chain.isLedgerSupported && (chain.chainStandard == nil || chain.chainStandard == chain)
        }
    }

    /// The name of the Ledger app that signs for the chain: the app of the chain's standard, such as Ethereum
    var ledgerAppName: String {
        (config.chainStandard ?? self).title
    }

    /// The name of that app on the device for the network, which may differ from `ledgerAppName`, such as Tron or
    /// Bitcoin Test
    func ledgerDeviceAppName(network: ApiNetwork) -> String? {
        (config.chainStandard ?? self).config.ledgerAppNames[network]
    }

    /// Whether the chain's Ledger app signs a dApp's message in the form the dApp checks
    var canLedgerSignMessages: Bool {
        config.isLedgerSupported && config.isLedgerMessageSigningSupported
    }

    var isSendToSelfAllowed: Bool {
        switch self {
        case .ton: true
        default: false
        }
    }
}

// MARK: - Gas

public extension ApiChain {
    struct Gas {
        public let maxSwap: BigInt?
        public let maxTransfer: BigInt
        public let maxTransferToken: BigInt
    }
    
    var gas: Gas {
        switch self {
        case .ton:
            return Gas(
                maxSwap: 400_000_000,
                maxTransfer: 15_000_000,
                maxTransferToken: 60_000_000,
            )
        case .tron:
            return Gas(
                maxSwap: nil,
                maxTransfer: 1_000_000,
                maxTransferToken: 30_000_000,
            )
        case .solana:
            return Gas(
                maxSwap: nil,
                maxTransfer: 0,
                maxTransferToken: 0,
            )
        default:
            return Gas(
                maxSwap: nil,
                maxTransfer: 0,
                maxTransferToken: 0,
            )
        }
    }
}
