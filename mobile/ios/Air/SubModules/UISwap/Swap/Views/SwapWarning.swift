import SwiftUI
import UIComponents
import WalletContext
import WalletCore

struct SwapWarning: View {
    
    var displayImpactWarning: SwapRateWarning?
    
    var body: some View {
        if let warning = displayImpactWarning {
            WarningView(
                header: Self.title(warning),
                text: Self.message(warning)
            )
            .contentTransition(.numericText())
        }
    }

    static func title(_ warning: SwapRateWarning) -> String {
        let value = "\(warning.gap.formatted(.number.precision(.fractionLength(0..<1)).locale(.forNumberFormatters)))%"
        return warning.isAboveMarket
            ? L10n.theExchangeRateIsAboveMarketValue(value: value)
            : L10n.theExchangeRateIsBelowMarketValue(value: value)
    }

    static func message(_ warning: SwapRateWarning) -> String {
        warning.isAboveMarket
            ? lang("The price of one of the tokens may be wrong. Make sure that both tokens are genuine.")
            : lang("We do not recommend to perform an exchange, try to specify a lower amount.")
    }
}
