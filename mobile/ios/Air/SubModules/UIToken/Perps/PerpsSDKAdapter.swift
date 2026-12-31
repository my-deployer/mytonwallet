import Foundation
import UIComponents
import WalletCore
import WalletContext

@MainActor public enum PerpsSDKAdapter {
    public static var usdc: ApiToken { PerpsFormatting.usdc }

    /// The USDC a balance-funded order spends on Hyperliquid.
    public static var hyperliquidUsdc: ApiToken { PerpsFormatting.hyperliquidUsdc }

    /// The Hyperliquid balance is offered as a payment source only above this many dollars.
    public static let minimumHyperliquidBalance: Decimal = 0.25

    /// Balances in units of each payment token.
    public struct FundingBalances: Equatable, Sendable {
        public var wallet: String?
        public var deposit: String?
        public var byTokenId: [String: BigInt]?
        /// Spendable from the Hyperliquid balance in the asset's book.
        public var hyperliquid: String?

        public init(wallet: String?, hyperliquid: String?, deposit: String? = nil, byTokenId: [String: BigInt]? = nil) {
            self.byTokenId = byTokenId
            self.deposit = deposit
            self.wallet = wallet
            self.hyperliquid = hyperliquid
        }
    }

    public static func market(_ asset: ApiPerpsAsset, canTrade: Bool, period: ApiPriceHistoryPeriod = .day,
                              history: [[Double]]? = nil, tradingUnavailableReason: String? = nil,
                              fills: [ApiPerpsFill] = [], activityOperations: [PerpsTradeActivity] = []) -> PerpsMarketDisplayData {
        let available = canTrade && asset.tradingAvailability?.isAvailable == true
        let unavailableReason = tradingUnavailableReason
            ?? lang(asset.tradingAvailability?.reason ?? "PerpsUnavailable")
        let interval = asset.context.fundingIntervalHours.flatMap { duration(seconds: Double($0) * 3600, units: [.hour]) }
        var data = PerpsMarketDisplayData(title: L10n.perpsMarketTitle(asset: asset.displayName ?? asset.symbol),
              token: PerpsFormatting.token(asset), price: Double(asset.context.markPx).map(PerpsFormatting.baseCurrencyValue),
              percentChange24h: asset.context.percentChange24h, baseCurrency: PerpsFormatting.currency, period: period,
              history: withCurrentPrice(history, Double(asset.context.markPx)).map(baseCurrencyHistory), description: asset.description ?? "",
              fundingRate: fundingRate(asset).map { $0.leftToRightIsolated + (interval.map { " · " + $0 } ?? "") }, maxLeverage: "\(asset.maxLeverage)x",
              volume24h: asset.context.dayNtlVlm.flatMap(Double.init).map(PerpsFormatting.compactBaseCurrency),
              openInterest: asset.context.openInterestUsd.flatMap(Double.init).map(PerpsFormatting.compactBaseCurrency),
              canTrade: available, tradingUnavailableReason: available ? nil : unavailableReason)
        data.originalDescription = asset.originalDescription
        data.activities = PerpsTradeActivity.merge(activityOperations, into: activity(fills: fills, asset: asset))
        return data
    }

    /// The chart's points, priced in dollars, in the base currency the chart shows
    private static func baseCurrencyHistory(_ history: [[Double]]) -> [[Double]] {
        guard PerpsFormatting.currency != .USD else { return history }
        return history.map { point in point.count > 1 ? [point[0], PerpsFormatting.baseCurrencyValue(point[1])] + point.dropFirst(2) : point }
    }

    /// The chart header shows the chart's last point, so the streamed mark price ends the chart between its reads
    private static func withCurrentPrice(_ history: [[Double]]?, _ price: Double?) -> [[Double]]? {
        guard let history, let last = history.last, let price, price > 0 else { return history }
        let now = Date.now.timeIntervalSince1970
        guard now > last[0] else { return history }
        return history + [[now, price]]
    }

    /// `canClose` is `canTrade` unless the region allows closing alone
    public static func position(_ position: ApiPerpsAccountPosition, asset: ApiPerpsAsset,
                                fills: [ApiPerpsFill], activityOperations: [PerpsTradeActivity] = [], canTrade: Bool, canClose: Bool? = nil, history: [[Double]]? = nil,
                                tradingUnavailableReason: String? = nil) -> PerpsPositionDisplayData {
        let market = market(asset, canTrade: canTrade, history: history, tradingUnavailableReason: tradingUnavailableReason)
        let openedAt = openedAt(position, asset: asset, fills: fills)
        let currentFills = openedAt.map { marketFills(fills, asset: asset, openedAt: $0) } ?? []
        // Every trade of the market, those of its closed positions too, as on Android and Classic
        let activities = PerpsTradeActivity.merge(activityOperations, into: activity(fills: fills, asset: asset))
        // The value less Invested, so the three add up on screen
        let profitLossAmount = PerpsFormatting.shownProfitLoss(equity: position.equity, invested: position.collateral)
        var profitLoss = PerpsFormatting.shownProfitLossValue(profitLossAmount)
        // The hero's arrow tells a profit from a loss, so its figures go without a sign, as on Classic
        if let profitLossAmount {
            let amount = profitLossAmount.formatted(.baseCurrencyEquivalent, showMinus: false)
            let percent = PerpsFormatting.returnPercent(position.returnOnEquity)
            profitLoss.text = (percent.map { $0 + " · " } ?? "") + amount
        }
        let funding = decimal(position.funding).map {
            PerpsValue(PerpsFormatting.payment(position.funding, showPlus: true), tone: .init(signOf: $0))
        }
        var data = PerpsPositionDisplayData(id: position.id, market: market,
              direction: position.side, leverage: position.raw.leverage.value,
              equity: PerpsFormatting.baseCurrency(position.equity), profitLoss: profitLoss,
              invested: PerpsFormatting.investedText(position.collateral),
              entryPrice: PerpsFormatting.price(position.raw.entryPx, sizeDecimals: asset.szDecimals),
              currentPrice: PerpsFormatting.price(asset.context.markPx, sizeDecimals: asset.szDecimals),
              liquidationPrice: position.raw.liquidationPx.map { PerpsFormatting.price($0, sizeDecimals: asset.szDecimals) },
              positionSize: PerpsFormatting.positionMoney(position.raw.positionValue) + " · "
                  + PerpsFormatting.positionQuantity(position.size, symbol: asset.symbol, priceUsd: Double(asset.context.markPx)),
              fundingPayments: funding ?? .init("—"),
              activities: activities)
        data.chartOverlay = PerpsPositionChartOverlay(
            trades: currentFills.compactMap { fill -> PerpsPositionChartOverlay.Trade? in
                guard fill.status != "failed", let price = fill.px.flatMap(Double.init) else { return nil }
                return PerpsPositionChartOverlay.Trade(id: fill.id, timestamp: Double(fill.time) / 1000,
                                                       price: PerpsFormatting.baseCurrencyValue(price), direction: direction(of: fill))
            },
            entryPrice: position.raw.entryPx.flatMap(Double.init).map(PerpsFormatting.baseCurrencyValue),
            liquidationPrice: position.raw.liquidationPx.flatMap(Double.init).map(PerpsFormatting.baseCurrencyValue)
        )
        data.market.canTrade = data.market.canTrade && position.raw.leverage.type != "cross"
        data.canClose = (canClose ?? canTrade) && asset.tradingAvailability?.isAvailable == true
        data.isNearLiquidation = position.isNearLiquidation == true
        #if DEBUG
        if PerpsDemo.shared.isLiquidationRiskForced { data.isNearLiquidation = true }
        #endif
        return data
    }

