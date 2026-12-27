import CryptoKit
import Foundation
import WalletContext
import WalletCore
import WalletKeychain

/// This channel works before a wallet session exists. Its signing key identifies this installation
/// only. Never reuse a wallet key, the SDK client ID or the App Store attribution identity here.
actor MigrationTelemetry {
    struct Build: Codable, Equatable, Sendable {
        let app: String
        let version: String
        let build: String
        let team: String
        let distribution: String

        static var current: Build? {
            #if DEBUG || targetEnvironment(simulator)
            return nil
            #else
            return archivedBuild
            #endif
        }

        private static var archivedBuild: Build? {
            let bundle = Bundle.main
            guard bundle.object(forInfoDictionaryKey: "MigrationTelemetryEnabled") as? String == "YES",
                  let identifier = bundle.bundleIdentifier,
                  identifier == "org.mytonwallet.app" || identifier == "io.gramwallet.app",
                  let version = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
                  let build = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String,
                  let team = bundle.object(forInfoDictionaryKey: "MigrationSigningTeam") as? String,
                  team.count == 10 else { return nil }
            let distribution: String
            switch bundle.appStoreReceiptURL?.lastPathComponent {
            case "sandboxReceipt": distribution = "testFlight"
            case "receipt": distribution = "appStore"
            default: distribution = "unknown"
            }
            return Build(app: IS_GRAMWALLET ? "gramwallet" : "mywallet", version: version,
                         build: build, team: team, distribution: distribution)
        }
    }

    struct Evidence: Sendable {
        var outcome: String
        var freshScan = false
        var hasMaterial = false
        var verifiedRecords = false
        var biometricPending = false
        var conflict = false
        var unresolved = 0

        static func failure(_ error: Error) -> Self {
            switch error as? WalletKeychainMigrationError {
            case .keychainLocked: Self(outcome: "locked")
            case .missingEntitlement: Self(outcome: "missingEntitlement")
            default: Self(outcome: "failed")
            }
        }

        static func read(_ report: WalletKeychainMigrationReport?, freshScan: Bool) -> Self {
            guard let report else { return Self(outcome: "skipped") }
            guard let scan = report.scan else {
                return Self(outcome: report.state == .notApplicable ? "notApplicable" : "failed")
            }
            let conflict = report.conflictingItems > 0 || report.isBiometricKeyConflicting
            let outcome: String
            if report.unmovedItems > 0 { outcome = "incomplete" }
            else if conflict { outcome = "conflict" }
            else if report.isBiometricKeyPending { outcome = "pendingBiometricKey" }
            else if scan.biometricUnknown { outcome = "biometricUnknown" }
            else if scan.isEmpty { outcome = "unknown" }
            else if report.state == .complete && scan.verifiedRecords { outcome = "complete" }
            else { outcome = "unknown" }
            return Self(
                outcome: outcome, freshScan: freshScan, hasMaterial: scan.hasMaterial,
                verifiedRecords: scan.verifiedRecords, biometricPending: report.isBiometricKeyPending,
                conflict: conflict, unresolved: min(report.unmovedItems, 255)
            )
        }
    }

    struct Attempt: Codable, Sendable {
        let id: String
        let build: Build
    }

    private struct Pending: Codable {
        let id: String
        let body: Data
        let observedAt: Date
        let scope: String
        let attemptId: String
        let kind: String
        let freshScan: Bool
    }

    private struct Journal: Codable {
        let signingKey: Data
        var sequence: UInt32 = 0
        var unfinished: Attempt?
        var queue: [Pending] = []

        mutating func enqueue(_ event: Pending) {
            // Older events are outside the server's admission window and would block the queue.
            queue.removeAll { event.observedAt.timeIntervalSince($0.observedAt) >= 180 * MigrationTelemetry.day }
            queue.append(event)
            guard queue.count > 64 else { return }
            if let index = queue.firstIndex(where: { $0.kind == "heartbeat" }) {
                queue.remove(at: index)
                return
            }

            // Preserve each team's last scan with its start and any later failure. Never split a
            // launch just because the recipient build ran many times before reconnecting.
            var latest = Set<String>()
            var scans = Set<String>()
            var biometric = Set<String>()
            var keep = Set<String>()
            for index in queue.indices.reversed() {
                let item = queue[index]
                if item.kind == "biometric", !biometric.insert(item.attemptId).inserted {
                    queue.remove(at: index)
                    return
                }
                if latest.insert(item.scope).inserted { keep.insert(item.attemptId) }
                if item.freshScan, scans.insert(item.scope).inserted { keep.insert(item.attemptId) }
            }
            let oldest = queue.first(where: { !keep.contains($0.attemptId) }) ?? queue[0]
            queue.removeAll { $0.attemptId == oldest.attemptId }
        }
    }

    private struct Receipt: Decodable {
        let ok: Bool
        let schemaVersion: Int
        let installationId: String
        let eventId: String
        let allowAssociation: Bool
    }

    static let shared = Build.current.map { build in
        MigrationTelemetry(
            build: build,
            directory: URL.applicationSupportDirectory.appending(components: "air", "transfer"),
            send: { request in
                let (data, response) = try await session.data(for: request)
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
                return data
            }
        )
    }

    private static let session = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
    private static let endpoint = URL(string: "https://api.mywallet.io/analytics/ios-migration")!
    private static let day: TimeInterval = 86_400
    private let build: Build
    private let directory: URL
    private let send: @Sendable (URLRequest) async throws -> Data?
    private var file: URL { directory.appending(path: "reports.json") }
    private var journal: Journal?
    private var current: Attempt?
    private var currentScanId: UUID?
    private var lockedAt: Date?
    private var pendingScan: (evidence: Evidence, at: Date)?
    private var lastActivity = Date.distantPast
    private var sending = false
    private var initialized = false
    private var associationAllowed = false
    private var associationStarted = false

    init(build: Build, directory: URL, send: @escaping @Sendable (URLRequest) async throws -> Data?) {
        self.build = build
        self.directory = directory
        self.send = send
    }

    /// The local start survives termination even if it is already acknowledged when the process dies.
    func begin(at now: Date = Date()) -> Attempt {
        let attempt = Attempt(id: UUID().uuidString.lowercased(), build: build)
        current = attempt
        currentScanId = nil
        pendingScan = nil
        associationAllowed = false
        initialized = false
        guard var updated = load() else { return attempt }
        if let prior = updated.unfinished {
            append(.init(outcome: "interrupted"), kind: "result", attempt: prior, at: now, to: &updated)
        }
        if let lockedAt {
            let locked = Attempt(id: UUID().uuidString.lowercased(), build: build)
            append(.init(outcome: "started"), kind: "attempt", attempt: locked, at: lockedAt, to: &updated)
            append(.init(outcome: "locked"), kind: "result", attempt: locked, at: lockedAt, to: &updated)
        }
        updated.unfinished = attempt
        append(.init(outcome: "started"), kind: "attempt", attempt: attempt, at: now, to: &updated)
        if save(updated) { lockedAt = nil }
        return attempt
    }

    func scanned(_ report: WalletKeychainMigrationReport?, for attempt: Attempt, at now: Date = Date()) {
        guard attempt.id == current?.id else { return }
        let evidence = Evidence.read(report, freshScan: true)
        currentScanId = report?.scan?.id
        // A restore can retain the database without its keys. A reinstall can retain keys without its database.
        // A biometric callback can clear a conflict later, without rescanning the accounts.
        if evidence.verifiedRecords || (report?.scan?.isEmpty == true && evidence.outcome == "unknown") {
            pendingScan = (evidence, now)
            return
        }
        finish(attempt, with: evidence, at: now)
    }

    func resolveScan(
        with wallet: StartupWalletEvidence?,
        legacyStorageAbsent: @escaping @MainActor @Sendable () async -> Bool = { await GlobalStorage.isLegacyStorageAbsent() }
    ) {
        guard let current, let pendingScan else { return }
        self.pendingScan = nil
        var evidence = pendingScan.evidence
        if evidence.verifiedRecords {
            if (wallet?.databaseAccountCount ?? 0) == 0 || (wallet?.keychainAccountCount ?? 0) == 0 {
                currentScanId = nil
                evidence.verifiedRecords = false
                if evidence.outcome == "complete" { evidence.outcome = "unknown" }
            }
            finish(current, with: evidence, at: pendingScan.at)
            return
        }

        guard wallet?.databaseAccountCount == 0, wallet?.keychainAccountCount == 0,
              wallet?.legacyAccountsState == .absent else {
            finish(current, with: evidence, at: pendingScan.at)
            return
        }
        // Bootstrap skips legacy storage when there are no Keychain accounts. Check its presence off the launch path.
        Task(priority: .utility) {
            let absent = await legacyStorageAbsent()
            guard self.current?.id == current.id else { return }
            finish(current, with: Evidence(outcome: absent ? "empty" : "unknown", freshScan: true), at: pendingScan.at)
        }
    }

    func finish(_ attempt: Attempt, with evidence: Evidence, at now: Date = Date()) {
        guard var updated = journal, updated.unfinished?.id == attempt.id else {
            // Before first unlock even the installation file can be inaccessible.
            if evidence.outcome == "locked" { lockedAt = now }
            return
        }
        updated.unfinished = nil
        append(evidence, kind: "result", attempt: attempt, at: now, to: &updated)
        if save(updated) { lastActivity = now }
    }

    func biometricChanged(_ report: WalletKeychainMigrationReport) {
        guard let currentScanId, report.scan?.id == currentScanId,
              let current, var updated = journal, updated.unfinished == nil else { return }
        append(.read(report, freshScan: false), kind: "biometric", attempt: current, at: Date(), to: &updated)
        save(updated)
    }

    func active(at now: Date = Date()) {
        guard let current, var updated = journal, updated.unfinished == nil,
              now.timeIntervalSince(lastActivity) >= Self.day else { return }
        append(.init(outcome: "active"), kind: "heartbeat", attempt: current, at: now, to: &updated)
        if save(updated) { lastActivity = now }
    }

    private func load() -> Journal? {
        if let journal { return journal }
        do {
            return try JSONDecoder().decode(Journal.self, from: Data(contentsOf: file))
        } catch CocoaError.fileReadNoSuchFile {
            return Journal(signingKey: Curve25519.Signing.PrivateKey().rawRepresentation)
        } catch {
            // A protected or damaged journal must never mint a second installation.
            return nil
        }
    }

    @discardableResult
    private func save(_ updated: Journal) -> Bool {
        do {
            if journal == nil {
                var folder = directory
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                var values = URLResourceValues()
                values.isExcludedFromBackup = true
                try folder.setResourceValues(values)
            }
            try JSONEncoder().encode(updated).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            journal = updated
            if !sending && !updated.queue.isEmpty {
                sending = true
                Task(priority: .utility) { await drain() }
            }
            return true
        } catch {
            return false
        }
    }

    private func append(_ evidence: Evidence, kind: String, attempt: Attempt, at now: Date, to updated: inout Journal) {
        guard updated.sequence < UInt32.max,
              let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: updated.signingKey) else { return }
        let id = kind == "attempt" ? attempt.id : UUID().uuidString.lowercased()
        updated.sequence += 1
        var fields = envelope(key, build: attempt.build, id: id, kind: kind, now: now)
        fields["sequence"] = updated.sequence
        fields["attemptId"] = attempt.id
        fields["outcome"] = evidence.outcome
        fields["freshScan"] = evidence.freshScan
        fields["hasMaterial"] = evidence.hasMaterial
        fields["verifiedRecords"] = evidence.verifiedRecords
        fields["biometricPending"] = evidence.biometricPending
        fields["conflict"] = evidence.conflict
        fields["unresolved"] = evidence.unresolved
        guard let body = try? JSONSerialization.data(withJSONObject: fields, options: .sortedKeys) else { return }
        updated.enqueue(Pending(
            id: id, body: body, observedAt: now, scope: "\(attempt.build.team)/\(attempt.build.distribution)",
            attemptId: attempt.id, kind: kind, freshScan: evidence.freshScan
        ))
    }

    private func envelope(
        _ key: Curve25519.Signing.PrivateKey, build: Build, id: String, kind: String, now: Date
    ) -> [String: Any] {
        [
            "schemaVersion": 1, "installationId": hex(key.publicKey.rawRepresentation), "eventId": id,
            "app": build.app, "version": build.version, "build": build.build, "team": build.team,
            "distribution": build.distribution, "observedAt": Int(now.timeIntervalSince1970), "kind": kind,
        ]
    }

    private func hex(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }

    private func deliver(id: String, body: Data, using key: Curve25519.Signing.PrivateKey) async throws -> Receipt? {
        var request = URLRequest(url: Self.endpoint, timeoutInterval: 30)
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(hex(try key.signature(for: body)), forHTTPHeaderField: "X-Migration-Signature")
        guard let data = try await send(request) else { return nil }
        let receipt = try JSONDecoder().decode(Receipt.self, from: data)
        guard receipt.ok, receipt.schemaVersion == 1, receipt.eventId == id,
              receipt.installationId == hex(key.publicKey.rawRepresentation) else { return nil }
        return receipt
    }

    private func drain() async {
        defer { sending = false }
        var delay = 15
        while let state = journal, let item = state.queue.first,
              let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: state.signingKey) {
            if let receipt = try? await deliver(id: item.id, body: item.body, using: key), var updated = journal {
                updated.queue.removeAll { $0.id == item.id }
                if save(updated) {
                    delay = 15
                    if item.id == current?.id {
                        associationAllowed = receipt.allowAssociation
                        associateIfAllowed()
                    }
                    continue
                }
            }
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            delay = min(delay * 2, 3600)
        }
    }

    func didInitialize() {
        initialized = true
        associateIfAllowed()
    }

    // Optional, separate and transient. Never persist a client ID here, include its referrer or
    // hold up the report queue if the client lookup fails.
    private func associateIfAllowed() {
        guard initialized, associationAllowed, !associationStarted, let journal,
              let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: journal.signingKey),
              let stored = try? KeychainStorageProvider.load(key: "clientId"),
              let client = stored.split(separator: ":", omittingEmptySubsequences: false).first,
              client.count == 20, client.allSatisfy(\.isHexDigit) else { return }
        let id = UUID().uuidString.lowercased()
        var fields = envelope(key, build: build, id: id, kind: "association", now: Date())
        fields["clientId"] = client.lowercased()
        guard let body = try? JSONSerialization.data(withJSONObject: fields, options: .sortedKeys) else { return }
        associationStarted = true
        Task(priority: .utility) {
            _ = try? await deliver(id: id, body: body, using: key)
        }
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
