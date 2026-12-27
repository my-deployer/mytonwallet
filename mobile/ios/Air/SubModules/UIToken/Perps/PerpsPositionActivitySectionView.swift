import UIComponents
import UIKit
import WalletContext
import WalletCore

/// Every Futures action of a market on its position or market screen, a day under each date header and the time alone in
/// each row, as the activity of a token, with no title over the dates. A non-scrolling card as wide as the other cards of
/// the page: the page owns scrolling and bar insets, and older actions load as it scrolls near the end of the card.
final class PerpsPositionActivitySectionView: UIView, UICollectionViewDelegate {
    let collectionView: UICollectionView
    private var activities: [String: PerpsTradeActivity] = [:]
    private var days: [String: Date] = [:]
    private var isStale = false
    private var collectionHeight: NSLayoutConstraint!
    private var scrollObservation: NSKeyValueObservation?
    private var contentSizeObservation: NSKeyValueObservation?
    private let onSelect: (String) -> Void
    private let onLoadMore: () -> Void
    /// How close to the end of the card the page scrolls before older actions load
    private static let loadMoreDistance: CGFloat = 300
    /// The height a date over a day is expected to take before the list lays it out
    private static let estimatedDateHeight: CGFloat = 44
    private lazy var dateRefreshController = ActivityDateRefreshController(collectionView: collectionView)
    private lazy var registration = UICollectionView.CellRegistration<PerpsTradeActivityCell, PerpsTradeActivity> {
        [weak self] cell, _, activity in
        cell.configure(activity, isStale: self?.isStale == true, accessibilityPrefix: "futures_position_activity_")
    }
    private lazy var dateRegistration = UICollectionView.SupplementaryRegistration<ActivityDateCell>(
        elementKind: UICollectionView.elementKindSectionHeader
    ) { [weak self] view, _, index in
        guard let self, let day = dataSource.sectionIdentifier(for: index.section).flatMap({ self.days[$0] }) else { return }
        view.configure(with: day)
    }
    private lazy var dataSource: UICollectionViewDiffableDataSource<String, String> = {
        let dataSource = UICollectionViewDiffableDataSource<String, String>(collectionView: collectionView) { [weak self] collection, index, id in
            guard let self, let activity = activities[id] else { return nil }
            return collection.dequeueConfiguredReusableCell(using: registration, for: index, item: activity)
        }
        dataSource.supplementaryViewProvider = { [weak self] collection, kind, index in
            guard let self, kind == UICollectionView.elementKindSectionHeader else { return nil }
            return collection.dequeueConfiguredReusableSupplementary(using: dateRegistration, for: index)
        }
        return dataSource
    }()

