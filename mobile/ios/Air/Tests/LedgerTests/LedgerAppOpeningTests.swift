import CoreBluetooth
import Foundation
import Testing
import WalletCore
@preconcurrency @testable import BleTransport
@testable import Ledger

/// Serialized: each test stands in for the device through the shared transport
@MainActor
@Suite(.serialized)
struct LedgerAppOpeningTests {
    /// The names of the apps in Ledger's catalog, as the SDK finds them open
    @Test(arguments: [
        (ApiChain.ton, ApiNetwork.mainnet, "TON"),
        (.ethereum, .mainnet, "Ethereum"),
        (.base, .mainnet, "Ethereum"),
        (.solana, .mainnet, "Solana"),
        (.tron, .mainnet, "Tron"),
        (.bitcoin, .mainnet, "Bitcoin"),
        (.bitcoin, .testnet, "Bitcoin Test"),
        (.litecoin, .mainnet, "Litecoin"),
        (.dogecoin, .mainnet, "Dogecoin"),
        (.bitcoincash, .mainnet, "Bitcoin Cash"),
    ])
    func deviceIsAskedToOpenTheAppOfTheChain(chain: ApiChain, network: ApiNetwork, appName: String) async {
        let device = FakeDevice(installedApps: [], keepsConnection: true)
        await withTransport(device) {
            do {
                try await LedgerConnectionManager.shared.openApp(chain: chain, network: network)
                Issue.record("Expected the device to lack the app")
            } catch {
                #expect(error as? BleStatusError == .appNotAvailableInDevice(status: "6807"))
            }
        }
        #expect(device.requestedApps == [appName])
    }

    /// A device that keeps the connection on switching apps answers in the new app at once
    @Test(.timeLimit(.minutes(1)))
    func appOpensOnADeviceThatKeepsTheConnection() async throws {
        let device = FakeDevice(installedApps: ["Bitcoin", "TON"], keepsConnection: true)
        device.openApp = "Bitcoin"
        try await withTransport(device) {
            try await LedgerConnectionManager.shared.openApp(chain: .ton, network: .mainnet)
        }
        #expect(device.openApp == "TON")
        #expect(device.reconnects == 0)
    }

    @Test(.timeLimit(.minutes(1)))
    func appOpensOnADeviceThatDropsTheConnection() async throws {
        let device = FakeDevice(installedApps: ["Bitcoin", "TON"], keepsConnection: false)
        device.openApp = "Bitcoin"
        try await withTransport(device) {
            try await LedgerConnectionManager.shared.openApp(chain: .ton, network: .mainnet)
        }
        #expect(device.openApp == "TON")
        // Once after closing the Bitcoin app and once after opening the TON App
        #expect(device.reconnects == 2)
    }

    private func withTransport(_ device: FakeDevice, _ body: () async throws -> Void) async rethrows {
        let manager = LedgerConnectionManager.shared
        let transport = BleTransport.shared
        let identifier = manager.connectedIdentifier
        BleTransport.shared = device
        manager.connectedIdentifier = PeripheralIdentifier(uuid: UUID(), name: "Nano X")
        defer {
            BleTransport.shared = transport
            manager.connectedIdentifier = identifier
        }
        try await body()
    }
}

/// A connected device that answers the requests for its open app and the commands that open and close apps. One that
/// drops the connection on switching apps leaves the next request unanswered, as the library does.
private final class FakeDevice: BleTransportProtocol, @unchecked Swift.Sendable {
    /// Nil while the dashboard is open
    var openApp: String?
    private(set) var requestedApps: [String] = []
    private(set) var reconnects = 0
    private(set) var isConnected = true
    private let installedApps: Set<String>
    private let keepsConnection: Bool
    private var dropsConnection = false

    init(installedApps: Set<String>, keepsConnection: Bool) {
        self.installedApps = installedApps
        self.keepsConnection = keepsConnection
    }

    func getAppAndVersion() async throws -> AppInfo {
        try await answer()
        return AppInfo(name: openApp ?? "BOLOS", version: openApp == nil ? "1.0.0" : "2.7.0")
    }

    func exchange(apdu: APDU) async throws -> String {
        try await answer()
        let bytes = [UInt8](apdu.data)
        switch Array(bytes.prefix(2)) {
        case [0xe0, 0xd8]:
            let name = String(decoding: bytes.dropFirst(5), as: UTF8.self)
            requestedApps.append(name)
            guard installedApps.contains(name) else { return "6807" }
            openApp = name
        case [0xb0, 0xa7]:
            openApp = nil
        default:
            Issue.record("Unexpected command \(apdu.data.hexEncodedString())")
            return "6d00"
        }
        dropsConnection = !keepsConnection
        return "9000"
    }

    func connect(toPeripheralID peripheral: PeripheralIdentifier, disconnectedCallback: EmptyResponse?) async throws -> PeripheralIdentifier {
        reconnects += 1
        isConnected = true
        return peripheral
    }

    private func answer() async throws {
        guard dropsConnection else { return }
        dropsConnection = false
        isConnected = false
        try await Task.sleep(for: .seconds(3600))
    }

    static var shared: BleTransportProtocol { fatalError() }
    var isBluetoothAvailable: Bool { true }

    func notifyDisconnected(completion: @escaping EmptyResponse) {}
    func bluetoothStateCallback(completion: @escaping ((CBManagerState) -> ())) {}
    func bluetoothAvailabilityCallback(completion: @escaping ((Bool) -> ())) {}

    func openAppIfNeeded(_ name: String) async throws { fatalError() }
    func disconnect() async throws { fatalError() }
    func scan(duration: TimeInterval, callback: @escaping PeripheralsWithServicesResponse, stopped: @escaping OptionalBleErrorResponse) { fatalError() }
    func scan(duration: TimeInterval) -> AsyncThrowingStream<[PeripheralInfo], Error> { fatalError() }
    func stopScanning() { fatalError() }
    func connect(toPeripheralID peripheral: PeripheralIdentifier, disconnectedCallback: EmptyResponse?, success: @escaping PeripheralResponse, failure: @escaping BleErrorResponse) { fatalError() }
    func connect(toPeripheralNamed name: String, disconnectedCallback: EmptyResponse?, success: @escaping PeripheralResponse, failure: @escaping BleErrorResponse) { fatalError() }
    func connect(toPeripheralNamed name: String, disconnectedCallback: EmptyResponse?) async throws -> PeripheralIdentifier { fatalError() }
    func create(scanDuration: TimeInterval, disconnectedCallback: EmptyResponse?, success: @escaping PeripheralResponse, failure: @escaping BleErrorResponse) { fatalError() }
    func create(scanDuration: TimeInterval, disconnectedCallback: EmptyResponse?) async throws -> PeripheralIdentifier { fatalError() }
    func exchange(apdu apduToSend: APDU, callback: @escaping (Result<String, BleTransportError>) -> Void) { fatalError() }
    func send(apdu: APDU, success: @escaping EmptyResponse, failure: @escaping BleErrorResponse) { fatalError() }
    func send(apdu: APDU) async throws { fatalError() }
    func disconnect(completion: OptionalBleErrorResponse?) { fatalError() }
    func bluetoothStateCallback() async -> CBManagerState { fatalError() }
    func getAppAndVersion(success: @escaping ((AppInfo) -> ()), failure: @escaping ErrorResponse) { fatalError() }
    func openAppIfNeeded(_ name: String, completion: @escaping (Result<Void, Error>) -> Void) { fatalError() }
}
