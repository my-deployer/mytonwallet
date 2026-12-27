import UIKit
import WalletContext
import WalletCore

/// One futures trade as listed in the account and market activity.
public struct PerpsTradeActivity: Identifiable {
    private enum DateValue {
        case text(String)
        case timestamp(Date)
    }

    public let id: String
    public var event: ApiPerpsFillEvent
    public var title: String
    /// Direction with the leverage the trade used, when the venue reports it.
    public var badge: String
    /// The side of the position, whose chart the icon of a trade of a short one shows falling
    private var positionSide: ApiPerpsPositionSide?
    private let dateValue: DateValue
    /// Time alone in a list grouped by day, as under its date header; the date too in a short list without headers
    public var timestampDisplayMode: ActivityTimestampDisplayMode = .timeOnly
    public var date: String { formatDate(relativeTo: .now) }
    /// When the trade was made, which a list orders its rows and groups its days by
    public var time: Date? {
        if case .timestamp(let time) = dateValue { time } else { nil }
    }
    public var amount: PerpsValue
    public var detail: String
    /// An order that failed, which made no trade.
    public private(set) var isFailed = false
    /// Set for an order or withdrawal the SDK runs as a long operation: a clock while it runs, a cross once it stopped
    public private(set) var operationStatus: ActivityAccessoryStatus?
    /// Where to look, in place of a status, for an operation that stopped where what it did may have gone through
    public private(set) var note: String?
    /// A reduction that a liquidation forced, which leaves the rest of the position open.
    public private(set) var isPartialLiquidation = false
    /// What the row's icon shows
    public private(set) var glyph: PerpsActivityGlyph
    /// The trade the history lists for the order, which `merge` lists in its place
    private var tradeId: String?
    /// How the order sent its proceeds to the wallet no further, once its trade went through
    private var withdrawalStop: PerpsWithdrawalStop?

    public init(id: String, event: ApiPerpsFillEvent, title: String, badge: String, date: String,
                amount: PerpsValue, detail: String) {
        self.id = id
        self.event = event
        self.title = title
        self.badge = badge
        self.dateValue = .text(date)
        self.amount = amount
        self.detail = detail
        glyph = PerpsActivityGlyph(event: event)
    }

    public init(fill: ApiPerpsFill, asset: ApiPerpsAsset) {
        let symbol = asset.symbol
        let didFail = fill.status == "failed"
        id = fill.id
        event = fill.eventKind
        positionSide = fill.positionSide
        title = switch fill.eventKind {
        case .reduced where fill.isPartialLiquidation == true: L10n.perpsActivityPartiallyLiquidated(asset: symbol)
        case .liquidated: L10n.perpsActivityLiquidated(asset: symbol)
        case let kind: Self.orderTitle(event: kind, phase: didFail ? .failed : .completed, asset: symbol)
        }
        badge = Self.badge(side: fill.positionSide, leverage: fill.leverage)
        isPartialLiquidation = fill.isPartialLiquidation == true
        glyph = PerpsActivityGlyph(event: fill.eventKind, isPartialLiquidation: isPartialLiquidation)
        if didFail {
            // As a failed swap and a stopped operation: the trade's own icon in red with a cross in the corner, and "Failed"
            // before the date. What it was to trade, with no caption, as on Android and Classic, unless the order of this
            // app it failed for tells more (`merge`).
            let notional = fill.notional.flatMap(Double.init) ?? 0
            amount = .init(notional > 0 ? PerpsFormatting.positionMoney(fill.notional) : "")
            detail = ""
            isFailed = true
            operationStatus = .failed
        } else {
            // What a trade put in, as its receipt shows it, where the journal knows the collateral before and after it; the
            // venue alone records only the traded notional
            let invested = Self.invested(fill)
            if fill.eventKind.realizesProfitLoss {
                (amount, detail) = Self.profitLoss(fill.realizedPnl)
            } else if let invested {
                amount = .init(PerpsFormatting.investedText(invested))
                detail = lang("Invested")
            } else {
                amount = .init(PerpsFormatting.positionMoney(fill.notional))
                detail = lang("Trade Size")
            }
        }
        dateValue = .timestamp(Date(timeIntervalSince1970: Double(fill.time) / 1000))
    }

