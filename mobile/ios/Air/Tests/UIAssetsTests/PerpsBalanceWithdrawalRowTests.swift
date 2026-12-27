import Dependencies
import Testing
import UIKit
import UIComponents
import WalletContext
import WalletCore
import WalletResources
@testable import UIAssets

@Suite(.serialized) @MainActor
struct PerpsBalanceWithdrawalRowTests {
    private let row = PerpsBalanceWithdrawalRowDisplayData(token: PerpsFormatting.hyperliquidUsdc, balance: "$1.50")

    private func home(positions: Int, showsOnboarding: Bool = false, row: PerpsBalanceWithdrawalRowDisplayData?) -> PerpsHomeDisplayData {
        .init(positions: .init(accountID: "wallet", totalValue: .fromDouble(0, .USD), profitLoss: .init("$0"),
                               positions: (0..<positions).map {
                                   .init(id: "\($0)", token: .TONCOIN, detail: "Long 2x", value: "$20", profitLoss: .init("+$1"))
                               }),
              balanceWithdrawal: row, showsOnboarding: showsOnboarding)
    }

    private func layOut(_ data: PerpsHomeDisplayData, onAction: @escaping (PerpsHomeAction) -> Void = { _ in }) throws -> (PerpsHomeVC, UICollectionView) {
        _ = WalletResourcesBundle.bundle.load()
        let controller = PerpsHomeVC(data: data, onAction: onAction)
        controller.loadViewIfNeeded()
        controller.view.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        controller.view.layoutIfNeeded()
        let collection = try #require(controller.view.subviews.first { $0 is UICollectionView } as? UICollectionView)
        return (controller, collection)
    }

    private func balanceCell(in collection: UICollectionView) throws -> (PerpsBalanceWithdrawalCell, IndexPath) {
        for section in 0..<collection.numberOfSections {
            let index = IndexPath(item: 0, section: section)
            if let cell = collection.cellForItem(at: index) as? PerpsBalanceWithdrawalCell { return (cell, index) }
        }
        throw PerpsBalanceRowMissing()
    }

    private struct PerpsBalanceRowMissing: Error {}

    @Test func rowFollowsOpenPositionsInACardOfItsOwn() throws {
        try withDependencies { $0.context = .live } operation: {
            let (controller, collection) = try layOut(home(positions: 2, row: row))
            _ = controller
            let (cell, index) = try balanceCell(in: collection)
            let lastPosition = try #require(collection.layoutAttributesForItem(at: IndexPath(item: 0, section: index.section - 1)))
            let frame = try #require(collection.layoutAttributesForItem(at: index)?.frame)
            #expect(frame.minX == lastPosition.frame.minX && frame.width == lastPosition.frame.width)
            #expect(frame.height == 64)
            #expect(collection.numberOfItems(inSection: index.section) == 1)
            #expect(cell.accessibilityIdentifier == "futures_home_balance")
        }
    }

    @Test(arguments: [false, true])
    func rowIsReachableWithoutPositions(showsOnboarding: Bool) throws {
        try withDependencies { $0.context = .live } operation: {
            let (controller, collection) = try layOut(home(positions: 0, showsOnboarding: showsOnboarding, row: row))
            _ = controller
            let (_, index) = try balanceCell(in: collection)
            #expect(index.section == (showsOnboarding ? 1 : 0))
            if !showsOnboarding {
                let frame = try #require(collection.layoutAttributesForItem(at: index)?.frame)
                #expect(frame.minY == 0)
            }
        }
    }

    @Test func noOfferMeansNoRow() throws {
        try withDependencies { $0.context = .live } operation: {
            let (controller, collection) = try layOut(home(positions: 2, row: nil))
            _ = controller
            #expect(throws: PerpsBalanceRowMissing.self) { try balanceCell(in: collection) }
        }
    }

    @Test func tappingRequestsTheWithdrawalUnlessOneIsBeingPrepared() throws {
        try withDependencies { $0.context = .live } operation: {
            var actions: [PerpsHomeAction] = []
            let (controller, collection) = try layOut(home(positions: 1, row: row)) { actions.append($0) }
            var (_, index) = try balanceCell(in: collection)
            let delegate = try #require(collection.delegate)
            #expect(delegate.collectionView?(collection, shouldSelectItemAt: index) == true)
            delegate.collectionView?(collection, didSelectItemAt: index)
            #expect(actions == [.withdrawBalance])

            var preparing = row
            preparing.isPreparing = true
            controller.update(data: home(positions: 1, row: preparing))
            controller.view.layoutIfNeeded()
            (_, index) = try balanceCell(in: collection)
            #expect(delegate.collectionView?(collection, shouldSelectItemAt: index) == false)
            delegate.collectionView?(collection, didSelectItemAt: index)
            #expect(actions == [.withdrawBalance])
        }
    }

    @Test func anAccountThatCannotWithdrawSeesTheRowAndCannotTapIt() throws {
        try withDependencies { $0.context = .live } operation: {
            var viewOnly = row
            viewOnly.canWithdraw = false
            var actions: [PerpsHomeAction] = []
            let (controller, collection) = try layOut(home(positions: 1, row: viewOnly)) { actions.append($0) }
            _ = controller
            let (cell, index) = try balanceCell(in: collection)
            let delegate = try #require(collection.delegate)
            #expect(delegate.collectionView?(collection, shouldSelectItemAt: index) == false)
            delegate.collectionView?(collection, didSelectItemAt: index)
            #expect(actions.isEmpty)
            let withdraw = try #require(descendants(cell).compactMap { $0 as? UILabel }.first { $0.accessibilityIdentifier == "futures_home_balance_withdraw" })
            #expect(withdraw.accessibilityTraits.contains(.notEnabled))
            #expect(withdraw.superview?.alpha == 0.5)
        }
    }

