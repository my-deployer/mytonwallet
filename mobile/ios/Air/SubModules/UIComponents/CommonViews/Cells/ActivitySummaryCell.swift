import UIKit
import WalletContext

/// Compact activity rows shared by account and asset histories.
open class ActivitySummaryCell: WHighlightCollectionViewCell {
    public static let rowHeight: CGFloat = 60
    public let icon: IconView
    public let titleLabel = UILabel()
    public let badge = BadgeView()
    public let dateLabel = UILabel()
    public let amountLabel = NumericTransitionLabel()
    public let detailLabel = UILabel()
    // Each line hides behind a mask of its own, as on a row of the wallet feed
    private let amountMask = WSensitiveData<UILabel>(cols: 12, rows: 2, cellSize: 9, cornerRadius: 5,
                                                     theme: .adaptive, alignment: .trailing, reservesMaskWidth: true)
    private let detailMask = WSensitiveData<UILabel>(cols: 9, rows: 2, cellSize: 7, cornerRadius: 4,
                                                     theme: .adaptive, alignment: .trailing, reservesMaskWidth: true)
    private var amountShine: TradeShineView?
    private var isAmountMasked = false
    private var canSelect = false

    public override init(frame: CGRect) {
        icon = IconView(size: 40)
        super.init(frame: frame)
        setup()
    }

    private func setup() {
        baseBackgroundColor = .air.groupedItem
        highlightBackgroundColor = .air.highlight
        contentView.backgroundColor = .clear
        titleLabel.textColor = .label
        dateLabel.textColor = .air.secondaryLabel
        detailLabel.textColor = .air.secondaryLabel
        for label in [titleLabel, dateLabel] {
            label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        }
        for label in [amountLabel, detailLabel] {
            label.textAlignment = .right
            label.adjustsFontSizeToFitWidth = true
            label.minimumScaleFactor = 0.75
            label.translatesAutoresizingMaskIntoConstraints = false
        }
        amountMask.addContent(amountLabel)
        detailMask.addContent(detailLabel)
        // A tap opens the row, as on the wallet feed
        amountMask.isTapToRevealEnabled = false
        detailMask.isTapToRevealEnabled = false
        let values = UIStackView(arrangedSubviews: [amountMask, detailMask])
        values.axis = .vertical
        values.alignment = .trailing
        values.translatesAutoresizingMaskIntoConstraints = false
        let amounts = TradeShineView(content: values, usesAutoLayout: true)
        amounts.translatesAutoresizingMaskIntoConstraints = false
        amountShine = amounts
        let heading = UIStackView(arrangedSubviews: [titleLabel, badge])
        heading.alignment = .center
        heading.spacing = 4
        let details = UIStackView(arrangedSubviews: [heading, dateLabel])
        details.axis = .vertical
        details.alignment = .leading
        details.translatesAutoresizingMaskIntoConstraints = false
        for view in [icon, details, amounts] { contentView.addSubview(view) }
        NSLayoutConstraint.activate([
            icon.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 12),
            icon.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
            details.leadingAnchor.constraint(equalTo: icon.trailingAnchor, constant: 10),
            details.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
            details.trailingAnchor.constraint(equalTo: amounts.leadingAnchor, constant: -8),
            heading.widthAnchor.constraint(lessThanOrEqualTo: details.widthAnchor),
            dateLabel.widthAnchor.constraint(lessThanOrEqualTo: details.widthAnchor),
            titleLabel.heightAnchor.constraint(greaterThanOrEqualToConstant: 22),
            dateLabel.heightAnchor.constraint(greaterThanOrEqualToConstant: 18),
            amountLabel.heightAnchor.constraint(greaterThanOrEqualToConstant: 22),
            amounts.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -12),
            amounts.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
            amounts.widthAnchor.constraint(lessThanOrEqualTo: contentView.widthAnchor, multiplier: 0.42),
        ])
        amountMask.onMaskStateChanged = { [weak self] hidden in
            guard let self else { return }
            isAmountMasked = hidden
            updateAccessibilityValue()
        }
        addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(hoverChanged)))
    }

    @available(*, unavailable) required public init?(coder: NSCoder) { nil }

    public func configure(title: String, badge badgeText: String = "", date: String,
                          amount: NSAttributedString, detail: String? = nil,
                          image: UIImage, gradientColors: [UIColor],
                          accessibilityIdentifier: String, canSelect: Bool, isStale: Bool = false, animatesAmount: Bool = false) {
        self.canSelect = canSelect
        titleLabel.applyTextStyle(.calloutEmphasized)
        titleLabel.text = title
        dateLabel.applyTextStyle(.supporting)
        dateLabel.text = date
        amountLabel.applyTextStyle(.callout, content: .technical)
        // Rolls as the balance on Home does when the row's own amount changes, as in another base currency
        amountLabel.setAttributedText(amount, animated: animatesAmount)
        detailLabel.applyTextStyle(.supporting)
        detailLabel.text = detail
        let hasDetail = detail?.isEmpty == false
        detailMask.isHidden = !hasDetail
        let amountCols = 4 + abs(accessibilityIdentifier.hash % 8)
        amountMask.setCols(amountCols)
        detailMask.setCols(5 + (amountCols % 6))
        amountMask.isDisabled = amount.length == 0
        detailMask.isDisabled = !hasDetail
        if badgeText.isEmpty { badge.configureHidden() }
        else {
            badge.configureTokenLabel(text: badgeText, style: .regular, content: .default)
        }
        icon.config(activityImage: image, gradientColors: gradientColors)
        self.accessibilityIdentifier = accessibilityIdentifier
        isAccessibilityElement = true
        accessibilityLabel = [title, badgeText, date].filter { !$0.isEmpty }.joined(separator: ", ")
        accessibilityTraits = canSelect ? .button : []
        updateAccessibilityValue()
        amountShine?.setActive(isStale, animated: window != nil)
        if !canSelect { isHighlighted = false }
    }

    public override var isHighlighted: Bool {
        get { super.isHighlighted }
        set { super.isHighlighted = canSelect && newValue }
    }

    private func updateAccessibilityValue() {
        accessibilityValue = isAmountMasked ? nil : [amountLabel.attributedText?.string, detailLabel.text]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
    }

    @objc private func hoverChanged(_ gesture: UIHoverGestureRecognizer) {
        isHighlighted = gesture.state == .began || gesture.state == .changed
    }

    public override func prepareForReuse() {
        super.prepareForReuse()
        amountMask.resetReveal()
        detailMask.resetReveal()
        amountShine?.setActive(false, animated: false)
    }

    public override func preferredLayoutAttributesFitting(_ attributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
        let result = attributes.copy() as! UICollectionViewLayoutAttributes
        result.size.height = Self.rowHeight
        return result
    }
}
