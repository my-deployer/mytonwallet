import Foundation
import WalletContext

public enum ApiPerpsPositionSide: String, Codable, Sendable {
    case long, short
}

/// Where an order's margin comes from. `bridge` is a CCTP deposit from Arbitrum and the default.
/// `balance` is USDC already on Hyperliquid. `nearIntents` and `relay` are swap deposits: they swap an origin token
/// into that USDC through 1Click or a Relay deposit address. The SDK picks which one for the token.
public enum ApiPerpsFundingSource: String, Codable, Sendable {
    case bridge, balance, nearIntents, relay
}

/// What a quote reports. A CCTP deposit is the default, so `bridge` is absent rather than a value.
public enum ApiPerpsQuoteFunding: String, Codable, Sendable {
    case balance, nearIntents, relay

    /// The quote pays with a swap deposit, through Near Intents or Relay.
    public var isSwap: Bool { self == .nearIntents || self == .relay }
}

public enum ApiPerpsFillEvent: String, Codable, Sendable {
    case opened, increased, reduced, closed, liquidated

    /// Reductions, closes and liquidations realize profit or loss; openings and increases add to the position.
    public var realizesProfitLoss: Bool { self == .reduced || self == .closed || self == .liquidated }
    /// The position no longer exists after this event.
    public var endsPosition: Bool { self == .closed || self == .liquidated }
}

public struct ApiPerpsTradingAvailability: Codable, Sendable, Equatable {
    public var isAvailable: Bool
    public var reason: String?

    public init(isAvailable: Bool, reason: String? = nil) {
        self.isAvailable = isAvailable
        self.reason = reason
    }
}

public struct ApiPerpsAsset: Codable, Sendable, Equatable {
    public var id: String
    public var name: String
    public var symbol: String
    public var dex: String
    public var image: String?
    public var displayName: String?
    public var description: String?
    /// The English text that `description` translates, which only a market's details carry
    public var originalDescription: String?
    public var label: String?
    public var keywords: [String]?
    public var tintColor: String?
    public var sparkline: [Double]?
    public var szDecimals: Int
    public var maxLeverage: Int
    public var tradingAvailability: ApiPerpsTradingAvailability?
    public var context: Context

    public struct Context: Codable, Sendable, Equatable {
        public var markPx: String
        public var fundingPercent: String?
        public var fundingIntervalHours: Int?
        public var percentChange24h: Double?
        public var openInterestUsd: String?
        public var dayNtlVlm: String?
    }
}

extension [ApiPerpsAsset] {
    /// The market listed under the first of `symbols` that has one, on the main book before a builder's
    public func market(listedAs symbols: [String]) -> ApiPerpsAsset? {
        for symbol in symbols {
            let listed = filter { $0.symbol.caseInsensitiveCompare(symbol) == .orderedSame }
            if let asset = listed.first(where: { $0.dex.isEmpty }) ?? listed.first { return asset }
        }
        return nil
    }
}

/// The streamed part of a market's context, which replaces the catalogue's
public struct ApiPerpsLiveContext: Decodable, Sendable, Equatable {
    public var isFallbackMark: Bool?
    public var sparkline: [Double]?
    public var markPx: String
    public var percentChange24h: Double?
    public var openInterestUsd: String?
    public var fundingPercent: String?
    public var fundingIntervalHours: Int?
    public var dayNtlVlm: String?
}

public struct ApiPerpsOpenOrder: Codable, Sendable, Equatable {
    public var oid: String
    public var coin: String
    public var side: String
    public var limitPx: String
    public var sz: String
    public var orderType: String
    public var isTrigger: Bool
    public var triggerPx: String
    public var reduceOnly: Bool
}

public struct ApiPerpsPosition: Codable, Sendable, Equatable {
    public var entryPx: String?
    public var liquidationPx: String?
    public var leverage: Leverage
    public var positionValue: String
    public var unrealizedPnl: String

    public struct Leverage: Codable, Sendable, Equatable {
        public var type: String?
        public var value: Int
    }
}

public struct ApiPerpsAccountPosition: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var assetId: String
    public var dex: String
    public var side: ApiPerpsPositionSide
    public var size: String?
    public var collateral: String
    public var equity: String
    public var isNearLiquidation: Bool?
    public var liquidationWarningPrice: String?
    public var returnOnEquity: String?
    public var funding: String?
    public var raw: ApiPerpsPosition
}

/// The account's positions, totals and Hyperliquid balances; market data comes from `ApiPerpsMarketSnapshot`.
public struct ApiPerpsAccountSnapshot: Codable, Sendable, Equatable {
    public var tradingAvailability: ApiPerpsTradingAvailability?
    public var abstractionMode: String?
    public var positions: [ApiPerpsAccountPosition]
    public var totalEquity: String
    public var totalPnl: String
    public var totalReturnOnEquity: String?
    public var timestamp: Int64
    public var unavailableDexs: [String]
    /// USDC an order in each book can post from the Hyperliquid balance, keyed by dex (`""` is the native book).
    public var spendableUsdcByDex: [String: String]?
    /// Absent unless the balance exceeds the minimum a withdrawal is offered for.
    public var balanceWithdrawal: ApiPerpsBalanceWithdrawalPreview?
    public var belowMinimumWithdrawalBalance: String?
}

