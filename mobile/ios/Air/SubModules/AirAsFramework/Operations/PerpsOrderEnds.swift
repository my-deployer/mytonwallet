import UIToken
import WalletCore

/// Finds the ends of the Futures orders that move no funds, which the SDK records as no long operation, so nothing else
/// tells them
@MainActor struct PerpsOrderEnds {
    /// The orders last seen unsettled
    private var unsettled: [String: ApiPerpsOperation] = [:]

    /// The orders of the account that ended since they were last seen unsettled. An order of another account waits until
    /// that account is current.
    mutating func take(from orders: [String: ApiPerpsOperation], accountId: String?) -> [ApiPerpsOperation] {
        let earlier = unsettled
        unsettled = orders.compactMapValues { order in
            if order.needsReconciliation { return order }
            return order.accountId == accountId ? nil : earlier[order.id]
        }
        return orders.values.filter { order in
            guard !order.needsReconciliation, order.accountId == accountId, let last = earlier[order.id] else { return false }
            return Self.isUntold(order, after: last)
        }.sorted { $0.createdAt < $1.createdAt }
    }

    private static func isUntold(_ order: ApiPerpsOperation, after last: ApiPerpsOperation) -> Bool {
        guard ["open", "increase", "close"].contains(order.kind), let quote = order.reviewedQuote,
              !PerpsSDKAdapter.movesFunds(quote) else { return false }
        // The confirmation tells a refusal that comes before the order is sent, unless it already ended as unknown
        return order.state == "completed" || order.stage != "preparing" || last.state == "unknown"
    }
}
