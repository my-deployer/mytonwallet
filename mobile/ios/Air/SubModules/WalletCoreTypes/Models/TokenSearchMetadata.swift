import Foundation
import UniversalSearchCore
import WalletContext

/// The same token vocabulary is used by in-app search and system entity queries.
public enum TokenSearchMetadata {
    private static let stablecoinPositions: [String: Int] = Dictionary(
        ApiChain.allCases.enumerated().flatMap { position, chain in
            (Array(chain.usdtTokenId.values) + Array(chain.usdcTokenId.values)).filter { !$0.isEmpty }.map { ($0, position) }
        },
        uniquingKeysWith: min
    )

    private static let mainnetBuiltInTokenIDs = builtInTokenIDs(.mainnet)
    private static let testnetBuiltInTokenIDs = builtInTokenIDs(.testnet)

    public static func entityID(tokenId: String) -> SearchEntityID {
        SearchEntityID("token:\(tokenId)")
    }

    /// The token list holds the built-in tokens of both networks. Some of them have one ID in the two.
    public static func isOfOtherNetwork(_ token: ApiToken, than network: ApiNetwork) -> Bool {
        let (own, other) = network == .mainnet
            ? (mainnetBuiltInTokenIDs, testnetBuiltInTokenIDs)
            : (testnetBuiltInTokenIDs, mainnetBuiltInTokenIDs)
        return other.contains(token.tokenId) && !own.contains(token.tokenId)
    }

    private static func builtInTokenIDs(_ network: ApiNetwork) -> Set<String> {
        let stablecoinIDs = ApiChain.allCases.flatMap { [$0.usdtTokenId[network], $0.usdcTokenId[network]] }
        return Set(stablecoinIDs.compactMap { $0 } + [network == .mainnet ? MYCOIN_TOKEN_ID : MYCOIN_TESTNET_TOKEN_ID])
    }

    public static func fields(for token: ApiToken, displayName: String? = nil) -> [SearchField] {
        // A chain's name also names its native coin
        let chainKind: SearchFieldKind = token.isNative ? .alias : .keyword
        var candidates: [(String?, SearchFieldKind, SearchFieldMatchPolicy)] = [
            (displayName ?? token.name, .title, .text),
            (token.name, .alias, .text),
            (token.localizedName, .alias, .text),
            (token.symbol, .symbol, .text),
            (token.tokenId, .identifier, .exact),
            (token.tokenAddress, .address, .exact),
            (token.label, .label, .text),
            (token.chain.title, chainKind, .text),
            (token.chain.rawValue, chainKind, .text),
        ]
        candidates += (token.keywords ?? []).map { (Optional($0), .keyword, .text) }
        var seen = Set<SearchField>()
        return candidates.compactMap { value, kind, policy in
            guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
            let field = SearchField(value, kind: kind, matchPolicy: policy, isCaseSensitive: policy == .exact && !token.chain.isEvm)
            return seen.insert(field).inserted ? field : nil
        }
    }

    public static func signals(for token: ApiToken) -> SearchSignals {
        var traits: SearchTraits = []
        if token.isPopular == true { traits.insert(.popular) }
        if let price = token.priceUsd, price.isFinite, price > 0 { traits.insert(.hasMarketData) }

        return SearchSignals(
            traits: traits,
            stablecoinPosition: stablecoinPositions[token.tokenId],
            nativePosition: token.isNative ? ApiChain.allCases.firstIndex(of: token.chain) : nil
        )
    }

    public static func matchingTokens(_ query: String, tokens: [ApiToken]) -> [ApiToken] {
        let tokenByID = Dictionary(tokens.map { (entityID(tokenId: $0.tokenId), $0) }, uniquingKeysWith: { first, _ in first })
        let documents = tokenByID.map { id, token in
            SearchDocument(
                id: id,
                kind: token.isRwaStock ? .stock : .token,
                fields: fields(for: token),
                signals: signals(for: token)
            )
        }
        return UniversalSearchEngine().search(query, in: UniversalSearchIndex(documents: documents))
            .compactMap { tokenByID[$0.id] }
    }
}
