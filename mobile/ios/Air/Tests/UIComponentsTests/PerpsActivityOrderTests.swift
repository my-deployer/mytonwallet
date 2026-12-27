import WalletCore
import XCTest
@testable import UIComponents

@MainActor
final class PerpsActivityOrderTests: XCTestCase {
    func testAnOrderThatStoppedStandsAmongTheTradesByItsTime() throws {
        let trades = try [makeRow("closed", time: 1_798_759_900_000), makeRow("opened", time: 1_798_759_800_000)]
        let running = try makeRow("running", time: 1_798_760_000_000)
        let stopped = try makeRow("stopped", time: 1_798_759_700_000)
        let merged = PerpsTradeActivity.merge([running, stopped], into: trades)
        XCTAssertEqual(merged.map(\.id), ["running", "closed", "opened", "stopped"])
    }

    private func makeRow(_ id: String, time: Int) throws -> PerpsTradeActivity {
        let fill = try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
        {"activityId":"\(id)","coin":"BTC","time":\(time),"feeToken":"USDC",
         "eventKind":"opened","positionSide":"long","leverage":10,"notional":"100"}
        """.utf8))
        let asset = try JSONDecoder().decode(ApiPerpsAsset.self, from: Data("""
        {"id":"btc","name":"BTC","symbol":"BTC","dex":"","szDecimals":4,"maxLeverage":40,
         "context":{"markPx":"100"}}
        """.utf8))
        return PerpsTradeActivity(fill: fill, asset: asset)
    }
}
