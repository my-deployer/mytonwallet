import Testing
import UIComponents
import UIKit
@testable import UIHome

@MainActor @Suite(.serialized)
struct YearRecapOpeningTests {
    @Test func pushOfTheCurrentWalletOpensStoriesOverTheScreen() {
        #expect(YearRecapPushRoute(pushAccountId: "0-mainnet", currentAccountId: "0-mainnet") == .overScreen)
    }

    @Test func pushOfAnotherWalletLeadsHome() {
        #expect(YearRecapPushRoute(pushAccountId: "1-mainnet", currentAccountId: "0-mainnet") == .home)
        #expect(YearRecapPushRoute(pushAccountId: "1-mainnet", currentAccountId: nil) == .home)
    }

    @Test func openFormDoesNotHoldTheStoriesUp() {
        let screen = Screen()
        defer { screen.close() }
        let form = UINavigationController(rootViewController: UIViewController())
        screen.root.present(form, animated: false)
        #expect(screen.root.presentedViewController === form)
        #expect(YearRecapStories.canOpenOverScreen(in: screen.window))
    }

    @Test func openStoriesTakeNoSecondOnesOverThem() {
        let screen = Screen()
        defer { screen.close() }
        let stories = YearRecapStories.makeController(pages: [StoryPage(id: "cover", title: "", body: "", buttonTitle: "Next")])
        screen.root.present(stories, animated: false)
        #expect(!YearRecapStories.canOpenOverScreen(in: screen.window))

        stories.present(UINavigationController(rootViewController: UIViewController()), animated: false)
        #expect(!YearRecapStories.canOpenOverScreen(in: screen.window))
    }

    @Test func closedStoriesOpenAgainAtOnce() {
        let stories = Stories(), store = YearRecapStore.shared, accountId = "0-mainnet"
        stories.presenter = UIViewController()
        store.didOpen(stories, of: accountId)
        #expect(store.isShowing(accountId))
        #expect(!store.isShowing("1-mainnet"))

        stories.presenter = nil
        #expect(!store.isShowing(accountId))

        let reopened = Stories()
        reopened.presenter = UIViewController()
        store.didOpen(reopened, of: accountId)
        store.didClose(stories)
        #expect(store.isShowing(accountId))
        store.didClose(reopened)
        #expect(!store.isShowing(accountId))
    }

    @Test(arguments: [false, true]) func alertHoldsTheStoriesUp(isOwnAlert: Bool) {
        let screen = Screen()
        defer { screen.close() }
        let alert: UIViewController = isOwnAlert
            ? WAlertController(actions: [], contentView: UIView())
            : UIAlertController(title: "Error", message: nil, preferredStyle: .alert)
        screen.root.present(alert, animated: false)
        #expect(screen.root.presentedViewController === alert)
        #expect(!YearRecapStories.canOpenOverScreen(in: screen.window))
    }

    private final class Stories: UIViewController {
        var presenter: UIViewController?
        override var presentingViewController: UIViewController? { presenter }
    }

    private struct Screen {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let root = UIViewController()

        init() {
            window.rootViewController = root
            window.makeKeyAndVisible()
        }

        func close() {
            root.dismiss(animated: false)
            window.isHidden = true
        }
    }
}
