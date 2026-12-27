import Foundation
import Testing
@testable import WalletCore

/// 100 DUST swap to 10 TON, 9.7 of which pay for the order
@Suite @MainActor
struct FuturesRouteOrderTests {
    @Test func `an order whose deposit is not quoted yet keeps the other operations of its update`() throws {
        let update = try decode(ApiUpdate.UpdateOperations.self, """
        {"accountId":"a","operations":[
          {"id":"route","kind":"futuresRouteOrder","accountId":"a","state":"running","createdAt":2,"updatedAt":2,
           "steps":[{"id":"swap","state":"running"},{"id":"deposit","state":"pending"},{"id":"trade","state":"pending"}],
           "route":{"from":{"tokenId":"ton-dust","symbol":"DUST"},"to":{"tokenId":"toncoin","symbol":"TON"},
                    "fromAmount":"100","toAmount":"10","toMinAmount":"9.5"},
           "order":{"kind":"open","assetId":"eth","side":"long","leverage":2,"price":"2000"}},
          {"id":"nested","kind":"perpsOrder","accountId":"a","state":"running","createdAt":1,"updatedAt":1,
           "steps":[{"id":"deposit","state":"running"},{"id":"trade","state":"pending"}],
           "order":{"kind":"open","assetId":"eth","side":"long","leverage":2,"amount":"19",
                    "route":{"operationId":"route","fromAmount":"100"}}}]}
        """)
        let route = try #require(update.operations.first)
        #expect(route.futuresRouteOrder?.from.symbol == "DUST")
        #expect(route.futuresRouteOrder?.order.amount == nil)
        #expect(route.order == nil)
        #expect(route.perpsAssetId == "eth")
        let nested = try #require(update.operations.last)
        #expect(nested.order?.route?.operationId == "route")
        #expect(ApiPerpsOperation(mirroring: nested)?.routeOperationId == "route")
    }

    @Test func `the start gets the quoted swap back whole and the order as reviewed`() throws {
        let quote = try quote(minimum: #","minimum":{"amountIn":"9.2","depositAmount":"18.4","orderSize":"0.018","notional":"36.8","collateral":"18.4"}"#)
        let route = try #require(quote.route)
        let sent = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(route.quote)) as? NSDictionary)
        let quoted = try #require(JSONSerialization.jsonObject(with: Data(Self.swap.utf8)) as? NSDictionary)
        #expect(sent == quoted)

        let request = try #require(ApiFuturesRouteOrderRequest(quote))
        #expect(request.kind == "open")
        #expect(request.price == "2001")
        #expect(request.minAmount == "18.4")
        #expect(request.orderSize == "0.018")
        #expect(request.previousCollateral == nil)
        #expect(request.leverage == 2)
        #expect(request.slippage == 0.05)
    }

    @Test func `a preview without a minimum or a reference price still reads`() throws {
        var quote = try quote(minimum: "")
        #expect(quote.route?.minimum == nil)
        quote.referencePrice = nil
        let request = try #require(ApiFuturesRouteOrderRequest(quote))
        #expect(request.minAmount == nil)
        #expect(request.price == "2000")
        quote.previousCollateral = "100"
        quote.previousSize = "0.01"
        let open = try #require(ApiFuturesRouteOrderRequest(quote))
        #expect(open.previousCollateral == nil && open.previousSize == nil)
        quote.kind = "increase"
        let increase = try #require(ApiFuturesRouteOrderRequest(quote))
        #expect(increase.previousCollateral == "100" && increase.previousSize == "0.01")
        quote.route = nil
        #expect(ApiFuturesRouteOrderRequest(quote) == nil)
    }

    @Test(arguments: [(#","sources":["route"]"#, true), (#","sources":["relay","nearIntents"]"#, false), (#","sources":["relay","route"]"#, false),
                      (#","sources":[]"#, false), ("", false)])
    func `only a token no swap deposit takes pays through a route`(sources: String, isRoute: Bool) throws {
        let asset = try decode(ApiPerpsDepositAsset.self, """
        {"tokenId":"ton-dust","symbol":"DUST","name":"DUST","decimals":9,"blockchain":"ton","image":"","priceUsd":0.2\(sources)}
        """)
        #expect(asset.isRoute == isRoute)
    }

    @Test func `each account gets the tokens it can pay with`() async throws {
        var client = PerpsClient()
        client.supported = { true }
        client.depositAssets = { accountId in
            guard accountId != "offline" else { throw URLError(.notConnectedToInternet) }
            return [ApiPerpsDepositAsset(tokenId: accountId, symbol: "", name: "", decimals: 9, blockchain: "ton")]
        }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        #expect(await store.loadDepositAssets(accountId: "a"))
        #expect(await store.loadDepositAssets(accountId: "b"))
        #expect(await !store.loadDepositAssets(accountId: "offline"))
        #expect(store.depositAssets(accountId: "a").map(\.tokenId) == ["a"])
        #expect(store.depositAssets(accountId: "b").map(\.tokenId) == ["b"])
        #expect(store.depositAssets(accountId: "offline").isEmpty)
    }

    private static let swap = """
    {"fromAmount":"100","toAmount":"10","toMinAmount":"9.5","spendAmount":"9.7","spendMinAmount":"9.2","impact":0.4,"slippage":5,
     "networkFeeByChain":{"ton":"0.05"},"gasReserves":{},"hops":[{"from":"ton-dust","to":"toncoin","estimate":{"route":"dex","isNew":true}}],
     "routeId":"route-1","expiresAt":1792866060000}
    """

    private func quote(minimum: String) throws -> ApiPerpsQuote {
        try decode(ApiPerpsQuote.self, """
        {"id":"quote","accountId":"a","assetId":"eth","kind":"open","side":"long","leverage":2,"inputAmount":"20","collateral":"19.4",
         "size":"0.0194","notional":"38.8","markPrice":"2000","referencePrice":"2001","slippage":0.05,"paymentAmount":"19.4","bridgeFee":"0",
         "expiresAt":1792866060000,"createdAt":1792866000000,"funding":"relay",
         "route":{"tokenId":"ton-dust","symbol":"DUST","decimals":9,"amountIn":"100","quote":\(Self.swap)\(minimum)}}
        """)
    }

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }
}
