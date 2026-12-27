import UIKit
import WalletContext

private let STORY_CARD_MARGIN: CGFloat = 24
private let STORY_MAXIMUM_HEIGHT: CGFloat = 1080
/// Behind the open stories the screen blurs this much, as the home screen behind an open app
private let BACKDROP_BLUR_RADIUS: CGFloat = 20
/// dims this much
private let BACKDROP_DIM: CGFloat = 0.2
/// and recedes to this scale
private let BACKDROP_SCALE: CGFloat = 0.94

final class StoriesPresentationController: UIPresentationController {
    private(set) var backdrop: StoriesBackdrop?

    override var frameOfPresentedViewInContainerView: CGRect {
        guard let containerView, let controller = presentedViewController as? StoriesViewController else { return .zero }
        return Self.calculateFrame(in: containerView.bounds, safeAreaInsets: containerView.safeAreaInsets,
                                   contentSize: controller.preferredContentSize, isCardLayout: controller.isCardLayout)
    }

    override func presentationTransitionWillBegin() {
        guard let containerView else { return }
        // The screen behind recedes where the stories cover it, and stays in place around a card
        let isCardLayout = (presentedViewController as? StoriesViewController)?.isCardLayout ?? true
        let presenting = presentingViewController.viewIfLoaded.flatMap { view -> UIView? in
            guard !isCardLayout, view.window === containerView.window, !containerView.isDescendant(of: view),
                  view.convert(view.bounds, to: containerView).insetBy(dx: -1, dy: -1).contains(containerView.bounds) else { return nil }
            return view
        }
        backdrop = StoriesBackdrop(in: containerView, presenting: presenting,
                                   presentingRadius: StoriesTransition.deviceCornerRadius(for: containerView))
    }

    override func presentationTransitionDidEnd(_ completed: Bool) {
        if completed {
            // Shown without an animation, the screen behind is at once as the open leaves it
            if (presentedViewController as? StoriesViewController)?.flight == nil {
                backdrop?.show(1)
                backdrop?.settle()
            }
            containerView?.setNeedsLayout()
        } else {
            backdrop?.remove()
            backdrop = nil
        }
    }

    override func dismissalTransitionDidEnd(_ completed: Bool) {
        if completed {
            backdrop?.remove()
            backdrop = nil
        } else {
            backdrop?.show(1)
            backdrop?.settle()
        }
    }

    override func containerViewWillLayoutSubviews() {
        super.containerViewWillLayoutSubviews()
        guard let controller = presentedViewController as? StoriesViewController,
              !controller.isBeingPresented, !controller.isBeingDismissed, controller.flight == nil,
              controller.dismissalWindow == nil, controller.view.transform == .identity else { return }
        controller.view.frame = frameOfPresentedViewInContainerView
        controller.updatePresentationAppearance()
    }

    static func calculateFrame(in bounds: CGRect, safeAreaInsets: UIEdgeInsets,
                               contentSize: CGSize, isCardLayout: Bool) -> CGRect {
        guard isCardLayout else { return bounds }
        let safeFrame = bounds.inset(by: safeAreaInsets)
        let available = safeFrame.insetBy(dx: STORY_CARD_MARGIN, dy: STORY_CARD_MARGIN)
        let aspectRatio = contentSize.width > 0 && contentSize.height > 0 ? contentSize.width / contentSize.height : 9 / 16.0
        let height = max(1, min(STORY_MAXIMUM_HEIGHT, available.height, available.width / aspectRatio))
        let width = height * aspectRatio
        return CGRect(x: safeFrame.midX - width / 2, y: safeFrame.midY - height / 2, width: width, height: height)
    }
}

/// The screen the stories open over, as the home screen behind an opening app: it blurs, dims and recedes as far as the
/// stories have opened, and comes back as they close or are dragged away
@MainActor final class StoriesBackdrop {
    /// A blur whose radius follows the way frame by frame, without the tint of a material
    let blur = BackgroundBlurView(radius: 0)
    let dim = UIView()
    /// The screen's own background across the whole window behind it, so the receding screen shows no dark edge around
    /// it; the blur and the dim go over both
    let fill = UIView()
    /// While motion is reduced, the screen behind only dims
    var isReduced = false
    /// How far the screen behind has gone, from 0 as it is to 1 behind the open stories
    private(set) var progress: CGFloat = 0
    private weak var presenting: UIView?
    private let presentingRadius: CGFloat
    private var presentingStyle: (clips: Bool, radius: CGFloat, curve: CALayerCornerCurve)?

    init(in container: UIView, presenting: UIView?, presentingRadius: CGFloat) {
        self.presenting = presenting
        self.presentingRadius = presentingRadius
        dim.backgroundColor = .black
        dim.alpha = 0
        fill.isUserInteractionEnabled = false
        fill.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        blur.isHidden = true
        for (index, view) in [blur, dim].enumerated() {
            view.frame = container.bounds
            view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            container.insertSubview(view, at: index)
        }
    }

    func show(_ progress: CGFloat) {
        let progress = min(1, max(0, progress))
        self.progress = progress
        dim.alpha = BACKDROP_DIM * progress
        let radius = isReduced ? 0 : BACKDROP_BLUR_RADIUS * progress
        blur.blurRadius = radius
        blur.isHidden = radius <= 0
        recede(isReduced ? 0 : progress)
    }

    /// The stories cover the screen behind, which stops receding unseen and keeps no transform while they show
    func settle() {
        guard let presenting else { return }
        presenting.transform = .identity
        fill.removeFromSuperview()
        if let style = presentingStyle {
            presenting.clipsToBounds = style.clips
            presenting.layer.cornerRadius = style.radius
            presenting.layer.cornerCurve = style.curve
            presentingStyle = nil
        }
    }

    /// Runs `body` with the screen behind at its full size, as it rests, and recedes it again after
    func atRest<T>(_ body: () -> T) -> T {
        guard let presenting, presenting.transform != .identity else { return body() }
        let transform = presenting.transform
        presenting.transform = .identity
        defer { presenting.transform = transform }
        return body()
    }

    func remove() {
        settle()
        fill.removeFromSuperview()
        blur.removeFromSuperview()
        dim.removeFromSuperview()
    }

    private func recede(_ progress: CGFloat) {
        guard let presenting else { return }
        guard progress > 0 else { settle(); return }
        if presentingStyle == nil {
            presentingStyle = (presenting.clipsToBounds, presenting.layer.cornerRadius, presenting.layer.cornerCurve)
            presenting.clipsToBounds = true
            presenting.layer.cornerCurve = .continuous
            presenting.layer.cornerRadius = presentingRadius
            if let parent = presenting.superview {
                fill.frame = parent.bounds
                fill.backgroundColor = Self.background(of: presenting)
                parent.insertSubview(fill, belowSubview: presenting)
            }
        }
        let scale = 1 - (1 - BACKDROP_SCALE) * progress
        presenting.transform = CGAffineTransform(scaleX: scale, y: scale)
    }

    /// The color the screen shows across itself in its current appearance: the first background that fills it, near its
    /// top, or the app's grouped background
    private static func background(of screen: UIView) -> UIColor {
        var level = [screen]
        for _ in 0..<5 {
            for view in level {
                if let color = view.backgroundColor?.resolvedColor(with: view.traitCollection), color.cgColor.alpha > 0.999,
                   view.convert(view.bounds, to: screen).insetBy(dx: -1, dy: -1).contains(screen.bounds) {
                    return color
                }
            }
            level = level.flatMap { $0.subviews.filter { !$0.isHidden } }
        }
        return UIColor.air.groupedBackground.resolvedColor(with: screen.traitCollection)
    }
}
