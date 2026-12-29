import Foundation
import Perception
import UIKit
import WalletContext

/// How long after a long operation's order completed Activity waits for its trade
private let TRADE_AWAIT: TimeInterval = 5 * 60
/// How old the open positions of an account other than the active one may be before they are read again: the SDK's
/// idle polling interval
private let OTHER_POSITIONS_MAX_AGE: TimeInterval = 5 * 60

@Perceptible @MainActor public final class PerpsStore: WalletCoreData.EventsObserver {
    public static let shared = PerpsStore(cacheDirectory: URL.applicationSupportDirectory.appending(components: "air", "perps"))
    public private(set) var isSupported: Bool
    /// What the user's region allows, from the backend config
    public private(set) var regionAccess: PerpsRegionAccess
    /// The backend config's text at the end of Futures Home, in the app's language
    public private(set) var footnote = ConfigStore.shared.futuresFootnote
    /// The catalogue shared by all accounts. The SDK pushes `updatePerpsAssets` whenever it reads one.
    public private(set) var market: ApiPerpsMarketSnapshot?
    /// Positions by account. The SDK pushes the active account's positions whenever they change.
    public private(set) var snapshots: [String: ApiPerpsAccountSnapshot] = [:]
    public private(set) var fills: [String: [ApiPerpsFill]] = [:]
    /// Missing means unknown; false requires an account-history response without records or a continuation.
    public private(set) var hasActivityHistory: [String: Bool] = [:]
    public private(set) var loading: Set<String> = []
    public private(set) var snapshotErrors: [String: String] = [:]
    public private(set) var operations: [String: ApiPerpsOperation] = [:]
    /// The tokens each account can pay with, those that pay through a route last. Missing until a payment form asks for
    /// them.
    private var depositAssets: [String: [ApiPerpsDepositAsset]] = [:]
    public private(set) var dismissedStatusIDs: Set<String> = []
    /// How far an order may fill from its reviewed price, as a fraction of it, until the app restarts, as the slippage of
    /// a swap is kept. Nil asks for the SDK default.
    @PerceptionIgnored public var slippage: Double?
    public private(set) var marginTopUps: [String: [ApiPerpsMarginTopUp]] = [:]
    private var marginCursors: [String: String] = [:]
    @PerceptionIgnored private var firstMarginPageIds: [String: Set<String>] = [:]
    public private(set) var historyCursors: [String: String] = [:]
    /// Descriptions read with asset details; the catalogue carries them only for featured assets.
    private var descriptions: [String: String] = [:]
    private var originalDescriptions: [String: String] = [:]
    /// Pages read for one market, keyed by account and asset; Wallet and Futures Activity show only account pages.
    private var assetFills: [String: [ApiPerpsFill]] = [:]
    private var historyFetchedAt: [String: Date] = [:]
    private var charts: [String: PerpsCachedChart] = [:]
    /// The active account after the SDK pushed its complete positions. Unchanged positions are not pushed again.
    private var liveAccountId: String?
    /// A new SDK must confirm each account's positions before its prices can override the saved warning.
    private var accountsAwaitingPositions: Set<String> = []
    @PerceptionIgnored private var assetIndex: (ids: [String: Int], names: [String: Int]) = ([:], [:])
    /// The base currency and rate the Futures screens last showed amounts in
    @PerceptionIgnored private var shownCurrency: ShownCurrency?
    @PerceptionIgnored private var historyPaging: Set<String> = []
    @PerceptionIgnored private var loadedHistoryPages: Set<String> = []
    @PerceptionIgnored private var assetCursors: [String: String] = [:]
    @PerceptionIgnored private var assetReads: [String: Task<Bool, Never>] = [:]
    /// The rows of the wallet feed that took trades by time, by account and trade, so each such trade goes to one row
    @PerceptionIgnored private var rowsByTimedTrade: [String: String] = [:]
    /// When a wallet row last asked for the history it lacked
    @PerceptionIgnored private var historyRequestedAt: [String: Date] = [:]
    @PerceptionIgnored public private(set) var client: PerpsClient
    @PerceptionIgnored private var reads: [String: AccountRead] = [:]
    @PerceptionIgnored private var marketRead: Task<Void, Never>?
    @PerceptionIgnored private var chartReads: [String: Task<Void, Never>] = [:]
    @PerceptionIgnored private var chartsLoad: Task<Void, Never>?
    @PerceptionIgnored private var executions: [String: Task<ApiPerpsOperation, Never>] = [:]
    /// Orders a long operation follows, whose SDK updates this store takes although it doesn't execute them
    @PerceptionIgnored private var recordedIds: Set<String> = []
    /// Long operations whose completed order had Activity read again, once each
    @PerceptionIgnored private var tradeReadOperationIds: Set<String> = []
    @PerceptionIgnored private var submissionWaiters: [String: CheckedContinuation<ApiPerpsOperation, Never>] = [:]
    @PerceptionIgnored private var receiptSources: [String: ReceiptSource] = [:]
    @PerceptionIgnored private var watchers: [ObjectIdentifier: Watcher] = [:]
    @PerceptionIgnored private var watchLoops: [String: (interval: Duration, task: Task<Void, Never>)] = [:]
    /// Screens showing market prices, which stream while any of them is visible and the app is active
    @PerceptionIgnored private var priceWatchers: [ObjectIdentifier: PriceWatcher] = [:]
    @PerceptionIgnored private var isStreamingPrices = false
    /// Streamed contexts, kept over every catalogue read until the stream stops
    @PerceptionIgnored private var liveContexts: [String: ApiPerpsLiveContext] = [:]
    /// One per catalogue market, so a streamed context redraws only the screens that read that market
    @PerceptionIgnored private var liveBoxes: [String: PerpsLiveContextBox] = [:]
    @PerceptionIgnored private var priceStreamStop: Task<Void, Never>?
    @PerceptionIgnored private var priceWatchCommand: Task<Void, Never>?
    @PerceptionIgnored private var priceStreamStart = 0
    @PerceptionIgnored private var bridgeGeneration = UUID()
    /// Watched accounts are read only while this holds.
    @PerceptionIgnored var isApplicationActive: @MainActor () -> Bool = { UIApplication.shared.applicationState == .active }
    @PerceptionIgnored private var deletedAccounts: Set<String> = []
    @PerceptionIgnored private var generations: [String: UUID] = [:]
    @PerceptionIgnored let cache: PerpsReadCache?
    /// Changes when caches are cleared, discarding catalogue and chart reads in flight.
    @PerceptionIgnored private var cacheGeneration = UUID()
    /// Changes when caches are cleared or accounts reset, discarding account data still being restored.
    @PerceptionIgnored private var accountsGeneration = UUID()
    @PerceptionIgnored private let currentAccountId: () -> String?
    @PerceptionIgnored private let readRegionAccess: () -> PerpsRegionAccess
    @PerceptionIgnored private let save: ([ApiPerpsOperation]) -> Void
    @PerceptionIgnored private let saveDismissedStatuses: (Set<String>) -> Void
    #if DEBUG
    /// The SDK's client and the accounts' orders while the demo's sample account stands in for them
    @PerceptionIgnored private var liveClient: PerpsClient?
    @PerceptionIgnored private var liveOperations: [String: ApiPerpsOperation] = [:]
    /// The orders the demo menu's samples stand in with, which are never saved
    @PerceptionIgnored private var sampleOperationIds: Set<String> = []
    #endif

    public init(client: PerpsClient = .init(), cacheDirectory: URL? = nil,
                currentAccountId: @escaping () -> String? = { AccountStore.accountId },
                regionAccess: @escaping () -> PerpsRegionAccess = { ConfigStore.shared.perpsRegionAccess },
                load: () -> [ApiPerpsOperation] = PerpsStore.savedOperations, save: @escaping ([ApiPerpsOperation]) -> Void = {
        UserDefaults.standard.set(try? JSONEncoder().encode($0), forKey: "perps.operations.v1")
    }, loadDismissedStatuses: () -> Set<String> = {
        Set(UserDefaults.standard.stringArray(forKey: "perps.dismissedStatuses.v1") ?? [])
    }, saveDismissedStatuses: @escaping (Set<String>) -> Void = {
        UserDefaults.standard.set(Array($0), forKey: "perps.dismissedStatuses.v1")
    }) {
        self.client = client
        isSupported = client.supported()
        self.regionAccess = regionAccess()
        readRegionAccess = regionAccess
        cache = cacheDirectory.map(PerpsReadCache.init(directory:))
        self.currentAccountId = currentAccountId
        self.save = save
        self.saveDismissedStatuses = saveDismissedStatuses
        dismissedStatusIDs = loadDismissedStatuses()
        for var operation in load() {
            if operation.state == "running", !operation.isTraceable { operation.state = "unknown" }
            operations[operation.id] = operation
        }
        NotificationCenter.default.addObserver(self, selector: #selector(updateFuturesAvailability),
                                               name: ConfigStore.futuresAvailabilityDidChange, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(updatePriceStream),
                                               name: UIApplication.didBecomeActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(updatePriceStream),
                                               name: UIApplication.didEnterBackgroundNotification, object: nil)
        WalletCoreData.addImmediately(eventObserver: self)
    }

