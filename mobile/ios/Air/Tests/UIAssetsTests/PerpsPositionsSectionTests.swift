import Dependencies
import Testing
import UIComponents
import UIKit
import WalletContext
import WalletCore
@testable import UIAssets

@Suite @MainActor
struct PerpsPositionsSectionTests {
    private func data(account: String = "a", count: Int = 7) -> PerpsPositionsDisplayData {
        .init(accountID: account, totalValue: .fromDouble(130, .USD), profitLoss: .init("+$30 · 30%"),
              positions: (0..<count).map { .init(id: "position-\($0)", token: .TONCOIN,
                detail: "Long 5x", value: "$130", profitLoss: .init("+$30 (30%)")) })
    }

    @Test func previewHasSharedShowAllAndNoSeparatorAboveIt() {
        let provider = PerpsPositionsSectionDataProvider(id: "test")
        provider.data = data()
        #expect(provider.itemIdentifiers.count == 6)
        let separator = UIListSeparatorConfiguration(listAppearance: .insetGrouped)
        #expect(provider.separatorConfiguration(at: 3, default: separator).bottomSeparatorVisibility == separator.bottomSeparatorVisibility)
        #expect(provider.separatorConfiguration(at: 4, default: separator).bottomSeparatorVisibility == .hidden)
        #expect(provider.separatorConfiguration(at: 5, default: separator).topSeparatorVisibility == .hidden)
        #expect(provider.separatorConfiguration(at: 5, default: separator).bottomSeparatorVisibility == .hidden)
        let collection = UICollectionView(frame: .zero, collectionViewLayout: UICollectionViewFlowLayout())
        provider.prepareForUse()
        let cell = provider.dequeueCell(collection, IndexPath(item: 5, section: 0), itemIdentifier: provider.itemIdentifiers[5])
        #expect(cell is WalletSeeAllCell)
    }

    @Test func emptyPreviewIsHiddenAndAccountSwitchRejectsOldActions() {
        let provider = PerpsPositionsSectionDataProvider(id: "test")
        var actions: [PerpsHomeAction] = []
        provider.onAction = { actions.append($0) }
        provider.data = data()
        let oldRows = provider.itemIdentifiers
        provider.didSelect(itemIdentifier: oldRows[0])
        provider.data = data(account: "b")
        oldRows.forEach { provider.didSelect(itemIdentifier: $0) }
        #expect(actions == [.position("position-0")])
        provider.data = data(count: 0)
        #expect(provider.itemIdentifiers.isEmpty)
        provider.data = data()
        provider.data?.status = .unavailable("Offline")
        provider.didSelect(itemIdentifier: provider.itemIdentifiers[0])
        #expect(actions.last == .refresh)
    }

    @Test(arguments: [1, 4, 5, 6, 7])
    func showAllAppearsOnlyWhenPositionsAreHidden(count: Int) {
        let provider = PerpsPositionsSectionDataProvider(id: "test")
        provider.data = data(count: count)
        let positions = (0..<min(count, 5)).map { "test:position:a:position-\($0)" }
        #expect(provider.itemIdentifiers == positions + (count > 5 ? ["test:all:a"] : []))
    }

    @Test func fullListDoesNotTruncateOrAddShowAllAndScrollDoesNotDelayTouches() {
        let provider = PerpsPositionsSectionDataProvider(id: "test", showsHeader: false, previewLimit: nil)
        provider.data = data()
        #expect(provider.itemIdentifiers.count == 7)
        let collection = PerpsCollectionView()
        #expect(!collection.delaysContentTouches)
        #expect(!collection.showsVerticalScrollIndicator)
    }

    @Test(arguments: [
        ("220.65", "0.4487", "+\(signSpace)$220.65 • 44.87%", PerpsValue.Tone.positive),
        ("-18.23", "-0.0376", "-\(signSpace)$18.23 • 3.76%", .negative),
        ("0", "0", "$0 • 0.0%", .neutral),
        ("123456.78", "12.3456", "+\(signSpace)$123 456.78 • 1234.56%", .positive),
    ])
    func formatPositionProfitLoss(amount: String, ratio: String, expected: String, tone: PerpsValue.Tone) {
        let value = PerpsFormatting.profitLoss(amount, returnOnEquity: ratio, isPositionRow: true)
        #expect(value.text == expected)
        #expect(value.tone == tone)
    }

