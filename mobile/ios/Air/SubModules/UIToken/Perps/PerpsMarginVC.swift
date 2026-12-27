import Foundation
import WalletContext
import WalletCore

extension PerpsOrderDisplayData {
    @MainActor mutating func applyMarginPreview(_ quote: ApiPerpsQuote?) {
        guard let quote, let margin = quote.marginTopUp else { return }
        guard quote.funding == .balance else {
            if let error = margin.error { status = .unavailable(PerpsFormatting.errorMessage(error)) }
            return
        }
        paymentAmount = PerpsFormatting.payment(quote.paymentAmount, symbol: "")
        guard quote.kind == "marginRemoval" else {
            let balance = lang("PerpsBalance") + ": " + PerpsFormatting.payment(margin.maxMarginAmount, symbol: "USDC").leftToRightIsolated
            if let error = margin.error {
                status = .unavailable(PerpsFormatting.errorMessage(error) + " " + balance)
            } else {
                marginNotice = balance
            }
            return
        }
        guard margin.removalRestricted != true, margin.error != "PerpsMarketUnavailable" else {
            status = .unavailable(lang("PerpsMarginRemovalUnavailable"))
            return
        }
        guard let minimum = margin.minimumCollateral.flatMap({ Decimal(string: $0) }),
              margin.maxRemovableMargin != nil, let current = editingPosition?.currentInput else {
            status = .unavailable(lang("PerpsIncompleteData"))
            return
        }
        let limits = PerpsFormatting.marginLimits(minimum: minimum, current: currencyField(dollars: current).text)
        if margin.error == "PerpsInsufficientMargin" {
            // The quote still tells what the amount would return, which the position cannot give
            status = .unavailable(limits)
            isAmountRejected = true
            paymentAmount = nil
            paymentToken = input.funding == .balance ? PerpsSDKAdapter.hyperliquidUsdc : PerpsSDKAdapter.usdc
            editingPosition?.change = nil
            editingPosition?.liquidationPrice = nil
        } else if let error = margin.error {
            status = .unavailable(PerpsFormatting.errorMessage(error))
        } else {
            marginNotice = limits + "\n" + lang("PerpsMarginRemovalWarning")
        }
    }
}

extension PerpsSDKAdapter {
    /// A target must stay on the same side of the original collateral through preview and review.
    public static func matchesMarginEdit(_ quote: ApiPerpsQuote, draft: ApiPerpsDraft, accountId: String,
                                         position: ApiPerpsAccountPosition) -> Bool {
        guard quote.isMarginChange, let margin = quote.marginTopUp,
              quote.accountId == accountId, quote.assetId == draft.assetId, quote.side == position.side,
              quote.leverage == position.raw.leverage.value, quote.previousSize == position.size,
              quote.size == position.size, quote.entryPrice == position.raw.entryPx,
              let initial = Decimal(string: position.collateral), let target = Decimal(string: draft.amount),
              initial == quote.previousCollateral.flatMap({ Decimal(string: $0) }),
              target == Decimal(string: quote.collateral), target > 0, target != initial,
              let transfer = Decimal(string: margin.amount ?? quote.paymentAmount) else { return false }
        if target < initial || draft.funding == .balance {
            guard quote.funding == .balance else { return false }
        } else if let origin = draft.depositFrom {
            guard quote.funding?.isSwap == true, quote.swapDeposit?.tokenId == origin.tokenId else { return false }
        } else {
            guard draft.funding == .bridge, quote.funding == nil else { return false }
        }
        return quote.kind == (target > initial ? "marginTopUp" : "marginRemoval") && transfer == abs(target - initial)
    }
}
