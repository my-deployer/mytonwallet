import Foundation
import Perception
import UIKit
import WalletContext

private let log = Log("OperationsStore")

private let RECENT_COMPLETION: Duration = .seconds(3)

/// The SDK's recorded multi-step operations of each loaded account. While the app is active, an operation that can
/// run on its own continues, such as one waiting for a deposit to arrive; one that has to sign waits for the user.
@Perceptible @MainActor public final class OperationsStore: WalletCoreData.EventsObserver {
    public static let shared = OperationsStore()
    public private(set) var operations: [String: [ApiOperation]] = [:]
    /// Operations seen completing while the app ran, for a moment after, so what shows them can say they are done
    public private(set) var recentlyCompletedIds: Set<String> = []
    @PerceptionIgnored private var loads: [String: Task<Void, Never>] = [:]
    @PerceptionIgnored private var refreshes: [String: Task<Void, Never>] = [:]
    @PerceptionIgnored private var dismissingIds: Set<String> = []
    /// Count the resets of every account and the removals of each, so a read that either one overtook applies nothing,
    /// though its answer may come after the task was cancelled
    @PerceptionIgnored private var resets = 0
    @PerceptionIgnored private var removals: [String: Int] = [:]
    @PerceptionIgnored private var activation: NSObjectProtocol?

