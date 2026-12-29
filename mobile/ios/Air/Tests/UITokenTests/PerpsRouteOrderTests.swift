import Foundation
import Testing
import UIComponents
import UIKit
import WalletContext
@testable import WalletCore
import WalletResources
@testable import UIToken

/// An order paid with MY, which swaps to GRAM first: 100 MY are quoted to deliver 10 GRAM, of which 9.7 pay for it
@Suite @MainActor
struct PerpsRouteOrderTests {
    init() { _ = WalletResourcesBundle.bundle.load() }

    @Test func `the review of an open shows the swap, the reserve and the least size`() throws {
        let data = PerpsSDKAdapter.review(try quote(kind: "open"), asset: try asset())
        #expect(data.paymentAmount == PerpsFormatting.quantity("100", symbol: "MY"))
        #expect(data.paymentToken.symbol == "MY")
        #expect(data.route?.delivery == PerpsFormatting.quantity("10", symbol: "GRAM"))
        #expect(data.route?.gasReserve == PerpsFormatting.quantity("0.3", symbol: "GRAM"))
        #expect(data.positionSize == PerpsFormatting.positionMoney("36.8") + " – " + PerpsFormatting.positionMoney("38.8"))
        #expect(!data.isLeastMargin)
        #expect(data.route?.notice.contains(PerpsFormatting.slippage(0.005)) == true)
    }

    @Test func `the review of an increase shows the least the position gets and both network fees`() throws {
        var quote = try quote(kind: "increase")
        quote.originNetworkFee = .init(amount: "0.02", symbol: "GRAM")
        let data = PerpsSDKAdapter.review(quote, asset: try asset())
        #expect(data.positionSize == "≥ " + PerpsFormatting.positionMoney("36.8"))
        #expect(data.isLeastMargin)
        #expect(data.margin == PerpsFormatting.centsBaseCurrency("18.4"))
        #expect(data.networkFee == PerpsFormatting.tokenEstimate("0.07", symbol: "GRAM"))
    }

    /// The SDK holds the order to the price it is sent with, so the user has to see that one
    @Test(arguments: [("open", "2040"), ("increase", "2000")])
    func `the review shows the price the order is held to`(kind: String, priceWithoutRoute: String) throws {
        var quote = try quote(kind: kind)
        quote.referencePrice = "2040"
        #expect(PerpsSDKAdapter.review(quote, asset: try asset()).price == PerpsFormatting.price("2040", sizeDecimals: 4))
        #expect(ApiFuturesRouteOrderRequest(quote)?.price == "2040")
        quote.route = nil
        #expect(PerpsSDKAdapter.review(quote, asset: try asset()).price == PerpsFormatting.price(priceWithoutRoute, sizeDecimals: 4))
    }

    @Test(arguments: [("100", "19.4", true), ("99", "20", true), ("100.1", "19.4", false), ("100", "19.39", false)])
    func `a confirmation goes on only with a route no worse than reviewed`(amountIn: String, minimum: String, isKept: Bool) throws {
        var reviewed = try quote(kind: "open")
        reviewed.route?.minimum?.depositAmount = "19.4"
        var renewed = reviewed
        renewed.route?.amountIn = amountIn
        renewed.route?.minimum?.depositAmount = minimum
        #expect(PerpsSDKAdapter.keepsRouteTerms(of: reviewed, in: renewed) == isKept)
        reviewed.route = nil
        renewed.route = nil
        #expect(PerpsSDKAdapter.keepsRouteTerms(of: reviewed, in: renewed))
    }

    @Test func `an order paid directly keeps its review`() throws {
        var quote = try quote(kind: "open")
        quote.route = nil
        let data = PerpsSDKAdapter.review(quote, asset: try asset())
        #expect(data.route == nil)
        #expect(data.positionSize == PerpsFormatting.positionMoney("38.8"))
        #expect(data.paymentAmount == PerpsFormatting.quantity("9.7", symbol: "GRAM"))
    }

