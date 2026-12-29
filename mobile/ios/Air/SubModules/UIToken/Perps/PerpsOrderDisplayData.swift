import Foundation
import UIComponents
import WalletCore
import WalletContext

public struct PerpsOrderInput: Equatable {
    /// Opening percentages fill the spending budget in cents. An edit can restore the exact current collateral.
    public enum Intent: Equatable, Sendable {
        case amount, fraction(Int), current
    }

    public var isMargin = false
    public var amount: TradeAmountInput
    public var leverage: Int
    public var intent: Intent
    public var funding: ApiPerpsFundingSource
    /// Origin token of a Near Intents open or increase. Absent pays with Arbitrum USDC or the perps balance.
    public var deposit: ApiPerpsDepositAsset?

    public init(amount: String = "", leverage: Int = 2, intent: Intent = .amount,
                funding: ApiPerpsFundingSource = .bridge, deposit: ApiPerpsDepositAsset? = nil) {
        self.amount = TradeAmountInput(text: amount)
        self.leverage = leverage
        self.intent = intent
        self.funding = funding
        self.deposit = deposit
    }

    public var fraction: Int? {
        if case .fraction(let percentage) = intent { return percentage }
        return nil
    }

    /// The typed text contains a nonzero digit; the SDK validates the amount itself.
    public var hasAmount: Bool { amount.text.contains { $0 >= "1" && $0 <= "9" } }
}

/// A presentation snapshot of SDK values for the order screen.
public struct PerpsOrderDisplayData {
    public enum Status: Equatable {
        case idle, loading, ready, insufficientLiquidity, bookUnavailable, orderSizeRounding
        case unavailable(String, isDepositShortfall: Bool = false)

        var needsBook: Bool {
            self == .bookUnavailable || self == .insufficientLiquidity || self == .orderSizeRounding
        }

        public static func bookFailure(_ code: String?) -> Self? {
            switch code {
            case "PerpsBookUnavailable": .bookUnavailable
            case "PerpsOrderSizeRounding": .orderSizeRounding
            case "Insufficient liquidity": .insufficientLiquidity
            default: nil
            }
        }
    }

    public enum FundingAction: Equatable, Sendable {
        case receiveUsdc, buyUsdc, buyEth

        var requestAction: PerpsOrderRequest.Action {
            switch self {
            case .receiveUsdc: .receiveUsdc
            case .buyUsdc: .buyUsdc
            case .buyEth: .buyEth
            }
        }
    }

    public struct FundingRequirement: Equatable {
        public let title: String
        public let message: String
        public let buttonTitle: String
        public let actionTitle: String
        public let action: FundingAction
        public let buyUsdc: String?

        public init(title: String, message: String, buttonTitle: String, actionTitle: String, action: FundingAction, buyUsdc: String? = nil) {
            self.title = title
            self.message = message
            self.buttonTitle = buttonTitle
            self.actionTitle = actionTitle
            self.action = action
            self.buyUsdc = buyUsdc
        }
    }

    /// SDK estimates for one leverage value of the current draft.
    public struct LeverageEstimate: Equatable {
        public var leverage: Int
        public var liquidationPrice: String?

        public init(leverage: Int, liquidationPrice: String? = nil) {
            self.leverage = leverage
            self.liquidationPrice = liquidationPrice
        }
    }

    /// The adapter supplies the current USD amount and the SDK's classification of the new target.
    public struct EditingPosition {
        public enum Change: Equatable, Sendable { case increase, reduce }
        public let id: String
        /// The current collateral in cents. Entering it leaves the exact collateral unchanged.
        public var currentInput: TradeAmountInput
        /// The exact current collateral reported by the SDK.
        public var currentCollateral: String
        public var currentAmount: String
        public var currentLeverage: Int
        /// The SDK's classification of the quoted draft; nil while unchanged or not yet quoted.
        public var change: Change?
        public var liquidationPrice: String?

        public init(id: String, currentInput: TradeAmountInput, currentCollateral: String, currentAmount: String,
                    currentLeverage: Int, change: Change? = nil, liquidationPrice: String? = nil) {
            self.id = id
            self.currentInput = currentInput
            self.currentCollateral = currentCollateral
            self.currentAmount = currentAmount
            self.currentLeverage = currentLeverage
            self.change = change
            self.liquidationPrice = liquidationPrice
        }
    }

