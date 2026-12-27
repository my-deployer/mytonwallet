import Foundation
import WalletContext

/// Display text with the color role of its sign.
public struct PerpsValue: Sendable, Equatable {
    public enum Tone: Sendable {
        case neutral, positive, negative

        public init<Value: SignedNumeric & Comparable>(signOf value: Value) {
            self = value > 0 ? .positive : value < 0 ? .negative : .neutral
        }
    }
    public var text: String
    public var tone: Tone

    public init(_ text: String, tone: Tone = .neutral) {
        self.text = text
        self.tone = tone
    }
}

public enum PerpsFormatting {
    private static let NETWORK_ERROR_MESSAGES: Set<String> = [
        "Load failed", "Failed to fetch", "NetworkError when attempting to fetch resource.", "Request timed out.",
    ]
    /// The least value Hyperliquid takes for an order, in dollars
    private static let MIN_ORDER_VALUE: Decimal = 10

    /// The account's USDC on Arbitrum, which funds orders and receives withdrawals.
    public static var usdc: ApiToken {
        TokenStore.tokens["arbitrum:0xaf88d065e77c8cC2239327C5EDb3A432268e5831"] ?? ApiToken(
            tokenId: "arbitrum:0xaf88d065e77c8cC2239327C5EDb3A432268e5831", name: "USD Coin", symbol: "USDC", decimals: 6,
            chain: .arbitrum, tokenAddress: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
            image: ApiToken.SOLANA_USDC_MAINNET.image, priceUsd: 1)
    }

    /// The USDC on the Hyperliquid balance.
    public static var hyperliquidUsdc: ApiToken {
        ApiToken(tokenId: "perps/hyperliquid-usdc", name: usdc.name, symbol: usdc.symbol, decimals: usdc.decimals,
                 chain: .hyperliquid, image: usdc.image, priceUsd: 1)
    }

    public static func operationMessage(_ operation: ApiPerpsOperation) -> String {
        if operation.isWithdrawalRejected { return errorMessage(operation.error) }
        if operation.isBalanceWithdrawal {
            return switch operation.state {
            case "running": lang("PerpsWithdrawalProcessing")
            case "unknown": lang("PerpsWithdrawalUnknown")
            case "failed": errorMessage(operation.error)
            default: lang("PerpsWithdrawalOnItsWay")
            }
        }
        return switch operation.state {
        case "running": lang("PerpsProcessing")
        case "partial": lang("PerpsWithdrawalPending")
        case "unknown": lang("PerpsExecutionUnknown")
        case "failed": errorMessage(operation.error)
        default: lang(operation.error == "PerpsPartialFill" ? "PerpsPartialFill" : "PerpsReconciled")
        }
    }

    public static func operationTitle(_ operation: ApiPerpsOperation, symbol: String) -> String {
        let key: String
        switch operation.kind {
        case "marginTopUp": key = "Add Margin"
        case "marginRemoval": key = "Remove Margin"
        case "open": key = "Open Position"
        case "increase": key = "Increase Position"
        case "reduce": key = "Reduce Position"
        case "close": key = "Close Position"
        case ApiPerpsOperation.balanceWithdrawalKind: key = "Withdrawal"
        default: key = "Edit Position"
        }
        return lang(key) + (symbol.isEmpty ? "" : " · " + symbol)
    }

    public static func usd(_ value: String?) -> BaseCurrencyAmount {
        parseAmount(value, in: .USD)
    }

    /// The currency Futures shows dollar amounts in: the base currency of the user, as Classic does. Hyperliquid quotes
    /// every market and settles every position in USDC, which counts as dollars.
    public static var currency: MBaseCurrency { TokenStore.baseCurrency }

    /// A dollar amount from the SDK in the base currency of the user
    public static func baseCurrency(_ value: String?) -> BaseCurrencyAmount {
        let dollars = usd(value)
        let currency = currency
        guard currency != .USD else { return dollars }
        guard dollars.optionalAmount != nil else {
            var missing = BaseCurrencyAmount(0, currency)
            missing.optionalAmount = nil
            return missing
        }
        return dollars.convertTo(currency, exchangeRate: dollarRate(currency))
    }

