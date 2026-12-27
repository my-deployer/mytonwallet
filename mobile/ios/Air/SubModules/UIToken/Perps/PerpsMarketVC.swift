import SwiftUI
import UIKit
import UIComponents
import WalletContext
import WalletCore

@MainActor
public final class PerpsMarketVC: WViewController, SharedBottomToolbarContentProviding {
    private enum SharedToolbarActionID {
        static let long = "perps.long"
        static let short = "perps.short"
    }

    public let accountId: String?
    public var tokenId: String { data.token.tokenId }
    public var onVisibilityChanged: ((Bool) -> Void)?
    /// Replays the onboarding stories from the pill under the cards
    public var onOpenOnboarding: ((StoriesPresentationSource) -> Void)?
    public var onSelectActivity: ((String) -> Void)?
    /// The page scrolled near the end of the market's actions, which asks for older ones
    public var onLoadMoreActivity: (() -> Void)?
    private var data: PerpsMarketDisplayData
    let onSelectPeriod: (ApiPriceHistoryPeriod) -> Void
    private let onSelectDirection: (PerpsTradeDirection) -> Void
    private lazy var chartView = TokenExpandableChartView { [weak self] in
        self?.view.layoutIfNeeded()
    }
    private lazy var infoModel = TokenInfoModel(state: .summary(data.infoSummary), hasBalance: false)
    private let infoCard = TokenInfoCardView(sizesItself: true)
    private let onboardingPill = PerpsOnboardingPill()
    private let banners = OperationBannerStackView()
    private lazy var activitySection = PerpsPositionActivitySectionView(
        onSelect: { [weak self] id in self?.onSelectActivity?(id) },
        onLoadMore: { [weak self] in self?.onLoadMoreActivity?() }
    )
    private var detailsView: AssetDetailsView?
    private lazy var longButton = makeTradeButton(.long)
    private lazy var shortButton = makeTradeButton(.short)
    /// Long and Short at the page's bottom, while the app's toolbar doesn't show them beside its search
    private lazy var tradeBar = makeTradeBar()
    private lazy var longImage = makeTradeImage(.long)
    private lazy var shortImage = makeTradeImage(.short)
    private lazy var lockImage = PerpsRegionLock.makeLockTemplate()
    private var isSharedBottomToolbarHosted = false
    private var tradeActionsSnapshot: [SharedBottomToolbarAction] = []
    private lazy var longLock = PerpsRegionLock(button: longButton, owner: self)
    private lazy var shortLock = PerpsRegionLock(button: shortButton, owner: self)

    public init(
        accountId: String? = nil,
        data: PerpsMarketDisplayData,
        onSelectPeriod: @escaping (ApiPriceHistoryPeriod) -> Void,
        onSelectDirection: @escaping (PerpsTradeDirection) -> Void
    ) {
        self.accountId = accountId
        self.data = data
        self.onSelectPeriod = onSelectPeriod
        self.onSelectDirection = onSelectDirection
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    public override func viewDidLoad() {
        super.viewDidLoad()
        configureNavigationItemWithTransparentBackground()
        view.backgroundColor = .air.groupedBackground
        onboardingPill.onTap = { [weak self] source in self?.onOpenOnboarding?(source) }
        let layout = AssetDetailsView(sections: [banners, chartView, infoCard, onboardingPill, activitySection], footer: tradeBar,
                                      background: .air.groupedBackground)
        // The app's toasts rest above the buttons at the bottom, as above the toolbar of the main screens
        toastController.keepAbove(layout.actionsTopGuide, spacing: ToastController.spacingAboveBar)
        detailsView = layout
        layout.scrollView.accessibilityIdentifier = "futures_market_content"
        infoCard.configure(model: infoModel, onHeightChange: { [weak layout] in layout?.layoutKeepingScrollPosition() })
        layout.install(in: view)
        addCustomNavigationBarBackground(color: .air.groupedBackground)
        applyData()
    }

    public override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        onVisibilityChanged?(true)
    }

