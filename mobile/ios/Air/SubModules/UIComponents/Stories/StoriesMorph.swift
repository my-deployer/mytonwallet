import UIKit

// A source drawn of parts turns into the stories' page part by part as the window flies, and back. The source's
// background fills the window and fades into the story's. Each part goes on the screen, on a straight way however the
// window moves and tilts around it, to the place and the size of the story's part of the same name, only ever forward
// along the window's way:
// - a text changes its font size and gives way to the story's text, which comes in once it has gone;
// - the close button crossfades into the story's;
// - the card stays whole as it goes, growing into the story's card. Once the window has opened, it gives way to the
//   story's card, which on the way back turns into it.
// Parts without a counterpart go along with the nearest part that has one and fade out first.

/// Along the way from the source to the story, the source's texts go out first and the story's content comes in after
/// them. The parts without a counterpart go out before both, and the background fades over most of the way.
private let SOURCE_TEXT_FADE: (start: CGFloat, end: CGFloat) = (0.05, 0.42)
private let STORY_CONTENT_FADE: (start: CGFloat, end: CGFloat) = (0.42, 0.8)
private let UNMATCHED_FADE: (start: CGFloat, end: CGFloat) = (0, 0.3)
private let BACKGROUND_FADE: (start: CGFloat, end: CGFloat) = (0.1, 0.9)
/// Closing, the source's card keeps the story's card's size over the start of the way
private let CARD_HANDOVER: (start: CGFloat, end: CGFloat) = (0.94, 1)
/// Closing, the source's card comes over the story's over this part of the way, both in one shape, so the story's card,
/// however it has moved on, turns into the source's
private let CARD_CROSSFADE: (start: CGFloat, end: CGFloat) = (0.45, 0.95)
/// After the window has opened, the source's card gives way to the story's over this long
private let CARD_LEAVE_DURATION: TimeInterval = 0.25

/// A part of a source drawn of parts, and of the stories' page that it turns into
public enum StoryPartName: String, CaseIterable, Sendable {
    case background, pattern, card, title, body, button, close

    fileprivate enum Kind { case card, text, icon }

    /// How the part turns into its counterpart in the story, or `nil` for a part that has none
    fileprivate var kind: Kind? {
        switch self {
        case .card: .card
        case .title, .body: .text
        case .close: .icon
        case .background, .pattern, .button: nil
        }
    }
}

/// A picture of one of the source's parts as the source shows it
public struct StoriesMorphPicture {
    public let name: StoryPartName
    /// What shows of the part, in the source's own space: a text's lines alone
    public let frame: CGRect
    public let image: UIImage
    /// A text's font size, in the source's points
    public let fontSize: CGFloat?

    public init(name: StoryPartName, frame: CGRect, image: UIImage, fontSize: CGFloat? = nil) {
        self.name = name
        self.frame = frame
        self.image = image
        self.fontSize = fontSize
    }
}

/// A copy of the source's card that grows into the story's card
@MainActor public protocol StoriesMorphCard: AnyObject {
    var view: UIView { get }
    /// Where the card stands in the source's own space, beyond the source's edges too
    var frame: CGRect { get }
    /// Draws the card `share` of the way grown into the story's card, `size` large in its own points, a point of its own
    /// to a point of its view, and gives the size it has then, in its own points
    func grow(_ share: CGFloat, toward size: CGSize) -> CGSize
    /// Shows or hides the card's shadow. It casts one only while the story's card doesn't show, which casts its own, so
    /// the two never darken what is around them together.
    func showShadow(_ isShown: Bool)
}

public extension StoriesMorphCard {
    func showShadow(_ isShown: Bool) {}
}

/// A source drawn of parts, which the stories' page takes apart and builds again as the stories open out of it
@MainActor public protocol StoriesMorphSource: AnyObject {
    /// Pictures of the source's parts but its card as they show now in `view`, the source's own view
    func morphPictures(in view: UIView) -> [StoriesMorphPicture]
    /// A copy of the source's card as it shows in `view`, which grows into the story's card
    func makeMorphCard(in view: UIView) -> StoriesMorphCard?
}

