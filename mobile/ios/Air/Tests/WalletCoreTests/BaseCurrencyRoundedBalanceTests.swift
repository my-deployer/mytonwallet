import Testing
import WalletContext
import WalletCoreTypes

@Suite("Base currency rounded balance")
struct BaseCurrencyRoundedBalanceTests {
    struct RoundingCase: Sendable {
        let usd: Double
        let rate: Double
        let currency: MBaseCurrency
        let expected: BigInt
    }

    static let roundingCases: [RoundingCase] = [
        .init(usd: 5_433.43, rate: 1, currency: .USD, expected: BigInt(5_433_000_000)),
        .init(usd: 2.5, rate: 1, currency: .USD, expected: BigInt(3_000_000)),
        // 5 433.43 × 82.74 = 449 561.9982
        .init(usd: 5_433.43, rate: 82.74, currency: .RUB, expected: BigInt(449_562_000_000)),
        // 1 442.66 × 5 = 7 213.3
        .init(usd: 1_442.66, rate: 5, currency: .TON, expected: BigInt(7_213_000_000_000)),
        // 11 249 × 0.00001 = 0.11249
        .init(usd: 11_249, rate: 0.00001, currency: .BTC, expected: BigInt(11_250_000)),
        // 1.5 × 0.0001 = 0.00015
        .init(usd: 1.5, rate: 0.0001, currency: .BTC, expected: BigInt(20_000)),
        // 10 × 0.00001 = 0.0001
        .init(usd: 10, rate: 0.00001, currency: .BTC, expected: BigInt(10_000)),
        // 250 × 0.000021 = 0.00525, which Double multiplies to 0.0052499999999999995
        .init(usd: 250, rate: 0.000021, currency: .BTC, expected: BigInt(530_000)),
        // 0.70 × 85 = 59.5, which Double multiplies to 59.49999999999999
        .init(usd: 0.70, rate: 85, currency: .RUB, expected: BigInt(60_000_000)),
    ]

    @Test(arguments: Self.roundingCases)
    func `converts a USD balance and rounds it half up to the currency's amount decimals`(testCase: RoundingCase) {
        let balance = testCase.currency.roundBalance(usd: testCase.usd, rate: testCase.rate)

        #expect(balance?.amount == testCase.expected)
        #expect(balance?.type == testCase.currency)
    }

    @Test(arguments: [(0.4, 1.0, MBaseCurrency.USD), (9.0, 0.00001, MBaseCurrency.BTC), (0.0, 0.9, MBaseCurrency.EUR)])
    func `leaves a balance below one step unrounded`(usd: Double, rate: Double, currency: MBaseCurrency) {
        #expect(currency.roundBalance(usd: usd, rate: rate) == nil)
    }
}