/// What one withdrawal can send from the Hyperliquid balance to the wallet.
public struct ApiPerpsBalanceWithdrawalPreview: Codable, Sendable, Equatable {
    /// The larger of native `withdrawable` and free spot USDC.
    public var balance: String
    /// Gross USDC sent: `balance` less the gas reserve and `firstTransferFee`.
    public var amount: String
    public var bridgeFee: String
    /// Hyperliquid's fee on the account's first outbound transfer, debited on top of `amount`.
    public var firstTransferFee: String?
    /// Net USDC delivered: `amount` less `bridgeFee`.
    public var receiveAmount: String
}

public struct ApiPerpsBalanceWithdrawalQuote: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var accountId: String
    /// The account's Arbitrum wallet, which receives the USDC.
    public var destination: String
    public var balance: String
    public var amount: String
    public var bridgeFee: String
    public var firstTransferFee: String?
    public var receiveAmount: String
    public var expiresAt: Int64
}

public struct ApiPerpsMarketSnapshot: Codable, Sendable, Equatable {
    public var assets: [ApiPerpsAsset]
    public var marketSections: [ApiMarketSection<ApiPerpsAsset>]?
    public var assetsFetchedAt: Int64

    public init(assets: [ApiPerpsAsset], marketSections: [ApiMarketSection<ApiPerpsAsset>]? = nil, assetsFetchedAt: Int64) {
        self.assets = assets
        self.marketSections = marketSections
        self.assetsFetchedAt = assetsFetchedAt
    }
}

/// Origin token of an open or increase funded by a swap deposit. Budgeted opens convert the USD amount at this price.
public struct ApiPerpsSwapDepositDraft: Codable, Sendable, Equatable {
    public var tokenId: String
    public var symbol: String
    public var decimals: Int
    public var blockchain: String
    public var contract: String?

    public var priceUsd: Double?

    public init(tokenId: String, symbol: String, decimals: Int, blockchain: String, contract: String? = nil) {
        self.tokenId = tokenId; self.symbol = symbol; self.decimals = decimals
        self.blockchain = blockchain; self.contract = contract
    }
}

/// A token `GET /perps/depositAssets` can swap into the perps balance.
public struct ApiPerpsDepositAsset: Codable, Sendable, Equatable, Identifiable {
    public var tokenId: String
    public var symbol: String
    public var name: String
    public var decimals: Int
    public var blockchain: String
    public var contract: String?
    public var image: String
    public var priceUsd: Double
    public var openPriceUsd: Double?
    /// The ways this token pays, the preferred first. An SDK that offers no routes may leave them out.
    public var sources: [String]?

    public var id: String { tokenId }

    /// A token no swap deposit takes, which first swaps to the native coin of its chain and pays for an open or an
    /// increase alone. Its `tokenId` is the wallet's own.
    public var isRoute: Bool {
        guard let sources, !sources.isEmpty else { return false }
        return !sources.contains { ApiPerpsQuoteFunding(rawValue: $0)?.isSwap == true }
    }

    public init(tokenId: String, symbol: String, name: String, decimals: Int, blockchain: String,
                contract: String? = nil, image: String = "", priceUsd: Double = 0) {
        self.tokenId = tokenId; self.symbol = symbol; self.name = name; self.decimals = decimals
        self.blockchain = blockchain; self.contract = contract; self.image = image; self.priceUsd = priceUsd
    }

    public var swapDepositDraft: ApiPerpsSwapDepositDraft {
        ApiPerpsSwapDepositDraft(
            tokenId: tokenId, symbol: symbol, decimals: decimals, blockchain: blockchain, contract: contract
        )
    }
}

/// Origin amount of a swap deposit's quote. `amountOut` is the USDC credited to the perps balance.
public struct ApiPerpsSwapDepositQuote: Codable, Sendable, Equatable {
    public var tokenId: String
    public var symbol: String
    public var decimals: Int
    public var blockchain: String
    public var contract: String?
    public var amountIn: String
    public var amountOut: String
}

public struct ApiPerpsOpenBudget: Decodable, Sendable {
    public var amount: String
    public var isFromBalance: Bool
}

public struct ApiPerpsDraft: Encodable, Sendable {
    public var amountIncludesFees: Bool?
    public var assetId: String
    public var side: ApiPerpsPositionSide
    public var amount: String
    public var leverage: Int
    public var editing: Bool?
    public var close: Bool?
    public var withdrawToWallet: Bool?
    public var fraction: Int?
    public var reset: Bool?
    public var leverageOnly: Bool?
    public var marginTopUp: Bool?
    public var marginTarget: Bool?
    /// Margin increases use an explicit `bridge` for CCTP. Other orders can omit it.
    public var funding: ApiPerpsFundingSource?
    /// Set on an open or an increase funded by a swap deposit. The SDK picks its source, then builds, executes and
    /// attaches the hash.
    public var depositFrom: ApiPerpsSwapDepositDraft?
    /// How far the order may fill from the reviewed price, as a fraction of it. Omitted for the SDK default.
    public var slippage: Double?

