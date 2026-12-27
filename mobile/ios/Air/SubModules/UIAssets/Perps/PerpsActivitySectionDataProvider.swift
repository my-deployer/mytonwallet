import UIActivityList
import UIComponents
import UIKit
import WalletContext
import WalletCore

/// The latest Futures actions on Futures home with a link to all of them, as the wallet's home lists its activity
@MainActor
final class PerpsActivitySectionDataProvider: ActivityListViewController.CustomSectionDataProvider {
    let id = "activity"
    var activities: [PerpsTradeActivity] = []
    var isStale = false
    var onSelect: ((String) -> Void)?
    var onShowAll: (() -> Void)?
    private let showAllID = "activity:show-all"
    /// As many as the user picked in the menu of Show All, without headers over the days: a row from before today names
    /// its date, as on the wallet's home
    private var visibleActivities: [PerpsTradeActivity] {
        activities.prefix(AppStorageHelper.futuresActivityVisibleItemsLimit.rawValue).map { activity in
            var activity = activity
            activity.timestampDisplayMode = .dateWhenOlderThanTwelveHours
            return activity
        }
    }
    var itemIdentifiers: [String] {
        let rows = visibleActivities.map(\.id)
        return rows.isEmpty ? [] : rows + [showAllID]
    }
    private lazy var registration = UICollectionView.CellRegistration<PerpsTradeActivityCell, PerpsTradeActivity> { [weak self] cell, _, activity in
        cell.configure(activity, isStale: self?.isStale == true, accessibilityPrefix: "futures_home_activity_")
        cell.configurationUpdateHandler = { cell, state in cell.isHighlighted = state.isHighlighted }
    }
    private lazy var showAllRegistration = UICollectionView.CellRegistration<WalletSeeAllCell, String> { cell, _, _ in
        cell.baseBackgroundColor = .air.groupedItem
        cell.configureActivities(menu: HomeActivityVisibleItemsLimit.menu(
            current: { AppStorageHelper.futuresActivityVisibleItemsLimit },
            select: { AppStorageHelper.futuresActivityVisibleItemsLimit = $0 }
        ))
        cell.accessibilityIdentifier = "futures_home_activity_show_all"
        cell.configurationUpdateHandler = { cell, state in cell.isHighlighted = state.isHighlighted }
    }
    private lazy var headerRegistration = UICollectionView.SupplementaryRegistration<InsetSectionHeaderCell>(elementKind: UICollectionView.elementKindSectionHeader) { view, _, _ in
        view.configure(title: lang("Activity"), topSpacing: 16)
    }

    func prepareForUse() { _ = registration; _ = showAllRegistration; _ = headerRegistration }

    func makeLayoutSection(layoutEnvironment: NSCollectionLayoutEnvironment) -> NSCollectionLayoutSection? {
        var configuration = UICollectionLayoutListConfiguration(appearance: .insetGrouped)
        configuration.backgroundColor = .clear
        configuration.headerMode = .supplementary
        configuration.headerTopPadding = 0
        configuration.separatorConfiguration.bottomSeparatorInsets.leading = 62
        configuration.separatorConfiguration.bottomSeparatorInsets.trailing = 12
        if !IOS_26_MODE_ENABLED { configuration.separatorConfiguration.color = .air.separator }
        configuration.itemSeparatorHandler = { [weak self] indexPath, separator in
            guard let self else { return separator }
            var separator = separator
            let items = itemIdentifiers
            if items.indices.contains(indexPath.item), items[indexPath.item] == showAllID {
                separator.topSeparatorVisibility = .hidden
                separator.bottomSeparatorVisibility = .hidden
            } else if items.indices.contains(indexPath.item + 1), items[indexPath.item + 1] == showAllID {
                separator.bottomSeparatorVisibility = .hidden
            }
            return separator
        }
        let section = NSCollectionLayoutSection.list(using: configuration, layoutEnvironment: layoutEnvironment)
        section.contentInsets.top = 0
        section.contentInsets.bottom = 0
        return section
    }
    func dequeueCell(_ collection: UICollectionView, _ indexPath: IndexPath, itemIdentifier: String) -> UICollectionViewCell {
        if itemIdentifier == showAllID {
            return collection.dequeueConfiguredReusableCell(using: showAllRegistration, for: indexPath, item: itemIdentifier)
        }
        guard let activity = visibleActivities.first(where: { $0.id == itemIdentifier }) else { return UICollectionViewCell() }
        return collection.dequeueConfiguredReusableCell(using: registration, for: indexPath, item: activity)
    }
    func dequeueSupplementaryView(_ collection: UICollectionView, kind: String, indexPath: IndexPath) -> UICollectionReusableView? {
        guard kind == UICollectionView.elementKindSectionHeader else { return nil }
        return collection.dequeueConfiguredReusableSupplementary(using: headerRegistration, for: indexPath)
    }
    func shouldSelect(itemIdentifier: String) -> Bool {
        itemIdentifier == showAllID ? !activities.isEmpty : activities.contains { $0.id == itemIdentifier }
    }
    func didSelect(itemIdentifier: String) {
        guard shouldSelect(itemIdentifier: itemIdentifier) else { return }
        if itemIdentifier == showAllID { onShowAll?() } else { onSelect?(itemIdentifier) }
    }
}

