import Testing
import UIKit
@testable import UIComponents

@MainActor
struct StoriesMorphTests {
    /// A story's title stands in its copy's scroll view, which cuts off what goes past its edges, and flies there from the
    /// source's title far above: it shows whole all the way, and the copy cuts off its text again once the title is back
    @Test func storysTitleShowsWholeOnItsWayAndItsCopyCutsOffAgainAtRest() {
        let story = UIView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let copy = UIScrollView(frame: CGRect(x: 24, y: 640, width: 354, height: 120))
        story.addSubview(copy)
        let title = UILabel(frame: CGRect(x: 0, y: 0, width: 354, height: 40))
        title.text = "Meet perpetual futures"
        copy.addSubview(title)
        #expect(copy.clipsToBounds)

        let picture = StoriesMorphPicture(name: .title, frame: CGRect(x: 20, y: 30, width: 120, height: 24), image: UIImage(),
                                          fontSize: 20)
        let morph = StoriesMorph(pictures: [picture], card: nil, sourceSize: CGSize(width: 370, height: 182),
                                 targets: [.title: .init(view: title, shown: title.bounds, in: story, fontSize: 28)])
        #expect(!copy.clipsToBounds)

        morph.releaseStoryParts()
        #expect(copy.clipsToBounds)
        #expect(title.transform == .identity)
    }

    /// A close that comes while the window still opens turns the parts back from where they stand, in a window that is
    /// not yet the screen: the title takes its way back from the very place the open had led it to
    @Test func closeDuringTheOpenTurnsTheTitleBackFromWhereItStands() {
        let story = UIView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let title = UILabel(frame: CGRect(x: 24, y: 700, width: 354, height: 40))
        title.text = "Meet perpetual futures"
        story.addSubview(title)
        let picture = StoriesMorphPicture(name: .title, frame: CGRect(x: 20, y: 30, width: 120, height: 24), image: UIImage(),
                                          fontSize: 20)
        let morph = StoriesMorph(pictures: [picture], card: nil, sourceSize: CGSize(width: 370, height: 182),
                                 targets: [.title: .init(view: title, shown: title.bounds, in: story, fontSize: 28)])
        // Six tenths of the way, the window is 0.9 of the screen and stands 60 points down
        let mapping = StoriesMorphMapping(toScreen: { CGPoint(x: $0.x * 0.9 + 20, y: $0.y * 0.9 + 60) },
                                          toStory: { CGPoint(x: ($0.x - 20) / 0.9, y: ($0.y - 60) / 0.9) })
        let apply = { (isOpening: Bool) in
            _ = morph.apply(progress: 0.6, isOpening: isOpening, sourceRect: CGRect(x: 16, y: 300, width: 370, height: 182),
                            restFrame: story.bounds, storyWidth: 402, visible: story.bounds, mapping: mapping)
        }
        apply(true)
        let opened = title.transform
        apply(false)
        #expect(abs(title.transform.tx - opened.tx) < 0.01)
        #expect(abs(title.transform.ty - opened.ty) < 0.01)
        #expect(abs(title.transform.a - opened.a) < 0.0001)
    }

    /// Closing out of a page whose card looks unlike the banner's, the banner's card turns into the page's: both take one
    /// shape all the way, the banner's coming over the page's over much of the way, and the page's hiding once covered
    @Test func cardUnlikeTheSourcesTurnsIntoItOnTheCloseInOneShape() {
        let story = UIView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let panel = UIView(frame: CGRect(x: 40, y: 300, width: 322, height: 200))
        story.addSubview(panel)
        let card = MorphCard(frame: CGRect(x: 200, y: 40, width: 186, height: 173))
        let morph = StoriesMorph(pictures: [], card: card, sourceSize: CGSize(width: 370, height: 182),
                                 targets: [.card: .init(view: panel, shown: panel.bounds, in: story, isLikeSource: false)])
        let close = { (progress: Double) in
            _ = morph.apply(progress: progress, isOpening: false, sourceRect: CGRect(x: 16, y: 300, width: 370, height: 182),
                            restFrame: story.bounds, storyWidth: 402, visible: story.bounds, mapping: .identity)
        }
        close(1)
        #expect(card.view.alpha == 0)
        expectSize(panel.frame.size, CGSize(width: 322, height: 200))
        close(0.7)
        #expect(card.view.alpha > 0.2 && card.view.alpha < 0.8)
        #expect(panel.alpha == 1)
        expectSize(panel.frame.size, card.view.frame.size)
        close(0.4)
        #expect(card.view.alpha == 1)
        #expect(panel.alpha == 0)
    }

