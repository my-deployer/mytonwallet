import Perception
import SwiftUI
import UIKit
import UIComponents
import WalletContext
import WalletCore

/// The status of a Futures order or withdrawal, laid out as Activity shows an action and the receipt shows a trade: a
/// compact sheet with the summary and its round buttons, which Details expands to the details
@MainActor
public final class PerpsOperationVC: WViewController, UISheetPresentationControllerDelegate, OperationFollowingScreen {
    private static let compactDetent = UISheetPresentationController.Detent.Identifier("perpsOperationStatus")
    private let store: PerpsStore
    private let accountId: String
    private let operationId: String
    public var followedOperationId: String? { operationId }
    private let onWithdraw: () -> Void
    private let onReceipt: (String) -> Void
    private let presentation: PerpsOperationStatusPresentation
    private var compactContentHeight: CGFloat = 264
    private var presentationMode: SheetPresentationMode?
    private var contentLayout: AssetDetailsView?
    private var isVisible = false
    private var isShowingAction = false
    private lazy var actionButton = makeActionButton()

    public init(store: PerpsStore, accountId: String, operationId: String,
                onWithdraw: @escaping () -> Void, onReceipt: @escaping (String) -> Void) {
        self.store = store
        self.accountId = accountId
        self.operationId = operationId
        self.onWithdraw = onWithdraw
        self.onReceipt = onReceipt
        presentation = PerpsOperationStatusPresentation(data: PerpsOperationStatusDisplayData(
            operation: nil, symbol: "", summary: .glyph(nil, side: nil), recordedStatus: nil, isAwaitingConfirmation: false,
            isStopped: false, hasReceipt: false))
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    private var statusSheet: UISheetPresentationController? {
        (navigationController ?? self).sheetPresentationController
    }

    public override func viewDidLoad() {
        super.viewDidLoad()
        updatePresentationMode()
        title = lang(operation?.isBalanceWithdrawal == true ? "PerpsWithdrawalStatus" : "PerpsOperationStatus")
        view.backgroundColor = .air.sheetBackground
        configureNavigationItemWithTransparentBackground()
        let presentation = presentation
        navigationItem.titleView = HostingView {
            WithPerceptionTracking {
                NavigationHeader {
                    HStack(spacing: 4) {
                        Text(presentation.data.title)
                            .accessibilityIdentifier("futures_operation_status")
                        ActivityStatusBadge(status: presentation.data.badge)
                    }
                } subtitle: {
                    if let timestamp = presentation.data.operation?.createdAt {
                        Text(timestamp.dateTimeString).textStyle(.footnote, content: .technical)
                    }
                }
            }
        }
        navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .close, primaryAction: UIAction { [weak self] _ in self?.close() })
        let content = addHostingController(PerpsOperationStatusView(
            presentation: presentation,
            onDetails: { [weak self] in self?.showDetails() },
            onHeightChange: { [weak self] in self?.contentHeightChanged($0) }
        ))
        AssetDetailsView.prepare(content)
        let layout = AssetDetailsView(sections: [content.view], buttons: [actionButton], background: .air.sheetBackground)
        contentLayout = layout
        layout.scrollView.isScrollEnabled = presentation.detailsExpanded
        // The app's toasts rest above the button at the bottom, as above the toolbar of the main screens
        toastController.keepAbove(layout.actionsTopGuide, spacing: ToastController.spacingAboveBar)
        layout.scrollView.accessibilityIdentifier = "futures_operation_content"
        layout.install(in: view)
        addCustomNavigationBarBackground(color: .air.sheetBackground)
        observe { [weak self] in self?.updateContent() }
    }