    /// An order or withdrawal that runs as a long operation, or stopped. Once it completed, nil unless it stands in for
    /// its trade, which Activity hasn't listed yet. As a swap in progress or failed, it has the badge its trade has, with a
    /// clock or a cross in the corner of its icon and the status before the date, and its trade's title (`orderTitle`).
    /// One that stopped where what it did may have gone through reads as under way, with neither, and tells where to look
    /// in place of the status. A close or reduce that traded and then stopped did so at withdrawing its proceeds, so its
    /// row is the close that happened, which tells the stop (`mark`).
    /// `quote` is the quote the user reviewed for the order.
    init?(operation: ApiOperation, display: OperationDisplayData, symbol: String?, isStandIn: Bool, quote: ApiPerpsQuote? = nil) {
        guard let order = operation.order else { return nil }
        // What may have gone through neither runs nor failed: it reads as under way, with a note on where to look
        let isOutcomeUnknown = display.phase == .failed && OperationDisplayAdapter.isOutcomeUnknown(operation)
        let withdrawalStop = operation.perpsWithdrawalStop
        switch display.phase {
        case .inProgress, .needsAction: operationStatus = .pendingTrusted
        case .failed where withdrawalStop != nil: break
        case .failed where isOutcomeUnknown: note = display.status
        case .failed: operationStatus = .failed
        case .completed:
            guard isStandIn else { return nil }
            operationStatus = nil
        }
        id = operation.id
        positionSide = order.side.flatMap(ApiPerpsPositionSide.init(rawValue:))
        // Filled only in part, so its trade alone tells what it did
        let isPartialFill = display.phase == .completed && order.result?.isPartialFill == true
        event = switch order.kind {
        case "open": .opened
        case "increase", "marginTopUp": .increased
        // A close filled in part left the position open, as a reduce does
        case "close" where !isPartialFill: .closed
        default: .reduced
        }
        let asset = symbol ?? order.assetId
        let isWithdrawal = order.kind == "withdraw"
        // A leverage change paid from the wallet makes no trade, and reads as in the wallet feed
        let isLeverage = order.kind == "leverage"
        glyph = isWithdrawal ? .withdrawal : isLeverage ? .leverage : PerpsActivityGlyph(event: event)
        if isWithdrawal {
            title = lang("Futures Withdrawal")
            badge = ""
        } else if isLeverage {
            title = lang("$futures_operation_leverage")
            badge = positionSide.map { Self.badge(side: $0, leverage: order.leverage) } ?? ""
        } else {
            let phase: OperationDisplayData.Phase = withdrawalStop != nil ? .completed : isOutcomeUnknown ? .inProgress : display.phase
            title = Self.orderTitle(event: event, phase: phase, asset: asset)
            badge = positionSide.map { Self.badge(side: $0, leverage: order.leverage) } ?? ""
        }
        // A withdrawal or a leverage change moves USDC, which it shows in USDC. What an opening or an increase is to put in,
        // as the review expected it, with its cents, and what a close is to realize, as the review expected it, also when
        // it failed or its proceeds then didn't reach the wallet, so its row keeps the figure it had while it ran, as on
        // Android and Classic. The review of a reduce tells the whole position's profit or loss, which isn't the reduce's,
        // as on Android. One filled in part shows nothing until its trade tells what it did, and a close that failed with
        // no review shows nothing either: what it was to send to the wallet never came.
        let isInvesting = order.kind == "open" || order.kind == "increase"
        let didFail = display.phase == .failed && withdrawalStop == nil && !isOutcomeUnknown
        if order.isMarginChange {
            title = Self.marginTitle(isRemoval: order.kind == "marginRemoval", completed: display.phase == .completed) + " · " + asset
            amount = .init(PerpsFormatting.investedText(order.amount))
            detail = ""
        } else if isPartialFill {
            amount = .init("")
            detail = ""
        } else if isWithdrawal || isLeverage {
            amount = .init(PerpsFormatting.payment(isWithdrawal ? order.withdrawalAmount ?? order.amount : order.amount, symbol: "USDC"))
            detail = ""
        } else if isInvesting {
            amount = .init(PerpsFormatting.investedText(order.amount))
            detail = lang("Invested")
        } else if order.kind == "close", let expected = quote?.profitLoss {
            (amount, detail) = Self.profitLoss(expected, isEstimate: true)
        } else if order.kind == "close", didFail {
            amount = .init("")
            detail = ""
        } else {
            amount = .init(PerpsFormatting.positionMoney(order.amount))
            detail = ""
        }
        dateValue = .timestamp(Date(timeIntervalSince1970: Double(operation.createdAt) / 1000))
        if let withdrawalStop { mark(withdrawalStop) }
    }

