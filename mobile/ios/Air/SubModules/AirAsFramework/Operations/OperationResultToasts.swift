import SwiftNavigation
import UIComponents
import UIKit
import WalletContext
import WalletCore

/// Tells how a long operation or a Futures order of the current wallet ended when nothing on screen follows it, both one
/// the user just confirmed and one left running while the user went elsewhere: a toast at the bottom with the result,
/// which opens the operation and hides by itself. An operation whose next step signs asks for it the same way.
@MainActor final class OperationResultToasts {
    static let shared = OperationResultToasts()

    private var observation: ObserveToken?
    private var orderObservation: ObserveToken?
    private var orderEnds = PerpsOrderEnds()
    /// The state each operation was last seen in. An operation the app sees for the first time, as after a launch, has
    /// no earlier state, so an end it reached meanwhile makes no toast.
    private var states: [String: ApiOperation] = [:]
    /// The operations whose end a toast told, so each end is told once
    private var toldIds: Set<String> = []
    /// The last result told, which the next one waits for, so each keeps its time on screen
    private var lastToast: Task<Void, Never>?
    /// The operations whose toasts the user put away by acting on their banners, so one waiting for its turn shows no more
    private var dismissedIds: Set<String> = []
    /// The operation of the toast on screen and the screen that shows it, which a lock or leaving the app takes away
    private var shown: (id: String, token: UUID)?
    private weak var shownScreen: WViewController?
    private var backgroundObserver: (any NSObjectProtocol)?

    private init() {}

    /// Whether the app is on screen and unlocked, the only time a result shows or opens
    static var isAppShown: Bool {
        UIApplication.shared.applicationState == .active && AirLauncher.isAppUnlocked
    }