    public override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        updatePresentationMode()
        applySheetPresentation()
    }

    public override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        isVisible = true
        updateContent()
        store.watch(accountId: accountId, every: .seconds(5), by: self, isWatchingOperation: true)
    }

    public override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        isVisible = false
        store.unwatch(by: self)
    }

    public override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        updatePresentationMode()
    }

    public override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        updatePresentationMode()
    }

    public func prepareForPresentation(from presenter: UIViewController) {
        updatePresentationMode(sheetPresentationMode(presentingFrom: presenter))
    }

    /// Called alongside the replacement of the screen it takes the place of, as in `PerpsPositionReceiptVC`
    public func animateToCollapsed() {
        updatePresentationMode()
        guard let sheet = statusSheet else { return }
        sheet.animateChanges {
            sheet.detents = presentation.canCollapse ? makeDetents() : [.large()]
            sheet.selectedDetentIdentifier = presentation.canCollapse ? Self.compactDetent : .large
            sheet.prefersGrabberVisible = presentation.canCollapse
            setDetailsExpanded(!presentation.canCollapse)
        }
    }

    /// The SDK's record of the order, or the long operation that records it where the SDK has none or fails it as one it
    /// doesn't know while that operation still runs. That one keeps what the user reviewed from the app's record, so a close
    /// under way shows the result it expects, as its receipt does.
    private var operation: ApiPerpsOperation? {
        let saved = store.operations[operationId].flatMap { $0.accountId == accountId ? $0 : nil }
        guard let recorded, saved == nil || (recorded.canContinueUnattended && saved?.state != "running") else { return saved }
        guard var mirror = ApiPerpsOperation(mirroring: recorded) else { return saved }
        mirror.reviewedQuote = saved?.reviewedQuote
        mirror.receiptPosition = saved?.receiptPosition
        mirror.receiptDetails = saved?.receiptDetails
        return mirror
    }

    private var recorded: ApiOperation? {
        OperationsStore.shared.operation(id: operationId).flatMap { $0.accountId == accountId ? $0 : nil }
    }

    private var symbol: String {
        operation.flatMap { store.asset(id: $0.assetId) }?.symbol
            ?? operation?.assetId.components(separatedBy: ":").last ?? ""
    }

    /// The order's trade in the history, whose receipt Details opens. An order paid from the wallet can carry the backend
    /// activity that placed it and no order ID, and its trade then carries that activity.
    private var fill: ApiPerpsFill? {
        guard let operation else { return nil }
        let coin = store.asset(id: operation.assetId)?.name ?? operation.assetId
        let activityId = recorded?.order?.activityId
        return store.fills[accountId]?.first { fill in
            (activityId != nil && fill.activityId == activityId)
                || (operation.orderId != nil && fill.oid == operation.orderId && fill.coin == coin)
        }
    }

    /// A long operation that waits for the user to authorize the withdrawal of a close's or a reduce's proceeds
    private var isAwaitingConfirmation: Bool {
        recorded?.state == .needsAuthorization
    }

    private func updateContent() {
        let operation = operation
        let recorded = recorded
        let fill = fill
        // What the long operation's banner says: its step while it runs or waits, or where its funds stayed once it stopped
        let display = recorded.flatMap { OperationDisplayAdapter.make($0) }
        let data = PerpsOperationStatusDisplayData(operation: operation, symbol: symbol,
                                                   summary: makeSummary(operation, recorded: recorded, fill: fill),
                                                   recordedStatus: display?.phase == .completed ? nil : display?.status,
                                                   isAwaitingConfirmation: isAwaitingConfirmation,
                                                   isStopped: display?.phase == .failed, hasReceipt: fill != nil,
                                                   isOutcomeUnknown: recorded.map { OperationDisplayAdapter.isOutcomeUnknown($0) } == true,
                                                   isPartialFill: recorded?.order?.result?.isPartialFill == true)
        let animated = isVisible && AppStorageHelper.animations && UIView.areAnimationsEnabled && !UIAccessibility.isReduceMotionEnabled
        withAnimation(animated ? .default : nil) {
            presentation.data = data
        }
        if let actionTitle = data.actionTitle {
            actionButton.setTitle(actionTitle, for: .normal)
        }
        actionButton.isEnabled = true
        actionButton.showLoading = false
        contentLayout?.setActionsHidden(data.actionTitle == nil, animated: isVisible)
        // The compact sheet makes room for the button at the bottom
        if isShowingAction != (data.actionTitle != nil) {
            isShowingAction = data.actionTitle != nil
            invalidateCompactDetent()
        }
    }

    /// What heads the status: the summary the order's receipt has, or else the order its long operation records
    private func makeSummary(_ operation: ApiPerpsOperation?, recorded: ApiOperation?,
                             fill: ApiPerpsFill?) -> PerpsOperationStatusDisplayData.Summary {
        guard let operation else { return .glyph(nil, side: nil) }
        let asset = store.asset(id: operation.assetId)
        let receipt = operation.isBalanceWithdrawal ? PerpsSDKAdapter.balanceWithdrawalReceipt(operation)
            : asset.flatMap { PerpsSDKAdapter.receipt(operation: operation, asset: $0, fill: fill) }
        if let receipt {
            if case .balanceWithdrawal(let withdrawal) = receipt.event { return .withdrawal(withdrawal.receiveAmount) }
            return .position(token: receipt.token, direction: receipt.direction, leverage: receipt.leverage,
                             amount: receipt.summaryAmount, previousAmount: receipt.summaryPreviousMargin,
                             tone: receipt.summaryTone, showsPlus: receipt.event.showsPlus)
        }
        if operation.isBalanceWithdrawal {
            let token = PerpsFormatting.hyperliquidUsdc
            guard let order = recorded?.order else { return .asset(token) }
            return .withdrawal(PerpsFormatting.parseAmount(order.withdrawalAmount ?? order.amount, in: token))
        }
        guard let asset else {
            return .glyph(Self.glyph(kind: operation.kind), side: recorded?.order?.side.flatMap(ApiPerpsPositionSide.init(rawValue:)))
        }
        let token = PerpsFormatting.token(asset)
        guard let order = recorded?.order, let direction = order.side.flatMap(PerpsTradeDirection.init(rawValue:)) else {
            return .asset(token)
        }
        return .position(token: token, direction: direction, leverage: order.leverage ?? 0,
                         amount: PerpsFormatting.centsBaseCurrency(order.amount), previousAmount: nil, tone: .neutral, showsPlus: false)
    }

    /// As the row of the order lists it
    private static func glyph(kind: String) -> PerpsActivityGlyph {
        switch kind {
        case "open": .open
        case "increase": .increase
        case "close": .close
        case "leverage": .leverage
        case "withdraw": .withdrawal
        default: .reduce
        }
    }

    /// Does what the order waits on the user for, as `PerpsOperationStatusDisplayData.actionTitle` names it
    private func performAction() {
        if operation?.state == "partial" { onWithdraw() }
        else if isAwaitingConfirmation { AppActions.continueOperation(id: operationId) }
    }

    func close() {
        if let navigationController, navigationController.presentingViewController != nil {
            navigationController.dismiss(animated: true)
        } else if let navigationController, navigationController.viewControllers.first !== self {
            navigationController.popViewController(animated: true)
        } else {
            dismiss(animated: true)
        }
    }

    private func makeActionButton() -> WButton {
        let button = WButton(style: .primary)
        button.customTitleFont = WButton.capsuleFont
        button.accessibilityIdentifier = "futures_operation_action"
        button.addAction(UIAction { [weak self] _ in self?.performAction() }, for: .touchUpInside)
        return button
    }

    // MARK: - Compact sheet, as in `PerpsPositionReceiptVC`

    private func updatePresentationMode() {
        updatePresentationMode(sheetPresentationMode)
    }

    private func updatePresentationMode(_ mode: SheetPresentationMode?) {
        guard let mode, mode != presentationMode else { return }
        let replacingScreen = presentationMode == nil && (navigationController?.viewControllers.count ?? 1) > 1
        presentationMode = mode
        presentation.canCollapse = mode == .bottomAttached
        setDetailsExpanded(!presentation.canCollapse || replacingScreen)
        applySheetPresentation()
    }

    private func applySheetPresentation() {
        if let presentationMode {
            (navigationController ?? self).preferredContentSize = presentationMode == .floating ? CGSize(width: 580, height: 720) : .zero
        }
        guard let sheet = statusSheet else { return }
        sheet.delegate = self
        sheet.prefersGrabberVisible = presentation.canCollapse && !presentation.detailsExpanded
        sheet.prefersScrollingExpandsWhenScrolledToEdge = true
        sheet.setOpaqueBackgroundEffect(color: .air.sheetBackground)
        sheet.detents = presentation.canCollapse ? makeDetents() : [.large()]
        sheet.selectedDetentIdentifier = presentation.canCollapse && !presentation.detailsExpanded ? Self.compactDetent : .large
    }

    private func makeDetents() -> [UISheetPresentationController.Detent] {
        return [.custom(identifier: Self.compactDetent) { [weak self] context in
            // The summary sits 8 points into the scroll content, below the 44-point navigation bar, and the button at
            // the bottom rests 2 points above the safe area with 12 points between it and the summary
            let actionsHeight = self?.isShowingAction == true ? WButton.height(for: .primary) + 14 : 0
            return min((self?.compactContentHeight ?? 264) + 52 + actionsHeight, context.maximumDetentValue)
        }, .large()]
    }

    private func contentHeightChanged(_ height: CGFloat) {
        guard presentation.canCollapse, !presentation.detailsExpanded, abs(compactContentHeight - height) > 0.5 else { return }
        compactContentHeight = height
        invalidateCompactDetent()
    }

    private func invalidateCompactDetent() {
        guard presentation.canCollapse, !presentation.detailsExpanded else { return }
        if let sheet = statusSheet, viewIfLoaded?.window != nil, !(navigationController ?? self).isBeingPresented {
            sheet.animateChanges { sheet.invalidateDetents() }
        } else {
            statusSheet?.invalidateDetents()
        }
    }

    /// Details opens the receipt of the order's trade once there is one, as the receipt's Details opens this status
    private func showDetails() {
        if presentation.data.canOpenReceipt, let fill {
            onReceipt(fill.id)
        } else {
            toggleDetails()
        }
    }

    private func toggleDetails() {
        guard presentation.canCollapse else { return }
        guard let sheet = statusSheet else {
            setDetailsExpanded(!presentation.detailsExpanded)
            return
        }
        let expands = !presentation.detailsExpanded
        setDetailsExpanded(expands)
        sheet.animateChanges {
            sheet.selectedDetentIdentifier = expands ? .large : Self.compactDetent
            sheet.prefersGrabberVisible = !expands
        }
    }

    public func sheetPresentationControllerDidChangeSelectedDetentIdentifier(_ sheetPresentationController: UISheetPresentationController) {
        setDetailsExpanded(sheetPresentationController.selectedDetentIdentifier != Self.compactDetent)
        sheetPresentationController.prefersGrabberVisible = !presentation.detailsExpanded
    }

    private func setDetailsExpanded(_ expanded: Bool) {
        presentation.detailsExpanded = expanded
        contentLayout?.scrollView.isScrollEnabled = expanded
        if !expanded, let scroll = contentLayout?.scrollView {
            scroll.setContentOffset(CGPoint(x: 0, y: -scroll.adjustedContentInset.top), animated: false)
        }
    }
}