    /// A dollar amount from the SDK in the base currency, rounded as Classic rounds it: half up to whole units, or to four
    /// fraction digits of Bitcoin, while an amount below that step keeps its digits
    public static func roundedBaseCurrency(_ value: String?) -> BaseCurrencyAmount {
        roundedInCurrency(baseCurrency(value))
    }

    public static func baseCurrencyText(
        _ value: String?, format: DecimalAmountFormatStyle<MBaseCurrency> = .init(preset: .defaultAdaptive), isRounded: Bool = false
    ) -> String {
        let amount = baseCurrency(value)
        guard amount.optionalAmount != nil else { return "—" }
        return format.format(isRounded ? roundedInCurrency(amount) : amount)
    }

    public static func roundedBaseCurrencyText(_ value: String?) -> String {
        baseCurrencyText(value, isRounded: true)
    }

    /// Invested with its cents, as the value of an asset on Home, as on Android and Classic
    public static var investedFormat: DecimalAmountFormatStyle<MBaseCurrency> {
        .init(preset: .baseCurrencyEquivalent, roundHalfUp: true)
    }

    /// A dollar amount from the SDK in the base currency, rounded to its cents, for the amount at the top of a review, a
    /// receipt or an operation's status
    public static func centsBaseCurrency(_ value: String?) -> BaseCurrencyAmount {
        let amount = baseCurrency(value)
        // An unknown amount stays unknown
        guard amount.optionalAmount != nil else { return amount }
        return investedFormat.shownAmount(amount)
    }

    public static func investedText(_ value: String?) -> String {
        baseCurrencyText(value, format: investedFormat)
    }

    /// The profit or loss of a position, or of all of them, as the value shown less the Invested shown, in the base
    /// currency, so the three always add up on screen, as on Android and Classic
    public static func shownProfitLoss(equity: String?, invested: String?) -> BaseCurrencyAmount? {
        let value = baseCurrency(equity)
        let principal = baseCurrency(invested)
        guard value.optionalAmount != nil, principal.optionalAmount != nil else { return nil }
        var profitLoss = positionValueFormat.shownAmount(value)
        profitLoss.amount -= investedFormat.shownAmount(principal).amount
        return profitLoss
    }

    /// A profit or loss of `shownProfitLoss`, as `baseCurrencyProfitLoss` shows one
    public static func shownProfitLossValue(_ amount: BaseCurrencyAmount?, returnOnEquity: String? = nil,
                                            isPositionRow: Bool = false) -> PerpsValue {
        guard let amount else { return .init("—") }
        return makeProfitLoss(investedFormat.format(amount), sign: Decimal(amount.doubleValue),
                              percentage: returnPercent(returnOnEquity), isPositionRow: isPositionRow)
    }

    /// A position's value with its cents, as the balance on Home, so that a row shows the number its position's screen does
    public static var positionValueFormat: DecimalAmountFormatStyle<MBaseCurrency> {
        .init(preset: .baseCurrencyEquivalentWithMinimumFractionDigits, roundHalfUp: true)
    }

    public static func positionValueText(_ value: String?) -> String {
        baseCurrencyText(value, format: positionValueFormat)
    }

    /// A dollar figure, such as a price on a chart, in the base currency
    public static func baseCurrencyValue(_ dollars: Double) -> Double {
        let currency = currency
        return currency == .USD ? dollars : dollars * dollarRate(currency)
    }

    /// A large dollar figure, such as a market's volume, in the base currency, as "$5.04B"
    public static func compactBaseCurrency(_ dollars: Double) -> String {
        formatCompactNumber(baseCurrencyValue(dollars), currency: currency.sign)
    }

    /// The fraction digits the order field takes in the base currency: the fewest that still tell one cent apart at the
    /// current rate, and no more than the currency has, as Classic does
    public static var inputDecimals: Int {
        let currency = currency
        let maxDecimals = currency.preferredDecimals ?? currency.decimalsCount
        let cent = decimalRate(currency) / 100
        var decimals = 0
        var step: Decimal = 1
        while decimals < maxDecimals && cent < step {
            decimals += 1
            step /= 10
        }
        return decimals
    }

    /// The order field's text for an amount in dollars, rounded down, so the field never shows more than the order holds
    public static func inputText(dollars text: String) -> String {
        let currency = currency
        guard currency != .USD, let dollars = decimal(text) else { return text }
        return decimalText(dollars * decimalRate(currency), scale: inputDecimals)
    }

