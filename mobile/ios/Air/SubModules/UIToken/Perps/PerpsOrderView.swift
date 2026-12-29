import ContextMenuKit
import SwiftNavigation
import UIKit
import UIComponents
import WalletContext
import WalletCore

/// Presentation only: the adapter owns quotes, amounts and liquidation estimates.
final class PerpsOrderView: NativeTradeEntryView {
    /// What pays for the order, as the form has it before the quote answers
    private struct FeeSource: Equatable {
        let funding: ApiPerpsFundingSource
        let depositTokenId: String?
    }

    private let state: PerpsOrderState
    private let controls: NativeTradeInputControls
    private let leverage = TradePressButton(frame: .zero)
    private let leverageLabel = UILabel()
    private let leverageChevron = UIImageView(image: .airBundle("TokenTradeDropdown"))
    private let liquidation = UILabel()
    private let positionSize = UILabel()
    private lazy var leveragePresence = TradePresenceView(leverage)
    private lazy var liquidationPresence = TradePresenceView(liquidation)
    private lazy var positionSizePresence = TradePresenceView(positionSize)
    private let networkFee = UILabel()
    private lazy var networkFeePresence = TradePresenceView(networkFee)
    private var networkFeeSource: FeeSource?
    private let feeNotice = NativeTradeNoticeView(frame: .zero)
    private lazy var feePresence = TradePresenceView(feeNotice)
    private let unavailableNotice = NativeTradeNoticeView(frame: .zero)
    private lazy var unavailablePresence = TradePresenceView(unavailableNotice)
    private var showsUnavailableNotice = false
    private var showsFundingRequirement = false
    /// The changes of an edited amount in percent, in a menu
    private let percent = UIButton(type: .system)
    private var percentMenu: ContextMenuInteraction?
    private let isEditing: Bool
    private let current = TradePressButton(frame: .zero)
    private let currentLabel = UILabel()
    private lazy var currentPresence = TradePresenceView(current)
    private var rendered = false
    // The last amount the capsule converted, which stays under a shine while a new price loads
    private var lastConversion: (symbol: String, text: String)?