    /// The account's trades of a market, newest first, as its position and its market list them
    public static func activity(fills: [ApiPerpsFill], asset: ApiPerpsAsset) -> [PerpsTradeActivity] {
        marketFills(fills, asset: asset, openedAt: nil).map { PerpsTradeActivity(fill: $0, asset: asset) }
    }

    /// When the position opened, from the trade the account's history of its market ends with. Nil when the history does
    /// not show it, as one that lags behind the position.
    public static func openedAt(_ position: ApiPerpsAccountPosition, asset: ApiPerpsAsset, fills: [ApiPerpsFill]) -> Int64? {
        fills.first(where: { isInMarket($0, asset: asset) && $0.status != "failed" }).flatMap { newest -> Int64? in
            guard let newestSizeAfter = decimal(newest.resolvedSizeAfter), let positionSize = decimal(position.size),
                  abs(newestSizeAfter) == abs(positionSize), newest.positionSide == position.side,
                  newest.eventKind != .opened || isEntryPrice(newest.px, position.raw.entryPx) else { return nil }
            return newest.positionOpenedAt
        }
    }

    private static func marketFills(_ fills: [ApiPerpsFill], asset: ApiPerpsAsset, openedAt: Int64?) -> [ApiPerpsFill] {
        fills.filter { isInMarket($0, asset: asset) && (openedAt == nil || $0.positionOpenedAt == openedAt) }
    }

    /// By the market the trade names, or by its coin for a trade read before trades carried the market, as the account's
    /// history can hold the same coin on more than one Futures market
    private static func isInMarket(_ fill: ApiPerpsFill, asset: ApiPerpsAsset) -> Bool {
        PerpsStore.isFill(fill, inMarket: asset.id, named: asset.name)
    }

    /// A history that lags behind may end with the opening of a closed position of the same size, at another price.
    /// The history keeps prices to six decimals.
    private static func isEntryPrice(_ price: String?, _ entryPrice: String?) -> Bool {
        guard let price = decimal(price), let entryPrice = decimal(entryPrice) else { return false }
        return abs(price - entryPrice) <= abs(entryPrice) * entryPriceTolerance + historyPriceStep
    }

    private static let entryPriceTolerance: Decimal = 0.0001
    private static let historyPriceStep: Decimal = 0.000001

    private static func direction(of fill: ApiPerpsFill) -> PerpsPositionChartOverlay.Trade.Direction {
        guard fill.eventKind != .liquidated, fill.isPartialLiquidation != true else { return .liquidation }
        let addsToPosition = fill.eventKind == .opened || fill.eventKind == .increased
        return addsToPosition == (fill.positionSide == .long) ? .buy : .sell
    }

    private static func decimal(_ value: String?) -> Decimal? {
        value.flatMap { Decimal(string: $0, locale: Locale(identifier: "en_US_POSIX")) }
    }

    public static func order(asset: ApiPerpsAsset, account: MAccount, side: PerpsTradeDirection,
                             input: PerpsOrderInput, position: ApiPerpsAccountPosition? = nil,
                             quote: ApiPerpsQuote? = nil,
                             fundingRequirements: ApiPerpsFundingRequirements? = nil,
                             balances: FundingBalances? = nil,
                             coinPriceUsd: (_ tokenId: String) -> Double? = { TokenStore.tokens[$0]?.priceUsd }) -> PerpsOrderDisplayData {
        var data = PerpsOrderDisplayData(token: PerpsFormatting.token(asset), direction: side,
                                         paymentToken: input.funding == .balance ? hyperliquidUsdc : usdc,
                                         input: input, maxLeverage: asset.maxLeverage)
        data.account = account
        data.walletBalance = balances?.wallet
        // A selected balance stays switchable after it falls below the minimum.
        data.hyperliquidBalance = balances?.hyperliquid.flatMap {
            input.funding == .balance || (Decimal(string: $0, locale: Locale(identifier: "en_US_POSIX")) ?? 0) > minimumHyperliquidBalance
                ? $0 : nil
        }
        let requirements = fundingRequirements ?? quote?.fundingRequirements
        if position == nil {
            let balance = input.funding == .balance ? balances?.hyperliquid : balances?.wallet
            if let deposit = input.deposit, let amount = decimal(balances?.deposit) {
                data.availableCollateral = .init(text: NSDecimalNumber(decimal: amount * Decimal(deposit.openPriceUsd ?? deposit.priceUsd)).stringValue)
            } else if input.deposit == nil {
                data.availableCollateral = (balance ?? requirements?.usdcBalance).map { .init(text: $0) }
            }
        }
        data.price = PerpsFormatting.price(quote?.markPrice ?? asset.context.markPx, sizeDecimals: asset.szDecimals)
        data.markPrice = decimal(quote?.markPrice ?? asset.context.markPx)
        data.sizeDecimals = asset.szDecimals
        data.fundingRate = fundingRate(asset)
        data.fundingRequirement = fundingRequirement(requirements, isEditing: position != nil)
        if let position {
            let collateral = quote?.previousCollateral ?? position.collateral
            data.allowsMargin = position.raw.leverage.type == "isolated"
            let current = input.isMargin ? TradeAmountInput(text: collateral) : currentInput(collateral)
            data.editingPosition = .init(id: position.id, currentInput: current, currentCollateral: collateral,
                                         currentAmount: PerpsFormatting.fieldMoney(PerpsFormatting.investedInputText(collateral)),
                                         currentLeverage: quote?.previousLeverage ?? position.raw.leverage.value,
                                         change: quote.flatMap {
                                             switch $0.kind {
                                             case "increase", "marginTopUp": .increase
                                             case "reduce", "marginRemoval": .reduce
                                             default: nil
                                             }
                                         },
                                         liquidationPrice: (quote?.liquidationPrice ?? (input.amount == current ? position.raw.liquidationPx : nil)).map { PerpsFormatting.price($0, sizeDecimals: asset.szDecimals) })
            if input.isMargin || input.amount == current {
                data.positionSize = PerpsFormatting.positionMoney(position.raw.positionValue)
            }
        }
        data.routedTokenId = quote?.route?.tokenId
        if let quote {
            // A reduction releases its margin to the wallet; the selected funding stays for a later increase.
            if quote.kind == "reduce" { data.paymentToken = usdc }
            if quote.kind == "marginRemoval" { data.paymentToken = hyperliquidUsdc }
            data.status = quote.kind == "unchanged" ? .idle : .ready
            data.positionSize = PerpsFormatting.positionMoney(quote.notional)
            if quote.kind != "unchanged" {
                if position == nil { data.quotedSize = QuotedSize(input: input, size: quote.size) }
                let format = DecimalAmountFormatStyle<ApiToken>(preset: .defaultAdaptive, showSymbol: false)
                if quote.funding?.isSwap == true, let origin = quote.swapDeposit {
                    data.paymentToken = payToken(input.deposit ?? depositAsset(origin))
                    let amount = quote.route?.amountIn ?? quote.openPayment?.transferAmount ?? origin.amountIn
                    data.paymentAmount = PerpsFormatting.formatAmount(amount, in: data.paymentToken, format: format)
                } else {
                    // The form reads its USDC to the cent, as its other dollar figures; Review keeps every digit of the transfer
                    data.paymentAmount = (quote.receiveStatus == .pending ? quote.estimatedReceiveAmount : quote.displayPaymentAmount)
                        .map { PerpsFormatting.positionMoney($0, symbol: "") }
                }
            }
            if position == nil, quote.id.isEmpty, let payment = quote.openPayment,
               let available = decimal(input.deposit != nil && payment.fee != nil ? balances?.deposit : data.availableCollateral?.text),
               let required = decimal(payment.fee != nil ? payment.amount : input.amount.text),
               required > available {
                let symbol = data.paymentToken.symbol
                let message = input.deposit.flatMap { deposit -> String? in
                    var amount = payment.amount
                    if payment.fee == nil {
                        // The budget includes the native fee reserve, while the preview includes only the estimated fee.
                        guard deposit.priceUsd > 0 else { return nil }
                        var budget = required / Decimal(deposit.priceUsd)
                        var rounded = Decimal()
                        NSDecimalRound(&rounded, &budget, deposit.decimals, .up)
                        amount = NSDecimalNumber(decimal: rounded).stringValue
                    }
                    return PerpsFormatting.depositShortfall(required: amount, available: balances?.deposit, symbol: symbol)
                }
                data.status = .unavailable(message ?? L10n.notEnoughSymbol(symbol: symbol), isDepositShortfall: input.deposit != nil)
            }
            if let shortfall = routeShortfall(quote, available: balances?.deposit) {
                data.status = .unavailable(shortfall, isDepositShortfall: true)
            }
            data.fee = orderFee(quote).map { PerpsFormatting.payment($0) }
            let paymentFee = quote.openPayment?.networkFee ?? routeSwapFee(quote, coinPriceUsd: coinPriceUsd)
            let swapFee = quote.openPayment?.networkFee == nil ? paymentFee : nil
            data.networkFee = swapFee.map { PerpsFormatting.tokenEstimate($0.amount, symbol: $0.symbol) } ?? networkFee(quote, shouldRoundUsdc: true)
            if let fee = paymentFee {
                data.paymentFee = fee
                data.updateFeeBalance(balances?.byTokenId.map { $0[fee.tokenId] ?? 0 })
            }
            data.leverageEstimate = leverageEstimate(quote, sizeDecimals: asset.szDecimals)
            if quote.kind != "unchanged" {
                data.editingPosition?.liquidationPrice = quote.estimatedLiquidationPrice.map { PerpsFormatting.price($0, sizeDecimals: asset.szDecimals) }
            }
        }
        if input.isMargin {
            data.applyMarginPreview(quote)
        }
        if let deposit = input.deposit, data.editingPosition?.change != .reduce, quote?.funding?.isSwap != true {
            data.paymentToken = payToken(deposit)
        }
        return data
    }

