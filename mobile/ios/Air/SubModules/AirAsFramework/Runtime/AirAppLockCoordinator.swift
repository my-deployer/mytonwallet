import UIKit
import UIPasscode
import UIComponents
import WalletCore
import WalletContext

@MainActor
final class AirAppLockCoordinator: NSObject {
    private let rootStateCoordinator: RootStateCoordinator
    private var lockWindow: AppLockWindow?
    private var unlockViewController: AppLockUnlockVC? {
        lockWindow?.rootViewController as? AppLockUnlockVC
    }
    private var lockMode: AppLockUnlockVC.Mode?
    private var canAuthorizeLaunchUnlock = false
    private var canTryBiometrics = false

    private var didResolveUnlockPresentationDecision = false
    private var didRequestLaunchUnlockBiometric = false
    private var didAuthorizeLaunchUnlock = false
    private var isInitialRouteReady = false

    var onUnlock: (() -> Void)?

    private(set) var isAppUnlocked = false

    init(rootStateCoordinator: RootStateCoordinator = .shared) {
        self.rootStateCoordinator = rootStateCoordinator
        super.init()
        rootStateCoordinator.onLockedAccountsReset = { [weak self] in
            guard let self, AccountStore.accountsById.isEmpty else { return }
            self.reset()
            self.isAppUnlocked = true
        }
        NotificationCenter.default.addObserver(self, selector: #selector(willEnterForeground), name: UIApplication.willEnterForegroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(appDidBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    // UI tests: mtw://e2e-unlock (Deeplink.e2eUnlock, parsed in DEBUG builds only).
    // The passcode is entered as if typed once the lock screen takes input, within
    // 30 s of the link. A link that arrives while the app is unlocked is dropped, and
    // a pending one is dropped on unlock, so it never opens a later lock screen.
    #if DEBUG
    private var e2ePasscode: (value: String, receivedAt: Date)?
    #endif

    func e2eUnlock(passcode: String) {
        #if DEBUG
        guard !isAppUnlocked else { return }
        e2ePasscode = (passcode, Date())
        applyE2EPasscode()
        #endif
    }

    private func applyE2EPasscode() {
        #if DEBUG
        guard let pending = e2ePasscode else { return }
        guard !isAppUnlocked, Date().timeIntervalSince(pending.receivedAt) <= 30 else {
            e2ePasscode = nil
            return
        }
        if unlockViewController?.passcodeScreenView?.enterPasscodeForUITests(pending.value) == true {
            e2ePasscode = nil
        }
        #endif
    }

    private func dropE2EPasscode() {
        #if DEBUG
        e2ePasscode = nil
        #endif
    }

    func beginLaunchUnlockIfNeeded() {
        if DebugBypassLockscreen.isEnabled {
            resolveUnlockPresentationDecision(mark: "splash.afterUnlock.skipLock", result: "debugBypass")
            isAppUnlocked = true
            rootStateCoordinator.hideUnlockState()
            return
        }

        let supportsAppLock = AuthSupport.accountsSupportAppLock
        let isMigrationPending = supportsAppLock && AuthSupport.isStorageMigrationPending
        guard supportsAppLock,
              AppStorageHelper.autolockOption != .never else {
            resolveUnlockPresentationDecision(mark: "splash.afterUnlock.skipLock", result: "lockDisabled")
            isAppUnlocked = true
            rootStateCoordinator.hideUnlockState()
            return
        }

        resolveUnlockPresentationDecision(mark: "splash.afterUnlock.presentUnlock", result: "presentUnlock")
        rootStateCoordinator.transition(to: .unlock, animationDuration: nil)
        lockMode = .launch
        // The unlock hands its token to a pending migration, which runs through the bridge
        canAuthorizeLaunchUnlock = !isMigrationPending

        showLock(mode: .launch, animated: true)
        #if DEBUG
        StartupTrace.mark("splash.unlock.presented")
        #endif
        enableLaunchUnlockIfPossible()
    }

    func bridgeDidBecomeReady() {
        canAuthorizeLaunchUnlock = true
        enableLaunchUnlockIfPossible()
    }

    func markInitialRouteReady() {
        isInitialRouteReady = true
        completeLaunchUnlockIfPossible()
    }

    func lockApp(animated: Bool) {
        if DebugBypassLockscreen.isEnabled {
            reset()
            isAppUnlocked = true
            return
        }

        guard AuthSupport.accountsSupportAppLock else { return }
        guard lockMode == nil else { return }

        isAppUnlocked = false
        lockMode = .app
        // Cover the wallet before awaiting the SDK, even when a sheet is mid-transition.
        let window = showLock(mode: .app, animated: animated)
        SuccessToastOverlay.dismiss()
        OperationToastController.shared.hide(animated: false)
        OperationResultToasts.shared.hide()
        rootStateCoordinator.transition(to: .unlock, animationDuration: nil)

        Task { await WalletCoreAddons.appDidLock() }
        Task { [weak self, weak window] in
            await AuthSupport.invalidateSessions()
            guard let self, let window, self.lockWindow === window else { return }
            self.unlockViewController?.passcodeScreenView.isUserInteractionEnabled = true
            self.tryBiometricsIfPossible()
            self.applyE2EPasscode()
        }
    }

    /// The passcode screen shows at once, and takes input when the caller lets it authorize
    @discardableResult
    private func showLock(mode: AppLockUnlockVC.Mode, animated: Bool) -> AppLockWindow {
        let window = AppLockWindow(over: AirLauncher.window)
        let unlockVC = AppLockUnlockVC(
            mode: mode,
            onDone: { [weak self, weak window] enclaveToken in
                AuthSupport.runSecretMigrationsIfPending(enclaveToken: enclaveToken)
                guard let self, let window, self.lockWindow === window else { return }
                if mode == .launch {
                    self.didAuthorizeLaunchUnlock = true
                    self.completeLaunchUnlockIfPossible()
                } else {
                    self.finishUnlock()
                }
            },
            onSignOutRequested: { [weak self, weak window] in
                guard let self, let window, self.lockWindow === window else { return }
                try await AccountStore.resetAccounts()
            }
        )
        unlockVC.loadViewIfNeeded()
        unlockVC.passcodeScreenView.isUserInteractionEnabled = false
        lockWindow = window
        window.show(unlockVC)
        if animated {
            // The wallet can install its root during a launch, so the window stays opaque and only its content fades
            let fadingView: UIView = mode == .launch ? unlockVC.view : window
            fadingView.alpha = 0
            UIView.animate(withDuration: 0.2) { fadingView.alpha = 1 }
        }
        return window
    }

    func reset() {
        lockWindow?.hide()
        lockWindow = nil
        lockMode = nil
        canAuthorizeLaunchUnlock = false
        canTryBiometrics = false
        didResolveUnlockPresentationDecision = false
        didRequestLaunchUnlockBiometric = false
        didAuthorizeLaunchUnlock = false
        isInitialRouteReady = false
        isAppUnlocked = false
        dropE2EPasscode()
        rootStateCoordinator.hideUnlockState()
    }

    private func completeLaunchUnlockIfPossible() {
        guard lockMode == .launch else { return }
        guard didAuthorizeLaunchUnlock, isInitialRouteReady else { return }

        StartupTrace.mark("splash.afterUnlock.completed")
        didAuthorizeLaunchUnlock = false
        finishUnlock()
    }

    private func finishUnlock() {
        guard let window = lockWindow else { return }
        UIView.animate(withDuration: 0.2) {
            window.alpha = 0
        } completion: { [weak self] _ in
            guard let self, self.lockWindow === window else { return }
            window.hide()
            self.lockWindow = nil
            self.lockMode = nil
            self.rootStateCoordinator.hideUnlockState()
            self.isAppUnlocked = true
            self.dropE2EPasscode()
            self.onUnlock?()
        }
    }

    private func resolveUnlockPresentationDecision(mark: String, result: String) {
        guard !didResolveUnlockPresentationDecision else { return }
        didResolveUnlockPresentationDecision = true
        StartupTrace.mark(mark)
        StartupTrace.endInterval("startup.toPresentUnlock", details: "result=\(result)")
    }

    private func enableLaunchUnlockIfPossible() {
        #if DEBUG
        // A launch whose keypad never takes taps stops at one of the guards below, so the log names the state each one checks
        let checkState = [
            "lockMode=\(String(describing: lockMode))",
            "requested=\(didRequestLaunchUnlockBiometric)",
            "canAuthorize=\(canAuthorizeLaunchUnlock)",
            "hasUnlockVC=\(unlockViewController != nil)",
            "unlocked=\(isAppUnlocked)",
            "appState=\(UIApplication.shared.applicationState.rawValue)",
        ]
        StartupTrace.mark("splash.unlock.enableCheck", details: checkState.joined(separator: " "))
        #endif
        guard lockMode == .launch else { return }
        guard !didRequestLaunchUnlockBiometric, canAuthorizeLaunchUnlock else { return }
        guard let unlockViewController, !isAppUnlocked else { return }
        unlockViewController.passcodeScreenView.isUserInteractionEnabled = true
        applyE2EPasscode()
        guard UIApplication.shared.applicationState == .active else { return }
        didRequestLaunchUnlockBiometric = true
        StartupTrace.markOnce("splash.biometric.begin")
        unlockViewController.tryBiometric()
    }

    private func tryBiometricsIfPossible() {
        guard lockMode == .app, UIApplication.shared.applicationState == .active else { return }
        guard canTryBiometrics else { return }
        // `lockApp` holds input back until the previous sessions have ended
        guard let unlockViewController, unlockViewController.passcodeScreenView.isUserInteractionEnabled else { return }

        canTryBiometrics = false
        unlockViewController.tryBiometric()
    }

    @objc
    private func appDidBecomeActive() {
        if lockMode == .launch {
            enableLaunchUnlockIfPossible()
        } else {
            tryBiometricsIfPossible()
        }
    }

    @objc
    private func willEnterForeground() {
        canTryBiometrics = true
        if lockMode == .app {
            unlockViewController?.passcodeScreenView?.fadeIn()
        }
    }
}