/// One day of a Futures history, under the header of its date, as the wallet feed lists its days
@MainActor
final class PerpsActivityDaySectionDataProvider: ActivityListViewController.CustomSectionDataProvider {
    let id: String
    private let day: Date
    var activities: [PerpsTradeActivity] = []
    var isStale = false
    var onSelect: ((String) -> Void)?
    var itemIdentifiers: [String] { activities.map(\.id) }
    private lazy var registration = UICollectionView.CellRegistration<PerpsTradeActivityCell, PerpsTradeActivity> { [weak self] cell, _, activity in
        cell.configure(activity, isStale: self?.isStale == true, accessibilityPrefix: "futures_activity_")
        cell.configurationUpdateHandler = { cell, state in cell.isHighlighted = state.isHighlighted }
    }
    private lazy var headerRegistration = UICollectionView.SupplementaryRegistration<ActivityDateCell>(elementKind: UICollectionView.elementKindSectionHeader) { [weak self] view, _, _ in
        guard let self else { return }
        view.configure(with: day)
    }

    init(day: Date) {
        self.day = day
        id = Self.id(for: day)
    }

    static func id(for day: Date) -> String {
        "day:\(Int(day.timeIntervalSince1970))"
    }

    func prepareForUse() { _ = registration; _ = headerRegistration }

    func makeLayoutSection(layoutEnvironment: NSCollectionLayoutEnvironment) -> NSCollectionLayoutSection? {
        var configuration = UICollectionLayoutListConfiguration(appearance: .insetGrouped)
        configuration.backgroundColor = .clear
        configuration.headerMode = .supplementary
        configuration.headerTopPadding = 0
        configuration.separatorConfiguration.bottomSeparatorInsets.leading = 62
        configuration.separatorConfiguration.bottomSeparatorInsets.trailing = 12
        if !IOS_26_MODE_ENABLED { configuration.separatorConfiguration.color = .air.separator }
        return NSCollectionLayoutSection.list(using: configuration, layoutEnvironment: layoutEnvironment)
    }
    func dequeueCell(_ collection: UICollectionView, _ indexPath: IndexPath, itemIdentifier: String) -> UICollectionViewCell {
        guard let activity = activities.first(where: { $0.id == itemIdentifier }) else { return UICollectionViewCell() }
        return collection.dequeueConfiguredReusableCell(using: registration, for: indexPath, item: activity)
    }
    func dequeueSupplementaryView(_ collection: UICollectionView, kind: String, indexPath: IndexPath) -> UICollectionReusableView? {
        guard kind == UICollectionView.elementKindSectionHeader else { return nil }
        return collection.dequeueConfiguredReusableSupplementary(using: headerRegistration, for: indexPath)
    }
    func shouldSelect(itemIdentifier: String) -> Bool {
        activities.contains { $0.id == itemIdentifier }
    }
    func didSelect(itemIdentifier: String) {
        guard shouldSelect(itemIdentifier: itemIdentifier) else { return }
        onSelect?(itemIdentifier)
    }
}

/// Every Futures action of the account, by day, which Futures home's Show All Actions opens
@MainActor
public final class PerpsActivityVC: WViewController {
    public var onVisibilityChanged: ((Bool) -> Void)?
    public var onLoadMore: (() -> Void)?
    private var activities: [PerpsTradeActivity]
    private var isStale: Bool
    private let onSelect: (String) -> Void
    private let collection = PerpsCollectionView()
    /// Kept by day, so a day keeps its cells while the list updates
    private var days: [String: PerpsActivityDaySectionDataProvider] = [:]

    public init(activities: [PerpsTradeActivity], isStale: Bool, onSelect: @escaping (String) -> Void) {
        self.activities = activities
        self.isStale = isStale
        self.onSelect = onSelect
        super.init(nibName: nil, bundle: nil)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    public override func viewDidLoad() {
        super.viewDidLoad()
        title = lang("Activity")
        view.backgroundColor = .air.groupedBackground
        view.addStretchedToBounds(subview: collection)
        if #available(iOS 26, *) {
            collection.topEdgeEffect.isHidden = true
        }
        addCustomNavigationBarBackground(color: .air.groupedBackground)
        collection.accessibilityIdentifier = "futures_activity_list"
        collection.contentInset.bottom = 32
        collection.onNearBottom = { [weak self] in self?.onLoadMore?() }
        render()
    }

    public override func viewDidAppear(_ animated: Bool) { super.viewDidAppear(animated); onVisibilityChanged?(true) }
    public override func viewDidDisappear(_ animated: Bool) { super.viewDidDisappear(animated); onVisibilityChanged?(false) }

    public func update(activities: [PerpsTradeActivity], isStale: Bool) {
        self.activities = activities
        self.isStale = isStale
        if isViewLoaded { render() }
    }

    private func render() {
        let sections = activities.groupedByDay().map { group in
            let section = days[PerpsActivityDaySectionDataProvider.id(for: group.day)] ?? PerpsActivityDaySectionDataProvider(day: group.day)
            section.activities = group.activities
            section.isStale = isStale
            section.onSelect = onSelect
            return section
        }
        days = Dictionary(uniqueKeysWithValues: sections.map { ($0.id, $0) })
        collection.update(sections: sections)
    }
}