    /// The order field's text for the money in a position, from its exact dollars and rounded as the position's own screen
    /// shows it
    public static func investedInputText(_ dollars: String) -> String {
        guard let value = decimal(dollars) else { return dollars }
        let shown = rounded(value * decimalRate(currency), scale: inputDecimals, mode: .plain)
        return shown > 0 ? NSDecimalNumber(decimal: shown).stringValue : ""
    }

    /// Round down to cents for orders and micro-USDC for isolated margin transfers.
    public static func dollars(inputText text: String, isMargin: Bool = false) -> String {
        let currency = currency
        guard currency != .USD, let typed = decimal(text) else { return text }
        return decimalText(typed / decimalRate(currency), scale: isMargin ? 6 : 2)
    }

    /// The base currency's units in a dollar, or its fallback rate before the rates load
    static func dollarRate(_ currency: MBaseCurrency) -> Double {
        guard currency != .USD else { return 1 }
        if let rate = TokenStore.currencyRates[currency.rawValue]?.value, rate.isFinite, rate > 0 { return rate }
        return currency.fallbackExchangeRate
    }

    /// The rate as the decimal it reads as, since `Decimal(Double)` adds binary noise that would move a rounded amount
    private static func decimalRate(_ currency: MBaseCurrency) -> Decimal {
        let rate = dollarRate(currency)
        return Decimal(string: String(rate), locale: Locale(identifier: "en_US_POSIX")) ?? Decimal(rate)
    }

    private static func roundedDecimals(_ currency: MBaseCurrency) -> Int {
        currency == .BTC ? 4 : 0
    }

    private static func isRoundedInCurrency(_ amount: BaseCurrencyAmount) -> Bool {
        let digits = amount.decimals - roundedDecimals(amount.type)
        guard digits > 0, let value = amount.optionalAmount else { return false }
        return value.magnitude >= BigUInt(10).power(digits)
    }

    private static func roundedInCurrency(_ amount: BaseCurrencyAmount) -> BaseCurrencyAmount {
        guard isRoundedInCurrency(amount) else { return amount }
        var result = amount
        result.amount = amount.amount.rounded(digitsToRound: amount.decimals - roundedDecimals(amount.type), roundHalfUp: true)
        return result
    }

    private static func decimal(_ text: String) -> Decimal? {
        guard text.contains(where: \.isNumber), text.allSatisfy({ ("0"..."9").contains($0) || $0 == "." }),
              text.filter({ $0 == "." }).count <= 1 else { return nil }
        return Decimal(string: text, locale: Locale(identifier: "en_US_POSIX"))
    }

    private static func decimalText(_ value: Decimal, scale: Int) -> String {
        var value = value
        var rounded = Decimal()
        NSDecimalRound(&rounded, &value, scale, .down)
        return rounded > 0 ? NSDecimalNumber(decimal: rounded).stringValue : ""
    }

    private static func amountDecimals(_ units: BigInt, decimals: Int) -> Int {
        guard units != 0 else { return 2 }
        let digits = units.magnitude.description.count - decimals
        return digits <= -2 ? min(decimals, 2 - digits) : 2
    }

    /// A dollar amount from the SDK in the base currency, or an amount of the token `symbol`, to its cents, rounded half
    /// up, with two significant digits below a cent. Its zeros go, as in the lists and receipts of the wallet.
    public static func positionMoney(_ value: String?, symbol: String? = nil, showMinus: Bool = true) -> String {
        let amount = displayAmount(value, symbol: symbol)
        guard let units = amount.optionalAmount else { return "—" }
        let places = amountDecimals(units, decimals: amount.decimals)
        return DecimalAmountFormatStyle<AnyDecimalBackingType>(maxDecimals: places, showMinus: showMinus).format(amount)
    }

    public static func budgetEstimate(_ value: String?) -> String {
        let amount = displayAmount(value, symbol: "USDC")
        guard let units = amount.optionalAmount else { return "—" }
        let places = amountDecimals(units, decimals: amount.decimals)
        return DecimalAmountFormatStyle<AnyDecimalBackingType>(maxDecimals: places).format(amount)
    }

