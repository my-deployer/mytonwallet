import Testing
@testable import WalletCore
import WalletContext

@Suite
struct NftTradeTitleTests {
    /// A marketplace trade of an NFT for 6.1 TON, as the SDK hands it: `isIncoming` tells which way the coins went
    private func trade(isIncoming: Bool) -> ApiActivity {
        .transaction(.init(id: "trade", kind: "transaction", externalMsgHashNorm: nil, timestamp: 0,
                           amount: isIncoming ? 5_794_933_333 : -6_100_000_000,
                           fromAddress: "seller", toAddress: "buyer", comment: nil, encryptedComment: nil, fee: 0,
                           tokenId: "toncoin", isIncoming: isIncoming, normalizedAddress: nil, type: .nftTrade,
                           metadata: nil, nft: nil, status: .completed))
    }

    @Test func aTradeThatBroughtCoinsIsASale() {
        #expect(trade(isIncoming: true).coreDisplayTitle.complete == lang("Sold NFT"))
        #expect(trade(isIncoming: true).coreDisplayTitle.inProgress == lang("Selling NFT"))
    }

    @Test func aTradeThatTookCoinsIsAPurchase() {
        #expect(trade(isIncoming: false).coreDisplayTitle.complete == lang("Bought NFT"))
        #expect(trade(isIncoming: false).coreDisplayTitle.inProgress == lang("Buying NFT"))
    }
}