    public override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        onVisibilityChanged?(false)
    }

    public func update(data: PerpsMarketDisplayData) {
        self.data = data
        if isViewLoaded {
            applyData()
        }
    }

    private func applyData() {
        title = data.title
        banners.configure(data.operations)
        infoModel.configure(state: .summary(data.infoSummary))
        infoCard.modelStateDidChange()
        activitySection.configure(activities: data.activities, isStale: data.isActivityStale)
        activitySection.isHidden = data.activities.isEmpty
        chartView.configure(
            token: data.token, price: data.price, percentChange24h: data.percentChange24h,
            baseCurrency: data.baseCurrency, period: data.period, historyData: data.history,
            isHistoryRestored: data.isHistoryRestored, isHistoryStale: data.isHistoryRestored, isValueStale: data.isStale,
            onPeriodChange: { [weak self] period in self?.onSelectPeriod(period) }
        )
        longButton.isEnabled = data.canTrade
        shortButton.isEnabled = data.canTrade
        detailsView?.setActionNotice(data.tradingUnavailableReason, isInformational: data.isUnavailableReasonInformational)
        longLock.update(message: data.regionLimit)
        shortLock.update(message: data.regionLimit)
        updateTradeActions()
    }

    // MARK: - Shared bottom toolbar

    public var onSharedBottomToolbarActionsChange: (() -> Void)?
    public var sharedBottomToolbarSearchAccessibilityIdentifier: String? { "futures_market_search" }

    /// Long and Short as the toolbar's own actions beside its search, as a token's Buy and Sell
    public var sharedBottomToolbarActions: [SharedBottomToolbarAction] {
        [makeTradeAction(.long), makeTradeAction(.short)]
    }

    public func setSharedBottomToolbarHosted(_ isHosted: Bool) {
        guard isSharedBottomToolbarHosted != isHosted else { return }
        isSharedBottomToolbarHosted = isHosted
        updateTradeActions()
    }

    public func performSharedBottomToolbarAction(id: String) {
        guard data.canTrade, let direction = tradeDirection(forActionID: id) else { return }
        onSelectDirection(direction)
    }

    public func explainDisabledSharedBottomToolbarAction(id: String, from sourceView: UIView) {
        guard let direction = tradeDirection(forActionID: id) else { return }
        (direction == .long ? longLock : shortLock).showTip(over: sourceView)
    }

    private func updateTradeActions() {
        let actions = sharedBottomToolbarActions
        if actions != tradeActionsSnapshot {
            tradeActionsSnapshot = actions
            onSharedBottomToolbarActionsChange?()
        }
        guard isViewLoaded else { return }
        tradeBar.isHidden = isSharedBottomToolbarHosted
        // The notice rests above the toolbar, and the toolbar's own fade covers the page under it
        detailsView?.setActionsHidden(isSharedBottomToolbarHosted && data.tradingUnavailableReason == nil, animated: false)
    }

    private func makeTradeAction(_ direction: PerpsTradeDirection) -> SharedBottomToolbarAction {
        let isLong = direction == .long
        return SharedBottomToolbarAction(
            id: isLong ? SharedToolbarActionID.long : SharedToolbarActionID.short,
            title: lang(isLong ? "Long" : "Short"),
            accessibilityIdentifier: isLong ? "futures_market_long" : "futures_market_short",
            // VoiceOver reads the limit with the disabled action, as with the page's own button
            accessibilityHint: data.regionLimit,
            style: isLong ? .positive : .negative,
            image: data.regionLimit == nil ? (isLong ? longImage : shortImage) : lockImage,
            isEnabled: data.canTrade
        )
    }

    private func tradeDirection(forActionID id: String) -> PerpsTradeDirection? {
        switch id {
        case SharedToolbarActionID.long: .long
        case SharedToolbarActionID.short: .short
        default: nil
        }
    }

    private func makeTradeBar() -> WActionButtonBar {
        let bar = WActionButtonBar(buttons: [longButton, shortButton])
        // Gives way to the stack's zero height while the toolbar shows Long and Short in the bar's place
        bar.heightAnchor.constraint(equalToConstant: WButton.height(for: .primary)).withPriority(.required - 1).isActive = true
        return bar
    }

    private func makeTradeImage(_ direction: PerpsTradeDirection) -> UIImage {
        .airBundle(direction == .long ? "PerpsLong" : "PerpsShort").withRenderingMode(.alwaysTemplate)
    }

    private func makeTradeButton(_ direction: PerpsTradeDirection) -> WButton {
        let isLong = direction == .long
        let button = WButton(style: .primary)
        button.customTintColor = isLong ? .air.positiveAmount : .air.negativeAmount
        button.customTitleFont = WButton.capsuleFont
        button.setTitle(lang(isLong ? "Long" : "Short"), for: .normal)
        button.setImage(makeTradeImage(direction), for: .normal)
        if var configuration = button.configuration {
            configuration.imagePadding = 4
            // The color of its title, which the button's glass tints as it tints the title, and which the arrow keeps when
            // the sheet over the screen goes and the button's green or red tint comes back, as it would take it for a moment
            configuration.imageColorTransformer = UIConfigurationColorTransformer { _ in .white }
            button.configuration = configuration
        }
        button.accessibilityIdentifier = isLong ? "futures_market_long" : "futures_market_short"
        button.addAction(UIAction { [weak self] _ in self?.onSelectDirection(direction) }, for: .touchUpInside)
        return button
    }
}

extension PerpsMarketVC: SearchOriginProviding {
    public var searchOrigin: SearchOrigin? { .futures }
}
