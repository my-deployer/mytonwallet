import UIKit

/// The source settles from the picture of it the stories closed into with this spring
private let SOURCE_LANDING_RESPONSE: CGFloat = 0.3
private let SOURCE_LANDING_DAMPING: CGFloat = 0.8
/// A narrow source's rim, in points, inside which its interior starts
let PILL_RIM = 2

/// The visible card or button the stories open from and close back into, valid only while it represents the same content.
@MainActor public final class StoriesPresentationSource {
    private weak var view: UIView?
    private let isValid: () -> Bool
    private var prepareForPresentation: (() -> (() -> Void))?
    private var restoreAppearance: (() -> Void)?
    private var hiddenState: Bool?
    private var snapshot: UIView?
    /// The source's place on the screen as it shows at rest, over what is behind it and without the stories, and the
    /// color it shows across its fill there: taken with the source's picture, and kept until the stories close
    private(set) var screenPicture: UIImage?
    private var restingColor: UIColor?
    let cornerRadius: CGFloat
    /// Whether the source stays in place while the stories show, as a button the stories open from rather than a card
    /// they grow out of
    public var keepsViewVisible = false
    /// Whether the view only marks the source's place and draws nothing itself, so it has no picture but the one the
    /// screen showed as the stories opened
    public var isPlace = false
    /// The source's parts, which turn into the stories' page part by part as the stories open out of the source
    public weak var morph: StoriesMorphSource?
    /// Pictures of the source's parts, taken with the source's picture and kept until the stories close
    private(set) var morphPictures: [StoriesMorphPicture]?

    public init(view: UIView, cornerRadius: CGFloat = 26, isValid: @escaping () -> Bool = { true }) {
        self.view = view
        self.cornerRadius = cornerRadius
        self.isValid = isValid
    }

    public convenience init(view: UIView, cornerRadius: CGFloat = 26, prepareForPresentation: @escaping () -> (() -> Void),
                            isValid: @escaping () -> Bool = { true }) {
        self.init(view: view, cornerRadius: cornerRadius, isValid: isValid)
        self.prepareForPresentation = prepareForPresentation
    }

    struct Anchor {
        let view: UIView
        let frame: CGRect
        /// Where the stories show, which pictures of the screen leave out
        let container: UIView
    }

    func resolve(in container: UIView) -> Anchor? {
        guard isValid(), let view, !view.isHidden || hiddenState != nil,
              let window = view.window, window === container.window, !view.bounds.isEmpty,
              view.convert(view.bounds, to: window).intersects(window.bounds) else { return nil }
        if hiddenState == nil, restoreAppearance == nil { restoreAppearance = prepareForPresentation?() }
        return .init(view: view, frame: view.convert(view.bounds, to: container), container: container)
    }

    /// The source as it shows, which the stories grow out of and land back into. Once the stories have hidden the
    /// source, its picture is the one taken as they hid it.
    func makeSnapshot(_ anchor: Anchor) -> UIView? {
        guard isValid(), view === anchor.view else { return nil }
        if let hiddenState, let snapshot {
            guard !isPlace, snapshot.bounds.size != anchor.view.bounds.size else { return snapshot }
            // A source that has changed its size under the stories, as a banner does as an iPad turns, is pictured anew
            // as it stands now, its own layers drawn, since the screen hasn't shown it since. Its parts' pictures, which
            // only the screen draws with their glass, are dropped, so the stories close into it whole. So is the screen's
            // picture of it at rest, of its old size, which the window would show in its place.
            let isHidden = anchor.view.isHidden
            anchor.view.isHidden = hiddenState
            defer { anchor.view.isHidden = isHidden }
            let picture = Self.picture(of: anchor.view, isOnScreen: false)
            self.snapshot = picture
            morphPictures = nil
            screenPicture = nil
            restingColor = nil
            return picture
        }
        return takePictures(anchor)
    }

    /// Hides the source under the stories, unless it stays in place under them, as a button they open from does, and
    /// isn't `evenIfKept`
    func hide(_ anchor: Anchor, evenIfKept: Bool = false) {
        guard isValid(), view === anchor.view else { return }
        if hiddenState == nil {
            // The picture is taken while the source still shows, whatever hides it first
            if snapshot == nil { takePictures(anchor) }
            hiddenState = anchor.view.isHidden
        }
        if !keepsViewVisible || evenIfKept { anchor.view.isHidden = true }
        restoreAppearance?()
        restoreAppearance = nil
    }

    /// Shows a source that stays in place under the stories again, once they cover it, keeping its pictures for the
    /// close
    func reveal() {
        guard keepsViewVisible, isValid(), let hiddenState else { return }
        view?.isHidden = hiddenState
    }

    /// Takes the source's picture, and its place on the screen with the color it shows there, as it rests before the
    /// stories open over it
    @discardableResult
    private func takePictures(_ anchor: Anchor) -> UIView {
        let picture = Self.picture(of: anchor.view)
        snapshot = picture
        morphPictures = morph?.morphPictures(in: anchor.view)
        screenPicture = Self.screenPicture(of: anchor.view, cornerRadius: cornerRadius, without: anchor.container)
        restingColor = (screenPicture?.cgImage).flatMap { Self.color(in: $0, of: anchor.view, cornerRadius: cornerRadius, over: .black) }
        return picture
    }

    /// The color the source shows across its interior, as the screen showed it at rest; or, without a picture of the
    /// screen, its picture there over the background it sits on
    func fillColor(_ anchor: Anchor, picture: UIView) -> UIColor? {
        if let restingColor { return restingColor }
        let view = anchor.view
        guard let image = (picture as? UIImageView)?.image?.cgImage else { return nil }
        let behind = sequence(first: view, next: \.superview).dropFirst()
            .compactMap { $0.backgroundColor?.resolvedColor(with: $0.traitCollection) }
            .first { $0.cgColor.alpha > 0.999 } ?? UIColor.systemBackground.resolvedColor(with: view.traitCollection)
        return Self.color(in: image, of: view, cornerRadius: cornerRadius, over: behind)
    }

