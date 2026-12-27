import UIActivityList
import UIComponents
import UIKit
import WalletContext

@MainActor
final class PerpsCollectionView: UICollectionView, UICollectionViewDelegate {
    typealias Provider = ActivityListViewController.CustomSectionDataProvider
    private struct Row: Hashable { let section: String; let item: String }
    var onNearBottom: (() -> Void)?
    private var sections: [any Provider] = []
    /// The latest update while the list is pulled past an edge or bounces back from it, which waits for the list to be
    /// back: applied there, it would snap the list back at once. One that drops a row the list shows doesn't wait.
    private var pendingUpdate: (sections: [any Provider], animatingDifferences: Bool)?
    /// Whether a finger moves the list or the list still moves after one, as the scroll view tells; a test, which has no
    /// finger, tells it instead
    var isMovedByHand: (UIScrollView) -> Bool = { $0.isTracking || $0.isDecelerating }
    private var source: UICollectionViewDiffableDataSource<String, Row>!
    private lazy var dateRefreshController = ActivityDateRefreshController(collectionView: self)

    init() {
        super.init(frame: .zero, collectionViewLayout: UICollectionViewFlowLayout())
        backgroundColor = .clear
        layoutMargins = .zero
        delaysContentTouches = false
        alwaysBounceVertical = true
        showsVerticalScrollIndicator = false
        showsHorizontalScrollIndicator = false
        delegate = self
        let configuration = UICollectionViewCompositionalLayoutConfiguration()
        configuration.contentInsetsReference = .layoutMargins
        collectionViewLayout = UICollectionViewCompositionalLayout(sectionProvider: { [weak self] index, environment in
            guard let self, sections.indices.contains(index) else { return nil }
            return sections[index].makeLayoutSection(layoutEnvironment: environment)
        }, configuration: configuration)
        source = UICollectionViewDiffableDataSource<String, Row>(collectionView: self) { [weak self] collection, index, row in
            self?.sections.first { $0.id == row.section }?.dequeueCell(collection, index, itemIdentifier: row.item)
        }
        source.supplementaryViewProvider = { [weak self] collection, kind, index in
            guard let self, sections.indices.contains(index.section) else { return nil }
            return sections[index.section].dequeueSupplementaryView(collection, kind: kind, indexPath: index)
        }
    }
    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    func updateHorizontalMargins(_ margins: UIEdgeInsets) -> Bool {
        insetsLayoutMarginsFromSafeArea = false
        // Section layouts supply 16-point margins; the collection supplies only the remaining parent margin
        let additionalMargins = UIEdgeInsets(top: 0, left: max(0, margins.left - 16), bottom: 0, right: max(0, margins.right - 16))
        guard layoutMargins != additionalMargins else { return false }
        layoutMargins = additionalMargins
        collectionViewLayout.invalidateLayout()
        return true
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { dateRefreshController.start() }
        else { dateRefreshController.stop() }
    }

    /// The items of the rows the list shows, in order
    var shownItemIdentifiers: [String] { source.snapshot().itemIdentifiers.map(\.item) }

    func update(sections: [any Provider], animatingDifferences: Bool = false) {
        if isPastEdge, servesEveryShownRow {
            pendingUpdate = (sections, animatingDifferences || pendingUpdate?.animatingDifferences == true)
            return
        }
        pendingUpdate = nil
        self.sections = sections
        var snapshot = NSDiffableDataSourceSnapshot<String, Row>()
        for section in sections {
            section.prepareForUse()
            snapshot.appendSections([section.id])
            snapshot.appendItems(section.itemIdentifiers.map { Row(section: section.id, item: $0) }, toSection: section.id)
        }
        let oldItems = Set(source.snapshot().itemIdentifiers)
        snapshot.reconfigureItems(snapshot.itemIdentifiers.filter { oldItems.contains($0) })
        source.apply(snapshot, animatingDifferences: animatingDifferences) { [weak self] in
            self?.dateRefreshController.setNeedsUpdate()
        }
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        applyPendingUpdate()
        if scrollView.contentOffset.y + scrollView.bounds.height > scrollView.contentSize.height - 300 {
            onNearBottom?()
        }
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { applyPendingUpdate() }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        applyPendingUpdate()
    }

    /// Whether the sections the list draws its rows from, which an update may have changed in place, still have every row
    /// the list shows. Without one, the list would be left with a row it can't draw.
    private var servesEveryShownRow: Bool {
        let shown = source.snapshot()
        return shown.sectionIdentifiers.allSatisfy { id in
            guard let section = sections.first(where: { $0.id == id }) else { return false }
            let items = Set(section.itemIdentifiers)
            return shown.itemIdentifiers(inSection: id).allSatisfy { items.contains($0.item) }
        }
    }

    /// Whether the finger pulls the list past its top or bottom, or the list bounces back from there
    private var isPastEdge: Bool {
        guard isMovedByHand(self) else { return false }
        let top = -adjustedContentInset.top
        let bottom = max(top, contentSize.height + adjustedContentInset.bottom - bounds.height)
        return contentOffset.y < top - 0.5 || contentOffset.y > bottom + 0.5
    }

    private func applyPendingUpdate() {
        guard let pending = pendingUpdate, !isPastEdge else { return }
        update(sections: pending.sections, animatingDifferences: pending.animatingDifferences)
    }

    private func provider(at index: IndexPath) -> (any Provider, String)? {
        guard let row = source.itemIdentifier(for: index), let section = sections.first(where: { $0.id == row.section }) else { return nil }
        return (section, row.item)
    }
    func collectionView(_ collectionView: UICollectionView, shouldSelectItemAt indexPath: IndexPath) -> Bool {
        guard let (section, item) = provider(at: indexPath) else { return false }
        return section.shouldSelect(itemIdentifier: item)
    }
    func collectionView(_ collectionView: UICollectionView, shouldHighlightItemAt indexPath: IndexPath) -> Bool {
        self.collectionView(collectionView, shouldSelectItemAt: indexPath)
    }
    func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
        collectionView.deselectItem(at: indexPath, animated: true)
        guard let (section, item) = provider(at: indexPath) else { return }
        section.didSelect(itemIdentifier: item)
    }

    func collectionView(_ collectionView: UICollectionView, willDisplay cell: UICollectionViewCell, forItemAt indexPath: IndexPath) {
        dateRefreshController.setNeedsUpdate()
    }
}
