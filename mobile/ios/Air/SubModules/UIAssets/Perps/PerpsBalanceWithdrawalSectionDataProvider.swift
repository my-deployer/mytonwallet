import UIActivityList
import UIComponents
import UIKit
import WalletContext

/// The Futures Balance in a card of its own below the positions
@MainActor
final class PerpsBalanceWithdrawalSectionDataProvider: ActivityListViewController.CustomSectionDataProvider {
    let id = "balance-withdrawal"
    var data: PerpsBalanceWithdrawalRowDisplayData?
    var topSpacing: CGFloat = 16
    var onDeposit: (() -> Void)?
    var onInfo: (() -> Void)?
    var onSelect: (() -> Void)?
    var itemIdentifiers: [String] { data == nil ? [] : [id] }

    private lazy var registration = UICollectionView.CellRegistration<PerpsBalanceWithdrawalCell, PerpsBalanceWithdrawalRowDisplayData> { [weak self] cell, _, data in
        cell.onDeposit = self?.onDeposit
        cell.onInfo = self?.onInfo
        cell.configure(data)
        cell.configurationUpdateHandler = { cell, state in cell.isHighlighted = state.isHighlighted }
    }

    func prepareForUse() {
        _ = registration
    }

    func makeLayoutSection(layoutEnvironment: NSCollectionLayoutEnvironment) -> NSCollectionLayoutSection? {
        var configuration = UICollectionLayoutListConfiguration(appearance: .insetGrouped)
        configuration.backgroundColor = .clear
        configuration.headerTopPadding = 0
        let section = NSCollectionLayoutSection.list(using: configuration, layoutEnvironment: layoutEnvironment)
        section.contentInsets.top = topSpacing
        section.contentInsets.bottom = 0
        return section
    }

    func dequeueCell(_ collectionView: UICollectionView, _ indexPath: IndexPath, itemIdentifier: String) -> UICollectionViewCell {
        guard let data else { return UICollectionViewCell() }
        return collectionView.dequeueConfiguredReusableCell(using: registration, for: indexPath, item: data)
    }

    func shouldSelect(itemIdentifier: String) -> Bool {
        data?.canWithdraw == true && data?.isPreparing == false
    }

    func didSelect(itemIdentifier: String) {
        guard shouldSelect(itemIdentifier: itemIdentifier) else { return }
        onSelect?()
    }
}

final class PerpsBalanceWithdrawalCell: WHighlightCollectionViewCell {
    private let icon = IconView(size: 40, accessoryGeometry: .forIcon40)
    private let balanceLabel = NumericTransitionLabel()
    /// A configured row rolls a change of its balance; a row shown anew doesn't
    private var isConfigured = false
    private let detailLabel = UILabel()
    private let infoButton = UIButton(type: .custom)
    private let actions = UIStackView()
    private let row = UIStackView()
    var onInfo: (() -> Void)?
    var onDeposit: (() -> Void)?
    private let depositButton = UIButton(type: .system)
    private let withdrawPill = UIView()
    private let withdrawLabel = UILabel()
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let balanceAmount = WSensitiveData<TradeShineView>(cols: 10, rows: 2, cellSize: 7, cornerRadius: 4, theme: .adaptive, alignment: .leading)
    private var balanceShine: TradeShineView?

