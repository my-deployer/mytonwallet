import Foundation
import Testing
@testable import UISwap
import WalletCore
import WalletContext

@Suite("EVM swap build requests")
@MainActor
struct LifiSwapTests {
    @Test(arguments: [false, true])
    func `submit forwards the built EVM request and batch requirement`(needsBatch: Bool) async throws {
        var quote = try estimate()
        quote.needsBatch = !needsBatch
        let build = try JSONDecoder().decode(ApiSwapBuildResponse.self, from: Data("""
        {
          "id": "lifi-swap", "chain": "ethereum", "needsBatch": \(needsBatch),
          "transactionRequest": {
            "from": "0xsender", "to": "0xrouter", "chainId": 1, "data": "0x1234",
            "value": "0x123456789abcdef", "gasLimit": "123456", "gasPrice": "9007199254740993",
            "maxFeePerGas": "9007199254740995", "maxPriorityFeePerGas": "1234567890"
          }
        }
        """.utf8))

        var submitted = false
        let executor = OnchainSwapExecutor(
            buildTransfer: { _, _, request in
                #expect(request.toAddress == "0xrecipient")
                #expect(request.needsBatch == !needsBatch)
                return build
            },
            submit: { _, _, _, _, _, _, transaction, _, transactionRequest, batch in
                submitted = true
                #expect(transaction == nil)
                #expect(transactionRequest?.to == "0xrouter")
                #expect(transactionRequest?.chainId == 1)
                #expect(transactionRequest?.value == "0x123456789abcdef")
                #expect(transactionRequest?.gasPrice == "9007199254740993")
                #expect(batch == needsBatch)
                return try JSONDecoder().decode(ApiSwapSubmitResult.self, from: Data(#"{"swapId":"lifi-swap"}"#.utf8))
            }
        )
        let result = try await executor.performSwap(
            swapEstimate: quote, swapMode: .exactIn,
            confirmation: .init(selling: TokenAmount.fromDouble(1, .ETH), buying: TokenAmount.fromDouble(0.99, ApiChain.base.nativeToken)),
            maxAmount: nil, slippage: 1, account: account(), enclaveToken: "test-token"
        )
        #expect(submitted)
        #expect(result.swapId == "lifi-swap")
    }

    @Test
    func `builds and records the chosen tokens rather than the quoted ones`() async throws {
        let quote = try estimate(from: ETH_USDC_MAINNET_TOKEN_ID, to: ETH_TOKEN_ID)
        let build = try JSONDecoder().decode(ApiSwapBuildResponse.self, from: Data("""
        {
          "id": "lifi-swap", "chain": "ethereum",
          "transactionRequest": {"from": "0xsender", "to": "0xrouter", "chainId": 1, "data": "0x1234"}
        }
        """.utf8))

        var submitted = false
        let executor = OnchainSwapExecutor(
            buildTransfer: { _, _, request in
                #expect(request.from == "ethereum:native")
                #expect(request.to == "base:native")
                return build
            },
            submit: { _, _, _, _, history, _, _, _, _, _ in
                submitted = true
                #expect(history.from == "ethereum:native")
                #expect(history.to == "base:native")
                return try JSONDecoder().decode(ApiSwapSubmitResult.self, from: Data(#"{"swapId":"lifi-swap"}"#.utf8))
            }
        )
        _ = try await executor.performSwap(
            swapEstimate: quote, swapMode: .exactIn,
            confirmation: .init(selling: TokenAmount.fromDouble(1, .ETH), buying: TokenAmount.fromDouble(0.99, ApiChain.base.nativeToken)),
            maxAmount: nil, slippage: 1, account: account(), enclaveToken: "test-token"
        )
        #expect(submitted)
    }

    private func estimate(from: String = ETH_TOKEN_ID, to: String = BASE_TOKEN_ID) throws -> ApiSwapDexEstimateResponse {
        try JSONDecoder().decode(ApiSwapDexEstimateResponse.self, from: Data("""
        {
          "route":"dex", "chain":"ethereum", "dexRouterLabel":"lifi",
          "from":"\(from)", "to":"\(to)", "fromAmount":"1", "toAmount":"0.99", "toMinAmount":"0.98",
          "impact":0.1, "dieselStatus":"not-available", "networkFee":"0.01", "realNetworkFee":"0.005",
          "swapFee":"0", "swapFeePercent":0, "ourFee":"0", "ourFeePercent":0, "needsApprove":true
        }
        """.utf8))
    }

    private func account() -> SwapAccountSnapshot {
        SwapAccountSnapshot(
            account: MAccount(id: "test-mainnet", title: nil, type: .mnemonic, byChain: [
                .ton: AccountChain(address: "ton-history"),
                .ethereum: AccountChain(address: "0xsender"),
                .base: AccountChain(address: "0xrecipient"),
            ]),
            balances: [ETH_TOKEN_ID: TokenAmount.fromDouble(1, .ETH).amount]
        )
    }
}
