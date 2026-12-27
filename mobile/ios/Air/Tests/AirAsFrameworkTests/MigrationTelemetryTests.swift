import CryptoKit
import Foundation
import Testing
import WalletCore
import WalletKeychain
@testable import AirAsFramework

@Suite("Keychain migration telemetry")
struct MigrationTelemetryTests {
    private static let build = MigrationTelemetry.Build(
        app: "mywallet", version: "26.12.7", build: "8000", team: "TEAM123456", distribution: "appStore"
    )
    private static let wallet = StartupWalletEvidence(databaseAccountCount: 1, keychainAccountCount: 1, legacyAccountsState: .absent)

    private actor Receiver {
        let wrongReceipt: Bool
        var requests: [URLRequest] = []

        init(wrongReceipt: Bool = false) {
            self.wrongReceipt = wrongReceipt
        }

        func receive(_ request: URLRequest) throws -> Data {
            requests.append(request)
            let row = try decode(request)
            return try JSONSerialization.data(withJSONObject: [
                "ok": true, "schemaVersion": 1, "allowAssociation": false,
                "installationId": try #require(row["installationId"]),
                "eventId": wrongReceipt ? "wrong" : try #require(row["eventId"]),
            ])
        }

        func waitFor(_ count: Int) async throws -> [URLRequest] {
            for _ in 0..<500 where requests.count < count {
                try await Task.sleep(for: .milliseconds(10))
            }
            try #require(requests.count >= count)
            return requests
        }
    }

    private static func decode(_ request: URLRequest) throws -> [String: Any] {
        let body = try #require(request.httpBody)
        return try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
    }

    @Test
    func `a wrong receipt leaves the same signed attempt for the next launch across builds`() async throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let offline = Receiver(wrongReceipt: true)
        let first = MigrationTelemetry(build: Self.build, directory: folder, send: { try await offline.receive($0) })
        let attempt = await first.begin()
        let sent = try await offline.waitFor(1)
        let resource = try folder.resourceValues(forKeys: [.isExcludedFromBackupKey])
        #expect(resource.isExcludedFromBackup == true)

