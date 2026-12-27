import Foundation
import WalletCore

enum PortfolioPalette {
    static let defaultColors: [String] = [
        "#3497ED",
        "#2373DB",
        "#9ED448",
        "#5FB641",
        "#F5BD25",
        "#F79E39",
        "#E65850",
        "#5D5CDC",
    ]

    static let native = "#3497ED"
    static let stable = "#5FB641"
    static let altcoins = "#F79E39"
    static let barrelNative = "#0088FF"
    static let barrelStable = "#FF8E00"
    static let barrelAltcoins = "#34C759"
    static let barrelStaked = "#6875E9"
    static let barrelNotStaked = "#2C92F0"
    static let barrelOther = "#8E8E93"

    static func color(at index: Int) -> String {
        defaultColors[index % defaultColors.count]
    }

    static func chainColor(for chain: ApiChain) -> String {
        switch chain {
        case .ton:
            return "#3497ED"
        case .tron:
            return "#E65850"
        case .solana:
            return "#5D5CDC"
        default:
            return color(at: 0)
        }
    }

    static func barrelChainColor(for chain: ApiChain) -> String {
        switch chain {
        case .ton:
            return "#0088FF"
        case .tron:
            return "#FF0D19"
        case .solana:
            return "#864BFF"
        case .bnb:
            return "#FF8E00"
        case .hyperliquid:
            return "#5DCFC3"
        case .robinhood:
            return "#CCFF00"
        case .arc:
            return "#708BB8"
        case .ethereum:
            return "#5E5CEE"
        case .base:
            return "#00CAFF"
        case .arbitrum:
            return "#00CA48"
        case .optimism:
            return "#FF4F4F"
        case .polygon:
            return "#8247E5"
        case .monad:
            return "#5F51AA"
        case .avalanche:
            return "#A32F22"
        case .bitcoin:
            return "#F7931A"
        case .litecoin:
            return "#345D9D"
        case .bitcoincash:
            return "#0AC18E"
        case .dogecoin:
            return "#C2A633"
        case .zcash:
            return "#D89E0D"
        case .other:
            return color(at: 0)
        }
    }

    static func normalize(color: String?) -> String? {
        guard let trimmed = color?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty
        else {
            return nil
        }

        if trimmed.hasPrefix("#") {
            return trimmed
        }

        return "#\(trimmed)"
    }
}
