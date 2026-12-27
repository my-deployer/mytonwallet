import Foundation
import GRDB
import Testing
@testable import WalletCore

@Suite("Swap settlement")
struct SwapSettlementTests {
    /// Pending card mints of this test's stores, kept apart from the app's
    private let cardMintStorage = TemporaryUserDefaults()

    @Test
    func cardReceiptKeepsSignedCostAndMillisecondTimestamps() throws {
        let payload = """
        [{
          "outboundActivityId": "1::backend-swap", "returnActivityId": "2::backend-swap",
          "startedAt": 1800000000000, "returnedAt": 1800086400000,
          "tokenId": "ethereum:native", "viaTokenId": "base:native", "spentAmount": "1",
          "viaAmount": "1.01", "returnedAmount": "1.000000000000000001", "costAmount": "-0.000000000000000001"
        }]
        """
        let receipts = try JSONDecoder().decode([ApiSwapRoundTrip].self, from: Data(payload.utf8))
        let receipt = try #require(receipts.first)
        #expect(receipt.costAmount == "-0.000000000000000001")
        #expect(receipt.returnedAt == 1_800_086_400_000)
    }

    @Test(arguments: ["lifi", "layerzero"], [false, true])
    func `late polling responses preserve settlement while other SDK patches stay authoritative`(
        provider: String,
        isPollingResponse: Bool
    ) async throws {
        let accountId = UUID().uuidString + "-mainnet"
        let store = try await makeStore(accountId: accountId)
        let pending = try decodeActivity(makePayload(provider: provider, status: "pendingTrusted"))
        var settledPayload = makePayload(provider: provider, status: "completed")
        settledPayload["toAmount"] = "0.975"
        if provider == "lifi" {
            settledPayload["to"] = "base:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
            settledPayload["lifi"] = ["quotedTo": "arbitrum:native", "quotedToAmount": "2", "outcome": "partial"]
        } else {
            settledPayload["layerzero"] = ["quoteId": "quote", "status": "SUCCEEDED"]
        }
        let settled = try decodeActivity(settledPayload)
        var sourcePayload = makePayload(provider: provider, status: "completed")
        sourcePayload["id"] = "source-action"
        sourcePayload.removeValue(forKey: provider)
        let source = try decodeActivity(sourcePayload)
        await store.applyActivitiesPatch(
            accountId: accountId,
            patch: .init(accountId: accountId, upsert: [settled, source], removeIds: []),
            visibleChain: nil
        )

        sourcePayload["status"] = "pendingTrusted"
        sourcePayload["shouldHide"] = true
        let incomingSource = try decodeActivity(sourcePayload)
        let delayedPatch = ApiActivitiesPatch(accountId: accountId, upsert: [pending, incomingSource], removeIds: [])
        if isPollingResponse {
            _ = await store.applyFetchedCexSwaps(
                accountId: accountId,
                result: .init(nonExistentIds: [], swaps: [], patch: delayedPatch)
            )
        } else {
            await store.applyActivitiesPatch(accountId: accountId, patch: delayedPatch, visibleChain: nil)
        }

        let state = await store.getAccountState(accountId)
        let expected = isPollingResponse ? settled : pending
        #expect(state.byId?[pending.id] == expected)
        // A listed swap stays in the token histories it is in, whichever token the row names now
        #expect(state.idsByTokenId?[settled.swap!.to] == [pending.id])
        #expect(state.byId?[source.id] == incomingSource)
        #expect(state.idsMain == [pending.id])
    }

