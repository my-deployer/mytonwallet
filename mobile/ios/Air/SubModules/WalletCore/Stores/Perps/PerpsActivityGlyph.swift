/// The glyph in the icon of a Futures action, by the name of its image
public enum PerpsActivityGlyph: String, Sendable {
    case open = "PerpsActivityOpen"
    case increase = "PerpsActivityIncrease"
    case reduce = "PerpsActivityReduce"
    case close = "PerpsActivityClose"
    /// A full or a partial liquidation
    case liquidation = "PerpsActivityLiquidation"
    case leverage = "PerpsActivityLeverage"
    /// Money out of Futures comes down, with the image drawn for money going into them
    case withdrawal = "PerpsActivityDeposit"
    /// Money into Futures goes up, with the image drawn for money coming out of them
    case deposit = "PerpsActivityWithdrawal"

    /// A trade of a position, whose chart falls for a short one
    public var isTrade: Bool {
        switch self {
        case .open, .increase, .reduce, .close: true
        case .liquidation, .leverage, .withdrawal, .deposit: false
        }
    }

    public init(event: ApiPerpsFillEvent, isPartialLiquidation: Bool = false) {
        self = switch event {
        case .opened: .open
        case .increased: .increase
        case .reduced: isPartialLiquidation ? .liquidation : .reduce
        case .closed: .close
        case .liquidated: .liquidation
        }
    }
}