    init(state: PerpsOrderState, selectFunding: @escaping () -> Void, selectLeverage: @escaping () -> Void) {
        self.state = state
        let isEditing = state.data.editingPosition != nil
        self.isEditing = isEditing
        let controls = NativeTradeInputControls(percentages: isEditing ? [] : state.fractionPresets,
            accessibilityPrefix: "futures_order",
            onFraction: { [weak state] in state?.request(.fraction($0)) },
            onContinue: { [weak state] in state?.request(.review) })
        self.controls = controls
        super.init(method: TradePaymentControl(isBuying: true), controls: controls, keypadAccessibilityPrefix: "futures_order")
        scrollView.accessibilityIdentifier = "futures_order_content"
        [leveragePresence, liquidationPresence, positionSizePresence, networkFeePresence,
         currentPresence, unavailablePresence, feePresence].forEach { amountCard.addSubview($0) }
        amountField.accessibilityIdentifier = "futures_order_amount"
        amountField.clearAccessibilityIdentifier = "futures_order_clear"
        amountField.onChange = { [weak state] in state?.editAmount($0) }
        conversion.accessibilityIdentifier = "futures_order_conversion"
        conversion.addAction(UIAction { [weak state] _ in state?.toggleUnit() }, for: .touchUpInside)
        method.accessibilityIdentifier = "futures_order_payment"
        method.addAction(UIAction { [weak state] _ in
            if state?.canSelectFunding == true { selectFunding() }
        }, for: .touchUpInside)
        leverage.content.backgroundColor = AirTintColor.withAlphaComponent(0.1)
        leverage.content.layer.cornerRadius = 16
        leverageLabel.font = WTypography.uiFont(.bodyEmphasized)
        leverageLabel.textColor = AirTintColor
        leverageChevron.image = leverageChevron.image?.withRenderingMode(.alwaysTemplate)
        leverageChevron.tintColor = AirTintColor
        leverage.content.addSubview(leverageLabel)
        leverage.content.addSubview(leverageChevron)
        leverage.accessibilityIdentifier = "futures_order_leverage"
        leverage.addAction(UIAction { _ in selectLeverage() }, for: .touchUpInside)
        for label in [liquidation, positionSize, networkFee] {
            // Digits of one width keep the text still as an edit's values update
            label.font = WTypography.uiFont(.supportingEmphasized, content: isEditing ? .technical : .default)
            label.textColor = .air.secondaryLabel
            label.adjustsFontSizeToFitWidth = isEditing
            label.minimumScaleFactor = 0.7
        }
        if isEditing { configurePercentButton() }
        liquidation.accessibilityIdentifier = "futures_order_liquidation_price"
        positionSize.accessibilityIdentifier = "futures_order_position_size"
        networkFee.accessibilityIdentifier = "futures_order_network_fee"
        feeNotice.onAction = { [weak state] in
            if let token = state?.feeBuyToken { state?.request(.buyDepositToken(token)) }
        }
        unavailableNotice.accessibilityIdentifier = "futures_order_unavailable"
        unavailableNotice.actionAccessibilityIdentifier = "futures_order_unavailable_action"
        unavailableNotice.onAction = { [weak state] in
            guard let state else { return }
            if let action = state.data.fundingRequirement?.action {
                state.request(action.requestAction)
            } else if let token = state.depositBuyToken {
                state.request(.buyDepositToken(token))
            } else if state.canRetryFunding {
                state.request(.refreshFunding)
            }
        }
        currentLabel.font = liquidation.font
        currentLabel.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        current.content.addSubview(currentLabel)
        current.accessibilityLabel = lang("Reset to Current Amount")
        current.accessibilityIdentifier = "futures_order_current"
        current.addAction(UIAction { [weak state] _ in state?.request(.resetAmount) }, for: .touchUpInside)
        observe { [weak self] in self?.refreshContent() }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    private func configurePercentButton() {
        if #available(iOS 26, *), IOS_26_MODE_ENABLED {
            percent.configuration = .glass()
        } else {
            percent.configuration = .gray()
        }
        percent.configuration?.cornerStyle = .capsule
        percent.configuration?.contentInsets = .zero
        percent.configuration?.attributedTitle = AttributedString("±%", attributes: .init([.font: UIFont.systemFont(ofSize: 16, weight: .semibold)]))
        percent.tintColor = .label
        percent.accessibilityIdentifier = "futures_order_percent"
        percent.accessibilityLabel = lang("Amount") + ", %"
        let menu = ContextMenuInteraction(triggers: [.tap, .longPress], presentationMode: .zoomPopover) { [weak self] _ in
            self?.percentMenuConfiguration
        }
        menu.attach(to: percent)
        percent.addAction(UIAction { [weak menu] _ in menu?.present() }, for: .primaryActionTriggered)
        percentMenu = menu
        amountCard.addSubview(percent)
    }

    /// The menu stays open, so the changes add up tap by tap, until a tap outside closes it
    var percentMenuConfiguration: ContextMenuConfiguration? {
        guard percent.isEnabled else { return nil }
        let items = state.fractionPresets.map { percentage in
            let title = (percentage > 0 ? "+" : "") + percentage.formatted(.percent.scale(1).locale(.forNumberFormatters))
            return ContextMenuItem.action(.init(title: title, dismissesMenu: false,
                                                accessibilityIdentifier: "futures_order_percent_\(percentage)") { [weak state] in
                state?.request(.fraction(percentage))
            })
        }
        return ContextMenuConfiguration(rootPage: ContextMenuPage(items: items), backdrop: .none,
            style: ContextMenuStyle(minWidth: 96, maxWidth: 160, glassTint: .strong, rowSideInset: 24))
    }

    func refreshContent() {
        let animated = rendered && window != nil && TradeMotion.enabled
        layoutIfNeeded()
        TradeMotion.animate(animated) {
            self.updateContent(animated: animated)
            self.setNeedsLayout()
            self.layoutIfNeeded()
        }
        rendered = true
    }

