
import ContextMenuKit
import Kingfisher
import UIKit
import UIComponents
import WalletContext
import WalletCore
import Perception
import Dependencies
import SwiftNavigation

@Perceptible @MainActor
public class ActivityCellViewModel {

    @PerceptionIgnored
    var activity: ApiActivity

    @PerceptionIgnored
    var tokenStore: _TokenStore
    @PerceptionIgnored
    var isEmulation: Bool
    @PerceptionIgnored
    @AccountContext var account: MAccount

    init(accountId: String?, activity: ApiActivity, tokenStore providedTokenStore: _TokenStore? = nil, isEmulation: Bool = false) {
        @Dependency(\.tokenStore) var defaultTokenStore
        self.tokenStore = providedTokenStore ?? defaultTokenStore
        self.isEmulation = isEmulation
        self._account = AccountContext(accountId: accountId)
        self.activity = activity
    }
}

public class ActivityCell: WHighlightCollectionViewCell, ActivityDateDisplaying {

    @MainActor
    public protocol Delegate: AnyObject {
        func onSelect(transaction: ApiActivity)
    }

    class Layer: CALayer {
        override var cornerRadius: CGFloat {
            get { S.homeInsetSectionCornerRadius }
            set { _ = newValue }
        }
    }
    public override class var layerClass: AnyClass { Layer.self }

    var skeletonView: ActivitySkeletonView? = nil

    let mainView = UIView()
    let firstTwoRows: UIView = .init()

    let iconView: IconView = .init(size: 40, accessoryGeometry: .forIcon40)

