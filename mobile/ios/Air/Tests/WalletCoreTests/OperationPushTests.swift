import Foundation
import Testing
import WalletCore
import WalletCoreTypes

@Suite("Operation pushes")
struct OperationPushTests {
    @Test
    func `only the pushes about an operation name it`() {
        #expect(OperationPush.wake.operationId(in: ["type": "operationWake", "operationId": "op-1"]) == "op-1")
        #expect(OperationPush.action.operationId(in: ["type": "operationAction", "operationId": "op-1"]) == "op-1")

        let others: [[AnyHashable: Any]] = [
            [:],
            ["type": "operationWake"],
            ["type": "operationAction", "operationId": ""],
            ["type": "agentSupportReply", "threadId": "thread-1", "operationId": "op-1"],
            ["action": "nativeTx", "address": "EQwallet", "txId": "tx-1"],
            ["operationId": "op-1"],
        ]
        for userInfo in others {
            #expect(OperationPush.wake.operationId(in: userInfo) == nil)
            #expect(OperationPush.action.operationId(in: userInfo) == nil)
        }
        #expect(OperationPush.action.operationId(in: ["type": "operationWake", "operationId": "op-1"]) == nil)
        #expect(OperationPush.wake.operationId(in: ["type": "operationAction", "operationId": "op-1"]) == nil)
    }

    @Test
    func `an operation needs the user until its wake step is done`() throws {
        #expect(try operation(state: "needsAuthorization", buyStep: "running").needsWakeAction)
        #expect(try operation(state: "running", buyStep: "pending").needsWakeAction)
        #expect(try operation(state: "running", buyStep: "running").needsWakeAction)

        #expect(try !operation(state: "running", buyStep: "done").needsWakeAction)
        for state in ["completed", "failed", "cancelled", "needsAttention"] {
            #expect(try !operation(state: state, buyStep: "running").needsWakeAction)
        }
        #expect(try !operation(state: "needsAuthorization", buyStep: "running", hasWake: false).needsWakeAction)
    }

    @Test
    func `an operation that ended or stopped has the outcome its push tells`() throws {
        #expect(try operation(state: "completed", buyStep: "done").outcome == .completed)
        #expect(try operation(state: "failed", buyStep: "failed").outcome == .stopped)
        #expect(try operation(state: "needsAttention", buyStep: "failed").outcome == .stopped)
        // A warning shows it stopped while the backend still looks for the fill
        let pending = try operation(state: "needsAttention", buyStep: "running", isOutcomePending: true)
        #expect(pending.outcome == nil)
        #expect(!pending.isStopped)
        #expect(try operation(state: "needsAttention", buyStep: "failed").isStopped)
        #expect(try operation(state: "cancelled", buyStep: "failed").outcome == .cancelled)
        #expect(try operation(state: "running", buyStep: "running").outcome == nil)
        #expect(try operation(state: "needsAuthorization", buyStep: "running").outcome == nil)
    }