    /// A position's collateral in cents, as the order screen enters it.
    public nonisolated static func currentInput(_ collateral: String) -> TradeAmountInput {
        Decimal(string: collateral, locale: Locale(identifier: "en_US_POSIX")).map(TradeAmountInput.cents) ?? .init(text: collateral)
    }

    /// An open spends at most the displayed budget. An edit targets the new total collateral.
    public static func draft(assetId: String, side: PerpsTradeDirection, input: PerpsOrderInput, isEditing: Bool,
                             currentCollateral: String? = nil) -> ApiPerpsDraft {
        let deposit = swapDepositDraft(input, isEditing: isEditing, currentCollateral: currentCollateral)
        if input.isMargin {
            let addsMargin = decimal(currentCollateral).map { (decimal(input.amount.text) ?? 0) > $0 } ?? false
            let funding: ApiPerpsFundingSource? = addsMargin ? (deposit == nil ? input.funding : nil) : .balance
            var draft = ApiPerpsDraft(assetId: assetId, side: side, amount: input.amount.text,
                                      leverage: input.leverage, funding: funding, depositFrom: addsMargin ? deposit : nil)
            draft.marginTopUp = true
            draft.marginTarget = true
            return draft
        }
        var draft = ApiPerpsDraft(assetId: assetId, side: side, amount: input.amount.text, leverage: input.leverage,
                                  editing: isEditing, reset: isEditing && input.intent == .current,
                                  funding: deposit == nil && input.funding == .balance ? .balance : nil, depositFrom: deposit)
        if !isEditing { draft.amountIncludesFees = true }
        // An increase paid through a route is also counted from the price of its token
        if !isEditing || input.deposit?.isRoute == true { draft.depositFrom?.priceUsd = input.deposit?.priceUsd }
        return draft
    }

    /// An open always deposits. An edit deposits only when the typed collateral grows.
    private static func swapDepositDraft(
        _ input: PerpsOrderInput, isEditing: Bool, currentCollateral: String?
    ) -> ApiPerpsSwapDepositDraft? {
        guard let asset = input.deposit, !(input.isMargin && asset.isRoute) else { return nil }
        if isEditing {
            guard let current = Decimal(string: currentCollateral ?? "", locale: Locale(identifier: "en_US_POSIX")),
                  let target = Decimal(string: input.amount.text, locale: Locale(identifier: "en_US_POSIX")),
                  target > current else { return nil }
        }
        return asset.swapDepositDraft
    }

    /// The wallet token behind a deposit-asset id (`chain:native` or `chain:<address>`), when this wallet lists it. A token
    /// that pays through a route has the wallet's own id.
    public static func walletToken(_ asset: ApiPerpsDepositAsset) -> ApiToken? {
        if asset.isRoute { return TokenStore.tokens[asset.tokenId] }
        let parts = asset.tokenId.split(separator: ":", maxSplits: 1).map(String.init)
        guard parts.count == 2, let chain = ApiChain(rawValue: parts[0]), !isUnsupported(chain) else { return nil }
        if parts[1] == "native" { return TokenStore.tokens[chain.nativeToken.tokenId] }
        return TokenStore.tokens.values.first { token in
            token.chain == chain && token.tokenAddress?.caseInsensitiveCompare(parts[1]) == .orderedSame
        } ?? TokenStore.swapAssets?.first { asset in
            asset.chain == chain && asset.tokenAddress?.caseInsensitiveCompare(parts[1]) == .orderedSame
        }
    }

    private static func isUnsupported(_ chain: ApiChain) -> Bool {
        if case .other = chain { return true }
        return false
    }

    /// An order that moves funds between the wallet and the Futures balance, which the SDK records as a long operation:
    /// one paid by a deposit from the wallet, or a reduce or close whose proceeds go to the wallet
    public static func movesFunds(_ quote: ApiPerpsQuote) -> Bool {
        (quote.kind == "close" && quote.withdrawToWallet != false) || quote.kind == "reduce" || quote.funding?.isSwap == true
            || (quote.funding != .balance && (Decimal(string: quote.paymentAmount) ?? 0) > 0)
    }