    init() {
        WalletCoreData.addImmediately(eventObserver: self)
        activation = NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.continueUnattended() }
        }
    }

    public func operation(id: String) -> ApiOperation? {
        operations.values.lazy.flatMap { $0 }.first { $0.id == id }
    }

    /// The Futures order a perps row of the wallet feed paid for, by the transfer that left the wallet for it
    public func perpsOrder(for activity: ApiFuturesActivity, accountId: String) -> ApiOperation.PerpsOrder? {
        let hashes = Set(activity.hashes + [activity.deposit?.txHash].compactMap { $0 })
        guard !hashes.isEmpty else { return nil }
        return operations[accountId]?.first { operation in operation.depositHash.map { hashes.contains($0) } ?? false }?.order
    }

    /// What the activity of a transfer that started a long operation shows in place of its own status, as a swap does:
    /// a clock while the operation runs, or the backend still decides how it ends, and a cross once it stopped before its
    /// deposit went through. Nil for any other
    /// activity, once the operation completed or was cleared, and for a deposit that went through before a later step
    /// stopped.
    public func activityStatus(_ activity: ApiActivity, accountId: String) -> ActivityAccessoryStatus? {
        guard case .transaction(let transaction) = activity, !transaction.isIncoming,
              let list = operations[accountId], !list.isEmpty else { return nil }
        // A sent activity carries the hash it had while local as its message hash
        let hashes = Set([activity.parsedTxId.hash, activity.externalMsgHashNorm].compactMap { $0 })
        guard let operation = list.first(where: { operation in
            operation.depositHash.map { hashes.contains($0) } ?? false
        }) else { return nil }
        switch operation.state {
        case .running, .waiting, .needsAuthorization, .unknown: return .pendingTrusted
        // The backend may still decide how one that stopped ends, which reads as under way
        case .needsAttention, .failed:
            return !operation.isStopped ? .pendingTrusted : operation.stepState("deposit") == "done" ? nil : .failed
        case .completed, .cancelled: return nil
        }
    }

    /// Reads the account's operations once, then follows `updateOperations`. The task ends once the read did.
    @discardableResult public func load(accountId: String) -> Task<Void, Never> {
        if let load = loads[accountId] { return load }
        let mark = readMark(accountId: accountId)
        let load = Task { [weak self] in
            do {
                let list = try await Api.operationsGetAll(accountId: accountId)
                guard let self, readMark(accountId: accountId) == mark else { return }
                replace(accountId: accountId, with: list)
                continueUnattended()
            } catch {
                log.error("operationsGetAll: \(error, .public)")
                guard let self, readMark(accountId: accountId) == mark else { return }
                loads[accountId] = nil
            }
        }
        loads[accountId] = load
        return load
    }

    /// Reads the account's operations again and replaces them, as when a push names one missing from them. A read of the
    /// account under way is shared, so a burst of taps makes one request. `load` keeps reading once.
    @discardableResult public func refresh(accountId: String) -> Task<Void, Never> {
        if let refresh = refreshes[accountId] { return refresh }
        let mark = readMark(accountId: accountId)
        let refresh = Task { [weak self] in
            var list: [ApiOperation]?
            do {
                list = try await Api.operationsGetAll(accountId: accountId)
            } catch {
                log.error("operationsGetAll: \(error, .public)")
            }
            guard let self, readMark(accountId: accountId) == mark else { return }
            refreshes[accountId] = nil
            if let list { replace(accountId: accountId, with: list) }
        }
        refreshes[accountId] = refresh
        return refresh
    }

    private func readMark(accountId: String) -> (resets: Int, removals: Int) {
        (resets, removals[accountId] ?? 0)
    }

    /// Continues from the step that stopped; a step that signs needs `enclaveToken`
    public func resume(_ operation: ApiOperation, enclaveToken: EnclaveToken?) async throws {
        apply(try await Api.operationsResume(id: operation.id, enclaveToken: enclaveToken))
    }

    /// Stops an unfinished operation, or forgets a finished one. A cancelled one, or one being dismissed, is left as it is,
    /// as the SDK forgets an order it is asked to dismiss again.
    public func dismiss(_ operation: ApiOperation) async throws {
        guard operation.state != .cancelled, dismissingIds.insert(operation.id).inserted else { return }
        defer { dismissingIds.remove(operation.id) }
        try await Api.operationsDismiss(id: operation.id)
        // The SDK's update may come before or after this reply, or not at all for an operation it no longer records. It
        // keeps an unfinished Futures order as cancelled, which Activity lists, and leaves out any other.
        guard let index = operations[operation.accountId]?.firstIndex(where: { $0.id == operation.id }) else { return }
        if operation.order != nil, !operation.isFinished {
            operations[operation.accountId]?[index].state = .cancelled
        } else {
            operations[operation.accountId]?.remove(at: index)
        }
    }

    /// The SDK leaves an operation it is already running as it is, so asking again is harmless
    private func continueUnattended() {
        for operation in operations.values.flatMap({ $0 }) where operation.canContinueUnattended {
            Task {
                do {
                    _ = try await Api.operationsResume(id: operation.id, enclaveToken: nil)
                } catch {
                    log.error("operationsResume: \(error, .public)")
                }
            }
        }
    }

    private func apply(_ operation: ApiOperation) {
        var list = operations[operation.accountId] ?? []
        if let index = list.firstIndex(where: { $0.id == operation.id }) {
            list[index] = operation
        } else {
            list.insert(operation, at: 0)
        }
        replace(accountId: operation.accountId, with: list)
    }

    private func replace(accountId: String, with list: [ApiOperation]) {
        let previous = operations[accountId] ?? []
        let completedIds = list.filter { operation in
            operation.state == .completed && previous.contains { $0.id == operation.id && !$0.isFinished }
        }.map(\.id)
        operations[accountId] = list
        guard !completedIds.isEmpty else { return }
        recentlyCompletedIds.formUnion(completedIds)
        Task { [weak self] in
            try? await Task.sleep(for: RECENT_COMPLETION)
            self?.recentlyCompletedIds.subtract(completedIds)
        }
    }

    public func walletCore(event: WalletCoreData.Event) {
        switch event {
        case .updateOperations(let update):
            replace(accountId: update.accountId, with: update.operations)
        case .accountDeleted(let accountId):
            removals[accountId, default: 0] += 1
            loads.removeValue(forKey: accountId)?.cancel()
            refreshes.removeValue(forKey: accountId)?.cancel()
            operations[accountId] = nil
        case .accountsReset:
            resets += 1
            for task in Array(loads.values) + Array(refreshes.values) { task.cancel() }
            loads = [:]
            refreshes = [:]
            operations = [:]
        default:
            break
        }
    }
}