    private func updateContent(animated: Bool) {
        let data = state.data
        let fieldAmount = data.fieldAmount
        let affixes = data.isCoinAmount ? (prefix: "", suffix: data.token.symbol) : data.currency.amountFieldAffixes
        amountField.configure(input: fieldAmount, decimals: data.fieldDecimals,
            prefix: affixes.prefix, suffix: affixes.suffix,
            hasAmount: fieldAmount.text.contains { $0 >= "1" && $0 <= "9" })
        amountField.showsClearButton = data.editingPosition == nil
        amountField.accessibilityLabel = lang("Amount") + ", " + (data.isCoinAmount ? data.token.symbol : data.currency.rawValue)
        keypad.updateDelete(isEnabled: !fieldAmount.text.isEmpty)
        // The capsule shows the amount in the unit the field doesn't take, and zero for no amount, converted at once at
        // the mark price and after fees once the quote is in. Only an amount no price converts yet keeps the last
        // converted amount, or zero, under the shine of a loading amount, as on Buy.
        let unit = data.isCoinAmount ? data.currency.rawValue : data.token.symbol
        let zero = data.isCoinAmount ? PerpsFormatting.baseCurrencyText("0") : PerpsFormatting.quantity("0", symbol: data.token.symbol)
        let converted: String? = if data.isCoinAmount {
            data.currencyText
        } else if !data.input.hasAmount {
            zero
        } else {
            data.conversion
        }
        let isPending = converted == nil || converted == "—"
        let conversionText: String
        if let converted, !isPending {
            conversionText = converted
            lastConversion = (unit, converted)
        } else {
            conversionText = lastConversion.flatMap { $0.symbol == unit ? $0.text : nil } ?? zero
        }
        if conversion.isSelectable != state.canToggleUnit { conversion.isSelectable = state.canToggleUnit }
        conversion.update(text: conversionText, isTokenAmount: !data.isCoinAmount,
            isStale: isPending, isEnabled: true, animated: animated)
        let title = data.editingPosition.map { position in
            switch position.change {
            case .increase: lang("You Pay")
            case .reduce: lang("You Receive")
            case nil: lang("You Pay or Receive")
            }
        } ?? lang("You Pay")
        method.setTitle(title, color: data.editingPosition != nil && data.editingPosition?.change == nil ? .air.secondaryLabel : .label,
            selectable: state.canSelectFunding, animated: animated)
        method.update(token: data.paymentToken, currency: nil, amountText: data.paymentAmount, symbolText: data.paymentToken.symbol,
            isStale: state.showsLoading, animated: animated)
        if data.isFeeInsufficient, let fee = data.paymentFee {
            feeNotice.update(.init(title: "", message: L10n.dappInsufficientNetworkFeeWarning(token: fee.symbol),
                                  isWarning: true, actionTitle: state.feeBuyToken.map { L10n.buyToken(token: $0.symbol) }), animated: animated)
        }
        // The notices stay while the next estimate loads, so the form does not jump
        let keepsNotices = state.showsLoading
        feePresence.setContentVisible(data.isFeeInsufficient || (keepsNotices && feePresence.showsContent), animated: animated)
        Self.setText(NSAttributedString(string: lang("Leverage") + " " + data.input.leverage.formatted(.number.locale(.forNumberFormatters)) + "x"),
                     on: leverageLabel, animated: animated)
        leverage.accessibilityLabel = leverageLabel.text
        leverage.isEnabled = state.canSelectLeverage
        showsFundingRequirement = data.fundingRequirement != nil
        leveragePresence.setContentVisible(data.editingPosition == nil && !showsFundingRequirement, animated: animated)
        leverage.content.alpha = leverage.isEnabled ? 1 : 0.5
        liquidationPresence.setContentVisible(data.editingPosition != nil && !showsFundingRequirement, animated: animated)
        setMetric(lang("Liquidation"), value: data.editingPosition?.liquidationPrice, on: liquidation, animated: animated)
        setMetric(lang(isEditing ? "Position" : "Position Size"), value: data.positionSize, on: positionSize, animated: animated)
        positionSizePresence.setContentVisible(!showsFundingRequirement && (data.positionSize != nil || data.editingPosition != nil), animated: animated)
        updateNetworkFee(animated: animated)
        current.accessibilityValue = data.editingPosition?.currentAmount
        let currentText = NSMutableAttributedString(string: lang("Current:") + " ", attributes: [.foregroundColor: UIColor.air.secondaryLabel])
        currentText.append(NSAttributedString(string: (data.editingPosition?.currentAmount ?? "").leftToRightIsolated, attributes: [.foregroundColor: AirTintColor]))
        Self.setText(currentText, on: currentLabel, animated: animated)
        currentPresence.setContentVisible(state.hasPositionChanges, animated: animated)
        if let requirement = data.fundingRequirement {
            showsUnavailableNotice = true
            unavailableNotice.update(.init(title: requirement.title, message: requirement.message,
                actionTitle: state.canUseFundingAction ? requirement.actionTitle : nil), animated: animated)
        } else if let reason = state.unavailableMessage {
            showsUnavailableNotice = true
            let actionTitle = state.depositBuyToken.map { L10n.buyToken(token: $0.symbol) }
                ?? (state.canRetryFunding ? lang("Retry") : nil)
            // A minimum is told in the unit the field takes
            let coinMinimum = data.isCoinAmount ? data.minimumAmount.flatMap(data.coinMinimum) : nil
            unavailableNotice.update(.init(title: "", message: coinMinimum ?? reason,
                actionTitle: actionTitle), animated: animated)
        } else if let notice = data.marginNotice {
            showsUnavailableNotice = true
            unavailableNotice.update(.init(title: "", message: notice, isWarning: data.editingPosition?.change == .reduce, isInformational: data.editingPosition?.change == .increase), animated: animated)
        } else if !keepsNotices {
            showsUnavailableNotice = false
        }
        unavailablePresence.setContentVisible(showsUnavailableNotice, animated: animated)
        controls.update(configuration: .init(title: .text(data.fundingRequirement?.buttonTitle ?? lang("Continue")),
            isEnabled: state.canReview, showLoading: state.isLoadingQuote),
            tintColor: AirTintColor, showsContinue: !state.showsOnlyFractions, fractionsEnabled: data.canUseFractions, animated: animated)
        percent.isEnabled = data.canUseFractions
    }

