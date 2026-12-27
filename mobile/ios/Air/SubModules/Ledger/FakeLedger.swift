#if DEBUG
@preconcurrency import BleTransport
import Foundation
import WalletContext
import WalletCore

/**
 The fake Ledger of the E2E cases (`tests/fakeLedger`), in place of Bluetooth once the `e2e-fake-ledger` link turns it on,
 until the app stops. It runs on the Mac, whose `127.0.0.1` the simulator shares.
 */
@MainActor
public enum FakeLedger {
    private static let baseUrl = URL(string: "http://127.0.0.1:8803")!
    private static let devicePollInterval: Duration = .milliseconds(500)
    /// The device holds a request until the case answers it on the device
    private static let requestTimeout: TimeInterval = 10 * 60

    public private(set) static var isEnabled = false
    /// The exchanges sent or waiting to be sent, which a stop of the connection fails
    private static var exchangeTasks: [UUID: Task<String, any Error>] = [:]
    private static var lastExchange: Task<String, any Error>?

    static let identifier = PeripheralIdentifier(
        uuid: UUID(uuidString: "00000000-0000-4000-8000-00000000fa4e")!,
        name: "Fake Ledger"
    )
    static let deviceModel = ApiLedgerDeviceModel(id: "nanoX", productName: "Fake Ledger")

    public static func enable() {
        isEnabled = true
    }

    /// Returns once the device is connected, as a scan finds a device only once it is on
    static func waitUntilConnected() async throws {
        while !(await isDeviceConnected()) {
            try await Task.sleep(for: devicePollInterval)
        }
    }

    /// Sends a command to the device and returns its answer with the status word, as `BleTransport` does. A device
    /// answers one command at a time, so a command waits for the one before it.
    static func exchange(apdu: String) async throws -> String {
        let previous = lastExchange
        let id = UUID()
        let task = Task {
            _ = try? await previous?.value
            try Task.checkCancellation()
            return try await send(apdu: apdu)
        }
        lastExchange = task
        exchangeTasks[id] = task
        defer { exchangeTasks[id] = nil }
        return try await task.value
    }

    /// Fails the commands in flight and those waiting, as a device that disconnects does, instead of leaving them to
    /// the next connection
    static func stopConnection() {
        for task in exchangeTasks.values {
            task.cancel()
        }
        exchangeTasks.removeAll()
        lastExchange = nil
    }

    private static func send(apdu: String) async throws -> String {
        let body = try JSONEncoder().encode(["data": apdu])
        let answer = try await request(method: "POST", path: "/apdu", body: body)
        guard let data = answer["data"] as? String, !data.isEmpty else {
            throw BleTransportError.readError(description: "The fake Ledger gave no answer")
        }
        return data
    }

    /// The name and the version of the app open on the device
    static func getAppAndVersion() async throws -> (name: String, version: String) {
        let response = try await exchange(apdu: "b001000000")
        let status = String(response.suffix(4)).lowercased()
        switch status {
        case "9000":
            break
        case "5515":
            throw BleStatusError.deviceLocked(status: status)
        case "6985", "5501":
            throw BleStatusError.userRejected(status: status)
        case "6984", "6807":
            throw BleStatusError.appNotAvailableInDevice(status: status)
        default:
            throw BleStatusError.unknown(status: status)
        }
        // The format, then the name and the version, each after its length
        let bytes = String(response.dropLast(4)).UInt8Array()
        var offset = 1
        func readString() throws -> String {
            guard offset < bytes.count else { throw BleStatusError.couldNotParseResponseData(status: status) }
            let length = Int(bytes[offset])
            offset += 1
            guard length <= bytes.count - offset,
                  let value = String(bytes: bytes[offset..<offset + length], encoding: .ascii) else {
                throw BleStatusError.couldNotParseResponseData(status: status)
            }
            offset += length
            return value
        }
        guard bytes.first == 1 else { throw BleStatusError.formatNotSupported(status: status) }
        return (try readString(), try readString())
    }

    private static func isDeviceConnected() async -> Bool {
        let device = try? await request(method: "GET", path: "/device", body: nil)
        return device?["isConnected"] as? Bool == true
    }

    /// Returns the JSON object of a successful answer and throws on an error status, as the device is disconnected
    private static func request(method: String, path: String, body: Data?) async throws -> [String: Any] {
        var request = URLRequest(url: baseUrl.appending(path: path), timeoutInterval: requestTimeout)
        request.httpMethod = method
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            throw BleTransportError.readError(description: "The fake Ledger is disconnected")
        }
        return try (JSONSerialization.jsonObject(with: data) as? [String: Any]).orThrow()
    }
}
#endif