    let titleLabel: UILabel = .init()
    private weak var centeredLabelIfLoaded: UILabel?
    private lazy var centeredLabel: UILabel = {
        let label = UILabel()
        label.translatesAutoresizingMaskIntoConstraints = false
        label.applyTextStyle(.calloutEmphasized)
        label.accessibilityIdentifier = "activity_row_title"
        label.isHidden = true
        mainView.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerYAnchor.constraint(equalTo: iconView.centerYAnchor),
            label.leadingAnchor.constraint(equalTo: firstTwoRows.leadingAnchor),
        ])
        centeredLabelIfLoaded = label
        return label
    }()
    private let scamBadge: UIImageView = .init()
    private var scamBadgeAmountConstraint: NSLayoutConstraint!

    let detailsLabel: UILabel = .init()
    /// A Futures action, which shows as Futures lists it
    private var perpsTrade: PerpsTradeActivity?
    private weak var perpsBadgeIfLoaded: BadgeView?
    private var perpsBadgeAmountConstraint: NSLayoutConstraint?
    /// The direction and leverage of a Futures action's position, after its title
    private lazy var perpsBadge: BadgeView = {
        let badge = BadgeView()
        badge.translatesAutoresizingMaskIntoConstraints = false
        badge.setContentCompressionResistancePriority(.required, for: .horizontal)
        badge.configureHidden()
        firstTwoRows.addSubview(badge)
        let amountConstraint = amountLabel.leadingAnchor.constraint(greaterThanOrEqualTo: badge.trailingAnchor, constant: 8)
        NSLayoutConstraint.activate([
            badge.leadingAnchor.constraint(equalTo: titleLabel.trailingAnchor, constant: 4),
            badge.centerYAnchor.constraint(equalTo: titleLabel.centerYAnchor),
        ])
        perpsBadgeAmountConstraint = amountConstraint
        perpsBadgeIfLoaded = badge
        return badge
    }()

    private let rightChevron: UIImageView = {
        let imageView = UIImageView(image: .airBundle("RightArrowIcon"))
        imageView.translatesAutoresizingMaskIntoConstraints = false
        return imageView
    }()
    private let amountContainer: WSensitiveData<UILabel> = .init(cols: 12, rows: 2, cellSize: 9, cornerRadius: 5, theme: .adaptive, alignment: .trailing, reservesMaskWidth: true)
    private let amountLabel = WAmountLabel()
    private let amount2Container: WSensitiveData<UILabel> = .init(cols: 9, rows: 2, cellSize: 7, cornerRadius: 4, theme: .adaptive, alignment: .trailing, reservesMaskWidth: true)
    private let amount2Label = NumericTransitionLabel()
    /// The activity whose amounts the row shows, so that only a change of its own amounts rolls, as in another base
    /// currency, and not another activity's on a reused row
    private var amountActivityID: String?
    private var animatesAmounts = false
    private var amountIcons = AmountIcons()

    private(set) var nftView: NftPreviewLarge = .init()
    private var nftViewConstraints: [NSLayoutConstraint] = []

    var commentView: BubbleView = .init()
    private var commentViewConstraints: [NSLayoutConstraint] = []
    private var commentViewLeadingConstraint: NSLayoutConstraint!
    private var commentViewTrailingConstraint: NSLayoutConstraint!
    private var firstTwoRowsTrailingConstraint: NSLayoutConstraint!
    private var firstTwoRowsTrailingToChevronConstraint: NSLayoutConstraint!

    var nftAndCommentConstraint: NSLayoutConstraint!

    weak var delegate: Delegate? = nil
    var activity: ApiActivity?
    private var contextMenuInteraction: ContextMenuInteraction?
    private var trackedValue: Double?
    private var timestampDisplayMode: ActivityTimestampDisplayMode = .timeOnly
    private var displayedTimestamp: String?
    /// The status of the long operation the activity started, which its icon shows
    private var operationStatus: ActivityAccessoryStatus?

    private var viewModel: ActivityCellViewModel?

    private var observeAccountAndActivity: ObserveToken?

    public override init(frame: CGRect) {
        super.init(frame: frame)
        setupViews()
    }

    @available(*, unavailable)
    public required init?(coder: NSCoder) { nil }

    public override func prepareForReuse() {
        super.prepareForReuse()
        activity = nil
        displayedTimestamp = nil
        contentView.alpha = 1
        setShowsRightChevron(false)
        resetTitleVisibility()
        amountContainer.resetReveal()
        amount2Container.resetReveal()
        nftView.stopNftAnimationPlayback()
        setContextMenuInteraction(nil)
    }

    @objc private func itemSelected() {
        if let activity, let delegate {
            delegate.onSelect(transaction: activity)
        }
    }

    func setupViews() {
        accessibilityIdentifier = "activity_row"
        isExclusiveTouch = true
        layer.cornerRadius = 20

        contentView.isUserInteractionEnabled = true
        contentView.backgroundColor = .clear
        contentView.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(itemSelected)))
        // setup whole cell as a vertical stack view

        mainView.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(mainView)
        NSLayoutConstraint.activate([
            mainView.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 10),
            mainView.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 12),
            mainView.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -12),
            mainView.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -10).withPriority(.init(999)), // affordance for cell separator
        ])

        // MARK: left icon
        mainView.addSubview(iconView)
        NSLayoutConstraint.activate([
            iconView.topAnchor.constraint(equalTo: mainView.topAnchor),
            iconView.leadingAnchor.constraint(equalTo: mainView.leadingAnchor),
        ])

        firstTwoRows.accessibilityIdentifier = "firstTwoRows"
        firstTwoRows.translatesAutoresizingMaskIntoConstraints = false
        mainView.addSubview(firstTwoRows)
        mainView.addSubview(rightChevron)
        rightChevron.isHidden = true

        firstTwoRowsTrailingConstraint = firstTwoRows.trailingAnchor.constraint(equalTo: mainView.trailingAnchor)
        firstTwoRowsTrailingToChevronConstraint = firstTwoRows.trailingAnchor.constraint(equalTo: rightChevron.leadingAnchor, constant: -10)
        firstTwoRowsTrailingToChevronConstraint.isActive = false
        NSLayoutConstraint.activate([
            firstTwoRows.topAnchor.constraint(equalTo: mainView.topAnchor),
            firstTwoRows.bottomAnchor.constraint(equalTo: mainView.bottomAnchor).withPriority(.init(500)),
            firstTwoRowsTrailingConstraint,
            firstTwoRows.leadingAnchor.constraint(equalTo: iconView.trailingAnchor, constant: 10),

            rightChevron.trailingAnchor.constraint(equalTo: mainView.trailingAnchor),
            rightChevron.centerYAnchor.constraint(equalTo: firstTwoRows.centerYAnchor),
        ])

        // MARK: address
        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        firstTwoRows.addSubview(titleLabel)
        titleLabel.applyTextStyle(.calloutEmphasized)
        titleLabel.accessibilityIdentifier = "activity_row_title"
        titleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        NSLayoutConstraint.activate([
            titleLabel.topAnchor.constraint(equalTo: firstTwoRows.topAnchor, constant: 1.667),
            titleLabel.leadingAnchor.constraint(equalTo: firstTwoRows.leadingAnchor),
            titleLabel.trailingAnchor.constraint(lessThanOrEqualTo: firstTwoRows.trailingAnchor)
        ])

        scamBadge.translatesAutoresizingMaskIntoConstraints = false
        firstTwoRows.addSubview(scamBadge)
        scamBadge.contentMode = .center
        scamBadge.setContentCompressionResistancePriority(.required, for: .horizontal)
        NSLayoutConstraint.activate([
            scamBadge.bottomAnchor.constraint(equalTo: titleLabel.firstBaselineAnchor, constant: 2),
            scamBadge.leadingAnchor.constraint(equalTo: titleLabel.trailingAnchor, constant: 4.333),
        ])
        scamBadge.isHidden = true
        scamBadge.isAccessibilityElement = true
        scamBadge.accessibilityIdentifier = "activity_row_scam_badge"
        scamBadge.accessibilityLabel = lang("Scam")

        // MARK: type + time
        detailsLabel.translatesAutoresizingMaskIntoConstraints = false
        firstTwoRows.addSubview(detailsLabel)
        NSLayoutConstraint.activate([
            detailsLabel.heightAnchor.constraint(equalToConstant: 18),
            detailsLabel.leadingAnchor.constraint(equalTo: titleLabel.leadingAnchor),
            detailsLabel.topAnchor.constraint(equalTo: titleLabel.bottomAnchor, constant: 1)
        ])
        detailsLabel.applyTextStyle(.supporting)
        detailsLabel.accessibilityIdentifier = "activity_row_details"
        detailsLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        detailsLabel.lineBreakMode = .byTruncatingMiddle

        // MARK: amount1
        amountLabel.applyTextStyle(.callout, content: .technical)
        amountLabel.translatesAutoresizingMaskIntoConstraints = false
        amountContainer.addContent(amountLabel)
        firstTwoRows.addSubview(amountContainer)
        NSLayoutConstraint.activate([
            amountLabel.leadingAnchor.constraint(greaterThanOrEqualTo: titleLabel.trailingAnchor, constant: 8),
            amountLabel.firstBaselineAnchor.constraint(equalTo: titleLabel.firstBaselineAnchor),
        ])
        scamBadgeAmountConstraint = amountLabel.leadingAnchor.constraint(greaterThanOrEqualTo: scamBadge.trailingAnchor, constant: 8)

        // MARK: amount2
        amount2Label.applyTextStyle(.supporting, content: .technical)
        amount2Label.textColor = .air.secondaryLabel
        amount2Label.translatesAutoresizingMaskIntoConstraints = false
        amount2Label.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
        amount2Container.addContent(amount2Label)
        firstTwoRows.addSubview(amount2Container)
        NSLayoutConstraint.activate([
            amount2Label.heightAnchor.constraint(greaterThanOrEqualTo: detailsLabel.heightAnchor),
            amount2Label.firstBaselineAnchor.constraint(equalTo: detailsLabel.firstBaselineAnchor),
            amount2Label.leadingAnchor.constraint(greaterThanOrEqualTo: detailsLabel.trailingAnchor, constant: 6)
        ])

        NSLayoutConstraint.activate([
            firstTwoRows.heightAnchor.constraint(equalToConstant: 40)
        ])

        amountIcons.translatesAutoresizingMaskIntoConstraints = false
        firstTwoRows.addSubview(amountIcons)

        let amountLabelTrailingConstraint = amountLabel.trailingAnchor.constraint(equalTo: firstTwoRows.trailingAnchor)
        let amount2LabelTrailingConstraint = amount2Label.trailingAnchor.constraint(equalTo: firstTwoRows.trailingAnchor)
        NSLayoutConstraint.activate([
            amountLabelTrailingConstraint,
            amount2LabelTrailingConstraint,
            amountIcons.topAnchor.constraint(equalTo: firstTwoRows.topAnchor),
            amountIcons.bottomAnchor.constraint(equalTo: firstTwoRows.bottomAnchor),
            amountIcons.trailingAnchor.constraint(equalTo: firstTwoRows.trailingAnchor)
        ])
        amountIcons.attachTo(
            amountLabelTrailingConstraint: amountLabelTrailingConstraint,
            amountLabelBaselineAnchor: amountLabel.firstBaselineAnchor,
            amount2LabelTrailingConstraint: amount2LabelTrailingConstraint
        )

        amountContainer.isTapToRevealEnabled = false
        amount2Container.isTapToRevealEnabled = false

        // MARK: Nft

        nftView.translatesAutoresizingMaskIntoConstraints = false
        mainView.addSubview(nftView)
        nftViewConstraints = [
            nftView.topAnchor.constraint(equalTo: firstTwoRows.bottomAnchor, constant: 6),
            nftView.bottomAnchor.constraint(equalTo: mainView.bottomAnchor).withPriority(.init(510)),
            nftView.leadingAnchor.constraint(equalTo: firstTwoRows.leadingAnchor),
            nftView.trailingAnchor.constraint(lessThanOrEqualTo: mainView.trailingAnchor),
        ]

        // MARK: Comment

        commentView.translatesAutoresizingMaskIntoConstraints = false
        mainView.addSubview(commentView)
        commentViewConstraints = [
            commentView.topAnchor.constraint(equalTo: firstTwoRows.bottomAnchor, constant: 6).withPriority(.init(910)),
            commentView.bottomAnchor.constraint(equalTo: mainView.bottomAnchor),

            commentView.leadingAnchor.constraint(greaterThanOrEqualTo: firstTwoRows.leadingAnchor),
            commentView.trailingAnchor.constraint(lessThanOrEqualTo: mainView.trailingAnchor),
        ]
        commentViewLeadingConstraint = commentView.leadingAnchor.constraint(equalTo: firstTwoRows.leadingAnchor)
        commentViewTrailingConstraint = commentView.trailingAnchor.constraint(equalTo: mainView.trailingAnchor)

        // MARK: Shared constraints
        nftAndCommentConstraint = commentView.topAnchor.constraint(equalTo: nftView.bottomAnchor, constant: 6).withPriority(.init(920))

        updateTheme()
    }

    public func setContextMenuInteraction(_ interaction: ContextMenuInteraction?) {
        contextMenuInteraction?.detach()
        contextMenuInteraction = interaction
        interaction?.attach(to: self)
    }

    private func updateTheme() {
        baseBackgroundColor = UIColor.air.groupedItem
        contentView.backgroundColor = .clear
        highlightBackgroundColor = UIColor.air.highlight
        skeletonView?.backgroundColor = UIColor.air.groupedItem
        detailsLabel.textColor = UIColor.air.secondaryLabel
        amount2Label.textColor = UIColor.air.secondaryLabel
    }

    private func setShowsRightChevron(_ shows: Bool) {
        rightChevron.isHidden = !shows
        firstTwoRowsTrailingConstraint.isActive = !shows
        firstTwoRowsTrailingToChevronConstraint.isActive = shows
    }

    private func showMainContent() {
        if skeletonView?.alpha ?? 0 > 0 {
            skeletonView?.alpha = 0
            mainView.alpha = 1
        }
    }

    private func resetTitleVisibility() {
        centeredLabelIfLoaded?.isHidden = true
        titleLabel.isHidden = false
        detailsLabel.isHidden = false
    }

    private func configureWithoutAnimation(_ configure: () -> Void) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)

        configure()

        UIView.performWithoutAnimation {
            setNeedsLayout()
            layoutIfNeeded()
        }

        CATransaction.commit()
    }

    // MARK: - Configure

    public func configure(
        with activity: ApiActivity,
        accountContext: AccountContext,
        delegate: Delegate,
        showsRightChevron: Bool = false,
        timestampDisplayMode: ActivityTimestampDisplayMode = .timeOnly
    ) {
        showMainContent()
        self.activity = activity
        self.delegate = delegate
        self.timestampDisplayMode = timestampDisplayMode
        setShowsRightChevron(showsRightChevron)
        resetTitleVisibility()

        let viewModel = configureViewModel(accountId: accountContext.accountId, activity: activity, isEmulation: false)

        operationStatus = OperationsStore.shared.activityStatus(activity, accountId: accountContext.accountId)
        perpsTrade = makePerpsTrade(activity: activity, accountId: accountContext.accountId)
        configureIcon(activity: activity)

        configureWithoutAnimation {
            configureTitle(activity: activity, accountChains: accountContext.account.supportedChains)
            configurePerpsHeading()
            configureDetails(.init(
                activity: activity,
                accountContext: accountContext,
                isEmulation: false,
                timestampDisplayMode: timestampDisplayMode
            ))
            configureAmount(.init(activity: activity, tokenStore: viewModel.tokenStore, isEmulation: false))
            configureAmount2(.init(activity: activity, tokenStore: viewModel.tokenStore, isEmulation: false))
            configureSensitiveData(activity: activity)
            configureNft(activity: activity, accountContext: accountContext)
            configureComment(activity: activity)

            nftAndCommentConstraint.isActive = !nftView.isHidden && !commentView.isHidden
        }
    }

    public func configurePreview(with activity: ApiActivity, accountContext: AccountContext, tokenStore: _TokenStore) {
        showMainContent()
        self.activity = activity
        self.delegate = nil
        self.timestampDisplayMode = .timeOnly
        setShowsRightChevron(false)
        configureViewModel(accountId: accountContext.accountId, activity: activity, tokenStore: tokenStore, isEmulation: true)

        operationStatus = nil
        perpsTrade = makePerpsTrade(activity: activity, accountId: accountContext.accountId)
        configureIcon(activity: activity)

        configureWithoutAnimation {
            let shouldShowCenteredTitle = activity.shouldShowCenteredTitle
            if shouldShowCenteredTitle {
                configureCenteredLabel(activity: activity)
            }
            configureTitle(activity: activity, isEmulation: true, accountChains: accountContext.account.supportedChains)
            configurePerpsHeading()
            configureDetails(.init(activity: activity, accountContext: accountContext, isEmulation: true))
            centeredLabelIfLoaded?.isHidden = !shouldShowCenteredTitle
            titleLabel.isHidden = shouldShowCenteredTitle
            detailsLabel.isHidden = shouldShowCenteredTitle

            configureAmount(.init(activity: activity, tokenStore: tokenStore, isEmulation: true))
            configureAmount2(.init(activity: activity, tokenStore: tokenStore, isEmulation: true))
            configureSensitiveData(activity: activity)
            configureNft(activity: activity, accountContext: accountContext)
            configureComment(activity: activity)

            nftAndCommentConstraint.isActive = !nftView.isHidden && !commentView.isHidden
        }
    }

    @discardableResult
    private func configureViewModel(accountId: String, activity: ApiActivity, tokenStore: _TokenStore? = nil, isEmulation: Bool) -> ActivityCellViewModel {
        if let viewModel {
            viewModel.activity = activity
            if let tokenStore {
                viewModel.tokenStore = tokenStore
            }
            viewModel.isEmulation = isEmulation
            viewModel.$account.accountId = accountId
            return viewModel
        } else {
            let viewModel = ActivityCellViewModel(accountId: accountId, activity: activity, tokenStore: tokenStore, isEmulation: isEmulation)
            self.viewModel = viewModel
            observeAccountAndActivity = observe { [weak self] in
                guard let self, let viewModel = self.viewModel else { return }
                let activity = viewModel.activity
                if let chain = getChainByTokenId(activity.tokenId), let peerAddress = activity.peerAddress {
                    _ = viewModel.$account.getLocalName(chain: chain, address: peerAddress)
                }
                let details = ConfigureDetailsOptions(
                    activity: activity,
                    accountContext: viewModel.$account,
                    isEmulation: viewModel.isEmulation,
                    timestampDisplayMode: timestampDisplayMode
                )
                // The trade of a Futures action replaces what the row knows once the Futures history brings it, its icon too
                let shownIcon = perpsTrade.map { ($0.glyph, $0.operationStatus == .failed) }
                perpsTrade = makePerpsTrade(activity: activity, accountId: viewModel.$account.accountId)
                let icon = perpsTrade.map { ($0.glyph, $0.operationStatus == .failed) }
                if icon?.0 != shownIcon?.0 || icon?.1 != shownIcon?.1 {
                    configureIcon(activity: activity)
                }
                configurePerpsHeading()
                configureDetails(details)
                if details.operationStatus != operationStatus {
                    operationStatus = details.operationStatus
                    iconView.configureActivityAccessory(details.operationStatus ?? activityAccessoryStatus(for: activity))
                }
                animatesAmounts = amountActivityID == activity.id
                amountActivityID = activity.id
                configureAmount(.init(activity: activity, tokenStore: viewModel.tokenStore, isEmulation: viewModel.isEmulation))
                configureAmount2(.init(activity: activity, tokenStore: viewModel.tokenStore, isEmulation: viewModel.isEmulation))
                animatesAmounts = false
                configureSensitiveData(activity: activity)
            }
            return viewModel
        }
    }

    public func updateToken() {
        guard let activity, let viewModel else { return }
        if amountIcons.hasUnloadedIcons {
            configureAmount(.init(activity: activity, tokenStore: viewModel.tokenStore, isEmulation: viewModel.isEmulation))
        }
        if !amount2Label.isHidden, case .transaction(let tx) = activity, let token = viewModel.tokenStore[tx.tokenId], token.price != self.trackedValue {
            animatesAmounts = amountActivityID == activity.id
            configureAmount2(.init(activity: activity, tokenStore: viewModel.tokenStore, isEmulation: viewModel.isEmulation))
            animatesAmounts = false
        }
    }

    /// The Futures action of a perps row of the wallet feed, from its trade once the Futures history has it. A row whose
    /// trade the history lacks asks for it.
    private func makePerpsTrade(activity: ApiActivity, accountId: String) -> PerpsTradeActivity? {
        guard case .perps(let perps) = activity, let operation = perps.operation else { return nil }
        let store = PerpsStore.shared
        let fill = store.fill(accountId: accountId, for: perps)
        // A leverage change makes no trade, and one under way has none yet
        if fill == nil, !perps.isPending, operation.kind != "leverage" {
            store.loadHistoryIfStale(accountId: accountId)
        }
        return PerpsTradeActivity.make(walletActivity: perps, fill: fill, asset: store.asset(id: operation.assetId),
                                       order: OperationsStore.shared.perpsOrder(for: perps, accountId: accountId),
                                       quote: store.reviewedQuote(accountId: accountId, for: perps),
                                       withdrawalStop: store.withdrawalStop(accountId: accountId, for: perps))
    }

    /// A Futures action has the icon Futures lists it with
    private func configureIcon(activity: ApiActivity) {
        guard let perpsTrade else {
            iconView.config(with: activity, operationStatus: operationStatus)
            return
        }
        let icon = perpsTrade.icon
        iconView.config(activityImage: icon.image, gradientColors: icon.gradientColors)
        iconView.configureActivityAccessory(operationStatus ?? perpsTrade.operationStatus)
    }

    /// A Futures action is titled as Futures lists it, with its position's direction and leverage after the title
    private func configurePerpsHeading() {
        guard let perpsTrade else {
            perpsBadgeIfLoaded?.configureHidden()
            perpsBadgeAmountConstraint?.isActive = false
            return
        }
        titleLabel.text = perpsTrade.title
        if perpsTrade.badge.isEmpty {
            perpsBadge.configureHidden()
        } else {
            perpsBadge.configureTokenLabel(text: perpsTrade.badge, style: .regular, content: .default)
        }
        perpsBadgeAmountConstraint?.isActive = !perpsBadge.isHidden
    }

    private func configureCenteredLabel(activity: ApiActivity) {
        centeredLabel.text = activity.displayTitle.future
    }

    func configureTitle(activity: ApiActivity, isEmulation: Bool = false, accountChains: Set<ApiChain>? = nil) {
        if isEmulation {
            titleLabel.text = activity.displayTitle.future
        } else {
            titleLabel.text = activity.resolvedOptimisticDisplayTitle(accountChains: accountChains)
        }

        let isScam = activity.isScamTransaction
        // Keep the action and warning readable before truncating a scam token's symbol.
        titleLabel.setContentCompressionResistancePriority(isScam ? .init(751) : .defaultLow, for: .horizontal)
        scamBadgeAmountConstraint.isActive = isScam
        if isScam {
            if scamBadge.image == nil {
                scamBadge.image = .airBundle("ScamBadge")
            }
            scamBadge.isHidden = false
        } else {
            scamBadge.isHidden = true
        }
    }

    @MainActor struct ConfigureDetailsOptions {
        enum AddressLabel {
            case from
            case on
            case to

            var localize: (String) -> String {
                switch self {
                case .from: L10n.transactionFrom
                case .on: L10n.transactionOn
                case .to: L10n.transactionTo
                }
            }
        }

        var activity: ApiActivity
        var isMultichain = false
        var stakingState: ApiStakingState?
        var accountChains: Set<ApiChain> = []
        var isEmulation: Bool
        var timestampDisplayMode: ActivityTimestampDisplayMode
        /// Read from `OperationsStore`, so an observation that builds the options follows the operation
        var operationStatus: ActivityAccessoryStatus?
        var address: String = ""
        var addressLabel: AddressLabel = .to
        init(
            activity: ApiActivity,
            accountContext: AccountContext,
            isEmulation: Bool,
            timestampDisplayMode: ActivityTimestampDisplayMode = .timeOnly
        ) {
            self.activity = activity
            self.isEmulation = isEmulation
            self.timestampDisplayMode = timestampDisplayMode
            self.accountChains = accountContext.account.supportedChains
            if !isEmulation {
                operationStatus = OperationsStore.shared.activityStatus(activity, accountId: accountContext.accountId)
            }
            if  case .transaction(let transaction) = activity {
                let chain = getChainByTokenId(transaction.tokenId) ?? FALLBACK_CHAIN
                isMultichain = accountContext.account.isMultichain
                if activity.shouldShowTransactionAnnualYield {
                    stakingState = accountContext.stakingData?.byTokenId(activity.tokenId)
                }
                if let address = transaction.extra?.dex?.displayName ?? transaction.extra?.marketplace?.displayName {
                    self.address = address
                    self.addressLabel = .on
                } else {
                    self.addressLabel = transaction.isIncoming ? .from : .to
                    let vm = AddressViewModel.fromTransaction(transaction, chain: chain, addressKind: .peer).withLocalName(account: accountContext)
                    if let name = vm.name {
                        self.address = name
                    } else {
                        self.address = formatStartEndAddress(vm.address ?? "", prefix: 4, suffix: 4)
                    }
                }
            }
        }
    }

    @discardableResult public func updateDate(relativeTo now: Date) -> Date? {
        guard let activity, let viewModel, !viewModel.isEmulation, mainView.alpha > 0 else { return nil }
        let timestamp = ActivityDateFormatting.timestampText(for: activity.timestampDate, mode: timestampDisplayMode, relativeTo: now)
        if timestamp != displayedTimestamp {
            configureDetails(.init(
                activity: activity, accountContext: viewModel.$account, isEmulation: false,
                timestampDisplayMode: timestampDisplayMode
            ), relativeTo: now)
        }
        return ActivityDateFormatting.getNextTimestampUpdate(
            for: activity.timestampDate, mode: timestampDisplayMode, relativeTo: now
        )
    }

    func configureDetails(_ options: ConfigureDetailsOptions, relativeTo now: Date = .now) {
        let activity = options.activity
        let attr = NSMutableAttributedString()
        let detailsAttributes: [NSAttributedString.Key: Any] = [
            .font: WTypography.uiFont(.supporting)
        ]

        switch activity {
        case .transaction(let transaction):
            if let operationStatus = options.operationStatus {
                let status = lang(operationStatus == .failed ? "Failed" : "In Progress")
                attr.append(NSAttributedString(string: status, attributes: detailsAttributes))
            } else if transaction.status == .failed {
                attr.append(NSAttributedString(string: lang("Failed"), attributes: detailsAttributes))
            }

            if activity.shouldShowTransactionAddress(in: .list) {
                if !attr.string.isEmpty {
                    attr.append(NSAttributedString(string: " · ", attributes: detailsAttributes))
                }

                let addressFont = WTypography.uiFont(.supportingStrong, content: .technical)
                var address = NSAttributedString(string: options.address, attributes: [
                    .font: addressFont
                ])

                if let chain = getChainByTokenId(activity.tokenId) {
                    address = ChainIcon(chain).prepended(to: options.address, font: addressFont, separator: .hairline)
                }

                attr.append(attributedLocalizedString(
                    attributes: detailsAttributes,
                    argument: address,
                    localize: options.addressLabel.localize
                ))

            }

            if activity.shouldShowTransactionAnnualYield, let stakingState = options.stakingState {
                if !attr.string.isEmpty {
                    attr.append(NSAttributedString(string: " · ", attributes: detailsAttributes))
                }
                let annualYield = NSAttributedString(string: "\(stakingState.yieldType.rawValue) \(stakingState.annualYield.value)%", attributes: [
                    .font: WTypography.uiFont(.supportingStrong, content: .technical)
                ])
                attr.append(attributedLocalizedString(
                    attributes: detailsAttributes,
                    argument: annualYield,
                    localize: L10n.atAnnualYield
                ))
            } else {
                // TODO: auction bid, nft bought
            }
        case .swap(let swap):
            var status: String?
            switch swap.displayStatus(accountChains: options.accountChains) {
            case .waitingForPayment:
                status = lang("Waiting for Payment")
            case .pending:
                status = lang("In Progress")
            case .hold:
                status = lang("On Hold")
            case .expired:
                status = lang("Expired")
            case .refunded:
                status = lang("Refunded")
            case .failed:
                status = lang("Failed")
            case .completed:
                status = nil
            }
            if let status {
                attr.append(NSAttributedString(string: status, attributes: detailsAttributes))
            }
        case .perps(let perps):
            // A Futures action names how it went before its time, as Futures lists it; its title names the market. A close
            // whose proceeds didn't reach the wallet tells that in place of its status.
            if let note = perpsTrade?.note {
                attr.append(NSAttributedString(string: note, attributes: detailsAttributes))
            } else if let perpsTrade {
                switch options.operationStatus ?? perpsTrade.operationStatus {
                case .pending?, .pendingTrusted?:
                    attr.append(NSAttributedString(string: lang("In Progress"), attributes: detailsAttributes))
                case .failed?, .expired?:
                    attr.append(NSAttributedString(string: lang("Failed"), attributes: detailsAttributes))
                case .hold?, nil:
                    break
                }
            } else if perps.isError {
                attr.append(NSAttributedString(string: lang("Failed"), attributes: detailsAttributes))
            }
        }
        if !options.isEmulation {
            if !attr.string.isEmpty {
                attr.append(NSAttributedString(string: " · ", attributes: detailsAttributes))
            }
            let timestamp = ActivityDateFormatting.timestampText(
                for: activity.timestampDate,
                mode: options.timestampDisplayMode,
                relativeTo: now
            )
            displayedTimestamp = timestamp
            attr.append(NSAttributedString(string: timestamp, attributes: [
                .font: WTypography.uiFont(.supporting, content: .technical)
            ]))
        }
        detailsLabel.textColor = UIColor.air.secondaryLabel
        if detailsLabel.attributedText != attr { detailsLabel.attributedText = attr }
    }

    struct ConfigureAmountOptions {
        var activity: ApiActivity
        /// The token the wallet sends or receives: the one of a transfer, or of the transfer of a perps operation
        var transactionToken: ApiToken?
        var baseCurrency: MBaseCurrency
        var isEmulation: Bool

        // Required, as a redraw that forgets it would show an unsigned record as added
        init(activity: ApiActivity, tokenStore: _TokenStore, isEmulation: Bool) {
            if case .transaction(let transaction) = activity {
                transactionToken = tokenStore[transaction.tokenId]
            } else if case .perps(let perps) = activity {
                transactionToken = tokenStore[perps.tokenId]
            }
            self.baseCurrency = tokenStore.baseCurrency
            self.activity = activity
            self.isEmulation = isEmulation
        }
    }

    func configureAmount(_ options: ConfigureAmountOptions) {
        let activity = options.activity
        let displayMode = activity.amountDisplayMode
        // An emulated record, as on the 2FA confirmation, is not sent yet
        let isPreparedRecord = !options.isEmulation && !getIsActivityPendingForUser(activity)
            && activity.transaction.map { $0.reserveKeyRegistration != nil && $0.status != .failed } ?? false

        switch activity {
        case .transaction(let transaction):
            if isPreparedRecord {
                amountLabel.attributedText = NSAttributedString(string: lang("$qp_history_added_short"), attributes: [
                    .font: WTypography.uiFont(.callout),
                    .foregroundColor: UIColor.label,
                ])
                amountIcons.setHideMode()
            } else if displayMode != .hide, let token = options.transactionToken {
                let amount = TokenAmount(transaction.amount, token)
                let color: UIColor = transaction.type == .stake
                    ? .air.textPurple
                    : transaction.isIncoming && displayMode != .approval ? UIColor.air.positiveAmount : UIColor.label
                let amountString: NSAttributedString
                if displayMode == .approval {
                    amountString = NSAttributedString(string: transaction.formatApprovalAmount(token: token), attributes: [
                        .font: WTypography.uiFont(.callout, content: .technical),
                        .foregroundColor: color,
                    ])
                } else {
                    amountString = amount.formatAttributed(
                        format: .init(
                            preset: transaction.activityAmountPreset,
                            showPlus: displayMode == .normal,
                            showMinus: displayMode == .normal,
                            roundHalfUp: false
                        ),
                        integerFont: WTypography.uiFont(.callout, content: .technical),
                        fractionFont: WTypography.uiFont(.callout, content: .technical),
                        symbolFont: WTypography.uiFont(.callout, content: .technical),
                        integerColor: color,
                        fractionColor: color,
                        symbolColor: color
                    )
                }
                amountLabel.attributedText = amountString
                if displayMode == .hide {
                    amountIcons.setHideMode()
                } else {
                    amountIcons.setTransactionMode(token: token)
                }
            } else {
                amountLabel.text = nil
                amountIcons.setHideMode()
            }

        case .swap(let swap):
            if let fromToken = swap.fromToken, let toToken = swap.toToken {
                let fromDecimalAmount = TokenAmount(-swap.fromAmount.exactBigintAmount(decimals: fromToken.decimals), fromToken)
                let from = fromDecimalAmount.formatted(.defaultAdaptive, showMinus: true, roundHalfUp: false)
                amountLabel.attributedText = swapAmountText(text: from, swap: swap, isFrom: true)
                amountIcons.setSwapMode(fromToken: fromToken, toToken: toToken)
            } else {
                amountLabel.attributedText = nil
                amountIcons.setHideMode()
            }

        case .perps(let perps):
            let parsedAmount = options.transactionToken.map { PerpsFormatting.parseAmount(perps.amount, in: $0) }
            if let perpsTrade {
                // In the base currency, as Futures lists the trade
                amountLabel.setAttributedText(NSAttributedString(string: perpsTrade.amount.text, attributes: [
                    .font: WTypography.uiFont(.callout, content: .technical),
                    .foregroundColor: perpsTrade.amount.tone.uiColor,
                ]), animated: animatesAmounts)
                amountIcons.setHideMode()
            } else if displayMode != .hide, var amount = parsedAmount, let magnitude = amount.optionalAmount {
                amount.optionalAmount = perps.isIncoming ? abs(magnitude) : -abs(magnitude)
                let color: UIColor = perps.isIncoming && !perps.isError ? UIColor.air.positiveAmount : UIColor.label
                amountLabel.attributedText = amount.formatAttributed(
                    format: .init(preset: .defaultAdaptive, showPlus: true, showMinus: true, roundHalfUp: false),
                    integerFont: WTypography.uiFont(.callout, content: .technical),
                    fractionFont: WTypography.uiFont(.callout, content: .technical),
                    symbolFont: WTypography.uiFont(.callout, content: .technical),
                    integerColor: color,
                    fractionColor: color,
                    symbolColor: color
                )
                amountIcons.setTransactionMode(token: amount.type)
            } else {
                amountLabel.text = nil
                amountIcons.setHideMode()
            }
        }

        amountLabel.isHidden = perpsTrade.map { $0.amount.text.isEmpty } ?? (displayMode == .hide && !isPreparedRecord)
    }

    private func swapAmountText(text: String, swap: ApiSwapActivity, isFrom: Bool) -> NSAttributedString {
        var color: UIColor
        if swap.cex?.status == .hold {
            color = .air.secondaryLabel
        } else {
            switch swap.status {
            case .expired, .failed:
                color = .air.error
            case .pending, .pendingTrusted, .confirmed, .completed:
                color = isFrom ? .air.secondaryLabel : .air.positiveAmount
            }
        }

        return NSAttributedString(string: text, attributes: [
            .foregroundColor: color,
            .font: WTypography.uiFont(isFrom ? .supporting : .callout, content: .technical)
        ])
    }

    func configureAmount2(_ options: ConfigureAmountOptions) {
        let activity = options.activity

        amount2Label.applyTextStyle(.supporting, content: .technical)
        amount2Label.textColor = UIColor.air.secondaryLabel

        let displayMode = activity.amountDisplayMode
        amount2Label.isHidden = displayMode == .hide || displayMode == .approval

        switch activity {
        case .transaction(let transaction):
            if displayMode != .hide, displayMode != .approval,
               let token = options.transactionToken, let price = token.price {
                let amount: BaseCurrencyAmount = TokenAmount(transaction.amount, token).convertTo(options.baseCurrency, exchangeRate: price)
                let color = UIColor.air.secondaryLabel
                let amountString = amount.formatAttributed(
                    format: .init(
                        preset: .baseCurrencyEquivalent,
                        showMinus: false,
                        roundHalfUp: false
                    ),
                    integerFont: WTypography.uiFont(.supporting, content: .technical),
                    fractionFont: WTypography.uiFont(.supporting, content: .technical),
                    symbolFont: WTypography.uiFont(.supporting, content: .technical),
                    integerColor: color,
                    fractionColor: color,
                    symbolColor: color
                )
                amount2Label.setAttributedText(amountString, animated: animatesAmounts)
                self.trackedValue = token.price
            } else {
                amount2Label.text = nil
                self.trackedValue = nil
            }
        case .swap(let swap):
            if let toToken = swap.toToken {
                let toDecimalAmount = TokenAmount(swap.toAmount.exactBigintAmount(decimals: toToken.decimals), toToken)
                let to = toDecimalAmount.formatted(.defaultAdaptive, showPlus: true, showMinus: false, roundHalfUp: false)
                amount2Label.attributedText = swapAmountText(text: to, swap: swap, isFrom: false)
            } else {
                amount2Label.attributedText = nil
            }
            self.trackedValue = nil
        case .perps:
            // What the value is, as Futures lists the trade: what it put in, or its result after fees
            let detail = perpsTrade?.detail ?? ""
            amount2Label.text = detail
            amount2Label.isHidden = detail.isEmpty
            self.trackedValue = nil
        }
    }


    func configureSensitiveData(activity: ApiActivity?) {
        // A Futures action shows its value whether or not money reached the wallet, and a bare transfer has no second line
        let hasAmount = perpsTrade.map { !$0.amount.text.isEmpty } ?? activity.map { $0.amountDisplayMode != .hide } ?? false
        let hasAmount2 = perpsTrade.map { !$0.detail.isEmpty } ?? (activity?.perps == nil && hasAmount)
        if let activity, hasAmount || hasAmount2 {
            let amountCols = 4 + abs(activity.id.hash % 8)
            let fiatAmountCols = 5 + (amountCols % 6)
            amountContainer.setCols(amountCols)
            amount2Container.setCols(fiatAmountCols)
            if let tx = activity.transaction, tx.type != .approval, tx.isIncoming, tx.amount > 0, tx.nft == nil {
                amountContainer.setTheme(.color(UIColor.air.positiveAmount))
            } else if perpsTrade == nil, let perps = activity.perps, perps.isIncoming, !perps.isError {
                amountContainer.setTheme(.color(UIColor.air.positiveAmount))
            } else {
                amountContainer.setTheme(.adaptive)
            }
        }
        amountContainer.isDisabled = !hasAmount
        amount2Container.isDisabled = !hasAmount2
    }

    func configureNft(activity: ApiActivity?, accountContext: AccountContext? = nil) {

        if activity?.isScamTransaction != true, let nft = activity?.transaction?.nft {
            guard let accountContext = accountContext ?? viewModelAccountContext else {
                nftView.stopNftAnimationPlayback()
                nftView.isHidden = true
                NSLayoutConstraint.deactivate(nftViewConstraints)
                return
            }
            nftView.setNft(resolvedNftForActivityPreview(nft, accountContext: accountContext), accountContext: accountContext)
            nftView.isHidden = false
            NSLayoutConstraint.activate(nftViewConstraints)
        } else {
            if let accountContext = accountContext ?? viewModelAccountContext {
                nftView.setNft(nil, accountContext: accountContext)
            }
            nftView.stopNftAnimationPlayback()
            nftView.isHidden = true
            NSLayoutConstraint.deactivate(nftViewConstraints)
        }
    }

    private var viewModelAccountContext: AccountContext? {
        guard let viewModel else { return nil }
        return viewModel.$account
    }

    private func resolvedNftForActivityPreview(_ nft: ApiNft, accountContext: AccountContext) -> ApiNft {
        NftStore.nftWithStoredTelegramGiftLottie(accountId: accountContext.accountId, nft: nft)
    }

    public override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = touches.first else { return }
        let location = touch.location(in: mainView)
        if nftView.isHidden || !nftView.frame.contains(location) {
            super.touchesBegan(touches, with: event)
        }
    }

    func configureComment(activity: ApiActivity?) {

        let hasComment: Bool
        let shouldShowComment = activity?.shouldShowTransactionComment == true
        let isIncoming = activity?.transaction?.isIncoming == true

        if shouldShowComment, let tx = activity?.transaction, let commment = tx.comment?.nilIfEmpty {
            commentView.setComment(commment, direction: isIncoming ? .incoming : .outgoing, isError: tx.status == .failed)
            hasComment = true
        } else if shouldShowComment, let tx = activity?.transaction, tx.encryptedComment != nil {
            commentView.setEncryptedComment(direction: isIncoming ? .incoming : .outgoing, isError: tx.status == .failed)
            hasComment = true
        } else {
            hasComment = false
        }

        commentView.isHidden = !hasComment
        if hasComment {
            NSLayoutConstraint.activate(commentViewConstraints)
            commentViewLeadingConstraint.isActive = isIncoming
            commentViewTrailingConstraint.isActive = !isIncoming
        } else {
            NSLayoutConstraint.deactivate(commentViewConstraints)
        }
    }
}

