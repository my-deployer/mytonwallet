import Foundation
import WalletContext
import WalletCore

extension OperationDisplayAdapter {
    /// Whether the operation is a swap made as hops through native coins, which the swap's own screens show
    public nonisolated static func isSwapRoute(_ operation: ApiOperation) -> Bool {
        operation.kind == SWAP_ROUTE_OPERATION_KIND
    }

    /// How a swap route reads: the pair, the path of its hops, and the hop under way or where its funds are
    static func makeSwapRoute(_ operation: ApiOperation, hidesAmounts: Bool) -> OperationDisplayData? {
        guard let routedSwap = operation.routedSwap else { return nil }
        let phase = makePhase(operation.state)
        let isOutcomeUnknown = phase == .failed && Self.isOutcomeUnknown(operation)
        let from = routedSwap.from.symbol
        let to = routedSwap.to.symbol
        // One that waits for the user, or may have gone through, reads as while it runs
        let title = switch phase {
        case .completed: L10n.swapRouteTitleCompleted(from: from, to: to)
        case .failed where !isOutcomeUnknown: L10n.swapRouteTitleFailed(from: from, to: to)
        case .inProgress, .needsAction, .failed: L10n.swapRouteTitleInProgress(from: from, to: to)
        }
        let subtitle = (routedSwap.hops.map(\.from.symbol) + [to]).joined(separator: " → ")
        return .init(id: operation.id, phase: phase, title: title, subtitle: subtitle,
                     status: makeSwapRouteStatus(operation, routedSwap: routedSwap, hidesAmounts: hidesAmounts),
                     progress: makeProgress(operation),
                     actionTitle: phase == .needsAction ? lang("Continue") : nil, isOutcomeUnknown: isOutcomeUnknown)
    }

    static func makeSwapRouteStepTitle(_ routedSwap: ApiOperation.RoutedSwap, stepId: String, of operation: ApiOperation) -> String? {
        findSwapRouteHop(routedSwap, stepId: stepId, of: operation).map { "\($0.from.symbol) → \($0.to.symbol)" }
    }

    /// Where a hop swaps and, once known, what it swaps and what it delivered
    static func makeSwapRouteStepDetail(_ routedSwap: ApiOperation.RoutedSwap, stepId: String, of operation: ApiOperation,
                                        hidesAmounts: Bool) -> String? {
        guard let hop = findSwapRouteHop(routedSwap, stepId: stepId, of: operation) else { return nil }
        let amounts = hop.fromAmount.map { fromAmount in
            var parts = [formatQuantity(fromAmount, symbol: hop.from.symbol, hidesAmounts: hidesAmounts)]
            if let toAmount = hop.toAmount {
                parts.append(formatQuantity(toAmount, symbol: hop.to.symbol, hidesAmounts: hidesAmounts))
            }
            return parts.joined(separator: " → ")
        }
        let parts = [getSwapVenueName(hop.routeKind, label: hop.label), amounts].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// A hop's step is the one at its place in the plan
    private static func findSwapRouteHop(_ routedSwap: ApiOperation.RoutedSwap, stepId: String,
                                         of operation: ApiOperation) -> ApiOperation.RoutedSwap.Hop? {
        guard let index = operation.steps.firstIndex(where: { $0.id == stepId }), routedSwap.hops.indices.contains(index) else {
            return nil
        }
        return routedSwap.hops[index]
    }

    private static func makeSwapRouteStatus(_ operation: ApiOperation, routedSwap: ApiOperation.RoutedSwap,
                                            hidesAmounts: Bool) -> String {
        switch operation.state {
        case .completed:
            return formatQuantity(routedSwap.receivedAmount ?? routedSwap.toAmount, symbol: routedSwap.to.symbol,
                                  hidesAmounts: hidesAmounts)
        case .needsAuthorization:
            return lang("$swap_route_needs_confirmation")
        case .needsAttention, .failed, .cancelled:
            let reason = operation.error.map { makeSwapRouteFailureReason(code: $0.code) }
            // A route whose outcome is unknown may have spent what a hop delivered, and one that failed moved nothing,
            // so neither has funds to point to, nor has one whose coin may not be in the wallet
            let isAway = ["hop_not_arrived", "hop_funds_unknown"].contains(operation.error?.code)
            if isOutcomeUnknown(operation) || operation.state == .failed || isAway {
                return reason ?? lang("$swap_route_stopped")
            }
            let funds = L10n.swapRouteFunds(amount: makeSwapRouteFunds(routedSwap, hidesAmounts: hidesAmounts))
            return reason.map { "\($0) \(funds)" } ?? funds
        case .running, .waiting, .unknown:
            let index = operation.steps.firstIndex { $0.state != "done" } ?? 0
            let hop = routedSwap.hops.indices.contains(index) ? routedSwap.hops[index] : routedSwap.hops.first
            return hop.map { L10n.swapRouteHopInProgress(from: $0.from.symbol, to: $0.to.symbol) } ?? ""
        }
    }

    private static func makeSwapRouteFailureReason(code: String) -> String {
        switch code {
        case "route_not_sent": lang("$swap_route_not_sent")
        case "price_moved": lang("$swap_route_price_moved")
        case "no_quote": lang("$swap_route_no_quote")
        case "hop_not_sent", "hop_funds_unknown": lang("$swap_route_hop_not_sent")
        case "hop_not_arrived": lang("$swap_route_hop_not_arrived")
        case "hop_failed": lang("$swap_route_hop_failed")
        case "hop_short": lang("$swap_route_hop_short")
        case "hop_uncertain": lang("$swap_route_hop_uncertain")
        case "hop_expired": lang("$swap_route_hop_expired")
        default: lang("$swap_route_stopped")
        }
    }

    /// Where the funds of a route that stopped are: in what the last hop that delivered left in the wallet, or still in
    /// the token the route started with
    private static func makeSwapRouteFunds(_ routedSwap: ApiOperation.RoutedSwap, hidesAmounts: Bool) -> String {
        if let hop = routedSwap.hops.last(where: { $0.toAmount != nil }), let amount = hop.toAmount {
            return formatQuantity(amount, symbol: hop.to.symbol, hidesAmounts: hidesAmounts)
        }
        return formatQuantity(routedSwap.fromAmount, symbol: routedSwap.from.symbol, hidesAmounts: hidesAmounts)
    }
}