    @Test(arguments: [("100", true), ("99.9", false)])
    func `an increase needs the wallet to hold what its swap takes`(balance: String, isReady: Bool) throws {
        let input = PerpsOrderInput(amount: "120", leverage: 2, deposit: try route())
        let data = PerpsSDKAdapter.order(asset: try asset(), account: MAccount(id: "a", title: nil, type: .mnemonic, byChain: [.ton: .init(address: "UQ")]), side: .long,
                                         input: input, position: try position(), quote: try quote(kind: "increase"),
                                         balances: .init(wallet: "0", hyperliquid: nil, deposit: balance, byTokenId: [TONCOIN_TOKEN_ID: 60_000_000]))
        #expect((data.status == .ready) == isReady)
        #expect(data.paymentAmount == "100")
        // The wallet's own coin pays for the swap alone
        #expect(data.networkFee == PerpsFormatting.tokenEstimate("0.05", symbol: "GRAM"))
        #expect(!data.isFeeInsufficient)
    }

    /// $0.50 at $2 a coin is 0.25 of it. A fee of an unknown value stays in the form, as one the wallet does not cover.
    @Test(arguments: [
        ("0.2499", 2.0, 1_000_000_000, false), ("0.25", 2.0, 1_000_000_000, true), ("0.05", nil, 1_000_000_000, true),
        ("0.05", 0, 1_000_000_000, true), ("0.2499", 2.0, 249_899_999, true),
    ] as [(String, Double?, BigInt, Bool)])
    func `an increase hides only a swap fee below fifty cents that the wallet covers`(
        swapFee: String, priceUsd: Double?, balance: BigInt, isShown: Bool
    ) throws {
        let input = PerpsOrderInput(amount: "120", leverage: 2, deposit: try route())
        let data = PerpsSDKAdapter.order(asset: try asset(), account: MAccount(id: "a", title: nil, type: .mnemonic, byChain: [.ton: .init(address: "UQ")]), side: .long,
                                         input: input, position: try position(), quote: try quote(kind: "increase", swapFee: swapFee),
                                         balances: .init(wallet: "0", hyperliquid: nil, deposit: "100", byTokenId: [TONCOIN_TOKEN_ID: balance]),
                                         coinPriceUsd: { $0 == TONCOIN_TOKEN_ID ? priceUsd : nil })
        #expect(data.showsPaymentFee == isShown)
    }

    /// A prepared quote can take more than the preview did, or the wallet can hold less by then
    @Test(arguments: [("100", true), ("99.9", false)])
    func `a prepared open needs the wallet to hold what its swap takes`(balance: String, isReady: Bool) throws {
        let data = PerpsSDKAdapter.order(asset: try asset(), account: MAccount(id: "a", title: nil, type: .mnemonic, byChain: [.ton: .init(address: "UQ")]), side: .long,
                                         input: PerpsOrderInput(amount: "20", leverage: 2, deposit: try route()), quote: try quote(kind: "open"),
                                         balances: .init(wallet: "0", hyperliquid: nil, deposit: balance))
        #expect((data.status == .ready) == isReady)
    }

    @Test(arguments: [true, false])
    func `an increase paid through a route is quoted again at a new price of its token`(isRoute: Bool) throws {
        var requests: [PerpsOrderRequest] = []
        var data = try editData()
        data.input.deposit = try route(isRoute: isRoute)
        let state = PerpsOrderState(data: data) { requests.append($0) }
        var updated = try route(isRoute: isRoute)
        updated.priceUsd = 0.4
        state.setDepositCatalogue([updated])
        #expect(requests.count == (isRoute ? 1 : 0))
        #expect(state.data.input.deposit?.priceUsd == (isRoute ? 0.4 : 0.2))
    }

