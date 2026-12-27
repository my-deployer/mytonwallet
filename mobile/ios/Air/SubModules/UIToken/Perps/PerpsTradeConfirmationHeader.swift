import ProtectedAction
import SwiftUI
import UIComponents
import WalletContext
import WalletCore

/// The reviewed quote shown above ProtectedAction's authentication.
public struct PerpsTradeConfirmationHeader: ConfirmationContent {
    public let data: PerpsOrderReviewDisplayData

    public init(data: PerpsOrderReviewDisplayData) { self.data = data }

    public var body: some View {
        VStack(spacing: 12) {
            PerpsPositionSummaryView(token: data.token, direction: data.direction, leverage: data.leverage,
                                     margin: data.margin, amountText: data.marginPayment, previousMargin: data.mode.previous?.margin,
                                     showsPlus: data.mode.operation == .close, isLeast: data.isLeastMargin, amountTone: data.summaryTone,
                                     accessibilityPrefix: "futures_authentication")
            Text(data.mode.title)
                .font17h22()
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 24)
        .padding(.vertical, 40)
        .frame(maxWidth: .infinity, minHeight: 238)
    }

    public var compactRepresentation: some View {
        HStack(spacing: 12) {
            TokenHeroView(token: data.token, size: 48, shouldShowChain: false)
            VStack(alignment: .leading, spacing: 4) {
                Text(data.mode.title).textStyle(.bodyStrong)
                Text(amountDescription)
                    .textStyle(.body, content: data.margin.optionalAmount == nil ? .default : .technical)
                    .foregroundStyle(data.summaryTone.color)
            }
            Spacer(minLength: 0)
        }
    }

    public var toastRepresentation: some View {
        SuccessToastSummary(Text(verbatim: amountDescription)) {
            SuccessToastAssets([.token(data.token)])
        }
    }

    private var amountDescription: String {
        if let payment = data.marginPayment { return payment }
        guard data.margin.optionalAmount != nil else { return lang("Unavailable") }
        let amount = (data.isLeastMargin ? "≥ " : "") + data.margin.formatted(.defaultAdaptive, showPlus: data.mode.operation == .close)
        guard let previous = data.mode.previous?.margin, previous.optionalAmount != nil else { return amount }
        let previousAmount = previous.formatted(.defaultAdaptive)
        return previousAmount == amount ? amount : previousAmount + " → " + amount
    }
}
