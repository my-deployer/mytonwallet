import UIKit
import UICreateWallet
import UIComponents
import WalletCore
import WalletContext

private let log = Log("RootStateCoordinator")

@MainActor
final class RootStateCoordinator: WalletCoreData.EventsObserver {
    static let shared = RootStateCoordinator()
    private let hostViewController = RootHostVC()
    private let layoutResolver: any RootContainerLayoutResolving = RootContainerLayoutResolver()
    private var preparedActiveRoot: UIViewController?
    private var startupFailureController: StartupFailureVC?
    var onLockedAccountsReset: (() -> Void)?
    
    private init() {
        WalletCoreData.add(eventObserver: self)
    }

    var rootHostViewController: RootHostVC {
        hostViewController
    }
    
    // Let the main run loop process events between building the toolbar, mounting the first
    // tab and laying out the wallet's initial cells. The lock still controls presentation.
    func prepareActiveRoot() async {
        guard AccountStore.account != nil,
              hostViewController.traitCollection.horizontalSizeClass == .compact else { return }
        let root = layoutResolver.buildActiveRootViewController()
        preparedActiveRoot = root
        root.loadViewIfNeeded()
        StartupTrace.mark("rootContainer.activeRoot.prepared")
        await nextRunLoop()
        guard preparedActiveRoot === root,
              let tabs = root.descendantViewController(of: TopTabsRootViewController.self) else { return }
        tabs.loadViewIfNeeded()
        StartupTrace.mark("rootContainer.activeRoot.tabsPrepared")
        await nextRunLoop()
        guard preparedActiveRoot === root, tabs.currentTabId == .wallet else { return }
        root.view.frame = hostViewController.view.bounds
        root.view.layoutIfNeeded()
        StartupTrace.mark("rootContainer.activeRoot.walletLayout")
        await nextRunLoop()
    }

    private func nextRunLoop() async {
        await withCheckedContinuation { continuation in
            RunLoop.main.perform { continuation.resume() }
        }
    }

    func transition(to rootState: AppRootState, animationDuration: Double?) {
        let rootStateName = name(for: rootState)
        StartupTrace.beginInterval("rootState.transition.\(rootStateName)")
        StartupTrace.mark("rootState.transition.begin", details: "state=\(rootStateName)")
        if rootState == .unlock {
            showUnlockState()
            StartupTrace.mark("rootState.transition.contentAttached", details: "state=\(rootStateName)")
            StartupTrace.endInterval("rootState.transition.\(rootStateName)", details: "result=done")
            return
        }

        let targetContentViewController = buildRootViewController(for: rootState)
        preparedActiveRoot = nil

        // `AirLauncher` installs the host on the scene's window before it becomes key
        hostViewController.setContentViewController(targetContentViewController, rootState: rootState, animationDuration: animationDuration)
        StartupTrace.mark("rootState.transition.contentAttached", details: "state=\(rootStateName)")
        
        if rootState != .startupFailure {
            do {
                let apiBridgeTarget = apiBridgeTargetViewController(for: hostViewController)
                try Api.bridge.moveToViewController(apiBridgeTarget)
                StartupTrace.mark("rootState.transition.bridgeMoved", details: "state=\(rootStateName)")
            } catch {
                log.fault("moveToViewController failed: bridge is nil")
            }
        }
        StartupTrace.endInterval("rootState.transition.\(rootStateName)", details: "result=done")
    }

    func showStartupFailure(_ failure: StartupFailure, onRetry: @escaping () -> Void) {
        startupFailureController = StartupFailureVC(failure: failure, onRetry: onRetry)
        transition(to: .startupFailure, animationDuration: hostViewController.currentRootState == .unlock ? nil : 0.2)
    }

    func showWalletSelectionFailure(onRetry: @escaping () -> Void) {
        let message = lang("$wallet_selection_unavailable")
        let failure = StartupFailure(
            phase: .walletCoreBootstrap,
            kind: .databaseFailure,
            title: lang("Error"),
            message: message,
            technicalCode: "walletCoreBootstrap.walletSelection",
            detailsText: message
        )
        startupFailureController = StartupFailureVC(failure: failure, onRetry: onRetry, allowsWalletRecovery: true)
        transition(to: .startupFailure, animationDuration: nil)
    }

    func installAsRootViewController(on window: UIWindow, animationDuration: Double?) {
        guard window.rootViewController !== hostViewController else { return }
        window.rootViewController = hostViewController
        if let animationDuration {
            UIView.transition(with: window, duration: animationDuration, options: [.transitionCrossDissolve]) {
            }
        }
    }

    func showUnlockState() {
        hostViewController.setUnlockPresented(true)
    }

    func hideUnlockState() {
        hostViewController.setUnlockPresented(false)
    }

    func reset() {
        hideUnlockState()
        preparedActiveRoot = nil
        hostViewController.reset()
        startupFailureController = nil
    }
    
    private func buildRootViewController(for rootState: AppRootState) -> UIViewController {
        switch rootState {
        case .intro:
            return WNavigationController(rootViewController: IntroVC(introModel: IntroModel(network: .mainnet, authMode: .requiresPasscodeSetup)))
        case .active:
            return preparedActiveRoot ?? layoutResolver.buildActiveRootViewController()
        case .unlock:
            return UIViewController()
        case .startupFailure:
            return startupFailureController ?? StartupFailureVC(
                failure: StartupFailure(
                    phase: .databaseBootstrap,
                    kind: .unknown,
                    title: lang("Error"),
                    message: "\(APP_NAME) couldn't start safely.",
                    technicalCode: "databaseBootstrap.unknown",
                    detailsText: "Technical code: databaseBootstrap.unknown"
                ),
                onRetry: {}
            )
        }
    }
    
    private func apiBridgeTargetViewController(for rootViewController: UIViewController) -> UIViewController {
        if let nc = rootViewController as? UINavigationController, let firstVC = nc.viewControllers.first {
            return firstVC
        }
        return rootViewController
    }
    
    func walletCore(event: WalletCoreData.Event) {
        switch event {
        case .accountsReset:
            WalletCoreData.removeObservers()
            WalletContextManager.delegate?.walletIsReady(isReady: false)
            let isLocked = hostViewController.currentRootState == .unlock
            transition(to: .intro, animationDuration: isLocked ? nil : 0.5)
            // Keep the lock over any old wallet sheets until UIKit has removed them.
            if isLocked {
                if hostViewController.presentedViewController != nil {
                    hostViewController.dismiss(animated: false, completion: onLockedAccountsReset)
                } else {
                    onLockedAccountsReset?()
                }
            }
        default:
            break
        }
    }

    private func name(for rootState: AppRootState) -> String {
        switch rootState {
        case .intro:
            "intro"
        case .active:
            "active"
        case .unlock:
            "unlock"
        case .startupFailure:
            "startupFailure"
        }
    }
}