    /// A page's chart card, which has moved on from how the banner's card looks, turns into the banner's card on the close
    /// as an unlike card does: both in one shape, the banner's card coming over it over much of the way
    @Test func cardLikeTheSourcesTurnsIntoItOnTheCloseInOneShape() {
        let story = UIView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let chart = UIView(frame: CGRect(x: 40, y: 220, width: 322, height: 360))
        story.addSubview(chart)
        let card = MorphCard(frame: CGRect(x: 200, y: 40, width: 186, height: 173))
        let morph = StoriesMorph(pictures: [], card: card, sourceSize: CGSize(width: 370, height: 182),
                                 targets: [.card: .init(view: chart, shown: chart.bounds, in: story)])
        let close = { (progress: Double) in
            _ = morph.apply(progress: progress, isOpening: false, sourceRect: CGRect(x: 16, y: 300, width: 370, height: 182),
                            restFrame: story.bounds, storyWidth: 402, visible: story.bounds, mapping: .identity)
        }
        // The chart has moved on from how the banner's card looks: the banner's card comes over it gradually
        close(1)
        close(0.9)
        #expect(card.view.alpha > 0 && card.view.alpha < 0.3)
        #expect(chart.alpha == 1)
        close(0.7)
        #expect(card.view.alpha > 0.2 && card.view.alpha < 0.8)
        expectSize(chart.frame.size, card.view.frame.size)
        close(0.4)
        #expect(card.view.alpha == 1)
        #expect(chart.alpha == 0)
    }

    /// A page's card zoomed in by a transform of its own, as the liquidation page's is at its end, keeps its size as the
    /// close takes it over
    @Test func zoomedCardKeepsItsSizeAsTheCloseTakesItOver() {
        let story = UIView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let chart = UIView(frame: CGRect(x: 40, y: 220, width: 322, height: 360))
        story.addSubview(chart)
        chart.transform = CGAffineTransform(scaleX: 1.04, y: 1.04)
        let zoomed = chart.frame
        let card = MorphCard(frame: CGRect(x: 200, y: 40, width: 186, height: 173))
        let morph = StoriesMorph(pictures: [], card: card, sourceSize: CGSize(width: 370, height: 182),
                                 targets: [.card: .init(view: chart, shown: chart.bounds, in: story, isLikeSource: false)])
        _ = morph.apply(progress: 1, isOpening: false, sourceRect: CGRect(x: 16, y: 300, width: 370, height: 182),
                        restFrame: story.bounds, storyWidth: 402, visible: story.bounds, mapping: .identity)
        expectSize(chart.frame.size, zoomed.size)
        #expect(abs(chart.frame.midX - zoomed.midX) < 0.01 && abs(chart.frame.midY - zoomed.midY) < 0.01)
    }

    /// The finale's grid, its first tile zoomed by its own entrance and what shows of it standing off the tile's middle,
    /// starts the close where it stands
    @Test func zoomedCardShownOffItsMiddleStartsTheCloseWhereItStands() {
        let story = UIView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let tile = UIView(frame: CGRect(x: 40, y: 220, width: 100, height: 100))
        story.addSubview(tile)
        tile.transform = CGAffineTransform(scaleX: 0.8, y: 0.8)
        // What shows is the whole grid, the first tile at its top left
        let shown = CGRect(x: 0, y: 0, width: 212, height: 212)
        let atRest = tile.convert(shown, to: story)
        let card = MorphCard(frame: CGRect(x: 200, y: 40, width: 186, height: 173))
        let morph = StoriesMorph(pictures: [], card: card, sourceSize: CGSize(width: 370, height: 182),
                                 targets: [.card: .init(view: tile, shown: shown, in: story, isLikeSource: false)])
        _ = morph.apply(progress: 1, isOpening: false, sourceRect: CGRect(x: 16, y: 300, width: 370, height: 182),
                        restFrame: story.bounds, storyWidth: 402, visible: story.bounds, mapping: .identity)
        let closing = tile.convert(shown, to: story)
        expectSize(closing.size, atRest.size)
        #expect(abs(closing.midX - atRest.midX) < 0.01 && abs(closing.midY - atRest.midY) < 0.01)
    }