    nonisolated public static func savedOperations() -> [ApiPerpsOperation] {
        guard let data = UserDefaults.standard.data(forKey: "perps.operations.v1") else { return [] }
        return decodeOperations(data)
    }

    /// Records decode one by one: one this version cannot read must not discard the others,
    /// such as pending trades or withdrawals awaiting recovery.
    nonisolated static func decodeOperations(_ data: Data) -> [ApiPerpsOperation] {
        ((try? JSONDecoder().decode([LossyDecodable<ApiPerpsOperation>].self, from: data)) ?? []).compactMap(\.value)
    }

    /// Restores positions, Activity and the catalogue. Launch awaits it, so Wallet and Futures render cached data
    /// on their first layout. Data that arrived during the read is newer and stays.
    public func loadFromCache(accountIds: Set<String>) async {
        guard let cache else { return }
        let generation = cacheGeneration
        let accountsGeneration = accountsGeneration
        let accountGenerations = generations
        // Both reads are queued ahead of any save made while they run, and the write-backs below keep that data.
        let accountsRead = cache.accounts.load()
        let marketRead = cache.market.load()
        let (accounts, stored) = (await accountsRead.value, await marketRead.value)
        if cacheGeneration == generation, let stored, stored.langCode == LocalizationSupport.shared.langCode {
            let isPushed = market != nil
            if !isPushed { setMarket(stored.market) }
            descriptions.merge(stored.descriptions) { current, _ in current }
            originalDescriptions.merge(stored.originalDescriptions ?? [:]) { current, _ in current }
            if isPushed { saveMarket() }
        }
        guard self.accountsGeneration == accountsGeneration else { return }
        for (accountId, entry) in accounts ?? [:] where accountIds.contains(accountId) && !deletedAccounts.contains(accountId) {
            guard generations[accountId] == accountGenerations[accountId], let entry = entry.sanitized() else { continue }
            if snapshots[accountId] == nil, let snapshot = entry.snapshot {
                snapshots[accountId] = snapshot
                if snapshotErrors[accountId] == nil, !snapshot.unavailableDexs.isEmpty {
                    snapshotErrors[accountId] = "PerpsIncompleteData"
                }
            }
            if fills[accountId] == nil, let restored = entry.fills {
                fills[accountId] = restored
                historyFetchedAt[accountId] = entry.historyFetchedAt
            }
            if hasActivityHistory[accountId] == nil, let hasHistory = entry.hasActivityHistory {
                hasActivityHistory[accountId] = hasHistory
            }
        }
        // The write-back drops removed accounts and replaces any save made from memory without the restored data.
        saveAccounts()
    }

    // MARK: - Market

    /// A catalogue asset with its streamed context, and the description read from its details when the catalogue has none.
    public func asset(id: String) -> ApiPerpsAsset? {
        guard let market, let index = assetIndex.ids[id] else { return nil }
        return withLiveContext(withDescription(market.assets[index]))
    }

    /// The catalogue asset of a venue coin, as named in positions and fills.
    public func asset(named name: String) -> ApiPerpsAsset? {
        guard let market, let index = assetIndex.names[name] else { return nil }
        return withLiveContext(withDescription(market.assets[index]))
    }

    /// A catalogue market with its streamed context. Reading it observes that market's context alone.
    public func withLiveContext(_ asset: ApiPerpsAsset) -> ApiPerpsAsset {
        guard let live = liveBoxes[asset.id]?.context else { return asset }
        var asset = asset
        if let sparkline = live.sparkline { asset.sparkline = sparkline }
        asset.context.markPx = live.markPx
        asset.context.percentChange24h = live.percentChange24h
        if let openInterestUsd = live.openInterestUsd { asset.context.openInterestUsd = openInterestUsd }
        if let fundingPercent = live.fundingPercent { asset.context.fundingPercent = fundingPercent }
        if let fundingIntervalHours = live.fundingIntervalHours { asset.context.fundingIntervalHours = fundingIntervalHours }
        if let dayNtlVlm = live.dayNtlVlm { asset.context.dayNtlVlm = dayNtlVlm }
        return asset
    }

    /// Only a live mark can override the warning in a fresh position snapshot.
    public func displayedPosition(_ position: ApiPerpsAccountPosition, accountId: String) -> ApiPerpsAccountPosition {
        guard !accountsAwaitingPositions.contains(accountId),
              !isSnapshotStale(accountId: accountId), snapshotErrors[accountId] != "PerpsIncompleteData",
              snapshots[accountId]?.unavailableDexs.isEmpty == true,
              let live = liveBoxes[position.assetId]?.context, live.isFallbackMark != true,
              let price = position.liquidationWarningPrice,
              let threshold = Decimal(string: price), threshold > 0,
              let mark = Decimal(string: live.markPx), mark > 0 else { return position }
        var displayed = position
        displayed.isNearLiquidation = position.side == .long ? mark <= threshold : mark >= threshold
        return displayed
    }

    private func withDescription(_ asset: ApiPerpsAsset) -> ApiPerpsAsset {
        guard let description = asset.description ?? descriptions[asset.id] else { return asset }
        var asset = asset
        asset.description = description
        if let original = originalDescriptions[asset.id], original != description { asset.originalDescription = original }
        return asset
    }

