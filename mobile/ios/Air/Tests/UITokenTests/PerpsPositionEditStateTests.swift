import Foundation
import Testing
import UIComponents
import WalletCore
@testable import UIToken

@Suite @MainActor
struct PerpsPositionEditStateTests {
    private func fixture(change: PerpsOrderDisplayData.EditingPosition.Change? = nil,
                         id: String = "position-1") -> PerpsOrderDisplayData {
        var data = PerpsOrderDisplayData(token: .TONCOIN, direction: .long, paymentToken: .TON_USDT,
                                        input: .init(amount: change == nil ? "100.2" : "125.2", leverage: 10), maxLeverage: 10)
        data.editingPosition = .init(id: id, currentInput: .init(text: "100.2"), currentCollateral: "100.213", currentAmount: "$100.2",
                                     currentLeverage: 10, change: change, liquidationPrice: "$4.50")
        data.status = change == nil ? .idle : .ready
        data.positionSize = "$1 252"
        data.paymentAmount = "25"
        data.networkFee = "$0.01"
        return data
    }

    @Test(arguments: [PerpsOrderDisplayData.EditingPosition.Change.increase, .reduce])
    func `review uses adapter classification and includes position identity`(_ change: PerpsOrderDisplayData.EditingPosition.Change) {
        var requests: [PerpsOrderRequest] = []
        let state = PerpsOrderState(data: fixture(change: change)) { requests.append($0) }
        // Both cases deliberately use the same text: the UI cannot infer the operation from a number.
        #expect(state.data.editingPosition?.change == change)
        #expect(state.canReview)
        state.request(.review)
        state.request(.review)
        #expect(requests.count == 1)
        #expect(requests.first?.positionID == "position-1")
        #expect(requests.first?.input.amount.text == "125.2")
        #expect(!state.canReview)
    }

    @Test func `both tabs share the amount and the source of funds and never reuse the quote of the other`() throws {
        var requests: [PerpsOrderRequest] = []
        var data = fixture(change: .increase)
        data.allowsMargin = true
        let state = PerpsOrderState(data: data) { requests.append($0) }
        state.request(.review)
        let resize = try #require(requests.last)
        state.switchEditMode(toMargin: true)
        #expect(state.data.input.amount.text == "125.2")
        #expect(!state.canReview)
        state.request(.resetAmount)
        // The field shows cents, and the order keeps the exact margin
        #expect(state.data.input.amount.text == "100.213")
        #expect(state.data.input.intent == .current)
        #expect(state.data.fieldAmount.text == "100.21")
        // Without a mark price nothing converts the margin to coins
        #expect(!state.canToggleUnit)
        // The default source becomes known while the margin draft is active, and pays on both tabs
        let ton = ApiPerpsDepositAsset(tokenId: "ton:native", symbol: "TON", name: "Toncoin", decimals: 9, blockchain: "ton")
        state.setDepositCatalogue([ton])
        #expect(state.canSelectFunding)
        state.preselectFunding(tokenId: PerpsSDKAdapter.hyperliquidUsdc.tokenId)
        #expect(state.data.input.funding == .balance && state.data.input.deposit == nil)
        state.preselectFunding(tokenId: ApiToken.TONCOIN.tokenId)
        #expect(requests.last?.input.deposit == ton && requests.last?.input.isMargin == true)
        state.editAmount(.init(text: "105"))
        state.selectDeposit(ton)
        // A default never replaces what the user picked
        state.preselectFunding(tokenId: PerpsSDKAdapter.usdc.tokenId)
        #expect(state.data.input.deposit == ton)
        let addition = PerpsSDKAdapter.draft(assetId: "eth", side: .long, input: state.data.input,
                                             isEditing: true, currentCollateral: "100.213")
        #expect(addition.funding == nil && addition.depositFrom?.tokenId == ton.tokenId)
        state.editAmount(.init(text: "99"))
        #expect(!state.canSelectFunding)
        let edit = try #require(requests.last)
        let draft = PerpsSDKAdapter.draft(assetId: "eth", side: .long, input: edit.input, isEditing: true, currentCollateral: "100.213")
        #expect(draft.amount == "99")
        #expect(draft.marginTarget == true && draft.marginTopUp == true)
        #expect(draft.funding == .balance && draft.depositFrom == nil)
        #expect(draft.leverage == 10 && draft.close == false)
        state.switchEditMode(toMargin: false)
        #expect(state.data.input.amount.text == "99")
        #expect(requests.last?.input.deposit == ton)
        #expect(state.data.paymentToken.tokenId == ApiToken.TONCOIN.tokenId)
        #expect(!state.update(data: data, for: resize))
        state.switchEditMode(toMargin: true)
        #expect(state.data.input.amount.text == "99")
        #expect(!state.update(data: data, for: edit))
        #expect(!state.canReview)
    }

