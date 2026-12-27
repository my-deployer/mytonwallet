import Foundation
import WalletContext

private let OUTCOMES_KEY = "operationOutcomes"
private let OUTCOME_RETENTION: TimeInterval = 24 * 60 * 60

/// The pushes the backend sends to the app that started a long operation when a step the app signs stalls. Each names
/// its operation in `operationId`.
public enum OperationPush: String, Sendable {
    /// Without an alert: wakes the app, so the operation takes the step with the authorization the app holds
    case wake = "operationWake"
    /// Asks the user to open the app and finish the operation
    case action = "operationAction"

    /// The operation a push of this kind names; nil for any other push
    public func operationId(in userInfo: [AnyHashable: Any]) -> String? {
        guard userInfo["type"] as? String == rawValue else { return nil }
        return (userInfo["operationId"] as? String)?.nilIfEmpty
    }

    /// The identifiers of the delivered notifications that ask to finish any of the operations
    public static func deliveredActionIdentifiers(
        _ delivered: [(identifier: String, userInfo: [AnyHashable: Any])],
        operationIds: Set<String>
    ) -> [String] {
        delivered.compactMap { notification in
            guard let operationId = action.operationId(in: notification.userInfo),
                  operationIds.contains(operationId) else { return nil }
            return notification.identifier
        }
    }
}

/// How an operation the backend may push about ended
public enum OperationOutcome: String, Codable, Sendable {
    case completed
    /// Stopped short of the end; the app shows why
    case stopped
    case cancelled

    /// What a push asking to finish the operation says instead, once the operation ended this way
    public var actionPushBodyKey: String {
        switch self {
        case .completed: "push_operation_completed"
        case .stopped: "push_operation_stopped"
        case .cancelled: "push_operation_cancelled"
        }
    }
}

/// How the operations the backend may push about ended, by operation ID, kept in the App Group for a day. The
/// Notification Service Extension reads it, so a push asking to finish an operation that already ended tells how it
/// ended.
public struct OperationOutcomeStore {
    private struct Entry: Codable {
        var outcome: OperationOutcome
        var recordedAt: Date
    }

    private let defaults: UserDefaults?

    public init(defaults: UserDefaults? = .appGroup) {
        self.defaults = defaults
    }

    public func outcome(operationId: String) -> OperationOutcome? {
        read()[operationId]?.outcome
    }

    /// The body key a push asking to finish an operation shows in place of its own, once the operation ended
    public func actionPushBodyKey(userInfo: [AnyHashable: Any]) -> String? {
        OperationPush.action.operationId(in: userInfo).flatMap(outcome(operationId:))?.actionPushBodyKey
    }

    /// Forgets the outcomes recorded more than a day ago. An outcome recorded again keeps its time.
    public func record(_ outcome: OperationOutcome, operationId: String, now: Date = Date()) {
        var entries = read().filter { now.timeIntervalSince($0.value.recordedAt) < OUTCOME_RETENTION }
        if entries[operationId]?.outcome != outcome {
            entries[operationId] = Entry(outcome: outcome, recordedAt: now)
        }
        guard let data = try? JSONEncoder().encode(entries) else { return }
        defaults?.set(data, forKey: OUTCOMES_KEY)
    }

    private func read() -> [String: Entry] {
        guard let data = defaults?.data(forKey: OUTCOMES_KEY) else { return [:] }
        return (try? JSONDecoder().decode([String: Entry].self, from: data)) ?? [:]
    }
}