public extension UILabel {
    /// What shows of the label's text, its lines alone, in its own space, as its paragraph aligns them
    var storiesTextRect: CGRect {
        let size = textRect(forBounds: bounds, limitedToNumberOfLines: numberOfLines).size
        let paragraph = attributedText.flatMap { $0.length > 0 ? $0.attribute(.paragraphStyle, at: 0, effectiveRange: nil) : nil }
            as? NSParagraphStyle
        let alignment = paragraph?.alignment ?? textAlignment
        let isRTL = effectiveUserInterfaceLayoutDirection == .rightToLeft
        let x: CGFloat
        switch alignment {
        case .center: x = (bounds.width - size.width) / 2
        case .right: x = bounds.width - size.width
        case .natural, .justified: x = isRTL ? bounds.width - size.width : 0
        default: x = 0
        }
        return CGRect(x: x, y: (bounds.height - size.height) / 2, width: size.width, height: size.height)
    }

    /// The point size of the label's first character's font
    var storiesFontSize: CGFloat {
        let font = attributedText.flatMap { $0.length > 0 ? $0.attribute(.font, at: 0, effectiveRange: nil) : nil } as? UIFont
        return (font ?? self.font)?.pointSize ?? 17
    }
}

/// How the window carries the story's own space onto the screen now
struct StoriesMorphMapping {
    let toScreen: (CGPoint) -> CGPoint
    let toStory: (CGPoint) -> CGPoint

    /// How many points of the screen a point of the story takes across and down at `point` of the story
    func localScale(at point: CGPoint) -> (across: CGFloat, down: CGFloat, area: CGFloat) {
        let origin = toScreen(point)
        let across = toScreen(CGPoint(x: point.x + 1, y: point.y)), down = toScreen(CGPoint(x: point.x, y: point.y + 1))
        let a = CGPoint(x: across.x - origin.x, y: across.y - origin.y), d = CGPoint(x: down.x - origin.x, y: down.y - origin.y)
        return (max(0.0001, hypot(a.x, a.y)), max(0.0001, hypot(d.x, d.y)), max(0.0001, abs(a.x * d.y - a.y * d.x).squareRoot()))
    }
}

/// The source's parts and their counterparts in the story, which a window's flight carries between them
@MainActor final class StoriesMorph {
    /// A part of the story that a source's part turns into, as it stands in the story at rest
    @MainActor struct Target {
        let view: UIView
        /// What shows of it, in the story's own space
        let rect: CGRect
        /// The size of what shows of it, in its own space
        let shownSize: CGSize
        /// The view's middle, in the story's own space
        let viewCenter: CGPoint
        /// How many points of the story a point of the view's superview takes
        let parentScale: CGFloat
        /// How much larger than its own size the view shows, across and down, by a transform of its own, such as a page's
        /// slow zoom, which the morph keeps as it takes the view over
        let ownScale: CGSize
        let fontSize: CGFloat?
        /// Whether it looks as its counterpart in the source does, so the source's part can cover it at once rather than
        /// turn into it
        let isLikeSource: Bool
        /// The views between it and the story that cut what they hold off at their edges, as the copy's scroll view does,
        /// which let it out while it moves
        let clippingAncestors: [UIView]
        /// What the page shows on it from outside it, which goes along with it
        let companions: [Companion]
        /// How opaque it shows, as a tile still fading in shows partly, which it keeps while it shows
        let opacity: CGFloat

        /// `view`'s `shown` part, in its own space, as it stands in `story`: as the screen shows it, its animations and
        /// all, if `isPresented`, with the `companions` that go along with it
        init(view: UIView, shown: CGRect, in story: UIView, fontSize: CGFloat? = nil, isLikeSource: Bool = true,
             companions: [StoryPartCompanion] = [], isPresented: Bool = false) {
            self.view = view
            self.fontSize = fontSize
            self.isLikeSource = isLikeSource
            self.companions = companions.map { Companion($0, in: story, isPresented: isPresented) }
            // The views around the part and its companions: a view's own, past its own view, and a bare layer's, from
            // the view that holds it
            var clipping: [UIView] = []
            for start in [view.layer] + companions.map(\.layer) {
                var owner = start.delegate as? UIView, layer = start.superlayer
                while owner == nil, let current = layer {
                    owner = current.delegate as? UIView
                    layer = current.superlayer
                }
                var ancestor = owner === view || owner?.layer === start ? owner?.superview : owner
                while let current = ancestor, current !== story {
                    if current.clipsToBounds, !clipping.contains(where: { $0 === current }) { clipping.append(current) }
                    ancestor = current.superview
                }
            }
            clippingAncestors = clipping
            let (layer, storyLayer, parent) = Self.layers(of: view, in: story, isPresented: isPresented)
            rect = layer.convert(shown, to: storyLayer)
            shownSize = shown.size
            opacity = CGFloat(layer.opacity)
            viewCenter = layer.convert(CGPoint(x: layer.bounds.midX, y: layer.bounds.midY), to: storyLayer)
            parentScale = Self.scale(of: parent, in: storyLayer)
            ownScale = CGSize(width: shown.width > 0 ? rect.width / (shown.width * parentScale) : 1,
                              height: shown.height > 0 ? rect.height / (shown.height * parentScale) : 1)
        }