    public init(assetId: String, side: ApiPerpsPositionSide, amount: String, leverage: Int,
                editing: Bool = false, close: Bool = false, fraction: Int? = nil, reset: Bool = false,
                leverageOnly: Bool = false, funding: ApiPerpsFundingSource? = nil,
                depositFrom: ApiPerpsSwapDepositDraft? = nil, slippage: Double? = nil) {
        self.assetId = assetId; self.side = side; self.amount = amount; self.leverage = leverage
        self.editing = editing; self.close = close; self.fraction = fraction; self.reset = reset
        self.leverageOnly = leverageOnly; self.funding = funding; self.depositFrom = depositFrom
        self.slippage = slippage
    }
}

public struct ApiPerpsFees: Codable, Sendable, Equatable {
    public var exchange: String?
    public var service: String?
    public var trading: String
    public var bridge: String?
    /// Hyperliquid's fee on the account's first outbound transfer, when a withdrawal the order makes pays it.
    public var firstTransfer: String?
    public var total: String
}

public struct ApiPerpsLeverageEstimate: Codable, Sendable, Equatable {
    public var leverage: Int
    public var liquidationPrice: String?
}

public struct ApiPerpsWorstTrade: Decodable, Sendable, Equatable {
    public let activityId: String
    public let assetId: String
    public let coin: String
    public let side: ApiPerpsPositionSide
    public let leverage: Int?
    public let time: Int64
    public let realizedPnl: String
}

public struct ApiPerpsFundingRequirements: Codable, Sendable, Equatable {
    public var requiredUsdc: String
    /// The bridge fee that `requiredUsdc` includes.
    public var requiredBridgeFeeUsdc: String?
    /// Paymaster cost in USDC when the deposit is gasless. `"0"` when the wallet pays gas in ETH.
    public var requiredGasUsdc: String
    public var requiredEth: String
    public var requiredEthUsd: String
    public var usdcBalance: String
    public var availableCollateral: String?
    public var ethBalance: String
    public var needsUsdc: Bool
    public var buyUsdc: String?
    public var needsEth: Bool
}

public struct ApiPerpsReceiptDetails: Codable, Sendable, Equatable {
    public var receiveAmount: String?
    public var fees: ApiPerpsFees?
    public var remainingCollateral: String?
    /// How far the trade went from `reviewedPrice`, as a signed fraction, negative for a worse price. Absent while small.
    public var slippage: String?
    public var reviewedPrice: String?
}

public struct ApiPerpsReceiptInput: Encodable, Sendable {
    public var quote: ApiPerpsQuote
    public var operation: ApiPerpsOperation
    public var position: ApiPerpsAccountPosition?
    public var fill: ApiPerpsFill?
}

public struct ApiPerpsQuote: Codable, Sendable, Equatable, Identifiable {
    public struct MarginTopUp: Codable, Sendable, Equatable {
        public var amount: String?
        public var maxMarginAmount: String
        public var maxRemovableMargin: String?
        public var minimumCollateral: String?
        public var removalRestricted: Bool?
        public var error: String?
    }

    public var marginTopUp: MarginTopUp?
    public var isMarginChange: Bool { kind == "marginTopUp" || kind == "marginRemoval" }

    public enum ReceiveStatus: String, Codable, Sendable { case pending, available }

    public var id: String
    public var accountId: String
    public var assetId: String
    public var kind: String
    public var side: ApiPerpsPositionSide
    public var leverage: Int
    public struct OpenPaymentFee: Codable, Sendable, Equatable {
        public var amount: String
        public var symbol: String
    }

    public struct OpenPaymentBreakdown: Codable, Sendable, Equatable {
        public var feesUsdc: String?
        public var nativeFee: OpenPaymentFee?
        public var remaining: String?
    }

    public struct OpenPayment: Codable, Sendable, Equatable {
        public var amount: String
        public var fee: OpenPaymentFee?
        public var balanceBudget: String?
        public var breakdown: OpenPaymentBreakdown?
        public var transferAmount: String?
        public var networkFee: NetworkFee?

        public struct NetworkFee: Codable, Sendable, Equatable {
            public var amount: String
            public var symbol: String
            public var tokenId: String
            public var requiredBalance: String
            public var canHideIfCovered: Bool

            public init(amount: String, symbol: String, tokenId: String, requiredBalance: String, canHideIfCovered: Bool) {
                self.amount = amount
                self.symbol = symbol
                self.tokenId = tokenId
                self.requiredBalance = requiredBalance
                self.canHideIfCovered = canHideIfCovered
            }
        }
    }

