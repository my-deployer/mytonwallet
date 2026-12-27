import Foundation
import WalletContext
import WalletCoreTypes

/// How a link names a token: `{ticker}`, `{chain}:{ticker}` or a token ID, `{chain}:{address}`
public struct LinkTokenName {
    private static let toncoinTickers = ["gram", "ton", "toncoin"]

    public let chain: ApiChain?
    /// The part after the chain, a ticker or an address
    public let value: String
    private let ticker: String

    public init(_ identifier: String) {
        if let separator = identifier.firstIndex(of: ":") {
            chain = ApiChain(rawValue: identifier[..<separator].lowercased()) ?? .other("")
            value = String(identifier[identifier.index(after: separator)...])
        } else {
            chain = nil
            value = identifier
        }
        ticker = Self.normalizeTicker(value)
    }

    var tokenId: String? {
        chain.map { "\($0.rawValue):\(value)" }
    }

    /// Whether the name is the ID of the token, or its ticker, on the chain if the link names one
    public func matches(_ token: ApiToken) -> Bool {
        if token.tokenId == tokenId { return true }
        return !ticker.isEmpty && (chain == nil || token.chain == chain) && Self.normalizeTicker(token.symbol) == ticker
    }

    /// The market open to trading that a ticker names
    public static func findMarket(ticker: String, in assets: [ApiPerpsAsset]) -> ApiPerpsAsset? {
        let ticker = foldTicker(ticker)
        return assets
            .filter { $0.tradingAvailability?.isAvailable != false }
            .market(listedAs: toncoinTickers.contains(ticker) ? toncoinTickers : [ticker])
    }

    private static func normalizeTicker(_ ticker: String) -> String {
        let ticker = foldTicker(ticker)
        return toncoinTickers.contains(ticker) ? toncoinTickers[0] : ticker
    }

    private static func foldTicker(_ ticker: String) -> String {
        ticker
            .replacingOccurrences(of: "₮", with: "T")
            .decomposedStringWithCompatibilityMapping
            .folding(options: .diacriticInsensitive, locale: nil)
            .lowercased()
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// Finds the token that a link names. Anyone can issue a token with a known ticker, so an official token wins over a
/// popular one, and a ticker that several other listed tokens share names none of them. Until the catalogue loads, such
/// a rival can be missing, so only an ID or an official token is found.
public struct LinkTokenResolver {
    private enum TrustTier: Comparable {
        case listed
        case popular
        case official
    }

    /// The tokens to choose from, some of which only the wallet knows
    private let tokensById: [String: ApiToken]
    /// The swap catalogue, whose tokens the backend lists, whatever their flag says
    private let swapTokenIds: Set<String>
    private let isCatalogLoaded: Bool
    private let accountChains: Set<ApiChain>
    private let balances: [String: BigInt]
    private let officialTokenIds: Set<String>

    public init(tokensById: [String: ApiToken], swapTokenIds: Set<String>, isCatalogLoaded: Bool, network: ApiNetwork,
                accountChains: Set<ApiChain>, balances: [String: BigInt]) {
        self.tokensById = tokensById
        self.swapTokenIds = swapTokenIds
        self.isCatalogLoaded = isCatalogLoaded
        self.accountChains = accountChains
        self.balances = balances
        officialTokenIds = Self.officialTokenIds(on: network)
    }

    public func findToken(_ identifier: String) -> ApiToken? {
        let name = LinkTokenName(identifier)
        if let token = name.tokenId.flatMap({ tokensById[$0] }) { return token }

        var bestTier: TrustTier = isCatalogLoaded ? .listed : .official
        var candidates: [ApiToken] = []
        for token in tokensById.values where name.matches(token) {
            guard let tier = trustTier(of: token), tier >= bestTier else { continue }
            if tier > bestTier { candidates = [] }
            bestTier = tier
            candidates.append(token)
        }

        if candidates.count > 1, bestTier == .listed { return nil }
        return pickPreferredToken(candidates)
    }

    private static func officialTokenIds(on network: ApiNetwork) -> Set<String> {
        var tokenIds: Set<String> = [network == .testnet ? MYCOIN_TESTNET_TOKEN_ID : MYCOIN_TOKEN_ID]
        for config in ApiChain.allCases.map(\.config) {
            tokenIds.insert(config.nativeToken.tokenId)
            if let usdt = config.usdtTokenId[network] { tokenIds.insert(usdt) }
            if let usdc = config.usdcTokenId[network] { tokenIds.insert(usdc) }
            if network == .mainnet { tokenIds.formUnion(config.additionalStablecoinIds) }
        }
        return tokenIds
    }

    /// Nil for a token that the backend does not list, such as one that anyone sent to the wallet or one added by address
    private func trustTier(of token: ApiToken) -> TrustTier? {
        if officialTokenIds.contains(token.tokenId) { return .official }
        guard token.isFromBackend == true || swapTokenIds.contains(token.tokenId) else { return nil }
        return token.isPopular == true ? .popular : .listed
    }

    /// The token the wallet holds the most of, then one on a chain of the wallet, then the first in the display order of
    /// chains. A full tie names none: such tokens share a chain.
    private func pickPreferredToken(_ candidates: [ApiToken]) -> ApiToken? {
        let maxDecimals = candidates.map(\.decimals).max() ?? 0
        let ranked = candidates.map { token -> (token: ApiToken, rank: (BigInt, Int, Int)) in
            // The candidates share a ticker, so their amounts compare without prices, which load later
            let amount = convertDecimalsKeepingDoubleValue(
                balances[token.tokenId] ?? 0, fromDecimals: token.decimals, toDecimals: maxDecimals
            )
            let chainIndex = ApiChain.allCases.firstIndex(of: token.chain) ?? ApiChain.allCases.count
            return (token, (amount, accountChains.contains(token.chain) ? 1 : 0, -chainIndex))
        }

        guard let best = ranked.max(by: { $0.rank < $1.rank }) else { return nil }
        return ranked.filter { $0.rank == best.rank }.count == 1 ? best.token : nil
    }
}