    /// A catalogue that stops listing a market keeps that asset while an account holds a position in it.
    private func setMarket(_ value: ApiPerpsMarketSnapshot?) {
        var value = value
        if let listed = value?.assets {
            let listedIds = Set(listed.map(\.id))
            let positionIds = Set(snapshots.values.flatMap { $0.positions.map(\.assetId) })
            value?.assets += (market?.assets ?? []).filter { positionIds.contains($0.id) && !listedIds.contains($0.id) }
        }
        let assets = value?.assets ?? []
        assetIndex = (Dictionary(assets.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first }),
                      Dictionary(assets.enumerated().map { ($1.name, $0) }, uniquingKeysWith: { first, _ in first }))
        // Streamed contexts replace the catalogue's, which can be older; once the stream stops, the catalogue's apply
        liveBoxes = Dictionary(assets.map { asset in
            let box = liveBoxes[asset.id] ?? PerpsLiveContextBox()
            if box.context != liveContexts[asset.id] { box.context = liveContexts[asset.id] }
            return (asset.id, box)
        }, uniquingKeysWith: { first, _ in first })
        market = value
    }

    public func isMarketStale(now: Date = .now) -> Bool {
        let fetchedAt = market.map { Date(timeIntervalSince1970: Double($0.assetsFetchedAt) / 1_000) }
        return !Self.isFresh(fetchedAt, now: now, maxAge: 120)
    }

    func receiveAssetsUpdate(_ update: ApiUpdate.UpdatePerpsAssets) async {
        guard isSupported, update.langCode == nil || update.langCode == LocalizationSupport.shared.langCode else { return }
        let generation = cacheGeneration
        if let pending = marketRead { await pending.value }
        guard cacheGeneration == generation, !Task.isCancelled,
              (market?.assetsFetchedAt ?? -1) < update.fetchedAt else { return }
        await readMarket(notOlderThan: update.fetchedAt)
    }

    /// The SDK pushes the catalogue at launch and every minute; this reads it only when none has arrived.
    private func loadMarketIfMissing() async {
        guard !Task.isCancelled else { return }
        if let pending = marketRead {
            await pending.value
        } else if market == nil {
            await readMarket(notOlderThan: 0)
        }
    }

    private func readMarket(notOlderThan fetchedAt: Int64) async {
        let generation = cacheGeneration
        let task = Task { [weak self] in
            guard let self else { return }
            defer { if cacheGeneration == generation, !Task.isCancelled { marketRead = nil } }
            do {
                let value = try await client.marketSnapshot()
                guard cacheGeneration == generation, !Task.isCancelled, value.assetsFetchedAt >= fetchedAt,
                      value.assetsFetchedAt >= (market?.assetsFetchedAt ?? 0) else { return }
                setMarket(value)
                saveMarket()
            } catch { /* Keep the catalogue and its original fetch time. */ }
        }
        marketRead = task
        await task.value
        await cache?.market.flush()
    }

    private func saveMarket() {
        cache?.market.save(market.map {
            PerpsCachedMarket(langCode: LocalizationSupport.shared.langCode, market: $0, descriptions: descriptions,
                              originalDescriptions: originalDescriptions)
        })
    }

    // MARK: - Charts

    public func chart(assetId: String, period: String) -> [[Double]]? {
        charts[assetId + "/" + period]?.points
    }

    public func isChartRestored(assetId: String, period: String, now: Date = .now) -> Bool {
        !Self.isFresh(charts[assetId + "/" + period]?.fetchedAt, now: now, maxAge: 300)
    }

    public func refreshChart(assetId: String, period: String) async {
        guard isSupported else { return }
        let key = assetId + "/" + period
        if let pending = chartReads[key] { await pending.value; return }
        let generation = cacheGeneration
        let task = Task { [weak self] in
            guard let self else { return }
            defer { if cacheGeneration == generation { chartReads[key] = nil } }
            await loadChartsIfNeeded()
            do {
                let points = try await client.candles(assetId, period)
                guard cacheGeneration == generation, !Task.isCancelled else { return }
                guard PerpsCachedChart.isValid(points) else { throw PerpsError.invalidResponse }
                charts[key] = PerpsCachedChart(points: PerpsCachedChart.boundedPoints(points), fetchedAt: .now)
                charts = PerpsCachedChart.bounded(charts)
                cache?.charts.save(charts)
            } catch { /* Keep the last successful chart and its fetch time. */ }
        }
        chartReads[key] = task
        await task.value
        await cache?.charts.flush()
    }

    /// Charts are read from disk when an asset page first asks for one.
    private func loadChartsIfNeeded() async {
        if let chartsLoad { await chartsLoad.value; return }
        guard let cache else { return }
        let generation = cacheGeneration
        let task = Task { [weak self] in
            let stored = await cache.charts.load().value ?? [:]
            guard let self, cacheGeneration == generation else { return }
            for (key, chart) in PerpsCachedChart.bounded(stored) where charts[key] == nil {
                charts[key] = chart
            }
        }
        chartsLoad = task
        await task.value
    }

    // MARK: - Positions and Activity

    /// Positions are fresh while the SDK can read them, and otherwise for a minute after the last complete read.
    public func isSnapshotStale(accountId: String, dex: String? = nil, now: Date = .now) -> Bool {
        let live = isLive(accountId)
        if dex == nil && live { return false }
        guard let snapshot = snapshots[accountId] else { return true }
        if let dex {
            guard !snapshot.unavailableDexs.contains(dex) else { return true }
            // An incomplete read can leave the old portfolio in place without identifying the unavailable markets.
            if let error = snapshotErrors[accountId], error != "PerpsIncompleteData" || snapshot.unavailableDexs.isEmpty {
                return true
            }
        } else if !snapshot.unavailableDexs.isEmpty {
            return true
        }
        return !live && !Self.isFresh(Date(timeIntervalSince1970: Double(snapshot.timestamp) / 1_000), now: now, maxAge: 60)
    }

    public func isHistoryStale(accountId: String, now: Date = .now) -> Bool {
        !Self.isFresh(historyFetchedAt[accountId], now: now, maxAge: 300)
    }

    private static func isFresh(_ fetchedAt: Date?, now: Date, maxAge: TimeInterval) -> Bool {
        guard let fetchedAt, fetchedAt <= now else { return false }
        return now.timeIntervalSince(fetchedAt) < maxAge
    }

    private func isLive(_ accountId: String) -> Bool {
        liveAccountId == accountId && currentAccountId() == accountId
    }

    /// The USD equity of the account's open positions, each one's margin with its unrealized profit or loss, which the
    /// account's total balance counts while Futures is on. `dayAgo` values them at the markets' prices of a day ago, as
    /// the change of the balance values the tokens held now; a position whose market has no such price adds no change.
    public func positionsEquityUsd(accountId: String) -> (now: Double, dayAgo: Double) {
        guard isSupported, let snapshot = snapshots[accountId] else { return (0, 0) }
        return snapshot.positions.reduce(into: (now: 0, dayAgo: 0)) { total, position in
            guard let equity = Double(position.equity) else { return }
            total.now += equity
            total.dayAgo += equity - dayChangeUsd(of: position)
        }
    }

    /// What the position gained since the market's price of a day ago; a short gains when the price falls
    private func dayChangeUsd(of position: ApiPerpsAccountPosition) -> Double {
        guard let index = assetIndex.ids[position.assetId], let context = market?.assets[index].context,
              let percentChange = context.percentChange24h, percentChange > -100, let mark = Double(context.markPx),
              let size = position.size.flatMap(Double.init), let value = Double(position.raw.positionValue) else { return 0 }
        let change = value - size * mark / (1 + percentChange / 100)
        return position.side == .long ? change : -change
    }

    /// The SDK polls only the active account's positions. Those of the other accounts, which their total balances count
    /// and which may change elsewhere, are read when missing, failed, incomplete or older than its idle polling interval.
    private func refreshOtherAccountsPositions(now: Date = .now) {
        let currentAccountId = currentAccountId()
        for account in AccountStore.accountsById.values
        where account.id != currentAccountId && PerpsAvailability.canRead(account, store: self) {
            let accountId = account.id
            if let snapshot = snapshots[accountId], snapshot.unavailableDexs.isEmpty, snapshotErrors[accountId] == nil,
               Self.isFresh(Date(timeIntervalSince1970: Double(snapshot.timestamp) / 1_000), now: now,
                            maxAge: OTHER_POSITIONS_MAX_AGE) { continue }
            Task { [weak self] in await self?.refresh(accountId: accountId, includesHistory: false) }
        }
    }

    /// Reads what the SDK does not push: Activity, a missing catalogue, and positions of an account it does not poll.
    /// A forced refresh also reads live positions. Futures reads Activity and settles receipts.
    public func refresh(accountId: String, includesHistory: Bool = true, force: Bool = false) async {
        guard isSupported else { return }
        guard !deletedAccounts.contains(accountId) else { return }
        if let pending = reads[accountId] {
            await pending.task.value
            guard !pending.task.isCancelled else { return }
            if force || (includesHistory && !pending.includesHistory) {
                await refresh(accountId: accountId, includesHistory: includesHistory, force: force)
            }
            return
        }
        let generation = generation(for: accountId)
        let readsPositions = force || !isLive(accountId)
        loading.insert(accountId)
        let task = Task { [weak self] in
            guard let self else { return }
            async let market: Void = loadMarketIfMissing()
            async let positions: Void = readsPositions ? refreshPositions(accountId: accountId, generation: generation) : ()
            async let history = includesHistory ? refreshHistory(accountId: accountId, generation: generation, force: force) : false
            let historySucceeded = await history
            _ = await (market, positions)
            guard generations[accountId] == generation, !Task.isCancelled else { return }
            loading.remove(accountId)
            if historySucceeded {
                captureReceiptPositions(accountId: accountId)
                await updateReceiptDetails(accountId: accountId, generation: generation)
            }
            guard generations[accountId] == generation, !Task.isCancelled else { return }
            reads[accountId] = nil
            await cache?.accounts.flush()
        }
        reads[accountId] = AccountRead(task: task, includesHistory: includesHistory)
        await task.value
    }

    private func refreshPositions(accountId: String, generation: UUID) async {
        let bridgeGeneration = bridgeGeneration
        let snapshot = try? await client.positions(accountId)
        // A newer push wins even if the user has since switched accounts.
        guard self.bridgeGeneration == bridgeGeneration, generations[accountId] == generation, !Task.isCancelled,
              reads[accountId]?.receivedPositions == false else { return }
        if let snapshot {
            applyPositions(snapshot, accountId: accountId, isPush: false)
        } else if snapshotErrors[accountId] == nil {
            snapshotErrors[accountId] = "PerpsUnavailable"
        }
    }

    /// An incomplete read replaces only an absent portfolio: its totals would understate the account.
    private func applyPositions(_ snapshot: ApiPerpsAccountSnapshot, accountId: String, isPush: Bool) {
        guard !deletedAccounts.contains(accountId) else { return }
        let complete = snapshot.unavailableDexs.isEmpty
        if isPush {
            if complete {
                reads[accountId]?.receivedPositions = true
                accountsAwaitingPositions.remove(accountId)
            }
            if accountId == currentAccountId() { liveAccountId = complete ? accountId : nil }
        }
        if !snapshot.positions.isEmpty { recordActivityHistory(accountId: accountId, hasHistory: true) }
        if complete || snapshots[accountId] == nil { snapshots[accountId] = snapshot }
        snapshotErrors[accountId] = complete ? nil : "PerpsIncompleteData"
        saveAccounts()
        if complete, captureReceiptPositions(accountId: accountId) {
            let generation = generation(for: accountId)
            Task { [weak self] in await self?.updateReceiptDetails(accountId: accountId, generation: generation) }
        }
    }

    private func refreshHistory(accountId: String, generation: UUID, force: Bool) async -> Bool {
        // Stored fills may lag the order that just settled or whose receipt is on screen
        let usePublicApi = force || watchers.values.contains { $0.accountId == accountId && $0.isWatchingOperation && $0.owner != nil }
        guard let history = try? await client.history(accountId, usePublicApi),
              generations[accountId] == generation, !Task.isCancelled else { return false }
        mergeHistory(history, accountId: accountId, isLatest: true)
        if !loadedHistoryPages.contains(accountId) { historyCursors[accountId] = history.nextCursor }
        return true
    }

    private func mergeHistory(_ history: ApiPerpsActivityHistory, accountId: String, isLatest: Bool = false) {
        mergeMargins(history, accountId: accountId, key: accountId)
        if history.hasActivity || isLatest { recordActivityHistory(accountId: accountId, hasHistory: history.hasActivity) }
        fills[accountId] = Self.merged(history.fills, over: fills[accountId] ?? [])
        if isLatest { historyFetchedAt[accountId] = .now }
        saveAccounts()
    }

    /// Newest first. A trade in `preferred` replaces its copy in `others`.
    private static func merged(_ preferred: [ApiPerpsFill], over others: [ApiPerpsFill]) -> [ApiPerpsFill] {
        var seen = Set<String>()
        return (preferred + others).filter { seen.insert($0.id).inserted }.sorted { $0.time > $1.time }
    }

    private func recordActivityHistory(accountId: String, hasHistory: Bool) {
        hasActivityHistory[accountId] = hasActivityHistory[accountId] == true || hasHistory
    }

    private func mergeMargins(_ page: ApiPerpsActivityHistory, accountId: String, key: String, cursor: String? = nil) {
        guard let entries = page.marginTopUps else { return }
        var merged = Dictionary(uniqueKeysWithValues: (marginTopUps[accountId] ?? []).map { ($0.activityId, $0) })
        for entry in entries {
            if let saved = merged[entry.activityId], saved.status != "pending", entry.status == "pending" { continue }
            merged[entry.activityId] = entry
        }
        marginTopUps[accountId] = merged.values.sorted { $0.timestamp > $1.timestamp }
        if cursor == nil {
            // Account and market pages share entries but can develop gaps independently.
            let ids = Set(entries.map(\.activityId))
            let previous = firstMarginPageIds.updateValue(ids, forKey: key)
            if let previous, !previous.isDisjoint(with: ids) { return }
        }
        marginCursors[key] = page.nextMarginTopUpCursor == cursor ? nil : page.nextMarginTopUpCursor
    }

    private func loadMoreMargins(accountId: String, key: String, assetId: String? = nil, generation: UUID) async {
        guard let cursor = marginCursors[key],
              let page = try? await client.marginPage(accountId, cursor, assetId),
              generations[accountId] == generation, marginCursors[key] == cursor else { return }
        mergeMargins(page, accountId: accountId, key: key, cursor: cursor)
    }

    public func loadMoreHistory(accountId: String) async {
        guard isSupported else { return }
        guard !deletedAccounts.contains(accountId), historyCursors[accountId] != nil || marginCursors[accountId] != nil,
              historyPaging.insert(accountId).inserted else { return }
        let generation = generation(for: accountId)
        defer { if generations[accountId] == generation { historyPaging.remove(accountId) } }
        do {
            await loadMoreMargins(accountId: accountId, key: accountId, generation: generation)
            guard generations[accountId] == generation, let cursor = historyCursors[accountId] else { return }
            let page = try await client.historyPage(accountId, cursor)
            guard generations[accountId] == generation, !deletedAccounts.contains(accountId),
                  historyCursors[accountId] == cursor else { return }
            mergeHistory(page, accountId: accountId)
            historyCursors[accountId] = page.nextCursor == cursor ? nil : page.nextCursor
            loadedHistoryPages.insert(accountId)
        } catch { /* Keep the cursor so scrolling can retry. */ }
    }

    /// A reopened market waits for the same read. A successful response may have no description.
    @discardableResult
    public func refreshAsset(accountId: String, assetId: String, loadMore: Bool = false) async -> Bool {
        guard isSupported, !deletedAccounts.contains(accountId) else { return false }
        let key = accountId + "/" + assetId
        if let pending = assetReads[key] { return await pending.value }
        guard !loadMore || assetCursors[key] != nil || marginCursors[key] != nil else { return false }
        let generation = generation(for: accountId)
        let task = Task { [weak self] in
            guard let self, generations[accountId] == generation else { return false }
            defer { if generations[accountId] == generation { assetReads[key] = nil } }
            return await readAsset(accountId: accountId, assetId: assetId, key: key, generation: generation, loadMore: loadMore)
        }
        assetReads[key] = task
        return await task.value
    }

    private func readAsset(accountId: String, assetId: String, key: String, generation: UUID, loadMore: Bool) async -> Bool {
        let cursor = loadMore ? assetCursors[key] : nil
        let accountReadAtStart = historyFetchedAt[accountId]
        do {
            if loadMore {
                await loadMoreMargins(accountId: accountId, key: key, assetId: assetId, generation: generation)
                guard generations[accountId] == generation, cursor != nil else { return false }
            }
            let detail = try await client.assetDetail(accountId, assetId, cursor)
            guard generations[accountId] == generation, !deletedAccounts.contains(accountId), detail.asset.id == assetId else { return false }
            let description = detail.asset.description ?? descriptions[assetId]
            // Only the newest page reads the original, and a page that lacks it says nothing of the one known
            let original = detail.asset.originalDescription ?? originalDescriptions[assetId]
            if descriptions[assetId] != description || originalDescriptions[assetId] != original {
                descriptions[assetId] = description
                originalDescriptions[assetId] = original
                saveMarket()
            }
            mergeMargins(detail.history, accountId: accountId, key: key)
            if detail.history.hasActivity { recordActivityHistory(accountId: accountId, hasHistory: true) }
            assetFills[key] = Self.merged(detail.history.fills, over: assetFills[key] ?? [])
            if historyFetchedAt[accountId] == accountReadAtStart {
                let read = Dictionary(detail.history.fills.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
                fills[accountId] = fills[accountId]?.map { read[$0.id] ?? $0 }
            }
            assetCursors[key] = detail.history.nextCursor == cursor ? nil : detail.history.nextCursor
            saveAccounts()
            return true
        } catch {
            return false
        }
    }

    /// Account Activity merged with the pages read for this market. The account copy holds a trade's newest read, so it wins.
    public func fills(accountId: String, assetId: String) -> [ApiPerpsFill]? {
        guard let page = assetFills[accountId + "/" + assetId] else { return fills[accountId] }
        return Self.merged(fills[accountId] ?? [], over: page)
    }

    /// The trade of a perps row of the wallet feed, once the history read it, among the trades of its market: by the
    /// journal entry they share or by its order, as an order ID names an order within the book of one market. A row
    /// without an order takes the trade of its kind and side made nearest to it, within five minutes, that no other row
    /// took, as on Android. A leverage change makes no trade.
    public func fill(accountId: String, for activity: ApiFuturesActivity) -> ApiPerpsFill? {
        guard let operation = activity.operation, let event = Self.fillEvent(kind: operation.kind) else { return nil }
        let journalId = getParsedTxId(id: activity.id).hash
        // A row gives up the trade it took by time before, for its own trade or a nearer one
        rowsByTimedTrade = rowsByTimedTrade.filter { $0.value != activity.id }
        let key = { (fill: ApiPerpsFill) in accountId + "/" + fill.id }
        // Its own trade is its own whichever row asked first, so no row takes it by time
        if let fill = fill(accountId: accountId, activityId: journalId, orderId: operation.orderId, assetId: operation.assetId) {
            rowsByTimedTrade[key(fill)] = activity.id
            return fill
        }
        let marketName = asset(id: operation.assetId)?.name
        let marketFills = (fills(accountId: accountId, assetId: operation.assetId) ?? []).filter { fill in
            Self.isFill(fill, inMarket: operation.assetId, named: marketName)
        }
        // A row with an order has only that order's trade
        guard operation.orderId == nil else { return nil }
        let distance = { (fill: ApiPerpsFill) in abs(fill.time - activity.timestamp) }
        let fill = marketFills
            .filter { fill in
                fill.eventKind == event && fill.positionSide.rawValue == operation.side && fill.status != "failed"
                    && distance(fill) <= Self.walletRowTradeWindow && (rowsByTimedTrade[key(fill)] ?? activity.id) == activity.id
            }
            .min { distance($0) < distance($1) }
        if let fill { rowsByTimedTrade[key(fill)] = activity.id }
        return fill
    }

    /// The trade of an order once the history read it: by the backend activity it carries, or by its order within its
    /// market, as a row of the wallet feed finds its trade
    public func fill(accountId: String, activityId: String?, orderId: Int64?, assetId: String) -> ApiPerpsFill? {
        guard activityId != nil || orderId != nil else { return nil }
        let marketName = asset(id: assetId)?.name
        return fills(accountId: accountId, assetId: assetId)?.first { fill in
            Self.isFill(fill, inMarket: assetId, named: marketName)
                && ((activityId != nil && fill.activityId == activityId) || (orderId != nil && fill.oid == orderId))
        }
    }

    private static let walletRowTradeWindow: Int64 = 5 * 60 * 1000

    /// The quote the user reviewed for the order of a perps row of the wallet feed, which a close or reduce under way shows
    /// its expected result from (`exitOrder`)
    public func reviewedQuote(accountId: String, for activity: ApiFuturesActivity) -> ApiPerpsQuote? {
        exitOrder(accountId: accountId, for: activity) { $0.reviewedQuote != nil }?.reviewedQuote
    }

    /// How the withdrawal of the proceeds stopped for a perps row of the wallet feed whose close or reduce traded and
    /// brought the wallet nothing, as the long operation of its order tells, the order found as `reviewedQuote` finds it.
    /// The row is that close, which tells the stop beside its trade while Futures does, from the same long operation, as
    /// on Android.
    public func withdrawalStop(accountId: String, for activity: ApiFuturesActivity) -> PerpsWithdrawalStop? {
        guard activity.status == "completed", activity.stage == "executed",
              let order = exitOrder(accountId: accountId, for: activity, where: { _ in true }) else { return nil }
        return OperationsStore.shared.operation(id: order.id)?.perpsWithdrawalStop
    }

    /// The order of this app of a perps row of the wallet feed that closes or reduces a position: by its order in its
    /// market, or without an order on one side, the order of its kind in its market placed nearest to it, within five
    /// minutes
    private func exitOrder(accountId: String, for activity: ApiFuturesActivity,
                           where isCandidate: (ApiPerpsOperation) -> Bool) -> ApiPerpsOperation? {
        guard let operation = activity.operation, operation.kind == "close" || operation.kind == "reduce" else { return nil }
        let orders = operations.values.filter {
            $0.accountId == accountId && $0.assetId == operation.assetId && $0.kind == operation.kind && isCandidate($0)
        }
        if let orderId = operation.orderId, let order = orders.first(where: { $0.orderId == orderId }) {
            return order
        }
        let distance = { (order: ApiPerpsOperation) in abs(order.createdAt - activity.timestamp) }
        return orders
            .filter { (operation.orderId == nil || $0.orderId == nil) && distance($0) <= Self.walletRowTradeWindow }
            .min { distance($0) < distance($1) }
    }

    private static func fillEvent(kind: String) -> ApiPerpsFillEvent? {
        switch kind {
        case "open": .opened
        case "increase": .increased
        case "reduce": .reduced
        case "close": .closed
        case "liquidate": .liquidated
        default: nil
        }
    }

    /// Reads the history for a wallet row whose trade it lacks: once while the history is fresh, and at most once a minute
    /// while reads fail
    public func loadHistoryIfStale(accountId: String, now: Date = .now) {
        guard isSupported, !deletedAccounts.contains(accountId), reads[accountId] == nil, isHistoryStale(accountId: accountId, now: now),
              historyRequestedAt[accountId].map({ now.timeIntervalSince($0) >= 60 }) ?? true else { return }
        historyRequestedAt[accountId] = now
        Task { [weak self] in await self?.refresh(accountId: accountId) }
    }

    /// Whether Activity still waits for the trade of an order a long operation completed lately. History lists the trade
    /// only once it is read after the order ends, so until then the operation stands in for it.
    public func isTradeAwaited(for operation: ApiOperation, inMarket assetId: String? = nil) -> Bool {
        guard operation.state == .completed, let order = operation.order, order.result?.orderId != nil || order.activityId != nil,
              Date.now.timeIntervalSince1970 - Double(operation.updatedAt) / 1000 < TRADE_AWAIT else { return false }
        let history: [ApiPerpsFill]?
        if let assetId {
            history = fills(accountId: operation.accountId, assetId: assetId)
        } else {
            history = fills[operation.accountId]
        }
        return history?.contains { isTrade($0, of: order) } != true
    }

    /// Whether the fill is the trade of the order: an order paid from the wallet can carry the backend activity that
    /// placed it and no order ID, and the trade then carries that activity. An order ID names an order within the book of
    /// one market, so the trade with it is the one in the order's market.
    public func isTrade(_ fill: ApiPerpsFill, of order: ApiOperation.PerpsOrder) -> Bool {
        if let activityId = order.activityId, fill.activityId == activityId { return true }
        guard let orderId = order.result?.orderId, fill.oid == Int64(orderId) else { return false }
        return Self.isFill(fill, inMarket: order.assetId, named: asset(id: order.assetId)?.name)
    }

    /// Whether the fill is a trade of the market: by its asset, or by `marketName`, the market's wire name, which the
    /// catalogue knows, for a trade read before trades carried the market
    public nonisolated static func isFill(_ fill: ApiPerpsFill, inMarket assetId: String,
                                          named marketName: @autoclosure () -> String?) -> Bool {
        if let fillAssetId = fill.assetId { return fillAssetId == assetId }
        return marketName().map { fill.coin == $0 } ?? false
    }

    public func fill(accountId: String, id: String) -> ApiPerpsFill? {
        fills[accountId]?.first { $0.id == id } ?? assetFills
            .first { $0.key.hasPrefix(accountId + "/") && $0.value.contains { $0.id == id } }?
            .value.first { $0.id == id }
    }

    private func generation(for accountId: String) -> UUID {
        let generation = generations[accountId] ?? UUID()
        generations[accountId] = generation
        return generation
    }

    // MARK: - Removal

    /// Removes the account's data only; the catalogue and charts are shared.
    public func removeAccount(_ accountId: String) {
        deletedAccounts.insert(accountId)
        forgetAccount(accountId)
        saveAccounts()
    }

    public func clearCache() async {
        resetAccounts()
        cacheGeneration = UUID()
        marketRead?.cancel()
        marketRead = nil
        for task in chartReads.values { task.cancel() }
        chartReads.removeAll()
        liveContexts = [:]
        setMarket(nil)
        descriptions.removeAll()
        originalDescriptions.removeAll()
        charts.removeAll()
        saveAccounts()
        saveMarket()
        cache?.charts.save(nil)
        await cache?.flush()
    }

    private func forgetAccount(_ accountId: String) {
        generations[accountId] = UUID()
        reads.removeValue(forKey: accountId)?.task.cancel()
        snapshots.removeValue(forKey: accountId)
        accountsAwaitingPositions.remove(accountId)
        fills.removeValue(forKey: accountId)
        assetFills = assetFills.filter { !$0.key.hasPrefix(accountId + "/") }
        hasActivityHistory.removeValue(forKey: accountId)
        loading.remove(accountId)
        snapshotErrors.removeValue(forKey: accountId)
        historyFetchedAt.removeValue(forKey: accountId)
        historyCursors.removeValue(forKey: accountId)
        marginTopUps.removeValue(forKey: accountId)
        depositAssets.removeValue(forKey: accountId)
        marginCursors = marginCursors.filter { $0.key != accountId && !$0.key.hasPrefix(accountId + "/") }
        firstMarginPageIds = firstMarginPageIds.filter { $0.key != accountId && !$0.key.hasPrefix(accountId + "/") }
        historyPaging.remove(accountId)
        loadedHistoryPages.remove(accountId)
        assetCursors = assetCursors.filter { !$0.key.hasPrefix(accountId + "/") }
        for key in assetReads.keys where key.hasPrefix(accountId + "/") {
            assetReads.removeValue(forKey: key)?.cancel()
        }
        rowsByTimedTrade = rowsByTimedTrade.filter { !$0.key.hasPrefix(accountId + "/") }
        historyRequestedAt.removeValue(forKey: accountId)
        if liveAccountId == accountId { liveAccountId = nil }
    }

    /// Discards every account's data, including data still being restored or read.
    private func resetAccounts() {
        accountsGeneration = UUID()
        for accountId in knownAccountIds { forgetAccount(accountId) }
        receiptSources.removeAll()
    }

    private var knownAccountIds: Set<String> {
        Set(generations.keys).union(snapshots.keys).union(fills.keys).union(hasActivityHistory.keys)
            .union(reads.keys).union(operations.values.map(\.accountId))
    }

    private func saveAccounts() {
        guard let cache else { return }
        #if DEBUG
        guard liveClient == nil else { return }
        #endif
        let accountIds = Set(snapshots.keys).union(fills.keys).union(hasActivityHistory.keys)
        let accounts = Dictionary(uniqueKeysWithValues: accountIds.map { accountId in
            (accountId, PerpsCachedAccount(snapshot: snapshots[accountId],
                                           fills: fills[accountId].map { Array($0.prefix(PerpsCachedAccount.historyLimit)) },
                                           historyFetchedAt: historyFetchedAt[accountId],
                                           hasActivityHistory: hasActivityHistory[accountId]))
        })
        cache.accounts.save(accounts.isEmpty ? nil : accounts)
    }

    // MARK: - Operations

    /// The operation that blocks an order of `kind` on `assetId`: the newest of that market, or else of any market.
    /// `withdrawsToWallet` tells where the proceeds of a close go.
    public func pendingOperation(accountId: String, assetId: String? = nil, kind: String? = nil,
                                 withdrawsToWallet: Bool = true) -> ApiPerpsOperation? {
        let blocking = operations.values.filter { operation in
            guard operation.accountId == accountId, operation.blocksTrading else { return false }
            guard let assetId, operation.assetId != assetId else { return true }
            if kind == "increase", operation.reservedBalance != nil { return operation.canOpenOtherMarkets != true }
            if kind == "open" { return operation.canOpenOtherMarkets != true }
            if kind == "close", !withdrawsToWallet, operation.canCloseOtherMarkets == true { return false }
            return !(operation.state == "partial" && operation.isExitFilled && (kind == "close" || kind == "reduce"))
        }.sorted { $0.createdAt > $1.createdAt }
        return blocking.first { $0.assetId == assetId } ?? blocking.first
    }

    /// The newest unsettled operation, where one that blocks trading comes before one with an unknown outcome
    public func visibleOperationStatus(accountId: String) -> ApiPerpsOperation? {
        operations.values
            .filter {
                $0.accountId == accountId && $0.needsReconciliation && $0.routeOperationId == nil && !dismissedStatusIDs.contains($0.id)
            }
            .max { ($0.blocksTrading ? 1 : 0, $0.createdAt) < ($1.blocksTrading ? 1 : 0, $1.createdAt) }
    }

    /// Dismissing the status card leaves trading restrictions in place
    public func dismissOperationStatus(id: String, accountId: String) {
        guard operations[id]?.accountId == accountId else { return }
        dismissedStatusIDs.insert(id)
        saveDismissedStatuses(dismissedStatusIDs)
    }

    public func depositAssets(accountId: String) -> [ApiPerpsDepositAsset] {
        depositAssets[accountId] ?? []
    }

    /// Reads the tokens the account can pay with for the payment menu. A failure leaves the list already shown and returns
    /// `false`.
    @discardableResult
    public func loadDepositAssets(accountId: String) async -> Bool {
        guard let assets = try? await client.depositAssets(accountId), !deletedAccounts.contains(accountId) else { return false }
        depositAssets[accountId] = assets
        return true
    }

    /// Starts the swap and the order of a quote that pays through a route. Its progress arrives through
    /// `updateOperations`.
    public func startRouteOrder(quote: ApiPerpsQuote, enclaveToken: EnclaveToken) async throws -> ApiOperation {
        guard client.supported() else { throw PerpsError.unavailable }
        guard let route = quote.route, let request = ApiFuturesRouteOrderRequest(quote) else { throw PerpsError.invalidResponse }
        guard pendingOperation(accountId: quote.accountId, assetId: quote.assetId, kind: quote.kind) == nil else { throw PerpsError.pending }
        guard quote.expiresAt > Int64(Date().timeIntervalSince1970 * 1000) else { throw PerpsError.expired }
        return try await client.startRouteOrder(quote.accountId, enclaveToken, route.quote, request)
    }

    /// Returns when the signed operation starts, or fails before submission. The store owns settlement.
    /// Progress arrives through `perpsOperationUpdated`; the SDK pushes the resulting positions.
    public func execute(quote: ApiPerpsQuote, enclaveToken: EnclaveToken) async throws -> ApiPerpsOperation {
        guard client.supported() else { throw PerpsError.unavailable }
        guard pendingOperation(accountId: quote.accountId, assetId: quote.assetId, kind: quote.kind,
                               withdrawsToWallet: quote.withdrawToWallet != false) == nil else { throw PerpsError.pending }
        guard quote.expiresAt > Int64(Date().timeIntervalSince1970 * 1000) else { throw PerpsError.expired }
        var initial = ApiPerpsOperation(id: UUID().uuidString, accountId: quote.accountId, assetId: quote.assetId,
                                       kind: quote.kind, createdAt: Int64(Date().timeIntervalSince1970 * 1000))
        initial.reviewedQuote = quote
        initial.reviewedQuote?.liquidationPrice = nil
        initial.reviewedQuote?.estimatedLiquidationPrice = nil
        return await track(initial, submit: { [client] in
            try await client.execute(quote.accountId, enclaveToken, quote.id, initial.id)
        }, resolveFailure: Self.resolveSubmissionFailure)
    }

    /// Returns when the signed withdrawal starts, or fails before submission. The store owns settlement.
    public func executeBalanceWithdrawal(quote: ApiPerpsBalanceWithdrawalQuote, enclaveToken: EnclaveToken) async throws -> ApiPerpsOperation {
        guard client.supported() else { throw PerpsError.unavailable }
        guard pendingOperation(accountId: quote.accountId) == nil else { throw PerpsError.pending }
        guard quote.expiresAt > Int64(Date().timeIntervalSince1970 * 1000) else { throw PerpsError.expired }
        var initial = ApiPerpsOperation(id: UUID().uuidString, accountId: quote.accountId, assetId: ApiPerpsOperation.balanceWithdrawalAssetId,
                                       kind: ApiPerpsOperation.balanceWithdrawalKind, createdAt: Int64(Date().timeIntervalSince1970 * 1000))
        initial.withdrawalAmount = quote.amount
        initial.balanceWithdrawal = quote
        return await track(initial, submit: { [client] in
            try await client.executeBalanceWithdrawal(quote.accountId, enclaveToken, quote.id, initial.id)
        }, resolveFailure: Self.resolveSubmissionFailure)
    }

    /// Only an error the SDK raises before submitting proves that nothing was sent
    private static func resolveSubmissionFailure(_ operation: inout ApiPerpsOperation, error: any Error) {
        let rejected = ["PerpsUnchanged", "PerpsReviewChanged", "PerpsNetworkFeeChanged", "PerpsQuoteExpired", "PerpsUnsupportedAccount", "PerpsOperationPending", "PerpsInvalidOperation"]
            .first { String(describing: error).contains($0) }
        if rejected == nil, operation.isTraceable { return }
        operation.state = rejected == nil ? "unknown" : "failed"
        operation.error = rejected ?? "PerpsExecutionUnknown"
    }

    /// Records the operation and settles it through `submit`, returning when it starts or fails before submission.
    /// `resolveFailure` settles an operation still running when `submit` throws.
    private func track(_ initial: ApiPerpsOperation, submit: @escaping () async throws -> ApiPerpsOperation,
                       resolveFailure: @escaping (inout ApiPerpsOperation, _ error: any Error) -> Void) async -> ApiPerpsOperation {
        let id = initial.id
        record(initial)
        let task = Task { [self] in
            var result = initial
            do {
                result = try await submit()
                guard result.id == id, result.accountId == initial.accountId, result.assetId == initial.assetId, result.kind == initial.kind else {
                    throw PerpsError.invalidResponse
                }
                // The SDK goes on following an order it returns as running, so an outcome recorded meanwhile is newer
                if result.state == "running", let current = operations[id], !current.needsReconciliation { result = current }
            } catch {
                result = operations[id] ?? initial
                if result.state == "running" { resolveFailure(&result, error) }
            }
            record(result)
            // Reconciliation skips an executing operation, and this refresh can wait on a web view that never answers
            executions[id] = nil
            await refresh(accountId: initial.accountId, force: true)
            return result
        }
        executions[id] = task
        return await withCheckedContinuation { submissionWaiters[id] = $0 }
    }

    @objc func updateFuturesAvailability() {
        let enabled = client.supported()
        guard enabled != isSupported else { return }
        isSupported = enabled
        updatePriceStream()
        refreshOtherAccountsPositions()
        if !enabled {
            for loop in watchLoops.values { loop.task.cancel() }
            watchLoops.removeAll()
            watchers.removeAll()
        }
    }

    public func updateRegionAccess() {
        let access = readRegionAccess()
        if access != regionAccess { regionAccess = access }
    }

    private func updateFootnote() {
        let text = ConfigStore.shared.futuresFootnote
        if text != footnote { footnote = text }
    }

    public func walletCore(event: WalletCoreData.Event) {
        switch event {
        case .configChanged:
            updateRegionAccess()
            updateFootnote()
        case .updatePerpsPositions(let update):
            #if DEBUG
            // The demo's sample account stands in for the positions the SDK pushes
            guard liveClient == nil else { return }
            #endif
            if let expiresAt = update.streamExpiresAt, expiresAt <= Int64(Date.now.timeIntervalSince1970 * 1000) { return }
            applyPositions(update.snapshot, accountId: update.accountId, isPush: true)
        case .updatePerpsPositionsUnavailable(let update):
            guard liveAccountId == update.accountId else { return }
            liveAccountId = nil
            if snapshotErrors[update.accountId] == nil, isSnapshotStale(accountId: update.accountId) {
                snapshotErrors[update.accountId] = "PerpsUnavailable"
            }
        case .updatePerpsAssets(let update):
            Task { [weak self] in await self?.receiveAssetsUpdate(update) }
        case .updatePerpsPrices(let update): receivePrices(update.prices)
        case .perpsOperationUpdated(let update): receiveOperationUpdate(update.operation)
        case .updateOperations(let update): readTradesOfCompletedOrders(update)
        case .accountDeleted(let accountId): removeAccount(accountId)
        case .applicationWillEnterForeground: refreshOtherAccountsPositions()
        case .accountChanged(let accountId, let isNew):
            // The SDK polls only the active account. Its first push after the switch may precede this event.
            if liveAccountId != accountId { liveAccountId = nil }
            if isNew, deletedAccounts.remove(accountId) != nil { generations[accountId] = UUID() }
            // Wallets added together become active one by one, the last of them alone
            refreshOtherAccountsPositions()
        case .accountsReset:
            deletedAccounts.formUnion(knownAccountIds)
            resetAccounts()
            saveAccounts()
        // The token store posts `tokensChanged` once it holds a new base currency or rate
        case .baseCurrencyChanged, .tokensChanged: showCurrency()
        default: break
        }
    }

    /// Futures shows dollar amounts in the base currency (`PerpsFormatting.currency`), so a new base currency or rate
    /// renders the Futures screens and rows again, which read these values
    private func showCurrency() {
        let currency = PerpsFormatting.currency
        let shown = ShownCurrency(code: currency, rate: PerpsFormatting.dollarRate(currency))
        guard shownCurrency != shown else { return }
        shownCurrency = shown
        // An equal value assigned again notifies no observer
        withMutation(keyPath: \.market) {}
        withMutation(keyPath: \.snapshots) {}
        withMutation(keyPath: \.fills) {}
        withMutation(keyPath: \.assetFills) {}
        withMutation(keyPath: \.operations) {}
        withMutation(keyPath: \.charts) {}
    }

    /// The SDK goes on following an order after its execution returned, and after a restart, so an update applies to an
    /// unsettled operation whenever it comes. A settled one changes only once a long operation recorded it.
    private func receiveOperationUpdate(_ operation: ApiPerpsOperation) {
        guard let previous = operations[operation.id],
              previous.accountId == operation.accountId, previous.assetId == operation.assetId, previous.kind == operation.kind,
              previous.needsReconciliation || recordedIds.contains(operation.id) else { return }
        record(operation)
        // An execution refreshes the account when it ends, and an order that settles outside one has nothing else to
        if executions[operation.id] == nil, previous.blocksTrading, !operation.blocksTrading {
            let accountId = operation.accountId
            Task { [weak self] in await self?.refresh(accountId: accountId, force: true) }
        }
    }

    /// An order a long operation completes outside this store's executions, as one paid from the wallet after its deposit,
    /// has Activity read again once, so its trade lists in the operation's place
    private func readTradesOfCompletedOrders(_ update: ApiUpdate.UpdateOperations) {
        let awaited = update.operations.filter {
            (isTradeAwaited(for: $0) || ($0.order?.isMarginChange == true && $0.state == .completed))
                && tradeReadOperationIds.insert($0.id).inserted
        }
        guard !awaited.isEmpty else { return }
        let accountId = update.accountId
        Task { [weak self] in await self?.refresh(accountId: accountId, force: true) }
    }

    /// Copies the SDK's state of an order a long operation records, which can move on after this store's execution ended,
    /// or without one, and follows it from then on. Nil when the SDK can't report the order. The SDK fails an order it
    /// has no record of, which a long operation still running contradicts, so that state isn't taken.
    public func syncRecordedOperation(_ recorded: ApiOperation) async -> ApiPerpsOperation? {
        guard let order = recorded.order else { return nil }
        guard isSupported, executions[recorded.id] == nil else { return operations[recorded.id] }
        let saved = operations[recorded.id]
            ?? ApiPerpsOperation(id: recorded.id, accountId: recorded.accountId, assetId: order.assetId, kind: order.kind,
                                 createdAt: recorded.createdAt)
        guard let updated = try? await client.reconcile(recorded.accountId, saved), updated.id == recorded.id,
              updated.accountId == recorded.accountId, updated.assetId == order.assetId, updated.kind == order.kind,
              updated.state != "failed" || !recorded.canContinueUnattended,
              executions[recorded.id] == nil else { return operations[recorded.id] }
        recordedIds.insert(recorded.id)
        record(updated)
        return operations[recorded.id]
    }

    /// Copies the SDK's record of each unresolved operation. After an SDK start this restores its lock, and otherwise it
    /// picks up changes no execution reports, such as a withdrawal the SDK found nothing left to send for.
    public func reconcile(accountId: String) async {
        guard isSupported else { return }
        for operation in operations.values where operation.accountId == accountId && operation.needsReconciliation {
            guard executions[operation.id] == nil else { continue }
            if let updated = try? await client.reconcile(accountId, operation), !Task.isCancelled, updated.id == operation.id,
               updated.accountId == accountId, updated.assetId == operation.assetId,
               executions[operation.id] == nil, operations[operation.id] == operation { record(updated) }
        }
        if !Task.isCancelled { await refresh(accountId: accountId) }
    }

    /// Reconciles an account at the shortest interval its watchers ask for, while any of them is alive and has not
    /// called `unwatch`. Screens share one loop per account; it starts with a read and skips reads in the background.
    public func watch(accountId: String, every interval: Duration, by owner: AnyObject, isWatchingOperation: Bool = false) {
        guard isSupported else { return }
        watchers[ObjectIdentifier(owner)] = .init(owner: owner, accountId: accountId, interval: interval,
                                                 isWatchingOperation: isWatchingOperation)
        startWatchLoop(accountId: accountId, every: interval)
    }

    private func startWatchLoop(accountId: String, every interval: Duration) {
        if let loop = watchLoops[accountId], loop.interval <= interval { return }
        watchLoops[accountId]?.task.cancel()
        watchLoops[accountId] = (interval, Task { [weak self] in await self?.runWatchLoop(accountId: accountId) })
    }

    public func unwatch(by owner: AnyObject) {
        watchers[ObjectIdentifier(owner)] = nil
    }

    private func runWatchLoop(accountId: String) async {
        while !Task.isCancelled {
            watchers = watchers.filter { $0.value.owner != nil }
            guard let interval = watchers.values.filter({ $0.accountId == accountId }).map(\.interval).min() else {
                watchLoops[accountId] = nil
                return
            }
            watchLoops[accountId]?.interval = interval
            if isApplicationActive() { await reconcile(accountId: accountId) }
            try? await Task.sleep(for: interval)
        }
    }

    // MARK: - Live prices

    /// Streams the prices of every market while `owner` shows them, until it calls this with false or is released
    public func watchPrices(_ isWatching: Bool, by owner: AnyObject) {
        priceWatchers[ObjectIdentifier(owner)] = isWatching ? PriceWatcher(owner: owner) : nil
        updatePriceStream()
    }

    /// Starts the SDK's stream when a watcher is visible in the active app. It stops a moment after the last one leaves,
    /// so moving between Futures screens keeps the socket, and at once in the background, where iOS soon suspends the web view.
    @objc private func updatePriceStream() {
        priceWatchers = priceWatchers.filter { $0.value.owner != nil }
        let isActive = isApplicationActive()
        let shouldStream = isSupported && !priceWatchers.isEmpty && isActive
        if shouldStream {
            priceStreamStop?.cancel()
            priceStreamStop = nil
            guard !isStreamingPrices else { return }
            isStreamingPrices = true
            sendPriceWatch(true)
        } else if isStreamingPrices, !isActive {
            stopPriceStream()
        } else if isStreamingPrices, priceStreamStop == nil {
            priceStreamStop = Task { [weak self] in
                try? await Task.sleep(for: Self.priceStreamStopDelay)
                guard let self, !Task.isCancelled else { return }
                stopPriceStream()
            }
        }
    }

    private func stopPriceStream() {
        resetPriceStream()
        sendPriceWatch(false)
    }

    func bridgeWillReset() {
        // Only the current SDK can confirm that the active account is still being polled.
        liveAccountId = nil
        accountsAwaitingPositions = Set(snapshots.keys)
        // The old web view may never reply. Detach its queue and invalidate commands still waiting in it.
        bridgeGeneration = UUID()
        for loop in watchLoops.values { loop.task.cancel() }
        watchLoops.removeAll()
        for read in reads.values { read.task.cancel() }
        reads.removeAll()
        loading.removeAll()
        marketRead?.cancel()
        marketRead = nil
        priceWatchCommand?.cancel()
        priceWatchCommand = nil
        resetPriceStream()
    }

    private func resetPriceStream() {
        priceStreamStop?.cancel()
        priceStreamStop = nil
        isStreamingPrices = false
        // The catalogue's data replaces the streamed one, as the SDK publishes its fallback data, which arrives after the stop
        liveContexts = [:]
        for box in liveBoxes.values where box.context != nil { box.context = nil }
    }

    /// Sends the SDK one watch command at a time, so a stop cannot overtake the start before it. A start the SDK refuses
    /// clears the state, so the next screen change asks again.
    private func sendPriceWatch(_ isWatching: Bool) {
        let previous = priceWatchCommand
        var start: Int?
        if isWatching {
            priceStreamStart += 1
            start = priceStreamStart
        }
        priceWatchCommand = Task { [weak self, client, bridgeGeneration] in
            await previous?.value
            guard self?.bridgeGeneration == bridgeGeneration else { return }
            do {
                try await client.watchPrices(isWatching)
            } catch {
                guard let self, let start, start == priceStreamStart, isStreamingPrices else { return }
                resetPriceStream()
            }
        }
    }

    /// A recreated web view starts a fresh SDK without the watch, so a stream that was on, or whose start failed with
    /// the old web view, is started again
    func bridgeDidBecomeReady() {
        for watcher in watchers.values where watcher.owner != nil {
            startWatchLoop(accountId: watcher.accountId, every: watcher.interval)
        }
        resetPriceStream()
        updatePriceStream()
        refreshOtherAccountsPositions()
    }

    /// Keeps the streamed contexts apart from the catalogue, which the screens of other markets also read. A market the
    /// catalogue doesn't list yet gets its context once it does.
    func receivePrices(_ prices: [String: ApiPerpsLiveContext]) {
        guard isStreamingPrices else { return }
        for (id, context) in prices {
            liveContexts[id] = context
            if let box = liveBoxes[id], box.context != context { box.context = context }
        }
    }

    public func retryWithdrawal(operation: ApiPerpsOperation, enclaveToken: EnclaveToken) async throws -> ApiPerpsOperation {
        guard client.supported() else { throw PerpsError.unavailable }
        guard operations[operation.id]?.state == "partial", executions[operation.id] == nil else { throw PerpsError.pending }
        var initial = operation
        initial.state = "running"
        initial.stage = "preparing"
        return await track(initial, submit: { [client] in
            try await client.retryWithdrawal(operation.accountId, enclaveToken, operation.id)
        }, resolveFailure: { result, error in
            let rejected = ["PerpsQuoteExpired", "PerpsOperationPending"].first { String(describing: error).contains($0) }
            result.state = rejected == nil ? "unknown" : "partial"
            result.stage = "withdrawal"
            result.error = rejected ?? "PerpsExecutionUnknown"
        })
    }

    /// Records the position an operation settled into once its fill and a later complete positions read agree.
    @discardableResult
    private func captureReceiptPositions(accountId: String) -> Bool {
        guard let history = fills[accountId], let snapshot = snapshots[accountId], snapshot.unavailableDexs.isEmpty else { return false }
        var captured = false
        for var operation in operations.values where operation.accountId == accountId
            && ["completed", "partial"].contains(operation.state) && operation.receiptPosition == nil {
            guard let quote = operation.reviewedQuote,
                  snapshot.timestamp >= operation.createdAt,
                  let asset = asset(id: operation.assetId),
                  !operations.values.contains(where: {
                      $0.accountId == accountId && $0.assetId == operation.assetId && $0.createdAt > operation.createdAt
                  }),
                  let position = snapshot.positions.first(where: { $0.assetId == operation.assetId }),
                  position.side == quote.side, position.raw.leverage.value == quote.leverage else { continue }
            if operation.kind != "leverage" {
                guard let fill = history.first(where: { $0.coin == asset.name }),
                      operation.orderId != nil, fill.oid == operation.orderId,
                      (operation.positionSize ?? fill.resolvedSizeAfter) == position.size else { continue }
            }
            operation.receiptPosition = position
            operation.receiptPosition?.raw.liquidationPx = nil
            record(operation)
            captured = true
        }
        return captured
    }

    private func record(_ update: ApiPerpsOperation) {
        var operation = update
        if let previous = operations[operation.id] {
            operation.reviewedQuote = previous.reviewedQuote
            operation.receiptPosition = previous.receiptPosition ?? operation.receiptPosition
            operation.receiptDetails = operation.receiptDetails ?? previous.receiptDetails
        }
        if let previous = operations[operation.id], previous.state != operation.state,
           dismissedStatusIDs.remove(operation.id) != nil {
            saveDismissedStatuses(dismissedStatusIDs)
        }
        operations[operation.id] = operation
        saveOperations()
        if operation.state != "running" || operation.stage != "preparing" {
            submissionWaiters.removeValue(forKey: operation.id)?.resume(returning: operation)
        }
    }

    private func saveOperations() {
        #if DEBUG
        guard liveClient == nil else { return }
        let retained = operations.values.filter { !sampleOperationIds.contains($0.id) }.sorted { $0.createdAt > $1.createdAt }
        #else
        let retained = operations.values.sorted { $0.createdAt > $1.createdAt }
        #endif
        save(Array(retained.filter(\.needsReconciliation)) + Array(retained.filter { !$0.needsReconciliation }.prefix(100)))
    }

    private struct AccountRead {
        let task: Task<Void, Never>
        let includesHistory: Bool
        var receivedPositions = false
    }

    private struct ReceiptSource: Equatable {
        let fill: ApiPerpsFill?
        let position: ApiPerpsAccountPosition?
    }

    private struct PriceWatcher {
        weak var owner: AnyObject?
    }

    private static let priceStreamStopDelay: Duration = .seconds(2)

    private struct Watcher {
        weak var owner: AnyObject?
        let accountId: String
        let interval: Duration
        let isWatchingOperation: Bool
    }

    /// A completed receipt is recomputed only when its fill or settled position changes.
    private func updateReceiptDetails(accountId: String, generation: UUID) async {
        for operation in operations.values where operation.accountId == accountId && operation.state == "completed" {
            guard let quote = operation.reviewedQuote else { continue }
            let fill = operation.orderId.flatMap { id in fills[accountId]?.first { $0.oid == id } }
            guard fill != nil || operation.kind == "leverage" || operation.withdrawalAmount != nil else { continue }
            let source = ReceiptSource(fill: fill, position: operation.receiptPosition)
            guard receiptSources[operation.id] != source else { continue }
            let input = ApiPerpsReceiptInput(quote: quote, operation: operation, position: operation.receiptPosition, fill: fill)
            guard var details = try? await client.receiptDetails(input),
                  generations[accountId] == generation, !Task.isCancelled else { continue }
            receiptSources[operation.id] = source
            guard var current = operations[operation.id], current.state == operation.state,
                  current.receiptDetails != details else { continue }
            details.fees = details.fees ?? current.receiptDetails?.fees
            details.receiveAmount = details.receiveAmount ?? current.receiptDetails?.receiveAmount
            details.remainingCollateral = details.remainingCollateral ?? current.receiptDetails?.remainingCollateral
            current.receiptDetails = details
            record(current)
        }
    }
}

