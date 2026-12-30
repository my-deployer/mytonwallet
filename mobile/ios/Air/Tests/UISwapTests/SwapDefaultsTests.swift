import Dependencies
import Foundation
import Testing
@testable import UISwap
import WalletCore

@Suite("Swap defaults")
@MainActor
struct SwapDefaultsTests {
    @Test
    func `Mint buy amount stays authoritative without focusing either field`() throws {
        try withDependencies {
            $0[_TokenStore.self] = TokenStore
            $0[_BalancesStore.self] = .liveValue
        } operation: {
            let delegate = Delegate()
            let model = SwapModel(
                delegate: delegate,
                defaults: .init(tokenIn: .TONCOIN, tokenOut: .MYCOIN),
                defaultSellingAmount: nil,
                defaultBuyingAmount: 1_312.5,
                accountContext: AccountContext(source: .constant(MAccount(
                    id: "mint-prefill-mainnet", title: nil, type: .mnemonic,
                    byChain: [.ton: .init(address: "sender")]
                )))
            )
            model.setStage(.confirming)
            let input = model.input
            input.focusInitialInput()
            #expect(!input.sellingFocused)
            #expect(!input.buyingFocused)
            #expect(input.inputSource == .buying)
            let request = try #require(SwapEstimateRequest.derive(
                accountId: "mint-prefill-mainnet", input: input, isValidPair: true, slippage: 5
            ))
            #expect(request.side == .buying)
            #expect(request.amount == .exact(1_312_500_000_000))

