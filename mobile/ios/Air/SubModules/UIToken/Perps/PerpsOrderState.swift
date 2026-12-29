import Foundation
import Perception
import UIComponents
import WalletCore
import WalletContext

/// Owns local editing and response ordering. The caller owns order and quote semantics.
@Perceptible @MainActor
final class PerpsOrderState {
    private(set) var data: PerpsOrderDisplayData
    private(set) var latestRequestID: UUID?
    private var latestRequestAction: PerpsOrderRequest.Action?
    /// The user picked what pays, or a retried order did, which no default then replaces
    @PerceptionIgnored private var hasChosenFunding = false
    private var swapAssets = TokenStore.swapAssets
    private var estimateRefreshActive = false
    private var estimateRefreshGeneration = UUID()
    @PerceptionIgnored private let onRequest: (PerpsOrderRequest) -> Void
    /// The quote asked for as coins take another margin at the price of the one before it
    @PerceptionIgnored private var coinRequestID: UUID?
    /// What was typed before the unit was switched, and the field it became, so switching back brings back what was typed
    @PerceptionIgnored private var unitToggle: (typed: TypedAmount, converted: TradeAmountInput)?

    init(data: PerpsOrderDisplayData, onRequest: @escaping (PerpsOrderRequest) -> Void) {
        self.data = data
        self.onRequest = onRequest
    }

    /// Each quote of this order asks a route provider for one of its few quotes a minute
    var paysThroughRoute: Bool {
        guard isDepositRouted, !data.input.isMargin else { return false }
        guard let position = data.editingPosition else { return true }
        guard let current = decimal(position.currentCollateral), let target = decimal(data.input.amount.text) else { return false }
        return target > current
    }

    private var isDepositRouted: Bool {
        guard let deposit = data.input.deposit else { return false }
        return deposit.isRoute || deposit.tokenId == data.routedTokenId
    }

    var canReview: Bool {
        guard data.status == .ready, data.input.hasAmount, !data.isFeeInsufficient, data.fundingRequirement == nil else { return false }
        return data.editingPosition.map { $0.change != nil } ?? true
    }

    var showsOnlyFractions: Bool {
        data.editingPosition == nil && !data.input.hasAmount && data.fundingRequirement == nil
            && (data.status == .idle || data.status == .loading)
    }

    var isLoadingQuote: Bool {
        guard data.status == .loading, data.fundingRequirement == nil, !showsOnlyFractions else { return false }
        if data.input.intent == .current {
            return latestRequestAction != nil && latestRequestAction != .refreshFunding
        }
        return true
    }

    var hasPositionChanges: Bool {
        guard let position = data.editingPosition else { return false }
        return data.input.amount != position.currentInput
    }

    /// The dollars that a larger amount of an edit adds, and the source that pays for them. `nil` for an unchanged and a
    /// smaller amount, and while a review loads, which keeps its source.
    var increase: (dollars: Double, sourceTokenId: String)? {
        guard hasPositionChanges, !(latestRequestAction == .review && data.status == .loading),
              let position = data.editingPosition, let current = decimal(position.currentCollateral),
              let target = decimal(data.input.amount.text), target > current else { return nil }
        let source = data.input.funding == .balance ? PerpsSDKAdapter.hyperliquidUsdc
            : data.input.deposit.flatMap(PerpsSDKAdapter.walletToken) ?? PerpsSDKAdapter.usdc
        return (NSDecimalNumber(decimal: target - current).doubleValue, source.tokenId)
    }

    /// An unchanged edit has nothing to review, so what it loads, as on a switch of its tabs, leaves the form as it is
    var showsLoading: Bool {
        data.status == .loading && (data.editingPosition == nil || hasPositionChanges)
    }

    var canSelectLeverage: Bool {
        data.editingPosition == nil && data.fundingRequirement == nil
    }