    /// A close or reduce whose proceeds then didn't reach the wallet, marked as failed beside its trade, or telling where to
    /// look when the withdrawal may have gone through, as on Classic and Android
    mutating func mark(_ stop: PerpsWithdrawalStop) {
        withdrawalStop = stop
        switch stop {
        case .failed:
            operationStatus = .failed
            note = lang("PerpsWithdrawalFailedTitle")
        case .uncertain:
            operationStatus = nil
            note = lang("$operation_check_activity")
        }
    }

    /// A perps row of the wallet feed, as Futures lists its trade: from the trade of the Futures history once it has loaded,
    /// which carries the result after fees and what the trade put in, else from what the row knows, as an order under way
    /// shows. `order` is the order the row paid for, which an opening or an increase under way takes what it is to put in
    /// from. A bare transfer belongs to no position, so it has none. `withdrawalStop` tells how a close or reduce sent its
    /// proceeds to the wallet no further (`PerpsStore.withdrawalStop`).
    public static func make(walletActivity activity: ApiFuturesActivity, fill: ApiPerpsFill?, asset: ApiPerpsAsset?,
                            order: ApiOperation.PerpsOrder? = nil, quote: ApiPerpsQuote? = nil,
                            withdrawalStop: PerpsWithdrawalStop? = nil) -> PerpsTradeActivity? {
        guard let operation = activity.operation, let side = ApiPerpsPositionSide(rawValue: operation.side) else { return nil }
        let status: ActivityAccessoryStatus? = activity.isPending ? .pendingTrusted : activity.isError ? .failed : nil
        // A trade under way reads in the present, and one that failed as what didn't happen, as on Classic
        let phase: OperationDisplayData.Phase = activity.isPending ? .inProgress : activity.isError ? .failed : .completed
        let symbol = asset?.symbol ?? operation.assetTicker
        if let fill, let asset {
            var trade = PerpsTradeActivity(fill: fill, asset: asset)
            // The money of a trade that has filled may still be on its way to the wallet
            if let status {
                trade.operationStatus = status
                if trade.glyph.isTrade {
                    trade.title = orderTitle(event: trade.event, phase: phase, asset: asset.symbol)
                }
            }
            if let withdrawalStop, !trade.isFailed { trade.mark(withdrawalStop) }
            return trade
        }
        let (event, title): (ApiPerpsFillEvent, String) = switch operation.kind {
        case "open": (.opened, orderTitle(event: .opened, phase: phase, asset: symbol))
        case "increase": (.increased, orderTitle(event: .increased, phase: phase, asset: symbol))
        case "close": (.closed, orderTitle(event: .closed, phase: phase, asset: symbol))
        case "liquidate": (.liquidated, L10n.perpsActivityLiquidated(asset: symbol))
        // A leverage change adds no trade, and its margin goes the way an increase's does
        case "leverage" where operation.isMarginTopUp == true: (.increased, activity.title + " · " + symbol)
        case "leverage": (.increased, activity.title)
        default: (.reduced, orderTitle(event: .reduced, phase: phase, asset: symbol))
        }
        let isLeverage = operation.kind == "leverage" && operation.isMarginTopUp != true
        // A swap pays in the origin token. The amount added to the position is its USDC credit.
        let transfer = if operation.isMarginTopUp == true, let credit = activity.deposit?.creditedAmount {
            PerpsFormatting.investedText(credit)
        } else if isLeverage {
            PerpsFormatting.payment(activity.amount, symbol: "USDC")
        } else {
            PerpsFormatting.roundedBaseCurrencyText(activity.amount)
        }
        var row = PerpsTradeActivity(
            id: activity.id, event: event, glyph: isLeverage ? .leverage : PerpsActivityGlyph(event: event),
            title: title, badge: badge(side: side, leverage: operation.leverage),
            time: Date(timeIntervalSince1970: Double(activity.timestamp) / 1000),
            amount: .init(activity.hasWalletLeg ? transfer : ""), operationStatus: status
        )
        // Its icon falls for a short position, as the trade's does
        row.positionSide = side
        // An opening or an increase under way shows what it is to put in: as the review expected it, else what the deposit
        // credited after the bridge fee, else the transfer
        if activity.isPending, operation.kind == "open" || operation.kind == "increase" {
            row.amount = .init(PerpsFormatting.investedText(order?.amount ?? activity.deposit?.creditedAmount ?? activity.amount))
            row.detail = lang("Invested")
        }
        // A close under way shows what it is to realize, as the review expected it, until its trade comes. The review of a
        // reduce tells the whole position's profit or loss, which isn't the reduce's, as on Android.
        if activity.isPending, operation.kind == "close", let expected = quote?.profitLoss {
            (row.amount, row.detail) = profitLoss(expected, isEstimate: true)
        }
        if let withdrawalStop { row.mark(withdrawalStop) }
        return row
    }

