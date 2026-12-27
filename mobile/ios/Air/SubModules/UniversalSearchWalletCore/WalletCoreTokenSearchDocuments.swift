import Foundation
import UniversalSearchCore
import WalletCore
import WalletCoreTypes

/// Shared token fields and signals. Callers decide which tokens are eligible. A token given twice, as the catalogue and
/// the swap list both have it, opens as the first one and has the texts, the price and the popularity of either.
public enum WalletCoreTokenSearchDocuments {
    public static func documents(
        tokens: [ApiToken],
        balances: [MTokenBalance],
        trackedTokenIds: Set<String>
    ) -> [SearchDocument] {
        var balanceByTokenId: [String: (isHeld: Bool, baseCurrencyValue: Double)] = [:]
        for balance in balances {
            var aggregate = balanceByTokenId[balance.tokenId] ?? (false, 0)
            aggregate.isHeld = aggregate.isHeld || balance.balance > 0
            if let value = balance.toBaseCurrency, value.isFinite {
                aggregate.baseCurrencyValue += max(0, value)
            }
            balanceByTokenId[balance.tokenId] = aggregate
        }

        return Dictionary(grouping: tokens, by: \.tokenId)
            .map { tokenId, tokens in
                let balance = balanceByTokenId[tokenId]
                var document = document(token: tokens[0])
                for token in tokens.dropFirst() {
                    let other = Self.document(token: token)
                    document.addTexts(of: other)
                    document.signals.traits.formUnion(other.signals.traits)
                }
                if balance?.isHeld == true {
                    document.signals.traits.insert(.held)
                }
                if trackedTokenIds.contains(tokenId) {
                    document.signals.traits.insert(.tracked)
                }
                document.signals.baseCurrencyValue = balance?.baseCurrencyValue

                return document
            }
            .sorted { $0.id < $1.id }
    }

    public static func document(token: ApiToken) -> SearchDocument {
        let displayName = token.displayName(strippingLabelWhenShown: true)
        return SearchDocument(
            id: TokenSearchMetadata.entityID(tokenId: token.tokenId),
            kind: token.isRwaStock ? .stock : .token,
            fields: TokenSearchMetadata.fields(for: token, displayName: displayName),
            attributes: makeSearchAttributes([
                (WalletCoreSearchAttributeKey.tokenId, token.tokenId),
                (WalletCoreSearchAttributeKey.iconURL, token.image),
            ]),
            asset: SearchAsset(names: [displayName, token.name, token.localizedName].compactMap { $0 }, symbol: token.symbol),
            signals: TokenSearchMetadata.signals(for: token)
        )
    }
}