    public var openPayment: OpenPayment?
    public var displayPaymentAmount: String {
        openPayment?.balanceBudget ?? openPayment?.transferAmount ?? chargedAmount
    }
    public var inputAmount: String
    public var previousLeverage: Int?
    public var isCross: Bool?
    public var collateral: String
    public var previousCollateral: String?
    /// Margin of the resulting position.
    public var estimatedCollateral: String?
    /// Deposited USDC left free on Hyperliquid after the order's margin and estimated trading fees.
    public var estimatedRemainingCollateral: String?
    public var withdrawToWallet: Bool?
    /// Estimated proceeds after the trading fee and any withdrawal fees.
    public var estimatedReceiveAmount: String?
    public var estimatedFees: ApiPerpsFees?
    /// Arbitrum gas of the deposit, in ETH. Set when the wallet pays that gas.
    public var estimatedNetworkFeeEth: String?
    /// USD value of `estimatedNetworkFeeEth`.
    public var estimatedNetworkFeeUsd: String?
    /// Paymaster cost of the deposit, in USDC. Set when the wallet pays gas in USDC.
    public var estimatedNetworkFeeUsdc: String?
    public var originNetworkFee: OpenPaymentFee?
    public var fundingRequirements: ApiPerpsFundingRequirements?
    /// `.balance` from the Hyperliquid balance. `.nearIntents` or `.relay` from an origin-token swap. Absent means a
    /// CCTP deposit.
    public var funding: ApiPerpsQuoteFunding?
    /// Origin token and amounts when `funding` is a swap deposit.
    public var swapDeposit: ApiPerpsSwapDepositQuote?
    /// The swap an order paid through a route makes first. `swapDeposit` is then the deposit of what the swap leaves for
    /// the order.
    public var route: ApiPerpsQuoteRoute?
    /// The order also switches the whole Hyperliquid account to Unified, which the review shows.
    public var switchesToUnified: Bool?
    public var previousFunding: String?
    public var equity: String?
    public var profitLoss: String?
    public var returnOnEquity: String?
    public var size: String
    public var previousSize: String?
    public var notional: String
    public var previousNotional: String?
    public var markPrice: String
    /// The price Review shows. A close shows the mark, which its profit is counted from
    public var reviewedPrice: String { kind == "open" ? referencePrice ?? markPrice : markPrice }
    /// The price an order paid through a route is held to, which its review shows
    public var routeOrderPrice: String { referencePrice ?? markPrice }
    /// The price `slippage` counts from: the average fill of the order, or the mid when the book cannot price it
    public var referencePrice: String?
    /// How far the order may fill from `referencePrice`, as a fraction of it. Absent on a quote without an order.
    public var slippage: Double?
    /// Set when this quote renews a confirmed one on terms no worse than its own, so the confirmation can go on with it
    public var confirmedWorstPrice: String?
    public var entryPrice: String?
    public var liquidationPrice: String?
    public var estimatedLiquidationPrice: String?
    public var paymentAmount: String
    public var estimatedBalanceCharge: String?
    /// The collateral an opening or an increase is expected to add, as Activity names it Invested, as on Android and
    /// Classic: an increase's own collateral is the whole position's
    public var expectedInvested: String? {
        guard kind == "open" || kind == "increase",
              let after = estimatedCollateral.flatMap({ Decimal(string: $0, locale: Locale(identifier: "en_US_POSIX")) })
        else { return nil }
        let before = previousCollateral.flatMap { Decimal(string: $0, locale: Locale(identifier: "en_US_POSIX")) }
            ?? (kind == "open" ? 0 : nil)
        guard let before, after > before else { return nil }
        return NSDecimalNumber(decimal: after - before).stringValue
    }
    public var chargedAmount: String {
        if let estimatedBalanceCharge { return estimatedBalanceCharge }
        guard funding == .balance, kind != "leverage", let trading = estimatedFees?.trading,
              let margin = Decimal(string: paymentAmount), let fee = Decimal(string: trading) else { return paymentAmount }
        return NSDecimalNumber(decimal: margin + fee).stringValue
    }
    /// Released margin of a reduce or close is known only after it settles.
    public var receiveStatus: ReceiveStatus?
    public var bridgeFee: String
    public var expiresAt: Int64
    public var createdAt: Int64
}

public struct ApiPerpsOperation: Codable, Sendable, Equatable, Identifiable {
    public var activityId: String?
    public var reservedBalance: String?
    public var id: String
    public var accountId: String
    public var assetId: String
    public var kind: String
    public var state: String
    public var stage: String
    public var createdAt: Int64
    public var canOpenOtherMarkets: Bool?
    /// The outcome is unknown and still looked up, so another market can close in full with its proceeds kept in the
    /// Futures balance
    public var canCloseOtherMarkets: Bool?
    /// The Futures route order this one belongs to, which shows in its place
    public var routeOperationId: String?
    public var withdrawToWallet: Bool?
    public var depositTxHash: String?
    /// Chain of `depositTxHash`. Arbitrum for a CCTP burn, the origin chain for Near Intents.
    public var depositChain: String?
    public var acknowledgedAt: Int64?
    public var orderId: Int64?
    /// Kept so that reconciling a restored record can tell a partial fill.
    public var submittedOrderSize: String?
    public var orderStatus: String?
    public var filledSize: String?
    public var positionSize: String?
    public var averagePrice: String?
    public var withdrawalAmount: String?
    public var withdrawalRequestedAmount: String?
    /// The figures the user reviewed for a balance withdrawal.
    public var balanceWithdrawal: ApiPerpsBalanceWithdrawalQuote?
    public var error: String?
    /// Native receipt context. Keep the reviewed values when SDK progress replaces this record.
    public var reviewedQuote: ApiPerpsQuote?
    /// Captured once from an SDK snapshot correlated with this operation's latest fill.
    public var receiptPosition: ApiPerpsAccountPosition?
    public var receiptDetails: ApiPerpsReceiptDetails?