    private init(id: String, event: ApiPerpsFillEvent, glyph: PerpsActivityGlyph, title: String, badge: String, time: Date,
                 amount: PerpsValue, operationStatus: ActivityAccessoryStatus?) {
        self.id = id
        self.event = event
        self.glyph = glyph
        self.title = title
        self.badge = badge
        dateValue = .timestamp(time)
        self.amount = amount
        detail = ""
        self.operationStatus = operationStatus
        isFailed = operationStatus == .failed
    }

    /// The account's Futures orders and withdrawals that run as long operations or stopped, newest first, which
    /// Activity lists among the trades by time (`merge`). `assetId` keeps those of one market.
    @MainActor public static func makeOperations(accountId: String, assetId: String? = nil,
                                                 perps: PerpsStore = .shared) -> [PerpsTradeActivity] {
        let hidesAmounts = AppStorageHelper.isSensitiveDataHidden
        let recorded = OperationsStore.shared.operations[accountId] ?? []
        let settled = Set(recorded.compactMap { operation -> String? in
            guard let order = operation.order, order.isMarginChange, !operation.canContinueUnattended else { return nil }
            return order.activityId
        })
        let margins = (perps.marginTopUps[accountId] ?? []).filter {
            (assetId == nil || $0.assetId == assetId) && ($0.status != "pending" || !settled.contains($0.activityId))
        }
        let ids = Set(margins.map(\.activityId))
        let operations: [PerpsTradeActivity] = recorded
            .filter {
                // The swap before an unsent order did spend, which only the operation of the whole route tells
                OperationDisplayAdapter.isPerpsOrder($0) && !($0.order?.route != nil && $0.error?.code == "not_sent")
                    && (assetId == nil || $0.order?.assetId == assetId)
            }
            .sorted { $0.createdAt > $1.createdAt }
            .compactMap { operation in
                let isMargin = operation.order?.isMarginChange == true
                if isMargin, let id = operation.order?.activityId, ids.contains(id) { return nil }
                guard let display = OperationDisplayAdapter.make(operation, hidesAmounts: hidesAmounts),
                      var row = PerpsTradeActivity(operation: operation, display: display,
                                                   symbol: operation.order.flatMap { perps.asset(id: $0.assetId)?.symbol },
                                                   isStandIn: isMargin || Self.isStandIn(operation, inMarket: assetId, perps: perps),
                                                   quote: perps.operations[operation.id]?.reviewedQuote) else { return nil }
                // An order lists as its trade once the history has it, as on Classic
                if let order = operation.order {
                    row.tradeId = perps.fill(accountId: accountId, activityId: order.activityId,
                                            orderId: order.result?.orderId.map(Int64.init), assetId: order.assetId)?.id
                }
                return row
            }
        return merge(operations, into: margins.map { PerpsTradeActivity(margin: $0, perps: perps) })
    }

