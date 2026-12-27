import Foundation
import WalletContext

private let log = Log("OperationWake")

/// What the app knows of itself when a push wakes it for an operation
public struct OperationWakeConditions: Sendable {
    public var isWalletReady: Bool
    public var isAppUnlocked: Bool
    public var isAutolockDue: Bool
    /// The keychain, which holds the secrets, can be read
    public var isProtectedDataAvailable: Bool

    public init(isWalletReady: Bool, isAppUnlocked: Bool, isAutolockDue: Bool, isProtectedDataAvailable: Bool) {
        self.isWalletReady = isWalletReady
        self.isAppUnlocked = isAppUnlocked
        self.isAutolockDue = isAutolockDue
        self.isProtectedDataAvailable = isProtectedDataAvailable
    }

    /// Why the operation must not sign now. It signs only in an app that is ready and unlocked, whose lock is not due,
    /// and that can read the keychain.
    var skipReason: String? {
        if !isWalletReady { return "the wallet is not ready" }
        if !isAppUnlocked { return "the app is locked" }
        if isAutolockDue { return "the app lock is due" }
        if !isProtectedDataAvailable { return "protected data is unavailable" }
        return nil
    }
}

/// The SDK's side of the push that wakes the app for an operation
@MainActor public struct OperationWaker {
    /// Takes the operation's id and the end of the wake's window, past which the SDK starts no step
    private let wake: @MainActor @Sendable (String, Date) async throws -> ApiOperationWakeResult
    private let reportUnable: @MainActor @Sendable (String) async -> Void

    public init(
        wake: @escaping @MainActor @Sendable (String, Date) async throws -> ApiOperationWakeResult,
        reportUnable: @escaping @MainActor @Sendable (String) async -> Void
    ) {
        self.wake = wake
        self.reportUnable = reportUnable
    }

    public static var live: OperationWaker {
        OperationWaker(
            wake: { try await Api.operationsWake(id: $0, deadline: $1) },
            reportUnable: { operationId in
                do {
                    try await Api.operationsWakeReport(id: operationId, event: .unable)
                } catch {
                    log.error("operationsWakeReport: \(error, .public)")
                }
            }
        )
    }

    /// Has the SDK take the operation's ready step. An app that may not sign tells the backend instead, which then asks
    /// the user at once rather than at its deadline. Waits for the SDK at most `timeout`, after which the call goes on
    /// unawaited; the SDK is told the same bound, so it starts no step after it. Nil when the app took no step, or the
    /// SDK did not answer in time.
    public func run(
        operationId: String,
        conditions: OperationWakeConditions,
        timeout: Duration
    ) async -> ApiOperationWakeResult? {
        if let skipReason = conditions.skipReason {
            log.info("wake skipped: \(skipReason, .public)")
            let report = Task { await reportUnable(operationId) }
            _ = await report.value(timeout: timeout)
            return nil
        }
        let components = timeout.components
        let deadline = Date().addingTimeInterval(Double(components.seconds) + Double(components.attoseconds) / 1e18)
        let call = Task { () -> ApiOperationWakeResult? in
            do {
                return try await wake(operationId, deadline)
            } catch {
                log.error("operationsWake: \(error, .public)")
                return nil
            }
        }
        return await call.value(timeout: timeout) ?? nil
    }
}
