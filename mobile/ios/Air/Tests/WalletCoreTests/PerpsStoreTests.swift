import Foundation
import Testing
import WalletContext
@testable import WalletCore

@Suite @MainActor
struct PerpsStoreTests {
    /// One saved record this version cannot read must not discard pending trades or withdrawals awaiting recovery.
    @Test func savedOperationsSurviveARecordThatCannotBeRead() throws {
        let kept = ApiPerpsOperation(id: "kept", accountId: "a", assetId: "hyperliquid:hl:BTC", kind: "close", createdAt: 0)
        var records = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode([kept, kept])) as? [[String: Any]])
        records[0]["id"] = "unreadable"
        records[0]["createdAt"] = "yesterday"
        let decoded = PerpsStore.decodeOperations(try JSONSerialization.data(withJSONObject: records))
        #expect(decoded.map(\.id) == ["kept"])
    }

    @Test func filledWithdrawalBlocksOnlyUnsafeNewOrders() async throws {
        var partial = ApiPerpsOperation(id: "withdraw", accountId: "a", assetId: "hyperliquid:hl:BTC", kind: "close", createdAt: 0)
        partial.state = "partial"
        partial.stage = "finished"
        partial.orderStatus = "filled"
        partial.orderId = 42
        let store = PerpsStore(client: client(), load: { [partial] }, save: { _ in })
        #expect(store.pendingOperation(accountId: "a")?.id == partial.id)
        #expect(store.visibleOperationStatus(accountId: "a")?.id == partial.id)
        #expect(store.pendingOperation(accountId: "a", assetId: "hyperliquid:hl:ETH", kind: "reduce") == nil)
        #expect(store.pendingOperation(accountId: "a", assetId: "hyperliquid:hl:ETH", kind: "close") == nil)
        #expect(store.pendingOperation(accountId: "a", assetId: partial.assetId, kind: "close")?.id == partial.id)
        #expect(store.pendingOperation(accountId: "a", assetId: "hyperliquid:hl:ETH", kind: "increase")?.id == partial.id)
        #expect(store.pendingOperation(accountId: "a", assetId: "hyperliquid:hl:ETH", kind: "open")?.id == partial.id)

        partial.state = "unknown"
        let unknown = PerpsStore(client: client(), load: { [partial] }, save: { _ in })
        #expect(unknown.pendingOperation(accountId: "a", assetId: "hyperliquid:hl:ETH", kind: "close") == nil)
        partial.state = "running"
        let running = PerpsStore(client: client(), load: { [partial] }, save: { _ in })
        running.walletCore(event: .perpsOperationUpdated(.init(operation: partial)))
        #expect(running.pendingOperation(accountId: "a", assetId: "hyperliquid:hl:ETH", kind: "close") != nil)
        partial.state = "partial"
        partial.orderStatus = nil
        let unconfirmed = PerpsStore(client: client(), load: { [partial] }, save: { _ in })
        #expect(unconfirmed.pendingOperation(accountId: "a", assetId: "hyperliquid:hl:ETH", kind: "close") != nil)
    }

    @Test func marketsOwnOperationComesBeforeANewerOneOfAnotherMarket() {
        var own = ApiPerpsOperation(id: "own", accountId: "a", assetId: "hyperliquid:hl:BTC", kind: "reduce", createdAt: 0)
        own.state = "partial"
        own.orderStatus = "filled"
        own.orderId = 42
        var other = ApiPerpsOperation(id: "other", accountId: "a", assetId: "hyperliquid:hl:ETH", kind: "close", createdAt: 1)
        other.state = "partial"
        let store = PerpsStore(client: client(), load: { [own, other] }, save: { _ in })
        #expect(store.pendingOperation(accountId: "a", assetId: own.assetId, kind: "reduce")?.id == own.id)
        #expect(store.pendingOperation(accountId: "a")?.id == other.id)
    }

    @Test func anotherPositionCanBeReducedWhileFilledWithdrawalRemainsTracked() async throws {
        var partial = ApiPerpsOperation(id: "withdraw", accountId: "a", assetId: "hyperliquid:hl:ETH", kind: "close", createdAt: 0)
        partial.state = "partial"
        partial.orderStatus = "filled"
        partial.orderId = 42
        var client = client()
        var didExecute = false
        client.execute = { account, _, _, id in
            didExecute = true
            var completed = ApiPerpsOperation(id: id, accountId: account, assetId: "hyperliquid:hl:BTC", kind: "reduce", createdAt: 1)
            completed.state = "completed"
            completed.stage = "finished"
            return completed
        }
        let store = PerpsStore(client: client, load: { [partial] }, save: { _ in })
        var review = try quote()
        review.kind = "reduce"
        #expect(try await store.execute(quote: review, enclaveToken: "test").state == "completed")
        #expect(didExecute)
        #expect(store.operations[partial.id]?.state == "partial")
    }

    @Test func backendPagesDeduplicateAndSurvivePolling() async throws {
        let fill = try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
        {"activityId":"BTC/42","assetId":"hyperliquid:hl:BTC","coin":"BTC","oid":42,
        "time":2000,"eventKind":"increased","positionSide":"long","feeToken":"USDC"}
        """.utf8))
        #expect(fill.id == "BTC/42")
        #expect(fill.positionSize == nil)
        #expect(fill.fee == nil)
        var older = fill
        older.activityId = "BTC/41"
        older.time = 1000
        var client = client()
        client.history = { _, _ in .init(fills: [fill], nextCursor: "page2") }
        var pages = 0
        client.historyPage = { account, cursor in
            #expect(account == "a")
            #expect(cursor == "page2")
            pages += 1
            return .init(fills: [fill, older])
        }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        await store.refresh(accountId: "a")
        await store.loadMoreHistory(accountId: "a")
        await store.refresh(accountId: "a")
        await store.loadMoreHistory(accountId: "a")
        #expect(pages == 1)
        #expect(store.fills["a"]?.map(\.id) == ["BTC/42", "BTC/41"])
        #expect(store.historyCursors["a"] == nil)
    }

    @Test func marginJournalContinuesWithoutTradesOrLocalOrders() async throws {
        var client = client()
        let entry = ApiPerpsMarginTopUp(activityId: "m1", assetId: "BTC", side: .short, marginAmount: "0.000001",
                                        leverage: 2, status: "completed", timestamp: 2)
        var latest = entry
        client.history = { _, _ in
            var page = ApiPerpsActivityHistory(fills: [], hasActivity: true)
            page.marginTopUps = [latest]
            page.nextMarginTopUpCursor = latest == entry ? "older" : "gap"
            return page
        }
        client.marginPage = { account, cursor, asset in
            if cursor == "gap" {
                var missing = entry
                missing.activityId = "m3"
                missing.timestamp = 3
                var page = ApiPerpsActivityHistory(fills: [], hasActivity: true)
                page.marginTopUps = [missing]
                return page
            }
            #expect(account == "a" && cursor == "older" && asset == nil)
            var page = ApiPerpsActivityHistory(fills: [], hasActivity: true)
            var stale = entry
            stale.status = "pending"
            var older = entry
            older.activityId = "m2"
            older.timestamp = 1
            page.marginTopUps = [stale, older]
            return page
        }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        await store.refresh(accountId: "a")
        await store.loadMoreHistory(accountId: "a")
        #expect(store.marginTopUps["a"]?.map(\.activityId) == ["m1", "m2"])
        #expect(store.marginTopUps["a"]?.first == entry)
        #expect(store.fills["a"]?.isEmpty == true)
        latest.activityId = "m4"
        latest.timestamp = 4
        await store.refresh(accountId: "a")
        await store.loadMoreHistory(accountId: "a")
        #expect(store.marginTopUps["a"]?.map(\.activityId) == ["m4", "m3", "m1", "m2"])
        store.removeAccount("a")
        #expect(store.marginTopUps["a"] == nil)
    }

    @Test func restoredMarginWaitsForItsActivityWithoutSubmittingAgain() async {
        var client = client()
        var initial = ApiPerpsOperation(id: "order", accountId: "a", assetId: "BTC", kind: "marginTopUp", createdAt: 0)
        initial.activityId = "margin-1"
        client.reconcile = { _, saved in
            #expect(saved.activityId == "margin-1")
            var settled = saved
            settled.state = "completed"
            return settled
        }
        client.execute = { _, _, _, _ in Issue.record("Must not submit again"); return initial }
        let store = PerpsStore(client: client, load: { [initial] }, save: { _ in })
        #expect(store.pendingOperation(accountId: "a")?.activityId == "margin-1")
        await store.reconcile(accountId: "a")
        #expect(store.operations["order"]?.state == "completed")
        #expect(store.pendingOperation(accountId: "a") == nil)
    }

    @Test func deletingAccountDiscardsPendingHistoryPage() async throws {
        var client = client()
        client.history = { _, _ in .init(fills: [], nextCursor: "page2") }
        var response: CheckedContinuation<ApiPerpsActivityHistory, Never>?
        client.historyPage = { _, _ in await withCheckedContinuation { response = $0 } }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        await store.refresh(accountId: "a")
        let task = Task { await store.loadMoreHistory(accountId: "a") }
        while response == nil { await Task.yield() }
        store.removeAccount("a")
        response?.resume(returning: .init(fills: [], nextCursor: "page3"))
        await task.value
        #expect(store.fills["a"] == nil)
        #expect(store.historyCursors["a"] == nil)
    }

    @Test func historyIsAccountScopedAndFailedRefreshPreservesIt() async throws {
        let fill = try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
        {"activityId":"BTC/42","coin":"BTC","oid":42,"time":1,"eventKind":"opened","positionSide":"long","feeToken":"USDC"}
        """.utf8))
        var client = client()
        var fail = false
        client.positions = { _ in .init(positions: [], totalEquity: "0", totalPnl: "0", timestamp: 1, unavailableDexs: []) }
        client.history = { account, _ in
            if fail { throw PerpsError.invalidResponse }
            return .init(fills: account == "a" ? [fill, fill] : [])
        }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        await store.refresh(accountId: "a")
        await store.refresh(accountId: "b")
        #expect(store.fills["a"] == [fill])
        #expect(store.fills["b"] == [])
        fail = true
        await store.refresh(accountId: "a")
        #expect(store.fills["a"] == [fill])
        store.removeAccount("a")
        #expect(store.fills["a"] == nil)
    }

    @Test func walletRefreshReadsPositionsOnlyAndFuturesStillReadsActivity() async throws {
        var historyReads = 0
        var client = client()
        client.positions = { _ in .init(positions: [], totalEquity: "0", totalPnl: "0", timestamp: 1, unavailableDexs: []) }
        client.history = { _, _ in
            historyReads += 1
            return .init(fills: [])
        }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        await store.refresh(accountId: "a", includesHistory: false)
        #expect(store.snapshots["a"] != nil)
        #expect(historyReads == 0)
        await store.refresh(accountId: "a")
        #expect(historyReads == 1)
    }

    /// An order a long operation completed stands in for its trade until Activity lists it, and Activity is read again then
    @Test func completedOrderAwaitsItsTradeUntilActivityListsIt() async throws {
        let now = Int64(Date.now.timeIntervalSince1970 * 1000)
        let operation = try JSONDecoder().decode(ApiOperation.self, from: Data("""
        {"id":"op","kind":"perpsOrder","accountId":"a","state":"completed","steps":[],"createdAt":\(now),"updatedAt":\(now),
        "order":{"kind":"open","assetId":"hyperliquid:hl:BTC","side":"long","leverage":2,"amount":"12","result":{"orderId":7}}}
        """.utf8))
        let trade = try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
        {"activityId":"BTC/7","assetId":"hyperliquid:hl:BTC","coin":"BTC","oid":7,"time":\(now),"eventKind":"opened",
        "positionSide":"long","feeToken":"USDC"}
        """.utf8))
        var history: [ApiPerpsFill] = []
        var historyReads = 0
        var client = client()
        client.history = { _, _ in
            historyReads += 1
            return .init(fills: history)
        }
        let asset = try JSONDecoder().decode(ApiPerpsAsset.self, from: Data("""
        {"id":"hyperliquid:hl:BTC","name":"BTC","symbol":"BTC","dex":"","szDecimals":5,"maxLeverage":40,"context":{"markPx":"1"}}
        """.utf8))
        client.assetDetail = { _, _, _ in .init(asset: asset, history: .init(fills: [trade])) }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        await store.refresh(accountId: "a")
        await store.refreshAsset(accountId: "a", assetId: asset.id)
        #expect(!store.isTradeAwaited(for: operation, inMarket: asset.id))
        try #require(store.isTradeAwaited(for: operation))

        history = [trade]
        store.walletCore(event: .updateOperations(.init(accountId: "a", operations: [operation])))
        let deadline = ContinuousClock.now.advanced(by: .seconds(2))
        while historyReads < 2 || store.loading.contains("a"), ContinuousClock.now < deadline {
            await Task.yield()
        }
        #expect(historyReads == 2)
        #expect(!store.isTradeAwaited(for: operation))
    }

    /// An order ID names an order within the book of one market, so a trade of another market with the same ID leaves the
    /// order standing in for its own trade
    @Test func completedOrderAwaitsItsTradePastATradeOfAnotherMarketWithItsOrderId() async throws {
        let now = Int64(Date.now.timeIntervalSince1970 * 1000)
        let operation = try JSONDecoder().decode(ApiOperation.self, from: Data("""
        {"id":"op","kind":"perpsOrder","accountId":"a","state":"completed","steps":[],"createdAt":\(now),"updatedAt":\(now),
        "order":{"kind":"open","assetId":"hyperliquid:hl:BTC","side":"long","leverage":2,"amount":"12","result":{"orderId":7}}}
        """.utf8))
        let otherMarket = try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
        {"activityId":"ETH/7","assetId":"hyperliquid:hl:ETH","coin":"ETH","oid":7,"time":\(now),"eventKind":"opened",
        "positionSide":"long","feeToken":"USDC"}
        """.utf8))
        // Read before trades carried the market, and in a market the catalogue doesn't name
        let unnamedMarket = try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
        {"coin":"ETH","oid":7,"time":\(now),"eventKind":"opened","positionSide":"long","feeToken":"USDC"}
        """.utf8))
        var client = client()
        client.history = { _, _ in .init(fills: [otherMarket, unnamedMarket]) }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        await store.refresh(accountId: "a")
        try #require(store.fills["a"]?.count == 2)
        #expect(store.isTradeAwaited(for: operation))
        #expect(store.isTradeAwaited(for: operation, inMarket: "hyperliquid:hl:BTC"))
    }

    @Test func completedReceiptIsComputedAgainOnlyWhenItsFillChanges() async throws {
        func fill(fee: String) throws -> ApiPerpsFill {
            try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
            {"activityId":"BTC/7","coin":"BTC","oid":7,"time":1,"eventKind":"opened","positionSide":"long","fee":"\(fee)","feeToken":"USDC"}
            """.utf8))
        }
        var history = [try fill(fee: "0.1")]
        var operation = ApiPerpsOperation(id: "done", accountId: "a", assetId: "hyperliquid:hl:BTC", kind: "open", createdAt: 0)
        operation.state = "completed"
        operation.stage = "finished"
        operation.orderId = 7
        operation.reviewedQuote = try quote()
        var receiptReads = 0
        var client = client()
        client.history = { _, _ in .init(fills: history) }
        client.receiptDetails = { input in
            receiptReads += 1
            return .init(receiveAmount: input.fill?.fee)
        }
        let store = PerpsStore(client: client, load: { [operation] }, save: { _ in })
        await store.refresh(accountId: "a")
        await store.refresh(accountId: "a")
        #expect(receiptReads == 1)
        history = [try fill(fee: "0.2")]
        await store.refresh(accountId: "a")
        #expect(receiptReads == 2)
        #expect(store.operations["done"]?.receiptDetails?.receiveAmount == "0.2")
    }

    @Test func marketPagesStayOutOfAccountActivity() async throws {
        let snapshot = ApiPerpsAccountSnapshot(positions: [], totalEquity: "0", totalPnl: "0", timestamp: 1, unavailableDexs: [])
        let asset = try JSONDecoder().decode(ApiPerpsAsset.self, from: Data("""
        {"id":"hyperliquid:hl:BTC","name":"BTC","symbol":"BTC","dex":"","szDecimals":5,"maxLeverage":40,"context":{"markPx":"1"}}
        """.utf8))
        func fill(_ id: String, time: Int64) throws -> ApiPerpsFill {
            try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
            {"activityId":"\(id)","coin":"BTC","time":\(time),"eventKind":"opened","positionSide":"long","feeToken":"USDC"}
            """.utf8))
        }
        let recent = try fill("recent", time: 2)
        let older = try fill("older", time: 1)
        // The market page was read before the account refresh updated the same activity.
        let staleRecent = try fill("recent", time: 0)
        var refreshDuringMarketRead: () async -> Void = {}
        var client = client()
        client.positions = { _ in snapshot }
        client.history = { _, _ in .init(fills: [recent]) }
        client.assetDetail = { _, _, _ in
            await refreshDuringMarketRead()
            return .init(asset: asset, history: .init(fills: [older, staleRecent]))
        }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        refreshDuringMarketRead = { await store.refresh(accountId: "a") }
        await store.refreshAsset(accountId: "a", assetId: asset.id)
        #expect(store.fills["a"]?.map(\.id) == ["recent"])
        #expect(store.fills(accountId: "a", assetId: asset.id)?.map(\.id) == ["recent", "older"])
        #expect(store.fills(accountId: "a", assetId: asset.id)?.first?.time == 2)
        #expect(store.fill(accountId: "a", id: "older")?.time == 1)
        #expect(store.hasActivityHistory["a"] == true)
        store.removeAccount("a")
        #expect(store.fills(accountId: "a", assetId: asset.id) == nil)
    }

    /// An old trade leaves the account's refreshed first page, so a market read is the only one that sees it settle.
    @Test func marketReadUpdatesTheAccountCopyOfATrade() async throws {
        let asset = try JSONDecoder().decode(ApiPerpsAsset.self, from: Data("""
        {"id":"hyperliquid:hl:BTC","name":"BTC","symbol":"BTC","dex":"","szDecimals":5,"maxLeverage":40,"context":{"markPx":"1"}}
        """.utf8))
        func fill(status: String) throws -> ApiPerpsFill {
            try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
            {"activityId":"trade","coin":"BTC","time":1,"eventKind":"closed","positionSide":"long","feeToken":"USDC",
            "withdrawal":{"amount":"1","bridgeFee":"0.2","receivedAmount":"0.8","status":"\(status)"}}
            """.utf8))
        }
        let pending = try fill(status: "pending")
        var client = client()
        client.history = { _, _ in .init(fills: [pending]) }
        client.assetDetail = { _, _, _ in .init(asset: asset, history: .init(fills: [try fill(status: "completed")])) }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        await store.refresh(accountId: "a")
        #expect(store.fill(accountId: "a", id: "trade")?.withdrawal?.status == "pending")
        await store.refreshAsset(accountId: "a", assetId: asset.id)
        #expect(store.fills["a"]?.first?.withdrawal?.status == "completed")
        #expect(store.fill(accountId: "a", id: "trade")?.withdrawal?.status == "completed")
        #expect(store.fills(accountId: "a", assetId: asset.id)?.first?.withdrawal?.status == "completed")
    }

    @Test func catalogueKeepsAnAssetItStopsListingWhileAPositionIsOpen() async throws {
        func asset(_ name: String) throws -> ApiPerpsAsset {
            try JSONDecoder().decode(ApiPerpsAsset.self, from: Data("""
            {"id":"hyperliquid:hl:\(name)","name":"\(name)","symbol":"\(name)","dex":"","szDecimals":5,"maxLeverage":40,"context":{"markPx":"1"}}
            """.utf8))
        }
        let position = try JSONDecoder().decode(ApiPerpsAccountPosition.self, from: Data("""
        {"id":"a/hyperliquid:hl:BTC","assetId":"hyperliquid:hl:BTC","dex":"","side":"long","size":"0.01",
        "collateral":"99.8","equity":"100","liquidationWarningPrice":"36000","isNearLiquidation":true,
        "raw":{"coin":"BTC","entryPx":"60000","liquidationPx":"30000",
        "leverage":{"type":"isolated","value":2},"marginUsed":"100","positionValue":"600","returnOnEquity":"0",
        "szi":"0.01","unrealizedPnl":"0.2"}}
        """.utf8))
        let (btc, eth, sol) = (try asset("BTC"), try asset("ETH"), try asset("SOL"))
        var catalogue = ApiPerpsMarketSnapshot(assets: [btc, eth, sol], assetsFetchedAt: 1)
        var positions = [position]
        var client = client()
        client.marketSnapshot = { catalogue }
        client.positions = { _ in
            .init(positions: positions, totalEquity: "100", totalPnl: "0",
                  timestamp: Int64(Date.now.timeIntervalSince1970 * 1000), unavailableDexs: [])
        }
        var starts = 0
        var oldWatch: CheckedContinuation<Void, Never>?
        client.watchPrices = { isWatching in
            guard isWatching else { return }
            starts += 1
            if starts == 1 {
                await withCheckedContinuation { oldWatch = $0 }
            }
        }
        let store = PerpsStore(client: client, currentAccountId: { "a" }, load: { [] }, save: { _ in })
        await store.refresh(accountId: "a")

        catalogue = .init(assets: [sol], assetsFetchedAt: 2)
        await store.receiveAssetsUpdate(.init(langCode: nil, fetchedAt: 2))
        #expect(store.market?.assetsFetchedAt == 2)
        #expect(store.asset(id: btc.id)?.name == "BTC")
        #expect(store.asset(named: "BTC")?.id == btc.id)
        #expect(store.asset(id: eth.id) == nil)

        store.isApplicationActive = { true }
        let owner = NSObject()
        store.watchPrices(true, by: owner)
        store.receivePrices([btc.id: .init(markPx: "36000.01")])
        #expect(store.displayedPosition(position, accountId: "a").isNearLiquidation == false)
        store.receivePrices([btc.id: .init(isFallbackMark: true, markPx: "37000")])
        #expect(store.displayedPosition(position, accountId: "a").isNearLiquidation == true)

        var snapshot = try #require(store.snapshots["a"])
        snapshot.unavailableDexs = ["xyz"]
        store.walletCore(event: .updatePerpsPositions(.init(accountId: "a", snapshot: snapshot)))
        store.receivePrices([btc.id: .init(markPx: "37000")])
        #expect(store.displayedPosition(position, accountId: "a").isNearLiquidation == true)

        snapshot.unavailableDexs = []
        snapshot.timestamp = 1
        store.walletCore(event: .updatePerpsPositions(.init(accountId: "a", snapshot: snapshot)))
        #expect(store.displayedPosition(position, accountId: "a").isNearLiquidation == false)
        // The old web view may never answer. Its replacement must start streaming independently.
        let startDeadline = ContinuousClock.now.advanced(by: .seconds(2))
        while oldWatch == nil, ContinuousClock.now < startDeadline { await Task.yield() }
        let pending = try #require(oldWatch)
        snapshot.timestamp = Int64(Date.now.timeIntervalSince1970 * 1000)
        store.walletCore(event: .updatePerpsPositions(.init(accountId: "a", snapshot: snapshot)))
        store.bridgeWillReset()
        store.bridgeDidBecomeReady()
        let deadline = ContinuousClock.now.advanced(by: .seconds(2))
        while starts < 2, ContinuousClock.now < deadline { await Task.yield() }
        #expect(starts == 2)
        pending.resume()
        #expect(store.displayedPosition(position, accountId: "a").isNearLiquidation == true)
        store.receivePrices([btc.id: .init(markPx: "37000")])
        #expect(store.displayedPosition(position, accountId: "a").isNearLiquidation == true)
        var other = snapshot
        other.positions = []
        store.walletCore(event: .updatePerpsPositions(.init(accountId: "b", snapshot: other)))
        #expect(store.displayedPosition(position, accountId: "a").isNearLiquidation == true)
        store.walletCore(event: .updatePerpsPositions(.init(accountId: "a", snapshot: snapshot)))
        #expect(store.displayedPosition(position, accountId: "a").isNearLiquidation == false)
        store.watchPrices(false, by: owner)

        positions = []
        await store.refresh(accountId: "a", force: true)
        catalogue = .init(assets: [sol], assetsFetchedAt: 3)
        await store.receiveAssetsUpdate(.init(langCode: nil, fetchedAt: 3))
        #expect(store.asset(id: btc.id) == nil)
        #expect(store.asset(id: sol.id)?.name == "SOL")
    }

    @Test func expiredReviewNeverStartsExecutionAndErrorsRemainActionable() async throws {
        var client = client()
        client.execute = { _, _, _, _ in Issue.record("Expired quote must not reach the SDK"); throw PerpsError.expired }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        var quote = try quote()
        quote.expiresAt = 0
        do {
            _ = try await store.execute(quote: quote, enclaveToken: "test")
            Issue.record("Expected expiry rejection")
        } catch {
            #expect(error.localizedDescription == lang("PerpsQuoteExpired"))
            #expect(PerpsFormatting.error(error) == lang("PerpsQuoteExpired"))
        }
        #expect(store.operations.isEmpty)
        #expect(PerpsFormatting.errorMessage("PerpsInsufficientGas") == lang("PerpsInsufficientGas"))
        #expect(PerpsFormatting.errorMessage("PerpsInsufficientBalance") == lang("PerpsInsufficientBalance"))
        #expect(PerpsFormatting.errorMessage("PerpsMarketNeedsUnifiedAccount") == lang("PerpsMarketNeedsUnifiedAccount"))
        #expect(PerpsFormatting.errorMessage("PerpsRouteUnavailable") == lang("PerpsRouteUnavailable"))
        #expect(PerpsFormatting.errorMessage("InsufficientBalance") == ApiAnyDisplayError.insufficientBalance.toLocalized)
        #expect(PerpsFormatting.errorMessage("EvmUserOperationMismatch") == lang("EvmUserOperationMismatch"))
        #expect(PerpsError.pending.localizedDescription == lang("PerpsOperationPending"))
    }

    @Test func confirmedRejectionRetainsVenueReasonWithoutLockingAnotherReview() async throws {
        var client = client()
        client.execute = { account, _, _, id in
            var result = ApiPerpsOperation(id: id, accountId: account, assetId: "hyperliquid:hl:BTC", kind: "reduce", createdAt: 0)
            result.state = "failed"
            result.stage = "finished"
            result.orderStatus = "error: Order must have minimum value of $10. asset=0"
            result.error = "PerpsOrderTooSmall"
            return result
        }
        var saved: [ApiPerpsOperation] = []
        let store = PerpsStore(client: client, load: { [] }, save: { saved = $0 })
        var review = try quote()
        review.kind = "reduce"
        let result = try await store.execute(quote: review, enclaveToken: "test")
        #expect(result.state == "failed")
        #expect(store.pendingOperation(accountId: "a") == nil)
        #expect(saved.first?.orderStatus == result.orderStatus)
        #expect(saved.first?.reviewedQuote == review)
        #expect(PerpsFormatting.operationMessage(result) == L10n.perpsOrderTooSmall(amount: "$10"))
        let restored = try JSONDecoder().decode(ApiPerpsOperation.self, from: JSONEncoder().encode(result))
        #expect(restored == result)
    }

    @Test(arguments: [false, true])
    func receiptContextSurvivesProgressAndRestartWithoutUsingAnotherOrdersPosition(grouped: Bool) async throws {
        var client = client()
        var quote = try quote()
        quote.leverage = 2
        let asset = try JSONDecoder().decode(ApiPerpsAsset.self, from: Data("""
        {"id":"hyperliquid:hl:BTC","name":"BTC","symbol":"BTC","chain":"hyperliquid","provider":"hyperliquid",
        "dex":"","szDecimals":5,"maxLeverage":40,"context":{"markPx":"60000","prevDayPx":"60000"}}
        """.utf8))
        let position = try JSONDecoder().decode(ApiPerpsAccountPosition.self, from: Data("""
        {"id":"a/hyperliquid:hl:BTC","assetId":"hyperliquid:hl:BTC","dex":"","side":"long","size":"0.01",
        "collateral":"99.8","equity":"100","raw":{"coin":"BTC","entryPx":"60000","liquidationPx":"30000",
        "leverage":{"type":"isolated","value":2},"marginUsed":"100","positionValue":"600","returnOnEquity":"0",
        "szi":"0.01","unrealizedPnl":"0.2"}}
        """.utf8))
        var fill = try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
        {"coin":"BTC","tid":10,"oid":999,"time":1792866000000,"px":"60000","sz":"0.01","side":"B","dir":"Open Long",
        "startPosition":"0","closedPnl":"0","fee":"0.2","feeToken":"USDC","eventKind":"opened","positionSide":"long","positionSize":"0.01"}
        """.utf8))
        var operation = ApiPerpsOperation(id: "receipt", accountId: "a", assetId: asset.id, kind: quote.kind, createdAt: 1)
        operation.state = "completed"
        operation.orderId = 20
        operation.reviewedQuote = quote
        if grouped {
            fill.positionSize = nil
            fill.activityId = "BTC/42"
            operation.positionSize = position.size
        }
        client.marketSnapshot = { .init(assets: [asset], assetsFetchedAt: 1) }
        client.positions = { _ in .init(positions: [position], totalEquity: "100", totalPnl: "0", timestamp: 2, unavailableDexs: []) }
        client.history = { _, _ in .init(fills: [fill]) }
        var saved: [ApiPerpsOperation] = []
        let store = PerpsStore(client: client, load: { [operation] }, save: { saved = $0 })
        await store.refresh(accountId: "a")
        #expect(store.operations[operation.id]?.receiptPosition == nil)
        fill.oid = 20
        await store.refresh(accountId: "a")
        var receiptPosition = position
        receiptPosition.raw.liquidationPx = nil
        #expect(store.operations[operation.id]?.receiptPosition == receiptPosition)
        #expect(store.snapshots["a"]?.positions.first?.raw.liquidationPx == "30000")
        let persisted = try JSONDecoder().decode([ApiPerpsOperation].self, from: JSONEncoder().encode(saved))
        let restored = PerpsStore(client: client, load: { persisted }, save: { _ in })
        #expect(restored.operations[operation.id]?.reviewedQuote == quote)
        #expect(restored.operations[operation.id]?.receiptPosition == receiptPosition)
    }

    @Test func receiptPositionIsCapturedFromThePositionsPushThatFollowsItsFill() async throws {
        var quote = try quote()
        quote.leverage = 2
        let asset = try JSONDecoder().decode(ApiPerpsAsset.self, from: Data("""
        {"id":"hyperliquid:hl:BTC","name":"BTC","symbol":"BTC","dex":"","szDecimals":5,"maxLeverage":40,"context":{"markPx":"60000"}}
        """.utf8))
        let position = try JSONDecoder().decode(ApiPerpsAccountPosition.self, from: Data("""
        {"id":"a/hyperliquid:hl:BTC","assetId":"hyperliquid:hl:BTC","dex":"","side":"long","size":"0.01",
        "collateral":"99.8","equity":"100","raw":{"coin":"BTC","leverage":{"type":"isolated","value":2},
        "marginUsed":"100","positionValue":"600","returnOnEquity":"0","szi":"0.01","unrealizedPnl":"0.2"}}
        """.utf8))
        let fill = try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
        {"activityId":"BTC/20","coin":"BTC","oid":20,"time":2,"feeToken":"USDC","eventKind":"opened","positionSide":"long",
         "positionSize":"0.01"}
        """.utf8))
        var operation = ApiPerpsOperation(id: "receipt", accountId: "a", assetId: asset.id, kind: quote.kind, createdAt: 10)
        operation.state = "completed"
        operation.orderId = 20
        operation.reviewedQuote = quote
        var receiptReads = 0
        var client = client()
        client.marketSnapshot = { .init(assets: [asset], assetsFetchedAt: 1) }
        client.history = { _, _ in .init(fills: [fill]) }
        client.receiptDetails = { _ in
            receiptReads += 1
            return .init(receiveAmount: "\(receiptReads)")
        }
        let store = PerpsStore(client: client, load: { [operation] }, save: { _ in })
        // The positions read before the operation finished cannot settle its receipt.
        await store.refresh(accountId: "a")
        #expect(store.operations[operation.id]?.receiptPosition == nil)
        #expect(receiptReads == 1)
        store.walletCore(event: .updatePerpsPositions(.init(accountId: "a", snapshot: .init(
            positions: [position], totalEquity: "100", totalPnl: "0", timestamp: 11, unavailableDexs: []))))
        #expect(store.operations[operation.id]?.receiptPosition == position)
        while receiptReads < 2 { await Task.yield() }
        while store.operations[operation.id]?.receiptDetails?.receiveAmount != "2" { await Task.yield() }
        store.walletCore(event: .updatePerpsPositions(.init(accountId: "a", snapshot: .init(
            positions: [position], totalEquity: "101", totalPnl: "1", timestamp: 12, unavailableDexs: []))))
        for _ in 0..<10 { await Task.yield() }
        #expect(receiptReads == 2)
    }

    @Test func afterAnOperationTheActiveAccountReadsActivityAndPositions() async throws {
        var positionReads = 0
        var historyReads = 0
        var client = client()
        client.positions = { _ in
            positionReads += 1
            return .init(positions: [], totalEquity: "0", totalPnl: "0", timestamp: 0, unavailableDexs: [])
        }
        client.history = { _, _ in
            historyReads += 1
            return .init(fills: [])
        }
        client.execute = { account, _, _, id in
            var result = ApiPerpsOperation(id: id, accountId: account, assetId: "hyperliquid:hl:BTC", kind: "open", createdAt: 0)
            result.state = "completed"
            result.stage = "finished"
            return result
        }
        let store = PerpsStore(client: client, currentAccountId: { "a" }, load: { [] }, save: { _ in })
        store.walletCore(event: .updatePerpsPositions(.init(accountId: "a", snapshot: .init(
            positions: [], totalEquity: "0", totalPnl: "0", timestamp: 0, unavailableDexs: []))))
        #expect(try await store.execute(quote: quote(), enclaveToken: "test").state == "completed")
        while historyReads == 0 || store.loading.contains("a") { await Task.yield() }
        #expect(historyReads == 1)
        #expect(positionReads == 1)
    }

    /// Screens share one loop per account. It reads at the shortest interval its live watchers ask for.
    @Test func watchersShareOneLoopAtTheShortestIntervalWhileTheyAreAlive() async throws {
        var reads = 0
        var client = client()
        var oldMarket: CheckedContinuation<Void, Never>?
        client.marketSnapshot = {
            if oldMarket == nil {
                await withCheckedContinuation { oldMarket = $0 }
            }
            return .init(assets: [], assetsFetchedAt: 1)
        }
        var receipt: NSObject? = NSObject()
        client.history = { _, _ in
            reads += 1
            if reads == 4 { receipt = nil }
            return .init(fills: [])
        }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        store.isApplicationActive = { true }
        let tab = NSObject()
        store.watch(accountId: "a", every: .seconds(60), by: tab)
        // The replacement SDK must refresh the visible account before the old catalogue request returns.
        try await waitUntil { reads >= 1 && oldMarket != nil }
        let pending = try #require(oldMarket)
        store.bridgeWillReset()
        store.bridgeDidBecomeReady()
        try await waitUntil { reads >= 2 && !store.loading.contains("a") }
        #expect(reads == 2)
        #expect(store.market?.assetsFetchedAt == 1)
        pending.resume()
        store.watch(accountId: "a", every: .milliseconds(10), by: try #require(receipt))
        // Released during the fourth read, the receipt's interval serves one more before the loop returns to the tab's
        try await waitUntil { reads >= 5 }
        try await Task.sleep(for: .milliseconds(200))
        #expect(reads == 5)
        store.unwatch(by: tab)
    }

    @Test func dismissingUnknownStatusHidesTheCardWithoutStoppingReconciliation() async throws {
        var client = client()
        let initial = ApiPerpsOperation(id: "interrupted", accountId: "a", assetId: "hyperliquid:hl:BTC", kind: "open", createdAt: 0)
        var updated = initial
        updated.state = "unknown"
        client.reconcile = { _, _ in updated }
        var executed = false
        client.execute = { account, _, _, id in
            executed = true
            var result = ApiPerpsOperation(id: id, accountId: account, assetId: initial.assetId, kind: "open", createdAt: 1)
            result.state = "completed"
            return result
        }
        var dismissed: Set<String> = []
        let store = PerpsStore(client: client, load: { [initial] }, save: { _ in },
                              loadDismissedStatuses: { dismissed }, saveDismissedStatuses: { dismissed = $0 })
        store.dismissOperationStatus(id: initial.id, accountId: "another-wallet")
        #expect(store.visibleOperationStatus(accountId: "a") != nil)
        store.dismissOperationStatus(id: initial.id, accountId: "a")
        #expect(store.visibleOperationStatus(accountId: "a") == nil)
        #expect(store.pendingOperation(accountId: "a") == nil)
        #expect(try await store.execute(quote: self.quote(), enclaveToken: "test").state == "completed")
        #expect(executed)
        await store.reconcile(accountId: "a")
        #expect(store.visibleOperationStatus(accountId: "a") == nil)
        let restored = PerpsStore(client: client, load: { [updated] }, save: { _ in },
                                 loadDismissedStatuses: { dismissed }, saveDismissedStatuses: { dismissed = $0 })
        #expect(restored.visibleOperationStatus(accountId: "a") == nil)
        #expect(restored.pendingOperation(accountId: "a") == nil)
        updated.state = "partial"
        await restored.reconcile(accountId: "a")
        #expect(restored.visibleOperationStatus(accountId: "a")?.state == "partial")
        #expect(dismissed.isEmpty)
    }

    @Test func orderWithAnUnknownOutcomeLetsAnotherMarketOnlyCloseIntoTheBalance() async throws {
        var client = client()
        client.execute = { account, _, _, id in
            var result = ApiPerpsOperation(id: id, accountId: account, assetId: "hyperliquid:hl:BTC", kind: "close", createdAt: 1)
            result.state = "completed"
            return result
        }
        var sent = ApiPerpsOperation(id: "sent", accountId: "a", assetId: "hyperliquid:hl:ETH", kind: "open", createdAt: 0)
        sent.stage = "trade"
        sent.activityId = "activity"
        let blocked = PerpsStore(client: client, load: { [sent] }, save: { _ in })
        #expect(blocked.pendingOperation(accountId: "a", assetId: "hyperliquid:hl:BTC", kind: "close", withdrawsToWallet: false)?.id == sent.id)

        sent.canCloseOtherMarkets = true
        let store = PerpsStore(client: client, load: { [sent] }, save: { _ in })
        #expect(store.pendingOperation(accountId: "a", assetId: "hyperliquid:hl:BTC", kind: "close", withdrawsToWallet: false) == nil)
        #expect(store.pendingOperation(accountId: "a", assetId: "hyperliquid:hl:BTC", kind: "close")?.id == sent.id)
        #expect(store.pendingOperation(accountId: "a", assetId: sent.assetId, kind: "close", withdrawsToWallet: false)?.id == sent.id)
        for kind in ["reduce", "open", "increase", "marginTopUp"] {
            #expect(store.pendingOperation(accountId: "a", assetId: "hyperliquid:hl:BTC", kind: kind)?.id == sent.id)
        }
        #expect(store.pendingOperation(accountId: "a")?.id == sent.id)

        func execute(withdrawToWallet: Bool) async throws -> ApiPerpsOperation {
            var close = try quote()
            close.kind = "close"
            close.withdrawToWallet = withdrawToWallet
            return try await store.execute(quote: close, enclaveToken: "test")
        }
        await #expect(throws: PerpsError.pending) { try await execute(withdrawToWallet: true) }
        #expect(try await execute(withdrawToWallet: false).state == "completed")
    }

    @Test func blockingOperationsStatusComesBeforeANewerUnknownOne() {
        var partial = ApiPerpsOperation(id: "partial", accountId: "a", assetId: "hyperliquid:hl:BTC", kind: "close", createdAt: 0)
        partial.state = "partial"
        var unknown = ApiPerpsOperation(id: "unknown", accountId: "a", assetId: "hyperliquid:hl:ETH", kind: "open", createdAt: 1)
        unknown.state = "unknown"
        let store = PerpsStore(client: client(), load: { [partial, unknown] }, save: { _ in },
                               loadDismissedStatuses: { [] }, saveDismissedStatuses: { _ in })
        #expect(store.visibleOperationStatus(accountId: "a")?.id == partial.id)
        store.dismissOperationStatus(id: partial.id, accountId: "a")
        #expect(store.visibleOperationStatus(accountId: "a")?.id == unknown.id)
    }

    @Test func unknownMarginChangeStopsBlockingOnceTheSDKFinishesIt() {
        var margin = ApiPerpsOperation(id: "margin", accountId: "a", assetId: "hyperliquid:hl:BTC", kind: "marginTopUp", createdAt: 0)
        margin.state = "unknown"
        margin.stage = "trade"
        let blocked = PerpsStore(client: client(), load: { [margin] }, save: { _ in })
        #expect(blocked.pendingOperation(accountId: "a", assetId: margin.assetId, kind: "close")?.id == margin.id)

        margin.stage = "finished"
        let store = PerpsStore(client: client(), load: { [margin] }, save: { _ in })
        #expect(store.pendingOperation(accountId: "a", assetId: margin.assetId, kind: "close") == nil)
        #expect(store.operations[margin.id]?.needsReconciliation == true)
    }

    @Test func unknownOperationDoesNotBlockFreshOrdersWhileReconciliationContinues() async throws {
        var client = client()
        var initial = ApiPerpsOperation(id: "unknown", accountId: "a", assetId: "hyperliquid:hl:BTC", kind: "open", createdAt: 0)
        initial.state = "unknown"
        initial.depositTxHash = "0xdeposit"
        client.reconcile = { _, saved in saved }
        client.execute = { account, _, _, id in
            #expect(id != initial.id)
            var result = ApiPerpsOperation(id: id, accountId: account, assetId: initial.assetId, kind: "open", createdAt: 1)
            result.state = "completed"
            return result
        }
        var persisted = [initial]
        let store = PerpsStore(client: client, load: { persisted }, save: { persisted = $0 })
        #expect(store.pendingOperation(accountId: "a") == nil)
        #expect(store.operations[initial.id]?.needsReconciliation == true)
        #expect(try await store.execute(quote: quote(), enclaveToken: "test").state == "completed")
        #expect(persisted.first?.depositTxHash == "0xdeposit")
        #expect(persisted.first?.state == "unknown")
    }

    /// The wallet feed is read before the catalogue: a trade names its market by its id
    @Test func walletRowFindsItsTradeWithoutTheCatalogue() async throws {
        func fill(_ id: String, assetId: String, oid: Int64?, event: String, time: Int64) throws -> ApiPerpsFill {
            let order = oid.map { #","oid":\#($0)"# } ?? ""
            return try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
            {"activityId":"\(id)","assetId":"\(assetId)","coin":"BTC","time":\(time),"eventKind":"\(event)",
             "positionSide":"long","feeToken":"USDC"\(order)}
            """.utf8))
        }
        func row(kind: String, orderId: Int64?, time: Int64) throws -> ApiFuturesActivity {
            let order = orderId.map { #","orderId":\#($0)"# } ?? ""
            return try JSONDecoder().decode(ApiFuturesActivity.self, from: Data("""
            {"id":"journal-\(time)::backend-perps","kind":"perps","timestamp":\(time),"status":"completed",
             "tokenId":"arbitrum-usdc","amount":"17","hashes":[],"direction":"withdraw","stage":"withdrawn",
             "operation":{"kind":"\(kind)","positionId":"p","assetId":"hyperliquid:hl:BTC","side":"long"\(order)}}
            """.utf8))
        }
        let close = try fill("close", assetId: "hyperliquid:hl:BTC", oid: 9, event: "closed", time: 1_000_000)
        let increase = try fill("increase", assetId: "hyperliquid:hl:BTC", oid: 8, event: "increased", time: 900_000)
        let otherMarket = try fill("eth", assetId: "hyperliquid:hl:ETH", oid: 7, event: "closed", time: 1_000_500)
        var client = client()
        client.history = { _, _ in .init(fills: [otherMarket, close, increase]) }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        await store.refresh(accountId: "a")
        #expect(store.market == nil)

        // Without its order, a row takes the trade of its kind made nearest to it
        #expect(store.fill(accountId: "a", for: try row(kind: "close", orderId: nil, time: 1_060_000))?.id == "close")
        #expect(store.fill(accountId: "a", for: try row(kind: "increase", orderId: nil, time: 910_000))?.id == "increase")
        // The row of its order takes it back, whichever row asked first, and no row without an order takes it by time
        #expect(store.fill(accountId: "a", for: try row(kind: "close", orderId: 9, time: 1_020_000))?.id == "close")
        #expect(store.fill(accountId: "a", for: try row(kind: "close", orderId: nil, time: 1_060_000)) == nil)
        // A trade of another order, or made more than five minutes away, is another row's
        #expect(store.fill(accountId: "a", for: try row(kind: "close", orderId: 10, time: 1_000_000)) == nil)
        #expect(store.fill(accountId: "a", for: try row(kind: "close", orderId: nil, time: 1_400_000)) == nil)
        #expect(store.fill(accountId: "a", for: try row(kind: "leverage", orderId: nil, time: 1_000_000)) == nil)
    }

    /// A close of the wallet feed that brought the wallet nothing tells how the withdrawal of its order of this app stopped,
    /// the order found by its order ID in its market, or as the nearest one of its kind within five minutes
    @Test func walletRowOfACloseThatBroughtNothingTellsHowItsWithdrawalStopped() throws {
        let accountId = "withdrawal-stop-" + UUID().uuidString
        func row(orderId: Int64?, time: Int64, stage: String = "executed") throws -> ApiFuturesActivity {
            let order = orderId.map { #","orderId":\#($0)"# } ?? ""
            return try JSONDecoder().decode(ApiFuturesActivity.self, from: Data("""
            {"id":"journal-\(time)::backend-perps","kind":"perps","timestamp":\(time),"status":"completed",
             "tokenId":"arbitrum-usdc","amount":"0","hashes":[],"direction":"withdraw","stage":"\(stage)",
             "operation":{"kind":"close","positionId":"p","assetId":"hyperliquid:hl:BTC","side":"long"\(order)}}
            """.utf8))
        }
        func filledClose(_ id: String, orderId: Int64, createdAt: Int64) -> ApiPerpsOperation {
            var order = ApiPerpsOperation(id: id, accountId: accountId, assetId: "hyperliquid:hl:BTC", kind: "close", createdAt: createdAt)
            order.state = "failed"
            order.orderId = orderId
            order.orderStatus = "filled"
            return order
        }
        let failed = filledClose("failed-" + accountId, orderId: 9, createdAt: 1_000_000)
        let uncertain = filledClose("uncertain-" + accountId, orderId: 10, createdAt: 2_000_000)
        let store = PerpsStore(client: client(), load: { [failed, uncertain] }, save: { _ in })
        // Their long operations say how the withdrawal stopped: it failed, or it may have gone through
        func record(_ order: ApiPerpsOperation, code: String) throws -> ApiOperation {
            try JSONDecoder().decode(ApiOperation.self, from: Data("""
            {"id":"\(order.id)","kind":"perpsOrder","accountId":"\(accountId)","state":"needsAttention",
             "createdAt":\(order.createdAt),"updatedAt":\(order.createdAt),
             "steps":[{"id":"trade","state":"done"},{"id":"withdrawal","state":"failed"}],
             "order":{"kind":"close","assetId":"hyperliquid:hl:BTC","side":"long","leverage":10,"amount":"20"},
             "error":{"code":"\(code)","message":"\(code)"}}
            """.utf8))
        }
        let records = [try record(failed, code: "withdrawal_failed"), try record(uncertain, code: "withdrawal_uncertain")]
        OperationsStore.shared.walletCore(event: .updateOperations(.init(accountId: accountId, operations: records)))

        #expect(store.withdrawalStop(accountId: accountId, for: try row(orderId: 9, time: 1_020_000)) == .failed)
        #expect(store.withdrawalStop(accountId: accountId, for: try row(orderId: 10, time: 2_020_000)) == .uncertain)
        // Without its order, the row takes the order of its kind placed nearest to it
        #expect(store.withdrawalStop(accountId: accountId, for: try row(orderId: nil, time: 1_060_000)) == .failed)
        // A row that brought its proceeds to the wallet, one of another order, or one made more than five minutes away
        // tells nothing
        #expect(store.withdrawalStop(accountId: accountId, for: try row(orderId: 9, time: 1_020_000, stage: "withdrawn")) == nil)
        #expect(store.withdrawalStop(accountId: accountId, for: try row(orderId: 11, time: 1_000_000)) == nil)
        #expect(store.withdrawalStop(accountId: accountId, for: try row(orderId: nil, time: 1_400_000)) == nil)
        // Once the SDK no longer records the operation, the row reads as its trade, as Futures does
        OperationsStore.shared.walletCore(event: .updateOperations(.init(accountId: accountId, operations: [])))
        #expect(store.withdrawalStop(accountId: accountId, for: try row(orderId: 9, time: 1_020_000)) == nil)
    }

    /// Rows without an order take trades by time, and each such trade goes to one row
    @Test func walletRowsTakeEachTradeByTimeOnce() async throws {
        func fill(_ id: String, time: Int64) throws -> ApiPerpsFill {
            try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
            {"activityId":"\(id)","assetId":"hyperliquid:hl:BTC","coin":"BTC","time":\(time),"eventKind":"closed",
             "positionSide":"long","feeToken":"USDC"}
            """.utf8))
        }
        func row(time: Int64) throws -> ApiFuturesActivity {
            try JSONDecoder().decode(ApiFuturesActivity.self, from: Data("""
            {"id":"journal-\(time)::backend-perps","kind":"perps","timestamp":\(time),"status":"completed",
             "tokenId":"arbitrum-usdc","amount":"17","hashes":[],"direction":"withdraw","stage":"withdrawn",
             "operation":{"kind":"close","positionId":"p","assetId":"hyperliquid:hl:BTC","side":"long"}}
            """.utf8))
        }
        let near = try fill("near", time: 1_005_000)
        let later = try fill("later", time: 1_200_000)
        var client = client()
        client.history = { _, _ in .init(fills: [later, near]) }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        await store.refresh(accountId: "a")

        #expect(store.fill(accountId: "a", for: try row(time: 1_000_000))?.id == "near")
        // The trade nearest to this row went to the row before it
        #expect(store.fill(accountId: "a", for: try row(time: 1_010_000))?.id == "later")
        #expect(store.fill(accountId: "a", for: try row(time: 1_000_000))?.id == "near")
    }

    /// A 2 ETH long from 100 to 125 and a 1 BTC short from 100 to 50 since a day ago, and a SOL position the catalogue
    /// lacks
    @Test func positionsEquityCountsEachPositionNowAndAtThePricesOfADayAgo() async throws {
        func asset(_ name: String, markPx: String, percentChange24h: Double) throws -> ApiPerpsAsset {
            try JSONDecoder().decode(ApiPerpsAsset.self, from: Data("""
            {"id":"hyperliquid:hl:\(name)","name":"\(name)","symbol":"\(name)","dex":"","szDecimals":5,"maxLeverage":40,
            "context":{"markPx":"\(markPx)","percentChange24h":\(percentChange24h)}}
            """.utf8))
        }
        func position(_ name: String, side: String, size: String, positionValue: String, equity: String) throws -> ApiPerpsAccountPosition {
            try JSONDecoder().decode(ApiPerpsAccountPosition.self, from: Data("""
            {"id":"a/hyperliquid:hl:\(name)","assetId":"hyperliquid:hl:\(name)","dex":"","side":"\(side)","size":"\(size)",
            "collateral":"1","equity":"\(equity)",
            "raw":{"leverage":{"type":"cross","value":5},"positionValue":"\(positionValue)","unrealizedPnl":"0"}}
            """.utf8))
        }
        let catalogue = ApiPerpsMarketSnapshot(assets: [try asset("ETH", markPx: "125", percentChange24h: 25),
                                                        try asset("BTC", markPx: "50", percentChange24h: -50)],
                                               assetsFetchedAt: 1)
        let positions = [try position("ETH", side: "long", size: "2", positionValue: "250", equity: "80"),
                         try position("BTC", side: "short", size: "1", positionValue: "50", equity: "70"),
                         try position("SOL", side: "long", size: "3", positionValue: "30", equity: "10")]
        var isEnabled = true
        var client = client()
        client.supported = { isEnabled }
        client.marketSnapshot = { catalogue }
        client.positions = { _ in .init(positions: positions, totalEquity: "160", totalPnl: "0", timestamp: 1, unavailableDexs: []) }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        #expect(store.positionsEquityUsd(accountId: "a").now == 0)

        await store.refresh(accountId: "a", includesHistory: false)
        let equity = store.positionsEquityUsd(accountId: "a")
        #expect(equity.now == 160)
        // The long gained 2 × 25 and the short 1 × 50 since a day ago; SOL adds no change
        #expect(equity.dayAgo == 60)
        #expect(store.positionsEquityUsd(accountId: "b").now == 0)

        isEnabled = false
        store.updateFuturesAvailability()
        let disabled = store.positionsEquityUsd(accountId: "a")
        #expect(disabled.now == 0)
        #expect(disabled.dayAgo == 0)
    }

    /// Counts the timeout in samples rather than wall time, as on a loaded machine the store's tasks and this wait
    /// share a starved pool. Ten times the timeout in wall time still ends a wait whose samples keep stalling.
    private func waitUntil(
        timeout: Duration = .seconds(2),
        sourceLocation: SourceLocation = #_sourceLocation,
        _ condition: () -> Bool
    ) async throws {
        let sampleInterval = Duration.milliseconds(5)
        var remainingSamples = Int((timeout / sampleInterval).rounded(.up))
        let deadline = ContinuousClock.now + timeout * 10
        while !condition(), remainingSamples > 0, ContinuousClock.now < deadline {
            remainingSamples -= 1
            try await Task.sleep(for: sampleInterval)
        }
        #expect(condition(), "Timed out waiting for the condition", sourceLocation: sourceLocation)
    }

    private func client() -> PerpsClient {
        var client = PerpsClient()
        client.supported = { true }
        client.marketSnapshot = { throw PerpsError.invalidResponse }
        client.positions = { _ in .init(positions: [], totalEquity: "0", totalPnl: "0", timestamp: 0, unavailableDexs: []) }
        client.history = { _, _ in .init(fills: []) }
        client.receiptDetails = { _ in .init() }
        return client
    }

    @Test func revokedAuthenticationCannotStartOrRetryAnOperation() async throws {
        var enabled = true
        var client = client()
        client.supported = { enabled }
        var partial = ApiPerpsOperation(id: "partial", accountId: "b", assetId: "BTC", kind: "close", createdAt: 0)
        partial.state = "partial"
        let store = PerpsStore(client: client, load: { [partial] }, save: { _ in Issue.record("Unexpected operation write") })
        let order = try quote()
        let withdrawal = withdrawalQuote()
        enabled = false
        await #expect(throws: PerpsError.unavailable) { try await store.execute(quote: order, enclaveToken: "test") }
        await #expect(throws: PerpsError.unavailable) { try await store.executeBalanceWithdrawal(quote: withdrawal, enclaveToken: "test") }
        await #expect(throws: PerpsError.unavailable) { try await store.retryWithdrawal(operation: partial, enclaveToken: "test") }
    }

    private func withdrawalQuote(expiresAt: Int64 = Int64(Date().timeIntervalSince1970 * 1000) + 60000) -> ApiPerpsBalanceWithdrawalQuote {
        .init(id: "withdrawal", accountId: "a", destination: "0xwallet", balance: "1.5", amount: "1.47",
              bridgeFee: "0.2", receiveAmount: "1.27", expiresAt: expiresAt)
    }

    @Test func snapshotDecodesTheWithdrawalPreviewAndOldCachesWithoutIt() throws {
        let body = #""positions":[],"totalEquity":"0","totalPnl":"0","timestamp":0,"unavailableDexs":[]"#
        let preview = #""balanceWithdrawal":{"balance":"1.5","amount":"1.47","bridgeFee":"0.2","receiveAmount":"1.27"}"#
        let offered = try JSONDecoder().decode(ApiPerpsAccountSnapshot.self, from: Data("{\(body),\(preview)}".utf8))
        #expect(offered.balanceWithdrawal?.receiveAmount == "1.27")
        let old = try JSONDecoder().decode(ApiPerpsAccountSnapshot.self, from: Data("{\(body)}".utf8))
        #expect(old.balanceWithdrawal == nil)
    }

    @Test func balanceWithdrawalIsTrackedFromSubmissionToSettlementAndSurvivesARestart() async throws {
        var client = client()
        var continuation: CheckedContinuation<ApiPerpsOperation, Error>?
        var requested: (token: EnclaveToken, quoteId: String)?
        client.executeBalanceWithdrawal = { _, token, quoteId, _ in
            guard requested == nil else { throw PerpsError.invalidResponse }
            requested = (token, quoteId)
            return try await withCheckedThrowingContinuation { continuation = $0 }
        }
        var persisted: [ApiPerpsOperation] = []
        let store = PerpsStore(client: client, load: { [] }, save: { persisted = $0 })
        let review = withdrawalQuote()
        let confirmation = Task { try await store.executeBalanceWithdrawal(quote: review, enclaveToken: "fresh") }
        while continuation == nil { await Task.yield() }
        #expect(requested?.token == "fresh")
        #expect(requested?.quoteId == "withdrawal")
        var update = try #require(store.operations.values.first)
        #expect(update.kind == "withdraw")
        #expect(update.assetId == "USDC")
        #expect(update.balanceWithdrawal == review)
        #expect(store.pendingOperation(accountId: "a")?.id == update.id)
        _ = try await #require(throws: PerpsError.self) { try await store.executeBalanceWithdrawal(quote: review, enclaveToken: "fresh") }

        update.stage = "withdrawal"
        store.walletCore(event: .perpsOperationUpdated(.init(operation: update)))
        #expect(try await confirmation.value == update)
        #expect(PerpsFormatting.operationMessage(update) == lang("PerpsWithdrawalProcessing"))

        let restored = PerpsStore(client: self.client(), load: { persisted }, save: { _ in })
        #expect(restored.operations[update.id]?.state == "unknown")
        #expect(restored.operations[update.id]?.balanceWithdrawal == review)
        #expect(PerpsFormatting.operationMessage(try #require(restored.operations[update.id])) == lang("PerpsWithdrawalUnknown"))

        update.state = "completed"
        update.stage = "finished"
        continuation?.resume(returning: update)
        while store.pendingOperation(accountId: "a") != nil { await Task.yield() }
        #expect(store.operations[update.id] == update)
        #expect(PerpsFormatting.operationMessage(update) == lang("PerpsWithdrawalOnItsWay"))
    }

    @Test func expiredWithdrawalQuoteNeverReachesTheSDK() async throws {
        var client = client()
        client.executeBalanceWithdrawal = { _, _, _, _ in Issue.record("Expired quote must not reach the SDK"); throw PerpsError.expired }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        await #expect(throws: PerpsError.self) {
            try await store.executeBalanceWithdrawal(quote: withdrawalQuote(expiresAt: 0), enclaveToken: "test")
        }
        #expect(store.operations.isEmpty)
    }

    @Test(arguments: [("PerpsQuoteExpired", "failed"), ("PerpsOperationPending", "failed"), ("connection lost", "unknown")])
    func withdrawalErrorsFailOnlyWhenTheSDKRefusedIt(_ message: String, _ state: String) async throws {
        var client = client()
        client.executeBalanceWithdrawal = { _, _, _, _ in throw NSError(domain: message, code: 0) }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        let result = try await store.executeBalanceWithdrawal(quote: withdrawalQuote(), enclaveToken: "test")
        #expect(result.state == state)
        #expect(store.pendingOperation(accountId: "a") == nil)
    }

    @Test func aResponseForAnotherOperationIsNeverTakenAsTheWithdrawalsResult() async throws {
        var client = client()
        client.executeBalanceWithdrawal = { account, _, _, id in
            var result = ApiPerpsOperation(id: id, accountId: account, assetId: "hyperliquid:hl:BTC", kind: "close", createdAt: 0)
            result.state = "completed"
            return result
        }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        let result = try await store.executeBalanceWithdrawal(quote: withdrawalQuote(), enclaveToken: "test")
        #expect(result.state == "unknown")
        #expect(result.kind == "withdraw")
        #expect(store.pendingOperation(accountId: "a") == nil)
    }

    @Test func withdrawalRefusalsAreLocalized() {
        #expect(PerpsFormatting.errorMessage("PerpsNothingToWithdraw") == lang("PerpsNothingToWithdraw"))
        #expect(PerpsFormatting.errorMessage("PerpsWithdrawalRejected: [HL_EXCHANGE_ERROR] nope") == lang("PerpsWithdrawalRejected"))
        var operation = ApiPerpsOperation(id: "withdrawal", accountId: "a", assetId: "USDC", kind: "withdraw", createdAt: 0)
        #expect(PerpsFormatting.operationTitle(operation, symbol: "USDC") == lang("Withdrawal") + " · USDC")
        operation.state = "failed"
        operation.error = "PerpsWithdrawalRejected: [HL_EXCHANGE_ERROR] nope"
        #expect(PerpsFormatting.operationMessage(operation) == lang("PerpsWithdrawalRejected"))
    }

    @Test(arguments: [
        ("[HL_EXCHANGE_ERROR] Invalid nonce: duplicate nonce 1795355339367", "PerpsOrderRejected"),
        ("PerpsOrderNotPlaced: [HL_EXCHANGE_ERROR] Insufficient balance", "PerpsOrderNotPlaced"),
    ])
    func exchangeRefusalReadsAsARejectedOrder(error: String, expectedKey: String) {
        var operation = ApiPerpsOperation(id: "order", accountId: "a", assetId: "BTC", kind: "open", createdAt: 0)
        operation.state = "failed"
        operation.error = error
        #expect(PerpsFormatting.operationMessage(operation) == lang(expectedKey))
    }

    @Test func quoteExpectsToInvestTheCollateralAnOrderAdds() throws {
        var opening = try quote()
        opening.estimatedCollateral = "49.8"
        #expect(opening.expectedInvested == "49.8")

        // An increase adds $6.90 to the $100 of the position, which its estimated collateral of $106.90 includes
        var increase = opening
        increase.kind = "increase"
        increase.estimatedCollateral = "106.9"
        increase.previousCollateral = "100"
        #expect(increase.expectedInvested == "6.9")
        increase.previousCollateral = nil
        #expect(increase.expectedInvested == nil)

        var close = opening
        close.kind = "close"
        #expect(close.expectedInvested == nil)
    }

    private func quote(account: String = "a") throws -> ApiPerpsQuote {
        let json = """
        {"id":"quote", "accountId":"\(account)", "assetId":"hyperliquid:hl:BTC", "kind":"open", "side":"long", "leverage":10,
         "inputAmount":"50", "collateral":"50", "size":"0.005", "notional":"500", "markPrice":"100000", "paymentAmount":"50.2",
         "bridgeFee":"0.2", "expiresAt":\(Int64(Date().timeIntervalSince1970 * 1000) + 60000), "createdAt":0}
        """
        return try JSONDecoder().decode(ApiPerpsQuote.self, from: Data(json.utf8))
    }

    @Test(arguments: ["open", "increase", "reduce", "close", "leverage"])
    func submissionUpdateReleasesConfirmationWhileExecutionRemainsOwned(_ kind: String) async throws {
        var client = client()
        var continuation: CheckedContinuation<ApiPerpsOperation, Error>?
        var pending: ApiPerpsOperation?
        client.execute = { account, _, _, id in
            pending = .init(id: id, accountId: account, assetId: "hyperliquid:hl:BTC", kind: kind, createdAt: 0)
            return try await withCheckedThrowingContinuation { continuation = $0 }
        }
        var persisted: [ApiPerpsOperation] = []
        let store = PerpsStore(client: client, load: { [] }, save: { persisted = $0 })
        var review = try quote()
        review.kind = kind
        var returned = false
        let confirmation = Task { let value = try await store.execute(quote: review, enclaveToken: "test"); returned = true; return value }
        while continuation == nil { await Task.yield() }
        var update = try #require(pending)
        update.stage = ["open", "increase"].contains(kind) ? "deposit" : "trade"
        var other = update
        other.accountId = "another-wallet"
        store.walletCore(event: .perpsOperationUpdated(.init(operation: other)))
        other = update; other.assetId = "another-asset"
        store.walletCore(event: .perpsOperationUpdated(.init(operation: other)))
        other = update; other.kind = "another-kind"
        store.walletCore(event: .perpsOperationUpdated(.init(operation: other)))
        store.walletCore(event: .perpsOperationUpdated(.init(operation: try #require(pending))))
        await Task.yield()
        #expect(!returned)
        // Exercise the same event path as the bridge, before the SDK call resolves.
        store.walletCore(event: .perpsOperationUpdated(.init(operation: update)))
        update.reviewedQuote = review
        #expect(try await confirmation.value == update)
        #expect(persisted.first == update)
        #expect(store.pendingOperation(accountId: "a")?.id == update.id)
        await #expect(throws: PerpsError.self) { try await store.execute(quote: review, enclaveToken: "test") }
        update.state = "failed"
        update.stage = "finished"
        update.error = "PerpsOrderTooSmall"
        store.walletCore(event: .perpsOperationUpdated(.init(operation: update)))
        #expect(store.pendingOperation(accountId: "a") == nil)
        continuation?.resume(returning: update)
        #expect(store.operations[update.id] == update)
        #expect(persisted.first?.error == "PerpsOrderTooSmall")
    }

    /// The SDK goes on following an order after its execution returned and after a restart, and its updates end the
    /// lock this store holds for the order.
    @Test func followedOrderSettlesWithoutAnExecution() async throws {
        let saved = ApiPerpsOperation(id: "followed", accountId: "a", assetId: "hyperliquid:hl:BTC", kind: "open", createdAt: 0)
        let store = PerpsStore(client: client(), load: { [saved] }, save: { _ in })
        #expect(store.pendingOperation(accountId: "a") == nil)
        var update = saved
        update.stage = "trade"
        update.canOpenOtherMarkets = true
        store.walletCore(event: .perpsOperationUpdated(.init(operation: update)))
        #expect(store.pendingOperation(accountId: "a")?.id == saved.id)
        #expect(store.pendingOperation(accountId: "a", assetId: saved.assetId, kind: "open")?.id == saved.id)
        #expect(store.pendingOperation(accountId: "a", assetId: "hyperliquid:hl:ETH", kind: "open") == nil)
        #expect(store.visibleOperationStatus(accountId: "a")?.id == saved.id)
        update.state = "completed"
        update.stage = "finished"
        store.walletCore(event: .perpsOperationUpdated(.init(operation: update)))
        #expect(store.pendingOperation(accountId: "a") == nil)
        #expect(store.operations[saved.id]?.state == "completed")
    }

    /// The SDK returns an order it goes on following as running, and an outcome that arrives before that return is kept.
    @Test func outcomeBeforeTheReturnOutlivesIt() async throws {
        var client = client()
        var continuation: CheckedContinuation<ApiPerpsOperation, Error>?
        var pending: ApiPerpsOperation?
        var refreshed = false
        client.execute = { account, _, _, id in
            pending = .init(id: id, accountId: account, assetId: "hyperliquid:hl:BTC", kind: "open", createdAt: 0)
            return try await withCheckedThrowingContinuation { continuation = $0 }
        }
        // The execution refreshes the account once it has recorded its result
        client.history = { _, _ in
            refreshed = true
            return .init(fills: [])
        }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        let confirmation = Task { try await store.execute(quote: try quote(), enclaveToken: "test") }
        while continuation == nil { await Task.yield() }
        var followed = try #require(pending)
        followed.stage = "trade"
        var settled = followed
        settled.state = "completed"
        settled.stage = "finished"
        store.walletCore(event: .perpsOperationUpdated(.init(operation: settled)))
        _ = try await confirmation.value
        continuation?.resume(returning: followed)
        while !refreshed { await Task.yield() }
        #expect(store.operations[followed.id]?.state == "completed")
        #expect(store.pendingOperation(accountId: "a") == nil)
    }

    @Test func completionDoesNotWaitForBalanceRefresh() async throws {
        var client = client()
        var refresh: CheckedContinuation<ApiPerpsAccountSnapshot, Error>?
        client.positions = { _ in try await withCheckedThrowingContinuation { refresh = $0 } }
        client.execute = { account, _, _, id in
            var value = ApiPerpsOperation(id: id, accountId: account, assetId: "hyperliquid:hl:BTC", kind: "open", createdAt: 0)
            value.state = "completed"
            value.stage = "finished"
            return value
        }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        let result = try await store.execute(quote: quote(), enclaveToken: "test")
        #expect(result.state == "completed")
        while refresh == nil { await Task.yield() }
        #expect(store.loading.contains("a"))
        refresh?.resume(throwing: PerpsError.invalidResponse)
    }

    @Test func withdrawalSubmissionContinuesAfterConfirmationReturns() async throws {
        var client = client()
        var operation = ApiPerpsOperation(id: "retry-background", accountId: "a", assetId: "BTC", kind: "close", createdAt: 0)
        operation.state = "partial"
        operation.stage = "withdrawal"
        var completion: CheckedContinuation<ApiPerpsOperation, Error>?
        client.retryWithdrawal = { _, _, _ in try await withCheckedThrowingContinuation { completion = $0 } }
        let store = PerpsStore(client: client, load: { [operation] }, save: { _ in })
        let confirmation = Task { try await store.retryWithdrawal(operation: operation, enclaveToken: "fresh") }
        while completion == nil { await Task.yield() }
        #expect(store.operations[operation.id]?.stage == "preparing")
        operation.state = "running"
        store.walletCore(event: .perpsOperationUpdated(.init(operation: operation)))
        #expect(try await confirmation.value.state == "running")
        #expect(store.pendingOperation(accountId: "a") != nil)
        operation.state = "completed"
        operation.stage = "finished"
        completion?.resume(returning: operation)
        while store.operations[operation.id]?.state == "running" { await Task.yield() }
        #expect(store.pendingOperation(accountId: "a") == nil)
    }

    @Test func concurrentReadsCoalesceAndDeletedAccountCannotReappear() async {
        var client = client()
        var reads = 0
        var continuation: CheckedContinuation<ApiPerpsAccountSnapshot, Error>?
        client.positions = { _ in
            reads += 1
            return try await withCheckedThrowingContinuation { continuation = $0 }
        }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        let first = Task { await store.refresh(accountId: "a") }
        while continuation == nil { await Task.yield() }
        var secondStarted = false
        let second = Task { secondStarted = true; await store.refresh(accountId: "a") }
        while !secondStarted { await Task.yield() }
        store.removeAccount("a")
        continuation?.resume(returning: .init(positions: [], totalEquity: "100", totalPnl: "5", timestamp: 0, unavailableDexs: []))
        await first.value; await second.value
        #expect(reads == 1)
        #expect(store.snapshots["a"] == nil)
        #expect(!store.loading.contains("a"))
    }

    @Test func submissionIsOwnedByStoreAndSerializesOnlyItsAccount() async throws {
        var client = client()
        var continuation: CheckedContinuation<ApiPerpsOperation, Error>?
        var pending: ApiPerpsOperation?
        client.execute = { account, _, _, id in
            pending = .init(id: id, accountId: account, assetId: "hyperliquid:hl:BTC", kind: "open", createdAt: 0)
            return try await withCheckedThrowingContinuation { continuation = $0 }
        }
        var persisted: [ApiPerpsOperation] = []
        let store = PerpsStore(client: client, load: { [] }, save: { persisted = $0 })
        let quote = try quote()
        let task = Task { try await store.execute(quote: quote, enclaveToken: "test") }
        while continuation == nil { await Task.yield() }
        #expect(store.pendingOperation(accountId: "a") != nil)
        #expect(store.pendingOperation(accountId: "b") == nil)
        #expect(persisted.first?.state == "running")
        do {
            _ = try await store.execute(quote: quote, enclaveToken: "test")
            Issue.record("Duplicate submission must fail")
        } catch { #expect(error is PerpsError) }
        task.cancel()
        var completed = try #require(pending)
        completed.state = "completed"
        continuation?.resume(returning: completed)
        #expect(try await task.value.state == "completed")
        #expect(store.pendingOperation(accountId: "a") == nil)
    }

    @Test func restoredOperationsReconcileWithSavedIdentityWithoutBlockingTrading() async {
        var client = client()
        var initial = ApiPerpsOperation(id: "saved", accountId: "a", assetId: "BTC", kind: "close", createdAt: 0)
        initial.depositTxHash = "0xdeposit"
        var received: ApiPerpsOperation?
        client.reconcile = { _, saved in received = saved; return saved }
        let store = PerpsStore(client: client, load: { [initial] }, save: { _ in })
        #expect(store.operations["saved"]?.state == "unknown")
        await store.reconcile(accountId: "a")
        #expect(received?.depositTxHash == "0xdeposit")
        #expect(store.pendingOperation(accountId: "a") == nil)
        #expect(store.operations["saved"]?.needsReconciliation == true)
    }

    @Test func partialTradeRetriesOnlyWithdrawalWithFreshAuthentication() async throws {
        var client = client()
        var initial = ApiPerpsOperation(id: "closed", accountId: "a", assetId: "BTC", kind: "close", createdAt: 0)
        initial.state = "partial"
        initial.orderId = 123
        var calls = 0
        client.execute = { _, _, _, _ in Issue.record("Must not place another order"); return initial }
        client.retryWithdrawal = { account, token, id in
            #expect(account == "a" && token == "fresh" && id == "closed")
            calls += 1
            var result = initial; result.state = "completed"; return result
        }
        let store = PerpsStore(client: client, load: { [initial] }, save: { _ in })
        let result = try await store.retryWithdrawal(operation: initial, enclaveToken: "fresh")
        #expect(calls == 1 && result.orderId == 123 && result.state == "completed")
    }

    @Test func knownRejectionAndTransportFailureHaveDifferentRetrySemantics() async throws {
        struct Rejection: Error, CustomStringConvertible { let description: String }
        for code in ["PerpsQuoteExpired", "PerpsReviewChanged", "Connection lost"] {
            var client = client()
            client.execute = { _, _, _, _ in throw Rejection(description: code) }
            let store = PerpsStore(client: client, load: { [] }, save: { _ in })
            let result = try await store.execute(quote: quote(), enclaveToken: "test")
            #expect(result.state == (code == "Connection lost" ? "unknown" : "failed"))
        }
    }

    @Test func orderWithALostReplyTakesItsLaterOutcome() async throws {
        var client = client()
        client.execute = { _, _, _, _ in throw PerpsError.invalidResponse }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        var order = try await store.execute(quote: quote(), enclaveToken: "test")
        #expect(order.state == "unknown")
        order.state = "completed"
        order.stage = "finished"
        store.walletCore(event: .perpsOperationUpdated(.init(operation: order)))
        #expect(store.operations[order.id]?.state == "completed")
    }

    /// The web view that lost the reply can leave a read unanswered too, which must not hold the order's lock
    @Test func sentOrderWithALostReplyBlocksUntilReconciliationAnswers() async throws {
        var client = client()
        var reply: CheckedContinuation<ApiPerpsOperation, Error>?
        var hungRead: CheckedContinuation<ApiPerpsAccountSnapshot, Error>?
        var sent: ApiPerpsOperation?
        var isAnswered = false
        client.execute = { account, _, _, id in
            sent = .init(id: id, accountId: account, assetId: "hyperliquid:hl:BTC", kind: "open", createdAt: 0)
            return try await withCheckedThrowingContinuation { reply = $0 }
        }
        client.positions = { _ in try await withCheckedThrowingContinuation { hungRead = $0 } }
        client.reconcile = { _, saved in
            isAnswered = true
            var updated = saved
            updated.state = "unknown"
            return updated
        }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        let review = try quote()
        let confirmation = Task { try await store.execute(quote: review, enclaveToken: "test") }
        while reply == nil { await Task.yield() }
        var update = try #require(sent)
        update.stage = "trade"
        update.activityId = "activity"
        store.walletCore(event: .perpsOperationUpdated(.init(operation: update)))
        #expect(try await confirmation.value.state == "running")

        reply?.resume(throwing: PerpsError.invalidResponse)
        while hungRead == nil { await Task.yield() }
        try #require(store.pendingOperation(accountId: "a")?.id == update.id)
        await #expect(throws: PerpsError.self) { try await store.execute(quote: review, enclaveToken: "test") }

        let reconciliation = Task { await store.reconcile(accountId: "a") }
        let deadline = ContinuousClock.now.advanced(by: .seconds(2))
        while !isAnswered || store.operations[update.id]?.state == "running", ContinuousClock.now < deadline { await Task.yield() }
        #expect(isAnswered)
        #expect(store.pendingOperation(accountId: "a") == nil)
        #expect(store.operations[update.id]?.needsReconciliation == true)
        hungRead?.resume(throwing: PerpsError.invalidResponse)
        await reconciliation.value
    }

    @Test func sentOrderBlocksAfterARestartUntilReconciliationAnswers() async {
        var saved = ApiPerpsOperation(id: "sent", accountId: "a", assetId: "hyperliquid:hl:BTC", kind: "open", createdAt: 0)
        saved.stage = "trade"
        saved.activityId = "activity"
        var client = client()
        client.reconcile = { _, saved in
            var updated = saved
            updated.state = "completed"
            updated.stage = "finished"
            return updated
        }
        let store = PerpsStore(client: client, load: { [saved] }, save: { _ in })
        #expect(store.pendingOperation(accountId: "a")?.id == saved.id)
        #expect(store.visibleOperationStatus(accountId: "a")?.id == saved.id)
        await store.reconcile(accountId: "a")
        #expect(store.pendingOperation(accountId: "a") == nil)
        #expect(store.operations[saved.id]?.state == "completed")
    }

    @Test(arguments: [("PerpsQuoteExpired", "partial"), ("PerpsOperationPending", "partial"), ("connection lost", "unknown")])
    func withdrawalRetryStaysOpenUnlessTheSDKRefusedIt(_ message: String, _ state: String) async throws {
        var client = client()
        var closed = ApiPerpsOperation(id: "closed", accountId: "a", assetId: "BTC", kind: "close", createdAt: 0)
        closed.state = "partial"
        client.retryWithdrawal = { _, _, _ in throw NSError(domain: message, code: 0) }
        let store = PerpsStore(client: client, load: { [closed] }, save: { _ in })
        #expect(try await store.retryWithdrawal(operation: closed, enclaveToken: "test").state == state)
    }

    @Test func decimalFormattingDoesNotRoundThroughDouble() {
        #expect(PerpsFormatting.usd("12345678901234.12345678").optionalAmount != nil)
        #expect(PerpsFormatting.usd(nil).optionalAmount == nil)
        #expect(PerpsFormatting.usd("invalid").optionalAmount == nil)
        #expect(PerpsFormatting.usd("-0.125").amount < 0)
    }

    @Test func refreshPreservesSDKExecutionOrderWithinOneTimestampAndDeduplicatesFirstRecord() async throws {
        func fill(_ id: Int64, price: String) throws -> ApiPerpsFill {
            try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
            {"activityId":"\(id)","coin":"BTC","oid":42,"time":1786454400000,"px":"\(price)","sz":"0.1","fee":"0","feeToken":"USDC",
             "eventKind":"opened","positionSide":"long"}
            """.utf8))
        }
        let history = [try fill(30, price: "103"), try fill(10, price: "101"), try fill(20, price: "102"), try fill(10, price: "999")]
        var client = client()
        client.history = { _, _ in .init(fills: history) }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        await store.refresh(accountId: "a")
        #expect(store.fills["a"]?.map(\.id) == ["30", "10", "20"])
        #expect(store.fills["a"]?.map(\.px) == ["103", "101", "102"])
    }

    @Test(arguments: [false, true])
    func operationRefreshWaitsForOldReadThenFetchesPostOperationSnapshot(retryingWithdrawal: Bool) async throws {
        var client = client()
        var snapshotReads = 0
        var oldRead: CheckedContinuation<ApiPerpsAccountSnapshot, Error>?
        client.positions = { _ in
            snapshotReads += 1
            if snapshotReads == 1 {
                return try await withCheckedThrowingContinuation { oldRead = $0 }
            }
            return .init(positions: [], totalEquity: "200", totalPnl: "0", timestamp: 2, unavailableDexs: [])
        }
        var initial = ApiPerpsOperation(id: "withdrawal", accountId: "a", assetId: "hyperliquid:hl:BTC", kind: "close", createdAt: 0)
        initial.state = "partial"
        var didExecute = false
        client.execute = { account, _, _, id in
            didExecute = true
            var result = ApiPerpsOperation(id: id, accountId: account, assetId: "hyperliquid:hl:BTC", kind: "open", createdAt: 0)
            result.state = "completed"
            return result
        }
        client.retryWithdrawal = { _, _, _ in
            didExecute = true
            var result = initial
            result.state = "completed"
            return result
        }
        let store = PerpsStore(client: client, load: { retryingWithdrawal ? [initial] : [] }, save: { _ in })
        let priorRefresh = Task { await store.refresh(accountId: "a") }
        while oldRead == nil { await Task.yield() }
        let quote = try quote()
        let execution = Task {
            if retryingWithdrawal {
                return try await store.retryWithdrawal(operation: initial, enclaveToken: "test")
            }
            return try await store.execute(quote: quote, enclaveToken: "test")
        }
        while !didExecute { await Task.yield() }
        oldRead?.resume(returning: .init(positions: [], totalEquity: "100", totalPnl: "0", timestamp: 1, unavailableDexs: []))
        await priorRefresh.value
        #expect(try await execution.value.state == "completed")
        let deadline = ContinuousClock.now.advanced(by: .seconds(2))
        while store.snapshots["a"]?.timestamp != 2, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(snapshotReads == 2)
        #expect(store.snapshots["a"]?.totalEquity == "200")
        #expect(store.snapshots["a"]?.timestamp == 2)
    }

    @Test func forcedRefreshAfterPendingReadStillHonorsAccountDeletion() async {
        var client = client()
        var reads = 0
        var continuation: CheckedContinuation<ApiPerpsAccountSnapshot, Error>?
        client.positions = { _ in
            reads += 1
            return try await withCheckedThrowingContinuation { continuation = $0 }
        }
        let store = PerpsStore(client: client, load: { [] }, save: { _ in })
        let oldRead = Task { await store.refresh(accountId: "a") }
        while continuation == nil { await Task.yield() }
        var forcedStarted = false
        let forced = Task { forcedStarted = true; await store.refresh(accountId: "a", force: true) }
        while !forcedStarted { await Task.yield() }
        store.removeAccount("a")
        continuation?.resume(returning: .init(positions: [], totalEquity: "100", totalPnl: "0", timestamp: 0, unavailableDexs: []))
        await oldRead.value
        await forced.value
        #expect(reads == 1)
        #expect(store.snapshots["a"] == nil)
        #expect(!store.loading.contains("a"))
    }

    @Test(arguments: [false, true])
    func staleReconciliationCannotOverwriteWithdrawalRetry(reconcileAfterCompletion: Bool) async throws {
        var client = client()
        var initial = ApiPerpsOperation(id: "withdrawal", accountId: "a", assetId: "BTC", kind: "close", createdAt: 0)
        initial.state = "partial"
        var reconciliationResponse: CheckedContinuation<ApiPerpsOperation, Error>?
        var withdrawalResponse: CheckedContinuation<ApiPerpsOperation, Error>?
        client.reconcile = { _, _ in try await withCheckedThrowingContinuation { reconciliationResponse = $0 } }
        client.retryWithdrawal = { _, _, _ in try await withCheckedThrowingContinuation { withdrawalResponse = $0 } }
        let store = PerpsStore(client: client, load: { [initial] }, save: { _ in })
        let reconciliation = Task { await store.reconcile(accountId: "a") }
        while reconciliationResponse == nil { await Task.yield() }
        let withdrawal = Task { try await store.retryWithdrawal(operation: initial, enclaveToken: "test") }
        while withdrawalResponse == nil { await Task.yield() }
        var completed = initial
        completed.state = "completed"
        if reconcileAfterCompletion {
            withdrawalResponse?.resume(returning: completed)
            _ = try await withdrawal.value
        }
        reconciliationResponse?.resume(returning: initial)
        await reconciliation.value
        #expect(store.operations[initial.id]?.state == (reconcileAfterCompletion ? "completed" : "running"))
        if !reconcileAfterCompletion {
            withdrawalResponse?.resume(returning: completed)
            _ = try await withdrawal.value
        }
        #expect(store.operations[initial.id]?.state == "completed")
        #expect(store.pendingOperation(accountId: "a") == nil)
    }
}