    @Test(arguments: ["lifi", "layerzero"])
    func `provider settlement survives the native reconciliation round trip`(provider: String) throws {
        let payload = makePayload(provider: provider, status: "pendingTrusted")
        let activity = try decodeActivity(payload)
        let encoded = try JSONEncoder().encode(activity)
        let restored = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])

        #expect((restored[provider] as? NSDictionary) == (payload[provider] as? NSDictionary))
        #expect(restored["msgHash"] as? String == payload["msgHash"] as? String)
    }

    @Test(arguments: ["lifi", "layerzero"], ["completed", "failed", "confirmed"])
    func `fresh provider history corrects a source leg verdict without settlement evidence`(provider: String, status: String) throws {
        var cachedPayload = makePayload(provider: provider, status: status)
        cachedPayload.removeValue(forKey: provider)
        let cached = try decodeActivity(cachedPayload)
        let pending = try decodeActivity(makePayload(provider: provider, status: "pendingTrusted"))

        let corrected = preserveActivityStatusProgress(existingActivity: cached, incomingActivity: pending)

        #expect(corrected.swap?.status == .pendingTrusted)
        #expect(corrected.swap?.displayStatus() == .pending)
    }

    @Test(arguments: ["completed", "partial", "refunded"])
    func `stale LI FI history preserves the settled asset amount and outcome`(outcome: String) throws {
        let status = outcome == "refunded" ? "failed" : "completed"
        var settledPayload = makePayload(provider: "lifi", status: status)
        settledPayload["to"] = "base:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
        settledPayload["toAmount"] = "0.975"
        var settlement = try #require(settledPayload["lifi"] as? [String: Any])
        settlement["outcome"] = outcome
        settlement["received"] = [
            "chain": "base", "tokenAddress": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
            "symbol": "USDC", "decimals": 6, "amount": "0.975",
        ]
        settledPayload["lifi"] = settlement
        let settled = try decodeActivity(settledPayload)
        let pending = try decodeActivity(makePayload(provider: "lifi", status: "pendingTrusted"))

        let result = preserveActivityStatusProgress(existingActivity: settled, incomingActivity: pending)
        let encoded = try JSONEncoder().encode(result)
        let restored = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])

        #expect(result.swap?.status == settled.swap?.status)
        #expect(result.swap?.to == settled.swap?.to)
        #expect(result.swap?.toAmount == settled.swap?.toAmount)
        #expect((restored["lifi"] as? NSDictionary) == (settledPayload["lifi"] as? NSDictionary))
    }

    @Test
    func `stale LayerZero history preserves the delivered amount and status`() throws {
        var settledPayload = makePayload(provider: "layerzero", status: "completed")
        settledPayload["toAmount"] = "0.975"
        settledPayload["layerzero"] = ["quoteId": "quote", "status": "DELIVERED"]
        let settled = try decodeActivity(settledPayload)
        let pending = try decodeActivity(makePayload(provider: "layerzero", status: "pendingTrusted"))

        let result = preserveActivityStatusProgress(existingActivity: settled, incomingActivity: pending)
        let encoded = try JSONEncoder().encode(result)
        let restored = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])

        #expect(result.swap?.status == .completed)
        #expect(result.swap?.toAmount == settled.swap?.toAmount)
        #expect((restored["layerzero"] as? NSDictionary) == (settledPayload["layerzero"] as? NSDictionary))
    }

    @Test
    func `an earlier status keeps the amount and payout of a settled CEX swap`() async throws {
        let accountId = UUID().uuidString + "-mainnet"
        let store = try await makeStore(accountId: accountId)
        var settledPayload = makeCexPayload(status: "completed", cexStatus: "finished")
        settledPayload["toAmount"] = "0.012841297"
        settledPayload["transactionIds"] = ["incoming": ["hash": "payout-hash", "chain": "solana"]]
        let settled = try decodeActivity(settledPayload)
        var pendingPayload = makeCexPayload(status: "pendingTrusted", cexStatus: "exchanging")
        pendingPayload["toAmount"] = "0.012843712"
        let pending = try decodeActivity(pendingPayload)
        await store.applyActivitiesPatch(
            accountId: accountId,
            patch: .init(accountId: accountId, upsert: [settled], removeIds: []),
            visibleChain: nil
        )

        _ = await store.applyFetchedCexSwaps(
            accountId: accountId,
            result: .init(
                nonExistentIds: [], swaps: [],
                patch: .init(accountId: accountId, upsert: [pending], removeIds: [])
            )
        )

        let state = await store.getAccountState(accountId)
        #expect(state.byId?[settled.id] == settled)
        // A history page fetched before settlement
        #expect(preserveActivityStatusProgress(existingActivity: settled, incomingActivity: pending) == settled)
    }

    @Test
    func `a late poll keeps the fee paid in the sold token`() async throws {
        let accountId = UUID().uuidString + "-mainnet"
        let store = try await makeStore(accountId: accountId)
        // The chain leg told the fee; the backend row of a same-chain LI.FI swap does not carry it
        var pendingPayload = makeBaseLifiPayload(status: "pendingTrusted")
        pendingPayload["networkFee"] = "0.021319"
        pendingPayload["extra"] = ["isGasless": true]
        let pending = try decodeActivity(pendingPayload)
        await store.applyActivitiesPatch(
            accountId: accountId,
            patch: .init(accountId: accountId, upsert: [pending], removeIds: []),
            visibleChain: nil
        )
        var polledPayload = makeSettledBaseLifiPayload()
        polledPayload["networkFee"] = "0"
        let polled = try decodeActivity(polledPayload)

        _ = await store.applyFetchedCexSwaps(
            accountId: accountId,
            result: .init(
                nonExistentIds: [], swaps: [],
                patch: .init(accountId: accountId, upsert: [polled], removeIds: [])
            )
        )

        var expectedPayload = makeSettledBaseLifiPayload()
        expectedPayload["networkFee"] = "0.021319"
        expectedPayload["extra"] = ["isGasless": true]
        let expected = try decodeActivity(expectedPayload)
        let state = await store.getAccountState(accountId)
        #expect(state.byId?[pending.id] == expected)
        // A row that read the gasless fee itself keeps its own
        var freshPayload = makeSettledBaseLifiPayload()
        freshPayload["networkFee"] = "0.02"
        freshPayload["extra"] = ["isGasless": true]
        let fresh = try decodeActivity(freshPayload)
        #expect(preserveActivityStatusProgress(existingActivity: pending, incomingActivity: fresh) == fresh)
    }

    @Test
    func `a late poll leaves a partly failed TON route split into its actions`() async throws {
        let accountId = UUID().uuidString + "-mainnet"
        let store = try await makeStore(accountId: accountId)
        // The fee transfer bounced: the SDK hid the summary and listed the leg that went through
        var splitPayload = makeDexPayload(status: "failed")
        splitPayload["shouldHide"] = true
        splitPayload["extra"] = ["reconciliation": [
            "operationId": "swap:swap", "sourceActionIds": ["swap::backend-swap", "leg::1"],
            "hiddenSourceActionIds": [], "reason": "ton-partial-failure-deaggregated",
        ]]
        let split = try decodeActivity(splitPayload)
        var legPayload = makeDexPayload(status: "completed")
        legPayload["id"] = "leg::1"
        let leg = try decodeActivity(legPayload)
        await store.applyActivitiesPatch(
            accountId: accountId,
            patch: .init(accountId: accountId, upsert: [split, leg], removeIds: []),
            visibleChain: nil
        )
        // A poll that left before the bounce still sees the whole route
        let route: [String: Any] = ["reconciliation": [
            "operationId": "swap:swap", "sourceActionIds": ["swap::backend-swap", "leg::1"],
            "hiddenSourceActionIds": ["leg::1"], "reason": "ton-aggregated-swap",
        ]]
        var staleSummaryPayload = makeDexPayload(status: "pendingTrusted")
        staleSummaryPayload["extra"] = route
        var staleLegPayload = legPayload
        staleLegPayload["shouldHide"] = true
        staleLegPayload["extra"] = route
        var otherPayload = makePayload(provider: "lifi", status: "pendingTrusted")
        otherPayload["id"] = "other::backend-swap"
        let other = try decodeActivity(otherPayload)

        _ = await store.applyFetchedCexSwaps(
            accountId: accountId,
            result: .init(nonExistentIds: [], swaps: [], patch: .init(
                accountId: accountId,
                upsert: [try decodeActivity(staleSummaryPayload), try decodeActivity(staleLegPayload), other],
                removeIds: []
            ))
        )

        let state = await store.getAccountState(accountId)
        #expect(state.byId?[split.id] == split)
        #expect(state.byId?[leg.id] == leg)
        #expect(state.byId?[other.id] == other)
        #expect(state.idsMain?.contains(split.id) == false)
        #expect(state.idsMain?.contains(leg.id) == true)
    }

    private func makeStore(accountId: String) async throws -> _ActivityStore {
        let database = try DatabaseQueue()
        try makeMigrator().migrate(database)
        try await database.write { database in
            try MAccount(
                id: accountId, title: "Settlement test", type: .view,
                byChain: ["ton": AccountChain(address: "test")]
            ).insert(database)
        }
        let store = _ActivityStore(pendingCardMints: PendingCardMints(defaults: cardMintStorage.defaults))
        await store.use(db: database)
        return store
    }

    private func makePayload(provider: String, status: String) -> [String: Any] {
        [
            "kind": "swap", "id": "swap::backend-swap", "timestamp": 1,
            "from": "eth", "fromAmount": "1", "to": "arbitrum", "toAmount": "2",
            "hashes": [], "msgHash": "0x" + String(repeating: "a", count: 64),
            "transactionIds": [:], "status": status,
            provider: provider == "lifi"
                ? ["quotedTo": "arbitrum:native", "quotedToAmount": "2"]
                : ["quoteId": "quote", "status": "PENDING"],
        ]
    }

    private func makeBaseLifiPayload(status: String) -> [String: Any] {
        var payload = makePayload(provider: "lifi", status: status)
        payload["from"] = "base:" + baseUsdc
        payload["to"] = "base:" + baseUsdt
        payload["toAmount"] = "1"
        payload["lifi"] = ["quotedTo": "base:" + baseUsdt, "quotedToAmount": "1"]
        return payload
    }

    private func makeSettledBaseLifiPayload() -> [String: Any] {
        var payload = makeBaseLifiPayload(status: "completed")
        payload["toAmount"] = "0.975"
        payload["lifi"] = [
            "quotedTo": "base:" + baseUsdt, "quotedToAmount": "1", "outcome": "completed",
            "received": ["chain": "base", "tokenAddress": baseUsdt, "symbol": "USDT", "decimals": 6, "amount": "0.975"],
        ]
        return payload
    }

    // A TON swap the SDK settles from the chain legs it hides
    private func makeDexPayload(status: String) -> [String: Any] {
        var payload = makePayload(provider: "lifi", status: status)
        payload.removeValue(forKey: "lifi")
        payload["from"] = "toncoin"
        payload["to"] = "ton-eqcxe6mutq"
        return payload
    }

    // A NEAR Intents swap from TON to Solana: the payout and the amount delivered come with settlement
    private func makeCexPayload(status: String, cexStatus: String) -> [String: Any] {
        var payload = makePayload(provider: "lifi", status: status)
        payload.removeValue(forKey: "lifi")
        payload["from"] = "toncoin"
        payload["to"] = "sol"
        payload["cex"] = [
            "payinAddress": "payin", "payoutAddress": "payout", "status": cexStatus,
            "transactionId": "571e9dbd-6b13-4ad0-94e5-dc00ed7a79ee",
        ]
        return payload
    }

    private let baseUsdc = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"
    private let baseUsdt = "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2"

    private func decodeActivity(_ payload: [String: Any]) throws -> ApiActivity {
        try JSONDecoder().decode(ApiActivity.self, from: JSONSerialization.data(withJSONObject: payload))
    }
}
