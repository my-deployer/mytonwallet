import Foundation
import GRDB
import Testing
@testable import WalletCore

@Suite("Current version of a kept activity")
struct ActivityCurrentVersionTests {
    private let cardMintStorage = TemporaryUserDefaults()
    private let accountId = UUID().uuidString + "-mainnet"

    @Test(arguments: ["completed", "failed"])
    func `a sent transfer is followed through every row that replaced it`(status: String) async throws {
        let store = try await makeStore()
        let sent = try makeTransfer(id: "hash::local", status: "pending")
        let pending = try makeTransfer(id: "trace:1-pending", status: "pending")
        let settled = try makeTransfer(id: "trace:2-final", status: status)

        await replace(sent, with: pending, in: store)
        #expect(await store.getCurrentVersion(accountId: accountId, activity: sent) == nil)

        await replace(pending, with: settled, in: store)
        #expect(await store.getCurrentVersion(accountId: accountId, activity: sent) == settled)
        #expect(await store.getCurrentVersion(accountId: accountId, activity: pending) == settled)
    }

    @Test
    func `a transfer that lost its named replacement is found by its message`() async throws {
        let store = try await makeStore()
        let sent = try makeTransfer(id: "hash::local", status: "pending")
        let pending = try makeTransfer(id: "trace:1-pending", status: "pending")
        let settled = try makeTransfer(id: "trace:2-final", status: "completed")
        let excess = try makeTransfer(id: "trace:3-excess", status: "completed", type: "excess")

        await replace(sent, with: pending, in: store)
        await apply(.init(accountId: accountId, upsert: [settled, excess], removeIds: [pending.id]), to: store)

        #expect(await store.getCurrentVersion(accountId: accountId, activity: sent) == settled)
    }

    @Test(arguments: [
        ["amount": "-10388"], ["tokenId": "ethereum:native"], ["toAddress": "paymaster", "normalizedAddress": "wallet"], ["isIncoming": true],
        ["comment": "2002"],
    ])
    func `another transfer of the same message is not shown as the one sent`(
        difference: [String: any Sendable]
    ) async throws {
        let store = try await makeStore()
        let sent = try makeTransfer(id: "hash::local", status: "failed")
        let other = try makeTransfer(id: "hash", status: "completed", difference: difference)

        await replace(sent, with: other, in: store)

        #expect(await store.getCurrentVersion(accountId: accountId, activity: sent) == nil)
    }

    @Test(arguments: ["pending", "completed"])
    func `a swap is followed to its backend row`(status: String) async throws {
        let store = try await makeStore()
        let sent = try makeSwap(id: "7::local", status: "pending")
        let settled = try makeSwap(id: "7::backend-swap", status: status)

        await replace(sent, with: settled, in: store)

        #expect(await store.getCurrentVersion(accountId: accountId, activity: sent) == settled)
    }

    @Test
    func `another swap of the same message is not shown as the one sent`() async throws {
        let store = try await makeStore()
        let sent = try makeSwap(id: "trace:1", status: "pending")
        let own = try makeSwap(id: "trace:2", status: "completed")
        let other = try makeSwap(id: "trace:3", status: "completed", from: "ton:hmstr")

        await replace(sent, with: other, in: store)
        #expect(await store.getCurrentVersion(accountId: accountId, activity: sent) == nil)

        await replace(sent, with: own, in: store)
        #expect(await store.getCurrentVersion(accountId: accountId, activity: sent) == own)
    }

    @Test
    func `a transfer of a chain that names the wallet in its rows is found by the recipient`() async throws {
        let store = try await makeStore()
        let sent = try makeTransfer(id: "hash::local", status: "pending", difference: ["toAddress": "TO"])
        let settled = try makeTransfer(id: "hash", status: "completed", difference: ["normalizedAddress": "from"])

        await replace(sent, with: settled, in: store)

        #expect(await store.getCurrentVersion(accountId: accountId, activity: sent) == settled)
    }

    @Test(arguments: [("-4990000", true), ("-4980000", false)])
    func `a whole balance arrives short of its fee`(amount: String, isShown: Bool) async throws {
        let store = try await makeStore()
        let sent = try makeTransfer(id: "hash::local", status: "pending", difference: ["fee": "10000"])
        let settled = try makeTransfer(id: "trace:1", status: "completed", difference: ["amount": amount])

        await replace(sent, with: settled, in: store)

        #expect(await store.getCurrentVersion(accountId: accountId, activity: sent) == (isShown ? settled : nil))
    }

