
import Foundation
import WalletContext
import UIKit
import Kingfisher

public let DEFAULT_AUTOLOCK_OPTION = MAutolockOption.never

@MainActor
public final class AutolockStore: NSObject, Sendable {

    public static let shared = AutolockStore()
    
    private var timer: Timer?
    /// When the app last left the foreground; nil while it is active
    private var backgroundedAt: Date?
    
    private override init() {
        super.init()
        NotificationCenter.default.addObserver(self, selector: #selector(didEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(didBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    }
    
    public var autolockOption: MAutolockOption {
        get {
            AppStorageHelper.autolockOption
        }
        set {
            AppStorageHelper.autolockOption = newValue
            restartTimerIfValid()
        }
    }
    
    /// The app locks, or has locked, since it stayed in the background for the autolock period. A suspended app runs its
    /// overdue timer as soon as it wakes, and the lock ends every enclave session.
    public var isAutolockDue: Bool {
        Self.isAutolockDue(backgroundedAt: backgroundedAt, option: autolockOption, now: Date())
    }

    nonisolated static func isAutolockDue(backgroundedAt: Date?, option: MAutolockOption, now: Date) -> Bool {
        guard let backgroundedAt, let period = option.period else { return false }
        return now.timeIntervalSince(backgroundedAt) >= period
    }

    private func restartTimerIfValid() {
        if self.timer?.isValid == true {
            restartTimer()
        }
    }

    @objc private func didEnterBackground() {
        backgroundedAt = Date()
        restartTimer()
    }

    @objc private func didBecomeActive() {
        backgroundedAt = nil
        invalidateTimer()
    }
    
    private func restartTimer() {
        self.timer?.invalidate()
        if let period = autolockOption.period {
            self.timer = Timer.scheduledTimer(withTimeInterval: period, repeats: false) { _ in
                Task { @MainActor in AppActions.lockApp(animated: false) }
            }
        }
    }
    
    private func invalidateTimer() {
        self.timer?.invalidate()
    }
}
