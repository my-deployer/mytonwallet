import Foundation
import Perception
import Testing
import WalletContext
@testable import WalletCore

/// Futures shows the dollar amounts of the SDK in the base currency, as Classic does
@MainActor
@Suite("Perps Base Currency", .serialized)
struct PerpsBaseCurrencyTests {
    @Test func convertDollarAmountsAtTheRateOfTheBaseCurrency() {
        withCurrency(.EUR, rates: ["USD": 1, "EUR": 0.8]) {
            let amount = PerpsFormatting.baseCurrency("100")
            #expect(amount.baseCurrency == .EUR)
            #expect(amount.doubleValue == 80)
            #expect(PerpsFormatting.roundedBaseCurrency("12.6").doubleValue == 10)
            #expect(PerpsFormatting.baseCurrency(nil).optionalAmount == nil)
            #expect(PerpsFormatting.baseCurrencyValue(50) == 40)
        }
    }

    @Test func roundBitcoinToFourFractionDigits() {
        withCurrency(.BTC, rates: ["USD": 1, "BTC": 0.00001]) {
            // $12,345 is 0.12345 BTC
            #expect(PerpsFormatting.roundedBaseCurrency("12345").doubleValue == 0.1235)
            // $5 is 0.00005 BTC, below the step, which keeps its digits
            #expect(PerpsFormatting.roundedBaseCurrency("5").doubleValue == 0.00005)
        }
    }