    var unavailableMessage: String? {
        switch data.status {
        case .insufficientLiquidity: lang("Insufficient liquidity")
        case .bookUnavailable: lang("PerpsDataOutdated")
        case .orderSizeRounding: lang("PerpsOrderSizeRounding")
        case .unavailable(let message, _): message
        default: nil
        }
    }

    var canRetryFunding: Bool {
        guard case .unavailable = data.status, !data.isAmountRejected else { return false }
        return latestRequestAction == .refreshFunding
    }

    // A notice can stay visible while the SDK checks a new payment source or shortfall
    var canUseFundingAction: Bool {
        guard let requirement = data.fundingRequirement, data.status == .loading else { return true }
        return requirement.action != .receiveUsdc && requirement.buyUsdc == nil
    }

    func updateFeeBalance(_ balance: BigInt) {
        data.updateFeeBalance(balance)
    }

    var feeBuyToken: ApiToken? {
        guard data.isFeeInsufficient, let fee = data.paymentFee, data.account?.supportsSwap == true,
              fee.tokenId != depositBuyToken?.tokenId else { return nil }
        return swapAssets?.first { $0.tokenId == fee.tokenId }
    }

    var depositBuyToken: ApiToken? {
        guard case .unavailable(_, true) = data.status, data.account?.supportsSwap == true else { return nil }
        return swapAssets?.first { $0.tokenId == (data.feeTokenId ?? data.paymentToken.tokenId) }
    }

    func updateSwapAssets() {
        swapAssets = TokenStore.swapAssets
    }

    var fractionPresets: [Int] {
        data.editingPosition == nil ? [25, 50, 100] : [-25, -5, 5, 25]
    }

    struct EstimateRefreshRequest: Equatable, Sendable {
        var generation: UUID
        var requestID: UUID?
        var amount: String
        var leverage: Int
        var intent: PerpsOrderInput.Intent
        var funding: ApiPerpsFundingSource
        var deposit: ApiPerpsDepositAsset?
        var positionID: String?
        var isMargin: Bool

        var input: PerpsOrderInput {
            var value = PerpsOrderInput(amount: amount, leverage: leverage, intent: intent, funding: funding, deposit: deposit)
            value.isMargin = isMargin
            return value
        }
    }

    var estimateRefreshRequest: EstimateRefreshRequest? {
        // A price refresh can still see the stale balance that Review just rejected.
        if latestRequestAction == .review && data.isFeeInsufficient { return nil }
        if data.input.isMargin && (data.input.intent == .current || !hasPositionChanges) { return nil }
        guard estimateRefreshActive, data.input.hasAmount, data.fundingRequirement == nil,
              data.status == .ready || data.status == .idle || data.status.needsBook
                || (data.input.isMargin && data.status != .loading && latestRequestAction != .review) else { return nil }
        return .init(generation: estimateRefreshGeneration, requestID: latestRequestID, amount: data.input.amount.text,
                     leverage: data.input.leverage, intent: data.input.intent, funding: data.input.funding,
                     deposit: data.input.deposit, positionID: data.editingPosition?.id, isMargin: data.input.isMargin)
    }

    func setEstimateRefreshActive(_ active: Bool) {
        guard estimateRefreshActive != active else { return }
        estimateRefreshActive = active
        estimateRefreshGeneration = UUID()
    }

    @discardableResult
    func applyEstimateRefresh(_ data: PerpsOrderDisplayData, for request: EstimateRefreshRequest) -> Bool {
        guard estimateRefreshRequest == request, data.editingPosition?.id == request.positionID else { return false }
        replace(with: data, keepingInput: true, keepsCoins: true)
        return true
    }