    /// Preserve the SDK's decimal places until rounding, including prices and fees smaller than a microdollar. Without
    /// `symbol`, a dollar amount converts to the base currency.
    private static func displayAmount(_ value: String?, symbol: String?) -> AnyDecimalAmount {
        var text = value
        if symbol == nil, currency != .USD, let value, let dollars = decimal(signed: value) {
            text = NSDecimalNumber(decimal: dollars * decimalRate(currency)).stringValue
        }
        let digits = text.flatMap { text in
            text.firstIndex(of: ".").map { text.distance(from: text.index(after: $0), to: text.endIndex) }
        } ?? 0
        // A token's symbol follows the amount, and the base currency's sign goes where the currency puts it, as ₽ after
        return parseAmount(text, in: AnyDecimalBackingType(decimals: max(2, digits), displaySymbol: symbol ?? currency.sign,
                                                         forceCurrencyToRight: symbol.map { $0 != "$" } ?? currency.isSignAfterAmount))
    }

    /// A payment or a fee with up to six fraction digits, so a small one keeps its digits: a dollar amount in the base
    /// currency, or an amount of the token `symbol`
    public static func payment(_ value: String?, symbol: String? = nil, showPlus: Bool = false) -> String {
        let amount = displayAmount(value, symbol: symbol)
        guard let units = amount.optionalAmount else { return "—" }
        let places = max(6, 2 + amount.decimals - units.magnitude.description.count)
        let text = DecimalAmountFormatStyle<AnyDecimalBackingType>(maxDecimals: min(places, amount.decimals)).format(amount)
        return showPlus && units > 0 ? "+" + text : text
    }

    /// A price in the base currency to five significant digits, and in dollars no more fraction digits than the market
    /// takes, as Hyperliquid quotes it
    public static func price(_ value: String?, sizeDecimals: Int? = nil) -> String {
        let amount = displayAmount(value, symbol: nil)
        guard let units = amount.optionalAmount else { return "—" }
        let significant = max(0, min(amount.decimals, 5 + amount.decimals - units.magnitude.description.count))
        let limit = currency == .USD ? sizeDecimals.map { 6 - $0 } : nil
        let places = max(0, min(significant, limit ?? significant))
        let roundsToZero = units.rounded(digitsToRound: amount.decimals - places, roundHalfUp: true) == 0
        return DecimalAmountFormatStyle<AnyDecimalBackingType>(maxDecimals: roundsToZero ? significant : places).format(amount)
    }

    /// A ratio from the SDK, such as `returnOnEquity`, as a percent to two fraction digits without their trailing zeros
    public static func returnPercent(_ value: String?) -> String? {
        guard let value, let ratio = Decimal(string: value), !ratio.isNaN else { return nil }
        var percent = abs(ratio) * 100
        if percent > 0 && percent < 0.01 { return "<0.01%" }
        var rounded = Decimal()
        NSDecimalRound(&rounded, &percent, 2, .plain)
        return rounded.formatted(.number.locale(.forNumberFormatters).precision(.fractionLength(0...2))) + "%"
    }

    private static func decimal(signed text: String) -> Decimal? {
        let isNegative = text.hasPrefix("-")
        return decimal(isNegative ? String(text.dropFirst()) : text).map { isNegative ? -$0 : $0 }
    }

    /// SDK decimal strings retain their precision without passing through `Double`
    public static func parseAmount<Backing: DecimalBackingType>(_ value: String?, in type: Backing) -> DecimalAmount<Backing> {
        var result = DecimalAmount(0, type)
        let isNegative = value?.hasPrefix("-") == true
        guard let unsigned = value.map({ isNegative ? String($0.dropFirst()) : $0 }),
              unsigned.contains(where: \.isNumber), unsigned.allSatisfy({ ("0"..."9").contains($0) || $0 == "." }),
              unsigned.filter({ $0 == "." }).count <= 1 else {
            result.optionalAmount = nil
            return result
        }
        let amount = normalizedAmountValue(unsigned, digits: result.decimals)
        result.optionalAmount = isNegative ? -amount : amount
        return result
    }

    public static func money(_ value: String?) -> String {
        formatAmount(value, in: MBaseCurrency.USD)
    }

    public static func roundedMoney(_ value: String?) -> String {
        formatAmount(value, in: MBaseCurrency.USD, isRounded: true)
    }

