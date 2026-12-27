import Testing
import WalletContext
import WalletCore

struct PerpsFormattingTests {
    @Test(arguments: [
        ("10.681503", "$10.68"), ("10.695", "$10.7"), ("21.4378", "$21.44"), ("0", "$0"),
        ("-0.00391", "-" + signSpace + "$0.0039"),
        ("0.000000391", "$0.00000039"), ("-0.000001956", "-" + signSpace + "$0.000002"),
    ] as [(String, String)])
    func showPositionAmountsInCentsWithoutLosingSmallChanges(value: String, expected: String) {
        #expect(PerpsFormatting.positionMoney(value) == expected)
    }

    @Test func pricesRespectMarketPrecision() {
        #expect(PerpsFormatting.price("57.911324", sizeDecimals: 2) == "$57.911")
        #expect(PerpsFormatting.price("57.911324", sizeDecimals: 4) == "$57.91")
        #expect(PerpsFormatting.price("0.000000123456", sizeDecimals: 2) == "$0.00000012346")
    }

    /// A coin amount has the digits the wallet shows a token of its price with: four significant ones for a coin of
    /// $1,000 and more, two for one of a dollar, whole coins for a cheap one, and every digit without the price
    @Test(arguments: [
        ("0.02085", "BTC", 100_000, "0.02085 BTC"), ("1.23456", "BTC", 100_000, "1.2346 BTC"),
        ("0.408496", "ETH", 2448, "0.4085 ETH"), ("0.371200", "SOL", 150, "0.37 SOL"), ("12.3456", "SOL", 150, "12.35 SOL"),
        ("123", "DOGE", 0.1, "123 DOGE"), ("5.5", "DOGE", 0.1, "5.5 DOGE"), ("0.371200", "SOL", nil, "0.3712 SOL"),
    ] as [(String, String, Double?, String)])
    func showCoinAmountsWithTheDigitsOfTheirPrice(value: String, symbol: String, priceUsd: Double?, expected: String) {
        #expect(PerpsFormatting.positionQuantity(value, symbol: symbol, priceUsd: priceUsd) == expected)
    }

    @Test func preservePaymentsAndSmallReturns() {
        #expect(PerpsFormatting.payment("0.228497", symbol: "USDC") == "0.228497 USDC")
        #expect(PerpsFormatting.payment("-0.000267") == "-" + signSpace + "$0.000267")
        #expect(PerpsFormatting.payment("0.000000391") == "$0.00000039")
        #expect(PerpsFormatting.returnPercent("-0.00004") == "<0.01%")
        #expect(PerpsFormatting.returnPercent("0.002") == "0.2%")
    }

    /// Every option without binary noise
    @Test(arguments: zip(PerpsFormatting.slippageOptions, ["0.5%", "1%", "2%", "5%"]))
    func showTheSlippageAReviewOffers(slippage: Double, expected: String) {
        #expect(PerpsFormatting.slippage(slippage) == expected)
    }

    /// One that rounds to nothing reads unsigned, and an unreadable one as a dash
    @Test(arguments: [
        ("-0.001234", "−0.12%"), ("0.0015", "+0.15%"), ("-0.0215", "−2.15%"), ("0.00004", "0%"), ("0", "0%"), ("-0.00004", "0%"),
        ("0.00005", "+0.01%"), ("-0.00005", "−0.01%"), ("0.5", "+50%"), ("garbage", "—"), ("", "—"),
    ])
    func showHowFarATradeWentFromTheReviewedPrice(slippage: String, expected: String) {
        #expect(PerpsFormatting.fillSlippage(slippage) == expected)
    }

    @Test func roundProfitAndLossKeepingItsSign() {
        #expect(PerpsFormatting.baseCurrencyProfitLoss("11.68", isRounded: true).text == "+$11.68")
        #expect(PerpsFormatting.baseCurrencyProfitLoss("-165.69", isRounded: true).text == "-" + signSpace + "$165.69")
        #expect(PerpsFormatting.baseCurrencyProfitLoss("0.42", isRounded: true).text == "+$0.42")
    }
}