    @Test func `a retried margin change pays from the Futures balance whatever is worth the most`() {
        var data = fixture()
        data.allowsMargin = true
        let state = PerpsOrderState(data: data) { _ in }
        state.switchEditMode(toMargin: true, target: "110")
        state.preselectFunding(tokenId: PerpsSDKAdapter.usdc.tokenId)
        #expect(state.data.input.funding == .balance)
        #expect(state.data.input.amount.text == "110")
    }

    @Test func `both tabs convert the amount to coins at the mark price without changing the order`() throws {
        var requests: [PerpsOrderRequest] = []
        var data = fixture()
        data.allowsMargin = true
        data.markPrice = 4
        data.input = .init(amount: "100.21", leverage: 10, intent: .current)
        data.editingPosition?.currentInput = .init(text: "100.21")
        let state = PerpsOrderState(data: data) { requests.append($0) }
        // $100.213 is 25.05325 TON at $4, whatever the leverage, in the three digits that tell a cent
        let coins = PerpsFormatting.positionQuantity("25.053", symbol: data.token.symbol, priceUsd: 4)
        #expect(state.data.conversion == coins)
        state.switchEditMode(toMargin: true)
        #expect(state.data.conversion == coins)
        #expect(state.data.fieldAmount.text == "100.21")
        let count = requests.count
        #expect(state.canToggleUnit)
        state.toggleUnit()
        #expect(state.data.fieldAmount.text == "25.053")
        #expect(state.data.fieldDecimals == 3)
        #expect(state.data.input.amount.text == "100.213")
        #expect(requests.count == count)

        state.editAmount(.init(text: "30"))
        #expect(try #require(requests.last).input.amount.text == "120")
        state.switchEditMode(toMargin: false)
        #expect(state.data.fieldAmount.text == "30")
        #expect(state.data.input.amount.text == "120")
        state.switchEditMode(toMargin: true)
        // The coins shown for the current margin take the exact margin back
        state.editAmount(.init(text: "25.053"))
        #expect(state.data.input.amount.text == "100.213")
        #expect(state.data.input.intent == .current)
        state.toggleUnit()
        #expect(state.data.fieldAmount.text == "100.21")
    }

    @Test func `the current amount reads from the exact collateral on both tabs`() {
        var data = fixture()
        data.allowsMargin = true
        data.markPrice = 4
        let state = PerpsOrderState(data: data) { _ in }
        state.toggleUnit()
        // The order of the Position tab holds $100.2, and that of Margin all of $100.213
        for toMargin in [false, true] {
            state.switchEditMode(toMargin: toMargin)
            #expect(state.data.currencyText == "$100.21")
            #expect(state.data.fieldAmount.text == "25.053")
        }
        state.toggleUnit()
        #expect(state.data.fieldAmount.text == "100.21")
    }

    @Test func `a smaller amount has no source to pick at any moment`() throws {
        var requests: [PerpsOrderRequest] = []
        var data = fixture()
        data.allowsMargin = true
        data.hyperliquidBalance = "5"
        let state = PerpsOrderState(data: data) { requests.append($0) }
        for toMargin in [false, true] {
            state.switchEditMode(toMargin: toMargin)
            state.editAmount(.init(text: "80"))
            #expect(!state.canSelectFunding)
            var quoted = state.data
            quoted.status = .ready
            quoted.editingPosition?.change = .reduce
            #expect(state.update(data: quoted, for: try #require(requests.last)))
            #expect(!state.canSelectFunding)
            state.editAmount(.init(text: "70"))
            #expect(!state.canSelectFunding)
            state.editAmount(.init(text: "120"))
            #expect(state.canSelectFunding)
        }
    }

