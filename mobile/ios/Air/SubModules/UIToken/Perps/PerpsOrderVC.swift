import ContextMenuKit
import Combine
import Perception
import SwiftUI
import UIKit
import UIComponents
import WalletCore
import WalletContext

@MainActor
public final class PerpsOrderVC: WViewController, WalletCoreData.EventsObserver {
    private let state: PerpsOrderState
    private let onSelectAccount: (@MainActor (String) async throws -> Void)?
    private var isChangingAccount = false
    private lazy var accountSwitcher = AccountSwitcher(configuration: .init(accountSupport: .perps)) { [weak self] accountId in
        Task { await self?.selectAccount(accountId) }
    }
    private var infoButton: TradeInfoBarButton?
    private var editTabs: WSegmentedControl?
    private var didRefreshInitialFunding = false
    private var isVisible = false
    /// Called as the form appears and disappears
    public var onVisibilityChanged: ((Bool) -> Void)?
    private var estimateRefreshSuspended = false
    private var hasPendingFundingRefresh = false
    private var estimateRefreshFailures = 0
    private var applicationSubscription: AnyCancellable?
    private let loadEstimate: (@MainActor (PerpsOrderInput) async throws -> PerpsOrderDisplayData)?
    private let loadLeverageEstimate: ((PerpsOrderInput) async throws -> PerpsOrderDisplayData.LeverageEstimate)?
    /// Every form of the app shares the few quotes a minute a route provider allows, so a route is asked for again less
    /// often, and not as the price of a fill moves
    private let routeRefreshSeconds: Int
    private lazy var estimateRefresh = DraftEngine<PerpsOrderState.EstimateRefreshRequest, Bool>(
        debounce: { [weak self] _, _ in
            .seconds(self.map { $0.state.paysThroughRoute ? $0.routeRefreshSeconds : 1 } ?? 1)
        }, refreshInterval: .seconds(10), load: { [weak self] request, _ in
            guard let self, let loadEstimate = self.loadEstimate else { return false }
            let data = try await loadEstimate(request.input)
            return self.state.applyEstimateRefresh(data, for: request)
        })

    public init(data: PerpsOrderDisplayData, routeRefreshSeconds: Int = 30,
                loadLeverageEstimate: ((PerpsOrderInput) async throws -> PerpsOrderDisplayData.LeverageEstimate)? = nil,
                loadEstimate: (@MainActor (PerpsOrderInput) async throws -> PerpsOrderDisplayData)? = nil,
                onSelectAccount: (@MainActor (String) async throws -> Void)? = nil,
                onRequest: @escaping (PerpsOrderRequest) -> Void) {
        self.routeRefreshSeconds = routeRefreshSeconds
        self.loadLeverageEstimate = loadLeverageEstimate
        self.loadEstimate = loadEstimate
        self.onSelectAccount = onSelectAccount
        state = PerpsOrderState(data: data, onRequest: onRequest)
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    public override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        isVisible = true
        onVisibilityChanged?(true)
        if !didRefreshInitialFunding {
            didRefreshInitialFunding = true
            refreshFunding()
        }
        updateEstimateRefreshActivity()
    }