/// What the status of a Futures order or withdrawal shows
struct PerpsOperationStatusDisplayData {
    /// What heads the status, as the summary heads the receipt
    enum Summary {
        /// A trade: its market with the direction and leverage, and the amount it puts in or takes out
        case position(token: ApiToken, direction: PerpsTradeDirection, leverage: Int, amount: BaseCurrencyAmount,
                      previousAmount: BaseCurrencyAmount?, tone: PerpsValue.Tone, showsPlus: Bool)
        case withdrawal(TokenAmount)
        /// The market of an order without the figures it was placed with
        case asset(ApiToken)
        /// The icon of an order whose market isn't read yet, as its row lists it. Nil for an order that isn't read yet.
        case glyph(PerpsActivityGlyph?, side: ApiPerpsPositionSide?)
    }

    enum MessageStyle {
        /// What is happening now, under the summary
        case note
        /// A notice that something needs checking, such as an unconfirmed result
        case caution
        /// A notice of what went wrong
        case error
    }

    let operation: ApiPerpsOperation?
    let symbol: String
    let summary: Summary
    /// What the order does, as its row in Activity names it
    let title: String
    /// Beside the title, as Activity shows a swap: In Progress while the order runs or waits, Failed once it stopped
    let badge: ActivityDisplayStatus?
    /// What didn't happen once the order failed, or what the order is when no amount heads it
    let caption: String?
    let message: String?
    let messageStyle: MessageStyle
    /// Details opens the receipt of the order's trade
    let canOpenReceipt: Bool
    /// The button at the bottom, for what the order waits on the user to do
    let actionTitle: String?

