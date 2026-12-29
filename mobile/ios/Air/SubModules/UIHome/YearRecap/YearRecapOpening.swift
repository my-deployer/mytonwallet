import ContextMenuKit
import Foundation
import UIComponents
import UIKit
import WalletContext
import WalletCore

/// In seconds. How often an open recap is looked at to tell the screen under it that its stories have closed.
private let CLOSING_CHECK_PERIOD: TimeInterval = 0.5
/// In seconds. How often a recap a push asked for is looked at to tell whether its stories can open by now.
private let PUSH_CHECK_PERIOD: TimeInterval = 0.5
/// In seconds. The stories that take longer after a tap on the push do not open: the user may be busy with something else by then.
private let PUSH_PATIENCE: TimeInterval = 15

public enum YearRecapPushRoute {
    case overScreen
    case home

    public init(pushAccountId: String, currentAccountId: String?) {
        self = pushAccountId == currentAccountId ? .overScreen : .home
    }
}

extension AccountContext {
    /// Opens the stories after a tap on their banner, its capsule, the card in Explore or the push. Returns whether they are on the screen: UIKit does not take
    /// them in the middle of another transition.
    @discardableResult
    @MainActor public func openYearRecap(from source: StoriesPresentationSource?) -> Bool {
        guard let entry = yearRecap else { return false }
        let accountId = accountId
        guard !YearRecapStore.shared.isShowing(accountId) else { return true }
        let stories = YearRecapStories.present(entry.recap, baseCurrency: entry.baseCurrency, from: source)
        // A screen that UIKit has taken has the screen it stands over at once, before its transition
        guard stories.presentingViewController != nil else { return false }
        YearRecapStore.shared.didOpen(stories, of: accountId)
        Task { @MainActor in
            // The stories have no word for their closing, so their place among the shown screens is looked at
            repeat { try? await Task.sleep(for: .seconds(CLOSING_CHECK_PERIOD)) } while stories.presentingViewController != nil
            YearRecapStore.shared.didClose(stories)
        }
        return true
    }

    /// A tap on the push about the recap of the current wallet: asks for it at once and opens its stories over the screen in front,
    /// which stays as it is under them, a filled form included. A closed banner does not stop it.
    @MainActor public func openYearRecapFromPush() async {
        YearRecapStore.shared.hurry(accountId)
        Task { await settleYearRecap() }
        let end = Date().addingTimeInterval(PUSH_PATIENCE)
        while true {
            try? await Task.sleep(for: .seconds(PUSH_CHECK_PERIOD))
            // The stories that a tap on the banner has opened meanwhile would open once more when they close
            guard Date() < end, isCurrent, yearRecapYear != nil, !YearRecapStore.shared.isShowing(accountId) else { return }
            if canOpenYearRecapOverScreen, openYearRecap(from: nil) { return }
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