    @Test func `only a larger amount asks what else could pay for it and never while its review loads`() throws {
        var requests: [PerpsOrderRequest] = []
        var data = fixture()
        data.hyperliquidBalance = "5"
        let state = PerpsOrderState(data: data) { requests.append($0) }
        #expect(state.increase == nil)
        state.editAmount(.init(text: "90"))
        #expect(state.increase == nil)

        state.editAmount(.init(text: "125.2"))
        let increase = try #require(state.increase)
        // What it adds to the exact $100.213
        #expect(increase.dollars == 24.987)
        #expect(increase.sourceTokenId == PerpsSDKAdapter.usdc.tokenId)
        state.selectFunding(.balance)
        #expect(state.increase?.sourceTokenId == PerpsSDKAdapter.hyperliquidUsdc.tokenId)

        var quoted = fixture(change: .increase)
        quoted.input = state.data.input
        #expect(state.update(data: quoted, for: requests.last))
        state.request(.review)
        #expect(requests.last?.action == .review)
        #expect(state.increase == nil)
    }

    @Test func `a target with a part of a cent reads the same on both tabs`() {
        var data = fixture()
        data.allowsMargin = true
        data.markPrice = 4
        let state = PerpsOrderState(data: data) { _ in }
        state.switchEditMode(toMargin: true, target: "110.213")
        let coins = state.data.conversion
        #expect(state.data.fieldAmount.text == "110.21")
        state.switchEditMode(toMargin: false)
        #expect(state.data.fieldAmount.text == "110.21")
        #expect(state.data.conversion == coins)
        #expect(state.data.input.amount.text == "110.213")
    }

    @Test func `the coins of an unchanged margin follow the streamed price and those typed for another amount stay`() {
        var requests: [PerpsOrderRequest] = []
        var data = fixture()
        data.allowsMargin = true
        data.markPrice = 4
        data.input = .init(amount: "100.21", leverage: 10, intent: .current)
        data.editingPosition?.currentInput = .init(text: "100.21")
        let state = PerpsOrderState(data: data) { requests.append($0) }
        state.switchEditMode(toMargin: true)
        state.toggleUnit()
        #expect(state.data.fieldAmount.text == "25.053")
        let count = requests.count
        // $100.213 at $5
        state.showPrice("$5", markPrice: 5)
        #expect(state.data.fieldAmount.text == "20.042")
        // The coins typed for the current margin follow the price as well
        state.editAmount(.init(text: "20.042"))
        state.showPrice("$4", markPrice: 4)
        #expect(state.data.fieldAmount.text == "25.053")
        #expect(state.data.input.amount.text == "100.213")
        #expect(requests.count == count)

        state.editAmount(.init(text: "30"))
        state.showPrice("$5", markPrice: 5)
        #expect(state.data.fieldAmount.text == "30")
        #expect(state.data.input.amount.text == "120")
    }

    @Test func `coins that another price brings back to the current margin ask for no change`() throws {
        var requests: [PerpsOrderRequest] = []
        var data = fixture()
        data.allowsMargin = true
        data.markPrice = Decimal(string: "4.01")
        data.input = .init(amount: "100", leverage: 10, intent: .current)
        data.editingPosition?.currentInput = .init(text: "100")
        data.editingPosition?.currentCollateral = "100"
        let state = PerpsOrderState(data: data) { requests.append($0) }
        state.switchEditMode(toMargin: true)
        state.toggleUnit()
        state.editAmount(.init(text: "25"))
        #expect(state.data.input.amount.text == "100.25")
        #expect(state.data.input.intent == .amount)

        var quoted = state.data
        quoted.markPrice = 4
        quoted.status = .ready
        #expect(state.update(data: quoted, for: try #require(requests.last)))
        #expect(state.data.fieldAmount.text == "25")
        let next = try #require(requests.last)
        #expect(next.input.amount.text == "100")
        #expect(next.input.intent == .current)
        #expect(!state.hasPositionChanges)
    }

