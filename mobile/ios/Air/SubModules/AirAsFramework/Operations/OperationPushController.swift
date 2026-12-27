import SwiftNavigation
import UIKit
@preconcurrency import UserNotifications
import WalletContext
import WalletCore

private let log = Log("OperationPushController")

private let BACKGROUND_TASK_NAME = "OperationWake"
/// As long as the backend waits after the SDK reports `awake`, before it asks the user to open the app. The system ends
/// an app that keeps a push without an alert for more than 30 seconds.
private let WAKE_PERIOD: Duration = .seconds(25)
private let STEP_CHECK_INTERVAL: Duration = .milliseconds(500)

/// Handles the pushes the backend sends when a step the app signs of an operation it started stalls: the one that wakes
/// the app lets the operation take the step by itself, and the one that asks the user to finish the operation opens it.
/// Once an operation no longer waits for the user, its notifications go, and the Notification Service Extension learns
/// how it ended.
@MainActor final class OperationPushController {
    static let shared = OperationPushController()

    private let outcomes = OperationOutcomeStore()
    private let waker = OperationWaker.live
    private var observation: ObserveToken?
    /// Each operation with a wake, as last seen
    private var operations: [String: ApiOperation] = [:]
    private var wakingIds: Set<String> = []
    /// The background time the wakes under way share, until iOS expires it
    private var backgroundWindow: BackgroundWindow?

    private init() {}

    func start() {
        guard observation == nil else { return }
        observation = observe { [weak self] in
            let operations = OperationsStore.shared.operations
            guard let self else { return }
            update(operations)
        }
    }

    /// Lets the operation take its step while the app is in the background, and keeps the app running until the step is
    /// done or the backend stops waiting for it. An app that may not sign tells the backend so, which then asks the user
    /// to open the app at once.
    func wake(operationId: String, isWalletReady: Bool, isAppUnlocked: Bool) async -> UIBackgroundFetchResult {
        guard wakingIds.insert(operationId).inserted else { return .noData }
        let window = joinBackgroundWindow()
        defer {
            wakingIds.remove(operationId)
            leave(window)
        }
        let deadline = ContinuousClock.now + WAKE_PERIOD
        let conditions = OperationWakeConditions(
            isWalletReady: isWalletReady,
            isAppUnlocked: isAppUnlocked,
            isAutolockDue: AutolockStore.shared.isAutolockDue,
            isProtectedDataAvailable: UIApplication.shared.isProtectedDataAvailable
        )
        guard let result = await waker.run(operationId: operationId, conditions: conditions, timeout: deadline - .now) else {
            return .noData
        }
        log.info("operationsWake: isRunning=\(result.isRunning) hasAuthorization=\(result.hasAuthorization)")
        guard result.isRunning else { return .noData }
        return await waitUntilStepIsLeft(operationId: operationId, deadline: deadline, window: window) ? .newData : .noData
    }

    /// Whether a push asking to finish the operation shows while the app is in the foreground. One the app does not know
    /// shows: a missing call to finish is worse than an extra one.
    func shouldPresentActionPush(operationId: String) -> Bool {
        OperationsStore.shared.operation(id: operationId)?.needsWakeAction != false
    }

    /// Opens the operation a push asking to finish it names, as its toast does, in the operation's wallet
    func open(operationId: String) async throws {
        guard let operation = await findOperation(id: operationId) else { return }
        if operation.accountId != AccountStore.accountId {
            try await AccountStore.activateAccount(accountId: operation.accountId)
        }
        AppActions.showOperation(id: operationId)
    }

