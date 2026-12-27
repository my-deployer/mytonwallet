//
//  AirLauncher.swift
//  AirAsFramework
//
//  Created by Sina on 9/5/24.
//

import Foundation
import UIKit
import UIAgent
import UIComponents
import WalletCore
import WalletContext
import WalletKeychain
import GRDB
import Dependencies


private let log = Log("AirLauncher")

private let firstLaunchDateKey = "firstLaunchDate"
private let firstLaunchVersionKey = "firstLaunchVersion"
private let lastLaunchDateKey = "lastLaunchDate"
private let lastLaunchVersionKey = "lastLaunchVersion"


@MainActor
public class AirLauncher {
    private(set) static var window: WWindow!
    // Long-lived: queues incoming deeplinks/notifications/system actions until the wallet
    // is ready and unlocked, including those arriving before `soarIntoAir` has run.
    private static let runtimeCoordinator = AirRuntimeCoordinator()
    static var isAppUnlocked: Bool { runtimeCoordinator.isAppUnlocked }

    private static var db: (any DatabaseWriter)?
    private static var hasStartedDeferredLaunch = false
    private static var isLaunching = false
    private static var walletKeysRetryObservers: [any NSObjectProtocol] = []
    private static var pushRegistrationObserver: (any NSObjectProtocol)?
    static var pendingPushToken: String? = nil
    /// A token FCM issued before the wallets loaded, when no registration's token waits beside it
    private static var pendingRefreshedPushToken: String? = nil
    static var appUnlocked = false
    private static var hasStartedWalletCore = false
    public private(set) static var isFirstLaunch = false

    public static func recordLaunchMetadata() {
        let defaults = UserDefaults.standard
        if defaults.object(forKey: firstLaunchDateKey) as? Date == nil {
            log.info("firstLaunchDate key not found")
            defaults.set(Date(), forKey: firstLaunchDateKey)
            defaults.set(appVersion, forKey: firstLaunchVersionKey)
            isFirstLaunch = true
        }
        defaults.set(Date(), forKey: lastLaunchDateKey)
        defaults.set(appVersion, forKey: lastLaunchVersionKey)
    }

    public static func launch(window: WWindow) {
        WalletCoreData.configureImageCache()
        WTypography.configureDependentComponents()
        AirLauncher.window = window
        window.onShake = { [weak window] in
            guard let window else { return }
            AirShake.handleShake(in: window, isAppUnlocked: runtimeCoordinator.isAppUnlocked)
        }
        StartupTrace.mark("airLauncher.window.set")
        installRootViewControllerIfNeeded()
        Task(priority: .userInitiated) {
            await soarIntoAir()
        }
    }

    static func installRootViewControllerIfNeeded() {
        guard let window else { return }
        RootStateCoordinator.shared.installAsRootViewController(on: window, animationDuration: nil)
    }

    static func soarIntoAir() async {
        // Try Again and the retry notifications can ask for a launch at the same moment
        guard !isLaunching else { return }
        isLaunching = true
        defer { isLaunching = false }
        log.info("soarIntoAir")
        StartupTrace.beginInterval("airLauncher.soarIntoAir")
        StartupTrace.mark("airLauncher.soarIntoAir.begin")
        AgentV2LegacyWidgetCleanup.run()
        hasStartedWalletCore = false
        hasStartedDeferredLaunch = false
        appUnlocked = false
        runtimeCoordinator.reset()
        RootStateCoordinator.shared.reset()
        installRootViewControllerIfNeeded()
        stopWaitingForWalletKeys()
        AddonLoader.installBundledAddons()

        do {
            try await migrateWalletKeychain()
        } catch {
            StartupTrace.endInterval("airLauncher.soarIntoAir", details: "result=failed.keychainMigration")
            await presentStartupFailure(error, phase: .databaseBootstrap)
            return
        }

        #if DEBUG
        await E2EWalletSession.seedIfRequested()
        #endif

        let launchPreparation: DatabaseBootstrapResult
        do {
            launchPreparation = try await DatabaseBootstrap.prepare()
        } catch {
            await migrationTelemetry?.resolveScan(with: nil)
            StartupTrace.endInterval("airLauncher.soarIntoAir", details: "result=failed.bootstrap")
            await presentStartupFailure(error, phase: .databaseBootstrap)
            return
        }
        await migrationTelemetry?.resolveScan(with: launchPreparation.walletEvidence)
        let db = launchPreparation.db
        self.db = db
        WalletCore.db = db

        configureAppActions()
        StartupTrace.mark("airLauncher.appActions.configured")
        AppStorageHelper.reset()
        StartupTrace.mark("airLauncher.appStorage.reset")
        do {
            try await WalletCoreData.startMinimal(
                db: db,
                bootstrapAccountCountHint: launchPreparation.databaseAccountCount
            )
        } catch {
            StartupTrace.endInterval("airLauncher.soarIntoAir", details: "result=failed.walletCoreMinimal")
            await presentStartupFailure(error, phase: .walletCoreBootstrap)
            return
        }
        StartupTrace.mark("airLauncher.walletCoreData.minimal.end")

        if isFirstLaunch, !AccountStore.needsStartupSelectionRetry, AccountStore.accountsById.isEmpty,
           launchPreparation.shouldDeletePreviousInstallAccountsOnFirstLaunch {
            log.info("Deleting accounts from previous install")
            KeychainHelper.deleteAccountsFromPreviousInstall()
        }

        UIView.setAnimationsEnabled(AppStorageHelper.animations)

        let nightMode = AppStorageHelper.activeNightMode
        window?.overrideUserInterfaceStyle = nightMode.userInterfaceStyle
        installCurrentAccountTheme()
        window?.updateTheme()
        StartupTrace.mark("airLauncher.theme.ready", details: "nightMode=\(String(describing: nightMode)) animations=\(AppStorageHelper.animations)")

        let runtimeCoordinator = self.runtimeCoordinator
        runtimeCoordinator.beginLaunch()
        DispatchQueue.main.async {
            runtimeCoordinator.start()
        }
        Task { @MainActor in
            await finishDeferredLaunch()
        }
        StartupTrace.mark("airLauncher.window.rootSet")

        if self.window?.isHidden == true {
            self.window?.makeKeyAndVisible()
        }
        StartupTrace.mark("airLauncher.window.visible")
        StartupTrace.endInterval("airLauncher.soarIntoAir")
    }

