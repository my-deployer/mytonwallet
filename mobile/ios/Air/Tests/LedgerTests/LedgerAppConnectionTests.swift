import BleTransport
import Testing
import WalletContext
import WalletCore
@testable import Ledger

@MainActor
struct LedgerAppConnectionTests {
    @Test(arguments: [
        BleStatusError.userRejected(status: "5501"),
        .appNotAvailableInDevice(status: "6807"),
        .unknown(status: "6700"),
    ])
    func terminalDeviceErrorsDoNotRepeatTheOpenRequest(_ error: BleStatusError) async {
        var attempts = 0
        do {
            try await withRetries(4) {
                attempts += 1
                throw error
            } handleError: {
                try LedgerFlowController.handleAppConnectionError($0)
            }
            Issue.record("Expected the device error")
        } catch let received as BleStatusError {
            #expect(received == error)
        } catch {
            Issue.record("Unexpected error: \(error)")
        }
        #expect(attempts == 1)
    }

    @Test
    func lockedDeviceCanSucceedAfterUnlocking() async throws {
        var attempts = 0
        try await withRetries(4) {
            attempts += 1
            if attempts == 1 {
                throw BleStatusError.deviceLocked(status: "5515")
            }
        } handleError: {
            try LedgerFlowController.handleAppConnectionError($0)
        }
        #expect(attempts == 2)
    }

    @Test
    func appInfoErrorsShowAnActionInsteadOfParserDiagnostics() {
        func message(_ error: Error) -> String {
            LedgerFlowController.appConnectionErrorMessage(error, chain: .ton)
        }
        #expect(message(BleStatusError.formatNotSupported(status: "9000")) == "Unlock it and open the TON App")
        #expect(message(BleStatusError.deviceLocked(status: "5515")) == "Unlock it and open the TON App")
        #expect(message(BleStatusError.appNotAvailableInDevice(status: "6807")) == "Install the TON App on your Ledger and try again.")
        #expect(message(BleStatusError.userRejected(status: "5501")) == lang("Canceled by the user"))
        #expect(message(BleTransportError.readError(description: "disconnected")) == lang("$ledger_connection_broken"))
    }

    /// A chain of a standard is signed by the app of the standard, such as Base by the Ethereum app
    @Test
    func appErrorsNameTheLedgerAppOfTheOperationChain() {
        #expect(LedgerFlowController.appConnectionErrorMessage(LedgerError.appNotOpen, chain: .solana)
            == "Unlock it and open the Solana App")
        #expect(LedgerFlowController.appConnectionErrorMessage(LedgerError.appNotOpen, chain: .base)
            == "Unlock it and open the Ethereum App")
        #expect(LedgerFlowController.appConnectionErrorMessage(BleStatusError.appNotAvailableInDevice(status: "6807"), chain: .base)
            == "Install the Ethereum App on your Ledger and try again.")
        #expect(LedgerFlowController.appConnectionErrorMessage(ApiAnyDisplayError.hardwareOutdated, chain: .base)
            == "This action is not supported by your version of the Ledger Ethereum App. Please update it using Ledger Live.")
    }
}