    private static func marginTitle(isRemoval: Bool, completed: Bool) -> String {
        if isRemoval { return lang(completed ? "Margin Removed" : "Remove Margin") }
        return lang(completed ? "Margin Added" : "Add Margin")
    }

    @MainActor private init(margin: ApiPerpsMarginTopUp, perps: PerpsStore) {
        id = margin.id
        let isRemoval = margin.kind == "marginRemoval"
        event = isRemoval ? .reduced : .increased
        glyph = PerpsActivityGlyph(event: event)
        positionSide = margin.side
        let symbol = perps.asset(id: margin.assetId)?.symbol ?? margin.assetId
        title = Self.marginTitle(isRemoval: isRemoval, completed: margin.status == "completed") + " · " + symbol
        badge = Self.badge(side: margin.side, leverage: margin.leverage)
        amount = .init(PerpsFormatting.investedText(margin.marginAmount))
        detail = ""
        dateValue = .timestamp(Date(timeIntervalSince1970: Double(margin.timestamp) / 1000))
        isFailed = margin.status == "failed"
        if isFailed { operationStatus = .failed }
        if margin.status == "pending" { operationStatus = .pendingTrusted }
    }

    /// Activity's rows newest first by the time each shows, so an order that stopped stands among the trades as a failed
    /// swap stands among the transfers, rather than above them. Both lists come newest first. An order is its trade once the
    /// trades list it, which tells how the order's proceeds stopped, if they did, unless the history lists it as failed.
    public static func merge(_ operations: [PerpsTradeActivity], into trades: [PerpsTradeActivity]) -> [PerpsTradeActivity] {
        var trades = trades
        let operations = operations.filter { operation in
            guard let tradeId = operation.tradeId, let index = trades.firstIndex(where: { $0.id == tradeId }) else { return true }
            if let stop = operation.withdrawalStop, !trades[index].isFailed { trades[index].mark(stop) }
            // A failed trade did nothing to tell, so it keeps what its order's row showed: the margin it was to put in, or
            // the result its review expected
            if trades[index].isFailed, operation.operationStatus == .failed {
                trades[index].amount = operation.amount
                trades[index].detail = operation.detail
            }
            return false
        }
        var merged: [PerpsTradeActivity] = []
        merged.reserveCapacity(operations.count + trades.count)
        var index = trades.startIndex
        for operation in operations {
            while index < trades.endIndex, trades[index].sortTime > operation.sortTime {
                merged.append(trades[index])
                index += 1
            }
            merged.append(operation)
        }
        merged.append(contentsOf: trades[index...])
        return merged
    }

    /// A completed order stays listed until Activity reads its trade, and a sample, which makes none, stays for good
    @MainActor private static func isStandIn(_ operation: ApiOperation, inMarket assetId: String?, perps: PerpsStore) -> Bool {
        #if DEBUG
        if operation.id.hasPrefix("sample-") { return true }
        #endif
        return perps.isTradeAwaited(for: operation, inMarket: assetId)
    }

    // A row dated by text has no time and keeps after those that have one
    private var sortTime: Date { time ?? .distantPast }

