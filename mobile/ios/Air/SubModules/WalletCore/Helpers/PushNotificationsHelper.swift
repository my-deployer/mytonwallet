
import UIKit
import UserNotifications
import WalletContext

public func normalizeNotificationTxId(_ txId: String) -> String {
    guard let splitIndex = txId.firstIndex(of: ":") else {
        return txId
    }
    let prefix = txId[..<splitIndex]
    if prefix.allSatisfy(\.isNumber) {
        return String(txId[txId.index(after: splitIndex)...])
    }
    return txId
}

/// Whether the user lets the app show notifications, the condition for subscribing a wallet to them
func isPushNotificationPermissionGranted() async -> Bool {
    switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
    case .authorized, .provisional, .ephemeral:
        true
    default:
        false
    }
}

/// Registers the device for push notifications if the user lets the app show them: APNs gives a token without the
/// permission as well, and a token subscribes the wallets
@MainActor
public func registerForPushNotificationsIfPermitted() async {
    guard !E2EPushPermission.isSuppressed, await isPushNotificationPermissionGranted() else { return }
    UIApplication.shared.registerForRemoteNotifications()
}

@MainActor
public func requestPushNotificationPermission() async throws -> Bool {
    guard !E2EPushPermission.isSuppressed else { return false }
    let center = UNUserNotificationCenter.current()
    let settings = await center.notificationSettings()
    switch settings.authorizationStatus {
    case .authorized, .provisional, .ephemeral:
        UIApplication.shared.registerForRemoteNotifications()
        return true
    case .notDetermined:
        let isGranted = try await center.requestAuthorization(options: [.alert, .sound, .badge])
        if isGranted {
            AccountStore.didGrantPushNotificationPermission()
            UIApplication.shared.registerForRemoteNotifications()
        }
        return isGranted
    default:
        return false
    }
}

@MainActor
func ensurePushNotificationToken() async throws -> String? {
    guard try await requestPushNotificationPermission() else { return nil }
    for _ in 0..<100 {
        if let token = AppStorageHelper.pushNotifications?.userToken { return token }
        try await Task.sleep(for: .milliseconds(100))
    }
    throw URLError(.timedOut)
}