    /// The leverage page's slider thumb is glass laid over the page from outside the panel: it goes along with the panel
    /// as the close turns the panel into the banner's card, keeping its place on it, fades as the banner's card comes
    /// over the panel, and gets its own look back as the morph lets go
    @Test func glassOverTheCardGoesAlongWithItAndGetsItsLookBack() {
        let story = UIView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let panel = UIView(frame: CGRect(x: 40, y: 300, width: 322, height: 200))
        story.addSubview(panel)
        let overlay = UIView(frame: story.bounds)
        story.addSubview(overlay)
        let thumb = UIView(frame: CGRect(x: 85, y: 435, width: 30, height: 30))
        thumb.transform = CGAffineTransform(scaleX: 0.98, y: 0.98)
        overlay.addSubview(thumb)
        let card = MorphCard(frame: CGRect(x: 200, y: 40, width: 186, height: 173))
        let morph = StoriesMorph(pictures: [], card: card, sourceSize: CGSize(width: 370, height: 182),
                                 targets: [.card: .init(view: panel, shown: panel.bounds, in: story, isLikeSource: false,
                                                        companions: [StoryPartCompanion(thumb.layer, visibility: .withPartsContent)])])
        let close = { (progress: Double) in
            _ = morph.apply(progress: progress, isOpening: false, sourceRect: CGRect(x: 16, y: 300, width: 370, height: 182),
                            restFrame: story.bounds, storyWidth: 402, visible: story.bounds, mapping: .identity)
        }
        close(1)
        #expect(abs(thumb.center.x - 100) < 0.01 && abs(thumb.center.y - 450) < 0.01)
        expectSize(thumb.frame.size, CGSize(width: 29.4, height: 29.4))
        close(0.7)
        // A sixth of the way across the panel and three quarters down, and as much smaller as the panel
        let panelFrame = panel.frame, thumbFrame = thumb.frame
        #expect(panelFrame.width < 300)
        #expect(abs(thumbFrame.midX - (panelFrame.minX + panelFrame.width * 60 / 322)) < 0.01)
        #expect(abs(thumbFrame.midY - (panelFrame.minY + panelFrame.height * 150 / 200)) < 0.01)
        #expect(abs(thumbFrame.width - 29.4 * panelFrame.width / 322) < 0.01)
        #expect(abs(thumbFrame.height - 29.4 * panelFrame.height / 200) < 0.01)
        #expect(card.view.alpha > 0.2 && card.view.alpha < 0.8)
        #expect(abs(thumb.alpha - (1 - card.view.alpha)) < 0.001)
        close(0.3)
        #expect(thumb.alpha == 0)

        morph.releaseStoryParts()
        #expect(thumb.transform == CGAffineTransform(scaleX: 0.98, y: 0.98))
        #expect(thumb.alpha == 1)
        #expect(abs(thumb.center.x - 100) < 0.01 && abs(thumb.center.y - 450) < 0.01)
    }

    /// The background's columns of icons beside the card go along with it as the banner's card turns into it, keeping
    /// their place beside it, and keep showing as they are: the banner's background covering them is what hides them
    @Test func patternBesideTheCardFollowsItAndKeepsShowing() {
        let story = UIView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let background = UIView(frame: story.bounds)
        story.addSubview(background)
        let canvas = CALayer()
        canvas.anchorPoint = .zero
        canvas.transform = CATransform3DMakeScale(0.5, 0.5, 1)
        background.layer.addSublayer(canvas)
        let pattern = CALayer()
        canvas.addSublayer(pattern)
        let icon = CALayer()
        icon.bounds = CGRect(x: 0, y: 0, width: 24, height: 24)
        icon.position = CGPoint(x: 40, y: 800)
        pattern.addSublayer(icon)
        let chart = UIView(frame: CGRect(x: 40, y: 300, width: 322, height: 280))
        story.addSubview(chart)
        let card = MorphCard(frame: CGRect(x: 200, y: 40, width: 186, height: 173))
        let morph = StoriesMorph(pictures: [], card: card, sourceSize: CGSize(width: 370, height: 182),
                                 targets: [.card: .init(view: chart, shown: chart.bounds, in: story,
                                                        companions: [StoryPartCompanion(pattern, visibility: .unchanged)])])
        let iconCenter = { icon.convert(CGPoint(x: 12, y: 12), to: story.layer) }
        // The icon stands at (20, 400) in the story, 20 points left of the card and 100 points down it
        #expect(abs(iconCenter().x - 20) < 0.01 && abs(iconCenter().y - 400) < 0.01)
        // The banner at half its size, so that the card grows on its way
        _ = morph.apply(progress: 0.3, isOpening: true, sourceRect: CGRect(x: 16, y: 300, width: 185, height: 91),
                        restFrame: story.bounds, storyWidth: 402, visible: story.bounds, mapping: .identity)
        let frame = chart.frame, at = iconCenter()
        #expect(frame.width < 300)
        #expect(abs(at.x - (frame.minX - 20 * frame.width / 322)) < 0.01, "\(at) \(frame)")
        #expect(abs(at.y - (frame.minY + 100 * frame.height / 280)) < 0.01, "\(at) \(frame)")
        #expect(pattern.opacity == 1)

        morph.releaseStoryParts()
        #expect(abs(iconCenter().x - 20) < 0.01 && abs(iconCenter().y - 400) < 0.01)
        #expect(pattern.opacity == 1)
    }

