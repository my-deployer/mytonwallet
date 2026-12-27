import UIComponents
import UIKit
import WalletContext

final class PerpsPositionCell: WHighlightCollectionViewCell {
    static let height: CGFloat = 60
    private let icon = IconView(size: 40, accessoryGeometry: .forIcon40)
    private let nameLabel = UILabel()
    private let detailLabel = UILabel()
    private let valueLabel = NumericTransitionLabel()
    private let pnlLabel = NumericTransitionLabel()
    private let warning = UIImageView(image: UIImage(systemName: "exclamationmark.circle.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 12)))
    // Each line hides behind a mask of its own, as on a row of the wallet feed
    private let valueMask = WSensitiveData<UILabel>(cols: 12, rows: 2, cellSize: 9, cornerRadius: 5, theme: .adaptive, alignment: .trailing, reservesMaskWidth: true)
    private let pnlMask = WSensitiveData<UILabel>(cols: 9, rows: 2, cellSize: 7, cornerRadius: 4, theme: .adaptive, alignment: .trailing, reservesMaskWidth: true)
    private var amountShine: TradeShineView?
    /// The position the row shows, so that only a change of its own amounts rolls, not a row reused while scrolling
    private var shownID: String?

    override init(frame: CGRect) {
        super.init(frame: frame)
        baseBackgroundColor = .air.groupedItem
        highlightBackgroundColor = .air.highlight
        contentView.backgroundColor = .clear
        nameLabel.textColor = .label
        detailLabel.textColor = .air.secondaryLabel
        valueLabel.textColor = .label
        valueLabel.textAlignment = .right
        pnlLabel.textAlignment = .right
        warning.tintColor = .air.negativeAmount
        warning.contentMode = .scaleAspectFit
        warning.isAccessibilityElement = true
        warning.accessibilityLabel = lang("Liquidation Risk")
        warning.accessibilityIdentifier = "futures_positions_liquidation_warning"
        for label in [valueLabel, pnlLabel] {
            label.adjustsFontSizeToFitWidth = true
            label.minimumScaleFactor = 0.75
            label.translatesAutoresizingMaskIntoConstraints = false
        }
        valueMask.addContent(valueLabel)
        pnlMask.addContent(pnlLabel)
        // A tap opens the position, as a tap on a row of the wallet feed opens its activity
        valueMask.isTapToRevealEnabled = false
        pnlMask.isTapToRevealEnabled = false
        let result = UIStackView(arrangedSubviews: [warning, pnlMask])
        result.spacing = 4
        result.alignment = .center
        let values = UIStackView(arrangedSubviews: [valueMask, result])
        values.axis = .vertical
        values.alignment = .trailing
        values.translatesAutoresizingMaskIntoConstraints = false
        let amounts = TradeShineView(content: values, usesAutoLayout: true)
        amounts.translatesAutoresizingMaskIntoConstraints = false
        amountShine = amounts
        let details = UIStackView(arrangedSubviews: [nameLabel, detailLabel])
        details.axis = .vertical
        details.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(icon)
        contentView.addSubview(details)
        contentView.addSubview(amounts)
        nameLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        detailLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        NSLayoutConstraint.activate([
            icon.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 12),
            icon.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
            details.leadingAnchor.constraint(equalTo: icon.trailingAnchor, constant: 10),
            details.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
            details.trailingAnchor.constraint(equalTo: amounts.leadingAnchor, constant: -8),
            amounts.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -12),
            amounts.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
            amounts.widthAnchor.constraint(lessThanOrEqualTo: contentView.widthAnchor, multiplier: 0.55),
            warning.heightAnchor.constraint(equalToConstant: 14),
        ])
    }
    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    /// A dimmed row fades its amounts
    func configure(_ data: PerpsPositionRowDisplayData, isStale: Bool, isDimmed: Bool = false) {
        icon.config(with: data.token, shouldShowChain: false)
        nameLabel.applyTextStyle(.calloutEmphasized)
        detailLabel.applyTextStyle(.supporting)
        valueLabel.applyTextStyle(.callout, content: .technical)
        pnlLabel.applyTextStyle(.supporting, content: .technical)
        nameLabel.text = data.token.name
        detailLabel.text = data.detail
        let animated = shownID == data.id
        shownID = data.id
        // No change reads gray, as a change of 0% in the token list on Home
        pnlLabel.textColor = data.profitLoss.tone == .neutral ? .air.secondaryLabel : data.profitLoss.tone.uiColor
        valueLabel.setText(data.value, animated: animated)
        pnlLabel.setText(data.profitLoss.text, animated: animated)
        warning.isHidden = !data.isAtRisk
        let valueCols = 4 + abs(data.id.hash % 8)
        valueMask.setCols(valueCols)
        pnlMask.setCols(5 + (valueCols % 6))
        amountShine?.setActive(isStale, animated: window != nil)
        let alpha = isDimmed ? PerpsPositionsDisplayData.dimmedAlpha : 1
        if let amounts = amountShine, amounts.alpha != alpha {
            if window != nil {
                UIView.animate(withDuration: 0.25, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction]) { amounts.alpha = alpha }
            } else {
                amounts.alpha = alpha
            }
        }
        accessibilityIdentifier = "futures_positions_" + data.id
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        shownID = nil
        valueMask.resetReveal()
        pnlMask.resetReveal()
        amountShine?.setActive(false, animated: false)
        amountShine?.alpha = 1
    }
    override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
        let attributes = layoutAttributes.copy() as! UICollectionViewLayoutAttributes
        attributes.size.height = Self.height
        return attributes
    }
}