    /// The line stays while the next estimate of the same payment loads, so the form does not jump. A smaller amount is not
    /// paid for.
    private func updateNetworkFee(animated: Bool) {
        let data = state.data
        let fee = data.showsPaymentFee && !showsFundingRequirement ? data.networkFee : nil
        if let fee {
            networkFee.textColor = data.isFeeInsufficient ? .air.error : .air.secondaryLabel
            Self.setText(NSAttributedString(string: lang("Fee") + " ~ " + fee.leftToRightIsolated), on: networkFee, animated: animated)
        }
        let source = FeeSource(funding: data.input.funding, depositTokenId: data.input.deposit?.tokenId)
        let isPaidFor = data.editingPosition == nil || state.increase != nil
        let keepsFee = state.showsLoading && !showsFundingRequirement && networkFeePresence.showsContent
            && isPaidFor && networkFeeSource == source
        networkFeeSource = source
        networkFeePresence.setContentVisible(fee != nil || keepsFee, animated: animated)
    }

    /// An edit keeps the last value, dimmed, while the next one loads, so the line does not empty and refill
    private func setMetric(_ title: String, value: String?, on label: UILabel, animated: Bool) {
        let keepsValue = isEditing && value == nil && state.data.status == .loading && label.attributedText != nil
        label.alpha = keepsValue ? 0.5 : 1
        guard !keepsValue else { return }
        Self.setText(NSAttributedString(string: title + ": " + (value ?? "—").leftToRightIsolated), on: label, animated: animated)
    }