extension ActivityCell: NftAnimationPlaybackTarget {
    public var nftAnimationPlaybackID: String? {
        self.activity?.id
    }

    public var hasPlayableNftAnimation: Bool {
        !self.nftView.isHidden && self.nftView.hasPlayableAnimation
    }

    public func playNftAnimationOnce() {
        self.nftView.playNftAnimationOnce()
    }

    public func stopNftAnimationPlayback() {
        self.nftView.stopNftAnimationPlayback()
    }
}

private class AmountIcons: UIView {
    private var amountLabelTrailingConstraint: NSLayoutConstraint!
    private var amount2LabelTrailingConstraint: NSLayoutConstraint!
    private var icon1BaselineConstraint: NSLayoutConstraint!
    private var icon1CenterYConstraint: NSLayoutConstraint!
    private var icon2CenterYConstraint: NSLayoutConstraint!

    private static let iconSize: CGFloat = 18
    private static let centerVOffset: CGFloat = 3
    private static let iconedLabelTrailingOffset: CGFloat = iconSize + 4

    private let icon1: IconView
    private var icon2: IconView?

    enum Mode {
        case hide
        case transaction
        case swap
    }

    private(set) var mode: Mode = .hide

    private lazy var icon1MaskLayer: CALayer = {
        let mask = CAShapeLayer()
        mask.fillRule = .evenOdd

        let b = CGRect.square(Self.iconSize)
        let outerPath = UIBezierPath(ovalIn: b)
        let oval = CGRect(origin: .init(x: 0, y: Self.iconSize - Self.centerVOffset * 2), size: b.size).insetBy(dx: -1, dy: -1)
        outerPath.append(UIBezierPath(ovalIn: oval))
        mask.path = outerPath.cgPath
        mask.frame = b
        return mask
    }()