    @Test func `a percentage changes the amount the field shows at the precision of its unit`() throws {
        var requests: [PerpsOrderRequest] = []
        var data = fixture()
        data.markPrice = 4
        let state = PerpsOrderState(data: data) { requests.append($0) }
        state.toggleUnit()
        state.editAmount(.init(text: "25.011"))
        #expect(state.data.input.amount.text == "100.04")
        state.request(.fraction(5))
        // 25.011 and 5% is 26.26155 coins, not the 26.26 that $105.04 makes at $4
        #expect(state.data.fieldAmount.text == "26.262")
        #expect(try #require(requests.last).input.amount.text == "105.04")
    }

    @Test(arguments: [true, false])
    func `coins typed at an earlier price never come back after a toggle`(isStreamed: Bool) throws {
        var requests: [PerpsOrderRequest] = []
        var data = fixture()
        data.markPrice = 4
        data.input = .init(amount: "10", leverage: 10, intent: .current)
        data.editingPosition?.currentInput = .init(text: "10")
        data.editingPosition?.currentCollateral = "10"
        let state = PerpsOrderState(data: data) { requests.append($0) }
        state.toggleUnit()
        state.editAmount(.init(text: "2.5"))
        #expect(state.data.input.intent == .current)
        state.toggleUnit()
        if isStreamed {
            state.showPrice("$5", markPrice: 5)
        } else {
            var moved = state.data
            moved.markPrice = 5
            #expect(state.update(data: moved, for: requests.last))
        }
        state.toggleUnit()
        // $10 at $5
        #expect(state.data.fieldAmount.text == "2")
        #expect(state.data.input.amount.text == "10")
    }

    @Test func `switching the tabs with the amount unchanged leaves the form as it is`() {
        var data = fixture()
        data.allowsMargin = true
        let state = PerpsOrderState(data: data) { _ in }
        for toMargin in [true, false] {
            state.switchEditMode(toMargin: toMargin)
            #expect(state.data.editingPosition?.liquidationPrice == "$4.50")
            #expect(state.data.positionSize == "$1 252")
            #expect(!state.showsLoading)
        }
        // Another amount is quoted anew by each tab
        state.editAmount(.init(text: "125.2"))
        #expect(state.showsLoading)
        state.switchEditMode(toMargin: true)
        #expect(state.showsLoading)
        #expect(state.data.editingPosition?.liquidationPrice == nil)
    }

    @Test func `returning to the current amount takes the sum of the last quote away at once`() {
        let state = PerpsOrderState(data: fixture(change: .increase)) { _ in }
        #expect(state.data.paymentAmount == "25")
        state.request(.resetAmount)
        #expect(state.data.paymentAmount == nil)
    }

    @Test func `a rejected amount offers no retry and reads the same on both tabs`() throws {
        var requests: [PerpsOrderRequest] = []
        var data = fixture()
        data.allowsMargin = true
        data.hyperliquidBalance = "5"
        let state = PerpsOrderState(data: data) { requests.append($0) }
        state.editAmount(.init(text: "1"))
        for toMargin in [true, false] {
            state.switchEditMode(toMargin: toMargin)
            var rejected = state.data
            rejected.status = .unavailable("Minimum")
            rejected.isAmountRejected = true
            #expect(state.update(data: rejected, for: try #require(requests.last)))
            #expect(!state.canRetryFunding)
            #expect(!state.canSelectFunding)
        }
    }

    @Test func `unchanged and unquoted amounts cannot be reviewed`() {
        var data = fixture()
        data.status = .ready
        let state = PerpsOrderState(data: data) { _ in Issue.record("Unexpected request") }
        #expect(!state.canReview)
        #expect(!state.hasPositionChanges)
        state.request(.review)
        state.request(.resetAmount)
        data.input.amount = .init(text: "150")
        #expect(state.update(data: data))
        #expect(state.hasPositionChanges)
        #expect(!state.canReview)
        state.request(.review)
    }

