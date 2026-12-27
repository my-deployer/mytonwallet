import ContextMenuKit
import Foundation
import UIComponents
import UIKit
import WalletContext
import WalletCore

/// In seconds. How often an open recap is looked at to tell that its stories have closed.
private let CLOSING_CHECK_PERIOD: TimeInterval = 0.5
/// In seconds. How often a recap a push asked for is looked at to tell whether its stories can open by now.
private let PUSH_CHECK_PERIOD: TimeInterval = 0.5
/// In seconds. The stories that take longer after a tap on the push wait for Home, as those of any counted recap do.
private let PUSH_PATIENCE: TimeInterval = 15

public enum YearRecapPushRoute {
    case overScreen
    case home

    public init(pushAccountId: String, currentAccountId: String?) {
        self = pushAccountId == currentAccountId ? .overScreen : .home
    }
}

extension AccountContext {
    /// A wallet sees the stories of its recap once: it is noted as shown as they open, and its banner goes when they close. Returns whether
    /// the stories are on the screen. When UIKit does not take them, as in the middle of another transition, the wallet keeps its recap.
    @discardableResult
    @MainActor func openYearRecap(from anchor: YearRecapStoriesAnchor?) -> Bool {
        guard let entry = yearRecap else { return false }
        let accountId = accountId
        guard !YearRecapStore.shared.isShowing(accountId) else { return true }
        let stories = YearRecapStories.present(entry.recap, baseCurrency: entry.baseCurrency, from: anchor)
        // A screen that UIKit has taken has the screen it stands over at once, before its transition
        guard stories.presentingViewController != nil else { return false }
        YearRecapStore.shared.show(accountId)
        closeYearRecapForGood()
        Task { @MainActor in
            // The stories have no word for their closing, so their place among the shown screens is looked at
            repeat { try? await Task.sleep(for: .seconds(CLOSING_CHECK_PERIOD)) } while stories.presentingViewController != nil
            YearRecapStore.shared.close(accountId)
        }
        return true
    }

    /// A tap on the push about the recap of the current wallet: asks for it at once and opens its stories over the screen in front,
    /// which stays as it is under them, a filled form included
    @MainActor public func openYearRecapFromPush() async {
        YearRecapStore.shared.hurry(accountId)
        Task { await settleYearRecap() }
        let end = Date().addingTimeInterval(PUSH_PATIENCE)
        var wasCounted = false
        while Date() < end, isCurrent, yearRecapYear != nil {
            // Home in front opens the stories out of its banner as soon as the recap comes, so it goes first
            if wasCounted, canOpenYearRecapOverScreen, openYearRecap(from: nil) { return }
            wasCounted = yearRecap != nil
            try? await Task.sleep(for: .seconds(PUSH_CHECK_PERIOD))
        }
    }

    @MainActor private var canOpenYearRecapOverScreen: Bool {
        guard UIApplication.shared.applicationState == .active, WalletContextManager.delegate?.isAppUnlocked == true,
              let window = UIApplication.shared.sceneKeyWindow else { return false }
        return YearRecapStories.canOpenOverScreen(in: window)
    }
}

extension YearRecapStories {
    /// Whether the screen in front can have the stories over it: any but an alert, a menu and other stories
    static func canOpenOverScreen(in window: UIWindow) -> Bool {
        guard let root = window.rootViewController, !ContextMenuOverlay.isShown(in: window) else { return false }
        return !sequence(first: root, next: \.presentedViewController).contains {
            $0 is StoriesViewController || $0 is UIAlertController || $0 is WAlertController
        }
    }
}
