import Foundation
import WalletCore

struct TokenChartActivityMark: Equatable {
    var id: String
    var timestamp: TimeInterval
    var value: Double
    var isIncoming: Bool
}

extension TokenChartActivityMark {
    static func marks(history: [[Double]], activities: [ApiActivity], tokenId: String) -> [TokenChartActivityMark] {
        guard let firstTime = history.first?[0] else { return [] }
        return activities.compactMap { activity in
            let timestamp = TimeInterval(activity.timestamp) / 1000
            guard timestamp >= firstTime, let isIncoming = Self.isIncoming(activity, tokenId: tokenId) else {
                return nil
            }
            return TokenChartActivityMark(id: activity.id, timestamp: timestamp,
                                          value: value(in: history, at: timestamp), isIncoming: isIncoming)
        }
    }

    /// Whether `activity` adds the token, or `nil` for one that the chart does not mark
    private static func isIncoming(_ activity: ApiActivity, tokenId: String) -> Bool? {
        switch activity {
        case .swap(let swap):
            guard !swap.displayStatus().isError, swap.isCanceled != true, swap.from != swap.to else {
                return nil
            }
            if swap.toTokenId == tokenId { return true }
            if swap.fromTokenId == tokenId { return false }
            return nil
        case .transaction(let transaction):
            guard transaction.status != .failed, transaction.nft == nil, transaction.amount != 0,
                  transaction.tokenId == tokenId, transaction.type == nil || activity.isStakingTransaction else {
                return nil
            }
            return transaction.isIncoming
        case .perps:
            // A perps operation is no trade of the token: the Futures screens show it
            return nil
        }
    }

    /// The value of the drawn line at `time`. The chart bends the line between the points of `history`, as the
    /// `cubicBezier` interpolation of `LinesChartRenderer` does, so a value between two points is not on a straight line.
    private static func value(in history: [[Double]], at time: TimeInterval) -> Double {
        var lower = 0
        var upper = history.count
        while lower < upper {
            let middle = (lower + upper) / 2
            if history[middle][0] < time {
                lower = middle + 1
            } else {
                upper = middle
            }
        }
        if lower == history.count { return history[history.count - 1][1] }
        if lower == 0 || history[lower][0] == time { return history[lower][1] }

        let times = CubicCurve(points: history, endIndex: lower, axis: 0)
        let values = CubicCurve(points: history, endIndex: lower, axis: 1)
        var low = 0.0
        var high = 1.0
        // Twenty halvings find the place on the curve far more precisely than a pixel
        for _ in 0..<20 {
            let middle = (low + high) / 2
            if times.value(at: middle) < time {
                low = middle
            } else {
                high = middle
            }
        }
        return values.value(at: low)
    }
}

/// One axis of the curve the chart draws between two neighboring points
private struct CubicCurve {
    /// `cubicIntensity` of `CompactLineChart`
    private static let intensity = 0.2

    private let start: Double
    private let control1: Double
    private let control2: Double
    private let end: Double

    init(points: [[Double]], endIndex: Int, axis: Int) {
        let beforeStart = points[max(0, endIndex - 2)][axis]
        let afterEnd = points[min(points.count - 1, endIndex + 1)][axis]
        start = points[endIndex - 1][axis]
        end = points[endIndex][axis]
        control1 = start + (end - beforeStart) * Self.intensity
        control2 = end - (afterEnd - start) * Self.intensity
    }

    func value(at progress: Double) -> Double {
        let rest = 1 - progress
        let startPart = rest * rest * (rest * start + 3 * progress * control1)
        let endPart = progress * progress * (progress * end + 3 * rest * control2)
        return startPart + endPart
    }
}