    @discardableResult
    func update(data: PerpsOrderDisplayData, for request: PerpsOrderRequest? = nil) -> Bool {
        guard latestRequestID == request?.id,
              data.editingPosition?.id == self.data.editingPosition?.id else { return false }
        // Keep the preview when Review detects a gas shortfall before the wallet balance updates.
        if request?.action == .review, let tokenId = data.feeTokenId, self.data.paymentFee?.tokenId == tokenId {
            self.data.status = .ready
            self.data.isFeeInsufficient = true
            self.data.showsPaymentFee = true
            return true
        }
        // The review goes on with the quote it asked for
        // and a route is not asked for again at each price it comes with
        let isRepeatedRoute = paysThroughRoute && request != nil && request?.id == coinRequestID
        replace(with: data, keepingInput: false, keepsCoins: request?.action != .review && !isRepeatedRoute)
        return true
    }

    /// The streamed mark price until the next estimate brings its own. The coins an amount in the base
    /// currency buys follow it. A coin amount keeps the margin of the last quote until the next one,
    /// which counts it again (`replace`), so a streamed price asks for no estimate. The current amount of an edit stays
    /// unchanged at any price, so its coins follow the price too.
    func showPrice(_ price: String, markPrice: Decimal?) {
        if data.price != price { data.price = price }
        let isCurrentAmount = data.editingPosition != nil && !hasPositionChanges
        guard !data.isCoinAmount || isCurrentAmount, let markPrice, markPrice > 0, data.markPrice != markPrice else { return }
        if data.editingPosition != nil { forgetCoins() }
        data.markPrice = markPrice
    }

    /// Coins typed at an earlier price no longer stand for an amount in dollars, neither in the field nor after a toggle
    /// back to them.
    private func forgetCoins() {
        if data.typedAmount?.isCoinAmount == true { data.typedAmount = nil }
        if unitToggle?.typed.isCoinAmount == true { unitToggle = nil }
    }

    /// The opening maximum stays known between quotes that do not report it. A quote at another price leaves the coins
    /// of a coin amount as shown, as on Android and Classic, and they take the margin that price asks for.
    private func replace(with data: PerpsOrderDisplayData, keepingInput: Bool, keepsCoins: Bool) {
        // A share or the current margin is an amount in dollars, which the coins follow
        let coins = self.data.isCoinAmount && self.data.input.intent == .amount && self.data.input.hasAmount
            ? self.data.fieldAmount : nil
        let coinMarginPrice = self.data.coinMarginPrice
        var updated = data
        if keepingInput { updated.input = self.data.input }
        updated.typedAmount = self.data.typedAmount
        updated.isCoinAmount = self.data.isCoinAmount
        if updated.input.deposit == nil { updated.availableCollateral = data.availableCollateral ?? self.data.availableCollateral }
        if updated.depositAssets.isEmpty { updated.depositAssets = self.data.depositAssets }
        self.data = updated
        if updated.editingPosition != nil, !updated.isCoinAmount || !hasPositionChanges, updated.coinMarginPrice != coinMarginPrice {
            forgetCoins()
        }
        guard keepsCoins, let coins, updated.status == .ready, updated.fundingRequirement == nil,
              let price = updated.coinMarginPrice, price != coinMarginPrice else { return }
        let amount = updated.input.amount
        keepCoinField(coins)
        // Cents that stay the same keep the quote
        if self.data.input.amount != amount {
            request(.amountChanged)
            coinRequestID = latestRequestID
        }
    }

    /// A new origin price changes the number of tokens the same spending budget buys.
    func setDepositCatalogue(_ assets: [ApiPerpsDepositAsset]) {
        guard data.depositAssets != assets else { return }
        data.depositAssets = assets
        // An increase names no price of its token unless it pays through a route
        if let selected = data.input.deposit, data.editingPosition == nil || selected.isRoute,
           let asset = assets.first(where: { $0.tokenId == selected.tokenId }), asset.priceUsd != selected.priceUsd {
            data.input.deposit = asset
            data.availableCollateral = nil
            request(.fundingChanged)
        }
    }

    func editAmount(_ field: TradeAmountInput) {
        if enter(field) { request(.amountChanged) }
    }