#if DEBUG
extension PerpsStore {
    /// Answers every account's Futures reads and orders with `demoClient` in place of the SDK, or with the SDK again when
    /// nil. Either way the accounts' data goes until the next reads bring it. Nothing the sample answers is saved, and the
    /// SDK's pushes don't replace it; the accounts' own orders come back with the SDK.
    public func useDemoClient(_ demoClient: PerpsClient?) {
        if let demoClient {
            if liveClient == nil {
                liveClient = client
                liveOperations = operations
                operations = [:]
            }
            client = demoClient
        } else {
            guard let liveClient else { return }
            client = liveClient
            self.liveClient = nil
            operations = liveOperations
            liveOperations = [:]
        }
        isSupported = client.supported()
        resetAccounts()
    }

    public var isUsingDemoClient: Bool { liveClient != nil }

    /// Keeps the order a sample of the demo menu stands in with, such as the quote its review had, as the SDK's orders
    /// are kept, so its rows and its status read it as their own. It is never saved.
    public func setSampleOperation(_ operation: ApiPerpsOperation) {
        sampleOperationIds.insert(operation.id)
        operations[operation.id] = operation
    }

    /// Forgets the orders of the samples whose IDs `isRemoved` picks
    public func removeSampleOperations(where isRemoved: (String) -> Bool) {
        for id in sampleOperationIds where isRemoved(id) {
            sampleOperationIds.remove(id)
            operations[id] = nil
        }
    }
}
#endif

