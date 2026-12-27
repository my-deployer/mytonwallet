import UniversalSearchCore
import WalletCore
import WalletCoreTypes

/// Ranks a caller's token candidates by the same fields and signals as Universal Search, with the user's own first
public struct WalletCoreTokenSearch {
    private var index = UniversalSearchIndex()
    private var selections: [SearchEntityID: SearchInteractionSignal] = [:]
    private let engine = UniversalSearchEngine(policy: .tokenPicker)
    private let interactionStore: WalletCoreSearchInteractionStore

    public init(interactionStore: WalletCoreSearchInteractionStore = .tokenPicker) {
        self.interactionStore = interactionStore
    }

    public mutating func update(
        accountID: String,
        tokens: [ApiToken],
        balances: [MTokenBalance],
        trackedTokenIds: Set<String>
    ) {
        let documents = WalletCoreTokenSearchDocuments.documents(
            tokens: tokens,
            balances: balances,
            trackedTokenIds: trackedTokenIds
        )
        index = UniversalSearchIndex(documents: documents, reusing: index)
        selections = interactionStore.selections(scopeID: accountID)
    }

    public func search(_ query: String) -> [String] {
        engine.search(query, in: index, selections: selections).compactMap {
            $0.document.attributeValue(for: WalletCoreSearchAttributeKey.tokenId)
        }
    }

    public func recordSelection(tokenId: String, accountID: String) {
        interactionStore.recordSelection(
            of: TokenSearchMetadata.entityID(tokenId: tokenId),
            scopeID: accountID
        )
    }
}