    var hasAmount: Bool { Self.isAmountKnown(summary) }

    var averagePrice: String? {
        guard let price = operation?.averagePrice else { return nil }
        let sizeDecimals: Int? = switch summary {
        case .position(let token, _, _, _, _, _, _), .asset(let token): token.decimals
        case .withdrawal, .glyph: nil
        }
        return PerpsFormatting.price(price, sizeDecimals: sizeDecimals)
    }

    /// The size the order filled, with the digits of a coin of its price
    var filledSize: String? {
        guard let size = operation?.filledSize else { return nil }
        let priceUsd: Double? = switch summary {
        case .position(let token, _, _, _, _, _, _), .asset(let token): token.priceUsd
        case .withdrawal, .glyph: nil
        }
        return PerpsFormatting.positionQuantity(size, symbol: symbol, priceUsd: priceUsd)
    }

    /// `recordedStatus` is what the banner of the order's long operation says, `isStopped` that this operation stopped,
    /// `isOutcomeUnknown` that it stopped where what it did may have gone through, so it reads as under way and tells where
    /// to look rather than failing, as its row in Activity does, and `isPartialFill` that the long operation's order filled
    /// in part, which the SDK's record also marks once it ends
    init(operation: ApiPerpsOperation?, symbol: String, summary: Summary, recordedStatus: String?, isAwaitingConfirmation: Bool,
         isStopped: Bool, hasReceipt: Bool, isOutcomeUnknown: Bool = false, isPartialFill: Bool = false) {
        self.operation = operation
        self.symbol = symbol
        self.summary = summary
        canOpenReceipt = hasReceipt
        let isWithdrawal = operation?.isBalanceWithdrawal == true
        let statusTitle = lang(isWithdrawal ? "PerpsWithdrawalStatus" : "PerpsOperationStatus")
        guard let operation else {
            title = statusTitle
            badge = nil
            caption = nil
            message = lang("Unavailable")
            messageStyle = .note
            actionTitle = nil
            return
        }
        title = Self.makeTitle(operation, symbol: symbol,
                               isUnderWay: isAwaitingConfirmation || operation.state == "running" || operation.state == "unknown"
                                   || isOutcomeUnknown,
                               isStopped: isStopped, isPartialFill: isPartialFill || operation.error == "PerpsPartialFill")
        let statusMessage = PerpsFormatting.operationMessage(operation)
        // A stopped order tells where its funds stayed, as its banner does, and never that Futures is unavailable
        let stopReason = recordedStatus ?? statusMessage
        let stopMessage = stopReason == lang("PerpsUnavailable") ? nil : stopReason
        caption = operation.state == "failed" && !isOutcomeUnknown ? Self.makeFailedTitle(operation)
            // The order traded and its long operation stopped after it, so sending its proceeds is what failed
            : operation.state == "completed" && isStopped && !isOutcomeUnknown ? Self.makeWithdrawalFailedTitle(operation)
            : Self.isAmountKnown(summary) ? nil : PerpsFormatting.operationTitle(operation, symbol: symbol)
        actionTitle = operation.state == "partial" ? lang("PerpsWithdrawReleased")
            : isAwaitingConfirmation ? lang("$perps_operation_finish") : nil
        // An order that waits for the user to authorize its withdrawal reads as one under way, with that step
        switch isAwaitingConfirmation ? "running" : operation.state {
        case "running":
            badge = .inProgress
            message = recordedStatus ?? statusMessage
            messageStyle = .note
        case "partial":
            badge = .hold
            message = statusMessage
            messageStyle = .caution
        case "unknown":
            badge = .inProgress
            message = statusMessage
            messageStyle = .caution
        case "failed" where isOutcomeUnknown, "completed" where isStopped && isOutcomeUnknown:
            badge = nil
            message = stopMessage
            messageStyle = .caution
        case "failed":
            badge = .failed
            message = stopMessage
            // Where the funds of a stopped long operation stayed is a notice to check them, not an error
            messageStyle = recordedStatus == nil ? .error : .caution
        case "completed" where isStopped:
            // The order traded and its long operation stopped after it, as a withdrawal of its proceeds can
            badge = .failed
            message = stopMessage
            messageStyle = .caution
        case "completed" where operation.error == "PerpsPartialFill" || operation.isWithdrawalRejected:
            badge = nil
            message = statusMessage
            messageStyle = .caution
        case "completed":
            badge = nil
            // A trade with its receipt needs no message
            message = hasReceipt ? nil : statusMessage
            messageStyle = .note
        default:
            badge = nil
            message = lang("Unavailable")
            messageStyle = .note
        }
    }

