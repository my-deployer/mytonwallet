
import CoreBluetooth
import Foundation
@preconcurrency import BleTransport
import WalletCore
import WalletContext

private let log = Log("LedgerConnectionManager")
/// How often a request that waits for the device checks for the answer and whether the connection was dropped
private let requestCheckInterval: Duration = .milliseconds(20)
/// How often a device that switches apps is asked which app it runs
private let appCheckInterval: Duration = .milliseconds(100)
/// How long a device that opened or closed an app takes at most to answer in the new app, including connecting again
/// if it dropped the connection
private let appSwitchTimeout: Duration = .seconds(15)
private let reconnectTimeout: Duration = .seconds(5)
/// The app a device runs while none is open
private let dashboardAppName = "BOLOS"

public typealias LedgerIdentifier = PeripheralIdentifier


@MainActor
public final class LedgerConnectionManager: WalletCoreData.EventsObserver, Swift.Sendable {
    
    public static let shared = LedgerConnectionManager()
    
    public var bleTransport: any BleTransportProtocol { BleTransport.shared }
    public var connectedIdentifier: PeripheralIdentifier?
    private var ledgerInfo: LedgerAppInfo?
    
    var bluetoothState: CBManagerState?
    var bluetoothAvailability: Bool?
    
    private init() {
        WalletCoreData.add(eventObserver: self)
        #if DEBUG
        // Bluetooth stays off while the fake Ledger stands in for it
        if FakeLedger.isEnabled { return }
        #endif
        bleTransport.notifyDisconnected(completion: handleBleDisconnected)
        bleTransport.bluetoothStateCallback { state in
            self.bluetoothState = state
        }
        bleTransport.bluetoothAvailabilityCallback { availability in
            self.bluetoothAvailability = availability
        }
    }

    var isConnected: Bool {
        #if DEBUG
        // Every connection waits for the fake device again, as a scan does
        if FakeLedger.isEnabled { return false }
        #endif
        return bleTransport.isConnected
    }

    /// Ends the work of a Ledger screen that stops. Under the fake Ledger the commands it awaits fail, as with a device
    /// that disconnects; a Bluetooth connection stays for the next screen.
    func stopConnection() {
        #if DEBUG
        if FakeLedger.isEnabled {
            FakeLedger.stopConnection()
        }
        #endif
    }

    var isBluetoothAccessDenied: Bool {
        #if DEBUG
        if FakeLedger.isEnabled { return false }
        #endif
        return CBManager.authorization == .denied
    }
    
    public func walletCore(event: WalletCoreData.Event) {
        switch event {
        case .exchangeWithLedger(let apdu, callback: let callback):
            Task { await handleWriteToLedger(apdu, callback: callback) }
        case .isLedgerJettonIdSupported(callback: let callback):
            Task { await handleIsLedgerJettonIdSupported(callback: callback) }
        case .isLedgerUnsafeSupported(callback: let callback):
            Task { await handleIsLedgerUnsafeSupported(callback: callback) }
        case .getLedgerDeviceModel(callback: let callback):
            Task { await handleGetLedgerDeviceModel(callback: callback) }
        default:
            break
        }
    }
    
    public func scanAndConnectToFirst(timeout: Double) async throws -> PeripheralIdentifier {
        #if DEBUG
        if FakeLedger.isEnabled {
            FakeLedger.stopConnection()
            try await FakeLedger.waitUntilConnected()
            connectedIdentifier = FakeLedger.identifier
            return FakeLedger.identifier
        }
        #endif
        if !bleTransport.isConnected {
            let id = try await bleTransport.create(scanDuration: timeout, disconnectedCallback: handleBleDisconnected)
            self.connectedIdentifier = id
            return id
        }
        return try self.connectedIdentifier.orThrow("No connected identifier")
    }
    