    public static func token(_ asset: ApiPerpsAsset) -> ApiToken {
        var token = ApiToken(tokenId: "perps/" + asset.id, name: asset.displayName ?? asset.symbol, symbol: asset.symbol, decimals: asset.szDecimals,
                 chain: .hyperliquid, image: asset.image, priceUsd: Double(asset.context.markPx),
                 percentChange24h: asset.context.percentChange24h)
        token.label = asset.label
        token.keywords = asset.keywords
        return token
    }

    public static func formatAmount<Backing: DecimalBackingType>(
        _ value: String?, in type: Backing, format: DecimalAmountFormatStyle<Backing> = .init(preset: .defaultAdaptive),
        isRounded: Bool = false
    ) -> String {
        let amount = parseAmount(value, in: type)
        guard amount.optionalAmount != nil else { return "—" }
        return format.format(isRounded ? rounded(amount) : amount)
    }

    private static func rounded<Backing: DecimalBackingType>(_ amount: DecimalAmount<Backing>) -> DecimalAmount<Backing> {
        guard hasWholeUnits(amount) else { return amount }
        var result = amount
        result.amount = amount.amount.rounded(digitsToRound: amount.decimals, roundHalfUp: true)
        return result
    }

    private static func hasWholeUnits<Backing: DecimalBackingType>(_ amount: DecimalAmount<Backing>) -> Bool {
        guard let value = amount.optionalAmount else { return false }
        return value.magnitude >= BigUInt(10).power(amount.decimals)
    }

    public static func tokenEstimate(_ value: String?, symbol: String) -> String {
        var amount = displayAmount(value, symbol: symbol)
        guard let units = amount.optionalAmount else { return "—" }
        let extraDigits = units.magnitude.description.count - 5
        if extraDigits > 0 {
            amount.amount = units.rounded(digitsToRound: extraDigits, roundHalfUp: true)
        }
        return DecimalAmountFormatStyle<AnyDecimalBackingType>().format(amount)
    }

    /// An amount of the market's coin, such as a position's size, with the digits the wallet shows a token of its
    /// price with (`AssetPrecision`), as Android and Classic show it: four significant ones for a coin of $1,000 and
    /// more, such as BTC, two for one of a dollar, none for a cheap one in whole coins. Without the price, every digit
    /// of the venue's size.
    public static func positionQuantity(_ value: String?, symbol: String, priceUsd: Double?) -> String {
        let amount = displayAmount(value, symbol: symbol)
        guard let units = amount.optionalAmount else { return "—" }
        guard let priceUsd, priceUsd > 0 else { return DecimalAmountFormatStyle<AnyDecimalBackingType>().format(amount) }
        let precision = AssetPrecision.amountPrecision(precision: nil, priceUsd: priceUsd)
        let places = AssetPrecision.amountDecimals(for: units, tokenDecimals: amount.decimals, precision: precision)
        return DecimalAmountFormatStyle<AnyDecimalBackingType>(maxDecimals: places).format(amount)
    }

    /// The venue identifies position sizes and fill fees by symbol
    public static func quantity(_ value: String?, symbol: String, preset: AdaptivePreset<AnyDecimalBackingType> = .defaultAdaptive,
                                isRounded: Bool = false) -> String {
        guard let value else { return "—" }
        let type = AnyDecimalBackingType(decimals: fractionDigits(value), displaySymbol: symbol, forceCurrencyToRight: true)
        return formatAmount(value, in: type, format: .init(preset: preset), isRounded: isRounded)
    }

    /// The slippages a review offers, as fractions of the price. The SDK signs nothing past 5%.
    public static let slippageOptions: [Double] = [0.005, 0.01, 0.02, 0.05]

    /// A slippage a review offers, a fraction of the price, as "0.5%"
    public static func slippage(_ fraction: Double) -> String {
        let percent = (Decimal(string: String(fraction)) ?? 0) * 100
        return NSDecimalNumber(decimal: percent).stringValue + "%"
    }

    /// How far a trade went from its reviewed price, as "−0.12%", where a minus is a worse price for the user
    public static func fillSlippage(_ fraction: String) -> String {
        guard var percent = Decimal(string: fraction).map({ $0 * 100 }) else { return "—" }
        var rounded = Decimal()
        NSDecimalRound(&rounded, &percent, 2, .plain)
        let sign = rounded > 0 ? "+" : rounded < 0 ? "−" : ""
        return sign + NSDecimalNumber(decimal: abs(rounded)).stringValue + "%"
    }