    private static func isAmountKnown(_ summary: Summary) -> Bool {
        switch summary {
        case .position(_, _, _, let amount, _, _, _): amount.optionalAmount != nil
        case .withdrawal: true
        case .asset, .glyph: false
        }
    }

    /// The title of the order's row in Activity, and the withdrawal once a filled close or reduce stopped
    private static func makeTitle(_ operation: ApiPerpsOperation, symbol: String, isUnderWay: Bool, isStopped: Bool,
                                  isPartialFill: Bool) -> String {
        let isWithdrawalStopped = (operation.state == "completed" && isStopped) || (operation.state == "failed" && operation.isExitFilled)
        if operation.isBalanceWithdrawal || isWithdrawalStopped { return lang("Futures Withdrawal") }
        if operation.kind == "marginRemoval" {
            return lang(operation.state == "completed" ? "Margin Removed" : "Remove Margin") + " · " + symbol
        }
        if operation.kind == "marginTopUp" {
            return lang(operation.state == "completed" ? "Margin Added" : "Add Margin") + " · " + symbol
        }
        let event: ApiPerpsFillEvent = switch operation.kind {
        case "open": .opened
        case "increase": .increased
        // A close filled in part left the position open, as a reduce does, as Activity reads it
        case "close" where !isPartialFill: .closed
        default: .reduced
        }
        let phase: OperationDisplayData.Phase = isUnderWay ? .inProgress : operation.state == "failed" ? .failed : .completed
        return PerpsTradeActivity.orderTitle(event: event, phase: phase, asset: symbol)
    }

