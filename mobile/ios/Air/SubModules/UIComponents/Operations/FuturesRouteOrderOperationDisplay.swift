import Foundation
import WalletContext
import WalletCore

extension OperationDisplayAdapter {
    /// Whether the operation is a Futures order paid by a token that first swaps to the native coin of its chain
    public nonisolated static func isFuturesRouteOrder(_ operation: ApiOperation) -> Bool {
        operation.kind == FUTURES_ROUTE_ORDER_OPERATION_KIND
    }

    /// How a Futures route order reads, from its swap to its position: titled as the order it makes, over what it goes
    /// through
    static func makeFuturesRouteOrder(_ operation: ApiOperation, hidesAmounts: Bool) -> OperationDisplayData? {
        guard let routeOrder = operation.futuresRouteOrder else { return nil }
        let order = routeOrder.perpsOrder
        let asset = PerpsStore.shared.asset(id: order.assetId)
        let label = positionLabel(order, symbol: asset?.symbol)
        let phase = makePhase(operation.state)
        let isOutcomeUnknown = Self.isOutcomeUnknown(operation)
        let actionTitle: String? = switch phase {
        case .needsAction: lang("Continue")
        case .failed: lang("Hide")
        case .inProgress, .completed: nil
        }
        var data = OperationDisplayData(
            id: operation.id, phase: phase,
            // One that may have gone through reads as while it ran, and its status tells where to look
            title: makePerpsOrderTitle(order, phase: isOutcomeUnknown ? .inProgress : phase, symbol: asset?.symbol,
                                       hidesAmounts: hidesAmounts, money: { $0 ?? "" }),
            subtitle: [routeOrder.from.symbol, routeOrder.to.symbol, label].joined(separator: " → "),
            status: makeFuturesRouteOrderStatus(operation, routeOrder: routeOrder, label: label, hidesAmounts: hidesAmounts),
            progress: makeProgress(operation), image: asset?.image.flatMap(URL.init(string:)), actionTitle: actionTitle,
            isOutcomeUnknown: isOutcomeUnknown
        )
        data.steps = makeSteps(operation, makeTitle: { stepId in
            switch stepId {
            case "swap": "\(routeOrder.from.symbol) → \(routeOrder.to.symbol)"
            case "deposit": lang("PerpsDeposit")
            case "trade": lang(order.kind == "increase" ? "$futures_operation_increase" : "$futures_operation_open")
            default: nil
            }
        }, makeDetail: { makeFuturesRouteOrderStepDetail($0, routeOrder: routeOrder, label: label, hidesAmounts: hidesAmounts) })
        return data
    }

    /// What a step moves, once known: the swap's amounts, the native coin the order deposits, and the position
    private static func makeFuturesRouteOrderStepDetail(_ stepId: String, routeOrder: ApiOperation.FuturesRouteOrder, label: String,
                                                        hidesAmounts: Bool) -> String? {
        switch stepId {
        case "swap":
            let sent = formatQuantity(routeOrder.fromAmount, symbol: routeOrder.from.symbol, hidesAmounts: hidesAmounts)
            guard let received = routeOrder.receivedAmount else { return sent }
            return sent + " → " + formatQuantity(received, symbol: routeOrder.to.symbol, hidesAmounts: hidesAmounts)
        case "deposit":
            return routeOrder.order.fromAmount.map { formatQuantity($0, symbol: routeOrder.to.symbol, hidesAmounts: hidesAmounts) }
        case "trade":
            guard let amount = routeOrder.order.filledAmount else { return label }
            return label + " · " + formatQuantity(amount, symbol: "USDC", hidesAmounts: hidesAmounts).leftToRightIsolated
        default:
            return nil
        }
    }

    private static func makeFuturesRouteOrderStatus(_ operation: ApiOperation, routeOrder: ApiOperation.FuturesRouteOrder,
                                                    label: String, hidesAmounts: Bool) -> String {
        switch operation.state {
        case .completed:
            return routeOrder.order.filledAmount.map { formatQuantity($0, symbol: "USDC", hidesAmounts: hidesAmounts) } ?? label
        case .needsAuthorization:
            return lang("$operation_step_authorize")
        case .needsAttention, .failed, .cancelled:
            let reason = operation.error.flatMap { makeFuturesRouteOrderFailureReason(code: $0.code) }
            if isOutcomeUnknown(operation) { return reason ?? lang("$operation_check_activity") }
            // The deposit arrived and the order did not go through
            if operation.stepState("deposit") == "done" || operation.error?.code == "order_failed" {
                return lang("$perps_operation_in_balance")
            }
            // Nothing left the token
            if operation.state == .failed { return reason ?? lang("$operation_check_activity") }
            let amount = routeOrder.receivedAmount.map { formatQuantity($0, symbol: routeOrder.to.symbol, hidesAmounts: hidesAmounts) }
                ?? formatQuantity(routeOrder.fromAmount, symbol: routeOrder.from.symbol, hidesAmounts: hidesAmounts)
            let funds = L10n.swapRouteFunds(amount: amount)
            return reason.map { "\($0) \(funds)" } ?? funds
        case .running, .waiting, .unknown:
            switch operation.steps.first(where: { $0.state != "done" })?.id {
            case "trade": return lang("$operation_step_order")
            case "deposit":
                // The deposit is sent once the order is signed, and then waits to arrive
                return lang(operation.stepState("deposit") == "running" ? "$operation_step_arrival" : "$operation_step_deposit")
            default: return L10n.swapRouteHopInProgress(from: routeOrder.from.symbol, to: routeOrder.to.symbol)
            }
        }
    }

    private static func makeFuturesRouteOrderFailureReason(code: String) -> String? {
        switch code {
        case "route_not_sent": lang("$swap_route_not_sent")
        case "hop_failed": lang("$swap_route_hop_failed")
        case "hop_short": lang("$swap_route_hop_short")
        case "hop_uncertain": lang("$swap_route_hop_uncertain")
        case "price_moved": lang("$futures_route_price_moved")
        case "open_not_sent": lang("$futures_route_open_not_sent")
        case "open_expired": lang("$futures_route_open_expired")
        case "deposit_uncertain": lang("$operation_check_activity")
        case "order_uncertain": lang("$operation_check_positions")
        default: nil
        }
    }
}
