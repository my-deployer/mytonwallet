import Foundation
import Testing
@testable import WalletCore

@Suite("Dapp Transfer")
struct ApiDappTransferTests {
    @Test
    func `token payload exposes its recipient separately from the message address`() {
        let payload = ApiTokensTransferPayload(
            queryId: 1,
            amount: 2,
            destination: "payload-recipient",
            responseDestination: "response-destination",
            customPayload: nil,
            forwardAmount: 0,
            forwardPayload: nil,
            forwardPayloadOpCode: nil,
            tokenId: "ton-token",
            tokenAddress: "token-address"
        )
        let transfer = makeTransfer(payload: .tokensTransfer(payload))

        #expect(transfer.toAddress == "message-address")
        #expect(transfer.payloadRecipientAddress == "payload-recipient")
    }

    @Test
    func `NFT payload exposes its new owner separately from the message address`() {
        let payload = ApiNftTransferPayload(
            queryId: 1,
            newOwner: "payload-recipient",
            responseDestination: "response-destination",
            customPayload: nil,
            forwardAmount: 0,
            forwardPayload: nil,
            nftAddress: "nft-address",
            nftName: nil,
            nft: nil,
            comment: nil
        )
        let transfer = makeTransfer(payload: .nftTransfer(payload))

        #expect(transfer.toAddress == "message-address")
        #expect(transfer.payloadRecipientAddress == "payload-recipient")
    }

    @Test
    func `payload recipient matching the message address is omitted`() {
        let payload = ApiTokensTransferPayload(
            queryId: 1,
            amount: 2,
            destination: "message-address",
            responseDestination: "response-destination",
            customPayload: nil,
            forwardAmount: 0,
            forwardPayload: nil,
            forwardPayloadOpCode: nil,
            tokenId: "ton-token",
            tokenAddress: "token-address"
        )
        let transfer = makeTransfer(payload: .tokensTransfer(payload))

        #expect(transfer.payloadRecipientAddress == nil)
    }

    @Test
    func `request is flagged when any message carries a state init`() {
        let info = makeRequest([makeTransfer(), makeTransfer(stateInit: "te6cckEBAQEAAgAAAEysuc0=")]).combinedInfo

        #expect(info.hasStateInit)
        #expect(!info.isUnknown)
        #expect(!info.isDangerous)
    }

    @Test
    func `transfer decodes the danger the SDK found`() throws {
        let json = #"{"toAddress":"auction","amount":"bigint:0","isUnknown":false,"isDangerous":true,"dangerTitle":"$auction_third_party_proceeds","normalizedAddress":"auction","displayedToAddress":"auction","networkFee":"bigint:0"}"#
        let transfer = try JSONDecoder().decode(ApiDappTransfer.self, from: Data(json.utf8))
        let info = makeRequest([makeTransfer(), transfer]).combinedInfo

        #expect(info.isDangerous)
        #expect(!info.isUnknown)
        #expect(info.dangerTitle == "$auction_third_party_proceeds")
    }

    @Test
    func `transfer without the danger fields decodes as neither unknown nor dangerous`() throws {
        let json = #"{"toAddress":"message-address","amount":"bigint:0","normalizedAddress":"message-address","displayedToAddress":"message-address","networkFee":"bigint:0"}"#
        let transfer = try JSONDecoder().decode(ApiDappTransfer.self, from: Data(json.utf8))

        #expect(!transfer.isUnknown)
        #expect(!transfer.isDangerous)
        #expect(transfer.dangerTitle == nil)
    }

    @Test
    func `request without a state init is not flagged`() {
        #expect(!makeRequest([makeTransfer(), makeTransfer(stateInit: "")]).combinedInfo.hasStateInit)
    }

    @Test
    func `transfer decodes the state init summary the SDK attaches`() throws {
        let json = #"{"toAddress":"message-address","amount":"bigint:0","stateInit":"te6cckEBAQEAAgAAAEysuc0=","parsedStateInit":{"walletName":"W5","isDeployable":true},"isUnknown":false,"isDangerous":false,"normalizedAddress":"message-address","displayedToAddress":"message-address","networkFee":"bigint:0"}"#
        let transfer = try JSONDecoder().decode(ApiDappTransfer.self, from: Data(json.utf8))

        #expect(transfer.parsedStateInit == ApiParsedStateInit(walletName: "W5", isDeployable: true))
    }

    private func makeRequest(_ transactions: [ApiDappTransfer]) -> ApiUpdate.DappSendTransactions {
        .init(promiseId: "test", accountId: "test", dapp: .sample, operationChain: .ton, transactions: transactions, emulation: nil, shouldHideTransfers: false)
    }

    private func makeTransfer(payload: ApiParsedPayload? = nil, stateInit: String? = nil) -> ApiDappTransfer {
        ApiDappTransfer(
            toAddress: "message-address",
            amount: 0,
            payload: payload,
            stateInit: stateInit,
            isDangerous: false,
            normalizedAddress: "message-address",
            displayedToAddress: "message-address",
            networkFee: 0
        )
    }
}