    override init(frame: CGRect) {
        icon1 = IconView(size: Self.iconSize)

        super.init(frame: .zero)

        icon1.isHidden = true
        icon1.translatesAutoresizingMaskIntoConstraints = false
        addSubview(icon1)

        NSLayoutConstraint.activate([
            widthAnchor.constraint(equalToConstant: Self.iconSize),
            icon1.centerXAnchor.constraint(equalTo: centerXAnchor),
        ])
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func attachTo(
        amountLabelTrailingConstraint: NSLayoutConstraint,
        amountLabelBaselineAnchor: NSLayoutYAxisAnchor,
        amount2LabelTrailingConstraint: NSLayoutConstraint
    ) {
        self.amountLabelTrailingConstraint = amountLabelTrailingConstraint
        self.amount2LabelTrailingConstraint = amount2LabelTrailingConstraint

        icon1BaselineConstraint = icon1.bottomAnchor.constraint(equalTo: amountLabelBaselineAnchor, constant: 3)
        icon1CenterYConstraint = icon1.bottomAnchor.constraint(equalTo: centerYAnchor, constant: Self.centerVOffset)
    }

    var hasUnloadedIcons: Bool {
        switch mode {
        case .hide: false
        case .transaction: icon1.imageView.image == nil
        case .swap: icon1.imageView.image == nil || icon2?.imageView.image == nil
        }
    }

    func setHideMode() {
        mode = .hide
        icon1.isHidden = true
        icon2?.isHidden = true
        amountLabelTrailingConstraint.constant = 0
        amount2LabelTrailingConstraint.constant = 0
    }

    private func setIcon1Mask(_ maskLayer: CALayer?) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        icon1.layer.mask = maskLayer
        CATransaction.commit()
    }