    override init(frame: CGRect) {
        super.init(frame: frame)
        baseBackgroundColor = .air.groupedItem
        highlightBackgroundColor = .air.highlight
        contentView.backgroundColor = .clear
        balanceLabel.textColor = .label
        balanceLabel.adjustsFontSizeToFitWidth = true
        balanceLabel.minimumScaleFactor = 0.75
        balanceLabel.accessibilityIdentifier = "futures_home_balance_amount"
        balanceLabel.translatesAutoresizingMaskIntoConstraints = false
        let shine = TradeShineView(content: balanceLabel, usesAutoLayout: true)
        shine.translatesAutoresizingMaskIntoConstraints = false
        balanceShine = shine
        balanceAmount.addContent(shine)
        detailLabel.textColor = .air.secondaryLabel
        detailLabel.adjustsFontSizeToFitWidth = true
        detailLabel.minimumScaleFactor = 0.75
        detailLabel.accessibilityIdentifier = "futures_home_balance_detail"
        let symbol = UIImage.SymbolConfiguration(font: WTypography.uiFont(.supporting, content: .technical))
        let hint = UIImageView(image: UIImage(systemName: "questionmark.circle.fill", withConfiguration: symbol))
        hint.contentMode = .center
        hint.tintColor = .air.secondaryLabel.withAlphaComponent(0.4)
        let subtitle = UIStackView(arrangedSubviews: [detailLabel, hint])
        subtitle.alignment = .center
        subtitle.spacing = 4
        subtitle.isUserInteractionEnabled = false
        infoButton.addStretchedToBounds(subview: subtitle)
        infoButton.setContentHuggingPriority(.fittingSizeLevel, for: .horizontal)
        infoButton.accessibilityIdentifier = "futures_home_balance_info"
        infoButton.accessibilityHint = lang("Shows more information")
        infoButton.addAction(UIAction { [weak self] _ in self?.onInfo?() }, for: .touchUpInside)
        let details = UIStackView(arrangedSubviews: [balanceAmount, infoButton])
        details.axis = .vertical
        details.alignment = .leading
        let balance = UIStackView(arrangedSubviews: [icon, details])
        balance.alignment = .center
        balance.spacing = 10
        withdrawPill.backgroundColor = .tintColor.withAlphaComponent(0.1)
        withdrawPill.layer.cornerRadius = 15
        withdrawPill.translatesAutoresizingMaskIntoConstraints = false
        withdrawLabel.textColor = .tintColor
        withdrawLabel.textAlignment = .center
        withdrawLabel.text = lang("PerpsWithdraw")
        withdrawLabel.accessibilityIdentifier = "futures_home_balance_withdraw"
        withdrawLabel.accessibilityTraits = .button
        withdrawLabel.translatesAutoresizingMaskIntoConstraints = false
        spinner.color = .tintColor
        spinner.hidesWhenStopped = true
        spinner.translatesAutoresizingMaskIntoConstraints = false
        withdrawPill.addSubview(withdrawLabel)
        withdrawPill.addSubview(spinner)
        // The same pill as Withdraw
        var depositStyle = UIButton.Configuration.plain()
        depositStyle.background.backgroundColor = withdrawPill.backgroundColor
        depositStyle.baseForegroundColor = .tintColor
        depositStyle.cornerStyle = .capsule
        depositStyle.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 12, bottom: 0, trailing: 12)
        depositStyle.title = lang("PerpsDeposit")
        depositStyle.titleTextAttributesTransformer = .init { attributes in
            var attributes = attributes
            attributes.font = WTypography.uiFont(.supportingBold)
            return attributes
        }
        depositButton.configuration = depositStyle
        depositButton.accessibilityIdentifier = "futures_home_balance_deposit"
        depositButton.addAction(UIAction { [weak self] _ in self?.onDeposit?() }, for: .touchUpInside)
        actions.addArrangedSubview(depositButton)
        actions.addArrangedSubview(withdrawPill)
        actions.spacing = 6
        actions.distribution = .fillEqually
        row.addArrangedSubview(balance)
        row.addArrangedSubview(actions)
        row.spacing = 10
        row.alignment = .center
        row.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(row)
        for label in [balanceLabel, detailLabel] { label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal) }
        withdrawLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 12),
            row.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16),
            row.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
            balanceAmount.heightAnchor.constraint(equalToConstant: 22),
            infoButton.heightAnchor.constraint(equalToConstant: 22),
            hint.widthAnchor.constraint(equalToConstant: 16),
            depositButton.heightAnchor.constraint(equalTo: withdrawPill.heightAnchor),
            withdrawPill.heightAnchor.constraint(equalToConstant: 30),
            withdrawLabel.leadingAnchor.constraint(equalTo: withdrawPill.leadingAnchor, constant: 12),
            withdrawLabel.trailingAnchor.constraint(equalTo: withdrawPill.trailingAnchor, constant: -12),
            withdrawLabel.centerYAnchor.constraint(equalTo: withdrawPill.centerYAnchor),
            spinner.centerXAnchor.constraint(equalTo: withdrawPill.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: withdrawPill.centerYAnchor),
        ])
    }
    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    func configure(_ data: PerpsBalanceWithdrawalRowDisplayData) {
        icon.config(with: data.token, shouldShowChain: false)
        balanceLabel.applyTextStyle(.calloutEmphasized, content: .technical)
        detailLabel.applyTextStyle(.supporting)
        withdrawLabel.applyTextStyle(.supportingBold)
        balanceLabel.setText(data.balance, animated: isConfigured)
        isConfigured = true
        detailLabel.text = lang("Futures Balance") + " · " + data.token.symbol
        infoButton.accessibilityLabel = detailLabel.text
        depositButton.isHidden = !data.canDeposit
        depositButton.isEnabled = !data.isPreparing
        withdrawPill.isHidden = data.canDeposit && !data.canWithdraw
        withdrawLabel.isHidden = data.isPreparing
        withdrawLabel.accessibilityTraits = data.canWithdraw ? .button : [.button, .notEnabled]
        withdrawPill.alpha = data.canWithdraw ? 1 : 0.5
        if data.isPreparing { spinner.startAnimating() } else { spinner.stopAnimating() }
        balanceShine?.setActive(data.isStale, animated: window != nil)
        let alpha = data.isDimmed ? PerpsPositionsDisplayData.dimmedAlpha : 1
        if balanceAmount.alpha != alpha {
            if window != nil {
                UIView.animate(withDuration: 0.25, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction]) { self.balanceAmount.alpha = alpha }
            } else {
                balanceAmount.alpha = alpha
            }
        }
        accessibilityIdentifier = "futures_home_balance"
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        isConfigured = false
        balanceAmount.resetReveal()
        balanceShine?.setActive(false, animated: false)
        balanceAmount.alpha = 1
    }
    override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
        let attributes = layoutAttributes.copy() as! UICollectionViewLayoutAttributes
        // Keep actions together below the balance when they would truncate the caption
        let actionWidth = actions.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize).width
        let captionWidth = detailLabel.intrinsicContentSize.width * detailLabel.minimumScaleFactor + 20
        let needsSecondRow = attributes.size.width < 62 + captionWidth + row.spacing + actionWidth + 16
        row.axis = needsSecondRow ? .vertical : .horizontal
        row.alignment = needsSecondRow ? .fill : .center
        attributes.size.height = needsSecondRow ? 104 : 64
        return attributes
    }
}
