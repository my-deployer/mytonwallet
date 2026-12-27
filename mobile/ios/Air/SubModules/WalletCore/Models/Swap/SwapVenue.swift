import Foundation

private let DEX_ROUTER_NAMES = [
    "dedust-router-v2": "DeDust",
    "omniston": "Omniston",
    "jupiter": "Jupiter",
    "uniswap": "Uniswap",
    "lifi": "LI.FI",
    "layerzero": "LayerZero",
]

/// The name of the venue a swap goes through: the exchange of a CEX swap, the router of a DEX one. A swap through an
/// exchange that names none comes from Changelly, a router this build does not know is named as it is labelled, and a DEX
/// swap that names none has no venue to show.
public func getSwapVenueName(_ route: SwapRouteKind?, label: String?, providerName: String? = nil) -> String? {
    if route == .cex {
        let name = providerName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return name.isEmpty ? (label.flatMap(ApiSwapCexLabel.init(rawValue:)) ?? .changelly).providerName : name
    }
    guard let label, !label.isEmpty else { return nil }
    return DEX_ROUTER_NAMES[label] ?? label
}