    private static let migrationTelemetry = MigrationTelemetry.shared.map { telemetry in
        NotificationCenter.default.addObserver(
            forName: WalletKeychainMigration.reportDidChangeNotification, object: nil, queue: nil
        ) { notification in
            guard let report = notification.object as? WalletKeychainMigrationReport else { return }
            Task { await telemetry.biometricChanged(report) }
        }
        NotificationCenter.default.addObserver(
            forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil
        ) { _ in
            Task { await telemetry.active() }
        }
        return telemetry
    }

    private static func migrateWalletKeychain() async throws {
        let isAvailable = UIApplication.shared.isProtectedDataAvailable
        let telemetry = migrationTelemetry
        StartupTrace.mark("airLauncher.keychainMigration.begin")
        let report = try await Task.detached(priority: .userInitiated) {
            let attempt = await telemetry?.begin()
            do {
                // While locked a search can come back empty for records that exist.
                guard isAvailable else { throw WalletKeychainMigrationError.keychainLocked }
                let report = try KeychainHelper.migrateToWalletAccessGroup()
                if let attempt {
                    await telemetry?.scanned(report, for: attempt)
                }
                return report
            } catch {
                if let attempt {
                    await telemetry?.finish(attempt, with: .failure(error))
                }
                throw error
            }
        }.value
        StartupTrace.mark("airLauncher.keychainMigration.end", details: "state=\(report?.state.rawValue ?? "skipped")")
    }

    /// A lock ends with the unlock. A lock status on an unlocked device has another cause, which a retry at
    /// once would meet again, so that retry waits for the app to return to the foreground. The return also
    /// covers an unlock whose notification the app missed.
    private static func retryWhenWalletKeysMayBeReachable(isProtectedDataAvailable: Bool) {
        var notifications = [UIApplication.willEnterForegroundNotification]
        if !isProtectedDataAvailable {
            notifications.append(UIApplication.protectedDataDidBecomeAvailableNotification)
        }
        walletKeysRetryObservers = notifications.map { notification in
            NotificationCenter.default.addObserver(forName: notification, object: nil, queue: .main) { _ in
                Task { @MainActor in
                    await soarIntoAir()
                }
            }
        }
    }

    private static func stopWaitingForWalletKeys() {
        for observer in walletKeysRetryObservers {
            NotificationCenter.default.removeObserver(observer)
        }
        walletKeysRetryObservers = []
    }

