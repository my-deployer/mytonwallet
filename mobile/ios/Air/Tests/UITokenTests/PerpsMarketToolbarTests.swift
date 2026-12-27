import Testing
import UIKit
import UIComponents
import WalletResources
@testable import UIToken

@Suite(.serialized) @MainActor
struct PerpsMarketToolbarTests {
    private static let regionLimit = "Trading Futures isn't available in your region. You can still withdraw your Futures Balance."

    @Test
    func longAndShortStandInTheToolbarBesideItsSearch() throws {
        _ = WalletResourcesBundle.bundle.load()
        var market = PerpsMarketDisplayData(title: "Bitcoin Futures", token: .ETH, price: 80_000, percentChange24h: 0,
            history: [], description: "", fundingRate: nil, maxLeverage: nil, volume24h: nil, openInterest: nil,
            canTrade: true)
        var directions: [PerpsTradeDirection] = []
        let controller = PerpsMarketVC(data: market, onSelectPeriod: { _ in }, onSelectDirection: { directions.append($0) })
        controller.loadViewIfNeeded()
        var changes = 0
        controller.onSharedBottomToolbarActionsChange = { changes += 1 }

        let actions = controller.sharedBottomToolbarActions
        #expect(controller.sharedBottomToolbarSearchAccessibilityIdentifier == "futures_market_search")
        #expect(actions.map(\.accessibilityIdentifier) == ["futures_market_long", "futures_market_short"])
        #expect(actions.map(\.style) == [.positive, .negative])
        #expect(actions.allSatisfy { $0.isEnabled && $0.image != nil })
        controller.performSharedBottomToolbarAction(id: actions[1].id)
        #expect(directions == [.short])

        // The page's own Long and Short give way to the toolbar's while it shows them
        let pageLong = try #require(findButton("futures_market_long", in: controller.view))
        #expect(!isHidden(pageLong, in: controller.view))
        controller.setSharedBottomToolbarHosted(true)
        #expect(isHidden(pageLong, in: controller.view))
        controller.setSharedBottomToolbarHosted(false)
        #expect(!isHidden(pageLong, in: controller.view))

        market.canTrade = false
        market.regionLimit = Self.regionLimit
        controller.update(data: market)
        #expect(changes == 1)
        let lockedActions = controller.sharedBottomToolbarActions
        #expect(lockedActions.allSatisfy { !$0.isEnabled && $0.accessibilityHint == Self.regionLimit })
        controller.performSharedBottomToolbarAction(id: lockedActions[0].id)
        #expect(directions == [.short])
    }

    private func findButton(_ id: String, in view: UIView) -> WButton? {
        if let button = view as? WButton, button.accessibilityIdentifier == id { return button }
        return view.subviews.lazy.compactMap { findButton(id, in: $0) }.first
    }

    private func isHidden(_ view: UIView, in root: UIView) -> Bool {
        var current: UIView? = view
        while let candidate = current, candidate !== root {
            if candidate.isHidden { return true }
            current = candidate.superview
        }
        return false
    }
}