    @Test
    func `the push asking to finish an operation goes once the user took it on or it no longer needs the user`() throws {
        let waitingForAuthorization = try operation(state: "needsAuthorization", buyStep: "running")
        let arriving = try operation(state: "running", buyStep: "pending")
        let buying = try operation(state: "running", buyStep: "running")
        let settling = try operation(state: "running", buyStep: "done")
        let completed = try operation(state: "completed", buyStep: "done")

        #expect(ApiOperation.isWakeActionResolved(previous: waitingForAuthorization, current: buying))
        #expect(ApiOperation.isWakeActionResolved(previous: buying, current: settling))
        #expect(ApiOperation.isWakeActionResolved(previous: buying, current: completed))
        #expect(ApiOperation.isWakeActionResolved(previous: buying, current: nil))
        #expect(ApiOperation.isWakeActionResolved(previous: nil, current: completed))

        #expect(!ApiOperation.isWakeActionResolved(previous: arriving, current: buying))
        #expect(!ApiOperation.isWakeActionResolved(previous: buying, current: waitingForAuthorization))
        #expect(!ApiOperation.isWakeActionResolved(previous: nil, current: buying))
        #expect(!ApiOperation.isWakeActionResolved(previous: settling, current: completed))
        #expect(!ApiOperation.isWakeActionResolved(previous: completed, current: nil))
        #expect(!ApiOperation.isWakeActionResolved(
            previous: try operation(state: "needsAuthorization", buyStep: "running", hasWake: false),
            current: try operation(state: "completed", buyStep: "done", hasWake: false)
        ))
    }

    @Test
    func `a push asking to finish an operation that ended says how it ended`() throws {
        try withOutcomeStore { store in
            let push: [AnyHashable: Any] = ["type": "operationAction", "operationId": "op-1"]
            #expect(store.actionPushBodyKey(userInfo: push) == nil)

            store.record(.completed, operationId: "op-1")
            #expect(store.actionPushBodyKey(userInfo: push) == "push_operation_completed")
            store.record(.stopped, operationId: "op-1")
            #expect(store.actionPushBodyKey(userInfo: push) == "push_operation_stopped")
            store.record(.cancelled, operationId: "op-1")
            #expect(store.actionPushBodyKey(userInfo: push) == "push_operation_cancelled")

            #expect(store.actionPushBodyKey(userInfo: ["type": "operationAction", "operationId": "op-2"]) == nil)
            #expect(store.actionPushBodyKey(userInfo: ["type": "operationWake", "operationId": "op-1"]) == nil)
            #expect(store.actionPushBodyKey(userInfo: ["action": "nativeTx", "operationId": "op-1"]) == nil)
        }
    }

    @Test
    func `outcomes are forgotten a day after they were first recorded`() throws {
        try withOutcomeStore { store in
            let start = Date(timeIntervalSince1970: 1_800_000_000)
            store.record(.completed, operationId: "old", now: start)
            store.record(.stopped, operationId: "recorded-again", now: start)
            store.record(.stopped, operationId: "recorded-again", now: start + 12 * 60 * 60)
            store.record(.cancelled, operationId: "recent", now: start + 2 * 60 * 60)

            store.record(.completed, operationId: "new", now: start + 24 * 60 * 60)

            #expect(store.outcome(operationId: "old") == nil)
            #expect(store.outcome(operationId: "recorded-again") == nil)
            #expect(store.outcome(operationId: "recent") == .cancelled)
            #expect(store.outcome(operationId: "new") == .completed)
        }
    }

    @Test
    func `only the delivered pushes asking to finish the operations match them`() {
        let delivered: [(identifier: String, userInfo: [AnyHashable: Any])] = [
            ("first", ["type": "operationAction", "operationId": "op-1"]),
            ("other-operation", ["type": "operationAction", "operationId": "op-2"]),
            ("wake", ["type": "operationWake", "operationId": "op-1"]),
            ("activity", ["action": "nativeTx", "address": "EQwallet", "txId": "op-1"]),
            ("second", ["type": "operationAction", "operationId": "op-1"]),
            ("third-operation", ["type": "operationAction", "operationId": "op-3"]),
        ]

        #expect(OperationPush.deliveredActionIdentifiers(delivered, operationIds: ["op-1"]) == ["first", "second"])
        #expect(OperationPush.deliveredActionIdentifiers(delivered, operationIds: ["op-1", "op-3"])
            == ["first", "second", "third-operation"])
        #expect(OperationPush.deliveredActionIdentifiers(delivered, operationIds: ["op-4"]).isEmpty)
    }

    @Test
    @MainActor
    func `a wake the app may not take tells the backend at once and takes no step`() async throws {
        var walletNotReady = Self.signable
        walletNotReady.isWalletReady = false
        var locked = Self.signable
        locked.isAppUnlocked = false
        var lockDue = Self.signable
        lockDue.isAutolockDue = true
        var keychainLocked = Self.signable
        keychainLocked.isProtectedDataAvailable = false

        for conditions in [walletNotReady, locked, lockDue, keychainLocked] {
            let sdk = SdkCalls(wakeResult: try Self.wakeResult(isRunning: true, hasAuthorization: true))
            let result = await sdk.waker.run(operationId: "op-1", conditions: conditions, timeout: .seconds(5))
            #expect(result == nil)
            #expect(sdk.reportedIds == ["op-1"])
            #expect(sdk.wokenIds.isEmpty)
        }
    }

    @Test
    @MainActor
    func `a wake the app may take goes to the SDK, which tells the backend itself`() async throws {
        let sdk = SdkCalls(wakeResult: try Self.wakeResult(isRunning: true, hasAuthorization: false))
        let result = await sdk.waker.run(operationId: "op-1", conditions: Self.signable, timeout: .seconds(5))
        #expect(result?.isRunning == true)
        #expect(result?.hasAuthorization == false)
        #expect(sdk.wokenIds == ["op-1"])
        #expect(sdk.reportedIds.isEmpty)
    }

    @Test
    @MainActor
    func `a wake tells the SDK when its window ends, as its timeout cannot stop the call`() async throws {
        let sdk = SdkCalls(wakeResult: try Self.wakeResult(isRunning: true, hasAuthorization: true))
        let start = Date()
        _ = await sdk.waker.run(operationId: "op-1", conditions: Self.signable, timeout: .seconds(25))
        let deadline = try #require(sdk.deadlines.first)
        #expect(abs(deadline.timeIntervalSince(start) - 25) < 5)
    }

    @Test
    @MainActor
    func `the SDK holds a woken app no longer than the bound`() async {
        var locked = Self.signable
        locked.isAppUnlocked = false
        let hanging = OperationWaker(
            wake: { _, _ in
                try await Task.sleep(for: .seconds(600))
                return try Self.wakeResult(isRunning: true, hasAuthorization: true)
            },
            reportUnable: { _ in try? await Task.sleep(for: .seconds(600)) }
        )
        let clock = ContinuousClock()

        for conditions in [locked, Self.signable] {
            let start = clock.now
            let result = await hanging.run(operationId: "op-1", conditions: conditions, timeout: .milliseconds(200))
            #expect(result == nil)
            // Loose, as the timeout runs on the main actor, which a UI test running beside this one can hold
            #expect(clock.now - start < .seconds(120))
        }
    }

    private static let signable = OperationWakeConditions(
        isWalletReady: true, isAppUnlocked: true, isAutolockDue: false, isProtectedDataAvailable: true
    )

    /// As the SDK answers `operationsWake`
    private static func wakeResult(isRunning: Bool, hasAuthorization: Bool) throws -> ApiOperationWakeResult {
        let json = #"{"isRunning":\#(isRunning),"hasAuthorization":\#(hasAuthorization)}"#
        return try JSONDecoder().decode(ApiOperationWakeResult.self, from: Data(json.utf8))
    }

    /// An operation the backend follows, as the SDK sends it, with the step its wake is for
    private func operation(
        state: String, buyStep: String, hasWake: Bool = true, isOutcomePending: Bool = false
    ) throws -> ApiOperation {
        var json: [String: Any] = [
            "id": "op-1", "kind": "addonOperation", "accountId": "0-mainnet", "state": state,
            "steps": [
                ["id": "deposit", "state": "done"],
                ["id": "arrival", "state": "done"],
                ["id": "buy", "state": buyStep],
                ["id": "settlement", "state": "pending"],
            ],
            "createdAt": 1, "updatedAt": 2,
        ]
        if hasWake {
            json["wake"] = ["step": "buy"]
        }
        if isOutcomePending {
            json["isOutcomePending"] = true
        }
        return try JSONDecoder().decode(ApiOperation.self, from: JSONSerialization.data(withJSONObject: json))
    }

    private func withOutcomeStore(_ body: (OperationOutcomeStore) throws -> Void) throws {
        let suite = "OperationPushTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        try body(OperationOutcomeStore(defaults: defaults))
    }
}

/// The SDK's calls about a woken operation, as the app made them
@MainActor
private final class SdkCalls {
    private struct SdkUnavailable: Error {}

    private(set) var wokenIds: [String] = []
    private(set) var deadlines: [Date] = []
    private(set) var reportedIds: [String] = []
    private let wakeResult: ApiOperationWakeResult?

    init(wakeResult: ApiOperationWakeResult?) {
        self.wakeResult = wakeResult
    }

    var waker: OperationWaker {
        OperationWaker(
            wake: { [self] operationId, deadline in
                wokenIds.append(operationId)
                deadlines.append(deadline)
                guard let wakeResult else { throw SdkUnavailable() }
                return wakeResult
            },
            reportUnable: { [self] operationId in
                reportedIds.append(operationId)
            }
        )
    }
}