        /// `view`'s layer, the story's and the view's superview's: as the screen shows them if `isPresented`
        fileprivate static func layers(of view: UIView, in story: UIView, isPresented: Bool) -> (CALayer, CALayer, CALayer?) {
            layers(of: view.layer, in: story, isPresented: isPresented)
        }

        /// `layer`, the story's and `layer`'s superlayer: as the screen shows them if `isPresented`
        fileprivate static func layers(of layer: CALayer, in story: UIView, isPresented: Bool) -> (CALayer, CALayer, CALayer?) {
            if isPresented, let presented = layer.presentation(), let presentedStory = story.layer.presentation() {
                return (presented, presentedStory, layer.superlayer?.presentation())
            }
            return (layer, story.layer, layer.superlayer)
        }

        /// How many points of the story a point of `parent` takes
        fileprivate static func scale(of parent: CALayer?, in storyLayer: CALayer) -> CGFloat {
            let unit = parent.map { $0.convert(CGRect(x: 0, y: 0, width: 100, height: 0), to: storyLayer).width / 100 } ?? 1
            return unit > 0 ? unit : 1
        }
    }

    /// What the page shows with a part from outside the part, as it stands in the story at rest
    @MainActor struct Companion {
        let layer: CALayer
        let visibility: StoryPartCompanion.Visibility
        /// Its anchor, which it scales about, in the story's own space
        let center: CGPoint
        /// How many points of the story a point of its superlayer takes
        let parentScale: CGFloat
        /// Its own transform and opacity at rest, as the screen shows them if measured so, which it gets back
        let transform: CGAffineTransform
        let opacity: Float

        init(_ companion: StoryPartCompanion, in story: UIView, isPresented: Bool) {
            layer = companion.layer
            visibility = companion.visibility
            let (shown, storyLayer, parent) = Target.layers(of: companion.layer, in: story, isPresented: isPresented)
            let anchor = CGPoint(x: shown.bounds.minX + shown.bounds.width * shown.anchorPoint.x,
                                 y: shown.bounds.minY + shown.bounds.height * shown.anchorPoint.y)
            center = shown.convert(anchor, to: storyLayer)
            parentScale = Target.scale(of: parent, in: storyLayer)
            transform = shown.affineTransform()
            opacity = shown.opacity
        }

        /// Sets its transform and opacity at once, without the implicit animation a bare layer would run
        func show(transform: CGAffineTransform? = nil, opacity: Float? = nil) {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            if let transform { layer.setAffineTransform(transform) }
            if let opacity { layer.opacity = opacity }
            CATransaction.commit()
        }
    }

    private final class Part {
        let name: StoryPartName
        /// The source's part, in the source's picture
        let copy: UIView
        /// What shows of it in the source's own space
        let from: CGRect
        let fontSize: CGFloat?
        let target: Target?
        /// The part with a counterpart that a part without one goes along with
        weak var leader: Part?
        /// Where the story's part stood on the screen as the window started closing
        var closingFrom: CGRect?
        /// Where the part stands on the screen now and stood in the source, and how much it has grown since
        var placed: (center: CGPoint, sourceCenter: CGPoint, growth: CGFloat)?

        init(name: StoryPartName, copy: UIView, from: CGRect, fontSize: CGFloat?, target: Target?) {
            self.name = name
            self.copy = copy
            self.from = from
            self.fontSize = fontSize
            self.target = target
        }
    }