    @Test
    func `an unstake request paid out at once is shown as the unstake`() async throws {
        let store = try await makeStore()
        let request = try makeTransfer(
            id: "hash::local", status: "pending", type: "unstakeRequest", difference: ["amount": "0"]
        )
        let settled = try makeTransfer(
            id: "trace:1", status: "completed", type: "unstake", difference: ["amount": "5000000", "isIncoming": true]
        )

        await replace(request, with: settled, in: store)

        #expect(await store.getCurrentVersion(accountId: accountId, activity: request) == settled)
    }

    @Test
    func `a stake is shown with the amount the pool reports`() async throws {
        let store = try await makeStore()
        let sent = try makeTransfer(id: "hash::local", status: "pending", type: "stake")
        let settled = try makeTransfer(
            id: "trace:1", status: "completed", type: "stake", difference: ["amount": "-4000000"]
        )

        await replace(sent, with: settled, in: store)

        #expect(await store.getCurrentVersion(accountId: accountId, activity: sent) == settled)
    }

    @Test(arguments: [
        ["toAddress": "otherPool", "normalizedAddress": "otherPool"], ["tokenId": "ton:jetton"], ["isIncoming": true],
    ] as [[String: any Sendable]])
    func `another stake of the same message is not shown as the one sent`(
        difference: [String: any Sendable]
    ) async throws {
        let store = try await makeStore()
        let sent = try makeTransfer(id: "hash::local", status: "pending", type: "stake")
        let other = try makeTransfer(id: "trace:1", status: "completed", type: "stake", difference: difference)

        await replace(sent, with: other, in: store)

        #expect(await store.getCurrentVersion(accountId: accountId, activity: sent) == nil)
    }

    @Test
    func `an unstake request sent to a token wallet is shown as its row that names the pool`() async throws {
        let store = try await makeStore()
        let request = try makeTransfer(
            id: "hash::local", status: "pending", type: "unstakeRequest",
            difference: ["amount": "0", "toAddress": "tokenWallet", "normalizedAddress": "tokenWallet"]
        )
        let settled = try makeTransfer(
            id: "trace:1", status: "completed", type: "unstakeRequest", difference: ["amount": "0"]
        )

        await replace(request, with: settled, in: store)

        #expect(await store.getCurrentVersion(accountId: accountId, activity: request) == settled)
    }

    @Test(arguments: [("sender", true), ("anotherSender", false)])
    func `an incoming transfer is matched by its sender`(sender: String, isShown: Bool) async throws {
        let store = try await makeStore()
        let incoming: [String: Any] = [
            "amount": "5000000", "isIncoming": true, "toAddress": "wallet", "normalizedAddress": "wallet",
        ]
        let pending = try makeTransfer(
            id: "hash", status: "pending", difference: incoming.merging(["fromAddress": "sender"]) { _, new in new }
        )
        let settled = try makeTransfer(
            id: "hash:1", status: "completed", difference: incoming.merging(["fromAddress": sender]) { _, new in new }
        )

        await replace(pending, with: settled, in: store)

        #expect(await store.getCurrentVersion(accountId: accountId, activity: pending) == (isShown ? settled : nil))
    }

    @Test
    func `a held activity stands for itself and an unknown one for nothing`() async throws {
        let store = try await makeStore()
        let sent = try makeTransfer(id: "hash::local", status: "pending")
        let held = try makeTransfer(id: "hash::local", status: "pendingTrusted")

        #expect(await store.getCurrentVersion(accountId: accountId, activity: sent) == nil)

        await apply(.init(accountId: accountId, upsert: [held], removeIds: []), to: store)
        #expect(await store.getCurrentVersion(accountId: accountId, activity: sent) == held)
    }

    @Test
    func `an unstake request is not shown as the excess that replaced it`() async throws {
        let store = try await makeStore()
        let request = try makeTransfer(id: "hash::local", status: "pending", type: "unstakeRequest")
        let excess = try makeTransfer(id: "trace:1-excess", status: "completed", type: "excess")

        await replace(request, with: excess, in: store)

        #expect(await store.getCurrentVersion(accountId: accountId, activity: request) == nil)
    }

    @Test
    func `replacements that name each other end the search`() throws {
        let sent = try makeTransfer(id: "first", status: "pending")

        #expect(selectCurrentVersion(of: sent, in: [:], replacedIds: ["first": "second", "second": "first"]) == nil)
    }

    @Test
    func `an NFT of a shared message is matched by its address`() throws {
        let sent = try makeTransfer(id: "hash:0:local", status: "pending", nft: "first")
        let own = try makeTransfer(id: "trace:1", status: "completed", nft: "first")
        let other = try makeTransfer(id: "trace:2", status: "completed", nft: "second")
        let unnamed = try makeTransfer(id: "trace:3", status: "completed")

        #expect(select(sent, among: [own, other, unnamed]) == own)
        #expect(select(sent, among: [other, unnamed]) == nil)
    }

