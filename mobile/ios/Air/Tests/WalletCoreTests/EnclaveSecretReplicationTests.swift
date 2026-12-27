import CryptoKit
import Foundation
import Testing
import WalletContext
@testable import NativeEnclave
@testable import WalletCore

@Suite("Enclave Secret Replication")
struct EnclaveSecretReplicationTests {
    @Test
    func `a usage-counted grant that lapses while the SDK adds accounts still leaves each one its secret`() async throws {
        let clock = TestClock()
        let sessions = clock.sessions()
        let grant = try await sessions.createSession(
            authType: .passcode,
            isLong: false,
            shortSessionLifetimeMs: AuthSessionKind.oneShot.shortSessionLifetimeMs,
            masterKey: Self.masterKey
        )

        let recorder = try await addAccounts(
            sessions: sessions,
            token: grant.token,
            whileAdding: { clock.advance(by: AuthSessionKind.oneShot.shortSessionLifetimeMs + 1) }
        )

        #expect(recorder.storedIds == ["primary", "derived"])
        #expect(recorder.rolledBackIds.isEmpty)
    }

    @Test
    func `a remembered grant that lapses while the SDK adds accounts still leaves each one its secret`() async throws {
        let clock = TestClock()
        let sessions = clock.sessions()
        let remembered = try await sessions.createSession(authType: .passcode, isLong: true, masterKey: Self.masterKey)
        clock.advance(by: SessionManager.longSessionDurationMs - 2_000)

        let recorder = try await addAccounts(
            sessions: sessions,
            token: remembered.token,
            whileAdding: { clock.advance(by: 5_000) }
        )

        #expect(recorder.storedIds == ["primary", "derived"])
        #expect(recorder.rolledBackIds.isEmpty)
    }

