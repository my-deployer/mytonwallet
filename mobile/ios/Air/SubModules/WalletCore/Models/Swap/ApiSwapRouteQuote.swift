import Foundation
import WalletContext
import WalletCoreTypes

/// A swap no provider quotes as a pair, asked for as hops through the native coins of the chains on the way
public struct ApiSwapRouteEstimateRequest: Encodable, Sendable {
    public let from: String
    public let to: String
    /// Exact-in amount of `from`, decimal
    public let fromAmount: String
    public let slippage: Double
    /// The wallet's native coins by chain, decimal, of the chains whose balances are known. A later hop's gas is paid from
    /// them before the route keeps a reserve for it.
    public let nativeBalances: [String: String]

    public init(from: String, to: String, fromAmount: String, slippage: Double, nativeBalances: [String: String]) {
        self.from = from
        self.to = to
        self.fromAmount = fromAmount
        self.slippage = slippage
        self.nativeBalances = nativeBalances
    }
}

/// What `swapRouteEstimate` answers: a route, or the refusal a pair's own estimate would give
public enum ApiSwapRouteEstimateResult: Decodable, Sendable {
    case quote(ApiSwapRouteQuote)
    /// `debug`: the backend's diagnostics of the route search, for a tester wallet alone
    case error(String, debug: ApiSwapEstimateDebug?)

    private enum CodingKeys: String, CodingKey {
        case error, debug
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        if let error = try container.decodeIfPresent(String.self, forKey: .error) {
            self = .error(error, debug: try container.decodeIfPresent(ApiSwapEstimateDebug.self, forKey: .debug))
        } else {
            self = .quote(try ApiSwapRouteQuote(from: decoder))
        }
    }
}

/// A route the backend quoted. `swapRouteStart` takes it back as it came, so it keeps the whole answer besides the fields
/// the app reads.
public struct ApiSwapRouteQuote: Codable, Equatable, Sendable {
    public let fromAmount: MDouble
    public let toAmount: MDouble
    /// The least the route may deliver: the quoted output less the slippage, which its hops share
    public let toMinAmount: MDouble
    /// In percent
    public let impact: Double
    /// A hop's venue values its output above its input, so `impact` is no loss
    public let isRateAboveMarket: Bool?
    /// The slippage of the route as a whole
    public let slippage: Double
    /// The network fees of the hops by the chain they are paid on, in its native coin
    public private(set) var networkFeeByChain: [String: MDouble]
    /// The native coin the route leaves on each chain in the middle of it
    public let gasReserves: [String: MDouble]
    public let hops: [ApiSwapRouteHopQuote]
    /// Tester-only diagnostics of the route search from the backend `debug` field
    public let debug: ApiSwapEstimateDebug?
    private let answer: AnyCodable

    private enum CodingKeys: String, CodingKey {
        case fromAmount, toAmount, toMinAmount, impact, isRateAboveMarket, slippage, networkFeeByChain, gasReserves
        case hops, debug
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        fromAmount = try container.decode(MDouble.self, forKey: .fromAmount)
        toAmount = try container.decode(MDouble.self, forKey: .toAmount)
        toMinAmount = try container.decode(MDouble.self, forKey: .toMinAmount)
        impact = try container.decode(Double.self, forKey: .impact)
        isRateAboveMarket = try container.decodeIfPresent(Bool.self, forKey: .isRateAboveMarket)
        slippage = try container.decode(Double.self, forKey: .slippage)
        networkFeeByChain = try container.decodeIfPresent([String: MDouble].self, forKey: .networkFeeByChain) ?? [:]
        gasReserves = try container.decodeIfPresent([String: MDouble].self, forKey: .gasReserves) ?? [:]
        hops = try container.decode([ApiSwapRouteHopQuote].self, forKey: .hops)
        debug = try container.decodeIfPresent(ApiSwapEstimateDebug.self, forKey: .debug)
        answer = try AnyCodable(from: decoder)
    }

    public func encode(to encoder: Encoder) throws {
        try answer.encode(to: encoder)
    }

    /// Whether the route swaps `from` for `to`: its first hop sells the one and its last hop buys the other
    public func connects(_ from: String, to: String) -> Bool {
        hops.first?.from == from && hops.last?.to == to
    }

    /// The route with `fee`, in the native coin of `chain`, among its fees by chain, as of an exchange deposit its first
    /// hop makes: the wallet prices that one itself, and the backend counts the fees of DEX hops alone. `nativeReserve` is
    /// the part of `fee` that only has to stay in the wallet, so it is left out. The start takes the answer as it came.
    public func addingNetworkFee(_ fee: MDouble, nativeReserve: BigInt, chain: String, decimals: Int) -> ApiSwapRouteQuote {
        var quote = self
        let total = (networkFeeByChain[chain]?.exactBigintAmount(decimals: decimals) ?? 0)
            + fee.exactBigintAmount(decimals: decimals) - nativeReserve
        if let total = MDouble.forBigInt(total, decimals: decimals) {
            quote.networkFeeByChain[chain] = total
        }
        return quote
    }
}

