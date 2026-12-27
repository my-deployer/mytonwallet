import SwiftUI
import UIComponents
import WalletContext
import WalletCore

/// The position's hero, its amount with the profit or loss, and its details under it. The screen shows them apart, with
/// the banners of the position's operations between them.
struct PerpsPositionView: View {
    enum Part { case hero, details }

    let data: PerpsPositionDisplayData
    let part: Part

    var body: some View {
        Group {
            switch part {
            case .hero: hero
            case .details: details
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var equityText: String {
        data.equity.optionalAmount != nil ? PerpsFormatting.positionValueFormat.format(data.equity) : "—"
    }

    private var hero: some View {
        VStack(spacing: 16) {
            TokenHeroView(token: data.market.token, size: 60, shouldShowChain: false)
                .accessibilityHidden(true)
            VStack(spacing: 8) {
                Group {
                    if data.equity.optionalAmount != nil {
                        AmountText(amount: data.equity, format: PerpsFormatting.positionValueFormat,
                                   integerFont: .compactRounded(ofSize: 36, weight: .bold),
                                   fractionFont: .compactRounded(ofSize: 28, weight: .bold),
                                   symbolFont: .compactRounded(ofSize: 32, weight: .bold),
                                   integerColor: .label, fractionColor: .air.secondaryLabel, symbolColor: .air.secondaryLabel)
                    } else {
                        Text("—").textStyle(.largeTitle, content: .technical)
                    }
                }
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                // Rolls as the balance on Home does, as in another base currency
                .contentTransition(.numericText())
                .animation(NumericTransitionLabel.isEnabled ? .default : nil, value: equityText)
                .accessibilityLabel(lang("Equity"))
                .accessibilityValue(data.equity.optionalAmount != nil ? PerpsFormatting.positionValueFormat.format(data.equity) : lang("Unavailable"))
                .accessibilityIdentifier("futures_position_equity")
                // Hidden as the balance on a token's page, with the same mask, which hides the spoken value too
                .heroSensitiveData(maskSize: CGSize(width: 144, height: 36))
                HStack(spacing: 3) {
                    if data.profitLoss.tone != .neutral {
                        // At the height of the digits, as the arrow of a change on Classic
                        Image(systemName: data.profitLoss.tone == .positive ? "arrow.up" : "arrow.down")
                            .imageScale(.small)
                            .fontWeight(.semibold)
                            .accessibilityHidden(true)
                    }
                    Text(verbatim: data.profitLoss.text)
                }
                .textStyle(.body, content: .technical)
                // No change reads gray, as on the Futures total
                .foregroundStyle(data.profitLoss.tone == .neutral ? Color.air.secondaryLabel : data.profitLoss.tone.color)
                .contentTransition(.numericText())
                .animation(NumericTransitionLabel.isEnabled ? .default : nil, value: data.profitLoss.text)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(lang("Profit and Loss"))
                // The arrow is hidden from VoiceOver, so the value carries the sign
                .accessibilityValue((data.profitLoss.tone == .positive ? "+" : data.profitLoss.tone == .negative ? "−" : "")
                                    + data.profitLoss.text)
                .accessibilityIdentifier("futures_position_profit_loss")
                // A neutral mask, so its color can't tell a profit from a loss, as on Android and Classic
                .heroSensitiveData(color: .air.secondaryLabel, maskSize: CGSize(width: 140, height: 22))
            }
            .mask { LoadingShineMask(isActive: data.market.isStale) }
        }
    }

    private var details: some View {
        VStack(spacing: 16) {
            if data.isNearLiquidation {
                TradeNoticeView(title: lang("Liquidation Risk"),
                                message: L10n.perpsNearLiquidation(asset: data.market.token.symbol, price: data.liquidationPrice ?? "—"),
                                isWarning: true)
                    .accessibilityIdentifier("futures_position_liquidation_notice")
            }
            metrics
        }
    }

    private var metrics: some View {
        InsetSection(dividersTrailingInset: 16, horizontalPadding: 0) {
            AssetInfoMetricRow(title: lang("Invested"), info: PerpsFormatting.investedHint, value: data.invested, isStale: data.market.isStale,
                               isSensitive: true)
            AssetInfoMetricRow(title: lang("Position Size"), info: lang("$perps_position_size_details_hint"), value: data.positionSize,
                               isStale: data.market.isStale, isSensitive: true)
            AssetInfoMetricRow(title: lang("Entry Price"), info: lang("$perps_entry_price_hint"), value: data.entryPrice, isStale: data.market.isStale)
            AssetInfoMetricRow(title: lang("Current Price"), info: lang("$perps_current_price_hint"), value: data.currentPrice,
                               isStale: data.market.isStale || data.isCurrentPriceStale)
            AssetInfoMetricRow(title: lang("Liquidation Price"), info: lang("$perps_liquidation_price_hint"), value: data.liquidationPrice ?? "—", isStale: data.market.isStale)
            AssetInfoMetricRow(title: lang("Funding Payments"), info: lang("$perps_funding_payments_hint"),
                               value: data.fundingPayments.text, valueColor: data.fundingPayments.tone.color, isStale: data.market.isStale,
                               isSensitive: true)
        }
    }
}