    /// `field` is the amount as typed in the base currency or in coins, which the order holds in dollars. Returns whether
    /// the order's amount changed.
    private func enter(_ field: TradeAmountInput) -> Bool {
        var input = data.isCoinAmount ? data.dollars(coinField: field)
            : TradeAmountInput(text: PerpsFormatting.dollars(inputText: field.text))
        // The current amount as the field shows it takes the exact one back
        if !data.isCoinAmount, let current = data.editingPosition?.currentInput, let typed = decimal(field.text) {
            if typed == decimal(data.currencyField(dollars: current).text) {
                input = current
            } else if data.input.isMargin, let amount = decimal(input.text) {
                input = TradeAmountInput(text: NSDecimalNumber(decimal: amount).stringValue)
            }
        }
        data.typedAmount = TypedAmount(field: field, dollars: input, isCoinAmount: data.isCoinAmount, currency: data.currency)
        guard data.input.amount != input else { return false }
        resetLeverageToCurrent()
        data.input.amount = input
        data.input.intent = input == data.editingPosition?.currentInput ? .current : .amount
        return true
    }

    func selectLeverage(_ value: Int) {
        guard canSelectLeverage, data.leverageRange.contains(value), value != data.input.leverage else { return }
        // A coin amount stays as shown and takes the margin it now needs, as on Android
        let coins = data.isCoinAmount && data.input.hasAmount ? data.fieldAmount : nil
        // Coins typed before take another margin now, so switching back to coins shows those the margin opens at this
        // leverage
        unitToggle = nil
        if !data.isCoinAmount, data.typedAmount?.isCoinAmount == true { data.typedAmount = nil }
        data.input.leverage = value
        if let coins { keepCoinField(coins) }
        request(.leverageChanged)
    }

    /// Both tabs set the money in the position, so they share the amount, its unit and what pays. A `target` retries a
    /// stopped change of the margin, whose funds are already on the Futures balance.
    func switchEditMode(toMargin: Bool, target: String? = nil) {
        guard data.allowsMargin, let position = data.editingPosition, data.input.isMargin != toMargin else { return }
        let shown = data.input.amount
        // A size takes whole cents
        let currentInput = toMargin ? TradeAmountInput(text: position.currentCollateral)
            : PerpsSDKAdapter.currentInput(position.currentCollateral)
        let amount = target.map { TradeAmountInput(text: $0) } ?? (shown == position.currentInput ? currentInput : shown)
        data.editingPosition?.currentInput = currentInput
        data.input.isMargin = toMargin
        // A margin change takes no route, so the form picks another source
        if toMargin, isDepositRouted {
            data.input.deposit = nil
            data.input.funding = .bridge
            hasChosenFunding = false
        }
        data.input.leverage = position.currentLeverage
        data.input.amount = amount
        data.input.intent = amount == currentInput ? .current : .amount
        if target != nil {
            hasChosenFunding = true
            data.input.funding = .balance
            data.input.deposit = nil
            data.typedAmount = nil
            data.isCoinAmount = false
            unitToggle = nil
        }
        // What was typed still stands for the amount
        if data.typedAmount?.dollars == shown { data.typedAmount?.dollars = amount }
        if unitToggle?.typed.dollars == shown { unitToggle?.typed.dollars = amount }
        data.fundingRequirement = nil
        data.paymentToken = data.input.deposit.flatMap(PerpsSDKAdapter.walletToken)
            ?? (data.input.funding == .balance ? PerpsSDKAdapter.hyperliquidUsdc : PerpsSDKAdapter.usdc)
        data.paymentAmount = nil
        data.isAmountRejected = false
        data.editingPosition?.change = nil
        if amount != currentInput {
            data.editingPosition?.liquidationPrice = nil
            data.positionSize = nil
        }
        clearFees()
        request(.refreshFunding)
    }

    private func clearFees() {
        data.fee = nil
        data.networkFee = nil
        data.paymentFee = nil
        data.feeTokenId = nil
        data.isFeeInsufficient = false
        data.showsPaymentFee = false
    }

