import Testing
import UIKit
@testable import UIComponents

@MainActor
struct SheetRoundingTests {
    @Test
    func `a sheet in the middle of the window on iOS 26 is rounded at all four corners`() {
        guard #available(iOS 26, *) else { return }
        // As UIKit clips a form sheet on iPad on iOS 26: a view for each corner, which rounds that corner alone
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 1032, height: 1376))
        let container = UIView(frame: CGRect(x: 196, y: 301, width: 640, height: 764))
        window.addSubview(container)
        var holder = container
        for (corner, mask) in [(UIRectCorner.topLeft, CACornerMask.layerMinXMinYCorner), (.bottomLeft, .layerMinXMaxYCorner),
                               (.bottomRight, .layerMaxXMaxYCorner), (.topRight, .layerMaxXMinYCorner)] {
            let view = UIView(frame: container.bounds)
            view.clipsToBounds = true
            view.cornerConfiguration = .corners(
                topLeftRadius: corner == .topLeft ? 32 : nil,
                topRightRadius: corner == .topRight ? 32 : nil,
                bottomLeftRadius: corner == .bottomLeft ? 32 : nil,
                bottomRightRadius: corner == .bottomRight ? 32 : nil
            )
            view.layer.maskedCorners = mask
            holder.addSubview(view)
            holder = view
        }
        let sheet = UIView(frame: container.bounds)
        holder.addSubview(sheet)

        let rounding = SheetRounding(of: sheet)

        #expect(rounding.radius == 32)
        #expect(rounding.corners == [.layerMinXMinYCorner, .layerMaxXMinYCorner, .layerMinXMaxYCorner, .layerMaxXMaxYCorner])
    }

    @Test
    func `a sheet that rounds its top corners alone keeps its bottom corners square`() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let card = UIView(frame: CGRect(x: 0, y: 60, width: 402, height: 814))
        card.clipsToBounds = true
        card.layer.cornerRadius = 10
        card.layer.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
        window.addSubview(card)
        let sheet = UIView(frame: card.bounds)
        card.addSubview(sheet)

        let rounding = SheetRounding(of: sheet)

        #expect(rounding.radius == 10)
        #expect(rounding.corners == [.layerMinXMinYCorner, .layerMaxXMinYCorner])
    }
}