    private static func makeFailedTitle(_ operation: ApiPerpsOperation) -> String? {
        if operation.isBalanceWithdrawal { return lang("PerpsWithdrawalFailedTitle") }
        // A filled close or reduce stopped at sending its proceeds, so the withdrawal failed
        if operation.isExitFilled { return makeWithdrawalFailedTitle(operation) }
        return switch operation.kind {
        case "open": lang("Position Didn't Open")
        case "close": lang("Position Didn't Close")
        case "reduce": lang("Position Didn't Reduce")
        case "increase": lang("Position Didn't Increase")
        default: nil
        }
    }

    private static func makeWithdrawalFailedTitle(_ operation: ApiPerpsOperation) -> String {
        guard let amount = operation.withdrawalAmount, !AppStorageHelper.isSensitiveDataHidden else {
            return lang("PerpsWithdrawalFailedTitle")
        }
        return L10n.operationWithdrawalFailedTitle(amount: PerpsFormatting.payment(amount, symbol: "USDC"))
    }
}

@Perceptible @MainActor
final class PerpsOperationStatusPresentation {
    var data: PerpsOperationStatusDisplayData
    var detailsExpanded = false
    var canCollapse = true

    init(data: PerpsOperationStatusDisplayData) { self.data = data }
}

struct PerpsOperationStatusView: View {
    let presentation: PerpsOperationStatusPresentation
    let onDetails: () -> Void
    let onHeightChange: (CGFloat) -> Void