    public var needsReconciliation: Bool { !["completed", "failed"].contains(state) }
    /// The SDK finishes an unknown margin change once nothing more is to be learned about it
    public var blocksTrading: Bool {
        state == "running" || state == "partial" || (isMarginChange && needsReconciliation && stage != "finished")
    }
    public var isMarginChange: Bool { kind == "marginTopUp" || kind == "marginRemoval" }
    /// A sent order whose outcome the SDK can look up after a lost reply or a restart
    var isTraceable: Bool { stage == "trade" && activityId != nil }
    public var isBalanceWithdrawal: Bool { kind == Self.balanceWithdrawalKind }
    /// A close or reduce whose order filled, so only sending its proceeds can still fail
    public var isExitFilled: Bool { (kind == "close" || kind == "reduce") && orderId != nil && orderStatus == "filled" }
    /// The order filled, and Hyperliquid refused to send its proceeds, which stay on the Hyperliquid balance.
    public var isWithdrawalRejected: Bool { !isBalanceWithdrawal && error?.hasPrefix("PerpsWithdrawalRejected") == true }

    static let balanceWithdrawalKind = "withdraw"
    static let balanceWithdrawalAssetId = "USDC"

    public init(id: String, accountId: String, assetId: String, kind: String, createdAt: Int64) {
        self.id = id; self.accountId = accountId; self.assetId = assetId; self.kind = kind
        self.createdAt = createdAt; self.state = "running"; self.stage = "preparing"
    }

    /// The order as the long operation that records it reads, as the SDK mirrors that record: running while it runs,
    /// completed once it traded, and failed otherwise. Nil for a long operation of another kind.
    public init?(mirroring recorded: ApiOperation) {
        guard let order = recorded.order else { return nil }
        self.init(id: recorded.id, accountId: recorded.accountId, assetId: order.assetId, kind: order.kind, createdAt: recorded.createdAt)
        let isActive = recorded.canContinueUnattended
        let isTraded = recorded.state == .completed || recorded.stepState("trade") == "done"
        state = isActive ? "running" : isTraded ? "completed" : "failed"
        stage = isActive ? recorded.steps.first(where: { $0.state == "running" })?.id ?? "trade" : "finished"
        depositTxHash = order.deposit?.txHash
        activityId = order.activityId
        orderId = order.result?.orderId.map { Int64($0) }
        filledSize = order.result?.filledSize
        averagePrice = order.result?.averagePrice
        routeOperationId = order.route?.operationId
        withdrawalAmount = order.withdrawalAmount
        // A partial fill completes as a full one does, so the record's mark tells it, as in the SDK's mirror
        error = isActive ? nil : recorded.error?.message ?? (order.result?.isPartialFill == true ? "PerpsPartialFill" : nil)
    }
}

extension ApiOperation {
    /// An order that ended without a long operation, as one would record it. Nil for one that goes on or has no review.
    public init?(ended order: ApiPerpsOperation) {
        guard !order.needsReconciliation, let quote = order.reviewedQuote else { return nil }
        let isCompleted = order.state == "completed"
        id = order.id
        kind = "perpsOrder"
        accountId = order.accountId
        state = isCompleted ? .completed : .failed
        steps = [Step(id: "trade", state: isCompleted ? "done" : "failed")]
        createdAt = order.createdAt
        updatedAt = order.createdAt
        error = isCompleted ? nil : Failure(code: "order_failed", message: order.error ?? "order_failed")
        self.order = PerpsOrder(kind: order.kind, assetId: order.assetId, side: quote.side.rawValue, leverage: quote.leverage,
                                activityId: order.activityId, amount: quote.paymentAmount,
                                result: PerpsOrder.Result(orderId: order.orderId.map { Int($0) }, filledSize: order.filledSize,
                                                          averagePrice: order.averagePrice,
                                                          isPartialFill: order.error == "PerpsPartialFill"))
    }
}

extension ApiUpdate {
    /// Reads of the active account's positions failed for a minute. The next successful read publishes them again.
    public struct UpdatePerpsPositionsUnavailable: Decodable, Sendable {
        public let accountId: String
    }

    private enum PerpsPositionKeys: String, CodingKey { case accountId, streamExpiresAt }

    /// The SDK streams the active account and polls when either feed falls behind.
    public struct UpdatePerpsPositions: Decodable, Sendable {
        public let accountId: String
        public let snapshot: ApiPerpsAccountSnapshot
        public let streamExpiresAt: Int64?