    @Test func marginLimitsAddUpToTheAmountOnScreen() {
        withCurrency(.EUR, rates: ["USD": 1, "EUR": 0.852335]) {
            // $95.000001 takes $95.01, which is €80.9804, and €85.23 on screen less €80.99 is €4.24
            #expect(PerpsFormatting.marginLimits(minimum: Decimal(string: "95.000001")!, current: "85.23")
                == L10n.perpsMarginMinimum(amount: "€80.99") + " " + L10n.perpsMarginRemovable(amount: "€4.24"))
        }
    }

    @Test func theMoneyInAPositionConvertsAtItsExactDollars() {
        withCurrency(.EUR, rates: ["USD": 1, "EUR": 0.852335]) {
            // $100.213 is €85.41505, and its cents alone would be €85.41
            #expect(PerpsFormatting.investedInputText("100.213") == "85.42")
            #expect(PerpsFormatting.fieldMoney("85.42") == "€85.42")
        }
        #expect(PerpsFormatting.investedInputText("100.213") == "100.21")
    }

    @Test func enterAnOrderInTheBaseCurrencyAndSendItsDollars() {
        withCurrency(.EUR, rates: ["USD": 1, "EUR": 0.8]) {
            #expect(PerpsFormatting.inputDecimals == 2)
            // 8.05 EUR is $10.0625, which the order takes in cents, rounded down
            #expect(PerpsFormatting.dollars(inputText: "8.05") == "10.06")
            #expect(PerpsFormatting.dollars(inputText: "8.05", isMargin: true) == "10.0625")
            #expect(PerpsFormatting.inputAmountText(dollars: Decimal(string: "10.062499")!) == "€8.05")
            // $10.06 is 8.048 EUR, which the field shows rounded down
            #expect(PerpsFormatting.inputText(dollars: "10.06") == "8.04")
        }
    }

    @Test func showTheMinimumOrderValueInTheBaseCurrencyRoundedUpAtTheFieldPrecision() {
        func message(_ amount: String) -> String {
            L10n.perpsOrderTooSmall(amount: amount)
        }
        // The amount lands in the sentence instead of a raw format placeholder
        #expect(PerpsFormatting.errorMessage("PerpsOrderTooSmall").contains("$10"))
        #expect(!PerpsFormatting.errorMessage("PerpsOrderTooSmall").contains("%"))
        #expect(PerpsFormatting.errorMessage("PerpsOrderTooSmall") == message("$10"))
        withCurrency(.EUR, rates: ["USD": 1, "EUR": 0.8]) {
            #expect(PerpsFormatting.errorMessage("PerpsOrderTooSmall") == message("€8"))
            // 8 EUR is $10, which passes the minimum
            #expect(PerpsFormatting.dollars(inputText: "8") == "10")
        }
        withCurrency(.EUR, rates: ["USD": 1, "EUR": 0.8333]) {
            // $10 is 8.333 EUR, which the field takes in cents, so the shown minimum rounds up
            #expect(PerpsFormatting.errorMessage("PerpsOrderTooSmall") == message("€8.34"))
            #expect(PerpsFormatting.dollars(inputText: "8.34") == "10")
        }
        withCurrency(.BTC, rates: ["USD": 1, "BTC": 0.00001]) {
            #expect(PerpsFormatting.inputDecimals == 7)
            #expect(PerpsFormatting.errorMessage("PerpsOrderTooSmall") == message("0.0001 BTC"))
        }
    }

    @Test func showTheMinimumAmountInTheCurrencyOfTheOrderField() {
        func message(_ amount: String) -> String {
            L10n.perpsMinimumValue(amount: amount)
        }
        func error(_ details: String) -> SdkError {
            .javaScriptException(.init(methodName: "perpsPreviewOrder",
                exceptionMessage: #"{"message":"PerpsAmountTooSmall","name":"Error","additionalData":\#(details)}"#))
        }
        withCurrency(.EUR, rates: ["USD": 1, "EUR": 0.8]) {
            // 10.2 USDC is 8.16 EUR
            #expect(PerpsFormatting.error(error(#"{"minimumAmount":"10.2"}"#)) == message("€8.16"))
            #expect(PerpsFormatting.error(error(#"{"minimumAmount":"10.2"}"#)).contains("€8.16"))
            #expect(!PerpsFormatting.error(error(#"{"minimumAmount":"10.2"}"#)).contains("%"))
            // More than 100.3 USDC is at least $100.31, which is 80.248 EUR, rounded up so that typing it passes
            #expect(PerpsFormatting.error(error(#"{"minimumAmount":"100.3","isMinimumExclusive":true}"#)) == message("€80.25"))
            #expect(PerpsFormatting.dollars(inputText: "80.25") == "100.31")
            // An open paid in another token also tells what the dollars come to in it: $10.20 is 3.2692 TON at $3.12,
            // rounded up to four significant digits
            let payment = PerpsFormatting.Payment(symbol: "TON", priceUsd: 3.12)
            #expect(PerpsFormatting.error(error(#"{"minimumAmount":"10.2"}"#), payment: payment) == message("€8.16 (3.27 TON)"))
        }
    }

    @Test func convertAtTheFallbackRatesOfClassicBeforeTheRatesLoad() {
        withCurrency(.EUR, rates: ["USD": 1]) {
            // $10 is 8.52335 EUR at the fallback rate of 0.852335
            #expect(PerpsFormatting.errorMessage("PerpsOrderTooSmall")
                == L10n.perpsOrderTooSmall(amount: "€8.53"))
            #expect(abs(PerpsFormatting.baseCurrencyValue(1_000) - 852.335) < 1e-9)
        }
        // A broken rate falls back too
        withCurrency(.RUB, rates: ["USD": 1, "RUB": 0]) {
            #expect(abs(PerpsFormatting.baseCurrencyValue(1_000) - 84_498.246) < 1e-9)
        }
    }

    @Test func aNewBaseCurrencyRendersWhatReadsTheFuturesValuesAgain() {
        let store = PerpsStore(client: .init(), load: { [] }, save: { _ in })
        store.walletCore(event: .tokensChanged)
        withCurrency(.EUR, rates: ["USD": 1, "EUR": 0.8]) {
            let changed = UnfairLock(initialState: false)
            withPerceptionTracking {
                _ = store.snapshots
            } onChange: {
                changed.withLock { $0 = true }
            }
            store.walletCore(event: .baseCurrencyChanged(to: .EUR))
            #expect(changed.withLock { $0 })
        }
    }

    private func withCurrency(_ currency: MBaseCurrency, rates: [String: MDouble], _ body: () -> Void) {
        let originalCurrency = TokenStore.baseCurrency
        let originalRates = TokenStore.currencyRates
        TokenStore.walletCore(event: .updateCurrencyRates(.init(rates: rates)))
        TokenStore.walletCore(event: .baseCurrencyChanged(to: currency))
        defer {
            TokenStore.walletCore(event: .baseCurrencyChanged(to: originalCurrency))
            TokenStore.walletCore(event: .updateCurrencyRates(.init(rates: originalRates)))
        }
        body()
    }
}