    private static func nearPayment(_ quote: ApiPerpsQuote) -> String? {
        if let route = quote.route { return PerpsFormatting.quantity(route.amountIn, symbol: route.symbol) }
        guard quote.funding?.isSwap == true, let origin = quote.swapDeposit else { return nil }
        return PerpsFormatting.quantity(quote.openPayment?.transferAmount ?? origin.amountIn, symbol: origin.symbol)
    }

    private static func depositAsset(_ quote: ApiPerpsSwapDepositQuote?) -> ApiPerpsDepositAsset {
        ApiPerpsDepositAsset(tokenId: quote?.tokenId ?? "", symbol: quote?.symbol ?? "", name: quote?.symbol ?? "",
                             decimals: quote?.decimals ?? 0, blockchain: quote?.blockchain ?? "", contract: quote?.contract)
    }

    private static func depositAsset(_ route: ApiPerpsQuoteRoute) -> ApiPerpsDepositAsset {
        var asset = ApiPerpsDepositAsset(tokenId: route.tokenId, symbol: route.symbol, name: route.symbol,
                                         decimals: route.decimals ?? 0, blockchain: "")
        asset.sources = ["route"]
        return asset
    }

    public static func payToken(_ asset: ApiPerpsDepositAsset) -> ApiToken {
        if let token = walletToken(asset) { return token }
        guard let chain = ApiChain(rawValue: asset.blockchain), !isUnsupported(chain) else {
            return .unknown(tokenId: asset.tokenId)
        }
        var token = ApiToken(tokenId: asset.tokenId, name: asset.name, symbol: asset.symbol, decimals: asset.decimals, chain: chain)
        token.image = asset.image
        token.priceUsd = asset.priceUsd
        return token
    }

    public static func fundingRequirement(_ requirements: ApiPerpsFundingRequirements?, isEditing: Bool = false) -> PerpsOrderDisplayData.FundingRequirement? {
        guard let requirements, requirements.needsUsdc || requirements.needsEth else { return nil }
        let usdc = fundingUsdc(requirements)
        let eth = PerpsFormatting.formatAmount(requirements.requiredEth, in: ApiToken.ETH, format: .init(showSymbol: false))
        if requirements.needsUsdc, !isEditing, decimal(requirements.usdcBalance) == 0, decimal(requirements.ethBalance) == 0 {
            let message = requirements.needsEth
                ? L10n.perpsFundingMissing(minUSDC: usdc, feeETH: eth)
                : L10n.perpsFundingUsdc(minUSDC: usdc)
            return .init(title: lang("PerpsFundingMissingTitle"), message: message,
                         buttonTitle: lang("Not Enough Funds"), actionTitle: L10n.perpsreceivetoken(token: "USDC"),
                         action: .receiveUsdc)
        }
        if requirements.needsUsdc && requirements.needsEth {
            return .init(title: lang("PerpsFundingMissingTitle"),
                         message: L10n.perpsFundingMissing(minUSDC: usdc, feeETH: eth),
                         buttonTitle: lang("Not Enough Funds"), actionTitle: L10n.buyToken(token: "USDC"),
                         action: .buyUsdc, buyUsdc: requirements.buyUsdc)
        } else if requirements.needsUsdc {
            let message = isEditing ? L10n.perpsFundingUsdcIncrease(minUSDC: usdc) : L10n.perpsFundingUsdc(minUSDC: usdc)
            return .init(title: L10n.notEnoughSymbolLowercase(symbol: "USDC"), message: message,
                         buttonTitle: L10n.notEnoughSymbol(symbol: "USDC"), actionTitle: L10n.buyToken(token: "USDC"),
                         action: .buyUsdc, buyUsdc: requirements.buyUsdc)
        } else {
            return .init(title: lang("PerpsFundingGasTitle"),
                         message: L10n.perpsFundingGas(feeETH: eth, feeFiat: PerpsFormatting.payment(requirements.requiredEthUsd)),
                         buttonTitle: L10n.notEnoughSymbol(symbol: "ETH"), actionTitle: L10n.buyToken(token: "ETH"), action: .buyEth)
        }
    }

    /// Deposit plus the gasless paymaster reserve. Buying only the deposit leaves the reserve unpaid.
    private static func fundingUsdc(_ requirements: ApiPerpsFundingRequirements) -> String {
        let locale = Locale(identifier: "en_US_POSIX")
        guard let deposit = Decimal(string: requirements.requiredUsdc, locale: locale) else {
            return "—"
        }
        let gas = Decimal(string: requirements.requiredGasUsdc, locale: locale) ?? 0
        var total = deposit + gas
        var rounded = Decimal()
        NSDecimalRound(&rounded, &total, 1, .up)
        return PerpsFormatting.formatAmount(NSDecimalNumber(decimal: rounded).stringValue, in: usdc, format: .init(showSymbol: false))
    }

    public static func balanceWithdrawalReview(_ quote: ApiPerpsBalanceWithdrawalQuote) -> PerpsBalanceWithdrawalReviewDisplayData {
        let token = hyperliquidUsdc
        return .init(token: token,
              receiveAmount: PerpsFormatting.parseAmount(quote.receiveAmount, in: token),
              amount: PerpsFormatting.payment(quote.amount, symbol: "USDC"),
              fee: formatWithdrawalFee(quote),
              bridgeFee: formatUsdcFee(quote.bridgeFee),
              firstTransferFee: quote.firstTransferFee.map { formatUsdcFee($0) },
              destination: formatStartEndAddress(quote.destination))
    }

    public static func balanceWithdrawalReceipt(_ operation: ApiPerpsOperation) -> PerpsPositionReceiptDisplayData? {
        guard let quote = operation.balanceWithdrawal else { return nil }
        var withdrawal = balanceWithdrawalReview(quote)
        // A refused withdrawal leaves the USDC on the balance, so nothing is on its way.
        if operation.state == "failed" { withdrawal.receiveAmount.optionalAmount = nil }
        var data = PerpsPositionReceiptDisplayData(balanceWithdrawal: withdrawal, timestamp: operation.createdAt)
        switch operation.state {
        case "running": data.status = operation.stage == "withdrawal" ? .submitted : .pending
        case "completed": data.status = .completed
        case "failed": data.status = .failed(PerpsFormatting.operationMessage(operation))
        default: data.status = .attention(PerpsFormatting.operationMessage(operation))
        }
        return data
    }

    static func marginChanges(_ quote: ApiPerpsQuote, asset: ApiPerpsAsset) -> PerpsOrderReviewDisplayData.MarginChanges {
        let balance = quote.funding == .balance ? quote.marginTopUp?.maxMarginAmount : nil
        let remaining = decimal(balance).flatMap { available in
            decimal(quote.paymentAmount).map { NSDecimalNumber(decimal: quote.kind == "marginRemoval" ? available + $0 : available - $0).stringValue }
        }
        func price(_ value: String?) -> String {
            value.map { PerpsFormatting.price($0, sizeDecimals: asset.szDecimals) } ?? "—"
        }
        return .init(isRemoval: quote.kind == "marginRemoval",
                     amount: PerpsFormatting.payment(quote.marginTopUp?.amount ?? quote.paymentAmount, symbol: "USDC"),
                     balance: balance.map { PerpsFormatting.payment($0, symbol: "USDC") + " → " + PerpsFormatting.payment(remaining, symbol: "USDC") },
                     bridgeFee: (decimal(quote.bridgeFee) ?? 0) > 0 ? formatUsdcFee(quote.bridgeFee) : nil,
                     invested: PerpsFormatting.positionMoney(quote.previousCollateral) + " → " + PerpsFormatting.positionMoney(quote.collateral),
                     liquidation: price(quote.liquidationPrice) + " → " + price(quote.estimatedLiquidationPrice))
    }