        public init(accountId: String, snapshot: ApiPerpsAccountSnapshot) {
            self.accountId = accountId
            self.snapshot = snapshot
            self.streamExpiresAt = nil
        }

        public init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: PerpsPositionKeys.self)
            accountId = try container.decode(String.self, forKey: .accountId)
            streamExpiresAt = try container.decodeIfPresent(Int64.self, forKey: .streamExpiresAt)
            snapshot = try ApiPerpsAccountSnapshot(from: decoder)
        }
    }

    public struct UpdatePerpsAssets: Decodable, Sendable {
        public let langCode: String?
        public let fetchedAt: Int64
    }

    /// Streamed contexts of the markets that changed, by asset ID, while `perpsWatchPrices` is on
    public struct UpdatePerpsPrices: Decodable, Sendable {
        public let prices: [String: ApiPerpsLiveContext]
    }

    public struct PerpsOperationUpdated: Decodable, Sendable {
        public let operation: ApiPerpsOperation
    }
}

public struct ApiPerpsFill: Codable, Sendable, Equatable, Identifiable {
    public var activityId: String?
    /// Catalogue id of the market, which a trade from the account's history carries
    public var assetId: String?
    public var leverage: Int?
    public var collateralBefore: String?
    public var collateralAfter: String?
    public var receiptFees: ApiPerpsFees?
    public var deposit: Deposit?
    public var withdrawal: Withdrawal?
    public struct Deposit: Codable, Sendable, Equatable {
        public var grossAmount: String
        public var bridgeFee: String
        public var creditedAmount: String
        /// Chain `txHash` was broadcast on. Arbitrum for a CCTP burn, the origin chain for Near Intents.
        public var chain: String?
        public var txHash: String?
    }
    public struct Withdrawal: Codable, Sendable, Equatable {
        public var amount: String
        public var bridgeFee: String
        public var receivedAmount: String
        public var txHash: String?
        public var status: String
    }
    public var coin: String
    public var oid: Int64?
    public var time: Int64
    public var px: String?
    public var size: String?
    public var sz: String?
    public var fee: String?
    public var feeToken: String
    public var eventKind: ApiPerpsFillEvent
    /// A reduction that a liquidation forced. The rest of the position stays open, unlike after `liquidated`.
    public var isPartialLiquidation: Bool?
    public var positionSide: ApiPerpsPositionSide
    public var closedPnl: String?
    public var netPnl: String?
    public var notional: String?
    public var sizeBefore: String?
    public var sizeAfter: String?
    public var notionalBefore: String?
    public var notionalAfter: String?
    public var positionSize: String?
    public var previousNotional: String?
    public var positionNotional: String?
    public var entryPrice: String?
    public var positionOpenedAt: Int64?
    /// A journal row that failed and has no Hyperliquid fill. A venue fill leaves this unset.
    public var status: String?
    public var id: String { activityId ?? "\(coin)/\(time)/\(oid ?? 0)" }
}

extension ApiPerpsFill {
    public var tradeSize: String? { size ?? sz }

    /// The profit or loss a reduction, close or liquidation realized, after its trading fee where the history knows it
    public var realizedPnl: String? { netPnl ?? closedPnl }

    public var resolvedSizeBefore: String? { sizeBefore }

    public var resolvedSizeAfter: String? { sizeAfter ?? positionSize }

    public var resolvedNotionalBefore: String? { notionalBefore ?? previousNotional }

    public var resolvedNotionalAfter: String? { notionalAfter ?? positionNotional }
}

public struct ApiPerpsMarginTopUp: Codable, Sendable, Equatable, Identifiable {
    public var kind: String?
    public var activityId: String
    public var assetId: String
    public var side: ApiPerpsPositionSide
    public var marginAmount: String
    public var leverage: Int
    public var collateralBefore: String?
    public var collateralAfter: String?
    public var status: String
    public var timestamp: Int64
    public var id: String { "margin:" + activityId }

    public init(kind: String = "marginTopUp", activityId: String, assetId: String, side: ApiPerpsPositionSide, marginAmount: String,
                leverage: Int, collateralBefore: String? = nil, collateralAfter: String? = nil, status: String, timestamp: Int64) {
        self.activityId = activityId
        self.assetId = assetId
        self.side = side
        self.kind = kind
        self.marginAmount = marginAmount
        self.leverage = leverage
        self.collateralBefore = collateralBefore
        self.collateralAfter = collateralAfter
        self.status = status
        self.timestamp = timestamp
    }
}

private struct PerpsHistoryPage: Encodable {
    var cursor: String?
    var marginTopUpCursor: String?
    var marginTopUpAsset: String?
    var marginTopUpLimit: Int? = 20
}

public struct ApiPerpsFillReplay: Decodable, Sendable, Equatable {
    public struct Candle: Decodable, Sendable, Equatable {
        public let time: Int64
        public let open: String
        public let high: String
        public let low: String
        public let close: String
    }