    @Test func preserveUnknownReturnAndOtherProfitLossPresentations() {
        #expect(PerpsFormatting.profitLoss("1", isPositionRow: true).text == "+\(signSpace)$1")
        #expect(PerpsFormatting.profitLoss(nil, returnOnEquity: "0.3", isPositionRow: true).text == "—")
        #expect(PerpsFormatting.profitLoss("30").text == "+$30")
        #expect(PerpsFormatting.profitLoss("30", returnOnEquity: "0.3").text == "+$30 · 30.0%")
        #expect(PerpsFormatting.profitLoss("-110", returnOnEquity: "-0.367").text.contains(" · 36.7%"))
    }

    @Test(arguments: [("0.12345", "12.35%"), ("-0.12345", "12.35%"), ("0.3", "30.0%"), ("0", "0.0%")])
    func rowAndSummaryPercentagesUseTheSameDecimalPointAndPrecision(ratio: String, expected: String) {
        let row = PerpsFormatting.profitLoss("1", returnOnEquity: ratio, isPositionRow: true)
        let summary = PerpsFormatting.profitLoss("1", returnOnEquity: ratio)
        #expect(row.text.hasSuffix(" • " + expected))
        #expect(summary.text.hasSuffix(" · " + expected))
    }

    @Test func positionsAnimateAfterAnExistingRenderForTheSameWallet() {
        let empty = data(count: 0)
        let populated = data(count: 1)
        #expect(populated.shouldAnimatePositionsChange(from: empty))
        #expect(empty.shouldAnimatePositionsChange(from: populated))
        #expect(!populated.shouldAnimatePositionsChange(from: nil))
        #expect(!populated.shouldAnimatePositionsChange(from: data(account: "another-wallet", count: 0)))
        #expect(!populated.shouldAnimatePositionsChange(from: populated))
        var loading = empty
        loading.status = .loading
        #expect(populated.shouldAnimatePositionsChange(from: loading))
        #expect(!empty.shouldAnimatePositionsChange(from: loading))
        var unavailable = populated
        unavailable.status = .unavailable("Offline")
        #expect(populated.shouldAnimatePositionsChange(from: unavailable))
        #expect(unavailable.shouldAnimatePositionsChange(from: populated))
        var fresh = populated
        fresh.isStale = false
        var cached = populated
        cached.isStale = true
        #expect(!fresh.shouldAnimatePositionsChange(from: cached))
    }

    /// Hidden amounts put a strip over each line of the value, as on the wallet feed, and leave the risk in sight
    @Test func eachLineOfTheValueHidesOnItsOwn() throws {
        try withDependencies { $0.context = .live } operation: {
            let cell = PerpsPositionCell(frame: CGRect(x: 0, y: 0, width: 370, height: PerpsPositionCell.height))
            cell.configure(.init(id: "btc", token: .TONCOIN, detail: "Long 2x", value: "$123.45",
                                 profitLoss: .init("+$1 (1%)"), isAtRisk: true), isStale: false)
            let views = descendants(cell)
            let labels = views.compactMap { $0 as? UILabel }
            let valueLabel = try #require(labels.first { $0.text == "$123.45" })
            let profitLossLabel = try #require(labels.first { $0.text == "+$1 (1%)" })
            let value = try #require(mask(of: valueLabel))
            let profitLoss = try #require(mask(of: profitLossLabel))
            #expect(value !== profitLoss)
            let warning = try #require(views.first { $0.accessibilityIdentifier == "futures_positions_liquidation_warning" })
            #expect(mask(of: warning) == nil)
        }
    }

    private func mask(of view: UIView) -> UIView? { sequence(first: view) { $0.superview }.first { $0 is WSensitiveData<UILabel> } }
    private func descendants(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + descendants($0) } }
}
