import SwiftUI
import UIComponents
import WalletCore
import WalletContext

/// What a swap route does before the user confirms it: its hops and their venues, its price impact, the least it
/// delivers, and what it costs and keeps for gas on the chains on the way
struct SwapRouteDetailsView: View {
    let quote: ApiSwapRouteQuote
    let buyingToken: ApiToken
    /// A few lines instead of the rows, for a confirmation whose passcode leaves no room for them: the path, the least
    /// the route delivers and what it costs stay in view before the user authorizes every hop
    var isCompact = false

    var body: some View {
        if isCompact { compactBody } else { fullBody }
    }

    private var compactBody: some View {
        VStack(spacing: 2) {
            Text(verbatim: path)
            Text(verbatim: "\(lang("Minimum Received")): \(minimumReceived)")
            if !quote.networkFeeByChain.isEmpty {
                Text(verbatim: "\(lang("Blockchain Fee")): \(formatNativeAmounts(quote.networkFeeByChain))")
            }
        }
        .textStyle(.footnote, content: .technical, scaling: .dynamic)
        .foregroundStyle(Color.air.secondaryLabel)
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 16)
    }

    private var minimumReceived: String {
        TokenAmount(quote.toMinAmount.exactBigintAmount(decimals: buyingToken.decimals), buyingToken)
            .formatted(.defaultAdaptive, roundHalfUp: false)
    }

    private var fullBody: some View {
        VStack(spacing: 12) {
            Text(L10n.swapRouteDescription(route: path))
                .textStyle(.footnote)
                .foregroundStyle(Color.air.secondaryLabel)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 16)
            InsetSection(horizontalPadding: 0) {
                ForEach(Array(quote.hops.enumerated()), id: \.offset) { _, hop in
                    row(title: "\(symbol(of: hop.from)) → \(symbol(of: hop.to))", value: venue(of: hop))
                }
                priceImpactRow
                row(title: lang("Minimum Received"), value: minimumReceived)
                if !quote.networkFeeByChain.isEmpty {
                    row(title: lang("Blockchain Fee"), value: formatNativeAmounts(quote.networkFeeByChain))
                }
                if !quote.gasReserves.isEmpty {
                    row(title: lang("$swap_route_gas_reserve"), value: formatNativeAmounts(quote.gasReserves))
                }
            }
        }
    }

    /// The impact of the whole route, whichever venue its first hop goes through, marked as the swap form marks a high one
    private var priceImpactRow: some View {
        SwapDetailCell {
            Text(lang("Price Impact"))
                .foregroundStyle(Color.air.secondaryLabel)
        } value: {
            HStack(spacing: 3) {
                Text(verbatim: quote.knownImpact.map { formatPercent($0 / 100, decimals: 1, showPlus: false) } ?? "—")
                    .textStyle(.body, content: .technical, scaling: .dynamic)
                if quote.impactWarning?.isAboveMarket == false {
                    Text(Image(systemName: "exclamationmark.triangle.fill"))
                        .textStyle(.body, content: .technical, scaling: .dynamic)
                        .foregroundStyle(.red)
                }
            }
        }
    }

    /// The symbols of the tokens the route goes through, in order
    private var path: String {
        (quote.hops.map { symbol(of: $0.from) } + [symbol(of: quote.hops.last?.to ?? buyingToken.tokenId)]).joined(separator: " → ")
    }

    private func row(title: String, value: String) -> some View {
        SwapDetailCell {
            Text(verbatim: title)
                .foregroundStyle(Color.air.secondaryLabel)
        } value: {
            Text(verbatim: value)
                .textStyle(.body, content: .technical, scaling: .dynamic)
        }
    }

    /// A token in the middle of a route is the native coin of its chain, which the wallet may not list
    private func symbol(of tokenId: String) -> String {
        TokenStore.getToken(tokenId: tokenId)?.symbol ?? getChainByTokenId(tokenId)?.nativeToken.symbol ?? ""
    }

    private func venue(of hop: ApiSwapRouteHopQuote) -> String {
        let estimate = hop.estimate
        let label = estimate.routeKind == .cex ? estimate.cexLabel : estimate.dexRouterLabel
        return getSwapVenueName(estimate.routeKind, label: label, providerName: estimate.providerName) ?? ""
    }

    /// The amounts in the native coins of their chains, in the order the route reaches the chains
    private func formatNativeAmounts(_ amounts: [String: MDouble]) -> String {
        let routeChains = quote.hops.flatMap { [getChainByTokenId($0.from), getChainByTokenId($0.to)] }.compactMap { $0?.rawValue }
        let order = routeChains + amounts.keys.sorted()
        return amounts.keys.sorted { order.firstIndex(of: $0)! < order.firstIndex(of: $1)! }.map { key in
            guard let chain = ApiChain(rawValue: key) else { return amounts[key]!.stringValue }
            let token = chain.nativeToken
            return TokenAmount(amounts[key]!.exactBigintAmount(decimals: token.decimals), token).formatted(.defaultAdaptive, roundHalfUp: false)
        }.joined(separator: ", ")
    }
}