    public let fill: ApiPerpsFill
    public let intervalMs: Int64
    public let before: [Candle]
    public let reveal: [Candle]
}

public struct ApiPerpsActivityHistory: Codable, Sendable, Equatable {
    public var marginTopUps: [ApiPerpsMarginTopUp]?
    public var nextMarginTopUpCursor: String?
    public var fills: [ApiPerpsFill]
    public var nextCursor: String?
    /// Any trade on this page, including one without a catalogue market, or an older page.
    public var hasActivity: Bool
    public init(fills: [ApiPerpsFill], nextCursor: String? = nil, hasActivity: Bool? = nil) {
        self.fills = fills
        self.nextCursor = nextCursor
        self.hasActivity = hasActivity ?? (!fills.isEmpty || nextCursor != nil)
    }
}

public struct ApiPerpsAssetDetail: Codable, Sendable {
    public var asset: ApiPerpsAsset
    public var history: ApiPerpsActivityHistory
}

public struct ApiPerpsBalanceDepositQuote: Decodable, Sendable {
    public struct Source: Decodable, Sendable {
        public let tokenId: String
        public let amount: String
        public let symbol: String
        public let chain: ApiChain
        public let tokenAddress: String?
    }

    public struct Fee: Decodable, Sendable {
        public let amount: String
        public let symbol: String
        public let isMaximum: Bool?
    }

    public let id: String?
    public let expiresAt: Int64?
    public let address: String
    public let receiveAmount: String
    public let source: Source
    public let bridgeFee: String?
    public let networkFee: Fee?
    public let depositAddress: String?
    public let depositMemo: String?
}

public struct ApiPerpsBalanceDepositResult: Decodable, MfaProtectedActionResult {
    public let isPending: Bool?
    public let mfaRequestHash: String?
    public let error: String?
    public var protectedActionError: String? { error }
}

