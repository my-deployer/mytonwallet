import Dependencies
import Foundation
import GRDB
import Testing
@testable import WalletCore

@MainActor
@Suite("Activity List Background Pagination", .serialized)
struct ActivityListBackgroundPaginationTests {
    enum Outcome: CaseIterable, Sendable {
        case visibleHistory, endOfHistory, failure, noProgress
    }

    @Test(arguments: Outcome.allCases)
    func `filtered pages continue without visible rows and stop appropriately`(outcome: Outcome) async throws {
        let db = try DatabaseQueue()
        try makeMigrator().migrate(db)
        let accountId = UUID().uuidString + "-mainnet"
        try await db.write { db in
            try MAccount(id: accountId, title: "Pagination test", type: .view,
                         byChain: ["ton": AccountChain(address: "test")]).insert(db)
            try _ActivityStore.AccountState(accountId: accountId, byId: [:], idsMain: [],
                idsByTokenId: ["toncoin": []], isHistoryEndReachedByTokenId: ["toncoin": false]).insert(db)
        }
        let pages = Pages(outcome: outcome)
        let store = _ActivityStore { _, limit, tokenId, cursor in
            #expect(limit == 60)
            #expect(tokenId == "ton:native")
            return try await pages.fetch(cursor: cursor)
        }
        await store.use(db: db)
        let delegate = Delegate()
        let model = await withDependencies {
            $0.context = .test
            $0.accountStore = _AccountStore(db: db)
        } operation: {
            await ActivityListViewModel(accountId: accountId, token: .TONCOIN,
                                        delegate: delegate, activitiesStore: store)
        }

        // No collection view or loading row ever requests another page.
        await model.requestMoreIfNeeded()
        for _ in 0..<200 {
            if await model.loadMoreTask == nil { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(await model.loadMoreTask == nil)
        #expect(await pages.cursors.count == 4)
        let cursors = await pages.cursors
        #expect(cursors.first == .some(nil))
        #expect(cursors.dropFirst().allSatisfy { $0 != nil })
        let timestamps = cursors.compactMap { $0 }
        if outcome != .noProgress {
            #expect(zip(timestamps, timestamps.dropFirst()).allSatisfy { $0 > $1 })
        }

        let transactions = model.snapshot.itemIdentifiers.filter {
            if case .transaction = $0.value { return true }
            return false
        }
        switch outcome {
        case .visibleHistory:
            #expect(transactions.count == 60)
            #expect(model.isEndReached != true)
            #expect(!model.hasLoadError)
        case .endOfHistory:
            #expect(transactions.isEmpty)
            #expect(model.isEndReached == true)
            #expect(!model.hasLoadError)
            await model.requestMoreIfNeeded()
        case .failure:
            #expect(transactions.isEmpty)
            #expect(model.isEndReached != true)
            #expect(model.hasLoadError)
        case .noProgress:
            #expect(transactions.isEmpty)
            #expect(model.isEndReached != true)
            #expect(!model.hasLoadError)
        }
        try await Task.sleep(for: .milliseconds(100))
        #expect(await pages.cursors.count == 4)
    }

    enum HistorySource: CaseIterable, Sendable {
        /// The backend transport: a page holds the activities at or before the cursor, so the page past the oldest
        /// activity repeats it rather than coming back empty
        case transport
        /// The backend transport of a wallet whose oldest activity is a swap of the backend, which the cursor of the
        /// next page skips: the page past the oldest transaction repeats it and the swap
        case transportEndingWithSwap
        /// A chain whose pages come back one short of the limit, which reports no more although older activities remain
        case shortChainPages
    }

    @Test(arguments: HistorySource.allCases)
    func `main history ends with its oldest activity and only there`(source: HistorySource) async throws {
        let db = try DatabaseQueue()
        try makeMigrator().migrate(db)
        let accountId = UUID().uuidString + "-mainnet"
        try await db.write { db in
            try MAccount(id: accountId, title: "Pagination test", type: .view,
                         byChain: ["ton": AccountChain(address: "test")]).insert(db)
            try _ActivityStore.AccountState(accountId: accountId, byId: [:], idsMain: []).insert(db)
        }
        let history = History(source: source, count: 100)
        let store = _ActivityStore { _, limit, tokenId, cursor in
            #expect(tokenId == nil)
            return try await history.fetch(limit: limit, cursor: cursor)
        }
        await store.use(db: db)
        let model = await withDependencies {
            $0.context = .test
            $0.accountStore = _AccountStore(db: db)
        } operation: {
            await ActivityListViewModel(accountId: accountId, token: nil,
                                        delegate: Delegate(), activitiesStore: store)
        }
        func transactionCount() -> Int {
            model.snapshot.itemIdentifiers.filter {
                if case .transaction = $0.value { return true }
                return false
            }.count
        }
        func waitForLoad() async throws {
            for _ in 0..<200 {
                if await model.loadMoreTask == nil { return }
                try await Task.sleep(for: .milliseconds(10))
            }
        }

        await model.requestMoreIfNeeded()
        try await waitForLoad()
        #expect(transactionCount() == 100)
        #expect(model.isEndReached != true)
        #expect(model.snapshot.itemIdentifiers.contains(.loadingMore))

        // The loading row under the oldest activity scrolls into view
        await model.rowDidBecomeVisible(.loadingMore)
        try await waitForLoad()
        #expect(transactionCount() == 100)
        #expect(model.isEndReached == true)
        #expect(!model.snapshot.itemIdentifiers.contains(.loadingMore))
        #expect(await history.requestCount == 3)

        await model.requestMoreIfNeeded()
        try await Task.sleep(for: .milliseconds(100))
        #expect(await history.requestCount == 3)
    }

    @Test
    func `a full page of one moment with more behind it does not end the main history`() async throws {
        let db = try DatabaseQueue()
        try makeMigrator().migrate(db)
        let accountId = UUID().uuidString + "-mainnet"
        try await db.write { db in
            try MAccount(id: accountId, title: "Pagination test", type: .view,
                         byChain: ["ton": AccountChain(address: "test")]).insert(db)
            try _ActivityStore.AccountState(accountId: accountId, byId: [:], idsMain: []).insert(db)
        }
        let history = History(source: .transport,
                              timestamps: Array(repeating: 30_000_000, count: 60) + [29_999_000, 29_998_000])
        let store = _ActivityStore { _, limit, _, cursor in
            try await history.fetch(limit: limit, cursor: cursor)
        }
        await store.use(db: db)
        let model = await withDependencies {
            $0.context = .test
            $0.accountStore = _AccountStore(db: db)
        } operation: {
            await ActivityListViewModel(accountId: accountId, token: nil,
                                        delegate: Delegate(), activitiesStore: store)
        }

        await model.requestMoreIfNeeded()
        for _ in 0..<200 {
            if await model.loadMoreTask == nil { break }
            try await Task.sleep(for: .milliseconds(10))
        }

        #expect(await history.requestCount == 2)
        #expect(model.isEndReached != true)
        #expect(model.snapshot.itemIdentifiers.contains(.loadingMore))
    }

    private actor History {
        let source: HistorySource
        let timestamps: [Int64]
        var requestCount = 0

        init(source: HistorySource, count: Int) {
            self.source = source
            timestamps = (0..<count).map { 30_000_000 - Int64($0) * 1000 }
        }

        init(source: HistorySource, timestamps: [Int64]) {
            self.source = source
            self.timestamps = timestamps
        }

        func fetch(limit: Int, cursor: Int64?) throws -> ApiActivitySliceResult {
            requestCount += 1
            let isTransport = source != .shortChainPages
            let start = cursor.map { cursor in
                timestamps.firstIndex { isTransport ? $0 <= cursor : $0 < cursor } ?? timestamps.count
            } ?? 0
            let end = min(start + (isTransport ? limit : limit - 1), timestamps.count)
            let activities = try (start..<end).map { index in
                let timestamp = timestamps[index]
                let isSwap = source == .transportEndingWithSwap && index == timestamps.count - 1
                return try JSONDecoder().decode(ApiActivity.self, from: Data((isSwap ? """
                {"kind":"swap","id":"swap-\(index)::backend-swap","timestamp":\(timestamp),
                 "from":"solana:native","fromAmount":"0.32","to":"ton:native","toAmount":"0.13",
                 "transactionIds":{},"status":"completed"}
                """ : """
                {"kind":"transaction","id":"tx-\(index)","timestamp":\(timestamp),
                 "amount":"-1000000000","fromAddress":"from","toAddress":"to","fee":"0",
                 "tokenId":"ton:native","isIncoming":false,"status":"confirmed"}
                """).utf8))
            }
            return ApiActivitySliceResult(activities: activities, hasMore: isTransport && end < timestamps.count)
        }
    }

    private actor Pages {
        let outcome: Outcome
        var cursors: [Int64?] = []

        init(outcome: Outcome) { self.outcome = outcome }

        func fetch(cursor: Int64?) throws -> ApiActivitySliceResult {
            cursors.append(cursor)
            let page = cursors.count
            guard page <= 4 else { throw URLError(.badServerResponse) }
            if page == 4 {
                switch outcome {
                case .endOfHistory: return ApiActivitySliceResult(activities: [], hasMore: false)
                case .failure: throw URLError(.notConnectedToInternet)
                case .visibleHistory, .noProgress: break
                }
            }
            let activities = try (0..<60).map { index in
                let pageIndex = outcome == .noProgress ? (page - 1) % 2 : page - 1
                let number = pageIndex * 60 + index
                return try JSONDecoder().decode(ApiActivity.self, from: Data("""
                {"kind":"transaction","id":"tx-\(number)","timestamp":\(30_000_000 - number * 1000),
                 "amount":"-1000000000","fromAddress":"from","toAddress":"to","fee":"0",
                 "tokenId":"ton:native","isIncoming":false,"status":"confirmed","shouldHide":\(page < 4 || outcome == .noProgress)}
                """.utf8))
            }
            return ApiActivitySliceResult(activities: activities, hasMore: true)
        }
    }

    private final class Delegate: ActivityListViewModelDelegate {
        func activityViewModelChanged() {}
    }
}
