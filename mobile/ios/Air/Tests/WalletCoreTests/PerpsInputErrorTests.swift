import Foundation
import Testing
import WalletContext
import WalletCore

struct PerpsInputErrorTests {
    @Test(arguments: [
        ("10.2", false, "$10.2"), ("10.199", false, "$10.2"),
        ("100.3", true, "$100.31"), ("100.300001", true, "$100.31"), ("1565.485424", false, "$1 565.49"), ("0", false, "$0"),
    ])
    func roundMinimumUpToAnEnterableAmount(minimum: String, isExclusive: Bool, expected: String) {
        let error = makeError("PerpsAmountTooSmall", details:
            #"{"minimumAmount":"\#(minimum)","isMinimumExclusive":\#(isExclusive)}"#)
        #expect(PerpsFormatting.error(error) == L10n.perpsMinimumValue(amount: expected))
        #expect(PerpsFormatting.error(error).contains(expected))
    }

    @Test func showOpeningBudgetAndTokenEquivalent() {
        let error = makeError("PerpsAmountTooSmall", details: #"{"minimumAmount":"11.189"}"#)
        // $11.19 is 5.595 TON at $2
        let payment = PerpsFormatting.Payment(symbol: "TON", priceUsd: 2)
        #expect(PerpsFormatting.error(error, payment: payment) == L10n.perpsMinimumValue(amount: "$11.19 (5.595 TON)"))
        // USDC is the field's own dollars
        let usdc = PerpsFormatting.Payment(symbol: "USDC", priceUsd: 1)
        #expect(PerpsFormatting.error(error, payment: usdc) == L10n.perpsMinimumValue(amount: "$11.19"))
    }

    @Test func distinguishReductionFromTotalAndPreserveSmallFees() {
        let reduction = makeError("PerpsAmountTooSmall", details: #"{"minimumReduction":"0.2"}"#)
        #expect(PerpsFormatting.error(reduction) == L10n.perpsMinimumReduction(amount: "0.2"))
        let balance = makeError("PerpsInsufficientBalance", details: #"{"requiredBalance":"3.019","availableBalance":"0"}"#)
        #expect(PerpsFormatting.error(balance) == L10n.perpsRequiredBalance(required_: "3.019", available: "0"))
        let unknownFee = makeError("PerpsInsufficientBalance", details: #"{"availableBalance":"2"}"#)
        #expect(PerpsFormatting.error(unknownFee) == L10n.perpsAvailableBalance(available: "2"))
    }

    @Test func nameTheAmountsOfAPaymentTokenShortfall() {
        let deposit = makeError("PerpsInsufficientDeposit", details:
            #"{"requiredBalance":"5010","availableBalance":"10","symbol":"USD₮"}"#)
        #expect(PerpsFormatting.error(deposit) == "Required: 5 010 USD₮. Available: 10 USD₮.")
        let unknownRequired = makeError("PerpsInsufficientDeposit", details: #"{"availableBalance":"0.2","symbol":"TON"}"#)
        #expect(PerpsFormatting.error(unknownRequired) == "Available: 0.2 TON.")
    }

    @Test func nameAPaymentTokenWithoutAQuote() {
        let known = makeError("PerpsRouteUnavailable", details: #"{"symbol":"USD₮","network":"TON"}"#)
        #expect(PerpsFormatting.error(known) == "You can't pay with USD₮ TON right now. Choose another token.")
        let sameNetwork = makeError("PerpsRouteUnavailable", details: #"{"symbol":"BNB"}"#)
        #expect(PerpsFormatting.error(sameNetwork) == "You can't pay with BNB right now. Choose another token.")
        #expect(PerpsFormatting.error(makeError("PerpsRouteUnavailable", details: "{}")) == lang("PerpsRouteUnavailable"))
    }

    @Test func keepTheTokenDecimalsOfAShortfall() {
        let quoted = makeError("PerpsInsufficientDeposit", details:
            #"{"requiredBalance":"5232.755377","availableBalance":"10","symbol":"USD₮"}"#)
        #expect(PerpsFormatting.error(quoted) == "Required: 5 232.755377 USD₮. Available: 10 USD₮.")
        let subMillionth = makeError("PerpsInsufficientDeposit", details:
            #"{"requiredBalance":"1.000000009","availableBalance":"1.000000001","symbol":"TON"}"#)
        #expect(PerpsFormatting.error(subMillionth) == "Required: 1.000000009 TON. Available: 1.000000001 TON.")
    }

    @Test(arguments: ["-1", "NaN", "10garbage", "1.2.3", "", "١٠"])
    func fallBackForInvalidAmountMetadata(amount: String) {
        let error = makeError("PerpsAmountTooSmall", details: #"{"minimumAmount":"\#(amount)"}"#)
        #expect(PerpsFormatting.error(error) == lang("PerpsAmountTooSmall"))
    }

    @Test func keepLegacyAndUnrelatedErrorsReadable() {
        #expect(PerpsFormatting.error(makeError("PerpsAmountTooSmall", details: "{}")) == lang("PerpsAmountTooSmall"))
        #expect(PerpsFormatting.error(makeError("PerpsAmountTooSmall", details: #"{"minimumAmount":10}"#)) == lang("PerpsAmountTooSmall"))
        #expect(PerpsFormatting.error(makeError("PerpsPositionChanged", details: #"{"minimumAmount":"10"}"#)) == lang("PerpsPositionChanged"))
        #expect(PerpsFormatting.error(SdkError.apiReturnedError(error: "PerpsInsufficientBalance", data: nil)) == lang("PerpsInsufficientBalance"))
    }

    private func makeError(_ code: String, details: String) -> SdkError {
        .javaScriptException(.init(methodName: "perpsPreviewOrder",
            exceptionMessage: #"{"message":"\#(code)","name":"Error","additionalData":\#(details)}"#))
    }
}