    @Test
    func `a grant that lapsed before the import adds no account`() async throws {
        let clock = TestClock()
        let sessions = clock.sessions()
        let grant = try await sessions.createSession(
            authType: .passcode,
            isLong: false,
            shortSessionLifetimeMs: AuthSessionKind.oneShot.shortSessionLifetimeMs,
            masterKey: Self.masterKey
        )
        clock.advance(by: AuthSessionKind.oneShot.shortSessionLifetimeMs)
        let recorder = Recorder()

        let error = await #expect(throws: EnclaveError.self) {
            try await addAccounts(sessions: sessions, token: grant.token, recorder: recorder)
        }
        guard case .sessionExpired = error else {
            Issue.record("expected sessionExpired, got \(String(describing: error))")
            return
        }
        #expect(recorder.addedIds.isEmpty)
    }

    @Test
    func `a secret that fails to store takes the added accounts back out`() async throws {
        let sessions = SessionManager()
        let grant = try await sessions.createSession(authType: .passcode, isLong: false, masterKey: Self.masterKey)
        let recorder = Recorder()

        await #expect(throws: EnclaveError.self) {
            try await addAccounts(sessions: sessions, token: grant.token, recorder: recorder, storeFails: true)
        }

        #expect(recorder.rolledBackIds == ["primary", "derived"])
        #expect(recorder.storedIds.isEmpty)
        #expect(try await sessions.validateSessionAndGetMasterKey(token: grant.token, invalidateShortSession: true) == Self.masterKey)
    }

    @Test
    func `a rollback the SDK did not confirm spends the grant so a retry cannot add a second set`() async throws {
        let sessions = SessionManager()
        let grant = try await sessions.createSession(authType: .passcode, isLong: false, masterKey: Self.masterKey)

        await #expect(throws: EnclaveError.self) {
            try await addAccounts(sessions: sessions, token: grant.token, storeFails: true, sdkKeepsAccounts: true)
        }

        await #expect(throws: EnclaveError.self) {
            try await sessions.validateSessionAndGetMasterKey(token: grant.token, invalidateShortSession: false)
        }
    }

    @Test
    func `a failed SDK call leaves the grant for a retry`() async throws {
        let sessions = SessionManager()
        let grant = try await sessions.createSession(authType: .passcode, isLong: false, masterKey: Self.masterKey)

        await #expect(throws: CancellationError.self) {
            try await addAccounts(sessions: sessions, token: grant.token, whileAdding: { throw CancellationError() })
        }
        let recorder = try await addAccounts(sessions: sessions, token: grant.token)

        #expect(recorder.storedIds == ["primary", "derived"])
        await #expect(throws: EnclaveError.self) {
            try await sessions.validateSessionAndGetMasterKey(token: grant.token, invalidateShortSession: false)
        }
    }

    private static let masterKey = SymmetricKey(data: Data(repeating: 7, count: 32))

    // Wired as the production store is: sealing reads the grant, storing the sealed secret does not.
    @discardableResult
    private func addAccounts(
        sessions: SessionManager,
        token: EnclaveToken,
        recorder: Recorder = Recorder(),
        storeFails: Bool = false,
        sdkKeepsAccounts: Bool = false,
        whileAdding: () throws -> Void = {}
    ) async throws -> Recorder {
        try await EnclaveSecretReplication.addAccounts(
            seal: { try await sessions.reserveUsage(token: token).masterKey },
            add: {
                try whileAdding()
                recorder.addedIds = ["primary", "derived"]
                return recorder.addedIds
            },
            accountIds: { $0 },
            store: { accountIds, _ in
                if storeFails { throw EnclaveError.malformedEncryptedPayload }
                recorder.storedIds = accountIds
            },
            settle: { _, spend in await sessions.settleReservedUsage(token: token, spend: spend) },
            rollback: { accountIds, _ in
                recorder.rolledBackIds = accountIds
                return !sdkKeepsAccounts
            }
        )
        return recorder
    }

    @Test
    func `imports once and duplicates to remaining accounts`() async throws {
        let recorder = Recorder()

        try await EnclaveSecretReplication.importSecret(
            accountIds: ["primary", "second", "third"],
            importPrimary: { accountId in
                recorder.importedIds.append(accountId)
                recorder.existingIds.insert(accountId)
            },
            duplicate: { sourceId, targetId in
                recorder.duplicates.append((sourceId, targetId))
                recorder.existingIds.insert(targetId)
            },
            existingIds: { _ in recorder.existingIds }
        )

        #expect(recorder.importedIds == ["primary"])
        #expect(recorder.duplicates.map { $0.0 } == ["primary", "primary"])
        #expect(recorder.duplicates.map { $0.1 } == ["second", "third"])
    }

    @Test
    func `fails when a replicated secret is missing`() async {
        await #expect(throws: EnclaveError.self) {
            try await EnclaveSecretReplication.duplicateSecret(
                from: "source",
                to: ["target"],
                duplicate: { _, _ in },
                existingIds: { _ in [] }
            )
        }
    }

    @Test
    func `rejects duplicate account ids before importing`() async {
        let recorder = Recorder()

        await #expect(throws: EnclaveError.self) {
            try await EnclaveSecretReplication.importSecret(
                accountIds: ["same", "same"],
                importPrimary: { accountId in
                    recorder.importedIds.append(accountId)
                },
                duplicate: { _, _ in },
                existingIds: { _ in [] }
            )
        }

        #expect(recorder.importedIds.isEmpty)
    }
}

private final class Recorder {
    var addedIds: [String] = []
    var storedIds: [String] = []
    var rolledBackIds: [String] = []
    var importedIds: [String] = []
    var duplicates: [(String, String)] = []
    var existingIds: Set<String> = []
}

private final class TestClock: @unchecked Sendable {
    private let now = UnfairLock<Int64>(initialState: 1_000)

    func sessions() -> SessionManager {
        SessionManager(now: { self.now.withLock { $0 } }, wallClockMs: { self.now.withLock { $0 } })
    }

    func advance(by ms: Int64) {
        now.withLock { $0 += ms }
    }
}