    /// Holds the source's picture in the story's own space, laid over the story
    let container = UIView()
    private let background: UIImageView?
    private let card: StoriesMorphCard?
    /// The card's own size in the source, in its own points
    private let cardSize: CGSize
    private let parts: [Part]
    /// The views that cut the story's parts off at rest, which let them out until the parts are back in place
    private let unclipped: [UIView]
    /// The source's own size
    private let sourceSize: CGSize
    /// The way the window goes now and how far the parts have gone along it, which they never go back on
    private var leg: (isOpening: Bool, progress: CGFloat)?
    /// A close has turned the open back on its way, so the parts go back the way they came, the source's card all along
    private var isTurnedBack = false
    /// The window has opened, and the source's card gives way to the story's
    private(set) var hasLanded = false

    /// The source's `pictures` and `card` copy, the source `sourceSize` large, and their counterparts among `targets`
    init(pictures: [StoriesMorphPicture], card: StoriesMorphCard?, sourceSize: CGSize, targets: [StoryPartName: Target]) {
        var background: UIImageView?
        var parts: [Part] = []
        let cardSize = card?.grow(0, toward: .zero) ?? .zero
        for picture in pictures {
            let view = UIImageView(image: picture.image)
            view.bounds = CGRect(origin: .zero, size: picture.frame.size)
            if picture.name == .background {
                background = view
                continue
            }
            let target = picture.name.kind == nil ? nil : targets[picture.name]
            parts.append(Part(name: picture.name, copy: view, from: picture.frame, fontSize: picture.fontSize, target: target))
        }
        if let card {
            card.view.bounds = CGRect(origin: .zero, size: cardSize)
            parts.append(Part(name: .card, copy: card.view, from: card.frame, fontSize: nil, target: targets[.card]))
        }
        // The texts go over the card on their ways
        let order: [StoryPartName] = [.background, .pattern, .card, .button, .close, .title, .body]
        parts.sort { (order.firstIndex(of: $0.name) ?? 0) < (order.firstIndex(of: $1.name) ?? 0) }
        let matched = parts.filter { $0.target != nil }
        for part in parts where part.target == nil {
            part.leader = Self.nearest(to: part, among: matched)
        }
        self.sourceSize = sourceSize
        self.card = card
        self.cardSize = cardSize
        self.background = background
        self.parts = parts
        var unclipped: [UIView] = []
        for ancestor in parts.flatMap({ $0.target?.clippingAncestors ?? [] }) where !unclipped.contains(where: { $0 === ancestor }) {
            ancestor.clipsToBounds = false
            unclipped.append(ancestor)
        }
        self.unclipped = unclipped
        // The morph moves the story's parts by their transforms, and shows the page's card and what fades along with it by
        // their opacity, which an animation of a page's own would override, as the finale's tiles fade in by theirs. The
        // texts keep theirs, as the morph leaves their opacity alone.
        let moved = parts.compactMap { part in part.target.map { ($0, part.name.kind == .card && card != nil) } }
            .flatMap { target, isFaded in
                [(target.view.layer, isFaded)] + target.companions.map { ($0.layer, isFaded && $0.visibility != .unchanged) }
            }
        for (layer, isFaded) in moved {
            for key in layer.animationKeys() ?? [] {
                guard let keyPath = (layer.animation(forKey: key) as? CAPropertyAnimation)?.keyPath,
                      keyPath.hasPrefix("transform") || (isFaded && keyPath == "opacity") else { continue }
                layer.removeAnimation(forKey: key)
            }
        }
        container.isUserInteractionEnabled = false
        container.accessibilityElementsHidden = true
        if let background { container.addSubview(background) }
        for part in parts { container.addSubview(part.copy) }
    }

