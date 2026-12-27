import SwiftUI
import UIComponents
import UIKit
import WalletContext
import WalletCore

final class NotificationChoiceCell: WHighlightCollectionViewCell {
    enum WalletAccessory {
        case disclosure, checkmark(Bool), none
    }

    // The glass switch track extends two points beyond its alignment rect.
    static let trailingInset = SimpleGroupCell.accessoryTrailingInset - (IOS_26_MODE_ENABLED ? 2 : 0)

    private var bodyView: (UIView & UIContentView)?
    // AirCheckmark includes horizontal padding in the artwork.
    private let checkmark = UIImageView(image: UIImage.airBundle("AirCheckmark").withAlignmentRectInsets(
        UIEdgeInsets(top: 0, left: 3.5, bottom: 0, right: 3.5)
    ))
    private lazy var chevron = SimpleGroupCell.TitledDisclosureAccessory.makeChevron()

    override init(frame: CGRect) {
        super.init(frame: frame)
        automaticallyUpdatesBackgroundConfiguration = false
        backgroundConfiguration = .clear()
        baseBackgroundColor = .air.groupedItem
        highlightBackgroundColor = .air.highlight
        // A quick tap can end in the same frame it begins. Keep the standard fade on release.
        highlightingTime = 0
        isAccessibilityElement = true
        contentView.heightAnchor.constraint(greaterThanOrEqualToConstant: S.sectionItemHeight).isActive = true
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        checkmark.layer.removeAllAnimations()
    }

    // Keep accessories outside the hosted wallet row so they share the list's trailing edge.
    func configureWallet(_ account: AccountContext, accessory: WalletAccessory) {
        var trailing = Self.trailingInset
        switch accessory {
        case .disclosure:
            addAccessory(chevron)
            trailing += chevron.intrinsicContentSize.width + 8
        case .checkmark(let selected):
            addAccessory(checkmark)
            trailing += checkmark.intrinsicContentSize.width + 8
            updateCheckmark(selected, animated: window != nil)
        case .none:
            accessibilityTraits = .staticText
        }
        let content = UIHostingConfiguration {
            AccountListCell(accountContext: account, isReordering: false, showCurrentAccountHighlight: false, showBalance: false)
        }
        .background { Color.clear }
        .margins(.leading, 12)
        .margins(.trailing, trailing)
        .margins(.vertical, 10)
        setContent(content)
    }

    func configureMode(title: String, hint: String?, selected: Bool) {
        addAccessory(checkmark)
        var content = UIListContentConfiguration.subtitleCell()
        content.text = title
        content.secondaryText = hint
        content.secondaryTextProperties.font = WTypography.uiFont(.footnote, scaling: .dynamic)
        content.secondaryTextProperties.color = .air.secondaryLabel
        content.secondaryTextProperties.numberOfLines = 0
        // Both choices reserve the same space so moving the checkmark never reflows the hint.
        content.directionalLayoutMargins.trailing = Self.trailingInset + checkmark.intrinsicContentSize.width + 8
        configureLabels(content)
        accessibilityLabel = [title, hint].compactMap { $0 }.joined(separator: ", ")
        accessibilityValue = nil
        updateCheckmark(selected, animated: false)
    }

    func configureTime(title: String, time: String, expanded: Bool) {
        var content = UIListContentConfiguration.valueCell()
        content.text = title
        content.secondaryText = time
        content.secondaryTextProperties.color = expanded ? tintColor : .air.secondaryLabel
        content.directionalLayoutMargins.trailing = Self.trailingInset
        configureLabels(content)
        accessibilityLabel = title
        accessibilityValue = time
        updateCheckmark(false, animated: false)
        if expanded { accessibilityTraits.insert(.selected) }
    }

    private func configureLabels(_ configuration: UIListContentConfiguration) {
        var content = configuration
        content.directionalLayoutMargins.leading = 20
        content.applyTextStyle(.body, scaling: .dynamic)
        setContent(content)
    }

    private func setContent(_ configuration: UIContentConfiguration) {
        if let bodyView {
            bodyView.configuration = configuration
        } else {
            let view = configuration.makeContentView()
            view.isUserInteractionEnabled = false
            contentView.addStretchedToBounds(subview: view)
            contentView.sendSubviewToBack(view)
            bodyView = view
        }
    }

    private func addAccessory(_ accessory: UIImageView) {
        guard accessory.superview == nil else { return }
        accessory.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(accessory)
        NSLayoutConstraint.activate([
            accessory.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
            accessory.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Self.trailingInset),
        ])
    }

    func updateCheckmark(_ selected: Bool, animated: Bool) {
        accessibilityTraits = selected ? [.button, .selected] : .button
        let alpha: CGFloat = selected ? 1 : 0
        // A successful save can reconfigure the row while the checkmark is still animating.
        guard checkmark.alpha != alpha else { return }
        let changes = { [checkmark] in
            checkmark.alpha = alpha
            checkmark.transform = selected ? .identity : CGAffineTransform(scaleX: 0.6, y: 0.6)
        }
        guard animated, !UIAccessibility.isReduceMotionEnabled else {
            checkmark.layer.removeAllAnimations()
            changes()
            return
        }
        UIView.animate(
            withDuration: selected ? 0.24 : 0.15,
            delay: 0,
            options: [.allowUserInteraction, .beginFromCurrentState, .curveEaseOut],
            animations: changes
        )
    }
}
