import Testing
import WalletContext
import WalletCore
import WalletCoreTypes
@testable import UIHome

@MainActor
struct YearRecapStakingIncomeTests {
    @Test(arguments: [
        (0.01, "0.01"), (0.0149, "0.01"), (0.0155, "0.02"), (0.996, "1"), (12.435, "12.44"),
        (50.496, "50"), (640.5, "641"),
    ]) func incomeIsRoundedToHundredths(profit: Double, text: String) {
        let income = YearRecapStories.stakingIncome(profit, in: .TONCOIN)

        #expect(income.format(profit) == text)
        #expect(income.spoken.hasPrefix(text + " "))
    }

    @Test(arguments: [0.000000001, 0.0099]) func incomeBelowHundredthIsNeverZero(profit: Double) {
        let income = YearRecapStories.stakingIncome(profit, in: .TONCOIN)

        #expect([0, profit / 2, profit].map(income.format) == ["< 0.01", "< 0.01", "< 0.01"])
        #expect(income.spoken.hasPrefix("< 0.01 "))
    }

    @Test func endlessIncomeHasNoPage() {
        let recap = ApiYearRecap(year: 2026, swapCount: 1, topSwapTokenIds: [], sentCount: 0, receivedCount: 0,
                                 stakingProfit: MDouble(.infinity), peakBalance: nil, balanceHistory: [])
        let pages = YearRecapStories.pages(recap, baseCurrency: .USD, tokens: [:], areAmountsHidden: false).map(\.id)

        #expect(pages.contains("swaps"))
        #expect(!pages.contains("staking"))
    }
}
