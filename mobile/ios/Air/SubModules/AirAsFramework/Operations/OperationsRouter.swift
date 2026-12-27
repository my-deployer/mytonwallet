import ProtectedAction
import UIComponents
import UIKit
import UISwap
import UIToken
import WalletContext
import WalletCore

/// Opens what a long operation's toast or card leads to, and continues an operation that waits for the user. Acting on
/// an operation, as on its banner, puts its result toast away, which tells the same.
@MainActor final class OperationsRouter {
    static let shared = OperationsRouter()

    private init() {}

    /// An operation that waits for authorization asks for it; any other opens its details
    func show(operationId: String) {
        OperationResultToasts.shared.dismiss(operationId: operationId)
        guard let operation = OperationsStore.shared.operation(id: operationId), let presenter = topViewController() else { return }
        if operation.state == .needsAuthorization {
            finish(operation, from: presenter)
        } else if OperationDisplayAdapter.isPerpsOrder(operation) {
            PerpsCoordinator(accountId: operation.accountId).showRecordedOperation(operation, from: presenter)
        } else if operation.state == .completed, let order = operation.futuresRouteOrder?.order {
            // The market shows the position the order opened or added to
            AppActions.showPerpsMarket(accountId: operation.accountId, assetId: order.assetId)
        } else if OperationDisplayAdapter.isSwapRoute(operation) || OperationDisplayAdapter.isFuturesRouteOrder(operation) {
            SwapRouteFlows.showProgress(operation)
        } else {
            OperationAddons.addon(for: operation)?.showDetails(operation, presenter)
        }
    }

    /// Finishes an operation that waits for authorization, and clears one that stopped
    func `continue`(operationId: String) {
        OperationResultToasts.shared.dismiss(operationId: operationId)
        guard let operation = OperationsStore.shared.operation(id: operationId) else { return }
        if operation.state == .needsAuthorization {
            #if DEBUG
            // A sample, which the SDK has no record of to resume, completes at once
            if OperationSamples.isSample(id: operationId) {
                OperationSamples.complete(operation)
                return
            }
            #endif
            if let presenter = topViewController() { finish(operation, from: presenter) }
            return
        }
        guard operation.isFinished || operation.state == .needsAttention else { return }
        #if DEBUG
        if OperationSamples.isSample(id: operationId) {
            OperationSamples.remove(id: operationId)
            return
        }
        #endif
        Task {
            do {
                try await OperationsStore.shared.dismiss(operation)
            } catch {
                AppActions.showError(error: error)
            }
        }
    }

    /// Makes an operation that stopped again: an order comes up in its form over its market or position, filled in as it
    /// was, or as the review of the close, a swap route opens the swap form with its pair and amount, and an add-on opens
    /// its own place. A withdrawal, or an order that traded and only failed to send its proceeds to the wallet, opens the
    /// withdrawal of the Futures balance instead, and a close that left the rest of the position open opens the review of
    /// closing what is left. The operation is cleared once that has come up, so its banner stays while there is nothing in
    /// its place.
    func retry(operationId: String) {
        OperationResultToasts.shared.dismiss(operationId: operationId)
        let isPartialClose = OperationsStore.shared.operation(id: operationId).map(OperationDisplayAdapter.isPartialClose) == true
        guard let operation = OperationsStore.shared.operation(id: operationId),
              operation.isStopped || isPartialClose else { return }
        let clear: @MainActor () -> Void = { [self] in `continue`(operationId: operationId) }
        if OperationDisplayAdapter.isSwapRoute(operation) {
            Task {
                if await SwapRouteFlows.retry(operation) { clear() }
            }
            return
        }
        if operation.futuresRouteOrder != nil {
            if let origin = topWViewController() {
                PerpsCoordinator(accountId: operation.accountId).retryRouteOrder(operation, from: origin, onPresented: clear)
            }
            return
        }
        guard OperationDisplayAdapter.isPerpsOrder(operation), let order = operation.order else {
            if let addon = OperationAddons.addon(for: operation) {
                addon.retry(operation)
                clear()
            }
            return
        }
        let coordinator = PerpsCoordinator(accountId: operation.accountId)
        // The rest of a position a close left open closes as the position's own Close does
        if isPartialClose {
            if let origin = topWViewController() { coordinator.retryOrder(order, from: origin, onPresented: clear) }
        } else if order.kind == "withdraw" || operation.stepState("trade") == "done" {
            if let presenter = topViewController() { coordinator.showBalanceWithdrawal(from: presenter, onPresented: clear) }
        } else if let origin = topWViewController() {
            coordinator.retryOrder(order, from: origin, onPresented: clear)
        }
    }

    private func finish(_ operation: ApiOperation, from presenter: UIViewController) {
        if OperationDisplayAdapter.isPerpsOrder(operation) {
            PerpsCoordinator(accountId: operation.accountId).finishWithdrawal(operation, from: presenter)
        } else if OperationDisplayAdapter.isSwapRoute(operation) || OperationDisplayAdapter.isFuturesRouteOrder(operation) {
            SwapRouteFlows.finish(operation)
        } else {
            OperationAddons.addon(for: operation)?.finish(operation, presenter)
        }
    }
}

/// How the app continues and shows the kinds of operations add-ons start
struct OperationAddon: Sendable {
    let handles: @Sendable (ApiOperation) -> Bool
    let showDetails: @MainActor @Sendable (ApiOperation, UIViewController) -> Void
    let finish: @MainActor @Sendable (ApiOperation, UIViewController) -> Void
    /// Opens where an operation that stopped can be made again
    let retry: @MainActor @Sendable (ApiOperation) -> Void
    let liveActivityCopy: @MainActor @Sendable (ApiOperation) -> OperationLiveActivityCopy?
}

enum OperationAddons {
    static let hooks = AddonHooks<OperationAddon>()

    static func addon(for operation: ApiOperation) -> OperationAddon? {
        hooks.all.first { $0.handles(operation) }
    }
}

/// What a Live Activity shows of an operation. The title, subtitle and amount are fixed once it starts.
struct OperationLiveActivityCopy {
    var title: String
    var subtitle: String
    /// In dollars
    var amount: String
    var completedText: String
    var stepText: String
}

/// What an authorization that starts or continues a long operation returns: the operation the toast then follows
struct LongOperationResult: MfaProtectedActionResult {
    let operation: ApiOperation
    var mfaRequestHash: String? { nil }
}

extension UIViewController {
    /// Closes the sheet a confirmation took: the one it was pushed into, or the one presented over this screen
    func dismissConfirmation() {
        if presentedViewController != nil {
            dismiss(animated: true)
        } else if navigationController?.presentingViewController != nil {
            navigationController?.dismiss(animated: true)
        }
    }
}