public enum PerpsError: LocalizedError {
    case pending, expired, unavailable, invalidResponse

    public var errorDescription: String? {
        switch self {
        case .pending: lang("PerpsOperationPending")
        case .expired: lang("PerpsQuoteExpired")
        case .unavailable: lang("PerpsUnavailable")
        case .invalidResponse: lang("PerpsExecutionUnknown")
        }
    }
}

@MainActor public enum PerpsAvailability {
    public static func canRead(_ account: MAccount, store: PerpsStore = .shared) -> Bool {
        store.isSupported && account.network == .mainnet && account.byChain["arbitrum"] != nil
    }

    public static func canDeposit(_ account: MAccount, store: PerpsStore = .shared) -> Bool {
        store.snapshotErrors[account.id] == nil
            && store.snapshots[account.id]?.abstractionMode == "unifiedAccount" && canTrade(account, store: store, for: .entry)
    }

    /// Whether the account can sign an operation of `scope` and the user's region allows it
    public static func canTrade(_ account: MAccount, store: PerpsStore = .shared, for scope: PerpsOperationScope = .entry) -> Bool {
        canSign(account, store: store) && store.regionAccess.allows(scope)
    }

    /// Everything else is available on this build and network, so only a wallet with Arbitrum is missing.
    public static func requiresMultichainAccount(_ account: MAccount, store: PerpsStore = .shared) -> Bool {
        store.isSupported && account.network == .mainnet && account.byChain["arbitrum"] == nil
    }

