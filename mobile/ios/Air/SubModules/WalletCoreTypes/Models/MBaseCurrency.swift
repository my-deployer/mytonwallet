//
//  MBaseCurrency.swift
//  WalletCore
//
//  Created by Sina on 3/26/24.
//

import Foundation
import WalletContext

public let DEFAULT_PRICE_CURRENCY = MBaseCurrency.USD

public enum MBaseCurrency: String, Equatable, Hashable, Codable, Sendable, Identifiable, CaseIterable {
    case USD = "USD"
    case EUR = "EUR"
    case RUB = "RUB"
    case CNY = "CNY"
    case BTC = "BTC"
    case TON = "TON"
    
    public var sign: String {
        switch self {
        case .USD: "$"
        case .EUR: "€"
        case .RUB: "₽"
        case .CNY: "¥"
        case .BTC: "BTC"
        case .TON: "GRAM"
        }
    }

    /// Whether the sign follows the amount, as in "985 ₽", rather than leading it, as in "$12"
    public var isSignAfterAmount: Bool { self == .RUB }

    /// What an amount field shows before and after the typed amount in this currency
    public var amountFieldAffixes: (prefix: String, suffix: String) {
        isSignAfterAmount ? ("", sign) : (sign, "")
    }

    public var decimalsCount: Int {
        switch self {
        case .USD: 6
        case .EUR: 6
        case .RUB: 6
        case .CNY: 6
        case .BTC: 8
        case .TON: 9
        }
    }
    
    public var symbol: String {
        return rawValue
    }

    public var name: String {
        switch self {
        case .USD: lang("US Dollar")
        case .EUR: lang("Euro")
        case .RUB: lang("Russian Ruble")
        case .CNY: lang("Chinese Yuan")
        case .BTC: lang("Bitcoin")
        case .TON: lang("Gram")
        }
    }
    
    public var id: Self { self }
    
    /// The units of the currency in a dollar until the rates load, the same on every platform (`CURRENCIES` in Classic)
    public var fallbackExchangeRate: Double {
        switch self {
        case .USD: 1
        case .EUR: 0.852335
        case .RUB: 84.498246
        case .CNY: 7.11865
        case .BTC: 0.00000866
        case .TON: 0.3136
        }
    }
    
    public var preferredDecimals: Int? {
        switch self {
        case .USD: 2
        case .EUR: 2
        case .RUB: 2
        case .CNY: 2
        case .BTC: nil
        case .TON: nil
        }
    }

    /// The fraction digits a balance in the currency rounds to, as a Bitcoin is worth far more than a dollar
    public var amountDecimals: Int {
        switch self {
        case .USD, .EUR, .RUB, .CNY, .TON: 0
        case .BTC: 4
        }
    }

    /// A USD balance converted at `rate` and rounded half up to `amountDecimals`, or nil below one step, where rounding
    /// would lose the balance's significant digits. It multiplies the shortest decimal forms of the balance and the
    /// rate, as their binary product can fall just below a half step: 250 × 0.000021 gives 0.0052499999999999995 BTC
    /// rather than 0.00525.
    public func roundBalance(usd amountUsd: Double, rate: Double) -> BaseCurrencyAmount? {
        let posix = Locale(identifier: "en_US_POSIX")
        guard let usd = Decimal(string: String(amountUsd), locale: posix),
              let decimalRate = Decimal(string: String(rate), locale: posix) else {
            return nil
        }
        var balance = usd * decimalRate
        guard abs(balance) >= Decimal(sign: .plus, exponent: -amountDecimals, significand: 1) else {
            return nil
        }
        var rounded = Decimal()
        NSDecimalRound(&rounded, &balance, amountDecimals, .plain)
        let amount = normalizedAmountValue(NSDecimalNumber(decimal: rounded).stringValue, digits: decimalsCount)
        return BaseCurrencyAmount(amount, self)
    }
}
