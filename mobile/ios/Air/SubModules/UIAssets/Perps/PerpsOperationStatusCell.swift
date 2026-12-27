import UIComponents
import UIKit
import WalletContext

final class PerpsOperationStatusCell: UICollectionViewCell {
    private let titleLabel = UILabel()
    private let messageLabel = UILabel()
    private var onDismiss: (@MainActor () -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        accessibilityIdentifier = "futures_home_operation_banner"
        var background = UIBackgroundConfiguration.listGroupedCell()
        background.backgroundColor = .air.groupedItem
        background.cornerRadius = 16
        backgroundConfiguration = background

        let clock = UIImageView(image: UIImage(systemName: "clock"))
        clock.setContentHuggingPriority(.required, for: .horizontal)
        clock.setContentCompressionResistancePriority(.required, for: .horizontal)
        titleLabel.applyTextStyle(.bodyStrong, scaling: .dynamic)
        titleLabel.numberOfLines = 0
        messageLabel.applyTextStyle(.supporting, scaling: .dynamic)
        messageLabel.textColor = .air.secondaryLabel
        messageLabel.numberOfLines = 0

        let dismiss = UIButton(type: .system)
        dismiss.setImage(UIImage(systemName: "xmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold)), for: .normal)
        dismiss.tintColor = .air.secondaryLabel
        dismiss.accessibilityLabel = lang("Hide")
        dismiss.accessibilityIdentifier = "futures_home_operation_dismiss"
        dismiss.addAction(UIAction { [weak self] _ in self?.onDismiss?() }, for: .touchUpInside)
        dismiss.widthAnchor.constraint(equalToConstant: 44).isActive = true
        dismiss.heightAnchor.constraint(equalToConstant: 44).isActive = true

        let header = UIStackView()
        header.alignment = .center
        header.addArrangedSubview(clock)
        header.addArrangedSubview(titleLabel, margin: .init(top: 10, left: 8, bottom: 8, right: 0))
        header.addArrangedSubview(dismiss)
        let stack = UIStackView()
        stack.axis = .vertical
        stack.addArrangedSubview(header, margin: .init(top: 2, left: 16, bottom: 0, right: 5))
        stack.addArrangedSubview(messageLabel, margin: .init(top: 0, left: 16, bottom: 14, right: 16))
        contentView.addStretchedToBounds(subview: stack)
        accessibilityElements = [titleLabel, messageLabel, dismiss]
    }
    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    func configure(_ data: PerpsOperationStatusDisplayData) {
        titleLabel.text = data.title
        messageLabel.text = data.message
        onDismiss = data.onDismiss
    }
}