    /// The notice replaces the balance summary, the positions and the balance row.
    @Test func anAccountNoticeReplacesTheAccountsOwnSections() throws {
        try withDependencies { $0.context = .live } operation: {
            var data = home(positions: 2, row: row)
            data.accountNotice = "Futures require a multichain wallet."
            let (controller, collection) = try layOut(data)
            _ = controller
            let cells = collection.visibleCells
            #expect(cells.contains { $0.accessibilityIdentifier == "futures_home_account_notice" })
            #expect(!cells.contains { $0 is PerpsPositionsSummaryCell })
            #expect(!cells.contains { $0 is PerpsPositionCell })
            #expect(!cells.contains { $0 is PerpsBalanceWithdrawalCell })
        }
    }

    private func cell(_ data: PerpsBalanceWithdrawalRowDisplayData) -> (PerpsBalanceWithdrawalCell, (String) throws -> UILabel) {
        let cell = PerpsBalanceWithdrawalCell(frame: CGRect(x: 0, y: 0, width: 370, height: 64))
        cell.configure(data)
        cell.layoutIfNeeded()
        let labels = descendants(cell).compactMap { $0 as? UILabel }
        return (cell, { identifier in try #require(labels.first { $0.accessibilityIdentifier == identifier }) })
    }

    /// Hidden amounts hide the balance and keep the row's label and action readable.
    @Test func onlyTheAmountIsSensitive() throws {
        let (_, label) = cell(row)
        func isMasked(_ identifier: String) throws -> Bool {
            var view: UIView? = try label(identifier)
            while let current = view {
                if current is WSensitiveData<TradeShineView> { return true }
                view = current.superview
            }
            return false
        }
        #expect(try isMasked("futures_home_balance_amount"))
        #expect(try !isMasked("futures_home_balance_detail"))
        #expect(try !isMasked("futures_home_balance_withdraw"))
    }

    /// Figma `20318:80753`
    @Test func theAmountLeadsAndTheActionIsACapsule() throws {
        let (cell, label) = withMessageLanguage("en") { self.cell(row) }
        let content = cell.contentView
        let amount = try label("futures_home_balance_amount")
        let detail = try label("futures_home_balance_detail")
        #expect(amount.text == "$1.50")
        #expect(detail.text == "Futures Balance · USDC")
        let amountFrame = amount.convert(amount.bounds, to: content)
        let detailFrame = detail.convert(detail.bounds, to: content)
        #expect(abs(amountFrame.minX - 62) < 0.01)
        #expect(abs(detailFrame.minX - 62) < 0.01)
        #expect(amountFrame.minY == 10)
        #expect(abs(detailFrame.midY - 43) < 0.5)
        #expect(detailFrame.width >= detail.intrinsicContentSize.width - 0.5)

        let pill = try #require(try label("futures_home_balance_withdraw").superview)
        let frame = pill.convert(pill.bounds, to: content)
        #expect(frame.height == 30)
        #expect(abs(frame.maxX - (content.bounds.width - 16)) < 0.01)
        #expect(frame.midY == content.bounds.midY)
        #expect(pill.layer.cornerRadius == frame.height / 2)
    }

    @Test func balanceHelpExplainsFreeUSDCWithoutStartingATransfer() throws {
        try withDependencies { $0.context = .live } operation: {
            var balance = row
            balance.canDeposit = true
            var actions: [PerpsHomeAction] = []
            let (controller, collection) = try layOut(home(positions: 0, row: balance)) { actions.append($0) }
            let window = UIWindow(frame: controller.view.bounds)
            window.rootViewController = controller
            window.isHidden = false
            defer { window.isHidden = true }
            window.layoutIfNeeded()
            let (cell, _) = try balanceCell(in: collection)
            let views = descendants(cell)
            let hint = try #require(views.first { $0.accessibilityIdentifier == "futures_home_balance_info" } as? UIButton)
            let caption = try #require(views.first { $0.accessibilityIdentifier == "futures_home_balance_detail" } as? UILabel)
            #expect(caption.bounds.width >= caption.intrinsicContentSize.width * caption.minimumScaleFactor)
            let center = hint.convert(CGPoint(x: hint.bounds.midX, y: hint.bounds.midY), to: cell)
            #expect(cell.hitTest(center, with: nil) === hint)
            hint.sendActions(for: .touchUpInside)

            let alert = try #require(controller.presentedViewController as? WAlertController)
            let contents = descendants(alert.view)
            #expect(contents.contains { ($0 as? UILabel)?.text == lang("Futures Balance") })
            #expect(contents.contains { ($0 as? UITextView)?.text == lang("PerpsBalanceHint") })
            #expect(contents.contains { $0.accessibilityLabel == lang("OK") && $0.accessibilityTraits.contains(.button) })
            #expect(actions.isEmpty)
        }
    }

    @Test func preparingKeepsTheCapsuleAndReplacesItsTitle() throws {
        let (ready, readyLabel) = cell(row)
        var preparing = row
        preparing.isPreparing = true
        let (busy, busyLabel) = cell(preparing)
        let withdraw = try busyLabel("futures_home_balance_withdraw")
        let spinner = try #require(descendants(busy).compactMap { $0 as? UIActivityIndicatorView }.first)
        #expect(withdraw.isHidden)
        #expect(spinner.isAnimating)
        #expect(try #require(withdraw.superview).bounds.width == (try #require(try readyLabel("futures_home_balance_withdraw").superview)).bounds.width)
        #expect(descendants(ready).compactMap { $0 as? UIActivityIndicatorView }.first?.isAnimating == false)
    }

    private func descendants(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + descendants($0) } }
}