    /// The collateral a trade added, when both sides of it are known and it added any. Only an open starts from nothing.
    private static func invested(_ fill: ApiPerpsFill) -> String? {
        let locale = Locale(identifier: "en_US_POSIX")
        let before = fill.collateralBefore ?? (fill.eventKind == .opened ? "0" : nil)
        guard let after = fill.collateralAfter.flatMap({ Decimal(string: $0, locale: locale) }),
              let before = before.flatMap({ Decimal(string: $0, locale: locale) }) else { return nil }
        let added = after - before
        return added > 0 ? "\(added)" : nil
    }

    /// As on Android and Classic. A hidden balance masks it along with the amount, as it tells the sign.
    /// A profit or a loss in the base currency with its caption, as a row reads it. A loss reads in the text color, as a sent
    /// transfer does, and a profit in green. One the review expects, until the trade tells the real one, is captioned as an
    /// estimate, as on Classic.
    private static func profitLoss(_ amount: String?, isEstimate: Bool = false) -> (value: PerpsValue, caption: String) {
        var value = PerpsFormatting.baseCurrencyProfitLoss(amount, isRounded: true)
        if value.tone == .negative { value.tone = .neutral }
        return (value, profitLossCaption(amount, isEstimate: isEstimate))
    }

    private static func profitLossCaption(_ amount: String?, isEstimate: Bool) -> String {
        guard let amount, let decimal = Decimal(string: amount) else { return lang("Profit and Loss") }
        if isEstimate { return lang(decimal < 0 ? "Est. Loss" : "Est. Profit") }
        return lang(decimal < 0 ? "Loss" : "Profit")
    }

    /// The title of an order's row, as a swap's: in the present while it runs or waits, and what didn't happen once it
    /// failed
    public static func orderTitle(event: ApiPerpsFillEvent, phase: OperationDisplayData.Phase, asset: String) -> String {
        switch (event, phase) {
        case (.opened, .inProgress), (.opened, .needsAction): L10n.perpsActivityOpening(asset: asset)
        case (.opened, .completed): L10n.perpsActivityOpened(asset: asset)
        case (.opened, .failed): L10n.perpsActivityOpenAction(asset: asset)
        case (.increased, .inProgress), (.increased, .needsAction): L10n.perpsActivityIncreasing(asset: asset)
        case (.increased, .completed): L10n.perpsActivityIncreased(asset: asset)
        case (.increased, .failed): L10n.perpsActivityIncreaseAction(asset: asset)
        case (.closed, .inProgress), (.closed, .needsAction): L10n.perpsActivityClosing(asset: asset)
        case (.closed, .completed): L10n.perpsActivityClosed(asset: asset)
        case (.closed, .failed): L10n.perpsActivityCloseAction(asset: asset)
        case (_, .inProgress), (_, .needsAction): L10n.perpsActivityReducing(asset: asset)
        case (_, .completed): L10n.perpsActivityReduced(asset: asset)
        case (_, .failed): L10n.perpsActivityReduceAction(asset: asset)
        }
    }

    private static func badge(side: ApiPerpsPositionSide, leverage: Int?) -> String {
        let direction = lang(side == .long ? "Long" : "Short")
        guard let leverage, leverage > 0 else { return direction }
        return L10n.perpsLeverageDirection(leverage: leverage.formatted(.number.locale(.forNumberFormatters)), direction: direction)
    }

    func formatDate(
        relativeTo now: Date,
        calendar: Calendar = LocalizationSupport.shared.calendar,
        locale: Locale = LocalizationSupport.shared.locale
    ) -> String {
        switch dateValue {
        case .text(let text):
            return text
        case .timestamp(let time):
            // As the wallet feed names the time of its rows
            let date = ActivityDateFormatting.timestampText(for: time, mode: timestampDisplayMode, relativeTo: now,
                                                            calendar: calendar, locale: locale)
            if let note { return note + " · " + date }
            guard let operationStatus else { return date }
            return lang(operationStatus == .failed ? "Failed" : "In Progress") + " · " + date
        }
    }