    private func update(_ operationsByAccount: [String: [ApiOperation]]) {
        let previous = operations
        operations = Dictionary(
            operationsByAccount.values.flatMap { $0 }.filter { $0.wake != nil }.map { ($0.id, $0) },
            uniquingKeysWith: { first, _ in first }
        )
        for (id, operation) in operations {
            if let outcome = operation.outcome, outcome != previous[id]?.outcome {
                outcomes.record(outcome, operationId: id)
            }
        }
        // A removed or reset wallet takes its operations along, so nothing is left for their pushes to open
        let removedIds = previous.values.filter { operationsByAccount[$0.accountId] == nil }.map(\.id)
        let resolvedIds = Set(previous.keys).union(operations.keys).filter { id in
            ApiOperation.isWakeActionResolved(previous: previous[id], current: operations[id])
        }.union(removedIds)
        if !resolvedIds.isEmpty {
            removeDeliveredActionPushes(operationIds: resolvedIds)
        }
    }

    private func removeDeliveredActionPushes(operationIds: Set<String>) {
        Task {
            let center = UNUserNotificationCenter.current()
            let delivered = await center.deliveredNotifications()
            let identifiers = OperationPush.deliveredActionIdentifiers(
                delivered.map { (identifier: $0.request.identifier, userInfo: $0.request.content.userInfo) },
                operationIds: operationIds
            )
            guard !identifiers.isEmpty else { return }
            center.removeDeliveredNotifications(withIdentifiers: identifiers)
        }
    }

    /// True once the operation no longer goes toward the step its wake names: the step is done, the operation ended, or
    /// it waits for an authorization. An operation the store has not read yet comes with the SDK's next update. False
    /// once the wake's own deadline passed, or iOS expired the background time it shares.
    private func waitUntilStepIsLeft(
        operationId: String, deadline: ContinuousClock.Instant, window: BackgroundWindow
    ) async -> Bool {
        while !window.hasExpired, ContinuousClock.now < deadline {
            if let operation = OperationsStore.shared.operation(id: operationId),
               !operation.needsWakeAction || operation.state == .needsAuthorization {
                return true
            }
            try? await Task.sleep(for: STEP_CHECK_INTERVAL)
        }
        return false
    }

    /// Reads the operations of the wallets that have not read them yet, the current one first, until one has it. One the
    /// wallets read before may have been made after that read, so a wallet that still lacks it reads them again.
    private func findOperation(id: String) async -> ApiOperation? {
        let store = OperationsStore.shared
        if let operation = store.operation(id: id) { return operation }
        let accountIds = [AccountStore.accountId].compactMap({ $0 }) + Array(AccountStore.orderedAccountIds)
        for accountId in accountIds {
            await store.load(accountId: accountId).value
            if let operation = store.operation(id: id) { return operation }
        }
        for accountId in accountIds {
            await store.refresh(accountId: accountId).value
            if let operation = store.operation(id: id) { return operation }
        }
        return nil
    }

    /// Joins the background time the wakes under way share. The first wake begins it, and so does the first one after iOS
    /// expired it, since the wakes of an expired window have lost their time and a later one has not.
    private func joinBackgroundWindow() -> BackgroundWindow {
        if let window = backgroundWindow, !window.hasExpired {
            window.wakeCount += 1
            return window
        }
        let window = BackgroundWindow()
        window.task = UIApplication.shared.beginBackgroundTask(withName: BACKGROUND_TASK_NAME) { [weak self, weak window] in
            log.info("wake: background time expired")
            guard let window else { return }
            window.hasExpired = true
            self?.end(window)
        }
        backgroundWindow = window
        return window
    }

    /// Ends the shared background time once the last wake in it is over
    private func leave(_ window: BackgroundWindow) {
        window.wakeCount -= 1
        if window.wakeCount == 0 { end(window) }
    }

    private func end(_ window: BackgroundWindow) {
        if window.task != .invalid {
            UIApplication.shared.endBackgroundTask(window.task)
            window.task = .invalid
        }
        if backgroundWindow === window { backgroundWindow = nil }
    }
}

/// One background task that the wakes under way share, as iOS grants it: when iOS expires it, every wake in it has lost
/// its time
@MainActor private final class BackgroundWindow {
    var task: UIBackgroundTaskIdentifier = .invalid
    var wakeCount = 1
    var hasExpired = false
}