    public override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        isVisible = false
        onVisibilityChanged?(false)
        infoButton?.interaction.dismiss()
        updateEstimateRefreshActivity()
    }

    public func setEstimateRefreshSuspended(_ suspended: Bool) {
        estimateRefreshSuspended = suspended
        if !suspended, hasPendingFundingRefresh {
            hasPendingFundingRefresh = false
            if !isChangingAccount, canRefreshBlockedFunding { refreshFunding() }
        }
        updateEstimateRefreshActivity()
    }

    /// Whether the token of the order is swapped first, by the catalogue or by the last quote
    public var paysThroughRoute: Bool { state.paysThroughRoute }

    private var estimateRefreshSeconds: Int {
        state.paysThroughRoute ? routeRefreshSeconds : 10
    }

    private func updateEstimateRefreshActivity() {
        guard loadEstimate != nil else { return }
        let active = isVisible && !estimateRefreshSuspended && !isChangingAccount && CardBackgroundAnimationEnvironment.shared.applicationActive
        state.setEstimateRefreshActive(active)
        if active { estimateRefresh.resume() } else { estimateRefresh.pause() }
    }

    public func selectMargin(target: String) {
        state.switchEditMode(toMargin: true, target: target)
        didRefreshInitialFunding = true
    }

    public func refreshFunding() {
        hasPendingFundingRefresh = false
        state.request(.refreshFunding)
    }

    /// The form changes the margin of the position alone
    public var isMargin: Bool { state.data.input.isMargin }

    /// The user has changed the amount of the position on the form
    public var hasPositionChanges: Bool { state.hasPositionChanges }

    /// The dollars that a larger amount of an edit adds, and the source that pays for them
    public var increase: (dollars: Double, sourceTokenId: String)? { state.increase }

    /// A review or another screen is over the form
    public var isCovered: Bool {
        presentedViewController != nil || navigationController.map { $0.topViewController !== self } ?? false
    }

    public var paymentFeeTokenId: String? { state.data.paymentFee?.tokenId }

    public func updateFeeBalance(_ balance: BigInt) {
        state.updateFeeBalance(balance)
    }

    public var depositShortfallTokenId: String? {
        guard case .unavailable(_, true) = state.data.status else { return nil }
        return state.data.feeTokenId ?? state.data.paymentToken.tokenId
    }

    private var canRefreshBlockedFunding: Bool {
        let isIdleOpening = state.data.status == .idle && state.data.editingPosition == nil && !state.data.input.hasAmount
        return state.data.fundingRequirement != nil || state.canRetryFunding || isIdleOpening || depositShortfallTokenId != nil
    }

    public func refreshBlockedFunding() {
        guard !isChangingAccount, canRefreshBlockedFunding else { return }
        if estimateRefreshSuspended {
            hasPendingFundingRefresh = true
            return
        }
        guard !isCovered else { return }
        refreshFunding()
    }

    /// Echo the request that produced this snapshot. Before any input, omit it for an initial load.
    /// Returns false for superseded responses, including initial loads that arrive after the user edits.
    @discardableResult
    public func update(data: PerpsOrderDisplayData, for request: PerpsOrderRequest? = nil) -> Bool {
        state.update(data: data, for: request)
    }

    /// Shows the streamed mark price and converts an amount to coins at it, without a new estimate
    public func showPrice(_ price: String, markPrice: Decimal?) {
        state.showPrice(price, markPrice: markPrice)
    }

    /// Origin tokens the payment picker offers. A late catalogue does not replace the quote on screen.
    public func setDepositCatalogue(_ assets: [ApiPerpsDepositAsset]) {
        state.setDepositCatalogue(assets)
    }

    /// Pays with the token, or with the Futures balance by the ID of `hyperliquidUsdc`, unless the user has picked a source
    public func preselectFunding(tokenId: String) {
        state.preselectFunding(tokenId: tokenId)
    }

    public override func viewDidLoad() {
        super.viewDidLoad()
        WalletCoreData.addImmediately(eventObserver: self)
        state.updateSwapAssets()
        view.backgroundColor = .air.headerBackground
        configureNavigationItemWithTransparentBackground()
        navigationItem.backButtonDisplayMode = .minimal
        navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .close, primaryAction: UIAction { [weak self] _ in
            self?.dismiss(animated: true)
        })
        navigationItem.rightBarButtonItem?.accessibilityIdentifier = "nav_close"
        accountSwitcher.button.accessibilityIdentifier = "futures_order_account"
        if #available(iOS 27.1, *) { accountSwitcher.barButtonItem.axisBehavior = .verticalPreferred }
        observe { [weak self] in self?.updateAccountSwitcher() }
        observe { [weak self] in self?.updateTitle() }
        configureInfoButton()
        if loadEstimate != nil {
            estimateRefresh.onLoad = { [weak self] _ in
                guard let self else { return }
                estimateRefreshFailures = 0
                estimateRefresh.refreshInterval = .seconds(estimateRefreshSeconds)
            }
            estimateRefresh.onFailure = { [weak self] _, _ in
                guard let self else { return }
                estimateRefreshFailures = min(estimateRefreshFailures + 1, 3)
                estimateRefresh.refreshInterval = .seconds(max(estimateRefreshSeconds, min(60, 10 * (1 << estimateRefreshFailures))))
            }
            estimateRefresh.start { [weak self] in self?.state.estimateRefreshRequest }
            applicationSubscription = CardBackgroundAnimationEnvironment.shared.$applicationActive
                .removeDuplicates().sink { [weak self] _ in
                    Task { @MainActor [weak self] in self?.updateEstimateRefreshActivity() }
                }
        }
        PerpsOrderView(state: state, selectFunding: { [weak self] in
            self?.showFundingSelection()
        }, selectLeverage: { [weak self] in
            self?.showLeverage()
        }).install(in: view)
    }

    public func walletCore(event: WalletCoreData.Event) {
        switch event {
        case .swapTokensChanged:
            state.updateSwapAssets()
        case let .updatePerpsPreviewPrice(accountId, assetId):
            if state.data.account?.id == accountId, state.data.token.tokenId == "perps/" + assetId,
               (estimateRefreshFailures == 0 || state.data.status.needsBook), !state.paysThroughRoute,
               state.estimateRefreshRequest != nil {
                estimateRefresh.refresh()
            }
        default:
            break
        }
    }

    /// The form of a position whose margin can change has its tabs in place of the title
    private func updateTitle() {
        let allowsMargin = state.data.allowsMargin
        let selectedId = (state.data.input.isMargin ? EditTab.margin : .position).rawValue
        if allowsMargin, let editTabs {
            if editTabs.model.selection?.item1 != selectedId { editTabs.model.selection = .init(item1: selectedId) }
        } else if allowsMargin {
            let tabs = makeEditTabs(selectedId: selectedId)
            tabs.embed(in: navigationItem)
            editTabs = tabs
        } else if editTabs != nil || navigationItem.titleView == nil {
            editTabs = nil
            navigationItem.titleView = makeTitle()
        }
    }

    private func makeEditTabs(selectedId: String) -> WSegmentedControl {
        let model = SegmentedControlModel(
            items: [(EditTab.position, lang("Position")), (EditTab.margin, lang("Margin"))].map { tab, title in
                SegmentedControlItem(id: tab.rawValue, title: title, isDeletable: false,
                                     accessibilityIdentifier: "futures_order_mode_\(tab.rawValue)", viewController: PerpsOrderTabContent())
            },
            selection: .init(item1: selectedId),
            capsuleColor: .air.darkCapsule,
            style: .header
        )
        model.onSelect = { [weak self] item in self?.state.switchEditMode(toMargin: item.id == EditTab.margin.rawValue) }
        let tabs = WSegmentedControl(model: model, isGlassInteractive: true)
        tabs.accessibilityIdentifier = "futures_order_mode"
        return tabs
    }

    private func makeTitle() -> UIView {
        let state = state
        return HostingView {
            WithPerceptionTracking {
                NavigationHeader {
                    ViewThatFits(in: .horizontal) {
                        Text(verbatim: state.data.title(compact: false))
                        Text(verbatim: state.data.title(compact: true))
                    }
                } subtitle: {
                    Text(verbatim: state.data.priceText)
                }
                .accessibilityElement(children: .combine)
                // VoiceOver reads the full title even when the compact one is shown.
                .accessibilityLabel(Text(verbatim: state.data.title(compact: false) + ", " + lang("Price") + " " + state.data.price))
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("futures_order_title")
            }
        }
    }

    private func updateAccountSwitcher() {
        // The form of a position keeps its account, and its info button takes this place
        guard state.data.editingPosition == nil else { return }
        guard onSelectAccount != nil, let account = state.data.account else {
            navigationItem.leftBarButtonItem = nil
            return
        }
        accountSwitcher.update(selectedAccountId: account.id, isEnabled: !isChangingAccount)
        navigationItem.leftBarButtonItem = accountSwitcher.hasAlternativeAccounts(selectedAccountId: account.id)
            ? accountSwitcher.barButtonItem : nil
    }

    func selectAccount(_ accountId: String) async {
        guard !isChangingAccount, state.data.editingPosition == nil,
              accountId != state.data.account?.id, let onSelectAccount else { return }
        isChangingAccount = true
        view.isUserInteractionEnabled = false
        updateAccountSwitcher()
        updateEstimateRefreshActivity()
        defer {
            isChangingAccount = false
            view.isUserInteractionEnabled = true
            updateAccountSwitcher()
            updateEstimateRefreshActivity()
        }
        do {
            try await onSelectAccount(accountId)
        } catch {
            AppActions.showError(error: error)
            refreshFunding()
        }
    }

    private func configureInfoButton() {
        let info = TradeInfoMenu.barButton(accessibilityIdentifier: "futures_order_info") { [weak self] in
            guard let self, isVisible else { return nil }
            let state = state
            var items: [ContextMenuItem] = []
            if state.data.editingPosition != nil {
                items.append(TradeInfoMenu.row(title: lang("Current Price"), value: { state.data.price }))
            }
            items.append(
                TradeInfoMenu.row(title: lang("Fee"), value: { state.data.fee ?? "—" }, help: lang("PerpsFeeEstimateHint"))
            )
            if state.data.networkFee != nil {
                items.append(TradeInfoMenu.row(title: lang("Network Fee"), value: { state.data.networkFee ?? "—" }, help: lang("$perps_network_fee_hint")))
            }
            items += [
                TradeInfoMenu.row(title: lang("Funding Rate"), value: { state.data.fundingRate ?? "—" }, help: lang("$perps_funding_rate_hint")),
                .separator,
                .custom(.swiftUI(preferredWidth: 242, sizing: .automatic(minHeight: 48), interaction: .contentHandlesTouches) { _ in
                    VStack(alignment: .leading, spacing: 20) {
                        if state.data.editingPosition != nil { Text(lang("$perps_edit_liquidation_hint")) }
                        Text(lang("$perps_position_size_hint"))
                    }
                    .textStyle(.footnote)
                    .foregroundStyle(Color.air.secondaryLabel)
                    .padding(.horizontal, 24)
                    .padding(.vertical, 10)
                }),
            ]
            return TradeInfoMenu.configuration(items: items)
        }
        info.button.setImage(UIImage(systemName: "info"), for: .normal)
        info.button.accessibilityLabel = lang("Info")
        if state.data.editingPosition != nil {
            navigationItem.leftBarButtonItem = info.item
        } else {
            navigationItem.rightBarButtonItems = (navigationItem.rightBarButtonItems ?? []) + [info.item]
        }
        infoButton = info
    }

    /// The token picker trades pay with: the Futures balance, which is no wallet token, above the wallet
    /// tokens Futures accepts
    private func showFundingSelection() {
        guard state.canSelectFunding, presentedViewController == nil else { return }
        let data = state.data
        let futuresBalance = (data.hyperliquidBalance ?? (data.input.funding == .balance ? "0" : nil)).map { balance in
            TokenSelectionVC.ExternalBalance(title: lang("Futures"), token: PerpsSDKAdapter.hyperliquidUsdc,
                                             balance: amountValue(balance, digits: PerpsSDKAdapter.hyperliquidUsdc.decimals)) { [weak self] in
                self?.dismiss(animated: true)
                self?.state.selectFunding(.balance)
            }
        }
        let usdc = PerpsSDKAdapter.usdc
        let tokens = state.fundingTokenIds.sorted().compactMap { $0 == usdc.tokenId ? usdc : TokenStore.getToken(tokenId: $0) }
        let selection = TokenSelectionVC(myAssetsDisplayMode: .swap, title: lang("Pay With"), delegate: self,
                                         isModal: true, onlySupportedChains: true, tradeAssets: tokens,
                                         externalBalances: futuresBalance.map { [$0] } ?? [], isTokenTrade: true)
        let navigation = WNavigationController(rootViewController: selection)
        navigation.sheetPresentationController?.detents = [.large()]
        present(navigation, animated: true)
    }

    private func showLeverage() {
        guard state.canSelectLeverage else { return }
        let controller = PerpsLeverageVC(data: state.data) { [weak self] in self?.state.selectLeverage($0) }
        setEstimateRefreshSuspended(true)
        controller.onDismiss = { [weak self] in self?.setEstimateRefreshSuspended(false) }
        if let loadLeverageEstimate {
            let input = state.data.input
            controller.loadEstimate = { leverage in
                var input = input
                input.leverage = leverage
                return try await loadLeverageEstimate(input)
            }
        }
        present(WNavigationController(rootViewController: controller), animated: true)
    }
}

extension PerpsOrderVC: TokenSelectionVCDelegate {
    public func didSelect(token: MTokenBalance) {
        dismiss(animated: true)
        state.selectFunding(tokenId: token.tokenId)
    }

    public func didSelect(token: ApiToken) {
        dismiss(animated: true)
        state.selectFunding(tokenId: token.tokenId)
    }
}

private enum EditTab: String {
    case position, margin
}

/// The tabs switch the form in place, so they have no pages of their own
private final class PerpsOrderTabContent: UIViewController, WSegmentedControllerContent {
    var onScroll: ((CGFloat) -> Void)?
    var scrollingView: UIScrollView? { nil }
    func scrollToTop(animated: Bool) {}
    func calculateHeight(isHosted: Bool) -> CGFloat { 0 }
}

private extension PerpsOrderDisplayData {
    func title(compact: Bool) -> String {
        if editingPosition != nil {
            return direction == .long ? L10n.perpsEditLong(asset: token.symbol) : L10n.perpsEditShort(asset: token.symbol)
        }
        let asset = compact ? token.symbol : token.name
        return direction == .long ? L10n.perpsOrderLong(asset: asset) : L10n.perpsOrderShort(asset: asset)
    }
}