    private var data: PerpsOperationStatusDisplayData { presentation.data }

    var body: some View {
        WithPerceptionTracking {
            VStack(spacing: 16) {
                VStack(spacing: 4) {
                    summary
                    caption
                    message
                    // No Refresh: the screen reads the order's state again every few seconds while it shows, as Activity
                    // follows a swap
                    if presentation.canCollapse || data.canOpenReceipt {
                        ReceiptActionsView(onDetails: onDetails, detailsExpanded: presentation.detailsExpanded,
                                           accessibilityPrefix: "futures_operation_")
                            .padding(.vertical, 16)
                    }
                }
                .padding(.bottom, presentation.detailsExpanded ? 0 : 8)
                .onGeometryChange(for: CGFloat.self, of: { $0.size.height }, action: onHeightChange)
                if presentation.detailsExpanded, let operation = data.operation {
                    PerpsOperationDetailsView(operation: operation, symbol: data.symbol, filledSize: data.filledSize,
                                              averagePrice: data.averagePrice)
                        .padding(.bottom, 16)
                }
            }
            .contentTransition(.numericText())
            .alignedToHostTop()
        }
    }

    @ViewBuilder private var summary: some View {
        switch data.summary {
        case let .position(token, direction, leverage, amount, previousAmount, tone, showsPlus):
            PerpsPositionSummaryView(token: token, direction: direction, leverage: leverage, margin: amount,
                                     previousMargin: previousAmount, showsPlus: showsPlus, amountTone: tone,
                                     shouldHideUnavailableAmount: true, backgroundColor: .air.sheetBackground,
                                     accessibilityPrefix: "futures_operation")
                // The direction hangs 12 points below the icon, which the caption under a hidden amount clears
                .padding(.bottom, amount.optionalAmount == nil ? 20 : 0)
        case .withdrawal(let amount):
            PerpsWithdrawalSummaryView(amount: amount, accessibilityPrefix: "futures_operation")
        case .asset(let token):
            TokenHeroView(token: token, size: OPERATION_ICON_SIZE, shouldShowChain: false)
                .accessibilityHidden(true)
                .padding(.bottom, 20)
        case .glyph(let glyph, let side):
            PerpsOperationGlyphView(glyph: glyph, side: side, isFailed: data.badge == .failed)
                .frame(width: OPERATION_ICON_SIZE, height: OPERATION_ICON_SIZE)
                .accessibilityHidden(true)
                .padding(.bottom, 20)
        }
    }

    @ViewBuilder private var caption: some View {
        if let caption = data.caption {
            if data.hasAmount {
                Text(caption)
                    .textStyle(.subheadline)
                    .foregroundStyle(Color.air.secondaryLabel)
                    .multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("futures_operation_caption")
            } else {
                Text(caption)
                    .textStyle(.prominentTitle)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("futures_operation_caption")
            }
        }
    }