    static func finishDeferredLaunch() async {
        guard !hasStartedDeferredLaunch else { return }
        guard let db else { return }
        hasStartedDeferredLaunch = true

        do {
            try await WalletCoreData.startDeferred(db: db)
        } catch {
            hasStartedDeferredLaunch = false
            await presentStartupFailure(error, phase: .walletCoreBootstrap)
            return
        }
        StartupTrace.mark("airLauncher.walletCoreData.start.end")
        hasStartedWalletCore = true
        Task { await migrationTelemetry?.didInitialize() }
        if let pendingPushToken {
            AccountStore.didRegisterForPushNotifications(userToken: pendingPushToken)
            self.pendingPushToken = nil
        }
        if let pendingRefreshedPushToken {
            AccountStore.didRefreshPushToken(pendingRefreshedPushToken)
            self.pendingRefreshedPushToken = nil
        }
        installCurrentAccountTheme()
        window?.updateTheme()

        Task { @MainActor in
            await registerForPushNotificationsIfPermitted()
        }
        AccountStore.retryPendingNotifications()
        // The user may allow notifications in the system's settings, and the clearing of a reset may wait for a
        // connection. A scene that connects again launches again in the same process, which keeps the first observer.
        if pushRegistrationObserver == nil {
            pushRegistrationObserver = NotificationCenter.default.addObserver(
                forName: UIApplication.willEnterForegroundNotification,
                object: nil,
                queue: .main
            ) { _ in
                AccountStore.retryPendingNotifications()
                guard AccountStore.shouldRegisterForPushNotifications else { return }
                Task { @MainActor in
                    await registerForPushNotificationsIfPermitted()
                }
            }
        }
        StartupTrace.mark("airLauncher.remoteNotifications.requested")
        await runtimeCoordinator.walletCoreBootstrapDidFinish()
    }

    private static func presentStartupFailure(_ error: any Error, phase: StartupFailurePhase) async {
        hasStartedDeferredLaunch = false
        hasStartedWalletCore = false
        // Read on the main thread right before observing, so the unlock notification cannot slip in between
        let isProtectedDataAvailable = UIApplication.shared.isProtectedDataAvailable
        if StartupFailureClassifier.hasKeychainLockStatus(error) {
            retryWhenWalletKeysMayBeReachable(isProtectedDataAvailable: isProtectedDataAvailable)
        }
        await StartupFailureManager.handle(error, phase: phase, isProtectedDataAvailable: isProtectedDataAvailable) {
            Task { @MainActor in
                await AirLauncher.soarIntoAir()
            }
        }
        // A failed bootstrap cannot finish launch authorization. Reveal only the installed retry screen.
        if RootStateCoordinator.shared.rootHostViewController.baseRootState == .startupFailure {
            runtimeCoordinator.reset()
        }
    }

    private static func installCurrentAccountTheme() {
        let accountId = AccountStore.accountId ?? ""
        @Dependency(\.accountSettings) var _accountSettings
        let activeColorTheme = _accountSettings.for(accountId: accountId).accentColorIndex
        changeThemeColors(to: activeColorTheme)
        StartupTrace.mark("airLauncher.theme.account.ready", details: "accent=\(String(describing: activeColorTheme))")
    }

    public static func setAppIsFocused(_ isFocused: Bool) {
        Task {
            try? await Api.setIsAppFocused(isFocused)
        }
    }

    public static func handle(url: URL) {
        _ = runtimeCoordinator.handle(url: url)
    }

    public static func handle(notification: UNNotification) {
        runtimeCoordinator.handle(notification: notification)
    }

    /// Handles a push that reaches the app rather than the user: the one without an alert that wakes the app, so that a
    /// long operation takes its step by itself
    public static func handleRemoteNotification(userInfo: [AnyHashable: Any]) async -> UIBackgroundFetchResult {
        guard let operationId = OperationPush.wake.operationId(in: userInfo) else { return .noData }
        return await OperationPushController.shared.wake(
            operationId: operationId,
            isWalletReady: runtimeCoordinator.isWalletReady,
            isAppUnlocked: runtimeCoordinator.isAppUnlocked
        )
    }

    public static func handle(systemAction: AirSystemAction) {
        runtimeCoordinator.handle(systemAction: systemAction)
    }

    public static func didRegisterForPushNotifications(userToken: String) {
        guard hasStartedWalletCore else {
            pendingPushToken = userToken
            // The registration's token is the newest
            pendingRefreshedPushToken = nil
            return
        }
        AccountStore.didRegisterForPushNotifications(userToken: userToken)
    }

    /// A token FCM issued while the app runs. One issued before the wallets load waits for them, as a registration's does,
    /// and the newest of the two goes: a registration that waits takes the refreshed token in its place.
    public static func didRefreshPushToken(_ userToken: String) {
        guard hasStartedWalletCore else {
            if pendingPushToken != nil {
                pendingPushToken = userToken
            } else {
                pendingRefreshedPushToken = userToken
            }
            return
        }
        AccountStore.didRefreshPushToken(userToken)
    }

    static func lockApp(animated: Bool) {
        runtimeCoordinator.lockApp(animated: animated)
    }
}