    public static func review(_ quote: ApiPerpsQuote, asset: ApiPerpsAsset) -> PerpsOrderReviewDisplayData {
        var data = PerpsOrderReviewDisplayData(token: PerpsFormatting.token(asset), direction: quote.side,
            leverage: quote.leverage, margin: PerpsFormatting.centsBaseCurrency(quote.estimatedCollateral ?? quote.collateral),
            positionSize: PerpsFormatting.positionMoney(quote.notional),
            price: PerpsFormatting.price(quote.route == nil ? quote.reviewedPrice : quote.routeOrderPrice, sizeDecimals: asset.szDecimals),
            liquidationPrice: quote.estimatedLiquidationPrice.map { PerpsFormatting.price($0, sizeDecimals: asset.szDecimals) },
            paymentAmount: nearPayment(quote) ?? PerpsFormatting.payment(quote.displayPaymentAmount, symbol: "USDC")
                // The USDC already on the Futures Balance, named as on Android and Classic
                + (quote.funding == .balance ? " · " + lang("PerpsBalance") : ""),
            paymentToken: quote.route.map { payToken(depositAsset($0)) } ?? (quote.funding?.isSwap == true ? payToken(depositAsset(quote.swapDeposit))
                : quote.funding == .balance ? hyperliquidUsdc : usdc))
        if let breakdown = quote.openPayment?.breakdown {
            let nativeFee = breakdown.nativeFee.map { " + " + PerpsFormatting.tokenEstimate($0.amount, symbol: $0.symbol) } ?? ""
            data.budgetBreakdown = .init(
                margin: PerpsFormatting.budgetEstimate(quote.estimatedCollateral),
                fees: breakdown.feesUsdc.map { PerpsFormatting.budgetEstimate($0) + nativeFee } ?? "—",
                feesHint: quote.funding?.isSwap == true ? lang("PerpsOpenSwapFeesHint") : lang("$perps_fees_hint"),
                remaining: PerpsFormatting.budgetEstimate(breakdown.remaining)
            )
        } else {
            if quote.openPayment != nil { data.networkFee = networkFee(quote) }
            data.remainingCollateral = positiveRemainder(quote.estimatedRemainingCollateral)
        }
        data.slippage = quote.slippage
        data.accountNotice = quote.switchesToUnified == true ? lang("PerpsSwitchesToUnifiedAccount") : nil
        let previous = PerpsPositionChange(margin: PerpsFormatting.centsBaseCurrency(quote.previousCollateral),
                                          positionSize: PerpsFormatting.positionMoney(quote.previousNotional),
                                          liquidationPrice: quote.liquidationPrice.map { PerpsFormatting.price($0, sizeDecimals: asset.szDecimals) })
        switch quote.kind {
        case "marginTopUp", "marginRemoval":
            let changes = marginChanges(quote, asset: asset)
            data.mode = .marginChange(changes)
            if quote.funding == .balance { data.paymentAmount = changes.amount }
            data.networkFee = networkFee(quote)
        case "increase":
            data.mode = .increase(previous)
            data.networkFee = increaseNetworkFee(quote)
        case "reduce": data.mode = .reduce(previous)
        case "leverage": data.status = .unavailable(lang("PerpsUnavailable"))
        case "close":
            data.withdrawToWallet = quote.withdrawToWallet != false
            data.mode = .close(.init(invested: PerpsFormatting.investedText(quote.previousCollateral),
                                     // As the value of an asset on Home
                                     currentValue: PerpsFormatting.baseCurrencyText(quote.equity,
                                                                                    format: .init(preset: .baseCurrencyEquivalent, roundHalfUp: true)),
                                     entryPrice: PerpsFormatting.price(quote.entryPrice, sizeDecimals: asset.szDecimals)))
            data.margin = PerpsFormatting.centsBaseCurrency(quote.profitLoss)
            data.positionSize = PerpsFormatting.positionMoney(quote.previousNotional)
        default: break
        }
        if quote.kind == "reduce" || quote.kind == "close" {
            data.paymentAmount = PerpsFormatting.positionMoney(quote.estimatedReceiveAmount, symbol: "USDC")
            data.paymentHint = quote.estimatedReceiveAmount.map {
                L10n.perpsReceiveEstimateHint(amount: PerpsFormatting.payment($0, symbol: "USDC"))
            }
        }
        applyRoute(of: quote, asset: asset, to: &data)
        return data
    }

    /// The SDK's slippage where a quote names none
    private static let defaultSlippage = 0.05

    /// An order paid through a route gets what its swap delivers, so the review shows the least the position gets, which the
    /// order is held to
    private static func applyRoute(of quote: ApiPerpsQuote, asset: ApiPerpsAsset, to data: inout PerpsOrderReviewDisplayData) {
        guard let route = quote.route, let coin = quote.swapDeposit?.symbol else { return }
        let isIncrease = quote.kind == "increase"
        if let notional = route.minimum?.notional {
            let least = PerpsFormatting.positionMoney(notional)
            data.positionSize = (isIncrease ? "≥ " + least : least + " – " + data.positionSize).leftToRightIsolated
        }
        if isIncrease, let collateral = route.minimum?.collateral {
            data.margin = PerpsFormatting.centsBaseCurrency(collateral)
            data.isLeastMargin = true
        }
        let delivered = decimal(route.quote.toAmount)
        let reserve = delivered.flatMap { delivered in decimal(route.quote.spendAmount).map { delivered - $0 } } ?? 0
        let makeNotice = isIncrease ? L10n.futuresRouteIncreaseNotice : L10n.futuresRouteNotice
        data.route = .init(
            delivery: PerpsFormatting.quantity(route.quote.toAmount, symbol: coin),
            gasReserve: reserve > 0 ? PerpsFormatting.quantity(NSDecimalNumber(decimal: reserve).stringValue, symbol: coin) : nil,
            gasReserveHint: L10n.futuresRouteGasReserveHint(coin: coin),
            sizeHint: L10n.futuresRouteSizeHint(to: coin),
            notice: makeNotice(route.symbol.leftToRightIsolated, coin.leftToRightIsolated, asset.symbol.leftToRightIsolated,
                               PerpsFormatting.slippage(quote.slippage ?? defaultSlippage))
        )
    }

    /// What the wallet lacks of the token for the swap of a route, which the SDK leaves to the app to check. Nil when it
    /// holds enough, its balance is unknown or no route pays.
    public static func routeShortfall(_ quote: ApiPerpsQuote, available: String?) -> String? {
        guard let route = quote.route, let held = decimal(available), let required = decimal(route.amountIn), required > held else { return nil }
        return PerpsFormatting.depositShortfall(required: route.amountIn, available: available, symbol: route.symbol)
            ?? L10n.notEnoughSymbol(symbol: route.symbol)
    }