    /// Opens the app of the chain on the connected device, which may ask the user to allow it, and returns once the app
    /// is open. The TON App also tells its version, which decides what it can sign.
    public func openApp(chain: ApiChain, network: ApiNetwork) async throws {
        ledgerInfo = nil
        if let name = chain.ledgerDeviceAppName(network: network) {
            try await openAppIfNeeded(name)
        }
        guard chain == .ton else {
            guard try await Api.waitForLedgerApp(chain: chain, options: WaitForLedgerAppOptions(timeout: 2000)) else {
                throw LedgerError.appNotOpen
            }
            return
        }
        let appInfo = try await getAppAndVersion()
        guard appInfo.name == "TON" else {
            throw LedgerError.appNotOpen
        }
        ledgerInfo = LedgerAppInfo(version: appInfo.version)
    }

    private func getAppAndVersion() async throws -> (name: String, version: String) {
        #if DEBUG
        if FakeLedger.isEnabled {
            return try await FakeLedger.getAppAndVersion()
        }
        #endif
        let appInfo = try await bleTransport.getAppAndVersion()
        return (appInfo.name, appInfo.version)
    }

    /// Opens the app on the device, closing another open app first, and returns once the device answers in it. The
    /// library's own opening waits for the device to drop the connection, which some devices keep, so the commands are
    /// sent here.
    private func openAppIfNeeded(_ name: String) async throws {
        #if DEBUG
        // The fake device opens no app on request: a case opens the app it needs
        if FakeLedger.isEnabled { return }
        #endif
        let transport = bleTransport
        // A device that dropped the connection as an earlier attempt switched apps is connected again
        if !transport.isConnected {
            await reconnect()
        }
        let openAppName = try await whileConnected { try await transport.getAppAndVersion() }.name
        guard openAppName != name else { return }
        if openAppName != dashboardAppName {
            // An app such as Bitcoin closes only right after the request for its name, made above
            try await sendAppCommand(APDU(data: [0xb0, 0xa7, 0x00, 0x00, 0x00]))
            try await waitForApp(dashboardAppName)
        }
        // The device may ask the user to allow it, and answers once they do
        let nameData = Array(name.utf8)
        try await sendAppCommand(APDU(data: [0xe0, 0xd8, 0x00, 0x00, UInt8(nameData.count)] + nameData))
        try await waitForApp(name)
    }

    /// Sends a command that opens or closes an app, whose answer is only a status
    private func sendAppCommand(_ apdu: APDU) async throws {
        let transport = bleTransport
        let response: String
        do {
            response = try await whileConnected { try await transport.exchange(apdu: apdu) }
        } catch BleTransportError.currentConnectedError {
            // A device may drop the connection as it switches apps, before it answers, and the app is checked next
            return
        }
        // The statuses the library gives for its own app commands
        guard response.count >= 4, response.allSatisfy(\.isHexDigit) else {
            throw BleStatusError.noStatus
        }
        let status = String(response.suffix(4)).lowercased()
        switch status {
        case "9000":
            return
        case "5515":
            throw BleStatusError.deviceLocked(status: status)
        case "6985", "5501":
            throw BleStatusError.userRejected(status: status)
        case "6984", "6807":
            throw BleStatusError.appNotAvailableInDevice(status: status)
        default:
            throw BleStatusError.unknown(status: status)
        }
    }

    /// Waits until the device answers in the app: at once from a device that keeps the connection on switching apps,
    /// and after connecting again to one that drops it
    private func waitForApp(_ name: String) async throws {
        let transport = bleTransport
        let deadline = ContinuousClock.now + appSwitchTimeout
        while ContinuousClock.now < deadline {
            if !transport.isConnected {
                await reconnect()
            } else if let appInfo = try? await whileConnected(until: deadline, { try await transport.getAppAndVersion() }),
                      appInfo.name == name {
                return
            }
            try await Task.sleep(for: appCheckInterval)
        }
        throw LedgerError.appNotOpen
    }

    private func reconnect() async {
        guard let identifier = connectedIdentifier else { return }
        let transport = bleTransport
        let connecting = Task<Void, Never> { @MainActor in
            _ = try? await transport.connect(toPeripheralID: identifier, disconnectedCallback: handleBleDisconnected)
        }
        guard await connecting.value(timeout: reconnectTimeout) == nil, transport.isConnected else { return }
        // The library counts the device as connected before it can answer, and connects to no other while it does: a
        // connection that never got further is dropped, so the next attempt starts a new one
        let disconnecting = Task<Void, Never> { @MainActor in
            try? await transport.disconnect()
        }
        _ = await disconnecting.value(timeout: reconnectTimeout)
    }

