//
//  ApiSwapEstimateResponse.swift
//  MyWalletAir
//
//  Created by nikstar on 31.08.2025.
//

import Foundation
import WalletContext

public struct ApiSwapEstimateDebug: Equatable, Hashable, Codable, Sendable {
    public var summary: String
}

public enum ApiSwapEstimateResponse: Equatable, Decodable, Sendable {
    case dex(ApiSwapDexEstimateResponse)
    case cex(ApiSwapCexEstimateResponse)
    case error(ApiSwapEstimateErrorResponse)

    public var hint: ApiSwapHint? {
        switch self {
        case .dex(let estimate): estimate.hint
        case .cex(let estimate): estimate.hint
        case .error(let response): response.hint
        }
    }

    /// Tester-only estimate fan-out summary from the backend `debug.summary` field.
    public var debugSummary: String? {
        switch self {
        case .dex(let estimate): estimate.debug?.summary
        case .cex(let estimate): estimate.debug?.summary
        case .error(let response): response.debug?.summary
        }
    }

    public var isQuote: Bool {
        switch self {
        case .dex, .cex: true
        case .error: false
        }
    }

    public var routeKind: SwapRouteKind? {
        switch self {
        case .dex: .dex
        case .cex: .cex
        case .error: nil
        }
    }

    private enum CodingKeys: String, CodingKey {
        case route, error
    }

    private enum Route: String, Decodable {
        case dex
        case cex
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        if container.contains(.error) {
            self = .error(try ApiSwapEstimateErrorResponse(from: decoder))
            return
        }
        switch try container.decode(Route.self, forKey: .route) {
        case .dex:
            self = .dex(try ApiSwapDexEstimateResponse(from: decoder))
        case .cex:
            self = .cex(try ApiSwapCexEstimateResponse(from: decoder))
        }
    }
}

public struct ApiSwapEstimateErrorResponse: Equatable, Decodable, Sendable, LocalizedError {
    public var error: String
    public var hint: ApiSwapHint?
    public var debug: ApiSwapEstimateDebug?

    public var errorDescription: String? { error }
}

/// A rate far enough from the market for the swap form to warn of it, on either side
public struct SwapRateWarning: Equatable, Sendable {
    /// In percent
    public let gap: Double
    /// The rate is better than the market's, which no pool pays: the price of one of the tokens is wrong
    public let isAboveMarket: Bool

    /// Nil within the limit, and for an impact the venue does not measure, which the swap service reports below zero
    public init?(impact: Double, isRateAboveMarket: Bool?) {
        guard impact > MAX_PRICE_IMPACT_VALUE else { return nil }
        gap = impact
        isAboveMarket = isRateAboveMarket == true
    }
}

public struct ApiSwapDexEstimateResponse: Equatable, Decodable, Sendable {
    public var hint: ApiSwapHint?
    public var debug: ApiSwapEstimateDebug?
    public var from: String
    public var to: String
    public var slippage: Double?
    public var fromAmount: MDouble
    public var toAmount: MDouble
    public var fromAddress: String?
    public var shouldTryDiesel: Bool?
    public var toMinAmount: MDouble
    /// How far the rate is from the market, in percent: below it unless `isRateAboveMarket` is set; negative when the
    /// venue does not measure it
    public var impact: Double
    /// The venue values the output above the input, which only a wrong price of one of the tokens explains
    public var isRateAboveMarket: Bool?
    public var dexLabel: ApiSwapDexLabel?
    public var dexRouterLabel: String?
    public var dieselStatus: DieselStatus
    /// only in v3
    public var routes: [[ApiSwapRoute]]?
    // Fees
    public var networkFee: MDouble
    public var realNetworkFee: MDouble
    public var swapFee: MDouble
    public var swapFeePercent: Double
    public var ourFee: MDouble
    public var ourFeePercent: Double
    public var dieselFee: MDouble?
    public var needsBatch: Bool?

    /// The price impact, when the venue measures it; a rate above the market is no loss and leaves none
    public var knownImpact: Double? {
        if isRateAboveMarket == true { return 0 }
        return impact < 0 ? nil : impact
    }

    public var rateWarning: SwapRateWarning? {
        SwapRateWarning(impact: impact, isRateAboveMarket: isRateAboveMarket)
    }

    public static func ==(lhs: Self, rhs: Self) -> Bool {
        lhs.hint == rhs.hint &&
        lhs.debug == rhs.debug &&
        lhs.from == rhs.from &&
        lhs.to == rhs.to &&
        lhs.slippage == rhs.slippage &&
        lhs.fromAmount == rhs.fromAmount &&
        lhs.toAmount == rhs.toAmount &&
        lhs.fromAddress == rhs.fromAddress &&
        lhs.shouldTryDiesel == rhs.shouldTryDiesel &&
        lhs.toMinAmount == rhs.toMinAmount &&
        lhs.impact == rhs.impact &&
        lhs.isRateAboveMarket == rhs.isRateAboveMarket &&
        lhs.dexLabel == rhs.dexLabel &&
        lhs.dexRouterLabel == rhs.dexRouterLabel &&
        lhs.dieselStatus == rhs.dieselStatus &&
        lhs.networkFee == rhs.networkFee &&
        lhs.realNetworkFee == rhs.realNetworkFee &&
        lhs.swapFee == rhs.swapFee &&
        lhs.swapFeePercent == rhs.swapFeePercent &&
        lhs.ourFee == rhs.ourFee &&
        lhs.ourFeePercent == rhs.ourFeePercent &&
        lhs.dieselFee == rhs.dieselFee &&
        lhs.needsBatch == rhs.needsBatch
    }
}