    /// The finale's grid of tiles turns into the banner's card as one: it goes by its first tile, measured as the whole
    /// grid, and the other tiles go along and show as the first does, so the grid stands where the banner's card does
    @Test func gridTurnsIntoTheCardAsOne() {
        let story = UIView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let first = UIView(frame: CGRect(x: 40, y: 300, width: 100, height: 100))
        let second = UIView(frame: CGRect(x: 152, y: 300, width: 100, height: 100))
        let third = UIView(frame: CGRect(x: 40, y: 412, width: 100, height: 100))
        for tile in [first, second, third] { story.addSubview(tile) }
        let grid = CGRect(x: 0, y: 0, width: 212, height: 212)
        let card = MorphCard(frame: CGRect(x: 200, y: 40, width: 186, height: 173))
        let morph = StoriesMorph(pictures: [], card: card, sourceSize: CGSize(width: 370, height: 182),
                                 targets: [.card: .init(view: first, shown: grid, in: story, isLikeSource: false,
                                                        companions: [StoryPartCompanion(second.layer, visibility: .withPart),
                                                                     StoryPartCompanion(third.layer, visibility: .withPart)])])
        let close = { (progress: Double) in
            _ = morph.apply(progress: progress, isOpening: false, sourceRect: CGRect(x: 16, y: 300, width: 370, height: 182),
                            restFrame: story.bounds, storyWidth: 402, visible: story.bounds, mapping: .identity)
        }
        close(0.7)
        let tiles = first.frame.union(second.frame).union(third.frame), copy = card.view.frame
        #expect(tiles.width < 211)
        #expect(abs(tiles.minX - copy.minX) < 0.01 && abs(tiles.minY - copy.minY) < 0.01, "\(tiles) \(copy)")
        #expect(abs(tiles.width - copy.width) < 0.01 && abs(tiles.height - copy.height) < 0.01, "\(tiles) \(copy)")
        #expect(second.alpha == first.alpha && third.alpha == first.alpha && first.alpha == 1)
        close(0.3)
        #expect(first.alpha == 0 && second.alpha == 0 && third.alpha == 0)
        morph.releaseStoryParts()
        #expect(second.frame == CGRect(x: 152, y: 300, width: 100, height: 100) && second.alpha == 1)
    }