    /// The device's answer to a request. The library never answers a request once the device drops the connection, so
    /// then, or once the deadline passes, the request fails at once.
    private func whileConnected<T: Swift.Sendable>(
        until deadline: ContinuousClock.Instant? = nil,
        _ request: @escaping @MainActor () async throws -> T
    ) async throws -> T {
        let transport = bleTransport
        let answer = DeviceAnswer<T>()
        Task { @MainActor in
            do {
                answer.result = .success(try await request())
            } catch {
                answer.result = .failure(error)
            }
        }
        while true {
            if let result = answer.result {
                return try result.get()
            }
            guard transport.isConnected else {
                throw BleTransportError.currentConnectedError(description: "Not connected")
            }
            if let deadline, ContinuousClock.now >= deadline {
                throw LedgerError.appNotOpen
            }
            try await Task.sleep(for: requestCheckInterval)
        }
    }

    nonisolated private func handleBleDisconnected() {
        log.info("disconnected")
    }
    
    private func handleWriteToLedger(_ apdu: String, callback: @Sendable (String?) async -> ()) async {
        do {
            let string = try await exchange(apdu: apdu)
            await callback(string)
        } catch {
            log.error("\(error, .public)")
            await callback(nil)
        }
    }
    
    private func exchange(apdu: String) async throws -> String {
        #if DEBUG
        if FakeLedger.isEnabled {
            return try await FakeLedger.exchange(apdu: apdu)
        }
        #endif
        return try await bleTransport.exchange(apdu: APDU(raw: apdu))
    }

    private func handleIsLedgerJettonIdSupported(callback: @Sendable (Bool?) async -> ()) async {
        if let ledgerInfo {
            await callback(ledgerInfo.isJettonIdSupported)
        } else {
            await callback(nil)
        }
    }
    
    private func handleIsLedgerUnsafeSupported(callback: @Sendable (Bool?) async -> ()) async {
        if let ledgerInfo {
            await callback(ledgerInfo.isUnsafeSupported)
        } else {
            await callback(nil)
        }
    }

    private func handleGetLedgerDeviceModel(callback: @Sendable (ApiLedgerDeviceModel?) async -> ()) async {
        #if DEBUG
        if FakeLedger.isEnabled {
            await callback(FakeLedger.deviceModel); return
        }
        #endif
        do {
            let transport = try (self.bleTransport as? BleTransport).orThrow()
            let uuid = try transport.currentConnectedService().lowercased()
            let name = connectedIdentifier?.name.nilIfEmpty
            let model = switch uuid {
            case "13d63400-2c97-0004-0000-4c6564676572":
                ApiLedgerDeviceModel(id: "nanoX", productName: name ?? "Ledger Nano X")
            case "13d63400-2c97-6004-0000-4c6564676572":
                ApiLedgerDeviceModel(id: "stax", productName: name ?? "Ledger Stax")
            case "13d63400-2c97-3004-0000-4c6564676572":
                ApiLedgerDeviceModel(id: "europa", productName: name ?? "Ledger Flex")
            case "13d63400-2c97-8004-0000-4c6564676572":
                ApiLedgerDeviceModel(id: "apex", productName: name ?? "Ledger Nano Gen5")
            default:
                ApiLedgerDeviceModel(id: "nanoX", productName: name ?? "Unknown model")
            }
            await callback(model); return
        } catch {
            await callback(nil); return
        }
    }
    
    public func disconnect() async throws {
        #if DEBUG
        if FakeLedger.isEnabled {
            FakeLedger.stopConnection()
            connectedIdentifier = nil
            ledgerInfo = nil
            return
        }
        #endif
        guard bleTransport.isConnected else { return }
        try await bleTransport.disconnect()
        connectedIdentifier = nil
        ledgerInfo = nil
    }
}

/// The answer to a request to the device, once it comes
@MainActor
private final class DeviceAnswer<T> {
    var result: Result<T, any Error>?
}
