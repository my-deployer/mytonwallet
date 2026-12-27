import Testing
import UIKit
import UIComponents
import WalletContext
import WalletCore
@testable import UIAssets

@Suite @MainActor
struct PerpsCollectionBounceTests {
    /// Prices update the list every second or so. One that comes while the finger pulls the list past its top, or while
    /// the list bounces back from there, waits for the list to be back, so the list never snaps back at once.
    @Test func updateWaitsWhileTheListIsPulledPastItsTopAndShowsOnceItIsBack() throws {
        let section = PerpsActivitySectionDataProvider()
        section.activities = [activity("fill-0")]
        let collection = PerpsCollectionView()
        collection.frame = CGRect(x: 0, y: 0, width: 320, height: 400)
        collection.contentInset.top = 100
        collection.update(sections: [section])
        let window = UIWindow(frame: collection.frame)
        let host = UIViewController()
        host.view = collection
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        collection.layoutIfNeeded()
        let top = -collection.adjustedContentInset.top
        // The list shows its rows and a Show All row under them
        #expect(collection.numberOfItems(inSection: 0) == 2)

        var isMovedByHand = true
        collection.isMovedByHand = { _ in isMovedByHand }
        collection.setContentOffset(CGPoint(x: 0, y: top - 80), animated: false)
        section.activities = [activity("fill-1"), activity("fill-0")]
        collection.update(sections: [section])
        collection.layoutIfNeeded()
        #expect(collection.numberOfItems(inSection: 0) == 2)
        #expect(abs(collection.contentOffset.y - (top - 80)) < 0.5)

        collection.setContentOffset(CGPoint(x: 0, y: top - 30), animated: false)
        #expect(collection.numberOfItems(inSection: 0) == 2)

        collection.setContentOffset(CGPoint(x: 0, y: top), animated: false)
        #expect(collection.numberOfItems(inSection: 0) == 3)

        // Without a finger on it, a list that stands past its top as it was put there updates at once
        isMovedByHand = false
        collection.setContentOffset(CGPoint(x: 0, y: top - 80), animated: false)
        section.activities = [activity("fill-2"), activity("fill-1"), activity("fill-0")]
        collection.update(sections: [section])
        #expect(collection.numberOfItems(inSection: 0) == 4)
    }

    /// A new fill that pushes the oldest row out of a full list of the latest actions shows at once, even while the list
    /// is pulled past its top: the list would otherwise be left showing a row its section no longer has
    @Test func updateThatDropsAShownRowShowsAtOnceWhileTheListIsPulled() throws {
        let limit = AppStorageHelper.futuresActivityVisibleItemsLimit.rawValue
        let section = PerpsActivitySectionDataProvider()
        section.activities = (0..<limit).map { activity("fill-\($0)") }
        let collection = PerpsCollectionView()
        collection.frame = CGRect(x: 0, y: 0, width: 320, height: 400)
        collection.contentInset.top = 100
        collection.update(sections: [section])
        let window = UIWindow(frame: collection.frame)
        let host = UIViewController()
        host.view = collection
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        collection.layoutIfNeeded()
        collection.isMovedByHand = { _ in true }
        collection.setContentOffset(CGPoint(x: 0, y: -collection.adjustedContentInset.top - 80), animated: false)

        section.activities = [activity("fill-new")] + (0..<limit).map { activity("fill-\($0)") }
        collection.update(sections: [section])
        #expect(collection.shownItemIdentifiers.first == "fill-new")
        #expect(!collection.shownItemIdentifiers.contains("fill-\(limit - 1)"))
        collection.layoutIfNeeded()
    }

    private func activity(_ id: String) -> PerpsTradeActivity {
        .init(id: id, event: .opened, title: "Opened SOL", badge: "10x Long", date: "Aug 10 · 12:05",
              amount: .init("$125"), detail: lang("Invested"))
    }
}
