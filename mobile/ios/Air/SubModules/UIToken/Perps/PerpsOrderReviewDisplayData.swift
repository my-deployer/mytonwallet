import Foundation
import WalletCore
import WalletContext

/// An adapter-owned quote, already priced and validated for review. No order is built by the view.
public struct PerpsOrderReviewDisplayData {
    public enum Operation: String, Sendable { case open, increase, reduce, close, marginTopUp, marginRemoval }
    public struct MarginChanges {
        let isRemoval: Bool
        let amount: String
        let balance: String?
        let bridgeFee: String?
        let invested: String
        let liquidation: String
    }

    public enum Mode {
        case marginChange(MarginChanges)
        case open
        case increase(PerpsPositionChange)
        case reduce(PerpsPositionChange)
        case close(PerpsPositionClosing)

        public var operation: Operation {
            switch self {
            case .marginChange(let change): change.isRemoval ? .marginRemoval : .marginTopUp
            case .open: .open
            case .increase: .increase
            case .reduce: .reduce
            case .close: .close
            }
        }

        var previous: PerpsPositionChange? {
            switch self {
            case .increase(let values), .reduce(let values): values
            default: nil
            }
        }

        var title: String {
            switch self {
            case .marginChange(let change): lang(change.isRemoval ? "Remove Margin" : "Add Margin")
            case .open: lang("Open Position")
            case .increase: lang("Increase Position")
            case .reduce: lang("Reduce Position")
            case .close: lang("Close Position")
            }
        }

        /// What the operation has set out to do with `position`, as the web app's toast says it
        func startedTitle(position: String) -> String {
            switch self {
            case .marginChange(let change): lang(change.isRemoval ? "Remove Margin" : "Add Margin")
            case .open: L10n.perpsToastOpening(position: position)
            case .increase: L10n.perpsToastIncreasing(position: position)
            case .reduce: L10n.perpsToastReducing(position: position)
            case .close: L10n.perpsToastClosing(position: position)
            }
        }
    }
    public enum Status: Equatable {
        case ready
        case loading
        case unavailable(String)
        case positionChanged
    }

    public var mode: Mode = .open
    public var token: ApiToken
    public var direction: PerpsTradeDirection
    public var leverage: Int
    public var margin: BaseCurrencyAmount
    /// A profit is green, and a loss reads in the text color, as a sent transfer does
    var summaryTone: PerpsValue.Tone {
        mode.operation == .close && margin.amount > 0 ? .positive : .neutral
    }
    public var positionSize: String
    public var price: String
    /// How far the order may fill from `price`, as a fraction of it. Nil for an order the review doesn't bound.
    public var slippage: Double?
    public var withdrawToWallet = true
    public var liquidationPrice: String?
    public var paymentAmount: String
    var marginPayment: String? {
        if case .marginChange(let changes) = mode { return changes.amount }
        return nil
    }
    public var paymentHint: String?
    struct BudgetBreakdown {
        let margin: String
        let fees: String
        let feesHint: String
        let remaining: String
    }

    var budgetBreakdown: BudgetBreakdown?

    /// The swap an order paid through a route makes first, into the native coin that then pays for the order
    struct Route {
        let delivery: String
        /// The part of the delivery that stays in the wallet for the network fee of the deposit
        let gasReserve: String?
        let gasReserveHint: String
        let sizeHint: String
        let notice: String
    }

    var route: Route?
    /// `margin` is the least the position gets, as the swap may deliver more
    var isLeastMargin = false
    public var networkFee: String?
    public var remainingCollateral: String?
    public var status: Status = .ready
    public var updateTitle: String?
    /// Set when the order also changes the whole Hyperliquid account.
    public var accountNotice: String?
    public var paymentToken: ApiToken

    /// What the order has set out to do, such as "Closing 10x Long BTC". The toast after the passcode says no more,
    /// as the confirmation ends once the order is sent, before it fills.
    public var startedTitle: String {
        let position = L10n.perpsFeedbackPosition(leverage: "\(leverage)x", direction: lang(direction == .long ? "Long" : "Short"), asset: token.symbol)
        return mode.startedTitle(position: position)
    }

    public init(token: ApiToken, direction: PerpsTradeDirection, leverage: Int,
                margin: BaseCurrencyAmount, positionSize: String, price: String, liquidationPrice: String?,
                paymentAmount: String, paymentToken: ApiToken) {
        self.token = token
        self.direction = direction
        self.leverage = leverage
        self.margin = margin
        self.positionSize = positionSize
        self.price = price
        self.liquidationPrice = liquidationPrice
        self.paymentAmount = paymentAmount
        self.paymentToken = paymentToken
    }
}

public struct PerpsFeeRow: Identifiable {
    public var id: String
    public var title: String
    public var value: String
}

/// Identifies one confirmation; an update for an older one is ignored.
public struct PerpsOrderReviewRequest {
    public let id: UUID
}
