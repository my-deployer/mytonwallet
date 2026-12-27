import Foundation
import WalletCore
import WalletContext

private let log = Log("AirStartupCoordinator")

@MainActor
final class AirStartupCoordinator {
    private let lockCoordinator: AirAppLockCoordinator

    private var bridgeIsReady = false
    private var walletCoreDataReady = false
    private var didResolveInitialRoute = false
    private var didStartAccountActivation = false
    private var accountActivationTask: Task<Void, Never>?

    init(lockCoordinator: AirAppLockCoordinator) {
        self.lockCoordinator = lockCoordinator
    }

    func beginLaunch() {
        StartupTrace.mark("splashVM.startApp")
        walletCoreDataReady = false
        didResolveInitialRoute = false
        didStartAccountActivation = false
        accountActivationTask?.cancel()
        accountActivationTask = nil
        lockCoordinator.beginLaunchUnlockIfNeeded()
    }

    func bridgeDidBecomeReady() {
        StartupTrace.mark("splash.bridge.ready")
        bridgeIsReady = true
        lockCoordinator.bridgeDidBecomeReady()
        Task {
            if let appVersion = try? await Api.getEnvironmentVariables().appVersion {
                SdkAppVersion.save(appVersion)
            }
        }
        activateCurrentAccountIfPossible()
    }

    func walletCoreBootstrapDidFinish() {
        StartupTrace.mark("splash.walletCoreData.ready")
        walletCoreDataReady = true
        resolveInitialRouteIfPossible()
        activateCurrentAccountIfPossible()
    }

    func restart() {
        StartupTrace.mark("splash.startApp.restart")
        didResolveInitialRoute = false
        resolveInitialRouteIfPossible()
    }

    func resolveInitialRouteIfPossible() {
        guard walletCoreDataReady, !didResolveInitialRoute else { return }
        if AccountStore.needsStartupSelectionRetry {
            // The lock waits for a route before dismissing. Keep recovery out of the
            // accessibility tree until the launch unlock has completed.
            lockCoordinator.markInitialRouteReady()
            guard lockCoordinator.isAppUnlocked else { return }
            didResolveInitialRoute = true
            RootStateCoordinator.shared.showWalletSelectionFailure { [weak self] in
                guard let self, self.lockCoordinator.isAppUnlocked else { return }
                Task { @MainActor in
                    await AccountStore.retryStartupSelection()
                    self.didResolveInitialRoute = false
                    self.resolveInitialRouteIfPossible()
                    self.activateCurrentAccountIfPossible()
                }
            }
            return
        }
        didResolveInitialRoute = true
        // The lock has its own window, so the wallet can install its root immediately.
        if preferredStartupAccountId() == nil {
            StartupTrace.mark("splash.navigateToIntro")
            AppActions.transitionToRootState(.intro, animationDuration: 0.5)
        } else {
            StartupTrace.mark("splash.navigateToHome")
            AppActions.transitionToRootState(.active, animationDuration: 0.2)
        }
        lockCoordinator.markInitialRouteReady()
    }

    private func activateCurrentAccountIfPossible() {
        guard walletCoreDataReady, bridgeIsReady, !didStartAccountActivation else { return }
        guard AccountStore.account != nil else { return }
        StartupTrace.beginInterval("splashVM.activateAccount")
        StartupTrace.mark("splashVM.activateAccount.begin")
        guard AccountStore.activateStartupAccount() != nil else {
            StartupTrace.endInterval("splashVM.activateAccount", details: "result=cancelled")
            return
        }
        didStartAccountActivation = true
        StartupTrace.mark("splashVM.activateAccount.success")
        StartupTrace.endInterval("splashVM.activateAccount", details: "result=success")
        accountActivationTask = Task { @MainActor in
            defer { self.accountActivationTask = nil }
            guard !Task.isCancelled else { return }
            do {
                try await AccountStore.removeAllTemporaryAccounts()
            } catch {
                log.error("failed to remove all temporary accounts: \(error, .public)")
            }
        }
    }

    private func preferredStartupAccountId() -> String? {
        AccountStore.account?.id
    }
}
