import Foundation
import Testing
@testable import UIDapp
import WalletContext
@testable import WalletCore

@Suite("Dapp confirmation summary")
@MainActor
struct DappConfirmationHeaderTests {
    @Test
    func tokenTransferUsesPayloadAmountInsteadOfAttachedNativeCurrency() throws {
        let payload = try JSONDecoder().decode(ApiParsedPayload.self, from: Data(
            #"{"type":"tokens:transfer-non-standard","queryId":"0","amount":"748210000","destination":"recipient","tokenId":"\#(TON_USDT_TOKEN_ID)"}"#.utf8
        ))
        let header = makeHeader(transactions: [transfer(payload: payload)])
        guard case .token(let amount) = try #require(header.assets.first) else {
            Issue.record("Expected the transferred token")
            return
        }
        #expect(amount.amount == 748_210_000)
        #expect(amount.token.tokenId == TON_USDT_TOKEN_ID)
    }

    @Test
    func nftWithoutMetadataRetainsItsIdentity() throws {
        let payload = try JSONDecoder().decode(ApiParsedPayload.self, from: Data(
            #"{"type":"nft:transfer","queryId":"0","newOwner":"recipient","responseDestination":"sender","forwardAmount":"0","nftAddress":"nft","nftName":"Durov’s Cap #777"}"#.utf8
        ))
        let header = makeHeader(transactions: [transfer(payload: payload)])
        guard case .nft(let nft) = try #require(header.assets.first) else {
            Issue.record("Expected NFT rather than attached native currency")
            return
        }
        #expect(nft.nft == nil)
        #expect(nft.nftName == "Durov’s Cap #777")
        #expect(nft.nftAddress == "nft")
    }

    @Test(arguments: [false, true])
    func hiddenUnknownOrDangerousRequestsDoNotDisplayMisleadingAssets(dangerous: Bool) {
        var unknown = transfer()
        unknown.isUnknown = true
        var flagged = transfer()
        flagged.isDangerous = dangerous
        #expect(makeHeader(transactions: [unknown]).assets.isEmpty)
        #expect(makeHeader(transactions: [flagged], hidden: !dangerous).assets.isEmpty)
    }

    @Test
    func twoFactorTopUpAddedByTheWalletIsNotSummarizedAsATransfer() throws {
        let header = makeHeader(transactions: [transfer(), try mfaRefill()])
        #expect(header.assets.count == 1)
        guard case .token(let amount) = try #require(header.assets.first) else {
            Issue.record("Expected the requested transfer's token")
            return
        }
        #expect(amount.amount == 50_000_000)
    }

    @Test
    func twoFactorTopUpAddedByTheWalletKeepsTheAmountOfAKnownToken() throws {
        // 1,000,000 base units of the six-decimal USD₮ are 1 USD₮
        let header = makeHeader(transactions: [transfer(payload: try jettonTransfer(tokenId: TON_USDT_TOKEN_ID)), try mfaRefill()])
        #expect(header.compactSummary == "1 USD₮")
    }

    @Test
    func tokenWithoutMetadataShowsNoAmountBesideTheTwoFactorTopUp() throws {
        // A six-decimal jetton the wallet has no metadata for: the nine-decimal placeholder would read 0.001
        let header = makeHeader(transactions: [transfer(payload: try jettonTransfer(tokenId: unknownJettonTokenId)), try mfaRefill()])
        guard case .unknownToken(let token) = try #require(header.assets.first) else {
            Issue.record("Expected the token without metadata")
            return
        }
        #expect(header.assets.count == 1)
        #expect(token.tokenId == unknownJettonTokenId)
        #expect(header.compactSummary == "1 transfer")
    }

    @Test
    func stonfiSwapShowsTheToncoinItSpendsBesideTheTwoFactorTopUp() throws {
        let header = makeHeader(transactions: [transfer(payload: try jettonTransfer(tokenId: STON_PTON_TOKEN_ID, amount: 1_000_000_000)), try mfaRefill()])
        guard case .token(let amount) = try #require(header.assets.first) else {
            Issue.record("Expected the Toncoin the swap spends")
            return
        }
        #expect(amount.token.tokenId == TONCOIN_TOKEN_ID)
        #expect(header.compactSummary == "1 GRAM")
    }

    @Test
    func repeatedAssetsRetainTheFullTransferCount() {
        let header = makeHeader(transactions: Array(repeating: transfer(), count: 15))
        #expect(header.assets.count == 15)
    }

    @Test(arguments: [nil, "completed", "failed"])
    func swapSummaryShowsOnlyTheSignedInput(status: String?) throws {
        let activities = try status.map { try swapActivities(status: $0) }
        let header = makeHeader(transactions: [try swapTransfer()], activities: activities)
        let from = TokenAmount(1_000_000_000, TokenStore.getNativeToken(chain: .ton)).formatted(.defaultAdaptive)
        #expect(header.compactSummary == "\(lang("Swap")) · \(from)")
    }

    @Test
    func hiddenDangerousOrMultipleTransfersDoNotBecomeASwapSummary() throws {
        var unknown = try swapTransfer()
        unknown.isUnknown = true
        var dangerous = try swapTransfer()
        dangerous.isDangerous = true
        #expect(makeHeader(transactions: [unknown], activities: try swapActivities()).swapPayload == nil)
        #expect(makeHeader(transactions: [dangerous], activities: try swapActivities()).swapPayload == nil)
        #expect(makeHeader(transactions: [try swapTransfer()], hidden: true).swapPayload == nil)
        #expect(makeHeader(transactions: [try swapTransfer(), transfer()]).swapPayload == nil)
    }

    @Test
    func twoFactorTopUpAddedByTheWalletKeepsTheSwapSummary() throws {
        let header = makeHeader(transactions: [try swapTransfer(), try mfaRefill()])
        #expect(header.swapPayload?.amount == 1_000_000_000)
    }

    @Test
    func emulationDoesNotClassifyAnUnknownPayloadAsASwap() throws {
        let unknown = try JSONDecoder().decode(ApiParsedPayload.self, from: Data(
            #"{"type":"unknown","base64":"payload"}"#.utf8
        ))
        let header = makeHeader(transactions: [transfer(payload: unknown)], activities: try swapActivities())
        #expect(header.swapPayload == nil)
    }

    @Test
    func validatedSwapRetainsItsClassificationWithoutEmulation() throws {
        let header = makeHeader(transactions: [try swapTransfer()])
        #expect(header.swapPayload?.amount == 1_000_000_000)
        #expect(header.swapPayload?.minimumAmountOut == 2_580_000_000)
    }

    private func swapTransfer() throws -> ApiDappTransfer {
        let payload = try JSONDecoder().decode(ApiParsedPayload.self, from: Data(
            #"{"type":"dedust:native-swap","queryId":"0","amount":"1000000000","poolAddress":"pool","toTokenId":"ton-dust","toToken":{"tokenId":"ton-dust","name":"Dust","symbol":"DUST","decimals":9,"chain":"ton"},"minimumAmountOut":"2580000000","recipientAddress":"sender","deadline":0}"#.utf8
        ))
        var result = transfer(payload: payload)
        result.amount = 1_250_000_000
        return result
    }

    private let unknownJettonTokenId = "ton:EQAWithoutMetadata0000000000000000000000000000000"

    private func jettonTransfer(tokenId: String, amount: Int = 1_000_000) throws -> ApiParsedPayload {
        try JSONDecoder().decode(ApiParsedPayload.self, from: Data(
            #"{"type":"tokens:transfer","queryId":"0","amount":"\#(amount)","destination":"recipient","responseDestination":"sender","forwardAmount":"1","tokenId":"\#(tokenId)","tokenAddress":"jetton"}"#.utf8
        ))
    }

    private func mfaRefill() throws -> ApiDappTransfer {
        try JSONDecoder().decode(ApiDappTransfer.self, from: Data(
            #"{"toAddress":"extension","amount":"bigint:103000002","isUnknown":false,"isDangerous":false,"isMfaRefill":true,"normalizedAddress":"extension","displayedToAddress":"extension","networkFee":"bigint:3"}"#.utf8
        ))
    }

    private func swapActivities(status: String = "completed") throws -> [ApiActivity] {
        try JSONDecoder().decode([ApiActivity].self, from: Data("""
        [
          {"id":"swap","kind":"swap","timestamp":0,"from":"ton:native","fromAmount":"1","to":"ton-dust","toAmount":"2.61","status":"\(status)","transactionIds":{}},
          {"id":"refund","kind":"transaction","timestamp":0,"amount":"230000000","fee":"0","tokenId":"ton:native","isIncoming":true,"type":"excess","status":"completed"}
        ]
        """.utf8))
    }

    private func makeHeader(transactions: [ApiDappTransfer], hidden: Bool = false, activities: [ApiActivity]? = nil) -> DappConfirmationHeaderView {
        DappConfirmationHeaderView(
            dapp: .sample,
            action: .send(.init(promiseId: "test", accountId: "test", dapp: .sample, operationChain: .ton, transactions: transactions, emulation: activities.map { Emulation(activities: $0, realFee: 15_000_000) }, shouldHideTransfers: hidden))
        )
    }

    private func transfer(payload: ApiParsedPayload? = nil) -> ApiDappTransfer {
        .init(toAddress: "contract", amount: 50_000_000, payload: payload, isDangerous: false, normalizedAddress: "contract", displayedToAddress: "recipient", networkFee: 10_000_000)
    }
}