    /// A tile fading in by its page's own animation would show over that animation whatever the morph sets, so the
    /// morph takes the animation off the tiles it fades
    @Test func tilesFadingInByTheirOwnAnimationHideUnderTheCard() {
        let story = UIView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let first = UIView(frame: CGRect(x: 40, y: 300, width: 100, height: 100))
        let second = UIView(frame: CGRect(x: 152, y: 300, width: 100, height: 100))
        for tile in [first, second] { story.addSubview(tile) }
        let fadeIn = CABasicAnimation(keyPath: "opacity")
        fadeIn.fromValue = 0
        fadeIn.toValue = 1
        fadeIn.duration = 100
        fadeIn.fillMode = .forwards
        fadeIn.isRemovedOnCompletion = false
        second.layer.add(fadeIn, forKey: "entrance")
        let card = MorphCard(frame: CGRect(x: 200, y: 40, width: 186, height: 173))
        let morph = StoriesMorph(pictures: [], card: card, sourceSize: CGSize(width: 370, height: 182),
                                 targets: [.card: .init(view: first, shown: CGRect(x: 0, y: 0, width: 212, height: 100), in: story,
                                                        isLikeSource: false,
                                                        companions: [StoryPartCompanion(second.layer, visibility: .withPart)])])
        #expect(second.layer.animation(forKey: "entrance") == nil)
        _ = morph.apply(progress: 0.3, isOpening: false, sourceRect: CGRect(x: 16, y: 300, width: 370, height: 182),
                        restFrame: story.bounds, storyWidth: 402, visible: story.bounds, mapping: .identity)
        #expect(second.alpha == 0)
    }

    /// Tiles still fading in as the stories close show as they did, each as opaque as it was, never whole at once, until
    /// the banner's card covers them; a text fading in goes on fading in, as the morph leaves its opacity alone
    @Test func tilesFadingInAsTheStoriesCloseKeepTheirOpacityUntilCovered() {
        let story = UIView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let first = UIView(frame: CGRect(x: 40, y: 300, width: 100, height: 100))
        let second = UIView(frame: CGRect(x: 152, y: 300, width: 100, height: 100))
        let title = UILabel(frame: CGRect(x: 40, y: 600, width: 200, height: 24))
        for view in [first, second, title] { story.addSubview(view) }
        first.alpha = 0.4
        second.alpha = 0.7
        let fadeIn = CABasicAnimation(keyPath: "opacity")
        fadeIn.fromValue = 0
        fadeIn.toValue = 1
        fadeIn.duration = 100
        title.layer.add(fadeIn, forKey: "entrance")
        let card = MorphCard(frame: CGRect(x: 200, y: 40, width: 186, height: 173))
        let morph = StoriesMorph(
            pictures: [StoriesMorphPicture(name: .title, frame: CGRect(x: 20, y: 30, width: 120, height: 24), image: UIImage(), fontSize: 20)],
            card: card, sourceSize: CGSize(width: 370, height: 182),
            targets: [.card: .init(view: first, shown: CGRect(x: 0, y: 0, width: 212, height: 100), in: story, isLikeSource: false,
                                   companions: [StoryPartCompanion(second.layer, visibility: .withPart)]),
                      .title: .init(view: title, shown: title.bounds, in: story, fontSize: 20)])
        let close = { (progress: Double) in
            _ = morph.apply(progress: progress, isOpening: false, sourceRect: CGRect(x: 16, y: 300, width: 370, height: 182),
                            restFrame: story.bounds, storyWidth: 402, visible: story.bounds, mapping: .identity)
        }
        #expect(title.layer.animation(forKey: "entrance") != nil)
        close(0.7)
        #expect(abs(first.alpha - 0.4) < 0.001 && abs(second.alpha - 0.7) < 0.001, "\(first.alpha) \(second.alpha)")
        close(0.3)
        #expect(first.alpha == 0 && second.alpha == 0)
    }

    /// A close while the window still settles past its open turns the open back, though the springs have carried the way
    /// to its end: the banner's card stays over the page's, which shows only once the window has opened
    @Test func closeWhileTheOpenStillSettlesTurnsItBack() {
        let story = UIView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let panel = UIView(frame: CGRect(x: 40, y: 300, width: 322, height: 200))
        story.addSubview(panel)
        let card = MorphCard(frame: CGRect(x: 200, y: 40, width: 186, height: 173))
        let morph = StoriesMorph(pictures: [], card: card, sourceSize: CGSize(width: 370, height: 182),
                                 targets: [.card: .init(view: panel, shown: panel.bounds, in: story)])
        let apply = { (progress: Double, isOpening: Bool) in
            _ = morph.apply(progress: progress, isOpening: isOpening, sourceRect: CGRect(x: 16, y: 300, width: 370, height: 182),
                            restFrame: story.bounds, storyWidth: 402, visible: story.bounds, mapping: .identity)
        }
        apply(0.6, true)
        apply(1.04, true)
        #expect(panel.alpha == 0 && card.view.alpha == 1)
        apply(0.97, false)
        #expect(panel.alpha == 0 && card.view.alpha == 1)
    }

