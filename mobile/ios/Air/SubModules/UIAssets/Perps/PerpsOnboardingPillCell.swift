import UIComponents
import UIKit

/// The pill that replays the onboarding, at the bottom of Futures Home as at the bottom of a market
final class PerpsOnboardingPillCell: UICollectionViewCell {
    let pill = PerpsOnboardingPill()

    override init(frame: CGRect) {
        super.init(frame: frame)
        pill.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(pill)
        NSLayoutConstraint.activate([
            pill.topAnchor.constraint(equalTo: contentView.topAnchor),
            pill.bottomAnchor.constraint(equalTo: contentView.bottomAnchor),
            pill.leadingAnchor.constraint(equalTo: contentView.leadingAnchor),
            pill.trailingAnchor.constraint(equalTo: contentView.trailingAnchor),
        ])
    }
    @available(*, unavailable) required init?(coder: NSCoder) { nil }
}