/// One hop of a quoted route: the tokens it swaps, by the wallet's IDs, and the hop's own quote
public struct ApiSwapRouteHopQuote: Decodable, Equatable, Sendable {
    public let from: String
    public let to: String
    public let estimate: Estimate

    /// The fields of the hop's quote the swap form reads. The backend answers it as its own estimate, which leaves out
    /// what the SDK adds to a pair's estimate, so each field may be missing.
    public struct Estimate: Decodable, Equatable, Sendable {
        /// `dex` or `cex`
        public let route: String
        public let fromAmount: MDouble?
        public let toAmount: MDouble?
        public let dexLabel: String?
        public let dexRouterLabel: String?
        public let networkFee: MDouble?
        public let realNetworkFee: MDouble?
        public let swapFee: MDouble?
        public let swapFeePercent: Double?
        public let ourFee: MDouble?
        public let ourFeePercent: Double?
        public let cexLabel: String?
        public let providerName: String?
        public let termsOfUseUrl: String?
        public let privacyPolicyUrl: String?
        public let amlKycPolicyUrl: String?
        public let fromMin: MDouble?
        public let fromMax: MDouble?
        public let toMin: MDouble?
        public let toMax: MDouble?

        public var routeKind: SwapRouteKind? {
            switch route {
            case "dex": .dex
            case "cex": .cex
            default: nil
            }
        }
    }
}

extension ApiSwapRouteQuote {
    /// The route's gap to the market, which counts every hop, when it is past the one the swap form warns of, whichever
    /// venue the first hop goes through
    public var impactWarning: SwapRateWarning? {
        SwapRateWarning(impact: impact, isRateAboveMarket: isRateAboveMarket)
    }

    /// The price impact, when the route's venues measure it; a rate above the market is no loss and leaves none
    public var knownImpact: Double? {
        if isRateAboveMarket == true { return 0 }
        return impact < 0 ? nil : impact
    }

    /// The first hop through an exchange, whose terms the user accepts as for a swap on it
    public var exchangeEstimate: ApiSwapCexEstimateResponse? {
        hops.first { $0.estimate.routeKind == .cex }.map { hop in
            makeCexEstimate(hop.estimate, from: hop.from, to: hop.to, fromAmount: hop.estimate.fromAmount ?? .zero,
                            toAmount: hop.estimate.toAmount ?? .zero)
        }
    }

    /// The route as the swap form shows a quote: the amounts, price impact and minimum of the whole route, with the fees
    /// of its first hop, which the wallet pays up front, and no gasless fee. A first hop through an exchange gets its
    /// network fee where a swap through an exchange does. Nil for a first DEX hop without a network fee, which leaves the
    /// cost of the route unknown.
    public func makeFormEstimate() -> ApiSwapEstimateResponse? {
        guard let first = hops.first, let last = hops.last else { return nil }
        let hop = first.estimate
        switch hop.routeKind {
        case .dex:
            guard let networkFee = hop.networkFee else { return nil }
            return .dex(ApiSwapDexEstimateResponse(
                from: first.from,
                to: last.to,
                slippage: slippage,
                fromAmount: fromAmount,
                toAmount: toAmount,
                toMinAmount: toMinAmount,
                impact: impact,
                isRateAboveMarket: isRateAboveMarket,
                dexLabel: hop.dexLabel.flatMap(ApiSwapDexLabel.init(rawValue:)),
                dexRouterLabel: hop.dexRouterLabel,
                dieselStatus: .notAvailable,
                networkFee: networkFee,
                realNetworkFee: hop.realNetworkFee ?? networkFee,
                swapFee: hop.swapFee ?? .zero,
                swapFeePercent: hop.swapFeePercent ?? 0,
                ourFee: hop.ourFee ?? .zero,
                ourFeePercent: hop.ourFeePercent ?? 0
            ))
        case .cex:
            return .cex(makeCexEstimate(hop, from: first.from, to: last.to, fromAmount: fromAmount, toAmount: toAmount))
        case nil:
            return nil
        }
    }

    private func makeCexEstimate(_ hop: ApiSwapRouteHopQuote.Estimate, from: String, to: String, fromAmount: MDouble,
                                 toAmount: MDouble) -> ApiSwapCexEstimateResponse {
        ApiSwapCexEstimateResponse(
            cexLabel: hop.cexLabel.flatMap(ApiSwapCexLabel.init(rawValue:)) ?? .changelly,
            providerName: hop.providerName,
            termsOfUseUrl: hop.termsOfUseUrl,
            privacyPolicyUrl: hop.privacyPolicyUrl,
            amlKycPolicyUrl: hop.amlKycPolicyUrl,
            from: from,
            fromAmount: fromAmount,
            to: to,
            toAmount: toAmount,
            swapFee: hop.swapFee ?? .zero,
            ourFee: hop.ourFee,
            ourFeePercent: hop.ourFeePercent,
            fromMin: hop.fromMin ?? .zero,
            fromMax: hop.fromMax ?? .zero,
            toMin: hop.toMin,
            toMax: hop.toMax,
            dieselStatus: .notAvailable
        )
    }
}