    func setSwapMode(fromToken: ApiToken, toToken: ApiToken) {
        mode = .swap
        icon1.config(with: fromToken, shouldShowChain: false)
        icon1.isHidden = false
        icon1BaselineConstraint.isActive = false
        icon1CenterYConstraint.isActive = true
        amountLabelTrailingConstraint.constant = -Self.iconedLabelTrailingOffset
        setIcon1Mask(icon1MaskLayer)

        if icon2 == nil {
            let icon2 = IconView(size: Self.iconSize)
            self.icon2 = icon2
            icon2.translatesAutoresizingMaskIntoConstraints = false
            addSubview(icon2)

            icon2CenterYConstraint = icon2.topAnchor.constraint(equalTo: centerYAnchor, constant: -Self.centerVOffset)
            NSLayoutConstraint.activate([
                icon2.centerXAnchor.constraint(equalTo: centerXAnchor),
                icon2CenterYConstraint,
            ])
        }
        icon2?.config(with: toToken, shouldShowChain: false)
        icon2?.isHidden = false
        amount2LabelTrailingConstraint.constant = -Self.iconedLabelTrailingOffset
    }

    func setTransactionMode(token: ApiToken) {
        mode = .transaction
        icon1.config(with: token, shouldShowChain: false)
        icon1.isHidden = false
        icon1CenterYConstraint.isActive = false
        icon1BaselineConstraint.isActive = true
        amountLabelTrailingConstraint.constant = -Self.iconedLabelTrailingOffset
        setIcon1Mask(nil)

        icon2?.isHidden = true
        amount2LabelTrailingConstraint.constant = 0
    }
}