@MainActor public struct PerpsClient {
    public var supported: () -> Bool = { ConfigStore.shared.config?.isFuturesEnabled == true }
    public var positions: (String) async throws -> ApiPerpsAccountSnapshot = {
        try await Api.bridge.callApi("perpsRefreshPositions", $0, decoding: ApiPerpsAccountSnapshot.self)
    }
    public var openOrders: (String, String) async throws -> [ApiPerpsOpenOrder] = { accountId, dex in
        try await Api.bridge.callApi("perpsGetOpenOrders", accountId, dex, decoding: [ApiPerpsOpenOrder].self)
    }
    /// Turns the SDK's price stream of every market on or off. Each change arrives as `updatePerpsPrices`.
    public var watchPrices: (Bool) async throws -> Void = {
        try await Api.bridge.callApiVoid("perpsWatchPrices", $0)
    }
    public var marketSnapshot: () async throws -> ApiPerpsMarketSnapshot = {
        try await Api.bridge.callApi("perpsGetMarketSnapshot", LocalizationSupport.shared.langCode, decoding: ApiPerpsMarketSnapshot.self)
    }
    public var history: (String, Bool) async throws -> ApiPerpsActivityHistory = { accountId, usePublicApi in
        try await Api.bridge.callApi("perpsGetActivityHistory", accountId, PerpsHistoryPage(), usePublicApi ? "public" : nil,
                                     decoding: ApiPerpsActivityHistory.self)
    }
    public var marginPage: (String, String, String?) async throws -> ApiPerpsActivityHistory = { accountId, cursor, assetId in
        try await Api.bridge.callApi("perpsGetActivityHistory", accountId,
                                     PerpsHistoryPage(marginTopUpCursor: cursor, marginTopUpAsset: assetId),
                                     decoding: ApiPerpsActivityHistory.self)
    }
    public var historyPage: (String, String) async throws -> ApiPerpsActivityHistory = {
        try await Api.bridge.callApi("perpsGetActivityHistory", $0, ["cursor": $1], decoding: ApiPerpsActivityHistory.self)
    }
    public var assetDetail: (String, String, String?) async throws -> ApiPerpsAssetDetail = { accountId, assetId, cursor in
        try await Api.bridge.callApi("perpsGetAssetDetail", accountId, assetId, PerpsHistoryPage(cursor: cursor, marginTopUpLimit: cursor == nil ? 20 : nil), LocalizationSupport.shared.langCode, decoding: ApiPerpsAssetDetail.self)
    }
    public var candles: (String, String) async throws -> [[Double]] = {
        try await Api.bridge.callApi("perpsGetCandles", $0, $1, decoding: [[Double]].self)
    }
    public var tradeReplay: (String, String, String?) async throws -> ApiPerpsFillReplay? = { accountId, activityId, cursor in
        try await Api.bridge.callApiOptional("perpsGetTradeReplay", accountId, activityId, cursor, decodingOptional: ApiPerpsFillReplay.self)
    }
    public var prepare: (String, ApiPerpsDraft) async throws -> ApiPerpsQuote = {
        try await Api.bridge.callApi("perpsPrepareOrder", $0, $1, decoding: ApiPerpsQuote.self)
    }
    /// Prepares the draft again for a confirmed quote, given by its ID, that has expired
    public var renew: (String, ApiPerpsDraft, String) async throws -> ApiPerpsQuote = {
        try await Api.bridge.callApi("perpsPrepareOrder", $0, $1, $2, true, decoding: ApiPerpsQuote.self)
    }
    public var openBudget: (String, ApiPerpsDraft) async throws -> ApiPerpsOpenBudget = {
        try await Api.bridge.callApi("perpsGetOpenBudget", $0, $1, decoding: ApiPerpsOpenBudget.self)
    }
    public var preview: (String, ApiPerpsDraft) async throws -> ApiPerpsQuote = {
        let method = $1.amountIncludesFees == true ? "perpsPreviewOpen" : "perpsPreviewOrder"
        return try await Api.bridge.callApi(method, $0, $1, decoding: ApiPerpsQuote.self)
    }
    public var fundingRequirements: (String, ApiPerpsDraft) async throws -> ApiPerpsFundingRequirements = {
        try await Api.bridge.callApi("perpsGetFundingRequirements", $0, $1, decoding: ApiPerpsFundingRequirements.self)
    }
    public var leverageEstimate: (String, ApiPerpsDraft) async throws -> ApiPerpsLeverageEstimate = {
        try await Api.bridge.callApi("perpsGetLeverageEstimate", $0, $1, decoding: ApiPerpsLeverageEstimate.self)
    }
    public var cardLiquidations: (String, String, ApiPerpsPositionSide) async throws -> [ApiPerpsLeverageEstimate] = {
        try await Api.bridge.callApi("perpsGetCardLiquidations", $0, $1, $2, decoding: [ApiPerpsLeverageEstimate].self)
    }
    public var worstTrade: (String) async throws -> ApiPerpsWorstTrade? = {
        try await Api.bridge.callApiOptional("perpsGetWorstTrade", $0, decodingOptional: ApiPerpsWorstTrade.self)
    }
    public var receiptDetails: (ApiPerpsReceiptInput) async throws -> ApiPerpsReceiptDetails = {
        try await Api.bridge.callApi("perpsGetReceiptDetails", $0, decoding: ApiPerpsReceiptDetails.self)
    }
    public var execute: (String, EnclaveToken, String, String) async throws -> ApiPerpsOperation = {
        try await Api.bridge.callApi("perpsExecuteReviewedOrder", $0, $1, $2, $3, decoding: ApiPerpsOperation.self)
    }
    public var startRouteOrder: (String, EnclaveToken, ApiFuturesRouteQuote, ApiFuturesRouteOrderRequest) async throws -> ApiOperation = {
        try await Api.bridge.callApi("futuresRouteOrderStart", $0, $1, $2, $3, decoding: ApiOperation.self)
    }
    public var reconcile: (String, ApiPerpsOperation) async throws -> ApiPerpsOperation = {
        try await Api.bridge.callApi("perpsReconcileOperation", $0, $1, decoding: ApiPerpsOperation.self)
    }
    public var prepareWithdrawal: (String, String) async throws -> String = {
        try await Api.bridge.callApi("perpsPrepareWithdrawal", $0, $1, decoding: String.self)
    }
    public var retryWithdrawal: (String, EnclaveToken, String) async throws -> ApiPerpsOperation = {
        try await Api.bridge.callApi("perpsRetryWithdrawal", $0, $1, $2, decoding: ApiPerpsOperation.self)
    }
    public var prepareBalanceWithdrawal: (String) async throws -> ApiPerpsBalanceWithdrawalQuote = {
        try await Api.bridge.callApi("perpsPrepareBalanceWithdrawal", $0, decoding: ApiPerpsBalanceWithdrawalQuote.self)
    }
    public var executeBalanceWithdrawal: (String, EnclaveToken, String, String) async throws -> ApiPerpsOperation = {
        try await Api.bridge.callApi("perpsExecuteBalanceWithdrawal", $0, $1, $2, $3, decoding: ApiPerpsOperation.self)
    }
    public var prepareBalanceDeposit: (String, String, ApiToken, Bool) async throws -> ApiPerpsBalanceDepositQuote = { accountId, amount, token, firm in
        try await Api.bridge.callApi("perpsPrepareBalanceDeposit", accountId, amount, token, firm, decoding: ApiPerpsBalanceDepositQuote.self)
    }
    public var submitBalanceDeposit: (String, EnclaveToken, ApiPerpsBalanceDepositQuote) async throws -> ApiPerpsBalanceDepositResult = { accountId, token, quote in
        try await Api.bridge.callApi("perpsSubmitBalanceDeposit", accountId, token, quote.id.orThrow(), decoding: ApiPerpsBalanceDepositResult.self)
    }
    /// The tokens a deposit takes, and after them those the account can pay for an open or an increase with through a route
    public var depositAssets: (String) async throws -> [ApiPerpsDepositAsset] = {
        try await Api.bridge.callApi("perpsGetDepositAssets", $0, decoding: [ApiPerpsDepositAsset].self)
    }
    public init() {}
}