    public static func profitLoss(_ amount: String?, returnOnEquity: String? = nil, isPositionRow: Bool = false,
                                  isRounded: Bool = false) -> PerpsValue {
        let percentage = returnOnEquity.flatMap(Double.init).map { formatPercent($0, showPlus: false, showMinus: false) }
        return makeProfitLoss(amount, percentage: percentage, isPositionRow: isPositionRow) {
            isRounded ? roundedMoney($0) : money($0)
        }
    }

    /// A dollar result from the SDK in the base currency, as Futures shows it, rounded to its cents if `isRounded`, with
    /// the return to two fraction digits
    public static func baseCurrencyProfitLoss(_ amount: String?, returnOnEquity: String? = nil, isPositionRow: Bool = false,
                                              isRounded: Bool = false) -> PerpsValue {
        makeProfitLoss(amount, percentage: returnPercent(returnOnEquity), isPositionRow: isPositionRow) {
            isRounded ? positionMoney($0) : baseCurrencyText($0)
        }
    }

    private static func makeProfitLoss(_ amount: String?, percentage: String?, isPositionRow: Bool,
                                       format: (String) -> String) -> PerpsValue {
        guard let amount, let decimal = Decimal(string: amount) else { return .init("—") }
        return makeProfitLoss(format(amount), sign: decimal, percentage: percentage, isPositionRow: isPositionRow)
    }

    private static func makeProfitLoss(_ formatted: String, sign: Decimal, percentage: String?, isPositionRow: Bool) -> PerpsValue {
        var text = formatted
        if sign > 0 { text = "+" + (isPositionRow ? signSpace : "") + text }
        if let percentage {
            text += (isPositionRow ? " • " : " · ") + percentage
        }
        return .init(text, tone: .init(signOf: sign))
    }

    /// The token an open pays with, whose equivalent follows a minimum amount where it isn't USDC
    public struct Payment: Sendable {
        public var symbol: String
        public var priceUsd: Double

        public init(symbol: String, priceUsd: Double) {
            self.symbol = symbol
            self.priceUsd = priceUsd
        }
    }

    public static func feeTokenId(_ error: Error) -> String? {
        guard let error = error as? SdkError, case .javaScriptException(let exception) = error,
              let data = exception.data else { return nil }
        return try? JSONDecoder().decode(PerpsInputErrorPayload.self, fromString: data).additionalData.feeTokenId
    }

    public static func error(_ error: Error, payment: Payment? = nil) -> String {
        if let error = error as? PerpsError { return error.localizedDescription }
        if let error = error as? SdkError {
            if case .javaScriptException(let exception) = error,
               exception.name == "NetworkError" || exception.name == "TimeoutError" {
                return lang("Please make sure your internet connection is working and try again.")
            }
            if case .javaScriptException(let exception) = error, let data = exception.data,
               let details = try? JSONDecoder().decode(PerpsInputErrorPayload.self, fromString: data).additionalData,
               let message = formatInputError(exception.message, details: details, payment: payment) {
                return message
            }
            return errorMessage(error.backendMessage)
        }
        return errorMessage(String(describing: error))
    }

    /// The smallest margin, in dollars, that an SDK error asks an order to come to, for a field that tells it in coins
    public static func minimumAmount(_ error: Error) -> Decimal? {
        guard case .javaScriptException(let exception)? = error as? SdkError, exception.message == "PerpsAmountTooSmall",
              let data = exception.data,
              let details = try? JSONDecoder().decode(PerpsInputErrorPayload.self, fromString: data).additionalData else { return nil }
        return minimumDollars(details)
    }

    /// The minimum in cents that typing passes: rounded up, and a cent above an exclusive minimum
    private static func minimumDollars(_ details: PerpsInputErrorPayload.Details) -> Decimal? {
        guard var minimum = parseInputAmount(details.minimumAmount) else { return nil }
        var rounded = Decimal()
        NSDecimalRound(&rounded, &minimum, 2, details.isMinimumExclusive == true ? .down : .up)
        if details.isMinimumExclusive == true { rounded += Decimal(string: "0.01")! }
        return rounded
    }

