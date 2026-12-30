import GraphKit
import UIComponents
import UIKit
import WalletContext

/// Lists the newest activities of the selected mark of the token chart under the time they were made, and counts the
/// others. It is glass, as the app's menus are, and stands beside its mark without covering it.
@MainActor
final class TokenChartMarkPopup: UIView {
    private static let cornerRadius: CGFloat = 20
    private static let padding = UIEdgeInsets(top: 12, left: 14, bottom: 12, right: 14)
    /// From the sides of the view it lies in
    private static let sideInset: CGFloat = 8
    private static let markSpacing: CGFloat = 8
    private static let rowSpacing: CGFloat = 6
    private static let amountSpacing: CGFloat = 12
    private static let maxRowCount = 4

    private let glass = WGlassView(cornerRadius: TokenChartMarkPopup.cornerRadius)
    private let rowsView = UIStackView()
    private(set) var isShown = false

    init() {
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        // The menus' stronger glass in light mode, which keeps text readable over the dates and the periods. In dark mode
        // it is too light on the card, which is lighter than the screen, so the glass is that of the plain menus.
        glass.setTint(UIColor { UIColor(white: 1, alpha: $0.userInterfaceStyle == .dark ? 0.025 : 0.6) })
        addSubview(glass)
        rowsView.axis = .vertical
        rowsView.spacing = Self.rowSpacing
        glass.contentView.addSubview(rowsView)
        if IOS_26_MODE_ENABLED {
            glass.setMaterialized(false)
        } else {
            alpha = 0
            layer.shadowColor = UIColor.black.cgColor
            layer.shadowOpacity = 0.12
            layer.shadowRadius = 24
            layer.shadowOffset = CGSize(width: 0, height: 12)
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    /// `details` start with the newest. `container` is the bounds of the view the popup lies in.
    func show(
        _ details: [CompactLineChartMarkerDetails], beside markFrame: CGRect, top: CGFloat, in container: CGRect
    ) {
        UIView.performWithoutAnimation {
            let content = container.insetBy(dx: Self.sideInset, dy: Self.sideInset)
            let leftRoom = markFrame.minX - Self.markSpacing - content.minX
            let rightRoom = content.maxX - markFrame.maxX - Self.markSpacing
            let room = max(leftRoom, rightRoom)

            fillRows(details, stacksAmounts: false)
            var size = fittingSize
            if size.width > room {
                fillRows(details, stacksAmounts: true)
                size = fittingSize
            }
            size.width = min(size.width, room)

            let isLeft = size.width <= leftRoom
            frame = CGRect(
                x: isLeft ? markFrame.minX - Self.markSpacing - size.width : markFrame.maxX + Self.markSpacing,
                y: max(content.minY, min(top, content.maxY - size.height)),
                width: size.width,
                height: size.height
            )
            glass.frame = bounds
            rowsView.frame = bounds.inset(by: Self.padding)
            rowsView.layoutIfNeeded()
            if !IOS_26_MODE_ENABLED {
                layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: Self.cornerRadius).cgPath
            }
        }
        setShown(true)
    }

    func hide() {
        setShown(false)
    }

    private func setShown(_ isShown: Bool) {
        guard isShown != self.isShown else { return }
        self.isShown = isShown
        TradeMotion.animate(true) { [self] in
            if IOS_26_MODE_ENABLED {
                glass.setMaterialized(isShown)
            } else {
                alpha = isShown ? 1 : 0
            }
        }
    }

    private var fittingSize: CGSize {
        let rowsSize = rowsView.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
        return CGSize(
            width: ceil(rowsSize.width) + Self.padding.left + Self.padding.right,
            height: ceil(rowsSize.height) + Self.padding.top + Self.padding.bottom
        )
    }

    /// `stacksAmounts` puts each amount under its title, for a popup that has no room for both on one line
    private func fillRows(_ details: [CompactLineChartMarkerDetails], stacksAmounts: Bool) {
        rowsView.arrangedSubviews.forEach { $0.removeFromSuperview() }
        rowsView.addArrangedSubview(Self.makeNoteLabel(Self.periodText(of: details)))
        // The number of the others takes a row of its own, so it never stands for a single one that would fit there
        let shownCount = details.count > Self.maxRowCount ? Self.maxRowCount - 1 : details.count
        for activity in details.prefix(shownCount) {
            let titleLabel = Self.makeLabel(activity.title, style: .footnote, color: .label)
            let amountLabel = Self.makeLabel(activity.value, style: .footnoteStrong, color: activity.valueColor)
            amountLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
            amountLabel.setContentHuggingPriority(.required, for: .horizontal)
            let row = UIStackView(arrangedSubviews: [titleLabel, amountLabel])
            row.axis = stacksAmounts ? .vertical : .horizontal
            row.alignment = stacksAmounts ? .leading : .firstBaseline
            row.spacing = stacksAmounts ? 0 : Self.amountSpacing
            rowsView.addArrangedSubview(row)
        }
        if details.count > shownCount {
            rowsView.addArrangedSubview(Self.makeNoteLabel("+\(details.count - shownCount)"))
        }
    }

    /// The day and the time when the activities share a minute, the day when they share one, or the first and last days
    private static func periodText(of details: [CompactLineChartMarkerDetails]) -> String {
        let timestamps = details.map(\.timestamp)
        guard let first = timestamps.min(), let last = timestamps.max() else { return "" }
        let start = Date(timeIntervalSince1970: first)
        let end = Date(timeIntervalSince1970: last)
        let calendar = LocalizationSupport.shared.calendar
        let formatter = ChartDateFormatter.tokenChart
        if calendar.isDate(start, equalTo: end, toGranularity: .minute) {
            return formatter.singleDateString(from: end, includesTime: true)
        }
        let endDay = formatter.singleDateString(from: end, includesTime: false)
        if calendar.isDate(start, inSameDayAs: end) { return endDay }
        // The year of both stands once, after the last day
        let isSameYear = calendar.isDate(start, equalTo: end, toGranularity: .year)
        let startDay = isSameYear
            ? formatter.axisDateString(from: start) : formatter.singleDateString(from: start, includesTime: false)
        return "\(startDay) \u{2013} \(endDay)"
    }

    private static func makeNoteLabel(_ text: String) -> UILabel {
        let label = makeLabel(text, style: .caption2, color: .secondaryLabel)
        label.adjustsFontSizeToFitWidth = true
        label.minimumScaleFactor = 0.8
        return label
    }

    private static func makeLabel(_ text: String, style: WTextStyle, color: UIColor) -> UILabel {
        let label = UILabel()
        label.applyTextStyle(style)
        label.text = text
        label.textColor = color
        return label
    }
}