    /// Whether a renewed quote takes no more of the token and promises no less than the review showed, so the confirmation can
    /// go on with it. A quote without a route has no such terms to keep.
    public static func keepsRouteTerms(of reviewed: ApiPerpsQuote, in renewed: ApiPerpsQuote) -> Bool {
        guard reviewed.route != nil || renewed.route != nil else { return true }
        guard let before = reviewed.route, let after = renewed.route, before.tokenId == after.tokenId,
              let spent = decimal(before.amountIn), let spends = decimal(after.amountIn),
              let promised = decimal(before.minimum?.depositAmount), let promises = decimal(after.minimum?.depositAmount) else { return false }
        return spends <= spent && promises >= promised
    }

    /// The network fee of the swap a route starts with, which the wallet's own native coin pays. The fee of the deposit comes
    /// out of what the swap delivers.
    private static func routeSwapFee(
        _ quote: ApiPerpsQuote, coinPriceUsd: (_ tokenId: String) -> Double?
    ) -> ApiPerpsQuote.OpenPayment.NetworkFee? {
        guard let chain = quote.swapDeposit.flatMap({ ApiChain(rawValue: $0.blockchain) }), !isUnsupported(chain),
              let amount = quote.route?.quote.networkFee(chain: chain.rawValue) else { return nil }
        let coin = chain.nativeToken
        return .init(amount: amount, symbol: coin.symbol, tokenId: coin.tokenId,
                     requiredBalance: String(amountValue(amount, digits: coin.decimals)),
                     canHideIfCovered: isSmallNetworkFee(amount, priceUsd: coinPriceUsd(coin.tokenId)))
    }

    /// The form hides a network fee below $0.50 that the wallet covers, as the SDK marks it for an order without a route
    private static func isSmallNetworkFee(_ amount: String, priceUsd: Double?) -> Bool {
        guard let amount = decimal(amount), let priceUsd, priceUsd > 0 else { return false }
        return amount * Decimal(priceUsd) < 0.5
    }

    /// The network fee of the deposit of an increase, with that of the swap a route starts with, both in the same native coin
    private static func increaseNetworkFee(_ quote: ApiPerpsQuote) -> String? {
        // Review shows a fee of any size
        let swapFee = routeSwapFee(quote, coinPriceUsd: { _ in nil })
        guard let symbol = swapFee?.symbol ?? quote.originNetworkFee?.symbol else { return nil }
        let total = [swapFee?.amount, quote.originNetworkFee?.amount].compactMap { decimal($0) }.reduce(0, +)
        return PerpsFormatting.tokenEstimate(NSDecimalNumber(decimal: total).stringValue, symbol: symbol)
    }

    public static func receipt(fill: ApiPerpsFill, asset: ApiPerpsAsset) -> PerpsPositionReceiptDisplayData {
        let pnl = PerpsFormatting.baseCurrencyProfitLoss(fill.realizedPnl, isRounded: true)
        let receivedAmount = fill.eventKind == .closed && fill.withdrawal?.status == "completed" ? fill.withdrawal?.receivedAmount : nil
        let outcome = PerpsPositionOutcome(invested: PerpsFormatting.investedText(fill.collateralBefore),
                                          closingValue: PerpsFormatting.positionMoney(receivedAmount), entryPrice: PerpsFormatting.price(fill.entryPrice, sizeDecimals: asset.szDecimals),
                                          exitPrice: PerpsFormatting.price(fill.px, sizeDecimals: asset.szDecimals), profitLoss: pnl, heldDuration: heldDuration(fill),
                                          closingValueAmount: PerpsFormatting.baseCurrency(receivedAmount))
        let previous = PerpsPositionChange(margin: PerpsFormatting.centsBaseCurrency(fill.collateralBefore),
                                          positionSize: PerpsFormatting.positionMoney(fill.resolvedNotionalBefore),
                                          liquidationPrice: nil)
        let event: PerpsPositionReceiptDisplayData.Event = switch fill.eventKind {
        case .liquidated: .liquidated(outcome)
        case .closed: .closed(outcome)
        case .reduced: .reduced(previous, profitLoss: pnl, entryPrice: PerpsFormatting.price(fill.entryPrice, sizeDecimals: asset.szDecimals))
        case .increased: .increased(previous)
        case .opened: .opened
        }
        let positionSize = fill.eventKind.endsPosition ? fill.resolvedNotionalBefore : fill.resolvedNotionalAfter
        var data = PerpsPositionReceiptDisplayData(token: PerpsFormatting.token(asset), direction: fill.positionSide,
                     // With its cents, as Invested
                     leverage: fill.leverage ?? 0,
                     margin: PerpsFormatting.centsBaseCurrency(fill.eventKind.endsPosition ? fill.realizedPnl : fill.collateralAfter),
                     timestamp: fill.time, positionSize: PerpsFormatting.positionMoney(positionSize), price: PerpsFormatting.price(fill.px, sizeDecimals: asset.szDecimals),
                     paymentAmount: fill.deposit.map { PerpsFormatting.payment($0.grossAmount, symbol: "USDC") }
                        ?? fill.withdrawal.map { $0.status == "completed" ? PerpsFormatting.payment($0.receivedAmount, symbol: "USDC") : "—" } ?? "—",
                     fee: PerpsFormatting.payment(fill.receiptFees?.total ?? fill.fee, symbol: fill.feeToken),
                     transferID: fill.deposit?.txHash ?? fill.withdrawal?.txHash, event: event)
        if fill.status == "failed" { data.status = .failed(lang("Failed")) }
        data.isPartialLiquidation = fill.isPartialLiquidation == true
        if fill.deposit?.txHash != nil, let chain = fill.deposit?.chain.flatMap(ApiChain.init(rawValue:)) {
            data.transferChain = chain
        }
        let tradeSize = PerpsFormatting.centsBaseCurrency(fill.notional)
        if tradeSize.optionalAmount != nil, tradeSize.amount >= 0 {
            if !fill.eventKind.endsPosition, data.margin.optionalAmount == nil {
                data.summaryTradeSize = tradeSize
            }
            if PerpsFormatting.baseCurrency(positionSize).optionalAmount == nil {
                data.positionSize = PerpsFormatting.positionMoney(fill.notional)
                data.isTradeSize = true
            }
        }
        if let fees = fill.receiptFees { data.feeRows = feeRows(fees) }
        return data
    }

    public static func receipt(margin: ApiPerpsMarginTopUp, asset: ApiPerpsAsset) -> PerpsPositionReceiptDisplayData {
        let completed = margin.status == "completed"
        let before = margin.collateralBefore
        let after = completed ? margin.collateralAfter : nil
        let value = PerpsFormatting.centsBaseCurrency(after ?? before)
        var data = PerpsPositionReceiptDisplayData(token: PerpsFormatting.token(asset), direction: margin.side,
            leverage: margin.leverage, margin: value, timestamp: margin.timestamp, positionSize: "", price: "",
            paymentAmount: PerpsFormatting.payment(margin.marginAmount, symbol: "USDC"), fee: "",
            event: .marginChange(previous: after == nil ? nil : PerpsFormatting.centsBaseCurrency(before),
                                 isRemoval: margin.kind == "marginRemoval"))
        data.status = switch margin.status {
        case "completed": .completed
        case "failed": .failed(lang("Failed"))
        case "unknown": .attention(lang("PerpsExecutionUnknown"))
        default: .pending
        }
        return data
    }