    /// Draws the morph `progress` along the way, from 0 at the source to 1 open, with the source at `sourceRect` on the
    /// screen and the story at rest at `restFrame`, in a window that shows `visible` of the story's own space, which
    /// `mapping` carries onto the screen. Returns how much of the story's content shows.
    func apply(progress: Double, isOpening: Bool, sourceRect: CGRect, restFrame: CGRect, storyWidth: CGFloat, visible: CGRect,
               mapping: StoriesMorphMapping) -> CGFloat {
        // The parts go only forward along the way, where the window's springs carry it a little past its end and back
        let t = CGFloat(min(1, max(0, progress)))
        if leg?.isOpening != isOpening {
            // Only an open cut short turns back, even once the springs have carried the way to its end while the window
            // still settles; a window that has opened closes from where the story's parts stand
            isTurnedBack = !isOpening && leg?.isOpening == true && !hasLanded
            leg = (isOpening, t)
            if isTurnedBack {
                for part in parts { part.closingFrom = nil }
            } else if !isOpening {
                // Closing from wherever the story's parts stand, as a drag left them
                for part in parts {
                    guard let target = part.target else { continue }
                    let center = CGPoint(x: target.rect.midX, y: target.rect.midY)
                    let scale = mapping.localScale(at: center).area, screen = mapping.toScreen(center)
                    part.closingFrom = CGRect(x: screen.x - target.rect.width * scale / 2, y: screen.y - target.rect.height * scale / 2,
                                              width: target.rect.width * scale, height: target.rect.height * scale)
                }
            }
        }
        let way = isOpening ? max(leg?.progress ?? t, t) : min(leg?.progress ?? t, t)
        leg = (isOpening, way)
        let contentShare = Self.smoothStep(STORY_CONTENT_FADE, way)
        let backgroundShare = Self.smoothStep(BACKGROUND_FADE, t)
        let sourceScale = sourceRect.width / max(1, sourceSize.width)
        let toSource = { (rect: CGRect) in
            CGRect(x: sourceRect.minX + rect.minX * sourceScale, y: sourceRect.minY + rect.minY * sourceScale,
                   width: rect.width * sourceScale, height: rect.height * sourceScale)
        }
        let restScale = restFrame.width / max(1, storyWidth)
        let toStory = { (part: Part, rect: CGRect) -> CGRect in
            if !isOpening, let closingFrom = part.closingFrom { return closingFrom }
            return CGRect(x: restFrame.minX + rect.minX * restScale, y: restFrame.minY + rect.minY * restScale,
                          width: rect.width * restScale, height: rect.height * restScale)
        }

        // The source's background fills the window
        if let background {
            background.bounds = CGRect(origin: .zero, size: visible.size)
            background.center = CGPoint(x: visible.midX, y: visible.midY)
            background.alpha = 1 - backgroundShare
        }

        for part in parts {
            guard let target = part.target, let kind = part.name.kind else { continue }
            let sourceShown = toSource(part.from), storyShown = toStory(part, target.rect)
            let sourceCenter = Self.center(sourceShown), storyCenter = Self.center(storyShown)
            var center = Self.lerp(sourceCenter, storyCenter, way)
            if part.name == .close {
                center = Self.cornerCenter(source: sourceRect, sourceShown: sourceShown, storyShown: target.rect, storyWidth: storyWidth,
                                           way: way, visible: visible, mapping: mapping)
            }
            switch kind {
            case .card:
                guard let card else { continue }
                // Screen points to the card's own point, the card's middle, and how far it has grown, its own size growing
                // with it: opening, the source's card covers the story's, which looks as it does, at the story's card's
                // size, and gives way to it once the window has opened. Closing, or opening into a card unlike it, the
                // story's card turns into the source's: both take one shape all the way, and the source's comes over the
                // story's over much of the way, as the story's card has moved on from how the source's looks.
                let storyOwn = target.shownSize
                let sourceUnit = sourceShown.width / max(1, cardSize.width), storyUnit = storyShown.width / max(1, storyOwn.width)
                let unit = sourceUnit + (storyUnit - sourceUnit) * way
                let growth = isOpening || isTurnedBack ? way : min(1, max(0, way / CARD_HANDOVER.start))
                let own = card.grow(growth, toward: storyOwn)
                let isAlongOpen = isOpening || isTurnedBack
                let copyShare = isAlongOpen ? 1 : 1 - Self.smoothStep(CARD_CROSSFADE, way)
                if isAlongOpen && target.isLikeSource {
                    placeStory(target, center: center, width: storyOwn.width * unit, mapping: mapping)
                } else {
                    placeStory(target, center: center, width: own.width * unit, height: own.height * unit, mapping: mapping)
                }
                // The page's card shows as the screen showed it, partly while it still faded in, until the source's card
                // covers it
                let isStoryShown = !(isOpening || isTurnedBack ? !hasLanded : copyShare >= 1)
                target.view.alpha = isStoryShown ? target.opacity : 0
                card.showShadow(!isStoryShown)
                // What the page shows with the card from outside it: as the card does, or, lying on the card or across its
                // edge, where the source's card leaves it uncovered, fading as the source's card comes over
                let uncoveredShare = isOpening || isTurnedBack ? (hasLanded ? 1 : 0) : 1 - copyShare
                for companion in target.companions {
                    switch companion.visibility {
                    case .unchanged: break
                    case .withPart: companion.show(opacity: isStoryShown ? companion.opacity : 0)
                    case .withPartsContent: companion.show(opacity: companion.opacity * Float(uncoveredShare))
                    }
                }
                card.view.bounds = CGRect(origin: .zero, size: own)
                place(card.view, center: center, width: own.width * unit, mapping: mapping)
                card.view.alpha = copyShare
                part.placed = (center, sourceCenter, unit / max(0.0001, sourceUnit))
            case .text, .icon:
                // A text goes from the source's font size to the story's, which the source's text keeps, and the close
                // button from the source's size to the story's
                let sourceScale: CGFloat
                if kind == .text, let from = part.fontSize, let to = target.fontSize {
                    let sourceFont = from * sourceShown.width / max(1, part.from.width)
                    let storyFont = to * storyShown.width / max(1, target.rect.width)
                    sourceScale = sourceFont / max(0.0001, storyFont)
                } else {
                    sourceScale = sourceShown.width / max(1, storyShown.width)
                }
                let storyScale = sourceScale + (1 - sourceScale) * way
                let width = storyShown.width * storyScale
                placeStory(target, center: center, width: width, mapping: mapping)
                let copyWidth = kind == .text ? sourceShown.width * storyScale / max(0.0001, sourceScale) : width
                place(part.copy, center: center, width: copyWidth, mapping: mapping)
                part.copy.alpha = kind == .text ? 1 - Self.smoothStep(SOURCE_TEXT_FADE, way) : 1 - contentShare
                part.placed = (center, sourceCenter, storyScale / max(0.0001, sourceScale))
            }
        }

        // The parts without a counterpart keep their places against the nearest part that has one
        for part in parts where part.target == nil {
            let sourceShown = toSource(part.from)
            let sourceCenter = Self.center(sourceShown)
            let lead = part.leader?.placed
            let growth = lead?.growth ?? 1
            let center = lead.map {
                CGPoint(x: $0.center.x + (sourceCenter.x - $0.sourceCenter.x) * growth, y: $0.center.y + (sourceCenter.y - $0.sourceCenter.y) * growth)
            } ?? sourceCenter
            place(part.copy, center: center, width: sourceShown.width * growth, mapping: mapping)
            part.copy.alpha = 1 - Self.smoothStep(UNMATCHED_FADE, way)
        }
        return contentShare
    }