    /// The account's own limit comes first: it holds in every region
    public static func tradingUnavailableReason(_ account: MAccount, store: PerpsStore = .shared,
                                                for scope: PerpsOperationScope = .entry) -> String? {
        guard !canTrade(account, store: store, for: scope) else { return nil }
        if requiresMultichainAccount(account, store: store) { return lang("PerpsRequiresMultichainWallet") }
        guard canSign(account, store: store) else {
            return lang(store.snapshots[account.id]?.tradingAvailability?.reason ?? "PerpsUnavailable")
        }
        return store.regionAccess.notice
    }

    /// What the region leaves, when the region alone stops an operation of `scope` the account could sign
    public static func regionLimit(_ account: MAccount, store: PerpsStore = .shared, for scope: PerpsOperationScope = .entry) -> String? {
        guard canSign(account, store: store), !store.regionAccess.allows(scope) else { return nil }
        return store.regionAccess.notice
    }

    /// Whether the account itself can sign Futures operations, wherever the user is
    public static func canSign(_ account: MAccount, store: PerpsStore = .shared) -> Bool {
        canRead(account, store: store) && store.snapshots[account.id]?.tradingAvailability?.isAvailable == true
    }
}

private struct ShownCurrency: Equatable {
    let code: MBaseCurrency
    let rate: Double
}

/// The streamed context of one catalogue market
@Perceptible @MainActor final class PerpsLiveContextBox {
    var context: ApiPerpsLiveContext?

    init() {}
}