    public static func receipt(operation: ApiPerpsOperation, asset: ApiPerpsAsset,
                               fill: ApiPerpsFill? = nil) -> PerpsPositionReceiptDisplayData? {
        if let fill, fill.status == "failed", operation.state != "failed" {
            return receipt(fill: fill, asset: asset)
        }
        guard let quote = operation.reviewedQuote else { return nil }
        if operation.isMarginChange {
            let amount = quote.marginTopUp?.amount ?? quote.paymentAmount
            let after = decimal(quote.equity).flatMap { equity in
                decimal(amount).map { NSDecimalNumber(decimal: operation.kind == "marginRemoval" ? equity - $0 : equity + $0).stringValue }
            }
            let margin = ApiPerpsMarginTopUp(kind: operation.kind, activityId: operation.activityId ?? operation.id, assetId: operation.assetId,
                side: quote.side, marginAmount: amount, leverage: quote.leverage, collateralBefore: quote.equity,
                collateralAfter: after, status: operation.state, timestamp: operation.createdAt)
            var data = receipt(margin: margin, asset: asset)
            if let fees = quote.estimatedFees {
                data.fee = PerpsFormatting.payment(fees.total, symbol: "USDC")
                data.feesAreEstimated = true
            }
            return data
        }
        let position = operation.receiptPosition
        let isClose = operation.kind == "close"
        let partialFill = operation.error == "PerpsPartialFill"
        let withdrawalRejected = operation.isWithdrawalRejected
        let canUseEstimate = !partialFill && !withdrawalRejected && ["running", "completed"].contains(operation.state)
        let settledFees = operation.receiptDetails?.fees ?? fill?.receiptFees
        let receivedAmount: String? = if let withdrawal = fill?.withdrawal {
            withdrawal.status == "completed" ? withdrawal.receivedAmount : nil
        } else {
            operation.receiptDetails?.receiveAmount
        }
        let price = (fill?.px ?? operation.averagePrice).map { PerpsFormatting.price($0, sizeDecimals: asset.szDecimals) } ?? "—"
        // A reduction that sold the reviewed size leaves the reviewed amount invested. The journal adds profit or loss.
        let sizeAfter = decimal(fill?.resolvedSizeAfter).map { abs($0) }
        let reducedCollateral = operation.kind == "reduce" && sizeAfter != nil && sizeAfter == decimal(quote.size) ? quote.estimatedCollateral : nil
        let journalCollateralBefore = reducedCollateral == nil ? fill?.collateralBefore : nil
        let previous = PerpsPositionChange(margin: PerpsFormatting.centsBaseCurrency(journalCollateralBefore ?? quote.previousCollateral),
            positionSize: PerpsFormatting.positionMoney(fill?.resolvedNotionalBefore ?? quote.previousNotional),
            liquidationPrice: nil)
        var pnl = PerpsFormatting.baseCurrencyProfitLoss(fill?.realizedPnl, isRounded: true)
        if isClose, fill == nil, canUseEstimate, let profitLoss = quote.profitLoss {
            pnl = PerpsFormatting.baseCurrencyProfitLoss(profitLoss, isRounded: true)
        }
        let event: PerpsPositionReceiptDisplayData.Event
        switch operation.kind {
        case "increase": event = .increased(previous)
        case "reduce": event = .reduced(previous, profitLoss: pnl, entryPrice: PerpsFormatting.price(fill?.entryPrice ?? quote.entryPrice, sizeDecimals: asset.szDecimals))
        case "leverage": event = .leverageChanged
        case "close": event = .closed(.init(invested: PerpsFormatting.investedText(fill?.collateralBefore ?? quote.previousCollateral),
            closingValue: PerpsFormatting.positionMoney(receivedAmount),
            entryPrice: PerpsFormatting.price(fill?.entryPrice ?? quote.entryPrice, sizeDecimals: asset.szDecimals),
            exitPrice: price, profitLoss: pnl,
            heldDuration: fill.flatMap { heldDuration($0) }, closingValueAmount: PerpsFormatting.baseCurrency(receivedAmount)))
        default: event = .opened
        }
        var data = PerpsPositionReceiptDisplayData(token: PerpsFormatting.token(asset),
            direction: fill?.positionSide ?? quote.side, leverage: fill?.leverage ?? quote.leverage,
            // With its cents, as Invested
            margin: PerpsFormatting.centsBaseCurrency(isClose ? fill?.realizedPnl ?? (canUseEstimate ? quote.profitLoss : nil)
                : reducedCollateral ?? fill?.collateralAfter ?? position?.collateral ?? (canUseEstimate ? quote.estimatedCollateral ?? quote.collateral : nil)),
            timestamp: fill?.time ?? operation.createdAt,
            positionSize: isClose ? PerpsFormatting.positionMoney(fill?.resolvedNotionalBefore ?? quote.previousNotional)
                : (fill?.resolvedNotionalAfter ?? position?.raw.positionValue).map { PerpsFormatting.positionMoney($0) }
                    ?? (canUseEstimate ? PerpsFormatting.positionMoney(quote.notional) : "—"),
            price: price,
            paymentAmount: isClose || operation.kind == "reduce"
                ? receivedAmount.map { PerpsFormatting.payment($0, symbol: "USDC") } ?? "—"
                : PerpsFormatting.payment(fill?.deposit?.grossAmount ?? quote.chargedAmount, symbol: "USDC"),
            fee: settledFees.map { formatUsdcFee($0.total) }
                ?? fill.map { PerpsFormatting.payment($0.fee, symbol: $0.feeToken) }
                ?? (canUseEstimate ? quote.estimatedFees.map { formatUsdcFee($0.total) } : nil) ?? lang("PerpsFeesAtExecution"),
            transferID: fill?.deposit?.txHash ?? fill?.withdrawal?.txHash ?? operation.depositTxHash, event: event)
        if fill?.withdrawal?.txHash == nil {
            let chainName = fill?.deposit?.txHash != nil ? fill?.deposit?.chain : operation.depositChain
            if let chainName, let chain = ApiChain(rawValue: chainName) { data.transferChain = chain }
        }
        if let fees = settledFees {
            data.feeRows = feeRows(fees)
        } else if canUseEstimate, let fees = quote.estimatedFees {
            data.feeRows = feeRows(fees)
            data.feesAreEstimated = true
        }
        if let details = operation.receiptDetails {
            data.remainingCollateral = positiveRemainder(details.remainingCollateral)
            if let slippage = details.slippage, let reviewedPrice = details.reviewedPrice {
                data.slippage = .init(value: PerpsFormatting.fillSlippage(slippage), reviewedPrice: PerpsFormatting.price(reviewedPrice, sizeDecimals: asset.szDecimals))
            }
        } else if canUseEstimate {
            data.remainingCollateral = positiveRemainder(quote.estimatedRemainingCollateral)
        }
        switch operation.state {
        case "running" where isClose && quote.withdrawToWallet == false:
            data.status = .pending
        case "running":
            data.status = partialFill ? .attention(lang("PerpsPartialFill"))
                : ["deposit", "trade", "withdrawal"].contains(operation.stage) ? .submitted : .pending
        case "failed": data.status = .failed(PerpsFormatting.errorMessage(operation.error))
        case "partial": data.status = .attention(lang("PerpsWithdrawalPending"))
        case "completed":
            data.status = withdrawalRejected ? .attention(PerpsFormatting.errorMessage(operation.error))
                : partialFill ? .attention(lang("PerpsPartialFill")) : .completed
        default: data.status = .attention(lang("PerpsExecutionUnknown"))
        }
        return data
    }