    /// The color a picture of `view` shows across its interior, over `behind` where it is translucent, opaque: the color
    /// most of the interior shows, inside its rounded ends and its rim, so neither the label nor the edges count
    private static func color(in image: CGImage, of view: UIView, cornerRadius: CGFloat, over behind: UIColor) -> UIColor? {
        let size = view.bounds.size
        let width = Int(size.width.rounded(.up)), height = Int(size.height.rounded(.up))
        guard width > 0, height > 0, let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        // The picture drawn a pixel a point, over what is behind it
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let isDrawn = pixels.withUnsafeMutableBytes { bytes -> Bool in
            guard let context = CGContext(data: bytes.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                          space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.setFillColor(behind.cgColor)
            context.fill(CGRect(x: 0, y: 0, width: width, height: height))
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard isDrawn else { return nil }
        // Counted by colors a sixteenth apart, the interior's most frequent one, averaged
        let ends = Int(min(cornerRadius, size.height / 2, size.width / 2).rounded(.up)) + 1, rim = PILL_RIM + 1
        var groups: [Int: (count: Int, red: Int, green: Int, blue: Int)] = [:]
        for y in rim..<max(rim, height - rim) {
            for x in ends..<max(ends, width - ends) {
                let index = (y * width + x) * 4
                let (red, green, blue) = (Int(pixels[index]), Int(pixels[index + 1]), Int(pixels[index + 2]))
                let key = (red >> 4) << 8 | (green >> 4) << 4 | blue >> 4
                let group = groups[key] ?? (0, 0, 0, 0)
                groups[key] = (group.count + 1, group.red + red, group.green + green, group.blue + blue)
            }
        }
        guard let most = groups.values.max(by: { $0.count < $1.count }) else { return nil }
        let count = CGFloat(most.count) * 255
        return UIColor(red: CGFloat(most.red) / count, green: CGFloat(most.green) / count, blue: CGFloat(most.blue) / count, alpha: 1)
    }

    /// The source as the screen shows it, cut to its own rounded shape: drawn from the screen it is on rather than from
    /// the window, so neither the stories nor the screen's blur and dim behind them ever show in it, and clear outside
    /// its corners, so only the source shows; `nil` when the source has no screen around it
    private static func screenPicture(of view: UIView, cornerRadius: CGFloat, without container: UIView) -> UIImage? {
        var screen = view
        while let parent = screen.superview, !container.isDescendant(of: parent) { screen = parent }
        guard screen !== view else { return nil }
        let place = view.convert(view.bounds, to: screen)
        let format = UIGraphicsImageRendererFormat.preferred()
        format.opaque = false
        return UIGraphicsImageRenderer(bounds: place, format: format).image { context in
            UIBezierPath(roundedRect: place, cornerRadius: min(cornerRadius, place.height / 2, place.width / 2)).addClip()
            if !screen.drawHierarchy(in: screen.bounds, afterScreenUpdates: false) {
                screen.layer.render(in: context.cgContext)
            }
        }
    }

    /// A bitmap keeps the picture independent of live content in the window, and the drawn hierarchy keeps its glass
    /// The view's picture: as the screen last showed it when `isOnScreen`, else its layers as they stand
    private static func picture(of view: UIView, isOnScreen: Bool = true) -> UIView {
        let image = UIGraphicsImageRenderer(bounds: view.bounds).image { context in
            if !isOnScreen || !view.drawHierarchy(in: view.bounds, afterScreenUpdates: false) {
                view.layer.render(in: context.cgContext)
            }
        }
        return UIImageView(image: image)
    }

    /// Shows the source again. Landing, it starts where it stands, `scale` times its size, as the picture the stories
    /// closed into, and settles quickly, as an app's icon does when the app closes into it. From a flung close, it goes
    /// on with the window's `spring` and with its scale's `velocity`, per second: it grows back from below its size after
    /// a flick, and settles from above after a gentle swipe.
    func restore(landingFrom scale: CGFloat? = nil, velocity: CGFloat = 0, spring: StoriesSpring? = nil) {
        defer { hiddenState = nil; snapshot = nil; morphPictures = nil; screenPicture = nil; restingColor = nil; restoreAppearance = nil }
        guard isValid() else { return }
        restoreAppearance?()
        if let hiddenState { view?.isHidden = hiddenState }
        guard let scale, let view, !view.isHidden, view.window != nil else { return }
        let resting = view.transform
        view.transform = resting.concatenating(CGAffineTransform(scaleX: scale, y: scale))
        // Unless it goes on with the window's spring, a spring with a 0.3 s response and a 0.8 damping ratio, which
        // settles at once rather than staying enlarged
        let response = spring.map { CGFloat($0.response) } ?? SOURCE_LANDING_RESPONSE
        let damping = spring.map { CGFloat($0.damping) } ?? SOURCE_LANDING_DAMPING
        let omega = 2 * CGFloat.pi / response
        // The animator counts speed in shares of the way to the source's size per second
        let share = abs(1 - scale) > 0.001 ? velocity / (1 - scale) : 0
        let timing = UISpringTimingParameters(mass: 1, stiffness: omega * omega, damping: 2 * damping * omega,
                                              initialVelocity: CGVector(dx: share, dy: share))
        let animator = UIViewPropertyAnimator(duration: 0, timingParameters: timing)
        animator.addAnimations { view.transform = resting }
        animator.startAnimation()
    }
}