    @Test(arguments: ["pending", "confirmed"], ["hash::local", "trace:0-pending"])
    func `a transfer without a named replacement waits for the only final row`(status: String, id: String) throws {
        let sent = try makeTransfer(id: id, status: "pending")
        let early = try makeTransfer(id: "trace:1", status: status)
        let settled = try makeTransfer(id: "trace:2", status: "completed")
        let equal = try makeTransfer(id: "trace:3", status: "completed")

        #expect(select(sent, among: [early]) == nil)
        #expect(select(sent, among: [early, settled]) == settled)
        #expect(select(sent, among: [settled, equal]) == nil)
    }

    @Test
    func `rows that share only the address of the wallet are different transfers`() throws {
        let kept = try makeTransfer(id: "trace:0-pending", status: "pending", difference: ["normalizedAddress": "from"])
        let other = try makeTransfer(
            id: "trace:1", status: "completed", difference: ["toAddress": "other", "normalizedAddress": "from"]
        )

        #expect(select(kept, among: [other]) == nil)
    }

    @Test(arguments: [("cipher", true), ("another", false)])
    func `an encrypted comment is matched by its ciphertext`(ciphertext: String, isShown: Bool) throws {
        let sent = try makeTransfer(id: "hash::local", status: "pending", difference: ["encryptedComment": "cipher"])
        let row = try makeTransfer(
            id: "trace:1", status: "completed", difference: ["comment": "", "encryptedComment": ciphertext]
        )

        #expect(select(sent, among: [row]) == (isShown ? row : nil))
    }

    @Test
    func `a stake without a named replacement is found beside its excess`() throws {
        let sent = try makeTransfer(id: "hash::local", status: "pending", type: "stake")
        let settled = try makeTransfer(
            id: "trace:1", status: "completed", type: "stake", difference: ["amount": "-4000000"]
        )
        let excess = try makeTransfer(id: "trace:2", status: "completed", type: "excess")

        #expect(select(sent, among: [settled, excess]) == settled)
    }

    @Test
    func `a final row that left the store is not taken for an equal one`() throws {
        let kept = try makeTransfer(id: "trace:1", status: "completed")
        let equal = try makeTransfer(id: "trace:2", status: "completed")

        #expect(select(kept, among: [equal]) == nil)
    }

    private func select(_ activity: ApiActivity, among rows: [ApiActivity]) -> ApiActivity? {
        selectCurrentVersion(of: activity, in: rows.dictionaryByKey(\.id), replacedIds: [:])
    }

    private func replace(_ activity: ApiActivity, with row: ApiActivity, in store: _ActivityStore) async {
        await apply(
            .init(accountId: accountId, upsert: [row], removeIds: [activity.id], replacedIds: [activity.id: row.id]),
            to: store
        )
    }

    private func apply(_ patch: ApiActivitiesPatch, to store: _ActivityStore) async {
        await store.applyActivitiesPatch(accountId: accountId, patch: patch, visibleChain: nil)
    }

    private func makeStore() async throws -> _ActivityStore {
        let database = try DatabaseQueue()
        try makeMigrator().migrate(database)
        try await database.write { [accountId] database in
            try MAccount(
                id: accountId, title: "Test", type: .view, byChain: ["ton": AccountChain(address: "test")]
            ).insert(database)
        }
        let store = _ActivityStore(pendingCardMints: PendingCardMints(defaults: cardMintStorage.defaults))
        await store.use(db: database)
        return store
    }

    private func makeTransfer(
        id: String, status: String, type: String? = nil, nft: String? = nil, difference: [String: Any] = [:]
    ) throws -> ApiActivity {
        var payload: [String: Any] = [
            "kind": "transaction", "id": id, "externalMsgHashNorm": "hash", "timestamp": 1000, "amount": "-5000000",
            "fromAddress": "from", "toAddress": "to", "normalizedAddress": "to", "comment": "1001", "fee": "0",
            "tokenId": "ton:native", "isIncoming": false,
            "status": status,
        ]
        payload.merge(difference) { _, new in new }
        payload["type"] = type
        payload["nft"] = nft.map { ["chain": "ton", "interface": "default", "index": 0, "address": $0] }
        return try decode(payload)
    }

    private func makeSwap(id: String, status: String, from: String = "ton:native") throws -> ApiActivity {
        try decode([
            "kind": "swap", "id": id, "timestamp": 1000, "from": from, "fromAmount": "1", "to": "tether-usdt",
            "toAmount": "2", "hashes": [], "transactionIds": [:], "status": status,
        ])
    }

    private func decode(_ payload: [String: Any]) throws -> ApiActivity {
        try JSONDecoder().decode(ApiActivity.self, from: JSONSerialization.data(withJSONObject: payload))
    }
}
