import Foundation
import GRDB
import Testing
@testable import WalletCore

@Suite("Initial swap history")
struct InitialSwapHistoryTests {
    private let cardMintStorage = TemporaryUserDefaults()

    @Test(arguments: [false, true])
    func oneSwapAcrossInitialPages(historyFirst: Bool) async throws {
        let local = try swap("42::local", status: .pendingTrusted, reason: "local-intent")
        let source = try swap("signature")
        let history = try swap("42::backend-swap")
        let other = try swap("other", signature: "other", status: .confirmed)
        let completed = try swap("other", signature: "other")
        let transfer = try JSONDecoder().decode(ApiActivity.self, from: Data("""
        {"kind":"transaction","id":"transfer","timestamp":1000,"tokenId":"solana:native","amount":"930000000",
         "fromAddress":"sender","toAddress":"recipient","fee":"0","isIncoming":false,"status":"completed"}
        """.utf8))

        // Replay the SDK responses for a submitted intent, its signed chain swap and its swap history row.
        let settled = try swap(local.id, reason: "local-intent", sources: [source.id])
        let localSource = try swap(source.id, reason: "local-intent", hidden: true)
        let summary = try swap(history.id, reason: "ton-aggregated-swap", sources: [source.id])
        let hidden = try swap(source.id, reason: "ton-aggregated-swap", hidden: true)
        let (store, db, accountId) = try await makeStore { accountId, previous, incoming, _, context, _ in
            let ids = Set((incoming + (context ?? [])).map(\.id))
            let patch: ApiActivitiesPatch
            if !previous.isEmpty && ids == [source.id, other.id] {
                patch = .init(accountId: accountId, upsert: [settled, localSource, other], removeIds: [])
            } else if !previous.isEmpty && ids.contains(history.id) {
                patch = .init(
                    accountId: accountId, upsert: ids.contains(source.id) ? [summary, hidden] : [history],
                    removeIds: [local.id], replacedIds: [local.id: history.id]
                )
            } else if ids.contains(history.id) && ids.contains(source.id) {
                let upsert = [summary, hidden] + incoming.filter { $0.id == other.id }
                patch = .init(accountId: accountId, upsert: upsert, removeIds: [])
            } else {
                throw CancellationError()
            }
            return .init(confirmedActivities: incoming, patch: patch)
        }
        await store.applyActivitiesPatch(
            accountId: accountId,
            patch: .init(accountId: accountId, upsert: [local, transfer], removeIds: []),
            visibleChain: nil
        )

        let chainPage = [source, other, transfer]
        let historyPage = [history, transfer]
        let pages = (historyFirst ? [historyPage, chainPage] : [chainPage, historyPage])
            + [[source, completed, transfer], chainPage]
        for (index, page) in pages.enumerated() {
            let tokens = page == historyPage ? [:] : ["solana:native": page, "solana:token": Array(page.prefix(2))]
            await store.addInitialActivities(accountId: accountId, mainActivities: page, byTokenId: tokens)
            let state = await store.getAccountState(accountId)
            let saved = try await db.read { db in try _ActivityStore.AccountState.fetchOne(db, key: accountId) }
            let cached = try #require(saved)
            if index == 0 {
                if historyFirst {
                    #expect(visible(state).sorted() == [history.id, transfer.id])
                } else {
                    #expect(state.byId?[local.id]?.swap?.status == .completed)
                    #expect(visible(state).sorted() == [local.id, other.id, transfer.id])
                    #expect(visible(cached).sorted() == [other.id, source.id, transfer.id])
                }
                continue
            }
            for snapshot in [state, cached] {
                #expect(visible(snapshot).sorted() == [history.id, other.id, transfer.id])
                #expect(visible(snapshot, token: "solana:native").sorted() == [history.id, other.id, transfer.id])
                #expect(visible(snapshot, token: "solana:token").sorted() == [history.id, other.id])
                #expect(snapshot.byId?[history.id]?.swap?.status == .completed)
                #expect(snapshot.byId?[other.id]?.swap?.status == (index == 1 ? .confirmed : .completed))
                #expect(snapshot.byId?[local.id] == nil)
            }
        }
    }

    @Test
    func rawPageRemainsVisibleWhenReconciliationIsUnavailable() async throws {
        let (store, _, accountId) = try await makeStore { _, _, _, _, _, _ in throw CancellationError() }
        let swaps = try [swap("42::backend-swap"), swap("signature")]
        await store.addInitialActivities(accountId: accountId, mainActivities: swaps, byTokenId: [:])
        let state = await store.getAccountState(accountId)
        #expect(visible(state).sorted() == ["42::backend-swap", "signature"])
    }

    private func visible(_ state: _ActivityStore.AccountState, token: String? = nil) -> [String] {
        let ids = token.map { state.idsByTokenId?[$0] } ?? state.idsMain
        return ActivityVisibilityFilter.visibleIDs(
            ids, activitiesById: state.byId, accountId: state.accountId, token: nil,
            poisoningCache: PoisoningCache(), hideTinyTransfers: false
        ) ?? []
    }

    private func swap(
        _ id: String, signature: String = "signature", status: ApiSwapStatus = .completed,
        reason: String? = nil, sources: [String] = [], hidden: Bool = false
    ) throws -> ApiActivity {
        var row = try JSONDecoder().decode(ApiSwapActivity.self, from: Data("""
        {"kind":"swap","id":"\(id)","timestamp":120000,"from":"solana:native","fromAmount":"0.93",
         "to":"solana:token","toAmount":"0.33","hashes":["\(signature)"],"externalMsgHashNorm":"\(signature)",
         "transactionIds":{},"status":"\(status.rawValue)"}
        """.utf8))
        if let reason {
            row.extra = .init(reconciliation: .init(
                operationId: "swap:42", sourceActionIds: [id] + sources, hiddenSourceActionIds: sources, reason: reason
            ))
        }
        row.shouldHide = hidden
        return .swap(row)
    }

    private func makeStore(
        reconcile: @escaping _ActivityStore.ReconcileActivityUpdate
    ) async throws -> (_ActivityStore, DatabaseQueue, String) {
        let db = try DatabaseQueue()
        try makeMigrator().migrate(db)
        let accountId = UUID().uuidString + "-mainnet"
        try await db.write { db in
            try MAccount(
                id: accountId, title: "Test", type: .view, byChain: ["solana": AccountChain(address: "synthetic")]
            ).insert(db)
        }
        let store = _ActivityStore(
            reconcileActivityUpdate: reconcile, pendingCardMints: PendingCardMints(defaults: cardMintStorage.defaults)
        )
        await store.use(db: db)
        return (store, db, accountId)
    }
}
