import UIComponents
import UIKit

/// The backend's text at the end of Futures Home
final class PerpsFootnoteCell: UICollectionViewCell {
    private let label = UILabel()

    override init(frame: CGRect) {
        super.init(frame: frame)
        label.applyTextStyle(.footnote)
        label.textColor = .air.secondaryLabel
        label.textAlignment = .center
        label.numberOfLines = 0
        contentView.addStretchedToBounds(subview: label)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    func configure(text: String) {
        label.text = text
    }

    override func preferredLayoutAttributesFitting(_ layoutAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
        let attributes = layoutAttributes.copy() as! UICollectionViewLayoutAttributes
        attributes.size.height = ceil(label.sizeThatFits(CGSize(width: attributes.size.width, height: .greatestFiniteMagnitude)).height)
        return attributes
    }
}
