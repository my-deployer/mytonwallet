import Foundation
import WalletContext
import WalletCoreTypes

/// The swap of an order paid through a route: the token the user pays with swaps to the native coin of its chain
public struct ApiPerpsQuoteRoute: Codable, Sendable, Equatable {
    /// The order at the least the swap may deliver, where the quote itself is the order at the quoted delivery
    public struct Minimum: Codable, Sendable, Equatable {
        /// USDC the deposit credits, which the order is held to
        public var depositAmount: String?
        public var orderSize: String?
        public var notional: String?
        public var collateral: String?
    }

    public var tokenId: String
    public var symbol: String
    public var decimals: Int?
    /// What the swap takes of the token
    public var amountIn: String
    public var quote: ApiFuturesRouteQuote
    /// Set on a review
    public var minimum: Minimum?
}

/// The swap of a route, which `futuresRouteOrderStart` takes back as it came, so it keeps the whole answer besides the
/// fields the app reads
public struct ApiFuturesRouteQuote: Codable, Sendable, Equatable {
    /// The native coin the swap is quoted to deliver
    public let toAmount: String?
    /// What the order spends of it
    public let spendAmount: String?
    private let networkFeeByChain: [String: MDouble]?
    private let answer: AnyCodable

    private enum CodingKeys: String, CodingKey {
        case toAmount, spendAmount, networkFeeByChain
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        toAmount = try container.decodeIfPresent(MDouble.self, forKey: .toAmount)?.stringValue
        spendAmount = try container.decodeIfPresent(MDouble.self, forKey: .spendAmount)?.stringValue
        networkFeeByChain = try container.decodeIfPresent([String: MDouble].self, forKey: .networkFeeByChain)
        answer = try AnyCodable(from: decoder)
    }

    public func encode(to encoder: Encoder) throws {
        try answer.encode(to: encoder)
    }

    /// The network fee of the swap in the native coin of `chain`. Nil for none.
    public func networkFee(chain: String) -> String? {
        networkFeeByChain?[chain].flatMap { $0.value > 0 ? $0.stringValue : nil }
    }
}

/// The order the user confirms with the swap of a route
public struct ApiFuturesRouteOrderRequest: Encodable, Sendable, Equatable {
    public let kind: String
    public let assetId: String
    public let side: ApiPerpsPositionSide
    public let leverage: Int
    /// The price the review showed, which the market must stay close to
    public let price: String
    /// The least USDC the deposit must credit, as the review showed it
    public let minAmount: String?
    /// The size of the order at that least deposit
    public let orderSize: String?
    /// What an increase adds to, which the position must still have when the swap starts
    public let previousCollateral: String?
    public let previousSize: String?
    public let slippage: Double?

    /// The order of a reviewed quote. Nil for one that pays through no route.
    public init?(_ quote: ApiPerpsQuote) {
        guard let route = quote.route, quote.kind == "open" || quote.kind == "increase" else { return nil }
        kind = quote.kind
        assetId = quote.assetId
        side = quote.side
        leverage = quote.leverage
        price = quote.routeOrderPrice
        minAmount = route.minimum?.depositAmount
        orderSize = route.minimum?.orderSize
        previousCollateral = quote.kind == "increase" ? quote.previousCollateral : nil
        previousSize = quote.kind == "increase" ? quote.previousSize : nil
        slippage = quote.slippage
    }
}