    public static func leverageEstimate(_ estimate: ApiPerpsLeverageEstimate, sizeDecimals: Int? = nil) -> PerpsOrderDisplayData.LeverageEstimate {
        .init(leverage: estimate.leverage, liquidationPrice: estimate.liquidationPrice.map { PerpsFormatting.price($0, sizeDecimals: sizeDecimals) })
    }

    private static func leverageEstimate(_ quote: ApiPerpsQuote, sizeDecimals: Int) -> PerpsOrderDisplayData.LeverageEstimate {
        .init(leverage: quote.leverage,
              liquidationPrice: (quote.estimatedLiquidationPrice ?? (quote.kind == "unchanged" ? quote.liquidationPrice : nil))
                .map { PerpsFormatting.price($0, sizeDecimals: sizeDecimals) })
    }

    private static func orderFee(_ quote: ApiPerpsQuote) -> String? {
        // An order paid from the Hyperliquid balance or through Near Intents crosses no bridge.
        let isBridged = quote.funding != .balance && quote.funding?.isSwap != true
        if let fees = quote.estimatedFees { return isBridged ? fees.total : fees.trading }
        return isBridged ? quote.bridgeFee : nil
    }

    /// The Bridge Fee of a withdrawal of a reduce's or close's proceeds, which its passcode shows as no review comes
    /// before it: the fee its order was reviewed with, or else the one a withdrawal of the balance costs now
    public static func releasedWithdrawalFee(_ operation: ApiPerpsOperation?, preview: ApiPerpsBalanceWithdrawalPreview?) -> String? {
        (operation?.reviewedQuote?.bridgeFee ?? preview?.bridgeFee).map(formatUsdcFee)
    }

    private static func formatUsdcFee(_ amount: String) -> String {
        PerpsFormatting.payment(amount, symbol: "USDC")
    }

    /// Gas in the deposit's origin network, absent when the quote does not deposit. With `shouldRoundUsdc`, the
    /// paymaster's fee in USDC reads to the cent, as the order form reads the transfer beside it.
    private static func networkFee(_ quote: ApiPerpsQuote, shouldRoundUsdc: Bool = false) -> String? {
        func usdcFee(_ amount: String) -> String {
            shouldRoundUsdc ? PerpsFormatting.positionMoney(amount, symbol: usdc.symbol) : PerpsFormatting.tokenEstimate(amount, symbol: usdc.symbol)
        }
        if let fee = quote.openPayment?.networkFee {
            return fee.tokenId == usdc.tokenId ? usdcFee(fee.amount) : PerpsFormatting.tokenEstimate(fee.amount, symbol: fee.symbol)
        }
        if let fee = quote.openPayment?.fee { return PerpsFormatting.tokenEstimate(fee.amount, symbol: fee.symbol) }
        if let fee = quote.originNetworkFee { return PerpsFormatting.tokenEstimate(fee.amount, symbol: fee.symbol) }
        if let amount = quote.estimatedNetworkFeeUsdc { return usdcFee(amount) }
        if let usd = quote.estimatedNetworkFeeUsd { return PerpsFormatting.payment(usd) }
        if let eth = quote.estimatedNetworkFeeEth { return PerpsFormatting.tokenEstimate(eth, symbol: ApiToken.ETH.symbol) }
        // A deposit pays gas even when the SDK could not estimate it; the Hyperliquid balance pays none.
        let deposits = quote.funding != .balance && quote.funding?.isSwap != true
            && quote.receiveStatus != .pending && (Decimal(string: quote.paymentAmount) ?? 0) > 0
        return deposits ? "—" : nil
    }

    private static func formatWithdrawalFee(_ quote: ApiPerpsBalanceWithdrawalQuote) -> String {
        guard let bridgeFee = Decimal(string: quote.bridgeFee),
              let firstTransferFee = Decimal(string: quote.firstTransferFee ?? "0") else { return "—" }
        return formatUsdcFee(NSDecimalNumber(decimal: bridgeFee + firstTransferFee).stringValue)
    }

    private static func fundingRate(_ asset: ApiPerpsAsset) -> String? {
        asset.context.fundingPercent.flatMap { Decimal(string: $0) }.map {
            $0.formatted(.number.locale(.forNumberFormatters).precision(.fractionLength(0...6))) + "%"
        }
    }

    private static func positiveRemainder(_ amount: String?) -> String? {
        guard let amount, let value = Decimal(string: amount), value > 0 else { return nil }
        return PerpsFormatting.payment(amount, symbol: "USDC")
    }

    private static func feeRows(_ fees: ApiPerpsFees) -> [PerpsFeeRow] {
        var rows: [PerpsFeeRow] = []
        if let exchange = fees.exchange, let service = fees.service {
            rows += [.init(id: "exchange", title: lang("PerpsExchangeFee"), value: formatUsdcFee(exchange)),
                     .init(id: "service", title: lang("PerpsServiceFee"), value: formatUsdcFee(service))]
        } else {
            rows.append(.init(id: "trading", title: lang("Trading Fee"), value: formatUsdcFee(fees.trading)))
        }
        rows.append(.init(id: "bridge", title: lang("PerpsBridgeFee"), value: fees.bridge.map(formatUsdcFee) ?? "—"))
        if let firstTransfer = fees.firstTransfer {
            rows.append(.init(id: "firstTransfer", title: lang("PerpsFirstWithdrawalFee"), value: formatUsdcFee(firstTransfer)))
        }
        if fees.bridge != nil {
            rows.append(.init(id: "total", title: lang("PerpsTotalFees"), value: formatUsdcFee(fees.total)))
        }
        return rows
    }

    private static func heldDuration(_ fill: ApiPerpsFill) -> String? {
        guard let openedAt = fill.positionOpenedAt, openedAt <= fill.time else { return nil }
        return duration(seconds: Double(fill.time - openedAt) / 1000, units: [.day, .hour, .minute])
    }

    private static func duration(seconds: Double, units: NSCalendar.Unit) -> String? {
        let formatter = DateComponentsFormatter()
        var calendar = LocalizationSupport.shared.calendar
        calendar.locale = LocalizationSupport.shared.locale
        formatter.calendar = calendar
        formatter.allowedUnits = units
        formatter.maximumUnitCount = 2
        formatter.unitsStyle = .abbreviated
        return formatter.string(from: seconds)
    }
}
