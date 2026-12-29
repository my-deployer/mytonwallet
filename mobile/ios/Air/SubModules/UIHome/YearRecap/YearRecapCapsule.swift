import SwiftUI
import UIComponents
import UIKit
import WalletCore

/// The room under the pill that takes its taps too
private let TAP_ROOM: CGFloat = 8

/// Stays on Home in place of the closed banner and opens the same stories
struct YearRecapCapsule: View {
    let accountContext: AccountContext
    let title: String
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        YearRecapCapsulePill(title: title) { accountContext.openYearRecap(from: $0) }
            .frame(height: Self.height(at: dynamicTypeSize))
    }

    /// Grows with the text size as long as the title still fits a phone
    static func height(at size: DynamicTypeSize) -> CGFloat {
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(min(size, .xxxLarge)))
        return UIFontMetrics(forTextStyle: .subheadline).scaledValue(for: StoriesPill.height, compatibleWith: traits).rounded() + TAP_ROOM
    }
}

private struct YearRecapCapsulePill: UIViewRepresentable {
    let title: String
    let onOpen: (StoriesPresentationSource) -> Void

    func makeUIView(context: Context) -> YearRecapCapsulePillView { YearRecapCapsulePillView(title: title) }

    func updateUIView(_ view: YearRecapCapsulePillView, context: Context) {
        view.pill.title = title
        view.pill.onTap = onOpen
    }
}

private final class YearRecapCapsulePillView: UIView {
    let pill: StoriesPill

    init(title: String) {
        pill = StoriesPill(title: title, accessibilityIdentifier: "home_year_recap_capsule", scaling: .dynamic)
        super.init(frame: .zero)
        maximumContentSizeCategory = .extraExtraExtraLarge
        pill.translatesAutoresizingMaskIntoConstraints = false
        addSubview(pill)
        NSLayoutConstraint.activate([
            pill.topAnchor.constraint(equalTo: topAnchor),
            pill.leadingAnchor.constraint(equalTo: leadingAnchor),
            pill.trailingAnchor.constraint(equalTo: trailingAnchor),
            pill.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -TAP_ROOM),
        ])
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let isUnderPill = bounds.contains(point) && point.y >= pill.frame.maxY
        return super.hitTest(isUnderPill ? CGPoint(x: point.x, y: pill.frame.maxY - 1) : point, with: event)
    }
}
