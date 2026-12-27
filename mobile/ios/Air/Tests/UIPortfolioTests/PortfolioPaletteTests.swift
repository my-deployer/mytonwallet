import Testing
import WalletCore
@testable import UIPortfolio

@Suite("Portfolio Palette")
struct PortfolioPaletteTests {
    @Test
    func `bitcoin is drawn in bitcoin orange in By Chain`() {
        #expect(PortfolioPalette.barrelChainColor(for: .bitcoin) == "#F7931A")
    }

    @Test
    func `every chain has a By Chain colour of its own`() {
        let chainsByColor = Dictionary(grouping: ApiChain.allCases) { PortfolioPalette.barrelChainColor(for: $0) }
        let sharedColors = chainsByColor
            .filter { $0.value.count > 1 }
            .mapValues { $0.map(\.rawValue) }

        #expect(sharedColors.isEmpty)
    }
}