    public var token: ApiToken
    public var direction: PerpsTradeDirection
    public var paymentToken: ApiToken
    public var feeTokenId: String?
    public var account: MAccount?
    public var input: PerpsOrderInput
    /// Opening budget in stablecoin units or dollars. Percentage buttons round down to whole cents.
    public var availableCollateral: TradeAmountInput?
    /// Wallet USDC on Arbitrum.
    public var walletBalance: String?
    /// USDC this asset's book can spend from the Hyperliquid balance; nil when too little to offer it as a payment source.
    public var hyperliquidBalance: String?
    /// Origin tokens a Near Intents swap can deposit. Loaded when the order screen opens.
    public var depositAssets: [ApiPerpsDepositAsset] = []
    public var editingPosition: EditingPosition?
    var allowsMargin = false
    var marginNotice: String?
    /// The field takes the amount in the base currency, and the order holds it in dollars, as Classic does
    public var currency: MBaseCurrency { PerpsFormatting.currency }
    public var currencyDecimals: Int { PerpsFormatting.inputDecimals }
    /// What the user typed, which the field keeps while it still stands for `input.amount` as the rate moves
    var typedAmount: TypedAmount?
    /// The field takes coins instead of the base currency, as on Android: the position size a new order opens, or what the
    /// amount of an edit is worth
    var isCoinAmount = false
    /// The mark price in dollars, which turns a coin amount into its margin
    public var markPrice: Decimal?
    /// The coins of position size the quote of a new position opens after its fees, with the order it was asked for
    var quotedSize: QuotedSize?
    /// The token its quote pays with through a route. The SDK goes to one when the token's own deposit is refused, before
    /// the catalogue of the form tells so
    var routedTokenId: String?
    /// The fraction digits of the market's size step, in which a coin amount is entered
    public var sizeDecimals = 0
    /// The smallest margin the SDK accepts for the draft, in dollars, which the notice tells in the field's unit
    public var minimumAmount: Decimal?
    /// The amount is outside what the position takes, so it pays or returns nothing, and only another amount helps
    public var isAmountRejected = false
    public var price = "—"
    public var paymentAmount: String?
    var paymentFee: ApiPerpsQuote.OpenPayment.NetworkFee?
    var showsPaymentFee = false
    public var isFeeInsufficient = false
    public var positionSize: String?
    public var fee: String?
    public var networkFee: String?
    public var fundingRate: String?
    public var fundingRequirement: FundingRequirement?
    public var status: Status = .idle
    public var maxLeverage: Int
    /// Estimates for `input.leverage`, cleared whenever the draft changes.
    public var leverageEstimate: LeverageEstimate?

    public init(token: ApiToken, direction: PerpsTradeDirection, paymentToken: ApiToken,
                input: PerpsOrderInput, maxLeverage: Int) {
        self.token = token
        self.direction = direction
        self.paymentToken = paymentToken
        self.input = input
        self.maxLeverage = maxLeverage
    }

    mutating func updateFeeBalance(_ balance: BigInt?) {
        guard let fee = paymentFee, let required = BigInt(fee.requiredBalance) else { return }
        isFeeInsufficient = balance.map { $0 < required } ?? false
        showsPaymentFee = isFeeInsufficient || balance == nil || !fee.canHideIfCovered
    }

    public var canUseFractions: Bool {
        guard editingPosition == nil else { return input.hasAmount }
        return availableCollateral?.text.contains { $0 >= "1" && $0 <= "9" } == true
    }
    /// Leverage values the opening slider offers
    public var leverageRange: ClosedRange<Int> { 1...max(maxLeverage, 1) }

    /// The amount as the field shows it, in the base currency or in coins
    var fieldAmount: TradeAmountInput {
        if let typedAmount = currentTypedAmount { return typedAmount.field }
        return isCoinAmount ? coinField(dollars: input.amount) : currencyField(dollars: input.amount)
    }

    /// What the user typed while it still stands for the order's amount in the field's unit and base currency
    var currentTypedAmount: TypedAmount? {
        guard let typedAmount, typedAmount.dollars == input.amount, typedAmount.isCoinAmount == isCoinAmount,
              typedAmount.currency == currency else { return nil }
        return typedAmount
    }

    var fieldDecimals: Int {
        guard isCoinAmount else { return currencyDecimals }
        guard editingPosition != nil, let typed = currentTypedAmount?.field.text.split(separator: "."), typed.count == 2 else { return coinDecimals }
        // Coins of an edit stay as typed when a lower price needs fewer digits
        return max(coinDecimals, typed[1].count)
    }