    init(onSelect: @escaping (String) -> Void, onLoadMore: @escaping () -> Void) {
        self.onSelect = onSelect
        self.onLoadMore = onLoadMore
        collectionView = UICollectionView(frame: .zero, collectionViewLayout: UICollectionViewCompositionalLayout { _, environment in
            var configuration = UICollectionLayoutListConfiguration(appearance: .insetGrouped)
            configuration.backgroundColor = .clear
            configuration.headerMode = .supplementary
            configuration.headerTopPadding = 0
            configuration.separatorConfiguration.bottomSeparatorInsets.leading = 62
            configuration.separatorConfiguration.bottomSeparatorInsets.trailing = 12
            if !IOS_26_MODE_ENABLED { configuration.separatorConfiguration.color = .air.separator }
            let section = NSCollectionLayoutSection.list(using: configuration, layoutEnvironment: environment)
            // The page insets its cards already
            section.contentInsets.leading = 0
            section.contentInsets.trailing = 0
            return section
        })
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        collectionView.translatesAutoresizingMaskIntoConstraints = false
        collectionView.backgroundColor = .clear
        collectionView.isScrollEnabled = false
        collectionView.delaysContentTouches = false
        collectionView.contentInsetAdjustmentBehavior = .never
        collectionView.showsVerticalScrollIndicator = false
        collectionView.showsHorizontalScrollIndicator = false
        collectionView.delegate = self
        addSubview(collectionView)
        collectionHeight = collectionView.heightAnchor.constraint(equalToConstant: 0)
        NSLayoutConstraint.activate([
            collectionView.topAnchor.constraint(equalTo: topAnchor),
            collectionView.leadingAnchor.constraint(equalTo: leadingAnchor),
            collectionView.trailingAnchor.constraint(equalTo: trailingAnchor),
            collectionView.bottomAnchor.constraint(equalTo: bottomAnchor),
            collectionHeight,
        ])
        _ = registration
        _ = dateRegistration
        _ = dataSource
        // The list lays out its days at the width it gets, and the card takes the height they need, at any width
        contentSizeObservation = collectionView.observe(\.contentSize) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.updateHeight() }
        }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            dateRefreshController.start()
            observeEnclosingScrollView()
        } else {
            dateRefreshController.stop()
            scrollObservation = nil
        }
    }

    func configure(activities: [PerpsTradeActivity], isStale: Bool = false) {
        self.isStale = isStale
        let groups = activities.groupedByDay().map { (id: "\(Int($0.day.timeIntervalSince1970))", day: $0.day, activities: $0.activities) }
        self.activities = Dictionary(activities.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        days = Dictionary(uniqueKeysWithValues: groups.map { ($0.id, $0.day) })
        let oldIDs = Set(dataSource.snapshot().itemIdentifiers)
        var snapshot = NSDiffableDataSourceSnapshot<String, String>()
        var seen = Set<String>()
        for group in groups {
            snapshot.appendSections([group.id])
            snapshot.appendItems(group.activities.map(\.id).filter { seen.insert($0).inserted }, toSection: group.id)
        }
        snapshot.reconfigureItems(snapshot.itemIdentifiers.filter { oldIDs.contains($0) })
        dataSource.apply(snapshot, animatingDifferences: false) { [weak self] in
            guard let self else { return }
            updateHeight()
            dateRefreshController.setNeedsUpdate()
        }
    }

    /// A list of no height lays nothing out, so the card first takes the height its rows and dates are expected to take,
    /// and then the height the list laid them out at
    private func updateHeight() {
        let snapshot = dataSource.snapshot()
        let laidOut = collectionView.contentSize.height
        let height: CGFloat = if snapshot.itemIdentifiers.isEmpty {
            0
        } else if laidOut > 0 {
            laidOut
        } else {
            CGFloat(snapshot.numberOfItems) * ActivitySummaryCell.rowHeight + CGFloat(snapshot.numberOfSections) * Self.estimatedDateHeight
        }
        guard abs(collectionHeight.constant - height) > 0.5 else { return }
        collectionHeight.constant = height
    }

    /// The page scrolls the card, so its scrolling tells when the end of the card nears
    private func observeEnclosingScrollView() {
        var ancestor = superview
        while let view = ancestor, !(view is UIScrollView) { ancestor = view.superview }
        guard let scrollView = ancestor as? UIScrollView else { return }
        scrollObservation = scrollView.observe(\.contentOffset) { [weak self] scrollView, _ in
            MainActor.assumeIsolated { self?.loadMoreIfNearEnd(of: scrollView) }
        }
    }

    private func loadMoreIfNearEnd(of scrollView: UIScrollView) {
        guard !isHidden, !dataSource.snapshot().itemIdentifiers.isEmpty else { return }
        let cardBottom = convert(CGPoint(x: 0, y: bounds.maxY), to: scrollView).y
        if scrollView.contentOffset.y + scrollView.bounds.height > cardBottom - Self.loadMoreDistance {
            onLoadMore()
        }
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
        collectionView.deselectItem(at: indexPath, animated: false)
        guard let id = dataSource.itemIdentifier(for: indexPath) else { return }
        onSelect(id)
    }

    func collectionView(_ collectionView: UICollectionView, willDisplay cell: UICollectionViewCell, forItemAt indexPath: IndexPath) {
        dateRefreshController.setNeedsUpdate()
    }
}