        let receiver = Receiver()
        let upgrade = MigrationTelemetry.Build(
            app: "mywallet", version: "27.1.1", build: "8001", team: "TEAM654321", distribution: "appStore"
        )
        let second = MigrationTelemetry(build: upgrade, directory: folder, send: { try await receiver.receive($0) })
        let next = await second.begin()
        await second.finish(next, with: .failure(WalletKeychainMigrationError.keychainLocked))
        let requests = try await receiver.waitFor(4)
        #expect(requests[0].httpBody == sent[0].httpBody)
        let rows = try requests.map(Self.decode)
        #expect(rows.compactMap { $0["sequence"] as? Int } == [1, 2, 3, 4])
        #expect(rows.compactMap { $0["outcome"] as? String } == ["started", "interrupted", "started", "locked"])
        #expect(rows[1]["attemptId"] as? String == attempt.id)
        #expect(rows[1]["team"] as? String == Self.build.team)
        #expect(rows[2]["team"] as? String == upgrade.team)
        #expect(Set(rows.compactMap { $0["installationId"] as? String }).count == 1)
        let key = try Curve25519.Signing.PublicKey(rawRepresentation: bytes(rows[0]["installationId"] as? String))
        for request in sent + requests {
            let signature = try bytes(request.value(forHTTPHeaderField: "X-Migration-Signature"))
            #expect(key.isValidSignature(signature, for: try #require(request.httpBody)))
        }
    }

    @Test
    func `only a confirmed absence of accounts can explain an empty scan`() async throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let receiver = Receiver()
        let telemetry = MigrationTelemetry(build: Self.build, directory: folder, send: { try await receiver.receive($0) })
        let report = try JSONDecoder().decode(WalletKeychainMigrationReport.self, from: Data("""
            {"state":"complete","scan":{"id":"\(UUID().uuidString)","isEmpty":true,"hasMaterial":false,
             "verifiedRecords":false,"biometricUnknown":false}}
            """.utf8))
        let empty = StartupWalletEvidence(databaseAccountCount: 0, keychainAccountCount: 0, legacyAccountsState: .absent)
        let scenarios: [(StartupWalletEvidence?, Bool)] = [
            (empty, true), (empty, false), (empty.updating(databaseAccountCount: 1), true),
            (empty.updating(legacyAccountsState: .present), true), (empty.updating(legacyAccountsState: .unknown), true),
            (nil, true), (Self.wallet.updating(databaseAccountCount: 0), true),
        ]
        for (index, scenario) in scenarios.enumerated() {
            let (wallet, absent) = scenario
            let attempt = await telemetry.begin()
            await telemetry.scanned(report, for: attempt)
            await telemetry.resolveScan(with: wallet, legacyStorageAbsent: { absent })
            _ = try await receiver.waitFor((index + 1) * 2)
        }
        let rows = try await receiver.requests.map(Self.decode).filter { $0["kind"] as? String == "result" }
        #expect(rows.compactMap { $0["outcome"] as? String } == [
            "empty", "unknown", "unknown", "unknown", "unknown", "unknown", "unknown",
        ])
        #expect(rows.allSatisfy { $0["freshScan"] as? Bool == true && $0["verifiedRecords"] as? Bool == false })
    }

    @Test
    func `surviving keys cannot verify a reinstall without matching startup evidence`() async throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let receiver = Receiver()
        let telemetry = MigrationTelemetry(build: Self.build, directory: folder, send: { try await receiver.receive($0) })
        let report = try JSONDecoder().decode(WalletKeychainMigrationReport.self, from: Data("""
            {"state":"complete","scan":{"id":"\(UUID().uuidString)","isEmpty":false,"hasMaterial":true,
             "verifiedRecords":true,"biometricUnknown":false}}
            """.utf8))
        let scenarios: [StartupWalletEvidence?] = [
            Self.wallet.updating(databaseAccountCount: 0),
            .init(databaseAccountCount: 1, keychainAccountCount: 0, legacyAccountsState: .absent),
            nil,
        ]
        for wallet in scenarios {
            let attempt = await telemetry.begin()
            await telemetry.scanned(report, for: attempt)
            await telemetry.resolveScan(with: wallet)
            await telemetry.biometricChanged(report)
        }
        let rows = try await receiver.waitFor(6).map(Self.decode)
        #expect(rows.compactMap { $0["outcome"] as? String } == [
            "started", "unknown", "started", "unknown", "started", "unknown",
        ])
        #expect(rows.allSatisfy { $0["verifiedRecords"] as? Bool == false })
    }

    @Test
    func `clearing a biometric conflict requires startup accounts in both stores`() async throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let receiver = Receiver()
        let telemetry = MigrationTelemetry(build: Self.build, directory: folder, send: { try await receiver.receive($0) })
        let scenarios: [StartupWalletEvidence?] = [
            Self.wallet.updating(databaseAccountCount: 0),
            .init(databaseAccountCount: 1, keychainAccountCount: 0, legacyAccountsState: .absent),
            nil,
            Self.wallet,
        ]
        for wallet in scenarios {
            let id = UUID()
            func report(conflict: Bool) throws -> WalletKeychainMigrationReport {
                try JSONDecoder().decode(WalletKeychainMigrationReport.self, from: Data("""
                    {"state":"\(conflict ? "conflict" : "complete")","isBiometricKeyConflicting":\(conflict),
                     "scan":{"id":"\(id.uuidString)","isEmpty":false,"hasMaterial":true,
                     "verifiedRecords":true,"biometricUnknown":false}}
                    """.utf8))
            }
            let attempt = await telemetry.begin()
            await telemetry.scanned(try report(conflict: true), for: attempt)
            await telemetry.resolveScan(with: wallet)
            await telemetry.biometricChanged(try report(conflict: false))
        }
        // The last valid callback also proves the queue drained past all three rejected callbacks.
        let rows = try await receiver.waitFor(9).map(Self.decode).filter { $0["kind"] as? String != "attempt" }
        #expect(rows.compactMap { $0["kind"] as? String } == ["result", "result", "result", "result", "biometric"])
        #expect(rows.compactMap { $0["outcome"] as? String } == ["conflict", "conflict", "conflict", "conflict", "complete"])
        #expect(rows.compactMap { $0["verifiedRecords"] as? Bool } == [false, false, false, true, true])
        #expect(rows.allSatisfy { $0["databaseAccountCount"] == nil && $0["keychainAccountCount"] == nil })
    }

    @Test
    func `offline recipient launches retain the bridge scan and any later failure as complete pairs`() async throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let bridge = MigrationTelemetry(build: Self.build, directory: folder, send: { _ in nil })
        let scan = await bridge.begin()
        await bridge.finish(scan, with: .init(outcome: "complete", freshScan: true, hasMaterial: true, verifiedRecords: true))
        let locked = await bridge.begin()
        await bridge.finish(locked, with: .failure(WalletKeychainMigrationError.keychainLocked))
        let upgrade = MigrationTelemetry.Build(
            app: "mywallet", version: "27.1.1", build: "8001", team: "TEAM654321", distribution: "appStore"
        )
        let recipient = MigrationTelemetry(build: upgrade, directory: folder, send: { _ in nil })
        for _ in 0..<40 {
            let attempt = await recipient.begin()
            await recipient.finish(attempt, with: .init(outcome: "empty", freshScan: true))
        }
        let receiver = Receiver()
        let reconnected = MigrationTelemetry(build: upgrade, directory: folder, send: { try await receiver.receive($0) })
        let latest = await reconnected.begin()
        await reconnected.finish(latest, with: .init(outcome: "empty", freshScan: true))
        let rows = try await receiver.waitFor(64).map(Self.decode)
        #expect(rows.prefix(4).compactMap { $0["attemptId"] as? String } == [scan.id, scan.id, locked.id, locked.id])
        #expect(rows.prefix(4).compactMap { $0["outcome"] as? String } == ["started", "complete", "started", "locked"])
        #expect(rows.suffix(2).compactMap { $0["attemptId"] as? String } == [latest.id, latest.id])
    }

    @Test
    func `an expired event cannot stall the next launch`() async throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let first = MigrationTelemetry(build: Self.build, directory: folder, send: { _ in nil })
        let old = Date().addingTimeInterval(-181 * 86_400)
        let attempt = await first.begin(at: old)
        await first.finish(attempt, with: .failure(WalletKeychainMigrationError.keychainLocked), at: old)
        let receiver = Receiver()
        let second = MigrationTelemetry(build: Self.build, directory: folder, send: { try await receiver.receive($0) })
        let latest = await second.begin()
        let row = try await Self.decode(receiver.waitFor(1)[0])
        #expect(row["eventId"] as? String == latest.id)
        #expect(row["sequence"] as? Int == 3)
    }

    @Test
    func `only current evidence without blockers can be complete`() throws {
        for (fields, outcome) in [
            (#""isBiometricKeyPending":true"#, "pendingBiometricKey"),
            (#""isBiometricKeyConflicting":true"#, "conflict"),
            (#""conflictingItems":1"#, "conflict"),
            (#""unmovedItems":500"#, "incomplete"),
        ] {
            let report = try JSONDecoder().decode(WalletKeychainMigrationReport.self, from: Data("""
                {"state":"complete",\(fields),"scan":{"id":"\(UUID().uuidString)","isEmpty":false,"hasMaterial":true,
                "verifiedRecords":true,"biometricUnknown":false}}
                """.utf8))
            let evidence = MigrationTelemetry.Evidence.read(report, freshScan: true)
            #expect(evidence.outcome == outcome)
            #expect(evidence.unresolved == (outcome == "incomplete" ? 255 : 0))
        }
        #expect(MigrationTelemetry.Evidence.read(nil, freshScan: true).outcome == "skipped")
        #expect(MigrationTelemetry.Evidence.failure(WalletKeychainMigrationError.missingEntitlement).outcome == "missingEntitlement")
        #expect(MigrationTelemetry.Evidence.failure(WalletKeychainMigrationError.verificationFailed).outcome == "failed")
    }

    @Test
    func `delayed biometric callbacks cannot complete a different scan or overwrite a locked retry`() async throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let receiver = Receiver()
        let telemetry = MigrationTelemetry(build: Self.build, directory: folder, send: { try await receiver.receive($0) })
        func report(_ id: UUID, pending: Bool) throws -> WalletKeychainMigrationReport {
            try JSONDecoder().decode(WalletKeychainMigrationReport.self, from: Data("""
                {"state":"complete","isBiometricKeyPending":\(pending),"scan":{"id":"\(id.uuidString)",
                 "isEmpty":false,"hasMaterial":true,"verifiedRecords":true,"biometricUnknown":false}}
                """.utf8))
        }
        let earlier = UUID()
        let later = UUID()
        let now = Date()
        for id in [earlier, later] {
            let attempt = await telemetry.begin(at: now)
            await telemetry.scanned(try report(id, pending: true), for: attempt, at: now)
            await telemetry.resolveScan(with: Self.wallet)
        }
        await telemetry.biometricChanged(try report(earlier, pending: false))
        await telemetry.biometricChanged(try report(later, pending: false))
        let locked = await telemetry.begin(at: now)
        await telemetry.finish(locked, with: .failure(WalletKeychainMigrationError.keychainLocked), at: now)
        await telemetry.biometricChanged(try report(later, pending: false))
        await telemetry.active(at: now.addingTimeInterval(86_400))
        let rows = try await receiver.waitFor(8).map(Self.decode)
        #expect(rows.compactMap { $0["outcome"] as? String } == [
            "started", "pendingBiometricKey", "started", "pendingBiometricKey", "complete", "started", "locked", "active",
        ])
    }

    @Test
    func `fresh scans repeat and daily activity and biometric changes cannot refresh a scan`() async throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let receiver = Receiver()
        let telemetry = MigrationTelemetry(build: Self.build, directory: folder, send: { try await receiver.receive($0) })
        let report = try JSONDecoder().decode(WalletKeychainMigrationReport.self, from: Data("""
            {"state":"complete","movedItems":3,"failure":"never transmit","sourceGroups":["private"],
             "scan":{"id":"\(UUID().uuidString)","isEmpty":false,"hasMaterial":true,"verifiedRecords":true,"biometricUnknown":false}}
            """.utf8))
        let now = Date()
        for _ in 0..<2 {
            let attempt = await telemetry.begin(at: now)
            await telemetry.scanned(report, for: attempt, at: now)
            await telemetry.resolveScan(with: Self.wallet)
        }
        await telemetry.biometricChanged(report)
        await telemetry.active(at: now.addingTimeInterval(3600))
        await telemetry.active(at: now.addingTimeInterval(86_400))
        let requests = try await receiver.waitFor(6)
        let rows = try requests.map(Self.decode)
        #expect(rows.compactMap { $0["kind"] as? String } == ["attempt", "result", "attempt", "result", "biometric", "heartbeat"])
        #expect(rows.compactMap { $0["freshScan"] as? Bool } == [false, true, false, true, false, false])
        #expect(rows[1]["outcome"] as? String == "complete")
        #expect(rows.allSatisfy { $0["failure"] == nil && $0["sourceGroups"] == nil && $0["clientId"] == nil })
        let old = try JSONDecoder().decode(WalletKeychainMigrationReport.self, from: Data(#"{"state":"complete","movedItems":19}"#.utf8))
        #expect(!MigrationTelemetry.Evidence.read(old, freshScan: true).verifiedRecords)
    }

    private func bytes(_ raw: String?) throws -> Data {
        var rest = try #require(raw)[...]
        var result = Data()
        while !rest.isEmpty {
            result.append(try #require(UInt8(rest.prefix(2), radix: 16)))
            rest = rest.dropFirst(2)
        }
        return result
    }
}