    /// The banner's card and the page's cast one shadow between them, never two: the banner's card casts it only while
    /// the page's card doesn't show, on the open until the window has opened and on the close once it covers the page's
    @Test func onlyOneOfTheCardsCastsAShadow() {
        let story = UIView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let panel = UIView(frame: CGRect(x: 40, y: 300, width: 322, height: 200))
        story.addSubview(panel)
        let card = MorphCard(frame: CGRect(x: 200, y: 40, width: 186, height: 173))
        let targets: [StoryPartName: StoriesMorph.Target] = [.card: .init(view: panel, shown: panel.bounds, in: story, isLikeSource: false)]
        let apply = { (morph: StoriesMorph, progress: Double, isOpening: Bool) in
            _ = morph.apply(progress: progress, isOpening: isOpening, sourceRect: CGRect(x: 16, y: 300, width: 370, height: 182),
                            restFrame: story.bounds, storyWidth: 402, visible: story.bounds, mapping: .identity)
        }
        let open = StoriesMorph(pictures: [], card: card, sourceSize: CGSize(width: 370, height: 182), targets: targets)
        apply(open, 0.5, true)
        #expect(panel.alpha == 0 && card.castsShadow)
        _ = open.leave(into: story)
        #expect(panel.alpha == 1 && !card.castsShadow)

        let close = StoriesMorph(pictures: [], card: card, sourceSize: CGSize(width: 370, height: 182), targets: targets)
        apply(close, 1, false)
        #expect(panel.alpha == 1 && !card.castsShadow)
        apply(close, 0.7, false)
        #expect(card.view.alpha > 0 && panel.alpha == 1 && !card.castsShadow)
        apply(close, 0.3, false)
        #expect(panel.alpha == 0 && card.castsShadow)
    }

    /// The close button keeps to the window's top trailing corner all the way, however the window's corners lead or trail:
    /// halfway, it stands off the window's corner halfway between how far the banner's stands off the banner's corner
    /// and how far the story's stands off the screen's
    @Test func closeButtonKeepsToTheWindowsCorner() {
        let story = UIView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let close = UIView(frame: CGRect(x: 334, y: 23, width: 44, height: 44))
        story.addSubview(close)
        // The banner's cross stands 27 points off its top right corner each way; the story's 46 across and 45 down
        let picture = StoriesMorphPicture(name: .close, frame: CGRect(x: 337, y: 21, width: 12, height: 12), image: UIImage())
        let morph = StoriesMorph(pictures: [picture], card: nil, sourceSize: CGSize(width: 370, height: 182),
                                 targets: [.close: .init(view: close, shown: CGRect(x: 14, y: 14, width: 16, height: 16), in: story)])
        _ = morph.apply(progress: 0.5, isOpening: true, sourceRect: CGRect(x: 16, y: 300, width: 370, height: 182),
                        restFrame: story.bounds, storyWidth: 402, visible: CGRect(x: 30, y: 0, width: 342, height: 500),
                        mapping: .identity)
        #expect(abs(close.frame.midX - (372 - (27 + 46) / 2)) < 0.01, "\(close.frame)")
        #expect(abs(close.frame.midY - (27 + 45) / 2) < 0.01, "\(close.frame)")
    }

    private func expectSize(_ size: CGSize, _ expected: CGSize, sourceLocation: SourceLocation = #_sourceLocation) {
        #expect(abs(size.width - expected.width) < 0.5 && abs(size.height - expected.height) < 0.5, "\(size) ≠ \(expected)",
                sourceLocation: sourceLocation)
    }
}

/// A source's card that grows straight from its size to the story's card's, and tells whether it casts its shadow
@MainActor private final class MorphCard: StoriesMorphCard {
    let view = UIView()
    let frame: CGRect
    private(set) var castsShadow = true

    init(frame: CGRect) { self.frame = frame }

    func showShadow(_ isShown: Bool) { castsShadow = isShown }

    func grow(_ share: CGFloat, toward size: CGSize) -> CGSize {
        let size = size == .zero ? frame.size : size
        return CGSize(width: frame.width + (size.width - frame.width) * share, height: frame.height + (size.height - frame.height) * share)
    }
}

private extension StoriesMorphMapping {
    static var identity: StoriesMorphMapping { StoriesMorphMapping(toScreen: { $0 }, toStory: { $0 }) }
}

