import Dependencies
import Foundation
import GRDB
import Perception
import WalletContext
import WalletCoreTypes

private let log = Log("BalancesStore")

var BalancesStore: _BalancesStore { _BalancesStore.shared }

public final class AccountBalances: Sendable {
    @Perceptible
    public final class State: Sendable {
        private let _byChain: UnfairLock<[ApiChain: [String: BigInt]]> = .init(initialState: [:])

        nonisolated init() {}

        public var byChain: [ApiChain: [String: BigInt]] {
            access(keyPath: \._byChain)
            return _byChain.withLock { $0 }
        }

        @MainActor fileprivate func replace(chain: ApiChain, balances: [String: BigInt]) {
            withMutation(keyPath: \._byChain) {
                _byChain.withLock { $0[chain] = balances }
            }
        }

        @MainActor fileprivate func replaceAll(byChain: [ApiChain: [String: BigInt]]) {
            withMutation(keyPath: \._byChain) {
                _byChain.withLock { $0 = byChain }
            }
        }
    }

    public let accountId: String
    public let state = State()

    init(accountId: String) {
        self.accountId = accountId
    }

    public var byChain: [ApiChain: [String: BigInt]] {
        state.byChain
    }

    public var balances: [String: BigInt] {
        Self.flatten(byChain: state.byChain)
    }

    @MainActor func replace(chain: ApiChain, balances: [String: BigInt]) {
        state.replace(chain: chain, balances: balances)
    }

    @MainActor func replaceAll(byChain: [ApiChain: [String: BigInt]]) {
        state.replaceAll(byChain: byChain)
    }

    private static func flatten(byChain: [ApiChain: [String: BigInt]]) -> [String: BigInt] {
        var result: [String: BigInt] = [:]
        for chainBalances in byChain.values {
            for (tokenId, value) in chainBalances {
                result[tokenId] = value
            }
        }
        return result
    }
}

public actor _BalancesStore: WalletCoreData.EventsObserver {
    static let shared = _BalancesStore()

    nonisolated private let byAccountId: ByAccountIdStore<AccountBalances> = .init(initialValue: { AccountBalances(accountId: $0) })
    private var db: (any DatabaseWriter)?

    public func use(db: any DatabaseWriter) async {
        self.db = db
        let balancesByAccountId = loadFromDb(db)
        await MainActor.run {
            for (accountId, byChain) in balancesByAccountId {
                byAccountId.for(accountId: accountId).replaceAll(byChain: byChain)
            }
            WalletCoreData.addImmediately(eventObserver: self)
        }
    }

    public func clean() {
        byAccountId.removeAll()
    }

    public nonisolated func `for`(accountId: String) -> AccountBalances {
        byAccountId.for(accountId: accountId)
    }

    public nonisolated func getAccountBalances(accountId: String) -> [String: BigInt] {
        self.for(accountId: accountId).balances
    }

    @MainActor public func walletCore(event: WalletCoreData.Event) {
        switch event {
        case .updateBalances(let update):
            byAccountId.for(accountId: update.accountId).replace(chain: update.chain, balances: update.balances)
            Task { await persist(update) }
        case .accountDeleted(let accountId):
            byAccountId.existing(accountId: accountId)?.replaceAll(byChain: [:])
            byAccountId.remove(accountId: accountId)
        case .accountsReset:
            byAccountId.removeAll()
        default:
            break
        }
    }

    private func persist(_ update: ApiUpdate.UpdateBalances) {
        let accountId = update.accountId
        do {
            guard let db else {
                assertionFailure("database not ready")
                return
            }
            let row = MAccountBalances(
                accountId: accountId,
                chain: update.chain,
                balances: update.balances,
                updatedAt: .now
            )
            try db.write { db in
                try row.upsert(db)
            }
        } catch {
            log.error("persist failed accountId=\(accountId, .public) chain=\(update.chain.rawValue, .public) error=\(error, .public)")
        }

        WalletCoreData.notify(event: .rawBalancesChanged(accountId: accountId))
    }

    private func loadFromDb(_ db: any DatabaseWriter) -> [String: [ApiChain: [String: BigInt]]] {
        do {
            let rows = try db.read { db in
                try MAccountBalances.fetchAll(db)
            }
            var balancesByAccountId: [String: [ApiChain: [String: BigInt]]] = [:]
            for row in rows {
                balancesByAccountId[row.accountId, default: [:]][row.chain] = row.balances
            }
            return balancesByAccountId
        } catch {
            log.error("balances initial load: \(error, .public)")
            return [:]
        }
    }

}

extension _BalancesStore: DependencyKey {
    public static let liveValue: _BalancesStore = .shared
}

public extension DependencyValues {
    var balancesStore: _BalancesStore {
        get { self[_BalancesStore.self] }
        set { self[_BalancesStore.self] = newValue }
    }
}