    private static func setText(_ text: NSAttributedString, on label: UILabel, animated: Bool) {
        guard label.attributedText?.isEqual(to: text) != true else { return }
        if animated, label.attributedText != nil {
            UIView.transition(with: label, duration: TradeMotion.duration,
                              options: [.transitionCrossDissolve, .beginFromCurrentState, .allowUserInteraction]) {
                label.attributedText = text
            }
        } else {
            label.attributedText = text
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0 else { return }
        let width = bounds.width
        let leadingWidth = leveragePresence.showsContent ? leverageLabel.intrinsicContentSize.width + 30 : liquidation.intrinsicContentSize.width
        let trailingWidth = positionSizePresence.showsContent ? positionSize.intrinsicContentSize.width : 0
        let stacked = !isEditing && leadingWidth + trailingWidth + 8 > width - 48
        let metricsRowsHeight: CGFloat = showsFundingRequirement ? 0 : stacked ? 64 : 32
        let metricsHeight = metricsRowsHeight + (networkFeePresence.showsContent ? Self.networkFeeHeight : 0)
        let noticeInset: CGFloat = showsFundingRequirement ? 16 : 24
        let noticeWidth = max(1, width - 2 * noticeInset)
        let noticeHeight = showsUnavailableNotice
            ? max(showsFundingRequirement ? 78 : 0, unavailableNotice.sizeThatFits(CGSize(width: noticeWidth, height: .greatestFiniteMagnitude)).height) : 0
        let feeHeight = feePresence.showsContent
            ? feeNotice.sizeThatFits(CGSize(width: noticeWidth, height: .greatestFiniteMagnitude)).height : 0
        let noticeSpacing: CGFloat = feeHeight > 0 && noticeHeight > 0 ? 8 : 0
        let hintHeight = noticeHeight + noticeSpacing + feeHeight
        // The notices keep the 16 pt the form leaves between blocks below the leverage, where the layout leaves only its own gap
        let noticeGap: CGFloat = 16
        let metricsSpace = metricsHeight > 0 && hintHeight > 0 ? metricsHeight + noticeGap - Self.layoutFooterGap : metricsHeight
        let layout = NativeTradeLayout(size: bounds.size, bottomSafeArea: safeAreaInsets.bottom, navigationBarSpace: 64,
            feeHeight: metricsSpace, impactHeight: 0, hintHeight: hintHeight,
            amountSupplementHeight: currentPresence.showsContent ? 36 : 0)
        let percentInset: CGFloat = isEditing ? Self.percentSize.width + 24 : 0
        let amount = layoutEntry(layout, amountTrailingInset: percentInset)
        if isEditing {
            placeInCard(percent, CGRect(x: width - 24 - Self.percentSize.width, y: amount.midY - Self.percentSize.height / 2,
                                        width: Self.percentSize.width, height: Self.percentSize.height))
        }
        placeInCard(currentPresence, CGRect(x: 24, y: amount.maxY + 4, width: width - 48, height: 32))
        let leverageWidth = min(width - 32, leadingWidth)
        placeInCard(leveragePresence, CGRect(x: 16, y: layout.footerTop, width: leverageWidth, height: 32))
        TradeMotion.place(leverageLabel, in: CGRect(x: 12, y: 0, width: max(0, leverageWidth - 30), height: 32))
        TradeMotion.place(leverageChevron, in: CGRect(x: leverageWidth - 18, y: 5, width: 10, height: 22))
        if isEditing {
            layoutEditMetrics(top: layout.footerTop, leadingWidth: leadingWidth, trailingWidth: trailingWidth)
        } else {
            placeInCard(positionSizePresence, CGRect(x: stacked ? 24 : width - 24 - trailingWidth,
                y: layout.footerTop + (stacked ? 32 : 0), width: min(width - 48, trailingWidth), height: 32))
        }
        if networkFeePresence.showsContent {
            let feeWidth = min(width - 48, ceil(networkFee.intrinsicContentSize.width))
            placeInCard(networkFeePresence, CGRect(x: stacked ? 24 : width - 24 - feeWidth, y: layout.footerTop + metricsRowsHeight,
                                                   width: feeWidth, height: Self.networkFeeHeight))
        }
        let noticeTop = layout.footerTop + (metricsHeight > 0 ? metricsHeight + noticeGap : 0)
        if showsUnavailableNotice {
            placeInCard(unavailablePresence, CGRect(x: noticeInset, y: noticeTop, width: noticeWidth, height: noticeHeight))
        }
        if feePresence.showsContent {
            placeInCard(feePresence, CGRect(x: noticeInset, y: noticeTop + noticeHeight + noticeSpacing, width: noticeWidth, height: feeHeight))
        }
    }

    /// Two halves of one line, each value held by its own edge, so neither moves as the other's length changes. A long value
    /// takes the room its neighbor leaves, and shrinks when there is none.
    private func layoutEditMetrics(top: CGFloat, leadingWidth: CGFloat, trailingWidth: CGFloat) {
        let available = max(0, bounds.width - 48 - 8)
        let half = available / 2
        var leading = half
        if leadingWidth > half {
            leading = max(half, min(leadingWidth, available - trailingWidth))
        } else if trailingWidth > half {
            leading = max(leadingWidth, available - trailingWidth)
        }
        let isRightToLeft = effectiveUserInterfaceLayoutDirection == .rightToLeft
        liquidation.textAlignment = isRightToLeft ? .right : .left
        positionSize.textAlignment = isRightToLeft ? .left : .right
        placeInCard(liquidationPresence, CGRect(x: 24, y: top, width: leading, height: 32))
        placeInCard(positionSizePresence, CGRect(x: 24 + leading + 8, y: top, width: available - leading, height: 32))
    }

    private static let percentSize = CGSize(width: 48, height: 36)
    private static let networkFeeHeight: CGFloat = 24

    /// The gap `NativeTradeLayout` leaves between footer rows
    private static let layoutFooterGap: CGFloat = 8
}
