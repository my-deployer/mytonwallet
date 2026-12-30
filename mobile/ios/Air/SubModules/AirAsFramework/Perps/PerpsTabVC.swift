import SwiftNavigation
import UIKit
import UIAssets
import UIComponents
import WalletContext
import WalletCore

/// The root follows the selected wallet; pushed flows retain their original account context.
@MainActor
final class PerpsTabVC: WViewController {
    private let context: AccountContext
    private var observation: ObserveToken?
    private var coordinator: PerpsCoordinator?
    private var content: UIViewController?
    private var pagingBackgroundColor: UIColor?
    /// The fade under the status bar and the top tabs, as Market and Explore have it
    private var navigationBarBackground: UIView?
    private(set) var accountId: String?

    init(accountContext: AccountContext = AccountContext(source: .current)) {
        context = accountContext
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = lang("Futures")
        view.backgroundColor = pagingBackgroundColor ?? .air.groupedBackground
        navigationBarBackground = addCustomNavigationBarBackground(color: .air.groupedBackground)
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        // The pager preloads hidden tabs. Observe only while this page is appearing or visible.
        observation = SwiftNavigation.observe { [weak self] in
            guard let self else { return }
            showAccount(context.account.id)
        }
        // Shown on its own, as when the tab is hidden or a link opens it over a flow, the screen needs a way back. In
        // `viewDidLoad` it is not presented yet.
        addCloseNavigationItemIfNeeded()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        observation = nil
    }

    func showPosition(_ id: String) {
        loadViewIfNeeded()
        showAccount(context.account.id)
        if let content { coordinator?.showPosition(id, from: content) }
    }

    func showAllPositions() {
        loadViewIfNeeded()
        showAccount(context.account.id)
        coordinator?.showAllPositions()
    }

    override func scrollToTop(animated: Bool) {
        (content as? WViewController)?.scrollToTop(animated: animated)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        updateContentInsets()
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        updateContentInsets()
    }

    override func viewLayoutMarginsDidChange() {
        super.viewLayoutMarginsDidChange()
        updateContentInsets()
    }

    private func updateContentInsets() {
        (content as? PerpsHomeVC)?.updateScrollInsets(view.safeAreaInsets, layoutMargins: view.layoutMargins)
    }

    private func showAccount(_ id: String) {
        guard accountId != id else { return }
        #if DEBUG || HOME_FRAME_PROBE
        HomeFrameProbe.shared.event("futures.rebuild")
        #endif
        accountId = id
        if let content {
            content.willMove(toParent: nil)
            content.view.removeFromSuperview()
            content.removeFromParent()
        }
        let coordinator = PerpsCoordinator(accountId: id)
        self.coordinator = coordinator
        let content = coordinator.makeHome()
        self.content = content
        addChild(content)
        // Replacement children can lose their inherited safe area in a retained
        // pager page. Keep the full viewport and supply the stable root's insets.
        view.addStretchedToBounds(subview: content.view)
        content.didMove(toParent: self)
        // The home of another account comes in under the fade
        if let navigationBarBackground { view.bringSubviewToFront(navigationBarBackground) }
        setPagingBackgroundColor(pagingBackgroundColor)
        updateContentInsets()
    }
}

extension PerpsTabVC: WPagingBackgroundTinting {
    func setPagingBackgroundColor(_ color: UIColor?) {
        pagingBackgroundColor = color
        viewIfLoaded?.backgroundColor = color ?? .air.groupedBackground
        content?.viewIfLoaded?.backgroundColor = color ?? .air.groupedBackground
    }
}

extension PerpsTabVC: SearchOriginProviding {
    var searchOrigin: SearchOrigin? { .futures }
}