    /// The amount as the base currency shows it
    func currencyField(dollars: TradeAmountInput) -> TradeAmountInput {
        let shown = shownDollars(dollars).text
        let isCurrent = dollars == editingPosition?.currentInput
        return TradeAmountInput(text: isCurrent ? PerpsFormatting.investedInputText(shown) : PerpsFormatting.inputText(dollars: shown))
    }

    /// The dollars both tabs of an edit show and convert, whichever precision the order of each takes: the exact collateral
    /// for the current amount, and whole cents for any other
    private func shownDollars(_ dollars: TradeAmountInput) -> TradeAmountInput {
        guard let position = editingPosition else { return dollars }
        return dollars == position.currentInput ? .init(text: position.currentCollateral) : PerpsSDKAdapter.currentInput(dollars.text)
    }

    /// The amount in the base currency, which the capsule shows over a field in coins: for an edit, what the field takes
    /// once switched back
    var currencyText: String {
        guard input.hasAmount else { return PerpsFormatting.baseCurrencyText("0") }
        return editingPosition == nil ? PerpsFormatting.baseCurrencyText(input.amount.text)
            : PerpsFormatting.fieldMoney(currencyField(dollars: input.amount).text)
    }

    /// The fraction digits of a coin amount: the market's size step, or for an edit, whose coins are no order, enough of
    /// them to tell one cent from another at the coin's price
    private var coinDecimals: Int {
        guard editingPosition != nil, let price = coinPriceUsd, price > 0 else { return sizeDecimals }
        return min(max(Int(log10(price).rounded(.up)) + 2, 0), Self.maximumEditCoinDecimals)
    }

    private static let maximumEditCoinDecimals = 8

    /// The coins the capsule shows as soon as the amount changes: a new position's size after fees once the quote of the
    /// order is in, as Position Size shows, and until then the estimate at the mark price. An edit shows what the amount
    /// itself is worth, with no leverage, so both tabs read the same.
    public var conversion: String? {
        // With the digits of a coin of its price, as a position shows its own
        conversionSize.map { PerpsFormatting.positionQuantity($0, symbol: token.symbol, priceUsd: coinPriceUsd) }
    }

    /// The coins the capsule shows: the quote's size, none where its fees take all of the
    /// amount, and until it comes the estimate at the mark price, none for less than one step of the market
    var conversionSize: String? {
        quotedSize.flatMap { $0.input == input ? $0.size : nil } ?? estimatedSize
    }

    /// The dollar price of a coin that the coins of the order are converted at and shown with the digits of: the mark
    /// price, or the coin's price until there is one
    private var coinPriceUsd: Double? {
        markPrice.map { NSDecimalNumber(decimal: $0).doubleValue } ?? token.priceUsd
    }

    /// The coins of the amount at the mark price, cut down to the digits of a coin amount, so a new order below one step of
    /// the market buys no coins, as on Android and Classic
    private var estimatedSize: String? {
        guard let price = coinMarginPrice, let dollars = Self.decimal(shownDollars(input.amount).text) else { return nil }
        return NSDecimalNumber(decimal: Self.rounded(dollars / price, scale: coinDecimals, mode: .down, atLeastOneStep: false)).stringValue
    }

    /// The dollars one coin of the field stands for: its margin at the selected leverage for a new order, and its price for
    /// an edit
    var coinMarginPrice: Decimal? {
        guard let markPrice, markPrice > 0, input.leverage > 0 else { return nil }
        return editingPosition == nil ? markPrice / Decimal(input.leverage) : markPrice
    }

    /// The coins of an amount, cut down to the digits of a coin amount, and one step for an amount too small to make one
    func coinField(dollars: TradeAmountInput) -> TradeAmountInput {
        guard let price = coinMarginPrice, let value = Self.decimal(shownDollars(dollars).text), value > 0 else { return .init() }
        return .init(text: Self.text(Self.rounded(value / price, scale: coinDecimals, mode: .down, atLeastOneStep: true)))
    }

    /// The dollars of a coin amount, cut down to cents, so an order never asks for more than typed. The coins shown for the
    /// current amount of an edit take it back exactly.
    func dollars(coinField field: TradeAmountInput) -> TradeAmountInput {
        guard let price = coinMarginPrice, let coins = Self.decimal(field.text) else { return .init() }
        if let current = editingPosition?.currentInput, coins == Self.decimal(coinField(dollars: current).text) { return current }
        return .cents(Self.rounded(coins * price, scale: 2, mode: .down, atLeastOneStep: false))
    }