    /// Gives the story's parts their own places and looks back
    func releaseStoryParts() {
        for part in parts {
            guard let target = part.target else { continue }
            target.view.transform = .identity
            target.view.alpha = 1
            for companion in target.companions { companion.show(transform: companion.transform, opacity: companion.opacity) }
        }
        for ancestor in unclipped { ancestor.clipsToBounds = true }
    }

    /// The window has opened into `story`: the parts are where the story's stand, and what is left of the source's
    /// picture, its card, fades out over the story, laid over it in its own space, and is gone. Gives the picture while it
    /// fades.
    func leave(into story: UIView) -> UIView {
        hasLanded = true
        releaseStoryParts()
        // The story's card shows under the copy now, its own shadow and all
        card?.showShadow(false)
        UIView.performWithoutAnimation {
            container.transform = .identity
            container.frame = story.bounds
            story.addSubview(container)
        }
        let container = container
        UIView.animate(withDuration: CARD_LEAVE_DURATION, delay: 0, options: [.curveEaseInOut, .beginFromCurrentState]) {
            container.alpha = 0
        } completion: { _ in
            container.removeFromSuperview()
        }
        return container
    }

    /// Moves and scales `view`, a part of the source's picture standing in the story's own space, so that it shows
    /// `width` wide on the screen in its own proportions, with its middle at `center` on the screen. The window stretches
    /// what it carries unevenly, which the view's scale undoes across and down, so that only its slant stays.
    private func place(_ view: UIView, center: CGPoint, width: CGFloat, mapping: StoriesMorphMapping) {
        let size = view.bounds.size
        guard size.width > 0, size.height > 0 else { return }
        let at = mapping.toStory(center)
        let local = mapping.localScale(at: at)
        view.center = at
        view.transform = CGAffineTransform(scaleX: width / local.across / size.width,
                                           y: width * size.height / size.width / local.down / size.height)
    }