    @Test func `loading funding for the current position leaves Review idle`() {
        var data = fixture()
        data.input.intent = .current
        data.status = .loading
        let state = PerpsOrderState(data: data) { _ in }
        #expect(!state.isLoadingQuote)
        state.request(.refreshFunding)
        #expect(!state.isLoadingQuote)
        #expect(!state.canReview)
        #expect(state.data.canUseFractions)
    }

    @Test func `reset supersedes an edited quote and restores the supplied baseline`() throws {
        var requests: [PerpsOrderRequest] = []
        let state = PerpsOrderState(data: fixture(change: .increase)) { requests.append($0) }
        state.editAmount(.init(text: "75.2"))
        let edit = try #require(requests.last)
        #expect(state.data.editingPosition?.change == nil)
        #expect(state.data.editingPosition?.liquidationPrice == nil)
        #expect(state.data.networkFee == nil)
        #expect(state.data.paymentAmount == "25")
        #expect(state.data.editingPosition?.currentInput.text == "100.2")
        state.request(.resetAmount)
        let reset = try #require(requests.last)
        #expect(reset.action == .resetAmount)
        #expect(reset.input.amount.text == "100.2")
        #expect(reset.input.intent == .current)
        #expect(state.isLoadingQuote)
        #expect(state.data.input.amount.text == "100.2")
        #expect(!state.update(data: fixture(change: .reduce), for: edit))
        #expect(state.update(data: fixture(), for: reset))
        #expect(!state.isLoadingQuote)
        #expect(state.data.input.amount.text == "100.2")
        #expect(!state.hasPositionChanges)
        #expect(!state.canReview)
    }

    @Test func `a matching request cannot change the position or switch to an opening order`() throws {
        var request: PerpsOrderRequest?
        let state = PerpsOrderState(data: fixture()) { request = $0 }
        state.editAmount(.init(text: "125.2"))
        let edit = try #require(request)
        #expect(!state.update(data: fixture(change: .increase, id: "position-2"), for: edit))
        var opening = fixture(change: .increase)
        opening.editingPosition = nil
        #expect(!state.update(data: opening, for: edit))
        #expect(state.update(data: fixture(change: .increase), for: edit))
        let openState = PerpsOrderState(data: opening) { _ in }
        #expect(!openState.update(data: fixture()))
    }

    @Test func `signed adjustments compound on the entered amount at the current leverage`() {
        var data = fixture()
        data.input.amount = .init(text: "37.41")
        var requests: [PerpsOrderRequest] = []
        let state = PerpsOrderState(data: data) { requests.append($0) }
        state.request(.leverageChanged)
        state.request(.fraction(100))
        #expect(requests.isEmpty)
        for value in [25, 25, -5, -25] { state.request(.fraction(value)) }
        #expect(requests.allSatisfy { $0.input.intent == .amount })
        #expect(requests.map(\.input.amount.text) == ["46.76", "58.45", "55.53", "41.65"])
        #expect(requests.allSatisfy { $0.input.leverage == 10 && $0.positionID == "position-1" })
    }

    @Test func `a funding notice after an increase does not block a reduction request`() throws {
        var data = fixture(change: .increase)
        data.fundingRequirement = .init(title: "Not enough USDC", message: "Buy USDC on Arbitrum.",
            buttonTitle: "Not Enough USDC", actionTitle: "Buy USDC", action: .buyUsdc)
        var requests: [PerpsOrderRequest] = []
        let state = PerpsOrderState(data: data) { requests.append($0) }
        state.request(.review)
        #expect(requests.isEmpty)
        state.request(.fraction(-25))
        let reduction = try #require(requests.last)
        #expect(reduction.input.amount.text == "93.9")
        #expect(reduction.input.fraction == nil)
        #expect(reduction.positionID == "position-1")
        #expect(!state.canReview)
        var response = fixture(change: .reduce)
        response.input = reduction.input
        #expect(state.update(data: response, for: reduction))
        #expect(state.data.fundingRequirement == nil)
        #expect(state.canReview)
    }

}