    var priceText: String {
        lang("Price") + " " + price.leftToRightIsolated
    }

    /// The token an open pays with, in which a minimum also reads, as on Classic. An edit tells its minimum in the
    /// field's unit alone.
    public var minimumPayment: PerpsFormatting.Payment? {
        guard editingPosition == nil, let deposit = input.deposit else { return nil }
        return .init(symbol: paymentToken.symbol, priceUsd: deposit.openPriceUsd ?? deposit.priceUsd)
    }

    /// The notice of the smallest coin amount whose margin reaches `minimum` dollars, rounded up to the size step, with
    /// the margin of those coins in the token an open pays with
    func coinMinimum(_ minimum: Decimal) -> String? {
        guard let price = coinMarginPrice else { return nil }
        let coins = TradeAmountInput(text: Self.text(Self.rounded(minimum / price, scale: coinDecimals, mode: .up, atLeastOneStep: true)))
        let margin = Self.decimal(dollars(coinField: coins).text) ?? minimum
        // An edit tells every digit, as its coins are no sizes of the market, and fewer would fall short of the minimum
        let shownPrice = editingPosition == nil ? coinPriceUsd : nil
        return PerpsFormatting.minimumValue(PerpsFormatting.positionQuantity(coins.text, symbol: token.symbol, priceUsd: shownPrice),
                                            dollars: margin,
                                            payment: minimumPayment)
    }

    private static func decimal(_ text: String) -> Decimal? {
        Decimal(string: text, locale: Locale(identifier: "en_US_POSIX"))
    }

    private static func rounded(_ value: Decimal, scale: Int, mode: NSDecimalNumber.RoundingMode, atLeastOneStep: Bool) -> Decimal {
        var value = value
        var result = Decimal()
        NSDecimalRound(&result, &value, scale, mode)
        if atLeastOneStep, result <= 0, value > 0 { return Decimal(sign: .plus, exponent: -scale, significand: 1) }
        return result
    }

    private static func text(_ value: Decimal) -> String {
        value > 0 ? NSDecimalNumber(decimal: value).stringValue : ""
    }

    /// The dollars a percentage button of an open fills in: a share of the balance
    func amount(forFraction percentage: Int) -> TradeAmountInput? {
        guard let balance = availableCollateral.flatMap({ Self.decimal($0.text) }) else { return nil }
        return .cents(Self.rounded(balance * Decimal(percentage) / 100, scale: 2, mode: .down, atLeastOneStep: false))
    }

    /// The amount a percentage of an edit changes the field to, counted from what the field shows and in its unit, as on
    /// Android
    func fieldAmount(changedBy percentage: Int) -> TradeAmountInput? {
        guard let shown = Self.decimal(fieldAmount.text) else { return nil }
        let changed = shown * Decimal(100 + percentage) / 100
        return .init(text: Self.text(Self.rounded(changed, scale: fieldDecimals, mode: .plain, atLeastOneStep: false)))
    }
}

/// The coins of position size of a quote, after its fees, and the order the quote was asked for
struct QuotedSize: Equatable {
    var input: PerpsOrderInput
    var size: String
}

/// An amount as typed, in the base currency or in coins, and the dollars it stood for
struct TypedAmount: Equatable {
    var field: TradeAmountInput
    var dollars: TradeAmountInput
    var isCoinAmount = false
    /// The base currency the field was typed in, so another one shows the amount anew
    var currency: MBaseCurrency
}

extension TradeAmountInput {
    /// `value` in cents, the precision the order screen enters.
    static func cents(_ value: Decimal) -> TradeAmountInput {
        var value = value
        var rounded = Decimal()
        NSDecimalRound(&rounded, &value, 2, .plain)
        return .init(text: rounded > 0 ? "\(rounded)" : "")
    }
}

/// Echo this request when delivering a snapshot. Responses to superseded requests are ignored.
public struct PerpsOrderRequest {
    public enum Action: Equatable {
        case amountChanged, fraction(Int), leverageChanged, fundingChanged, resetAmount, review
        case refreshFunding, receiveUsdc, buyUsdc, buyEth
        case buyDepositToken(ApiToken)
    }
    public let id: UUID
    public let action: Action
    public let input: PerpsOrderInput
    public let positionID: String?
    /// The shortfall the notice shows when the request buys USDC
    public var buyUsdc: String? = nil
}