    @Test func `an increase paid through a route sends the price of its token`() throws {
        let input = PerpsOrderInput(amount: "120", leverage: 2, deposit: try route())
        let draft = PerpsSDKAdapter.draft(assetId: "eth", side: .long, input: input, isEditing: true, currentCollateral: "100")
        #expect(draft.depositFrom?.tokenId == ApiToken.MYCOIN.tokenId)
        #expect(draft.depositFrom?.priceUsd == 0.2)

        var margin = input
        margin.isMargin = true
        #expect(PerpsSDKAdapter.draft(assetId: "eth", side: .long, input: margin, isEditing: true, currentCollateral: "100").depositFrom == nil)
    }

    @Test func `the margin tab drops a token that pays through a route`() throws {
        var requests: [PerpsOrderRequest] = []
        let state = PerpsOrderState(data: try editData()) { requests.append($0) }
        #expect(state.paysThroughRoute)
        state.switchEditMode(toMargin: true)
        #expect(state.data.input.deposit == nil)
        #expect(requests.last?.input.deposit == nil)
        #expect(!state.paysThroughRoute)
    }

    @Test func `a token its quote pays through a route with waits as one before the catalogue tells so`() throws {
        var requests: [PerpsOrderRequest] = []
        let direct = try route(isRoute: false)
        let state = PerpsOrderState(data: try openData(isRoute: false)) { requests.append($0) }
        #expect(!state.paysThroughRoute)

        let answer = PerpsSDKAdapter.order(asset: try asset(), account: MAccount(id: "a", title: nil, type: .mnemonic, byChain: [.ton: .init(address: "UQ")]), side: .long,
                                           input: PerpsOrderInput(amount: "20", leverage: 2, deposit: direct), quote: try quote(kind: "open"),
                                           balances: .init(wallet: "0", hyperliquid: nil, deposit: "100"))
        state.editAmount(.init(text: "20.5"))
        #expect(state.update(data: answer, for: try #require(requests.last)))
        #expect(state.paysThroughRoute)

        state.editAmount(.init(text: "30"))
        #expect(state.paysThroughRoute)
        // Another token pays its own way
        var other = direct
        other.tokenId = "ton:native"
        state.selectDeposit(other)
        #expect(!state.paysThroughRoute)
    }

    @Test func `a smaller amount pays through no route`() throws {
        let state = PerpsOrderState(data: try editData()) { _ in }
        state.editAmount(.init(text: "80"))
        #expect(!state.paysThroughRoute)
    }

    /// Coins take another margin at each price, and each of its quotes comes with another price
    @Test(arguments: [true, false])
    func `coins paid through a route are quoted again once`(isRoute: Bool) throws {
        var requests: [PerpsOrderRequest] = []
        var data = try openData(isRoute: isRoute)
        data.markPrice = 2000
        data.sizeDecimals = 4
        data.isCoinAmount = true
        data.input.amount = .init(text: "10")
        let state = PerpsOrderState(data: data) { requests.append($0) }
        state.editAmount(.init(text: "0.02"))
        for price in [2100, 2200, 2300] as [Decimal] {
            let request = try #require(requests.last)
            var response = data
            response.input = request.input
            response.markPrice = price
            guard state.latestRequestID == request.id, state.data.status == .loading else { break }
            #expect(state.update(data: response, for: request))
        }
        #expect(requests.count == (isRoute ? 2 : 4))
        #expect(state.data.fieldAmount.text == "0.02")
    }

