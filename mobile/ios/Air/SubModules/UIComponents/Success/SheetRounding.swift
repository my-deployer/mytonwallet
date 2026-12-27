import UIKit

/// How the views that hold a sheet, from its own view up to its window, round its corners. One view can round them
/// all, or each corner its own, as a sheet in the middle of the window is held on iOS 26.
struct SheetRounding {
    /// One radius for all the corners, as a layer has: the top left corner's, or the next rounded one's where that one
    /// is square
    let radius: CGFloat
    /// The corners any of the views rounds, or all four when none does, for a rounding measured from the sheet as drawn
    let corners: CACornerMask
    let curve: CALayerCornerCurve

    private typealias Corner = (corner: UIRectCorner, mask: CACornerMask)

    /// The top left corner first
    private static let allCorners: [Corner] = [
        (.topLeft, .layerMinXMinYCorner), (.topRight, .layerMaxXMinYCorner),
        (.bottomLeft, .layerMinXMaxYCorner), (.bottomRight, .layerMaxXMaxYCorner),
    ]

    init(of sheet: UIView) {
        let holders = Array(sequence(first: sheet, next: { $0.superview }).prefix { !($0 is UIWindow) })
        // Each corner as the roundest of the views there rounds it
        let rounded = Self.allCorners.compactMap { corner -> (mask: CACornerMask, radius: CGFloat, curve: CALayerCornerCurve)? in
            let radii = holders.map { (radius: Self.getCornerRadius(of: $0, at: corner), curve: $0.layer.cornerCurve) }
            guard let roundest = radii.max(by: { $0.radius < $1.radius }), roundest.radius > 0 else { return nil }
            return (corner.mask, roundest.radius, roundest.curve)
        }
        radius = rounded.first?.radius ?? 0
        corners = CACornerMask(rounded.isEmpty ? Self.allCorners.map(\.mask) : rounded.map(\.mask))
        curve = rounded.first?.curve ?? .continuous
    }

    /// How round a view draws a corner: its layer's rounding where it masks that corner, or on iOS 26 its corner
    /// configuration's
    private static func getCornerRadius(of view: UIView, at corner: Corner) -> CGFloat {
        let layerRadius = view.layer.maskedCorners.contains(corner.mask) ? view.layer.cornerRadius : 0
        if #available(iOS 26, *) { return max(layerRadius, view.effectiveRadius(corner: corner.corner)) }
        return layerRadius
    }
}
