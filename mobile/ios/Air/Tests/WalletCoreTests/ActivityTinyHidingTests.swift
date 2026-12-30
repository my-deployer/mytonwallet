import Testing
@testable import WalletCore
import WalletContext

@Suite("Activity Tiny Hiding")
struct ActivityTinyHidingTests {
    @Test
    func `a tiny burn with no recipient is hidden while the user's own sends stay`() {
        let burn = activity(id: "burn", toAddress: "", type: .burn)
        let burnWithoutAddress = activity(id: "burn-without-address", toAddress: nil, type: .burn)
        let burnToAddress = activity(id: "burn-to-address", toAddress: "burn-address", type: .burn)
        let send = activity(id: "send", toAddress: "friend", type: nil)
        let activities = [burn, burnWithoutAddress, burnToAddress, send]

        let visibleIDs = ActivityVisibilityFilter.visibleIDs(
            activities.map(\.id),
            activitiesById: Dictionary(uniqueKeysWithValues: activities.map { ($0.id, $0) }),
            accountId: "0-mainnet",
            token: nil,
            poisoningCache: PoisoningCache(),
            hideTinyTransfers: true
        )

        #expect(visibleIDs == ["burn-to-address", "send"])
    }

    private func activity(id: String, toAddress: String?, type: ApiTransactionType?) -> ApiActivity {
        .transaction(ApiTransactionActivity(
            id: id,
            kind: "transaction",
            externalMsgHashNorm: nil,
            timestamp: 0,
            amount: -1,
            fromAddress: "wallet",
            toAddress: toAddress,
            comment: nil,
            encryptedComment: nil,
            fee: 0,
            tokenId: SOLANA_TOKEN_ID,
            isIncoming: false,
            normalizedAddress: nil,
            type: type,
            metadata: nil,
            nft: nil,
            status: .confirmed
        ))
    }
}