    func start() {
        guard observation == nil else { return }
        // The toast belongs to the moment; leaving the app puts it away
        backgroundObserver = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification,
                                                                    object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.hide() }
        }
        observation = observe { [weak self] in
            let operations = OperationsStore.shared.operations.values.flatMap { $0 }
            guard let self else { return }
            update(operations)
        }
        orderObservation = observe { [weak self] in
            let orders = PerpsStore.shared.operations
            let accountId = AccountStore.currentAccountId
            guard let self else { return }
            for order in orderEnds.take(from: orders, accountId: accountId) { tell(order) }
        }
    }

    private func tell(_ order: ApiPerpsOperation) {
        guard let operation = ApiOperation(ended: order),
              let data = OperationDisplayAdapter.make(operation, hidesAmounts: AppStorageHelper.isSensitiveDataHidden) else { return }
        tell(id: order.id, data: data, operation: operation, open: {
            guard let presenter = topViewController() else { return }
            PerpsCoordinator(accountId: order.accountId)
                .presentReceipt(PerpsStore.shared.operations[order.id] ?? order, from: presenter)
        })
    }

    private func update(_ operations: [ApiOperation]) {
        let previous = states
        states = Dictionary(operations.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let isActive = UIApplication.shared.applicationState == .active
        for operation in operations {
            guard let earlier = previous[operation.id],
                  earlier.state != operation.state || earlier.isOutcomePending != operation.isOutcomePending else { continue }
            if operation.state == .needsAuthorization {
                askToFinish(operation, isActive: isActive)
                continue
            }
            // A Live Activity tells the end in the background. An operation the user cleared before it ended makes no
            // toast.
            guard isActive, operation.accountId == AccountStore.currentAccountId, Self.isUnderWay(earlier),
                  !Self.isUnderWay(operation), operation.state != .cancelled,
                  let data = OperationDisplayAdapter.make(operation, hidesAmounts: AppStorageHelper.isSensitiveDataHidden)
            else { continue }
            let id = operation.id
            tell(id: id, data: data, open: { AppActions.showOperation(id: id) })
        }
    }

    /// Asks once each time the current wallet's operation comes to a step that signs, with a toast that opens its
    /// confirmation while the app is active. Its banner keeps the button.
    private func askToFinish(_ operation: ApiOperation, isActive: Bool) {
        guard let data = OperationDisplayAdapter.make(operation, hidesAmounts: AppStorageHelper.isSensitiveDataHidden) else {
            return
        }
        let id = operation.id
        guard isActive, operation.accountId == AccountStore.currentAccountId else { return }
        // Its banner keeps the action beside the toast
        present(id: id, icon: .needsAction, message: data.title, detail: data.status, haptic: .lightTap,
                holdsBanner: false, shouldShow: {
                    OperationsStore.shared.operation(id: id)?.state == .needsAuthorization
                }, open: { AppActions.showOperation(id: id) })
    }

    /// Tells the end once. `operation` is for one `OperationsStore` doesn't have.
    func tell(id: String, data: OperationDisplayData, operation: ApiOperation? = nil, open: @escaping @MainActor () -> Void) {
        let isCompleted = data.phase == .completed
        guard isCompleted || data.phase == .failed, toldIds.insert(id).inserted else { return }
        // One whose outcome is unknown reads as its banner does, as while it ran, with where to look
        let isOutcomeUnknown = data.isOutcomeUnknown
        // A Futures order or withdrawal that went through shows the token it was about, as the toast after the
        // confirmation does
        let operation = operation ?? OperationsStore.shared.operation(id: id)
        let isPerpsOrder = operation.map(OperationDisplayAdapter.isPerpsOrder) == true
        let token = isCompleted && isPerpsOrder ? data.image : nil
        let icon: ToastIcon = isOutcomeUnknown ? .needsAction : token.map { .token($0) } ?? .outcome(isSuccess: isCompleted)
        // Two lines, as the toast after a confirmation: what happened, and what it was about
        let lines = isOutcomeUnknown ? nil : operation.flatMap {
            OperationDisplayAdapter.makePerpsResultLines($0, hidesAmounts: AppStorageHelper.isSensitiveDataHidden)
        }
        present(id: id, icon: icon,
                message: lines?.message ?? data.title,
                // Other operations tell what a completed one was about, and where the funds of a failed one are, as
                // their banners do
                detail: lines?.detail ?? [isCompleted ? data.subtitle : data.status].first { !$0.isEmpty },
                haptic: isCompleted ? .success : isOutcomeUnknown ? .lightTap : .error,
                // One that failed, or whose outcome is unknown, keeps its banner beside the toast, with its Retry or
                // where to look, as does a close filled in part, with Close the Rest, as on Android and Classic
                holdsBanner: isCompleted && !data.leavesPositionOpen,
                isDone: isCompleted, open: open)
    }

    /// Shows a toast about the operation after the one before it, once the app is on screen and unlocked, unless a screen
    /// on top follows the operation itself. The operation's banner waits from now until the toast goes, or until it turns
    /// out the toast won't show.
    private func present(id: String, icon: ToastIcon, message: String, detail: String? = nil, haptic: HapticType,
                         holdsBanner: Bool = true,
                         isDone: Bool = false, shouldShow: @escaping @MainActor () -> Bool = { true },
                         open: @escaping @MainActor () -> Void) {
        // A new toast of the operation tells something the banner didn't when the user acted on it
        dismissedIds.remove(id)
        if holdsBanner { OperationsPresentation.shared.beginToast(operationId: id) }
        let token = UUID()
        // Once the toast leaves the screen, or turns out not to show, it releases its banner and is no longer the one shown
        let onHide = { [weak self] in
            MainActor.assumeIsolated {
                if holdsBanner { OperationsPresentation.shared.endToast(operationId: id) }
                if self?.shown?.token == token { self?.shown = nil }
            }
        }
        lastToast = Task { [previous = lastToast, accountId = AccountStore.currentAccountId] in
            await previous?.value
            // The toast after a confirmation covers the place of this one
            await SuccessToastOverlay.waitUntilGone()
            // A result waits while the app is away or locked
            while !Self.isAppShown, !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(500))
            }
            let screen = topWViewController()
            guard Self.isAppShown, AccountStore.currentAccountId == accountId, shouldShow(), !dismissedIds.contains(id),
                  (screen as? any OperationFollowingScreen)?.followedOperationId != id else {
                onHide()
                return
            }
            Haptics.play(haptic)
            // A tap as the app locks opens nothing over the lock screen
            let toast = ToastConfig(id: id, icon: icon, message: message, detail: detail, opensDetails: true, isDone: isDone,
                                    action: { if Self.isAppShown { open() } }, onHide: onHide)
            self.shown = (id, token)
            self.shownScreen = screen
            screen?.showToast(toast)
            try? await Task.sleep(for: .seconds(toast.duration))
            // A presented toast releases its own banner once its content has left the screen.
            if screen == nil { onHide() }
        }
    }

    /// Puts the operation's toast away, also one waiting for its turn, once the user acts on the operation's banner, which
    /// tells the same
    func dismiss(operationId id: String) {
        dismissedIds.insert(id)
        if shown?.id == id { hide() }
    }

    /// Takes away the toast on screen, as when the app locks or goes to the background. The toasts waiting for their turn
    /// show only once the app is on screen and unlocked again.
    func hide() {
        guard let shown else { return }
        self.shown = nil
        shownScreen?.toastController.hideToast(id: shown.id)
    }

    /// Running on its own, or waiting for the user to continue it
    private static func isUnderWay(_ operation: ApiOperation) -> Bool {
        !operation.isFinished && !operation.isStopped
    }
}
