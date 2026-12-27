import Foundation
import Testing
import WalletContext
@testable import WalletCore

@MainActor
struct TestCardReturnTests {
    private let owner = "UQB-anbTtZhmf-KztXAQVWyrlUBC04Ah60ao_ar9rthihczy"
    private let card = "EQBtqQlC09xW_oOHJOrMofDmFndOrY7zCjd7bYELIoabO9JC"
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private var payload: String {
        """
        {"testCardReturns":{"ownerAddress":"\(owner)","nftAddresses":["\(card)"],
        "expiresAt":1800000000001,"recipientAddress":"untrusted"}}
        """
    }

    private var nft: ApiNft {
        ApiNft(chain: .ton, ownerAddress: owner, address: card, collectionAddress: MYWALLET_CARDS_COLLECTION, isOnSale: false)
    }

    private func wallet(_ id: String = "0-mainnet", type: AccountType = .mnemonic) -> MAccount {
        MAccount(id: id, title: nil, type: type, byChain: [.ton: .init(address: owner)])
    }

    private func update(_ store: AccountConfigStore, _ json: String, id: String = "0-mainnet") throws {
        let config = try JSONDecoder().decode(ApiAccountConfig.self, from: Data(json.utf8))
        store.walletCore(event: .updateAccountConfig(.init(accountId: id, accountConfig: config)))
    }

    @Test func prefillOnlyTheListedNftAndPinnedReserve() throws {
        let store = AccountConfigStore()
        try update(store, payload)
        let config = store.for(accountId: "0-mainnet")
        let transfer = try #require(config.testCardReturn(nft: nft, currentAccount: wallet(), now: now))
        #expect(transfer.mode == .returnTestCard)
        #expect(transfer.address == "EQBZ_a1Jzr-HQCXsMN1JTSzdrh0aGHJ1V5BchkSq5a9kYol2")
        #expect(transfer.nfts == [nft])
        #expect(transfer.amount == nil)
        #expect(transfer.binaryPayload == nil)
        #expect(transfer.commentOrMemo == nil)
        #expect(config.testCardReturn(nft: nft, currentAccount: wallet(), now: now.addingTimeInterval(0.001)) == nil)
    }

    @Test func rejectAnotherAccountNetworkOrOwner() throws {
        let store = AccountConfigStore()
        try update(store, payload)
        let config = store.for(accountId: "0-mainnet")
        #expect(config.testCardReturn(nft: nft, currentAccount: wallet("1-mainnet"), now: now) == nil)
        #expect(config.testCardReturn(nft: nft, currentAccount: wallet(type: .view), now: now) == nil)
        var blocked = wallet()
        blocked.secretState = .recoveryRequired
        #expect(config.testCardReturn(nft: nft, currentAccount: blocked, now: now) == nil)
        blocked = wallet()
        blocked.byChain["ton"]?.isMultisig = true
        #expect(config.testCardReturn(nft: nft, currentAccount: blocked, now: now) == nil)
        var other = wallet()
        other.byChain["ton"]?.address = "another"
        #expect(config.testCardReturn(nft: nft, currentAccount: other, now: now) == nil)
        other.byChain.removeAll()
        #expect(config.testCardReturn(nft: nft, currentAccount: other, now: now) == nil)
        try update(store, payload, id: "0-testnet")
        let testnet = store.for(accountId: "0-testnet")
        #expect(testnet.testCardReturn(nft: nft, currentAccount: wallet("0-testnet"), now: now) == nil)
        try update(store, payload.replacingOccurrences(of: owner, with: "another"))
        #expect(config.testCardReturn(nft: nft, currentAccount: wallet(), now: now) == nil)
    }

    @Test func rejectUnlistedUnavailableOrUnownedCards() throws {
        let store = AccountConfigStore()
        try update(store, payload)
        let config = store.for(accountId: "0-mainnet")
        var candidate = nft
        candidate.address = card.lowercased()
        #expect(config.testCardReturn(nft: candidate, currentAccount: wallet(), now: now) == nil)
        candidate = nft
        candidate.isOnSale = true
        #expect(config.testCardReturn(nft: candidate, currentAccount: wallet(), now: now) == nil)
        candidate = nft
        candidate.ownerAddress = nil
        #expect(config.testCardReturn(nft: candidate, currentAccount: wallet(), now: now) == nil)
        candidate.ownerAddress = "another"
        #expect(config.testCardReturn(nft: candidate, currentAccount: wallet(), now: now) == nil)
        candidate = nft
        candidate.collectionAddress = nil
        #expect(config.testCardReturn(nft: candidate, currentAccount: wallet(), now: now) == nil)
        candidate = nft
        candidate.chain = .solana
        #expect(config.testCardReturn(nft: candidate, currentAccount: wallet(), now: now) == nil)
    }

    @Test func missingOrInvalidConfigRevokesPreviouslyGrantedAccess() throws {
        let store = AccountConfigStore()
        let config = store.for(accountId: "0-mainnet")
        for replacement in ["{}", #"{"testCardReturns":null}"#, payload.replacingOccurrences(of: "1800000000001", with: "true")] {
            try update(store, payload)
            #expect(config.testCardReturn(nft: nft, currentAccount: wallet(), now: now) != nil)
            try update(store, replacement)
            #expect(config.testCardReturn(nft: nft, currentAccount: wallet(), now: now) == nil)
        }
    }
}