    /// A minimum as the order field shows it, followed by what its dollars come to in the token an open pays with,
    /// rounded up to about four significant digits, as Classic does
    public static func minimumValue(_ amount: String, dollars: Decimal, payment: Payment?) -> String {
        guard let payment, payment.symbol != "USDC", payment.priceUsd > 0, dollars > 0 else {
            return L10n.perpsMinimumValue(amount: amount)
        }
        var inToken = dollars / Decimal(payment.priceUsd)
        let scale = max(2, 3 - Int(floor(log10(NSDecimalNumber(decimal: inToken).doubleValue))))
        var roundedInToken = Decimal()
        NSDecimalRound(&roundedInToken, &inToken, scale, .up)
        return L10n.perpsMinimumValue(amount: "\(amount) (\(formatInputAmount(roundedInToken)) \(payment.symbol))")
    }

    private static func formatInputError(_ code: String, details: PerpsInputErrorPayload.Details, payment: Payment?) -> String? {
        if code == "PerpsAmountTooSmall" {
            if let minimum = minimumDollars(details) {
                // In the currency the order field takes
                return minimumValue(inputAmountText(dollars: minimum), dollars: minimum, payment: payment)
            }
            if let reduction = parseInputAmount(details.minimumReduction) {
                return L10n.perpsMinimumReduction(amount: formatInputAmount(reduction))
            }
        }
        if code == "PerpsInsufficientDeposit", let symbol = details.symbol, !symbol.isEmpty {
            return depositShortfall(required: details.requiredBalance, available: details.availableBalance, symbol: symbol)
        }
        if code == "PerpsRouteUnavailable", let symbol = details.symbol, !symbol.isEmpty {
            return L10n.perpsPaymentTokenUnavailable(token: [symbol, details.network].compactMap(\.self).joined(separator: " "))
        }
        if code == "PerpsInsufficientBalance", let available = parseInputAmount(details.availableBalance) {
            if let required = parseInputAmount(details.requiredBalance) {
                return L10n.perpsRequiredBalance(required_: formatInputAmount(required), available: formatInputAmount(available))
            }
            return L10n.perpsAvailableBalance(available: formatInputAmount(available))
        }
        return nil
    }

    public static func depositShortfall(required: String?, available: String?, symbol: String) -> String? {
        guard let available = formatTokenBalance(available) else { return nil }
        if let required = formatTokenBalance(required) {
            return L10n.perpsRequiredDeposit(required_: required, symbol: symbol, available: available)
        }
        return L10n.perpsAvailableDeposit(available: available, symbol: symbol)
    }

    private static func parseInputAmount(_ value: String?) -> Decimal? {
        guard let value, !value.isEmpty, value.contains(where: \.isNumber),
              value.allSatisfy({ ("0"..."9").contains($0) || $0 == "." }), value.filter({ $0 == "." }).count <= 1,
              let amount = Decimal(string: value, locale: Locale(identifier: "en_US_POSIX")), !amount.isNaN else { return nil }
        return amount
    }

    private static func formatInputAmount(_ amount: Decimal) -> String {
        formatAmount(NSDecimalNumber(decimal: amount).stringValue, in: usdc, format: .init(showSymbol: false))
    }

    /// The SDK tells a token's balance in the token's decimals, which can tell apart amounts that USDC's six would not
    private static func formatTokenBalance(_ value: String?) -> String? {
        guard let value, parseInputAmount(value) != nil else { return nil }
        let type = AnyDecimalBackingType(decimals: fractionDigits(value), displaySymbol: nil, forceCurrencyToRight: true)
        return formatAmount(value, in: type, format: .init(showSymbol: false))
    }

    private static func fractionDigits(_ value: String) -> Int {
        value.firstIndex(of: ".").map { value.distance(from: value.index(after: $0), to: value.endIndex) } ?? 0
    }