    var canToggleUnit: Bool { data.coinMarginPrice != nil }

    /// Switches the field between the base currency and coins. The order keeps its amount, so nothing is cleared.
    func toggleUnit() {
        guard canToggleUnit else { return }
        let shown = data.fieldAmount
        let typed = data.currentTypedAmount
        // The field takes the zero coins the capsule shows, so the two always read the same, and the order its zero amount
        let isNone = !data.isCoinAmount && data.input.hasAmount && data.conversionSize.flatMap(decimal) == 0
        let restored = unitToggle.flatMap { $0.converted == shown ? $0.typed : nil }
        unitToggle = nil
        data.isCoinAmount.toggle()
        if let restored, restored.isCoinAmount == data.isCoinAmount, restored.currency == data.currency {
            if restored.dollars == data.input.amount {
                data.typedAmount = restored
                return
            }
            // Switching back from the zero coins brings back what was typed
            if shown.text == "0", !data.input.hasAmount {
                editAmount(restored.field)
                return
            }
        }
        if isNone { editAmount(.init(text: "0")) }
        guard isNone || data.input.hasAmount else { return }
        if let typed { unitToggle = (typed, data.fieldAmount) }
    }

    private func decimal(_ text: String) -> Decimal? {
        Decimal(string: text, locale: Locale(identifier: "en_US_POSIX"))
    }

    private func keepCoinField(_ coins: TradeAmountInput) {
        let dollars = data.dollars(coinField: coins)
        data.typedAmount = TypedAmount(field: coins, dollars: dollars, isCoinAmount: true, currency: data.currency)
        guard data.input.amount != dollars else { return }
        data.input.amount = dollars
        // Another price can bring the coins of an edit back to its current amount
        data.input.intent = dollars == data.editingPosition?.currentInput ? .current : .amount
    }

    var canSelectFunding: Bool {
        let hasChoice = data.hyperliquidBalance != nil || data.input.funding == .balance
            || !data.depositAssets.isEmpty || data.input.deposit != nil
        guard let position = data.editingPosition else { return hasChoice }
        // A smaller amount is not paid for, so it has no source, whether its quote is in or not
        if let current = decimal(position.currentInput.text), let target = decimal(data.input.amount.text), target < current { return false }
        return hasChoice && position.change != .reduce
    }

    /// The opening maximum depends on the source, so percentages wait for its quote; a filled share stays as typed text.
    func selectFunding(_ funding: ApiPerpsFundingSource) {
        hasChosenFunding = true
        guard canSelectFunding || (funding == .bridge && !data.input.isMargin) else { return }
        payWith(funding: funding, deposit: nil)
    }

    /// Wallet tokens the order can pay with: Arbitrum USDC over the bridge, and the tokens a Near Intents swap deposits
    var fundingTokenIds: Set<String> {
        Set([PerpsSDKAdapter.usdc.tokenId] + offeredAssets.compactMap { PerpsSDKAdapter.walletToken($0)?.tokenId })
    }

    /// A token that pays through a route pays for an open or an increase, and for no change of the margin
    private var offeredAssets: [ApiPerpsDepositAsset] {
        data.input.isMargin ? data.depositAssets.filter { !$0.isRoute } : data.depositAssets
    }

    /// Pays with a source nobody picked: the Futures balance, Arbitrum USDC or a deposit token, on both tabs of an edit.
    /// The tab on screen can be a reduction, which pays nothing, so the source waits for an increase.
    func preselectFunding(tokenId: String) {
        guard !hasChosenFunding else { return }
        let isBalance = tokenId == PerpsSDKAdapter.hyperliquidUsdc.tokenId
        let deposit = isBalance || tokenId == PerpsSDKAdapter.usdc.tokenId ? nil : depositAsset(for: tokenId)
        guard isBalance || deposit != nil || tokenId == PerpsSDKAdapter.usdc.tokenId else { return }
        payWith(funding: isBalance ? .balance : .bridge, deposit: deposit)
    }