    @Test(arguments: [true, false])
    func `the price of a fill asks for no new route`(isRoute: Bool) async throws {
        var estimates = 0
        let data = try openData(isRoute: isRoute)
        weak var form: PerpsOrderVC?
        let controller = PerpsOrderVC(data: data, routeRefreshSeconds: 6, loadEstimate: { _ in
            estimates += 1
            return data
        }) { request in
            _ = form?.update(data: data, for: request)
        }
        form = controller
        let window = UIWindow(frame: .init(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let clock = ContinuousClock()
        let started = clock.now
        while estimates == 0, clock.now - started < .seconds(30) { try await Task.sleep(for: .milliseconds(50)) }
        try #require(estimates == 1)
        let accountId = try #require(data.account?.id)
        let assetId = String(data.token.tokenId.dropFirst("perps/".count))
        let estimated = clock.now
        while estimates < 2, clock.now - estimated < .seconds(isRoute ? 2 : 9) {
            // A price that comes during an estimate asks for no other
            controller.walletCore(event: .updatePerpsPreviewPrice(accountId: accountId, assetId: assetId))
            try await Task.sleep(for: .milliseconds(300))
        }
        #expect(estimates == (isRoute ? 1 : 2))
    }

    private func openData(isRoute: Bool) throws -> PerpsOrderDisplayData {
        var data = PerpsOrderDisplayData(token: PerpsFormatting.token(try asset()), direction: .long, paymentToken: .TONCOIN,
                                         input: .init(amount: "20", leverage: 2, deposit: try route(isRoute: isRoute)), maxLeverage: 40)
        data.account = MAccount(id: "a", title: nil, type: .mnemonic, byChain: [.ton: .init(address: "UQ")])
        data.status = .ready
        return data
    }

    private func editData() throws -> PerpsOrderDisplayData {
        var data = try openData(isRoute: true)
        data.input.amount = .init(text: "120")
        data.allowsMargin = true
        data.editingPosition = .init(id: "position", currentInput: .init(text: "100"), currentCollateral: "100", currentAmount: "$100",
                                     currentLeverage: 2, change: .increase)
        return data
    }

    private func route(isRoute: Bool = true) throws -> ApiPerpsDepositAsset {
        var asset = ApiPerpsDepositAsset(tokenId: ApiToken.MYCOIN.tokenId, symbol: "MY", name: "MY", decimals: 9, blockchain: "ton", priceUsd: 0.2)
        asset.sources = [isRoute ? "route" : "relay"]
        return asset
    }

    private func quote(kind: String, swapFee: String = "0.05") throws -> ApiPerpsQuote {
        try decode("""
        {"id":"quote","accountId":"a","assetId":"eth","kind":"\(kind)","side":"long","leverage":2,"inputAmount":"20","collateral":"19.4",
         "estimatedCollateral":"19.4","size":"0.0194","notional":"38.8","markPrice":"2000","slippage":0.005,"paymentAmount":"19.4",
         "bridgeFee":"0","expiresAt":1792866060000,"createdAt":1792866000000,"funding":"relay",
         "swapDeposit":{"tokenId":"ton:native","symbol":"GRAM","decimals":9,"blockchain":"ton","amountIn":"9.7","amountOut":"19.4"},
         "route":{"tokenId":"\(ApiToken.MYCOIN.tokenId)","symbol":"MY","decimals":9,"amountIn":"100",
           "quote":{"toAmount":"10","spendAmount":"9.7","networkFeeByChain":{"ton":"\(swapFee)"}},
           "minimum":{"amountIn":"9.2","depositAmount":"18.4","notional":"36.8","collateral":"18.4"}}}
        """)
    }

    private func asset() throws -> ApiPerpsAsset {
        try decode("""
        {"id":"eth","name":"ETH","symbol":"ETH","dex":"","szDecimals":4,"maxLeverage":40,
         "tradingAvailability":{"isAvailable":true},"context":{"markPx":"2000"}}
        """)
    }

    private func position() throws -> ApiPerpsAccountPosition {
        try decode("""
        {"id":"position","assetId":"eth","dex":"","side":"long","size":"0.1","collateral":"100","equity":"100",
         "returnOnEquity":"0","funding":"0","raw":{"coin":"ETH","entryPx":"2000","liquidationPx":"1000",
           "leverage":{"type":"isolated","value":2},"marginUsed":"100","positionValue":"200",
           "returnOnEquity":"0","szi":"0.1","unrealizedPnl":"0"}}
        """)
    }

    private func decode<T: Decodable>(_ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }
}