    @ViewBuilder private var message: some View {
        if let message = data.message {
            switch data.messageStyle {
            case .note:
                Text(message)
                    .textStyle(.subheadline)
                    .foregroundStyle(Color.air.secondaryLabel)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 24)
                    .padding(.top, 8)
                    .accessibilityIdentifier("futures_operation_message")
            case .caution, .error:
                TradeNoticeView(title: "", message: message, isWarning: data.messageStyle == .error)
                    .padding(.top, 12)
                    .accessibilityIdentifier("futures_operation_message")
            }
        }
    }
}

private let OPERATION_ICON_SIZE: CGFloat = 80

/// The arrow of an order whose market isn't read yet, on the gradient of its row in Activity
private struct PerpsOperationGlyphView: UIViewRepresentable {
    /// Nil for an order that isn't read yet
    let glyph: PerpsActivityGlyph?
    let side: ApiPerpsPositionSide?
    let isFailed: Bool

    func makeUIView(context: Context) -> IconView {
        IconView(size: OPERATION_ICON_SIZE)
    }

    func updateUIView(_ view: IconView, context: Context) {
        guard let glyph else {
            let image = UIImage(systemName: "questionmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 34, weight: .semibold))
            view.config(activityImage: image ?? UIImage(), gradientColors: isFailed ? UIColor.air.redGradient : UIColor.air.blueGradient)
            return
        }
        let icon = PerpsTradeActivity.icon(glyph, isFailed: isFailed, side: side)
        // The glyph keeps its share of the circle at the size of the header
        view.config(activityImage: icon.image.resized(to: CGSize(width: OPERATION_ICON_SIZE, height: OPERATION_ICON_SIZE)),
                    gradientColors: icon.gradientColors)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: IconView, context: Context) -> CGSize? {
        CGSize(width: OPERATION_ICON_SIZE, height: OPERATION_ICON_SIZE)
    }
}

private struct PerpsOperationDetailsView: View {
    let operation: ApiPerpsOperation
    let symbol: String
    let filledSize: String?
    let averagePrice: String?

    var body: some View {
        VStack(spacing: 20) {
            if let withdrawal = operation.balanceWithdrawal {
                let withdrawalData = PerpsSDKAdapter.balanceWithdrawalReview(withdrawal)
                InsetSection(dividersTrailingInset: 16, horizontalPadding: 0) {
                    if operation.state != "failed" {
                        AssetInfoMetricRow(title: lang("You Receive"), value: withdrawalData.formattedReceiveAmount)
                    }
                    AssetInfoMetricRow(title: lang("PerpsWithdrawalFromHyperliquid"), value: withdrawalData.amount)
                    PerpsFeeSummaryRow(fee: withdrawalData.fee, rows: withdrawalData.feeRows)
                    AssetInfoMetricRow(title: lang("PerpsWithdrawalToWallet"), value: formatStartEndAddress(withdrawal.destination))
                }
            } else {
                InsetSection(dividersTrailingInset: 16, horizontalPadding: 0) {
                    AssetInfoMetricRow(title: lang("Order"), value: PerpsFormatting.operationTitle(operation, symbol: symbol))
                    if let orderId = operation.orderId {
                        AssetInfoMetricRow(title: lang("Order ID"), value: String(orderId))
                    }
                }
            }
            if let filledSize {
                InsetSection(dividersTrailingInset: 16, horizontalPadding: 0) {
                    AssetInfoMetricRow(title: lang("Position Size"), value: filledSize)
                    if let averagePrice {
                        AssetInfoMetricRow(title: lang("Price"), value: averagePrice)
                    }
                }
            }
            if let hash = operation.depositTxHash {
                PerpsTransferIDSection(hash: hash, chain: operation.depositChain.flatMap(ApiChain.init(rawValue:)) ?? .arbitrum)
            }
        }
    }
}
