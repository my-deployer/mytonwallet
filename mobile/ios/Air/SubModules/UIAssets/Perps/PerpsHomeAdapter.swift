import Foundation
import UIComponents
import WalletCore
import WalletContext

@MainActor public enum PerpsHomeAdapter {
    public static func positions(store: PerpsStore, accountId: String, isViewOnly: Bool = false) -> PerpsPositionsDisplayData {
        let snapshot = store.snapshots[accountId]
        let error = store.snapshotErrors[accountId]
        let hasCompleteTotals = snapshot?.unavailableDexs.isEmpty == true
        let rows = snapshot?.positions.compactMap { position -> PerpsPositionRowDisplayData? in
            guard let asset = store.asset(id: position.assetId) else { return nil }
            return .init(id: position.id, token: PerpsFormatting.token(asset),
                         detail: "\(lang(position.side == .long ? "Long" : "Short")) \(position.raw.leverage.value)x",
                         value: PerpsFormatting.positionValueText(position.equity),
                         // The value less Invested, as on the position's screen
                         profitLoss: PerpsFormatting.shownProfitLossValue(
                             PerpsFormatting.shownProfitLoss(equity: position.equity, invested: position.collateral),
                             returnOnEquity: position.returnOnEquity, isPositionRow: true),
                         isAtRisk: isNearLiquidation(store.displayedPosition(position, accountId: accountId)))
        } ?? []
        // With its cents, as the value of a position
        let totalValue = PerpsFormatting.baseCurrency(hasCompleteTotals ? snapshot?.totalEquity : nil)
        // What the positions invest, so their profit or loss reads as the total less it, as each position's does
        let posix = Locale(identifier: "en_US_POSIX")
        let totalInvested = snapshot.flatMap { snapshot -> String? in
            guard let equity = Decimal(string: snapshot.totalEquity, locale: posix),
                  let profitLoss = Decimal(string: snapshot.totalPnl, locale: posix) else { return nil }
            return "\(equity - profitLoss)"
        }
        return .init(accountID: accountId, isViewOnly: isViewOnly,
                     totalValue: totalValue, totalFormat: PerpsFormatting.positionValueFormat,
                     profitLoss: PerpsFormatting.shownProfitLossValue(
                         hasCompleteTotals ? PerpsFormatting.shownProfitLoss(equity: snapshot?.totalEquity, invested: totalInvested) : nil,
                         returnOnEquity: hasCompleteTotals ? snapshot?.totalReturnOnEquity : nil), positions: rows,
                     status: snapshot != nil ? .ready : error.map { .unavailable(lang($0)) } ?? .loading,
                     isStale: snapshot != nil && store.isSnapshotStale(accountId: accountId),
                     hasUnresolvedPositions: (snapshot?.positions.count ?? 0) > rows.count)
    }

    /// Positions that reads have failed to update for a minute stay faded, as does the balance, under a row that says
    /// when they were saved, and open as ever, as the markets do.
    public static func home(store: PerpsStore, accountId: String, isViewOnly: Bool = false, previewMarkets: Bool = true,
                            now: Date = .now) -> PerpsHomeDisplayData {
        var data = PerpsHomeDisplayData(positions: positions(store: store, accountId: accountId, isViewOnly: isViewOnly),
                                        balanceWithdrawal: balanceWithdrawal(store: store, accountId: accountId),
                                        marketSections: marketSections(store: store, preview: previewMarkets),
                                        activities: activities(store: store, accountId: accountId),
                                        showsOnboarding: showsOnboarding(store: store, accountId: accountId))
        data.footnote = store.footnote
        if let snapshot = store.snapshots[accountId], isOutdated(store: store, accountId: accountId, now: now) {
            data.positions.isStale = false
            data.positions.isDimmed = true
            data.balanceWithdrawal?.isStale = false
            data.balanceWithdrawal?.isDimmed = true
            data.dataStatus = dataStatus(savedAt: snapshot.timestamp, now: now)
        }
        return data
    }

    /// The account's trades read so far, newest first, as Futures home and its full list show them
    public static func activities(store: PerpsStore, accountId: String) -> [PerpsTradeActivity] {
        (store.fills[accountId] ?? []).compactMap { fill in
            store.asset(named: fill.coin).map { (fill.time, PerpsTradeActivity(fill: fill, asset: $0)) }
        }.sorted { $0.0 > $1.0 }.map(\.1)
    }