    /// A wallet token the picker chose: Arbitrum USDC goes over the bridge, any other through its Near Intents deposit
    func selectFunding(tokenId: String) {
        if tokenId == PerpsSDKAdapter.usdc.tokenId {
            selectFunding(.bridge)
        } else if let asset = depositAsset(for: tokenId) {
            selectDeposit(asset)
        }
    }

    private func depositAsset(for tokenId: String) -> ApiPerpsDepositAsset? {
        offeredAssets.first { PerpsSDKAdapter.walletToken($0)?.tokenId == tokenId }
    }

    func selectDeposit(_ asset: ApiPerpsDepositAsset) {
        hasChosenFunding = true
        guard canSelectFunding else { return }
        payWith(funding: .bridge, deposit: asset)
    }

    private func payWith(funding: ApiPerpsFundingSource, deposit: ApiPerpsDepositAsset?) {
        guard data.input.funding != funding || data.input.deposit?.tokenId != deposit?.tokenId else { return }
        data.input.funding = funding
        data.input.deposit = deposit
        if data.input.fraction != nil { data.input.intent = .amount }
        data.availableCollateral = nil
        request(.fundingChanged)
    }

    private func resetLeverageToCurrent() {
        if let leverage = data.editingPosition?.currentLeverage { data.input.leverage = leverage }
    }

    func request(_ action: PerpsOrderRequest.Action) {
        switch action {
        case .review: guard canReview else { return }
        case .fraction(let percentage):
            guard data.canUseFractions, fractionPresets.contains(percentage),
                  data.fundingRequirement == nil || data.editingPosition != nil else { return }
            if data.editingPosition != nil {
                guard let field = data.fieldAmount(changedBy: percentage), enter(field) else { return }
            } else {
                guard let amount = data.amount(forFraction: percentage) else { return }
                data.input.amount = amount
                data.input.intent = .fraction(percentage)
            }
        case .resetAmount:
            guard hasPositionChanges else { return }
            resetLeverageToCurrent()
            if let position = data.editingPosition { data.input.amount = position.currentInput }
            data.input.intent = .current
        case .leverageChanged: guard canSelectLeverage else { return }
        case .receiveUsdc, .buyUsdc, .buyEth, .buyDepositToken:
            if case .buyDepositToken(let token) = action {
                guard depositBuyToken == token || feeBuyToken == token else { return }
            } else {
                guard canUseFundingAction, data.fundingRequirement?.action.requestAction == action else { return }
            }
            onRequest(PerpsOrderRequest(id: UUID(), action: action, input: data.input, positionID: data.editingPosition?.id,
                                        buyUsdc: action == .buyUsdc ? data.fundingRequirement?.buyUsdc : nil))
            return
        default: break
        }
        data.marginNotice = nil
        if data.input.isMargin && action != .review { data.paymentAmount = nil }
        let request = PerpsOrderRequest(id: UUID(), action: action, input: data.input, positionID: data.editingPosition?.id)
        latestRequestID = request.id
        latestRequestAction = action
        data.status = data.editingPosition == nil && !data.input.hasAmount && data.fundingRequirement?.buyUsdc == nil
            && (action == .amountChanged || action == .leverageChanged) ? .idle : .loading
        if action != .review && action != .refreshFunding {
            if action == .leverageChanged {
                data.paymentAmount = nil
            }
            // The current amount of an edit pays and returns nothing
            if !data.input.hasAmount || (data.editingPosition != nil && !hasPositionChanges) { data.paymentAmount = nil }
            if !data.input.isMargin { data.positionSize = nil }
            clearFees()
            data.isAmountRejected = false
            data.leverageEstimate = nil
            data.editingPosition?.change = nil
            data.editingPosition?.liquidationPrice = nil
        }
        onRequest(request)
    }
}