    public static func errorMessage(_ code: String?) -> String {
        let description = code ?? ""
        if description == "PerpsBookUnavailable" { return lang("PerpsDataOutdated") }
        if description == "Insufficient liquidity" { return lang("Insufficient liquidity") }
        if description.contains("PerpsOrderTooSmall") {
            return L10n.perpsOrderTooSmall(amount: minimumOrderValueText)
        }

        let keys = ["PerpsIncompleteData", "PerpsReviewChanged", "PerpsNetworkFeeChanged", "PerpsWithdrawalPending", "PerpsQuoteExpired", "PerpsInsufficientUsdc", "PerpsInsufficientDeposit", "PerpsInsufficientBalance", "PerpsMarketNeedsUnifiedAccount", "PerpsInsufficientGas", "PerpsAmountTooSmall", "PerpsUnchanged",
                    "PerpsOrderTooSmall", "PerpsOrderNotFilled", "PerpsOrderNotPlaced", "PerpsOrderNotSigned", "PerpsInsufficientMargin", "PerpsOrderRejected",
                    "PerpsPositionChanged", "PerpsPositionExists", "PerpsOperationPending", "PerpsUnsupportedAccount",
                    "PerpsInvalidLeverage", "PerpsInvalidAmount", "PerpsOrderSizeRounding", "PerpsChangeLeverageSeparately", "PerpsTradingUnavailable",
                    "PerpsNothingToWithdraw", "PerpsWithdrawalRejected", "PerpsRouteUnavailable",
                    "PerpsRegionCloseOnly", "PerpsRegionRestricted"]
        if let key = keys.first(where: { description.contains($0) }) { return lang(key) }
        // Hyperliquid refused the signed order, which is not an outage of the futures API
        if description.contains("[HL_EXCHANGE_ERROR]") { return lang("PerpsOrderRejected") }
        if let error = ApiAnyDisplayError.from(description) { return error.toLocalized }
        let fetchMessage = description.components(separatedBy: " | ").last ?? description
        let isRetriedRequest = description.contains(" | attempts=") && !description.contains(" | status=")
        if NETWORK_ERROR_MESSAGES.contains(description) || (isRetriedRequest && NETWORK_ERROR_MESSAGES.contains(fetchMessage)) {
            return lang("Please make sure your internet connection is working and try again.")
        }
        return lang("PerpsUnavailable")
    }

    /// The hint of Invested, with its example in units of the base currency: 100 put in at 5x make a position of 500
    public static var investedHint: String {
        let format = DecimalAmountFormatStyle<MBaseCurrency>(maxDecimals: 0)
        return L10n.perpsInvestedHint(
            amount: format.format(parseAmount("100", in: currency)),
            size: format.format(parseAmount("500", in: currency))
        )
    }

    /// The least order value in the base currency, rounded up at the precision of the order field
    private static var minimumOrderValueText: String {
        inputAmountText(dollars: MIN_ORDER_VALUE)
    }

    /// A least amount in dollars as the order field takes it in the base currency, rounded up at the field's precision, so
    /// that typing the shown amount passes it
    public static func inputAmountText(dollars: Decimal) -> String {
        fieldAmountText(rounded(dollars * decimalRate(currency), scale: inputDecimals, mode: .up))
    }

    /// What must stay as margin and what can go. The field takes whole cents, so the minimum is rounded up to pass once
    /// typed. What can go is what it leaves of `current`, the margin as the field shows it, so taking it off passes too.
    public static func marginLimits(minimum: Decimal, current: String) -> String {
        let minimum = rounded(rounded(minimum, scale: 2, mode: .up) * decimalRate(currency), scale: inputDecimals, mode: .up)
        let text = L10n.perpsMarginMinimum(amount: fieldAmountText(minimum))
        guard let current = decimal(current), current > minimum else { return text }
        return text + " " + L10n.perpsMarginRemovable(amount: fieldAmountText(current - minimum))
    }

    private static func rounded(_ value: Decimal, scale: Int, mode: NSDecimalNumber.RoundingMode) -> Decimal {
        var value = value
        var rounded = Decimal()
        NSDecimalRound(&rounded, &value, scale, mode)
        return rounded
    }

    /// The text of the order field with the sign of the base currency
    public static func fieldMoney(_ text: String) -> String {
        decimal(text).map(fieldAmountText) ?? "—"
    }

    /// An amount already in the base currency, as the order field takes it
    private static func fieldAmountText(_ value: Decimal) -> String {
        let amount = parseAmount(NSDecimalNumber(decimal: value).stringValue, in: currency)
        return DecimalAmountFormatStyle<MBaseCurrency>(maxDecimals: inputDecimals).format(amount)
    }
}

private struct PerpsInputErrorPayload: Decodable {
    struct Details: Decodable {
        let minimumAmount: String?
        let isMinimumExclusive: Bool?
        let minimumReduction: String?
        let requiredBalance: String?
        let availableBalance: String?
        let symbol: String?
        let network: String?
        let feeTokenId: String?
    }
    let additionalData: Details
}