    /// When a short list's row changes from its time to its date
    func nextDateUpdate(relativeTo now: Date) -> Date? {
        time.flatMap { ActivityDateFormatting.getNextTimestampUpdate(for: $0, mode: timestampDisplayMode, relativeTo: now) }
    }
}

public extension Array where Element == PerpsTradeActivity {
    /// The rows by the day they were made, in their order, for a list with a header over each day as the wallet feed has.
    /// A row with no time stays with the first day.
    func groupedByDay(calendar: Calendar = LocalizationSupport.shared.calendar) -> [(day: Date, activities: [PerpsTradeActivity])] {
        var groups: [(day: Date, activities: [PerpsTradeActivity])] = []
        for activity in self {
            let day = activity.time.map { calendar.startOfDay(for: $0) } ?? groups.first?.day ?? calendar.startOfDay(for: .now)
            if let index = groups.firstIndex(where: { $0.day == day }) {
                groups[index].activities.append(activity)
            } else {
                groups.append((day, [activity]))
            }
        }
        return groups
    }
}

public extension PerpsTradeActivity {
    /// The icon of a Futures action, the same wherever it is listed: the wallet feed, Futures and a position
    var icon: (image: UIImage, gradientColors: [UIColor]) {
        Self.icon(glyph, isFailed: operationStatus == .failed, side: positionSide)
    }

    /// The icon of a Futures action that a row of its own does not list, as a bare transfer or the status of an order.
    /// Red for a liquidation and once it failed, as a failed swap, and green for a withdrawal to the wallet, as a received
    /// transfer. A trade of a short position shows its chart falling, as on Android and Classic.
    static func icon(_ glyph: PerpsActivityGlyph, isFailed: Bool,
                     side: ApiPerpsPositionSide? = nil) -> (image: UIImage, gradientColors: [UIColor]) {
        let image = UIImage.airBundle(glyph.rawValue)
        let gradient = if glyph == .liquidation || isFailed {
            UIColor.air.redGradient
        } else if glyph == .withdrawal {
            UIColor.air.greenGradient
        } else {
            UIColor.air.blueGradient
        }
        return (side == .short && glyph.isTrade ? image.flippedVertically : image, gradient)
    }
}

public final class PerpsTradeActivityCell: ActivitySummaryCell, ActivityDateDisplaying {
    private var activity: PerpsTradeActivity?

    public func configure(_ activity: PerpsTradeActivity, isStale: Bool, accessibilityPrefix: String) {
        // Only the row's own amount rolls, not a row reused for another action
        let animatesAmount = self.activity?.id == activity.id
        self.activity = activity
        let amount = NSAttributedString(string: activity.amount.text, attributes: [.foregroundColor: activity.amount.tone.uiColor])
        let actionIcon = activity.icon
        configure(title: activity.title, badge: activity.badge, date: activity.date, amount: amount, detail: activity.detail,
                  image: actionIcon.image, gradientColors: actionIcon.gradientColors,
                  accessibilityIdentifier: accessibilityPrefix + activity.id, canSelect: true, isStale: isStale,
                  animatesAmount: animatesAmount)
        icon.configureActivityAccessory(activity.operationStatus)
    }

    @discardableResult public func updateDate(relativeTo now: Date) -> Date? {
        guard let activity else { return nil }
        let date = activity.formatDate(relativeTo: now)
        if dateLabel.text != date {
            dateLabel.text = date
            accessibilityLabel = [activity.title, activity.badge, date].filter { !$0.isEmpty }.joined(separator: ", ")
        }
        return activity.nextDateUpdate(relativeTo: now)
    }

    public override func prepareForReuse() {
        super.prepareForReuse()
        activity = nil
    }
}

private extension UIImage {
    /// The image upside down, as drawn, keeping how it renders
    var flippedVertically: UIImage {
        UIGraphicsImageRenderer(size: size, format: imageRendererFormat).image { context in
            context.cgContext.translateBy(x: 0, y: size.height)
            context.cgContext.scaleBy(x: 1, y: -1)
            draw(at: .zero)
        }.withRenderingMode(renderingMode)
    }
}
