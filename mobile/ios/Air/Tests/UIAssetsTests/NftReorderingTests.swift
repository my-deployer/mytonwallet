import Dependencies
import UIKit
import XCTest
@testable import UIAssets
@testable import WalletCore

@MainActor
final class NftReorderingTests: XCTestCase {
    private let account = MAccount(id: UUID().uuidString + "-mainnet", title: nil, type: .view,
                                   byChain: [.ton: .init(address: "reorder")])

    func testDropWhileCollectiblesAreLoadingIsDeclined() throws {
        let controller = NftsVC(accountSource: .constant(account), manager: nil, layoutMode: .compact, filter: .none)
        controller.loadViewIfNeeded()
        let collection = try XCTUnwrap(controller.scrollingView as? UICollectionView)
        let delegate = try XCTUnwrap(collection.dropDelegate)
        XCTAssertEqual(collection.numberOfItems(inSection: 0), 3)

        let drop = Drop(from: 0, to: 1)
        delegate.collectionView(collection, performDropWith: drop)

        XCTAssertNil(drop.landingPath)
        XCTAssertEqual(collection.numberOfItems(inSection: 0), 3)
    }

    func testStaleDropAfterSnapshotShrinksDoesNotPreventAValidReorder() async throws {
        try await withDependencies {
            $0[DomainsStore.self] = DomainsStore.liveValue
        } operation: {
            let controller = NftsVC(accountSource: .constant(account), manager: nil, layoutMode: .compact, filter: .none)
            controller.loadViewIfNeeded()
            let collection = try XCTUnwrap(controller.scrollingView as? UICollectionView)
            let delegate = try XCTUnwrap(collection.dropDelegate)
            XCTAssertEqual(collection.numberOfItems(inSection: 0), 3)
            let stale = Drop(from: 0, to: 2)

            let nfts = ["first", "second"].map { ApiNft(chain: .ton, address: $0, isOnSale: false) }
            NftStore.walletCore(event: .updateNfts(.init(accountId: account.id, nfts: nfts, chain: .ton)))
            defer { NftStore.walletCore(event: .accountDeleted(accountId: account.id)) }
            for _ in 0..<100 where collection.numberOfItems(inSection: 0) != 2 {
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertEqual(collection.numberOfItems(inSection: 0), 2)
            delegate.collectionView(collection, performDropWith: stale)
            XCTAssertNil(stale.landingPath)
            XCTAssertEqual(NftStore.getAccountShownNfts(accountId: account.id).map { Array($0.keys) }, ["first", "second"])

            let valid = Drop(from: 0, to: 1)
            delegate.collectionView(collection, performDropWith: valid)
            XCTAssertEqual(valid.landingPath, IndexPath(item: 1, section: 0))
            XCTAssertEqual(NftStore.getAccountShownNfts(accountId: account.id).map { Array($0.keys) }, ["second", "first"])
        }
    }

    private final class Drop: NSObject, UICollectionViewDropCoordinator, UICollectionViewDropItem, UIDragAnimating {
        let sourceIndexPath: IndexPath?
        let destinationIndexPath: IndexPath?
        var landingPath: IndexPath?

        init(from source: Int, to destination: Int) {
            sourceIndexPath = IndexPath(item: source, section: 0)
            destinationIndexPath = IndexPath(item: destination, section: 0)
        }

        let dragItem = UIDragItem(itemProvider: NSItemProvider())
        let previewSize = CGSize.zero
        var items: [UICollectionViewDropItem] { [self] }
        let proposal = UICollectionViewDropProposal(operation: .move, intent: .insertAtDestinationIndexPath)
        var session: UIDropSession { fatalError() }

        func drop(_ dragItem: UIDragItem, toItemAt indexPath: IndexPath) -> UIDragAnimating {
            landingPath = indexPath
            return self
        }

        func drop(_ dragItem: UIDragItem, to placeholder: UICollectionViewDropPlaceholder) -> UICollectionViewDropPlaceholderContext { fatalError() }
        func drop(_ dragItem: UIDragItem, intoItemAt indexPath: IndexPath, rect: CGRect) -> UIDragAnimating { fatalError() }
        func drop(_ dragItem: UIDragItem, to target: UIDragPreviewTarget) -> UIDragAnimating { fatalError() }
        func addAnimations(_ animations: @escaping () -> Void) { animations() }
        func addCompletion(_ completion: @escaping (UIViewAnimatingPosition) -> Void) { completion(.end) }
    }
}