    /// Moves and scales the story's part so that what shows of it stands as `place` would stand a picture of it, `height`
    /// tall if given, or in its own shape
    private func placeStory(_ target: Target, center: CGPoint, width: CGFloat, height: CGFloat? = nil,
                            mapping: StoriesMorphMapping) {
        let rect = target.rect
        guard rect.width > 0, rect.height > 0 else { return }
        let at = mapping.toStory(center)
        let local = mapping.localScale(at: at)
        let scaleX = width / local.across / rect.width * target.ownScale.width
        let scaleY = (height ?? width * rect.height / rect.width) / local.down / rect.height * target.ownScale.height
        // How much the view grows from how it stands at rest, its own zoom aside
        let growth = CGSize(width: scaleX / target.ownScale.width, height: scaleY / target.ownScale.height)
        // The view scales about its middle, which what shows of it may stand off, by as much as it stands off at rest,
        // its own zoom in it, grown
        let offset = CGPoint(x: rect.midX - target.viewCenter.x, y: rect.midY - target.viewCenter.y)
        let shift = CGPoint(x: at.x - target.viewCenter.x - offset.x * growth.width,
                            y: at.y - target.viewCenter.y - offset.y * growth.height)
        target.view.transform = CGAffineTransform(translationX: shift.x / target.parentScale, y: shift.y / target.parentScale)
            .scaledBy(x: scaleX, y: scaleY)
        // A companion moves and grows as the part's points around it do, on top of its own transform at rest
        for companion in target.companions {
            let goal = CGPoint(x: target.viewCenter.x + shift.x + (companion.center.x - target.viewCenter.x) * growth.width,
                               y: target.viewCenter.y + shift.y + (companion.center.y - target.viewCenter.y) * growth.height)
            var transform = companion.transform
            transform.a *= growth.width
            transform.c *= growth.width
            transform.b *= growth.height
            transform.d *= growth.height
            transform.tx += (goal.x - companion.center.x) / companion.parentScale
            transform.ty += (goal.y - companion.center.y) / companion.parentScale
            companion.show(transform: transform)
        }
    }

    /// Where a close button stands on the screen `way` along: it keeps to the window's corner nearest to it, as the
    /// source's and the story's each keep to theirs, standing off it as far as the source's does on the source, in
    /// screen points, and as far as the story's does in the story once open, so it never leaves the window's corner as
    /// the corners lead or trail. The story's `storyShown` is in its own space, which `storyWidth` is wide.
    private static func cornerCenter(source: CGRect, sourceShown: CGRect, storyShown: CGRect, storyWidth: CGFloat, way: CGFloat,
                                     visible: CGRect, mapping: StoriesMorphMapping) -> CGPoint {
        let isRight = sourceShown.midX > source.midX
        let corner = CGPoint(x: isRight ? visible.maxX : visible.minX, y: visible.minY)
        let local = mapping.localScale(at: corner)
        // Off the corner in the story's own points: the source's as the window shows it now, and the story's
        let fromSource = CGPoint(x: (isRight ? source.maxX - sourceShown.midX : sourceShown.midX - source.minX) / local.across,
                                 y: (sourceShown.midY - source.minY) / local.down)
        let fromStory = CGPoint(x: isRight ? storyWidth - storyShown.midX : storyShown.midX, y: storyShown.midY)
        let offset = lerp(fromSource, fromStory, way)
        return mapping.toScreen(CGPoint(x: corner.x + (isRight ? -offset.x : offset.x), y: corner.y + offset.y))
    }

    /// The part of `parts` nearest to `part` in the source
    private static func nearest(to part: Part, among parts: [Part]) -> Part? {
        let center = Self.center(part.from)
        return parts.min { a, b in distance(from: center, to: a.from) < distance(from: center, to: b.from) }
    }

    private static func distance(from point: CGPoint, to rect: CGRect) -> CGFloat {
        hypot(max(rect.minX - point.x, 0, point.x - rect.maxX), max(rect.minY - point.y, 0, point.y - rect.maxY))
    }

    private static func center(_ rect: CGRect) -> CGPoint { CGPoint(x: rect.midX, y: rect.midY) }

    private static func lerp(_ a: CGPoint, _ b: CGPoint, _ t: CGFloat) -> CGPoint {
        CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
    }

    private static func smoothStep(_ edges: (start: CGFloat, end: CGFloat), _ x: CGFloat) -> CGFloat {
        let t = min(1, max(0, (x - edges.start) / (edges.end - edges.start)))
        return t * t * (3 - 2 * t)
    }
}