    /// The row that says what the user's region leaves, which opens its explanation. Its lock is the one on the buttons
    /// the region closes.
    public static func regionStatus(_ access: PerpsRegionAccess) -> StatusRowDisplayData? {
        guard let notice = access.notice else { return nil }
        let title = lang(access == .closeOnly ? "$perps_status_close_only" : "$perps_status_restricted")
        return .init(symbol: "lock.fill", title: title, tone: .warning, accessory: .info(title: title, message: notice))
    }

    /// The row over the positions kept after reads failed: when they were saved, and a Retry
    static func dataStatus(savedAt timestamp: Int64, now: Date) -> StatusRowDisplayData {
        let date = ActivityDateFormatting.timeOrDateTimeText(for: Date(timeIntervalSince1970: Double(timestamp) / 1_000), relativeTo: now)
        return .init(symbol: "exclamationmark.arrow.circlepath", title: lang("PerpsDataOutdated"), detail: L10n.perpsSavedAt(date: date),
                     tone: .warning, accessory: .action(lang("Retry")))
    }

    private static func isNearLiquidation(_ position: ApiPerpsAccountPosition) -> Bool {
        #if DEBUG
        if PerpsDemo.shared.isLiquidationRiskForced { return true }
        #endif
        return position.isNearLiquidation == true
    }

    private static func isOutdated(store: PerpsStore, accountId: String, now: Date) -> Bool {
        #if DEBUG
        if PerpsDemo.shared.isDataOutdatedForced { return true }
        #endif
        return store.snapshotErrors[accountId] != nil && store.isSnapshotStale(accountId: accountId, now: now)
    }

    /// Absent while the SDK offers no withdrawal. The balance keeps its cents, as the value of an asset on Home.
    private static func balanceWithdrawal(store: PerpsStore, accountId: String) -> PerpsBalanceWithdrawalRowDisplayData? {
        guard let snapshot = store.snapshots[accountId], let preview = snapshot.balanceWithdrawal else { return nil }
        return .init(token: PerpsFormatting.hyperliquidUsdc,
                     balance: PerpsFormatting.baseCurrencyText(preview.balance, format: PerpsFormatting.investedFormat),
                     canWithdraw: snapshot.tradingAvailability?.isAvailable == true,
                     isStale: store.isSnapshotStale(accountId: accountId))
    }

    /// A balance withdrawal is not a trade: an account that only withdrew remains new to Futures.
    static func showsOnboarding(store: PerpsStore, accountId: String) -> Bool {
        guard let snapshot = store.snapshots[accountId], snapshot.unavailableDexs.isEmpty,
              snapshot.positions.isEmpty, store.hasActivityHistory[accountId] == false,
              store.pendingOperation(accountId: accountId) == nil,
              !store.operations.values.contains(where: {
                  $0.accountId == accountId && !$0.isBalanceWithdrawal && ["completed", "partial"].contains($0.state)
              }) else { return false }
        return true
    }

    /// Previews follow Market's limits for the four columns `MarketSectionCell` renders.
    private static func marketSections(store: PerpsStore, preview: Bool) -> [MarketSectionDisplayData] {
        (store.market?.marketSections ?? []).map { section in
            let layout = MarketSection.Layout(section.layout)
            let limits = MarketSection.limits(of: section)
            let limit = preview ? MarketSection.visibleLimit(layout: layout, mobileLimit: limits.mobile,
                                                             desktopLimit: limits.desktop, columnCount: 4) : nil
            let visible = limit.map { Array(section.assets.prefix($0)) } ?? section.assets
            return .init(id: section.id, title: section.title, layout: .init(layout),
                         tokens: visible.map { marketItem(store.withLiveContext($0), chart: layout == .largeHorizontal) },
                         showsSeeAll: section.hasMore || visible.count < section.assets.count)
        }
    }

    private static func marketItem(_ asset: ApiPerpsAsset, chart: Bool) -> MarketItemDisplayData {
        let change = asset.context.percentChange24h
        return .init(id: asset.id, token: PerpsFormatting.token(asset), price: PerpsFormatting.price(asset.context.markPx, sizeDecimals: asset.szDecimals),
                     change: change.map(PerpsValue.percentChange) ?? .init("—"),
                     chart: chart ? .sparkline(values: asset.sparkline, tintColor: asset.tintColor) : nil,
                     showsChain: false)
    }
}