            input.updateWithEstimate(.init(changedFrom: .buying, fromAmount: 10, toAmount: 1_312.5))
            #expect(input.sellingAmount == 10_000_000_000)
            #expect(input.buyingAmount == 1_312_500_000_000)
            #expect(SwapEstimateRequest.derive(
                accountId: "mint-prefill-mainnet", input: input, isValidPair: true, slippage: 5
            ) == request)

            input.userEditedAmount(20_000_000_000, side: .selling)
            #expect(input.inputSource == .selling)
            input.focusInitialInput()
            #expect(input.sellingFocused)
            #expect(!input.buyingFocused)
        }
    }

    @Test
    func `a buy amount set before its field locks is quoted by the sell amount it is worth`() throws {
        try withDependencies {
            $0[_TokenStore.self] = TokenStore
            $0[_BalancesStore.self] = .liveValue
        } operation: {
            let selling = ApiToken(tokenId: "ton:lock-selling", name: "Selling", symbol: "SELL", decimals: 9, chain: .ton, priceUsd: 2)
            let buying = ApiToken(tokenId: "ton:lock-buying", name: "Buying", symbol: "BUY", decimals: 6, chain: .ton, priceUsd: 1)
            let input = SwapInputModel(
                sellingToken: selling, buyingToken: buying, tokenBalance: nil,
                accountContext: AccountContext(source: .constant(MAccount(
                    id: "lock-mainnet", title: nil, type: .mnemonic, byChain: [.ton: .init(address: "sender")]
                )))
            )
            input.buyingAmount = 10_000_000
            input.inputSource = .buying
            // Left by the quote of an earlier buy amount
            input.sellingAmount = 1_000_000_000

            input.updateBuyingAmountInputDisabled(true)

            // 10 tokens at $1 are worth 5 tokens at $2
            let request = try #require(SwapEstimateRequest.derive(
                accountId: "lock-mainnet", input: input, isValidPair: true, slippage: 5
            ))
            #expect(request.side == .selling)
            #expect(request.amount == .exact(5_000_000_000))

            input.userEditedAmount(3_000_000_000, side: .selling)
            input.updateBuyingAmountInputDisabled(true)
            #expect(input.sellingAmount == 3_000_000_000)
        }
    }

    @Test
    func `a buy amount locked before its prices arrive is converted once they do`() throws {
        try withDependencies {
            $0[_TokenStore.self] = TokenStore
            $0[_BalancesStore.self] = .liveValue
        } operation: {
            let unpriced = ApiToken(tokenId: "ton:late-selling", name: "Selling", symbol: "SELL", decimals: 9, chain: .ton)
            let priced = ApiToken(tokenId: "ton:late-selling", name: "Selling", symbol: "SELL", decimals: 9, chain: .ton, priceUsd: 2)
            let buying = ApiToken(tokenId: "ton:late-buying", name: "Buying", symbol: "BUY", decimals: 6, chain: .ton, priceUsd: 1)
            let input = SwapInputModel(
                sellingToken: unpriced, buyingToken: buying, tokenBalance: nil,
                accountContext: AccountContext(source: .constant(MAccount(
                    id: "late-mainnet", title: nil, type: .mnemonic, byChain: [.ton: .init(address: "sender")]
                )))
            )
            input.buyingAmount = 10_000_000
            input.inputSource = .buying
            // Left by the quote of an earlier buy amount
            input.sellingAmount = 1_000_000_000

            input.updateBuyingAmountInputDisabled(true)
            #expect(input.inputSource == .buying)
            #expect(input.sellingAmount == nil)

            input.sellingToken = priced
            input.updateBuyingAmountInputDisabled(true)
            #expect(input.inputSource == .selling)
            #expect(input.sellingAmount == 5_000_000_000)
        }
    }

    @Test
    func `swap assets missing from the token store stay the defaults instead of the native token`() throws {
        try withDependencies {
            $0[_TokenStore.self] = TokenStore
            $0[_BalancesStore.self] = .liveValue
        } operation: {
            let unheldSelling = ApiToken(
                tokenId: "ton:EQBphnWv7EkQvjIkGPjMNacYtXo2dEqFIybPTf8IxyBGjNSz",
                name: "Dogecoin TON", symbol: "DOGE", decimals: 9, chain: .ton
            )
            let unheldBuying = ApiToken(
                tokenId: "ton:EQBvE6TBdlZskesweEf5f-SS6zpRwzdxZtoGaeasv_B0hFKJ",
                name: "Duff Beer Coin", symbol: "DUFF", decimals: 9, chain: .ton
            )
            try #require(TokenStore[unheldSelling.tokenId] == nil)
            try #require(TokenStore[unheldBuying.tokenId] == nil)
            let model = SwapModel(
                delegate: Delegate(),
                defaults: .init(tokenIn: unheldSelling, tokenOut: unheldBuying),
                defaultSellingAmount: 2,
                accountContext: AccountContext(source: .constant(MAccount(
                    id: "unheld-assets-mainnet", title: nil, type: .mnemonic,
                    byChain: [.ton: .init(address: "sender")]
                )))
            )
            #expect(model.input.sellingToken == unheldSelling)
            #expect(model.input.buyingToken == unheldBuying)
            #expect(model.input.sellingAmount == 2_000_000_000)
        }
    }

    @Test
    func `a decimal selling amount prefills exactly as it was given`() {
        withDependencies {
            $0[_TokenStore.self] = TokenStore
            $0[_BalancesStore.self] = .liveValue
        } operation: {
            @MainActor func makeModel(sellingAmount: String) -> SwapModel {
                SwapModel(
                    delegate: Delegate(),
                    defaults: .init(tokenIn: .TONCOIN, tokenOut: .TON_USDT),
                    defaultSellingAmount: MDouble(sellingAmount),
                    accountContext: AccountContext(source: .constant(MAccount(
                        id: "exact-prefill-mainnet", title: nil, type: .mnemonic,
                        byChain: [.ton: .init(address: "sender")]
                    )))
                )
            }
            // As a `Double`, 0.3 is 0.29999999999999998890, which nine decimals cut to 0.299999999
            #expect(makeModel(sellingAmount: "0.3").input.sellingAmount == 300_000_000)
            // As a `Double`, 123456789.123456789 is 123456789.12345679104, which nine decimals cut to 123456789.123456791
            #expect(makeModel(sellingAmount: "123456789.123456789").input.sellingAmount == 123_456_789_123_456_789)
        }
    }

    @Test
    func `a default token the token store holds shows the store's image`() async throws {
        let tokenId = "ton:EQAvlWFDxGF2lXm67y4yzC17wYKD9A0guwPkMs1gOsM__NOT"
        let stored = ApiToken(
            tokenId: tokenId, name: "Notcoin", symbol: "NOT", decimals: 9, chain: .ton,
            image: "https://cache.tonapi.io/imgproxy/notcoin.png"
        )
        let tokens = try JSONSerialization.jsonObject(with: JSONEncoder().encode([tokenId: stored]))
        TokenStore.walletCore(event: .updateTokens(["kind": "partial", "tokens": tokens]))
        defer {
            TokenStore.walletCore(event: .updateTokens(["kind": "partial", "tokens": [:], "removedTokenIds": [tokenId]]))
        }
        for _ in 0..<100 where TokenStore[tokenId] == nil {
            try await Task.sleep(for: .milliseconds(10))
        }
        try #require(TokenStore[tokenId]?.image == stored.image)

        try withDependencies {
            $0[_TokenStore.self] = TokenStore
            $0[_BalancesStore.self] = .liveValue
        } operation: {
            let model = SwapModel(
                delegate: Delegate(),
                defaults: .init(
                    tokenIn: ApiToken(tokenId: tokenId, name: "Notcoin", symbol: "NOT", decimals: 9, chain: .ton),
                    tokenOut: .TON_USDT
                ),
                defaultSellingAmount: nil,
                accountContext: AccountContext(source: .constant(MAccount(
                    id: "stored-default-mainnet", title: nil, type: .mnemonic,
                    byChain: [.ton: .init(address: "sender")]
                )))
            )
            #expect(model.input.sellingToken?.image == stored.image)
        }
    }

    @Test
    func `a missing token disables the action even if a ready state is requested`() {
        for defaults in [
            ApiSwapDefaults(tokenIn: nil, tokenOut: ApiChain.ethereum.nativeToken),
            ApiSwapDefaults(tokenIn: ApiChain.solana.nativeToken, tokenOut: nil)
        ] {
            let configuration = SwapButtonModel().configuration(
                for: .readyToSwap, sellingToken: defaults.tokenIn, buyingToken: defaults.tokenOut
            )
            #expect(!configuration.isEnabled)
        }
    }
}

@MainActor private final class Delegate: SwapModelDelegate {
    func executeSwapCommand(_ command: SwapCommand) {}
}
