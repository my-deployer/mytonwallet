import UIKit

/// The Bitcoin prices every platform's stories draw: a day of history up to the entry, then the rise of the Long page,
/// the fall of the Short page and the slide of the liquidation page, which ends on the liquidation price
enum PerpsStorySeries {
    static let entryPrice = 96_420.0
    static let liquidationPrice = 78_340.0
    /// Profit on a $500 position at a price, for a Long or a Short opened at `entryPrice`
    static func profit(at price: Double, isLong: Bool) -> Double {
        500 * (isLong ? price / entryPrice - 1 : 1 - price / entryPrice)
    }

    static let history: [Double] = [
        94105.92, 94130.11, 94152.26, 94173.32, 94194.24, 94215.97, 94239.47, 94265.68,
        94295.57, 94330.08, 94375.03, 94450.70, 94551.88, 94670.03, 94796.63, 94923.15,
        95041.07, 95141.86, 95217.00, 95257.95, 95261.25, 95249.91, 95230.57, 95206.29,
        95180.17, 95155.28, 95134.71, 95121.52, 95120.31, 95158.73, 95236.65, 95341.55,
        95460.91, 95582.22, 95692.94, 95780.56, 95832.57, 95840.37, 95829.70, 95809.96,
        95783.89, 95754.24, 95723.77, 95695.22, 95671.35, 95654.91, 95648.64, 95670.18,
        95728.97, 95813.34, 95911.64, 96012.21, 96103.40, 96173.54, 96223.19, 96266.66,
        96306.09, 96343.46, 96380.77, 96420.00,
    ]

    static let rise: [Double] = [
        96420.00, 96506.76, 96605.45, 96709.66, 96812.96, 96908.96, 96991.23, 97053.38,
        97088.98, 97093.75, 97082.65, 97063.17, 97039.31, 97015.09, 96994.53, 96981.63,
        96984.02, 97033.60, 97126.42, 97249.37, 97389.34, 97533.22, 97667.90, 97780.27,
        97857.22, 97899.85, 97931.71, 97957.14, 97979.89, 98003.72, 98032.38, 98069.62,
        98122.25, 98195.74, 98285.53, 98386.83, 98494.84, 98604.78, 98711.83, 98811.22,
    ]

    static let fall: [Double] = [
        96420.00, 96333.24, 96234.55, 96130.34, 96027.04, 95931.04, 95848.77, 95786.62,
        95751.02, 95746.25, 95757.35, 95776.83, 95800.69, 95824.91, 95845.47, 95858.37,
        95855.98, 95806.40, 95713.58, 95590.63, 95450.66, 95306.78, 95172.10, 95059.73,
        94982.78, 94940.15, 94908.29, 94882.86, 94860.11, 94836.28, 94807.62, 94770.38,
        94717.75, 94644.26, 94554.47, 94453.17, 94345.16, 94235.22, 94128.17, 94028.78,
    ]

    static let liquidation: [Double] = [
        96420.00, 95940.08, 95430.38, 94901.10, 94362.46, 93824.67, 93297.95, 92792.50,
        92318.54, 91886.29, 91505.95, 91187.74, 90940.81, 90746.73, 90587.55, 90452.96,
        90332.65, 90216.29, 90093.57, 89954.16, 89787.75, 89584.02, 89311.67, 88939.40,
        88483.18, 87959.74, 87385.80, 86778.11, 86153.39, 85528.38, 84919.80, 84344.39,
        83818.87, 83359.67, 82942.74, 82543.15, 82158.81, 81787.62, 81427.51, 81076.37,
        80732.13, 80392.70, 80055.98, 79719.88, 79382.33, 79041.22, 78694.47, 78340.00,
    ]
}

/// Maps prices to the plot's height: `low` at `bottom` above the plot's foot, `high` at `top` below its head
struct PerpsStoryPriceScale {
    let low: Double
    let high: Double
    let top: CGFloat
    let bottom: CGFloat
    let plotHeight: CGFloat

    func y(_ price: Double) -> CGFloat {
        top + (plotHeight - top - bottom) * CGFloat(1 - (price - low) / (high - low))
    }
}

/// A price series drawn as a smooth curve through its points, each segment a Catmull-Rom curve, as the boards draw it
struct PerpsStoryLine {
    let points: [CGPoint]
    let path: CGPath
    /// The highest point of the curve and its control points, where the area's gradient starts
    let top: CGFloat

    init(prices: [Double], x: CGFloat, width: CGFloat, scale: PerpsStoryPriceScale) {
        let count = prices.count
        let points = prices.enumerated().map { index, price in
            CGPoint(x: x + width * CGFloat(index) / CGFloat(count - 1), y: scale.y(price))
        }
        let path = CGMutablePath()
        path.move(to: points[0])
        var top = points.map(\.y).min() ?? 0
        for index in 0..<(count - 1) {
            let p0 = points[max(index - 1, 0)], p1 = points[index], p2 = points[index + 1], p3 = points[min(index + 2, count - 1)]
            let control1 = CGPoint(x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6)
            let control2 = CGPoint(x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6)
            path.addCurve(to: p2, control1: control1, control2: control2)
            top = min(top, control1.y, control2.y)
        }
        self.points = points
        self.path = path
        self.top = top
    }

    /// The height of the polyline through the points at `x`
    func y(at x: CGFloat) -> CGFloat {
        guard let first = points.first, x > first.x else { return points.first?.y ?? 0 }
        for (start, end) in zip(points, points.dropFirst()) where start.x <= x && x <= end.x {
            return start.y + (end.y - start.y) * (end.x > start.x ? (x - start.x) / (end.x - start.x) : 0)
        }
        return points[points.count - 1].y
    }

    /// The tip's keyframes while the line draws from `start` to `end` with `ease`: 40 moments evenly spaced in time, each
    /// at the eased reveal edge and at the line's height there, so the dot glides instead of jumping point by point
    func tipKeyframes(from start: TimeInterval, to end: TimeInterval, ease: PerpsStoryEase = .draw) -> [PerpsStoryKeyframe] {
        let left = points[0].x, right = points[points.count - 1].x
        return (0...40).map { step in
            let fraction = Double(step) / 40
            let x = left + (right - left) * CGFloat(ease(fraction))
            return PerpsStoryKeyframe(start + (end - start) * fraction, NSValue(cgPoint: CGPoint(x: x, y: y(at: x))))
        }
    }
}

/// Amounts as every platform writes them in the stories: `$96,420`, `+$12.40`, a minus sign for losses
@MainActor enum PerpsStoryFormat {
    private static let formatter: NumberFormatter = {
        let formatter = NumberFormatter()
        formatter.locale = Locale(identifier: "en_US")
        formatter.numberStyle = .decimal
        formatter.roundingMode = .halfEven
        return formatter
    }()

    static func price(_ value: Double) -> String {
        "$" + format(value, fractionDigits: 0)
    }

    static func money(_ value: Double) -> String {
        let amount = "$" + format(abs(value), fractionDigits: 2)
        if value >= 0.005 { return "+" + amount }
        if value <= -0.005 { return "\u{2212}" + amount }
        return "$0.00"
    }

    private static func format(_ value: Double, fractionDigits: Int) -> String {
        formatter.minimumFractionDigits = fractionDigits
        formatter.maximumFractionDigits = fractionDigits
        return formatter.string(from: NSNumber(value: value)) ?? ""
    }
}
