import Testing
import UIKit
import WalletResources
@testable import UIComponents

@MainActor @Suite(.serialized)
struct StoriesPresentationTests {
    init() { _ = WalletResourcesBundle.bundle.load() }

    @Test func sourceUsesLiveGeometryAndRejectsOffscreenReusedOrDetachedCards() throws {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let container = UIView(frame: window.bounds)
        window.addSubview(container)
        let card = UIView(frame: CGRect(x: 16, y: 120, width: 370, height: 270))
        container.addSubview(card)
        var valid = true
        let source = StoriesPresentationSource(view: card) { valid }
        let anchor = try #require(source.resolve(in: container))
        #expect(anchor.frame == card.frame)
        card.frame.origin.y = 140
        #expect(source.resolve(in: container)?.frame.minY == 140)
        card.frame.origin.y = 1_000
        #expect(source.resolve(in: container) == nil)
        card.frame.origin.y = 120
        valid = false
        #expect(source.resolve(in: container) == nil)
        valid = true
        card.removeFromSuperview()
        #expect(source.resolve(in: container) == nil)
    }

    @Test func restorationDoesNotOverwriteAReusedCardsVisibility() throws {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let container = UIView(frame: window.bounds)
        window.addSubview(container)
        let card = UIView(frame: CGRect(x: 16, y: 120, width: 370, height: 270))
        container.addSubview(card)
        var valid = true
        let source = StoriesPresentationSource(view: card) { valid }
        let anchor = try #require(source.resolve(in: container))
        source.hide(anchor)
        #expect(card.isHidden)
        source.restore()
        #expect(!card.isHidden)
        source.hide(anchor)
        valid = false
        source.restore()
        #expect(card.isHidden)
    }

    /// Closing as a page sweeps in closes from that page as it shows whole: the sweep ends at once, so the new page
    /// shows unmasked and the page before has gone
    @Test func finishedPageSweepShowsTheNewPageWholeWithoutThePageBefore() throws {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let controller = StoriesViewController(pages: [
            .init(id: "first", title: "First", body: "Body", buttonTitle: "Next"),
            .init(id: "second", title: "Second", body: "Body", buttonTitle: "Next"),
        ])
        controller.isMotionEnabled = { true }
        controller.view.frame = window.bounds
        window.addSubview(controller.view)
        controller.view.layoutIfNeeded()
        controller.viewDidAppear(false)
        defer { controller.viewDidDisappear(false) }
        func mediaViews(in view: UIView) -> [StoryMediaView] {
            (view as? StoryMediaView).map { [$0] } ?? view.subviews.flatMap { mediaViews(in: $0) }
        }
        let first = try #require(mediaViews(in: controller.view).first { $0.alpha == 1 })
        // The first page runs out, and the second, which can't take its scene over, sweeps in
        controller.advance(by: 10)
        let swept = try #require(mediaViews(in: controller.view).first { $0.mask != nil })
        #expect(swept !== first && first.superview != nil)
        controller.finishPageSweep()
        #expect(swept.mask == nil && swept.superview != nil && first.superview == nil)
    }

    @Test func sourceAnchorsDoNotRetainTheCard() {
        weak var weakCard: UIView?
        let source: StoriesPresentationSource
        do {
            let card = UIView()
            weakCard = card
            source = StoriesPresentationSource(view: card)
        }
        #expect(weakCard == nil)
        #expect(source.resolve(in: UIView()) == nil)
    }

    @Test func draggedStoriesFlowAfterTheFingerLedByTheirNearestCornersAndNeverLeaveTheScreen() async throws {
        let controller = StoriesViewController(pages: [
            .init(id: "intro", title: "Title", body: "Body", buttonTitle: "Next"),
        ])
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        controller.view.layoutIfNeeded()
        let pan = StoryPanGesture()
        pan.start = CGPoint(x: 201, y: 560)
        pan.phase = .began
        controller.perform(NSSelectorFromString("panned:"), with: pan)
        pan.distance = 200
        pan.phase = .changed
        controller.perform(NSSelectorFromString("panned:"), with: pan)
        // The window flows toward a smaller screen under the finger, its bottom at least 16 pt above the screen's
        let target = try #require(controller.dismissalWindow?.rect)
        #expect(target.width < 402 && abs(target.height / target.width - 874.0 / 402) < 0.001, "\(target)")
        #expect(abs(target.midX - 201) < 0.001 && target.minY >= 0 && target.maxY <= 874 - 16 + 0.001, "\(target)")
        #expect(target.contains(CGPoint(x: 201, y: 760)), "\(target)")
        #expect(!controller.isBeingDismissed)
        #expect(controller.playback.pauseReasons.contains(.dismissal))
        // The corners nearest the finger, at the bottom, get there first: 60 ms of the window's motion, in frames
        let drag = try #require(controller.drag)
        for time in stride(from: 1.0 / 60, through: 0.06, by: 1.0 / 60) { drag.step(to: time) }
        let corners = try #require(controller.dismissalWindow?.corners)
        let way = corners.indices.map { index in (corners[index].y - (index < 2 ? 0 : 874)) / (StoriesFlight.corner(index, of: target).y - (index < 2 ? 0 : 874)) }
        #expect(way[2] > way[0] && way[3] > way[1])
        #expect(!CATransform3DIsIdentity(controller.view.layer.transform))
        #expect(controller.view.clipsToBounds)
        // However far the finger goes, the window keeps on the screen, shrunk to half its size at most
        pan.distance = 2_000
        controller.perform(NSSelectorFromString("panned:"), with: pan)
        let far = try #require(controller.dismissalWindow?.rect)
        #expect(abs(far.width - 402 * 0.5) < 0.001 && far.minY >= 0 && far.maxY <= 874 - 16 + 0.001, "\(far)")
        pan.phase = .cancelled
        controller.perform(NSSelectorFromString("panned:"), with: pan)
        try await waitUntil { controller.dismissalWindow == nil }
        #expect(CATransform3DIsIdentity(controller.view.layer.transform))
        #expect(!controller.view.clipsToBounds)
        #expect(!controller.playback.pauseReasons.contains(.dismissal))
        #expect(controller.playback.index == 0)
    }

    /// While a banner turns into the first page, the page stays as the banner's parts land on it: a tap or a swipe to
    /// another page does nothing until the window has opened
    @Test func pageStaysWhileTheBannerTurnsIntoIt() {
        let controller = StoriesViewController(pages: [
            .init(id: "intro", title: "Title", body: "Body", buttonTitle: "Next"),
            .init(id: "long", title: "Title", body: "Body", buttonTitle: "Next"),
        ])
        controller.loadViewIfNeeded()
        controller.prepareMorph()
        _ = controller.perform(NSSelectorFromString("accessibilityNext"))
        #expect(controller.playback.index == 0)
        controller.setOpening(false)
        _ = controller.perform(NSSelectorFromString("accessibilityNext"))
        #expect(controller.playback.index == 1)
    }

    /// Across, the window follows the finger point for point while there is room on the screen for it; let go of, it
    /// flows back into place
    @Test func dragAcrossMovesTheWindowAsFarAsTheFingerAndACancelledDragFlowsBackIntoPlace() async throws {
        let controller = StoriesViewController(pages: [
            .init(id: "intro", title: "Title", body: "Body", buttonTitle: "Next"),
        ])
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        controller.view.layoutIfNeeded()
        let pan = StoryPanGesture()
        pan.start = CGPoint(x: 201, y: 200)
        pan.phase = .began
        controller.perform(NSSelectorFromString("panned:"), with: pan)
        pan.distance = 400
        pan.phase = .changed
        controller.perform(NSSelectorFromString("panned:"), with: pan)
        let straight = try #require(controller.dismissalWindow?.rect)
        for sideways: CGFloat in [30, -30] {
            pan.sideways = sideways
            controller.perform(NSSelectorFromString("panned:"), with: pan)
            let across = try #require(controller.dismissalWindow?.rect)
            #expect(abs(across.midX - straight.midX - sideways) < 0.001, "\(sideways): \(straight) → \(across)")
            #expect(abs(across.minY - straight.minY) < 0.001 && abs(across.width - straight.width) < 0.001, "\(across)")
        }
        let drag = try #require(controller.drag)
        for time in stride(from: 1.0 / 60, through: 0.5, by: 1.0 / 60) { drag.step(to: time) }
        // Let go of while moving across and up, the window flows back to the screen it came from
        pan.speed = CGPoint(x: 600, y: -300)
        pan.phase = .cancelled
        controller.perform(NSSelectorFromString("panned:"), with: pan)
        try await waitUntil { controller.dismissalWindow == nil }
        #expect(CATransform3DIsIdentity(controller.view.layer.transform))
        #expect(controller.view.frame == window.bounds)
    }

    /// However far down the finger goes, the window stays whole on the screen, its bottom 16 pt above the screen's, and
    /// shows the whole story as large as the window on both sides; as it closes from there, it stays on the screen and
    /// the story fills it from its top
    @Test func storyDraggedFarStaysOnTheScreenAndFillsItsWindow() throws {
        let stage = try StoryTransitionStage(isPresenting: false)
        defer { stage.window.isHidden = true }
        let pan = StoryPanGesture()
        pan.start = CGPoint(x: 201, y: 300)
        pan.phase = .began
        stage.controller.perform(NSSelectorFromString("panned:"), with: pan)
        pan.distance = 600
        pan.phase = .changed
        stage.controller.perform(NSSelectorFromString("panned:"), with: pan)
        let drag = try #require(stage.controller.drag)
        for time in stride(from: 1.0 / 60, through: 1.5, by: 1.0 / 60) { drag.step(to: time) }
        let dragged = try #require(stage.controller.dismissalWindow)
        let target = dragged.rect
        #expect(target.minX >= 0 && target.maxX <= 402 && target.minY >= 0 && target.maxY <= 874 - 16 + 0.001, "\(target)")
        for corner in dragged.corners {
            #expect(corner.x >= -0.5 && corner.x <= 402.5 && corner.y >= -0.5 && corner.y <= 874 - 16 + 0.5, "\(dragged.corners)")
        }
        // The whole story is drawn onto the window, as many times smaller across as down, as the window is
        let transform = stage.controller.view.layer.transform
        #expect(abs(transform.m11 - transform.m22) < 0.005 && abs(transform.m11 - target.width / 402) < 0.005
                && abs(transform.m22 - target.height / 874) < 0.005, "\(transform)")
        StoriesTransition(isPresenting: false).animateTransition(using: stage.context)
        let flight = try #require(stage.controller.flight)
        let story = try #require(stage.controller.view)
        var landing: TimeInterval?
        for time in stride(from: 0.0, to: 2, by: 1.0 / 120) {
            let isInPlace = flight.update(at: time)
            for corner in flight.corners {
                #expect(corner.x >= -0.001 && corner.x <= 402.001 && corner.y >= -0.001 && corner.y <= 874.001, "\(time): \(flight.corners)")
            }
            expectStory(story, in: flight, screen: CGSize(width: 402, height: 874))
            if isInPlace {
                landing = time
                break
            }
        }
        _ = try #require(landing)
    }

    @Test func openFlowsOutOfTheSourceAsATaperedWindowLedByItsBottomCornersThatSettlesIntoTheScreen() async throws {
        let stage = try StoryTransitionStage(isPresenting: true)
        defer { stage.window.isHidden = true }
        let transition = StoriesTransition(isPresenting: true)
        transition.animateTransition(using: stage.context)
        // The presentation completes at once, so a close can turn the open back, and the stories play as they open; only
        // the next page waits for the open to settle
        #expect(stage.context.isCompleted == true)
        #expect(stage.controller.isOpening)
        let flight = try #require(stage.controller.flight)
        let duration = flight.duration
        let story = try #require(stage.controller.view)
        let picture = flight.pictureLayer
        let card = stage.card.frame
        let screen = stage.context.containerView.bounds
        #expect(stage.card.isHidden)
        expectCorners(flight.corners, of: card)
        // The window starts as the card: its picture fills it, as the card itself, over the story
        #expect(picture.alpha == 1 && story.alpha == 0)
        expectFrame(picture.frame, CGRect(origin: .zero, size: card.size))
        var wasTapered = false
        var hasFadedPart = false
        var lead = 0.0
        var previousPicture: CGFloat = 1
        for time in stride(from: 0.0, through: duration, by: 1.0 / 120) {
            flight.update(at: time)
            lead = max(lead, flight.progress[2] - flight.progress[0])
            let corners = flight.corners
            // The card's picture crossfades into the whole story, its content and all, over the open's first 150 ms,
            // filling the window as it grows
            expectCrossfade(of: story, in: flight)
            #expect(stage.controller.contentAlpha == 1)
            #expect(picture.alpha <= previousPicture + 0.0001, "\(time)")
            previousPicture = picture.alpha
            if time > 0.15 + 0.001 { #expect(picture.alpha < 0.0001, "\(time)") }
            hasFadedPart = hasFadedPart || (picture.alpha > 0.05 && picture.alpha < 0.95)
            expectPicture(in: flight, card: card)
            // Travelling down, the bottom corners lead: the bottom edge is further along and wider than the top one
            if flight.openness > 0.2 && flight.openness < 0.8 {
                let top = corners[1].x - corners[0].x, bottom = corners[3].x - corners[2].x
                if bottom > top + 1 && flight.progress[2] > flight.progress[0] {
                    wasTapered = true
                    #expect(clipIsProjective(flight.clip))
                }
            }
            expectStory(story, in: flight, screen: screen.size)
        }
        #expect(wasTapered)
        #expect(hasFadedPart)
        // The bottom corners run well ahead of the top ones, by more than 0.3 of the way at most
        #expect(lead > 0.3, "\(lead)")
        flight.update(at: duration)
        expectCorners(flight.corners, of: screen)
        try await waitUntil { stage.controller.flight == nil }
        #expect(flight.view.superview == nil)
        #expect(story.superview === stage.context.containerView)
        #expect(story.frame == screen)
        #expect(stage.card.isHidden)
        #expect(!stage.controller.isOpening)
    }

    @Test func openFromAPillStartsExactlyAsThePillAndGrowsItsWidthAndHeightEachSteadily() async throws {
        let card = CGRect(x: 106, y: 420, width: 190, height: 30)
        let stage = try StoryTransitionStage(isPresenting: true, card: card, cornerRadius: 15, keepsViewVisible: true)
        defer { stage.window.isHidden = true }
        StoriesTransition(isPresenting: true).animateTransition(using: stage.context)
        let flight = try #require(stage.controller.flight)
        let duration = flight.duration
        let story = try #require(stage.controller.view)
        let screen = stage.context.containerView.bounds
        // The window starts as the pill: on its frame, with its picture filling it at its own size; and the pill, which
        // stays in place under the open stories, hides under it so it never shows twice
        #expect(flight.isNarrow)
        #expect(stage.card.isHidden)
        expectCorners(flight.corners, of: card)
        expectFrame(flight.clip.bounds, CGRect(origin: .zero, size: card.size))
        #expect(flight.inside.image != nil && flight.inside.alpha == 1 && flight.inside.transform == .identity)
        #expect(flight.pictureLayer.alpha == 1)
        expectFrame(flight.inside.frame, flight.clip.bounds)
        #expect(story.alpha == 0)
        var previousHeight = card.height
        var heights: [CGFloat] = []
        var previousPicture: CGFloat = 1
        for time in stride(from: 0.0, through: duration, by: 1.0 / 120) {
            flight.update(at: time)
            let ys = flight.corners.map(\.y)
            let height = ys.max()! - ys.min()!
            heights.append(height)
            // The height grows with the way, never shooting up, until it reaches the screen's
            #expect(height - previousHeight < 60, "\(time): \(previousHeight) → \(height)")
            if height < screen.height - 0.5 { #expect(height >= previousHeight - 0.5, "\(time): \(previousHeight) → \(height)") }
            previousHeight = height
            expectUnstretched(flight, card: card)
            expectRounded(flight)
            // The pill's picture crossfades straight into the story over the open's first 150 ms, with no color in
            // between, both filling the window as it grows
            expectCrossfade(of: story, in: flight)
            #expect(flight.pictureLayer.alpha <= previousPicture + 0.0001, "\(time)")
            previousPicture = flight.pictureLayer.alpha
            if time > 0.15 + 0.001 { #expect(flight.pictureLayer.alpha < 0.0001, "\(time)") }
            expectPicture(in: flight, card: card)
            expectStory(story, in: flight, screen: screen.size)
        }
        // The height starts softly: over the first three frames at 60 fps it grows by at most a fifth a frame, and over
        // the fourth by less than a third
        for frame in 1...4 {
            #expect(heights[2 * frame] <= heights[2 * frame - 2] * (frame < 4 ? 1.2 : 1.3),
                    "Frame \(frame): \(heights[2 * frame - 2]) → \(heights[2 * frame])")
        }
        flight.update(at: duration)
        expectCorners(flight.corners, of: screen)
        try await waitUntil { stage.controller.flight == nil }
        #expect(story.frame == screen)
        // Once the stories cover it, the pill shows again under them
        #expect(!stage.card.isHidden)
    }

    /// As iOS shows an app in its window, the story fills a window wider than the screen's shape across its whole width
    /// from its top, cropped only at its bottom, with nothing beside it; and the window, with all it holds, is drawn
    /// through the perspective of its corners
    @Test(arguments: [CGRect(x: 106, y: 420, width: 190, height: 30), CGRect(x: 16, y: 120, width: 370, height: 270)])
    func storyFillsAWideWindowFromItsTopAndIsDrawnThroughTheWindowsPerspective(_ card: CGRect) throws {
        let isPill = card.width > card.height * 3
        let stage = try StoryTransitionStage(isPresenting: true, card: card, cornerRadius: isPill ? 15 : 26, keepsViewVisible: isPill)
        defer { stage.window.isHidden = true }
        StoriesTransition(isPresenting: true).animateTransition(using: stage.context)
        let flight = try #require(stage.controller.flight)
        let story = try #require(stage.controller.view)
        var wasWide = false
        var wasTilted = false
        for time in stride(from: 0.0, through: flight.duration, by: 1.0 / 120) {
            flight.update(at: time)
            let window = flight.clip.bounds
            // The window's rectangle, rounded, and the story and the source's picture in it are drawn onto the window's
            // corners
            #expect(story.superview === flight.clip && flight.pictureLayer.superview === flight.clip)
            let drawn = (0..<4).map { project(StoriesFlight.corner($0, of: window), through: flight.clip.layer) }
            for (point, corner) in zip(drawn, flight.corners) {
                #expect(hypot(point.x - corner.x, point.y - corner.y) < 0.01, "\(time): \(drawn) on \(flight.corners)")
            }
            wasTilted = wasTilted || clipIsProjective(flight.clip)
            guard window.width / window.height > 402.0 / 874 + 0.001 else { continue }
            wasWide = true
            // The story's top corners are the window's, and its sides its sides: only its bottom is cropped
            let frame = story.frame
            #expect(abs(frame.minX) < 0.001 && abs(frame.maxX - window.width) < 0.001 && abs(frame.minY) < 0.001
                    && frame.maxY >= window.height - 0.001, "\(time): \(frame) in \(window)")
            let top = [CGPoint(x: frame.minX, y: frame.minY), CGPoint(x: frame.maxX, y: frame.minY)].map { project($0, through: flight.clip.layer) }
            for (point, corner) in zip(top, flight.corners.prefix(2)) {
                #expect(hypot(point.x - corner.x, point.y - corner.y) < 0.01, "\(time): \(top) on \(flight.corners)")
            }
        }
        #expect(wasWide && wasTilted)
    }

    /// The close is the open played backwards: the window has the same size and shape at the same point of its way, the
    /// screen's shape but over the quarter of the way next to the source, and a banner's edges each go straight from the
    /// banner's to the screen's, so it grows no faster than the parts inside it go their ways
    @Test(arguments: [CGRect(x: 16, y: 120, width: 370, height: 270), CGRect(x: 106, y: 420, width: 190, height: 30)])
    func closeHasTheOpensShapeAtEveryPointOfItsWay(_ card: CGRect) throws {
        let opening = try StoryTransitionStage(isPresenting: true, card: card)
        defer { opening.window.isHidden = true }
        StoriesTransition(isPresenting: true).animateTransition(using: opening.context)
        let open = try #require(opening.controller.flight)
        let closing = try StoryTransitionStage(isPresenting: false, card: card)
        defer { closing.window.isHidden = true }
        StoriesTransition(isPresenting: false).animateTransition(using: closing.context)
        let close = try #require(closing.controller.flight)
        for way in stride(from: 0.0, through: 1, by: 0.05) {
            expectFrame(close.frame(at: way), open.frame(at: way))
            let frame = close.frame(at: way)
            if close.isWide {
                // A banner's window has its edges go straight from the banner's to the screen's
                #expect(abs(frame.minY - (card.minY - card.minY * way)) < 0.001, "\(way): \(frame)")
                #expect(abs(frame.maxY - (card.maxY + (874 - card.maxY) * way)) < 0.001, "\(way): \(frame)")
            } else if way >= 0.25, !close.isNarrow {
                #expect(abs(frame.height / frame.width - 874.0 / 402) < 0.001, "\(way): \(frame)")
            }
        }
        open.release(into: nil, frame: opening.context.containerView.bounds)
    }

    @Test func closeFlowsIntoTheBannerAsItsOpenPlayedBackwardsAndHandsOverWithoutAPause() async throws {
        let card = CGRect(x: 16, y: 120, width: 370, height: 270)
        let stage = try StoryTransitionStage(isPresenting: false, card: card)
        defer { stage.window.isHidden = true }
        let transition = StoriesTransition(isPresenting: false)
        transition.animateTransition(using: stage.context)
        let flight = try #require(stage.controller.flight)
        let tail = flight.duration
        let foreseen = try #require(flight.foreseenLanding)
        let story = try #require(stage.controller.view)
        let picture = flight.pictureLayer
        let screen = stage.context.containerView.bounds
        #expect(!flight.isNarrow)
        expectCorners(flight.corners, of: screen)
        #expect(picture.alpha == 0)
        #expect(stage.card.isHidden)
        var wasLedByTheTop = false
        var wasTapered = false
        var lead = 0.0
        var shownFully: TimeInterval?
        var landing: TimeInterval?
        var previousAlpha: CGFloat = 0
        var frames: [CloseFrame] = []
        for time in stride(from: 0.0, to: tail, by: 1.0 / 120) {
            let isInPlace = flight.update(at: time)
            frames.append((time, story.alpha, stage.controller.contentAlpha, picture.alpha))
            let xs = flight.corners.map(\.x), ys = flight.corners.map(\.y)
            let window = CGRect(x: xs.min()!, y: ys.min()!, width: xs.max()! - xs.min()!, height: ys.max()! - ys.min()!)
            // The window never grows narrower than the source while it is taller than it: no barrel
            #expect(window.width >= card.width - 0.5 || window.height <= card.height + 0.5, "\(time): \(window)")
            // The story only ever crossfades further into the picture, which fills the window, as on the open
            #expect(picture.alpha >= previousAlpha - 0.0001)
            previousAlpha = picture.alpha
            #expect(flight.clip.alpha == 1)
            expectCrossfade(of: story, in: flight)
            expectPicture(in: flight, card: card)
            if picture.alpha >= 0.999, shownFully == nil { shownFully = time }
            wasLedByTheTop = wasLedByTheTop || (flight.progress[0] < flight.progress[2] - 0.01 && flight.progress[1] < flight.progress[3] - 0.01)
            wasTapered = wasTapered || clipIsProjective(flight.clip)
            lead = max(lead, flight.progress[2] - flight.progress[0])
            expectStory(story, in: flight, screen: screen.size)
            if isInPlace {
                landing = time
                break
            }
        }
        // The top corners lead the way up, as the bottom ones led the open down, well ahead, with the same perspective
        #expect(wasLedByTheTop && wasTapered)
        #expect(lead > 0.3, "\(lead)")
        // The source takes over once the window shows its picture alone and is within a point of it, long before the
        // springs' tails have died out
        let landed = try #require(landing)
        let full = try #require(shownFully)
        #expect(landed < tail - 0.15, "In place at \(landed) s, tail ends at \(tail) s")
        // where the flight foresaw it, to the frame, its fades fitted into its flight
        expectCloseFades(frames, landed: landed, foreseen: foreseen)
        #expect(full <= landed, "Fully shown at \(full) s, handed over at \(landed) s")
        for (corner, place) in zip(flight.corners, [CGPoint(x: card.minX, y: card.minY), CGPoint(x: card.maxX, y: card.minY),
                                                    CGPoint(x: card.minX, y: card.maxY), CGPoint(x: card.maxX, y: card.maxY)]) {
            #expect(abs(corner.x - place.x) < 1 && abs(corner.y - place.y) < 1)
        }
        #expect(picture.alpha == 1)
        #expect(flight.landingScale == nil)
        #expect(stage.card.isHidden)
        // The source takes over where it stands, as large as the picture was: its own size
        try await waitUntil { stage.card.isHidden == false }
        #expect(flight.view.alpha == 0)
        #expect(stage.card.transform == .identity)
        try await waitUntil { stage.context.isCompleted == true }
        #expect(flight.view.superview == nil)
        #expect(story.superview == nil)
        try await Task.sleep(for: .milliseconds(30))
        let settling = try #require(stage.card.layer.presentation()).transform
        #expect(settling.m11 >= 1 && settling.m11 <= 1.04 && abs(settling.m41) < 0.01 && abs(settling.m42) < 0.01, "\(settling)")
        // and is at its size within 0.3 s, with no enlarged tail
        try await Task.sleep(for: .milliseconds(270))
        #expect(abs((stage.card.layer.presentation()?.transform.m11 ?? 1) - 1) < 0.005)
        try await waitUntil { stage.card.layer.animationKeys()?.isEmpty != false }
        #expect(stage.card.transform == .identity)
    }

    /// A close out of a page whose card the banner's turns into starts from the page as it stands: the frame drawn before
    /// the flight's first step shows the page's card and none of the banner's, never the open's last frame
    @Test func closeOutOfAPageWithACardShowsThePagesCardFromItsFirstFrame() throws {
        let scene = StoryCardScene()
        let morph = StoryMorphSourceProbe()
        let stage = try StoryTransitionStage(isPresenting: false, card: CGRect(x: 16, y: 120, width: 370, height: 182),
                                             makeScene: { scene }, morph: morph)
        defer { stage.window.isHidden = true }
        #expect(stage.controller.morphTargets(isPresented: false)[.card]?.view === scene.card)
        StoriesTransition(isPresenting: false).animateTransition(using: stage.context)
        #expect(stage.controller.flight?.morph != nil)
        #expect(scene.card.alpha == 1)
        #expect(morph.card.view.alpha == 0)
    }

    /// The stories lay out again on every frame of their flight, as their safe area moves with the window: their close
    /// button stays where the source's cross has taken it, rather than at its place at rest
    @Test func closeButtonStaysWhereTheSourcesCrossTakesItThroughALayout() throws {
        let morph = StoryMorphSourceProbe()
        let stage = try StoryTransitionStage(isPresenting: true, card: CGRect(x: 16, y: 120, width: 370, height: 182),
                                             makeScene: { StoryCardScene() }, morph: morph)
        defer { stage.window.isHidden = true }
        StoriesTransition(isPresenting: true).animateTransition(using: stage.context)
        let flight = try #require(stage.controller.flight)
        #expect(flight.morph != nil)
        let story = try #require(stage.controller.view)
        let close = try #require(stage.controller.morphTargets(isPresented: false)[.close]?.view)
        for time in [0.0, 0.05, 0.1] {
            flight.update(at: time)
            #expect(close.transform != .identity, "\(time)")
            let flying = close.convert(close.bounds, to: story)
            story.setNeedsLayout()
            story.layoutIfNeeded()
            let laidOut = close.convert(close.bounds, to: story)
            #expect(abs(laidOut.midX - flying.midX) < 0.01 && abs(laidOut.midY - flying.midY) < 0.01
                    && abs(laidOut.width - flying.width) < 0.01, "\(time): \(laidOut) ≠ \(flying)")
        }
    }

    /// A banner far wider than tall, as on iPad, opens as a banner and not as a pill: its corners are not round at its
    /// ends as a pill's are
    @Test func bannerFarWiderThanTallOpensAsABannerAndNotAsAPill() throws {
        let card = CGRect(x: 11, y: 120, width: 380, height: 110)
        let stage = try StoryTransitionStage(isPresenting: true, card: card, cornerRadius: 26)
        defer { stage.window.isHidden = true }
        StoriesTransition(isPresenting: true).animateTransition(using: stage.context)
        let flight = try #require(stage.controller.flight)
        #expect(!flight.isNarrow)
        #expect(flight.isWide)
    }

    /// A banner's window goes straight between the banner and the screen: each of its edges only ever moves toward
    /// where it ends, opening and closing from the open screen or from where a drag left the window, so the window never
    /// grows on its way into the banner or shrinks on its way out of it
    @Test(arguments: ["open", "close", "drag"])
    func bannersWindowMovesEachEdgeOnlyTowardWhereItEnds(_ way: String) throws {
        let card = CGRect(x: 16, y: 120, width: 370, height: 182)
        let stage = try StoryTransitionStage(isPresenting: way == "open", card: card)
        defer { stage.window.isHidden = true }
        if way == "drag" { try drag(stage, by: 250, over: 1.2) }
        StoriesTransition(isPresenting: way == "open").animateTransition(using: stage.context)
        let flight = try #require(stage.controller.flight)
        #expect(flight.isWide)
        let end = way == "open" ? stage.context.containerView.bounds : card
        var edges: [[CGFloat]] = []
        for time in stride(from: 0.0, to: 3, by: 1.0 / 120) {
            let isInPlace = flight.update(at: time)
            let xs = flight.corners.map(\.x), ys = flight.corners.map(\.y)
            edges.append([xs.min()!, ys.min()!, xs.max()!, ys.max()!])
            if isInPlace { break }
        }
        for (side, goal) in [end.minX, end.minY, end.maxX, end.maxY].enumerated() {
            for (previous, next) in zip(edges.map { $0[side] }, edges.dropFirst().map { $0[side] }) {
                #expect(abs(next - goal) <= abs(previous - goal) + 1, "\(way), edge \(side): \(previous) → \(next), toward \(goal)")
            }
        }
    }

    @Test func closeIntoAPillIsItsOpenPlayedBackwardsAndEndsExactlyAsThePill() async throws {
        let card = CGRect(x: 106, y: 420, width: 190, height: 30)
        // Even the pill, which stays in place under the open stories, hides as they close, so it never shows twice
        let stage = try StoryTransitionStage(isPresenting: false, card: card, cornerRadius: 15, keepsViewVisible: true)
        defer { stage.window.isHidden = true }
        StoriesTransition(isPresenting: false).animateTransition(using: stage.context)
        let flight = try #require(stage.controller.flight)
        let story = try #require(stage.controller.view)
        let screen = stage.context.containerView.bounds
        #expect(flight.isNarrow)
        expectCorners(flight.corners, of: screen)
        #expect(stage.card.isHidden)
        var previousHeight = screen.height
        var previousPicture: CGFloat = 0
        var frames: [CloseFrame] = []
        var landing: TimeInterval?
        let foreseen = try #require(flight.foreseenLanding)
        for time in stride(from: 0.0, to: 2, by: 1.0 / 120) {
            let isInPlace = flight.update(at: time)
            let xs = flight.corners.map(\.x), ys = flight.corners.map(\.y)
            let width = xs.max()! - xs.min()!, height = ys.max()! - ys.min()!
            // The width and the height each shrink to the pill's, as they grew on the open: no barrel
            #expect(width >= card.width - 0.5)
            #expect(height <= previousHeight + 0.5, "\(time): \(previousHeight) → \(height)")
            previousHeight = height
            // Only the pill's own picture lands, inside the window and fitted into it at its own proportions, never over
            // it
            #expect(flight.clip.alpha == 1)
            expectFrame(flight.inside.bounds, CGRect(origin: .zero, size: card.size))
            expectPicture(in: flight, card: card)
            expectUnstretched(flight, card: card)
            expectRounded(flight)
            // As the open backwards, the story crossfades into the pill's picture over the pill's color
            expectCrossfade(of: story, in: flight)
            #expect(flight.pictureLayer.alpha >= previousPicture - 0.0001, "\(time)")
            previousPicture = flight.pictureLayer.alpha
            frames.append((time, story.alpha, stage.controller.contentAlpha, flight.pictureLayer.alpha))
            if isInPlace {
                landing = time
                break
            }
        }
        let landed = try #require(landing)
        // Both fades fit into the flight, timed from the landing it foresaw
        expectCloseFades(frames, landed: landed, foreseen: foreseen)
        #expect(stage.controller.contentAlpha == 0)
        // The window hands over within a point of the pill, with the pill's picture fully shown in it
        for (corner, place) in zip(flight.corners, [CGPoint(x: card.minX, y: card.minY), CGPoint(x: card.maxX, y: card.minY),
                                                    CGPoint(x: card.minX, y: card.maxY), CGPoint(x: card.maxX, y: card.maxY)]) {
            #expect(abs(corner.x - place.x) < 1 && abs(corner.y - place.y) < 1, "\(flight.corners)")
        }
        #expect(flight.pictureLayer.alpha == 1 && flight.inside.alpha == 1 && story.alpha == 0)
        #expect(abs(flight.inside.transform.a - 1) < 0.01)
        // The pill takes over at its own size, with nothing to settle, and on the screen's own clock only once the
        // window is within a point of it too
        try await waitUntil { stage.card.isHidden == false }
        for (corner, place) in zip(flight.corners, [CGPoint(x: card.minX, y: card.minY), CGPoint(x: card.maxX, y: card.minY),
                                                    CGPoint(x: card.minX, y: card.maxY), CGPoint(x: card.maxX, y: card.maxY)]) {
            #expect(abs(corner.x - place.x) < 1 && abs(corner.y - place.y) < 1, "\(flight.corners)")
        }
        #expect(flight.view.alpha == 0)
        #expect(stage.card.transform == .identity)
        #expect(stage.card.layer.animationKeys()?.isEmpty != false)
        try await waitUntil { stage.context.isCompleted == true }
        #expect(stage.card.transform == .identity)
        #expect(stage.card.layer.animationKeys()?.isEmpty != false)
    }

    /// The pill flies as itself, exactly as at rest: in a window larger than it, its picture shows at its own size, its
    /// triangle and its whole label, only its rim left out, and in a window smaller than it only uniformly smaller
    @Test(arguments: [true, false])
    func pillFliesExactlyAsItLooksAtRest(_ isPresenting: Bool) throws {
        let card = CGRect(x: 106, y: 420, width: 190, height: 30)
        let stage = try StoryTransitionStage(isPresenting: isPresenting, card: card, cornerRadius: 15, keepsViewVisible: true,
                                             screenColor: .black, label: "How Futures Work", rim: .white)
        defer { stage.window.isHidden = true }
        StoriesTransition(isPresenting: isPresenting).animateTransition(using: stage.context)
        let flight = try #require(stage.controller.flight)
        // Everything 12 pt from the ends, where the triangle starts and the label ends, and the label's whole height show,
        // and the rim does not
        let contents = try #require(flight.interior.layer.mask?.contents)
        let mask = contents as! CGImage
        let scale = CGFloat(mask.width) / card.width
        for point in [CGPoint(x: 12, y: 15), CGPoint(x: 16.5, y: 15), CGPoint(x: card.width - 12, y: 15), CGPoint(x: 95, y: 9), CGPoint(x: 95, y: 21)] {
            #expect(opacity(of: mask, at: CGPoint(x: point.x * scale, y: point.y * scale)) == 255, "\(point)")
        }
        for point in [CGPoint(x: 95, y: 0.5), CGPoint(x: 0.5, y: 15), CGPoint(x: card.width - 0.5, y: 15), CGPoint(x: 95, y: 29.5)] {
            #expect(opacity(of: mask, at: CGPoint(x: point.x * scale, y: point.y * scale)) == 0, "\(point)")
        }
        var wasLarger = false
        for time in stride(from: 0.0, to: 1, by: 1.0 / 120) {
            let isInPlace = flight.update(at: time)
            let window = flight.clip.bounds.size
            expectCrossfade(of: stage.controller.view, in: flight)
            if window.width >= card.width, window.height >= card.height {
                wasLarger = wasLarger || window.height > card.height * 1.5
                #expect(flight.interior.transform == .identity && flight.inside.transform == .identity, "\(time): \(window)")
            } else {
                let smaller = min(window.width / card.width, window.height / card.height)
                #expect(abs(flight.interior.transform.a - smaller) < 0.0001 && flight.interior.transform.a == flight.interior.transform.d)
            }
            if isInPlace, !isPresenting { break }
        }
        #expect(wasLarger)
    }

    /// A pill's window takes the color most of the pill's interior shows at rest, opaque, neither its label's nor its
    /// rim's, so the pill's color covers the whole window and its label shows on it as on the pill
    @Test func pillsWindowTakesTheColorOfThePillsInterior() throws {
        let card = CGRect(x: 106, y: 420, width: 190, height: 30)
        let stage = try StoryTransitionStage(isPresenting: false, card: card, cornerRadius: 15, keepsViewVisible: true,
                                             cardColor: UIColor(red: 0.2, green: 0.4, blue: 0.9, alpha: 1), screenColor: .black,
                                             label: "How futures work", rim: .white)
        defer { stage.window.isHidden = true }
        StoriesTransition(isPresenting: false).animateTransition(using: stage.context)
        let flight = try #require(stage.controller.flight)
        var (red, green, blue, alpha): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        _ = flight.sourceColor?.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        #expect(abs(red - 0.2) < 0.03 && abs(green - 0.4) < 0.03 && abs(blue - 0.9) < 0.03 && alpha == 1, "\(String(describing: flight.sourceColor))")
        flight.update(at: 0)
        expectCrossfade(of: stage.controller.view, in: flight)
    }

    /// A translucent pill shows the screen behind it: the window ends in the pill as the screen showed it at rest, before
    /// the stories opened, over the color it showed there, and gives way to the pill, which it shows the very picture of,
    /// over a frame
    @Test func closeIntoATranslucentPillEndsInThePillAsTheScreenShowedIt() async throws {
        let card = CGRect(x: 106, y: 420, width: 190, height: 30)
        // A pill in blue at 20 % on a screen of gray at 60 %, which shows as 48 % red and green and 68 % blue
        let stage = try StoryTransitionStage(isPresenting: false, card: card, cornerRadius: 15, keepsViewVisible: true,
                                             cardColor: UIColor.blue.withAlphaComponent(0.2), screenColor: UIColor(red: 0.6, green: 0.6, blue: 0.6, alpha: 1))
        defer { stage.window.isHidden = true }
        StoriesTransition(isPresenting: false).animateTransition(using: stage.context)
        let flight = try #require(stage.controller.flight)
        expectColor(flight.sourceColor, UIColor(red: 0.48, green: 0.48, blue: 0.68, alpha: 1))
        var landing: TimeInterval?
        for time in stride(from: 0.0, to: 2, by: 1.0 / 120) where flight.update(at: time) {
            landing = time
            break
        }
        _ = try #require(landing)
        #expect(flight.pictureLayer.alpha == 1 && flight.inside.alpha == 1 && stage.controller.view.alpha == 0)
        expectColor(flight.pictureBackground.backgroundColor, UIColor(red: 0.48, green: 0.48, blue: 0.68, alpha: 1))
        // The picture in the window is the pill as the screen shows it, cut to its capsule: clear in its corners, opaque
        // in its middle, so no square of the screen shows around it
        let picture = try #require(flight.inside.image?.cgImage)
        let scale = CGFloat(picture.width) / card.width
        #expect(opacity(of: picture, at: CGPoint(x: 1, y: 1)) == 0 && opacity(of: picture, at: CGPoint(x: picture.width - 2, y: picture.height - 2)) == 0)
        #expect(opacity(of: picture, at: CGPoint(x: card.width / 2 * scale, y: card.height / 2 * scale)) == 255)
        expectColor(color(of: picture, at: CGPoint(x: card.width / 2 * scale, y: card.height / 2 * scale)),
                    UIColor(red: 0.48, green: 0.48, blue: 0.68, alpha: 1))
        try await waitUntil { stage.card.isHidden == false }
        let fade = try #require(flight.view.layer.animation(forKey: "opacity"))
        #expect(fade.duration > 0 && fade.duration <= 1.0 / 60 + 0.0001)
        try await waitUntil { stage.context.isCompleted == true }
        #expect(flight.view.superview == nil)
    }

    @Test func closeWhileTheStoriesOpenTurnsEachCornerBackFromWhereItIsAtTheSpeedItHas() async throws {
        let stage = try StoryTransitionStage(isPresenting: true)
        defer { stage.window.isHidden = true }
        StoriesTransition(isPresenting: true).animateTransition(using: stage.context)
        let flight = try #require(stage.controller.flight)
        flight.update(at: 0.08)
        let turned = flight.corners
        let progress = flight.progress
        #expect(flight.openness > 0.1 && flight.openness < 0.9)
        let closing = StoryTransitionContext(controller: stage.controller, isPresenting: false)
        let transition = StoriesTransition(isPresenting: false)
        transition.animateTransition(using: closing)
        // The same window turns back, without a jump, and each corner first carries on a little the way it was going
        #expect(stage.controller.flight === flight)
        #expect(flight.corners == turned)
        flight.update(at: 1.0 / 120)
        #expect(flight.progress.indices.allSatisfy { flight.progress[$0] > progress[$0] })
        // The picture shows as on any close: only ever more, and fully by the time the window hands over
        var time = 1.0 / 120
        var previousAlpha = flight.pictureLayer.alpha
        while !flight.update(at: time), time < 2 {
            #expect(flight.pictureLayer.alpha >= previousAlpha - 0.0001)
            previousAlpha = flight.pictureLayer.alpha
            expectPicture(in: flight, card: stage.card.frame)
            time += 1.0 / 120
        }
        #expect(flight.pictureLayer.alpha == 1)
        try await waitUntil { closing.isCompleted == true }
        #expect(stage.controller.flight == nil)
        #expect(flight.view.superview == nil)
        #expect(stage.controller.view.superview == nil)
        #expect(!stage.card.isHidden)
    }

    @Test func aLateFrameSlowsATransitionDownRatherThanSkippingPartOfIt() {
        var times: [TimeInterval] = []
        var ended = false
        let driver = StoriesFrameDriver { time in
            times.append(time)
            return time >= 0.1
        }
        driver.onEnd = { ended = true }
        driver.step(timestamp: 50)
        driver.step(timestamp: 50 + 1.0 / 60)
        // A frame 300 ms late moves the motion on by a thirtieth of a second
        driver.step(timestamp: 50 + 1.0 / 60 + 0.3)
        #expect(times.count == 3)
        #expect(times[0] == 0)
        #expect(abs(times[1] - 1.0 / 60) < 1e-9)
        #expect(abs(times[2] - (1.0 / 60 + 1.0 / 30)) < 1e-9)
        #expect(!ended)
        driver.step(timestamp: 50 + 0.4)
        driver.step(timestamp: 50 + 0.45)
        #expect(ended)
        // UI Lab's slow motion runs the time a quarter as fast
        var slowTimes: [TimeInterval] = []
        let slow = StoriesFrameDriver(timeScale: 0.25) { time in
            slowTimes.append(time)
            return false
        }
        slow.step(timestamp: 10)
        slow.step(timestamp: 10 + 1.0 / 60)
        #expect(abs(slowTimes[1] - 0.25 / 60) < 1e-9)
    }

    @Test func draggedStoryClosesFromTheCornersTheFingerLeft() async throws {
        let stage = try StoryTransitionStage(isPresenting: false)
        defer { stage.window.isHidden = true }
        let pan = StoryPanGesture()
        pan.phase = .began
        stage.controller.perform(NSSelectorFromString("panned:"), with: pan)
        pan.distance = 300
        pan.phase = .changed
        stage.controller.perform(NSSelectorFromString("panned:"), with: pan)
        let drag = try #require(stage.controller.drag)
        for time in stride(from: 1.0 / 60, through: 0.08, by: 1.0 / 60) { drag.step(to: time) }
        let dragged = try #require(stage.controller.dismissalWindow)
        #expect(dragged.rect.width < 402 && dragged.rect.width >= 402 * 0.5)
        let transition = StoriesTransition(isPresenting: false)
        transition.animateTransition(using: stage.context)
        let flight = try #require(stage.controller.flight)
        for (corner, expected) in zip(flight.corners, dragged.corners) {
            #expect(abs(corner.x - expected.x) < 0.001 && abs(corner.y - expected.y) < 0.001)
        }
        // The story itself is only scaled into the window, which the flight maps onto the corners
        let transform = stage.controller.view.layer.transform
        #expect(transform.m14 == 0 && transform.m24 == 0 && transform.m11 == transform.m22)
    }

    /// The source hides as soon as the stories are dragged, even a pill that stays in place under them, and a pill
    /// shows again if the drag is let go of before the stories close; a banner stays hidden under the open stories
    @Test(arguments: [true, false])
    func dragHidesTheSourceAtOnceAndACancelledOneShowsAKeptSourceAgain(_ isPill: Bool) async throws {
        let card = isPill ? CGRect(x: 106, y: 420, width: 190, height: 30) : CGRect(x: 16, y: 120, width: 370, height: 270)
        let stage = try StoryTransitionStage(isPresenting: false, card: card, cornerRadius: isPill ? 15 : 26, keepsViewVisible: isPill)
        defer { stage.window.isHidden = true }
        #expect(stage.card.isHidden == !isPill)
        let pan = StoryPanGesture()
        pan.phase = .began
        stage.controller.perform(NSSelectorFromString("panned:"), with: pan)
        #expect(stage.card.isHidden)
        pan.distance = 40
        pan.phase = .changed
        stage.controller.perform(NSSelectorFromString("panned:"), with: pan)
        #expect(stage.card.isHidden)
        pan.phase = .cancelled
        stage.controller.perform(NSSelectorFromString("panned:"), with: pan)
        try await waitUntil { stage.controller.dismissalWindow == nil }
        #expect(stage.card.isHidden == !isPill)
    }

    /// A flick into the pill or the banner: the close starts exactly where the finger left the window
    @Test(arguments: [CGRect(x: 106, y: 800, width: 190, height: 30), CGRect(x: 16, y: 560, width: 370, height: 270)])
    func flungCloseStartsFromTheWindowTheFingerLeft(_ card: CGRect) throws {
        let stage = try StoryTransitionStage(isPresenting: false, card: card, cornerRadius: card.height < 100 ? 15 : 26,
                                             keepsViewVisible: card.height < 100)
        defer { stage.window.isHidden = true }
        try flick(stage)
        let dragged = try #require(stage.controller.dismissalWindow)
        StoriesTransition(isPresenting: false).animateTransition(using: stage.context)
        let flight = try #require(stage.controller.flight)
        flight.update(at: 0)
        for (corner, left) in zip(flight.corners, dragged.corners) {
            #expect(hypot(corner.x - left.x, corner.y - left.y) < 1, "\(flight.corners) \(dragged.corners)")
        }
    }

    /// As iOS closes an app into its icon, a fast swipe and a slow one look different: a flick flies much quicker and
    /// carries the window on past the source's size, uniformly, and the source springs back up from there; a slow swipe
    /// lands at the source's size or a little above
    @Test(arguments: [CGRect(x: 106, y: 800, width: 190, height: 30), CGRect(x: 171, y: 760, width: 60, height: 60)])
    func flickClosesQuickerAndCarriesTheWindowPastTheSourceWhichSpringsBack(_ card: CGRect) async throws {
        let isPill = card.width > card.height * 3
        var flights: [TimeInterval] = []
        for (name, duration) in [("slow swipe", 1.2), ("flick", 0.05)] {
            let stage = try StoryTransitionStage(isPresenting: false, card: card, cornerRadius: isPill ? 15 : 14, keepsViewVisible: isPill)
            defer { stage.window.isHidden = true }
            try drag(stage, by: 250, over: duration)
            StoriesTransition(isPresenting: false).animateTransition(using: stage.context)
            let flight = try #require(stage.controller.flight)
            flights.append(flight.duration)
            var landing: TimeInterval?
            for time in stride(from: 0.0, to: 2, by: 1.0 / 120) {
                let isInPlace = flight.update(at: time)
                if isPill {
                    // The pill's window has the pill's proportions over the last quarter of the way, however small
                    let window = flight.clip.bounds.size
                    if flight.openness <= 0.25 {
                        #expect(window.width / window.height >= card.width / card.height * 0.9, "\(name) \(time): \(window)")
                    }
                    expectPicture(in: flight, card: card)
                    expectUnstretched(flight, card: card)
                }
                if isInPlace {
                    landing = time
                    break
                }
            }
            _ = try #require(landing, "\(name)")
            // The window ends on the source, where the source takes over: only its scale goes on, never a place
            #expect(hypot(flight.windowOffset.x, flight.windowOffset.y) < 2, "\(name): \(flight.windowOffset)")
            let scale = flight.landingScale ?? 1
            if name == "flick" {
                // The pill down to 0.88x at most, any other source to 0.75x
                let deepest: CGFloat = isPill ? 0.88 : 0.75
                #expect(flight.isFlicked && scale < (isPill ? 0.95 : 0.85) && scale >= deepest - 0.01, "\(name): handed over at \(scale)x")
            } else {
                #expect(!flight.isFlicked && scale >= 1 && scale <= 1.02, "\(name): handed over at \(scale)x")
            }
            try await waitUntil { stage.card.isHidden == false }
            try await Task.sleep(for: .milliseconds(20))
            let settling = stage.card.layer.presentation()?.transform ?? CATransform3DIdentity
            #expect(abs(settling.m41) < 0.01 && abs(settling.m42) < 0.01, "\(name): \(settling)")
            if name == "flick" { #expect(settling.m11 < 1, "\(name): \(settling.m11)x 20 ms after it took over") }
            try await waitUntil { stage.card.layer.animationKeys()?.isEmpty != false }
            #expect(stage.card.transform == .identity)
        }
        // The flick's flight is at least 30 % shorter
        #expect(flights[1] <= flights[0] * 0.7, "Slow swipe in \(flights[0]) s, flick in \(flights[1]) s")
    }

    /// As an app and its icon, the story and the pill's picture crossfade, both showing halfway through, and a flick into
    /// the pill fits both its fades into its flight from its first frame: the story's content fades out over the story's
    /// background, which stays opaque, and from when it is half gone the story crossfades into the pill's picture, over
    /// the pill's color, whose label never grows more than the window is wider than the pill
    @Test func flickIntoThePillFitsItsFadesIntoItsFlight() async throws {
        let card = CGRect(x: 106, y: 800, width: 190, height: 30)
        let stage = try StoryTransitionStage(isPresenting: false, card: card, cornerRadius: 15, keepsViewVisible: true)
        defer { stage.window.isHidden = true }
        try drag(stage, by: 250, over: 0.05)
        StoriesTransition(isPresenting: false).animateTransition(using: stage.context)
        let flight = try #require(stage.controller.flight)
        let story = try #require(stage.controller.view)
        #expect(flight.isFlicked)
        let foreseen = try #require(flight.foreseenLanding)
        var frames: [CloseFrame] = []
        var landing: TimeInterval?
        for time in stride(from: 0.0, to: 2, by: 1.0 / 120) {
            let isInPlace = flight.update(at: time)
            expectCrossfade(of: story, in: flight)
            frames.append((time, story.alpha, stage.controller.contentAlpha, flight.pictureLayer.alpha))
            if flight.pictureLayer.alpha > 0 {
                #expect(flight.interior.transform.a <= flight.clip.bounds.width / card.width + 0.0001, "\(time): \(flight.interior.transform.a)")
            }
            if isInPlace {
                landing = time
                break
            }
        }
        let landed = try #require(landing)
        expectCloseFades(frames, landed: landed, foreseen: foreseen)
        #expect(flight.pictureLayer.alpha == 1 && flight.inside.alpha == 1 && story.alpha == 0 && stage.controller.contentAlpha == 0)
        try await waitUntil { stage.card.isHidden == false }
        try await waitUntil { stage.context.isCompleted == true }
    }

    /// A close whose flight is shorter than its fades, as when the window is let go of right over the pill, still ends
    /// its crossfade by 90 % of the flight, or 80 ms after the content is half gone, and the window rests on the pill
    /// until both fades have ended
    @Test func shortCloseStillFitsItsCrossfadeIntoItsFlight() throws {
        let container = UIView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        let window = UIWindow(frame: container.bounds)
        window.addSubview(container)
        window.isHidden = false
        defer { window.isHidden = true }
        let card = CGRect(x: 106, y: 420, width: 190, height: 30)
        let story = UIView()
        let flight = StoriesFlight(story: story, screenSize: container.bounds.size, picture: nil, backdrop: nil,
                                   source: .init(frame: card, radius: 15, backdrop: 0),
                                   open: .init(frame: card.insetBy(dx: -2, dy: -2), radius: 17, backdrop: 0), openness: 1, in: container)
        flight.sourceColor = .blue
        var content: CGFloat = 1
        flight.showContent = { content = $0 }
        // A pill's window starts a little taller than the pill, so even 2 pt from it the window lands within 120 ms only
        // on a quick spring
        flight.fly(to: 0, spring: StoriesSpring(damping: 0.9, response: 0.15), glide: .zero) {}
        defer { flight.release(into: nil, frame: container.bounds) }
        let foreseen = try #require(flight.foreseenLanding)
        #expect(foreseen < 0.12, "\(foreseen)")
        var frames: [CloseFrame] = []
        var landing: TimeInterval?
        for time in stride(from: 0.0, to: 1, by: 1.0 / 120) {
            let isInPlace = flight.update(at: time)
            expectCrossfade(of: story, in: flight)
            frames.append((time, story.alpha, content, flight.pictureLayer.alpha))
            if isInPlace {
                landing = time
                break
            }
        }
        let landed = try #require(landing)
        expectCloseFades(frames, landed: landed, foreseen: foreseen)
    }

    /// The window's middle flies on at the finger's speed both ways: let go of while moving across, the window first
    /// swings that way off the straight way to the source, then comes back to land on the source
    @Test func flickAcrossBendsTheWindowsWayThatWayBeforeItLandsOnTheSource() async throws {
        let card = CGRect(x: 171, y: 760, width: 60, height: 60)
        var swings: [CGFloat] = []
        for across: CGFloat in [0, 1_500] {
            let stage = try StoryTransitionStage(isPresenting: false, card: card, cornerRadius: 14)
            defer { stage.window.isHidden = true }
            let pan = try drag(stage, by: 250, over: 1.2)
            let window = try #require(stage.controller.drag)
            for time in stride(from: 1.25, through: 2.5, by: 1.0 / 60) { window.step(to: time) }
            // The finger is let go of moving down toward the source, and across as given
            pan.speed = CGPoint(x: across, y: 2_000)
            stage.controller.perform(NSSelectorFromString("panned:"), with: pan)
            let released = try #require(stage.controller.dismissalWindow)
            let start = released.corners.reduce(0) { $0 + $1.x / 4 }
            StoriesTransition(isPresenting: false).animateTransition(using: stage.context)
            let flight = try #require(stage.controller.flight)
            var swing: CGFloat = 0
            var landing: TimeInterval?
            for time in stride(from: 0.0, to: 2, by: 1.0 / 120) {
                let isInPlace = flight.update(at: time)
                swing = max(swing, flight.corners.reduce(0) { $0 + $1.x / 4 } - start)
                if isInPlace {
                    landing = time
                    break
                }
            }
            _ = try #require(landing, "\(across)")
            #expect(hypot(flight.windowOffset.x, flight.windowOffset.y) < 2, "\(across): \(flight.windowOffset)")
            swings.append(swing)
        }
        // Straight at the source below, the window stays on its way; moving across, it swings well off it
        #expect(swings[0] < 1 && swings[1] > 10, "\(swings)")
    }

    /// The story plays from the first frame of the open, as an app shows its live content while it opens
    @Test func storyPlaysWhileTheStoriesOpen() async throws {
        // A window shows, and UIKit presents in it, only on a scene of the test host
        guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene else { return }
        let root = StoryAppearingController()
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        window.rootViewController = root
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let card = UIView(frame: CGRect(x: 16, y: 120, width: 370, height: 270))
        card.backgroundColor = .blue
        root.view.addSubview(card)
        try await waitUntil { root.hasAppeared }
        let clock = StoryClockProbe()
        let controller = StoriesViewController(pages: [
            .init(id: "intro", title: "Title", body: "Body", duration: 7, makeScene: { clock }),
            .init(id: "next", title: "Title", body: "Body", buttonTitle: "Next"),
        ])
        controller.isMotionEnabled = { true }
        controller.presentationSource = StoriesPresentationSource(view: card)
        root.present(controller, animated: true)
        try await waitUntil { controller.flight != nil }
        try await waitUntil { (clock.times.max() ?? 0) > 0 }
        #expect(controller.flight != nil, "The open had ended before the story played")
        #expect(controller.isOpening && !controller.playback.isPaused)
        try await waitUntil { controller.flight == nil }
        #expect(!controller.isOpening)
        controller.dismiss(animated: false)
    }

    @Test func screenBehindBlursDimsAndRecedesWithTheWayAndComesBackWithADrag() async throws {
        // A window shows, and UIKit presents in it, only on a scene of the test host
        guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene else { return }
        let root = StoryAppearingController()
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = root
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        root.view.backgroundColor = .systemGroupedBackground
        let card = UIView(frame: CGRect(x: 16, y: 120, width: 370, height: 270))
        card.backgroundColor = .blue
        root.view.addSubview(card)
        // UIKit presents from a screen only once it has appeared
        try await waitUntil { root.hasAppeared }
        let controller = StoriesViewController(pages: [.init(id: "intro", title: "Title", body: "Body", buttonTitle: "Next")])
        controller.isMotionEnabled = { true }
        controller.presentationSource = StoriesPresentationSource(view: card)
        root.present(controller, animated: true)
        try await waitUntil { controller.flight != nil }
        let flight = try #require(controller.flight)
        let backdrop = try #require(controller.backdrop)
        for time in [0.0, 0.1, 10] {
            flight.update(at: time)
            let way = CGFloat(min(1, flight.openness))
            #expect(abs(backdrop.dim.alpha - 0.2 * way) < 0.001)
            #expect(abs(root.view.transform.a - (1 - 0.06 * way)) < 0.001)
            #expect(abs(backdrop.blur.blurRadius - 20 * way) < 0.01)
            #expect(backdrop.blur.isHidden == (way == 0))
            if time == 0.1 {
                #expect(way > 0.1 && way < 0.9)
                #expect(root.view.clipsToBounds)
                // Around the receding screen shows the screen's own light background across the whole window, never
                // black, and the blur and the dim go over it
                let parent = try #require(root.view.superview)
                #expect(backdrop.fill.superview === parent)
                #expect((parent.subviews.firstIndex(of: backdrop.fill) ?? .max) < (parent.subviews.firstIndex(of: root.view) ?? 0))
                #expect(backdrop.fill.frame == parent.bounds)
                expectColor(backdrop.fill.backgroundColor, UIColor.systemGroupedBackground.resolvedColor(with: UITraitCollection(userInterfaceStyle: .light)))
            }
        }
        // Once open, the screen behind stays blurred and dimmed, and stops receding where the stories cover it
        try await waitUntil { controller.flight == nil }
        #expect(backdrop.fill.superview == nil)
        #expect(abs(backdrop.blur.blurRadius - 20) < 0.01 && !backdrop.blur.isHidden)
        #expect(abs(backdrop.dim.alpha - 0.2) < 0.001)
        #expect(root.view.transform == .identity)
        // Dragged down, the stories shrink, and the screen behind comes back as far as they have on their way to 70 %
        let pan = StoryPanGesture()
        pan.start = CGPoint(x: 201, y: 100)
        pan.phase = .began
        controller.perform(NSSelectorFromString("panned:"), with: pan)
        pan.distance = 30
        pan.phase = .changed
        controller.perform(NSSelectorFromString("panned:"), with: pan)
        let target = try #require(controller.dismissalWindow?.rect)
        try await waitUntil {
            let corners = controller.dismissalWindow?.corners ?? []
            return corners.count == 4 && zip(corners, (0..<4).map { StoriesFlight.corner($0, of: target) }).allSatisfy {
                hypot($0.x - $1.x, $0.y - $1.y) < 0.5
            }
        }
        let corners = try #require(controller.dismissalWindow?.corners)
        let shrunk = (corners[1].x - corners[0].x + corners[3].x - corners[2].x) / 2 / 402
        let back = 1 - (1 - shrunk) / 0.3
        #expect(shrunk < 0.99 && back > 0.1, "\(shrunk)")
        #expect(abs(backdrop.dim.alpha - 0.2 * back) < 0.001)
        #expect(abs(backdrop.blur.blurRadius - 20 * back) < 0.05)
        #expect(abs(root.view.transform.a - (1 - 0.06 * back)) < 0.001)
        pan.phase = .cancelled
        controller.perform(NSSelectorFromString("panned:"), with: pan)
        try await waitUntil { controller.dismissalWindow == nil }
        #expect(abs(backdrop.dim.alpha - 0.2) < 0.001)
        #expect(root.view.transform == .identity)
        // Closed, the screen behind is as it was
        controller.dismiss(animated: true)
        try await waitUntil { controller.presentingViewController == nil }
        #expect(backdrop.blur.superview == nil && backdrop.dim.superview == nil && backdrop.fill.superview == nil)
        #expect(root.view.transform == .identity)
        #expect(!root.view.clipsToBounds)
        #expect(!card.isHidden)
    }

    @Test func storiesShrinkAndFadeWhereTheSourceIsGone() async throws {
        let stage = try StoryTransitionStage(isPresenting: false)
        defer { stage.window.isHidden = true }
        stage.card.removeFromSuperview()
        let transition = StoriesTransition(isPresenting: false)
        #expect(transition.transitionDuration(using: stage.context) == 0.25)
        transition.animateTransition(using: stage.context)
        #expect(stage.controller.flight == nil)
        try await Task.sleep(for: .milliseconds(80))
        let story = try #require(stage.controller.view)
        #expect(story.alpha > 0 && story.alpha < 1)
        try await waitUntil { stage.context.isCompleted == true }
        #expect(story.superview == nil)
        #expect(story.alpha == 1)
    }

    /// Drags the stories 150 pt down in a tenth of a second, fast enough to fling them, and leaves the finger there
    private func flick(_ stage: StoryTransitionStage) throws {
        try drag(stage, by: 150, over: 0.1)
    }

    /// Drags the stories `distance` down over `duration` at an even speed, and leaves the finger there
    @discardableResult
    private func drag(_ stage: StoryTransitionStage, by distance: CGFloat, over duration: TimeInterval) throws -> StoryPanGesture {
        let pan = StoryPanGesture()
        pan.phase = .began
        stage.controller.perform(NSSelectorFromString("panned:"), with: pan)
        let drag = try #require(stage.controller.drag)
        let steps = max(1, Int((duration * 120).rounded()))
        pan.speed = CGPoint(x: 0, y: distance / duration)
        for step in 1...steps {
            pan.distance = distance * CGFloat(step) / CGFloat(steps)
            pan.phase = .changed
            stage.controller.perform(NSSelectorFromString("panned:"), with: pan)
            drag.step(to: Double(step) / 120)
        }
        return pan
    }

    /// The story keeps its full-size layout and fills the window uniformly from its top, centered across, inside the
    /// window, so it is drawn through the window's perspective: a window wider than the screen's shape crops the story's
    /// bottom, a taller one its sides evenly, and nothing ever shows beside it
    private func expectStory(_ story: UIView, in flight: StoriesFlight, screen: CGSize, sourceLocation: SourceLocation = #_sourceLocation) {
        let transform = story.transform, clip = flight.clip.bounds.size, frame = story.frame
        #expect(story.superview === flight.clip, sourceLocation: sourceLocation)
        #expect(story.bounds.size == screen, sourceLocation: sourceLocation)
        #expect(transform.a == transform.d && transform.b == 0 && transform.c == 0, sourceLocation: sourceLocation)
        #expect(abs(frame.minY) < 0.001 && abs(frame.midX - clip.width / 2) < 0.001, "\(frame) in \(clip)", sourceLocation: sourceLocation)
        #expect(frame.width >= clip.width - 0.001 && frame.height >= clip.height - 0.001
                && (abs(frame.width - clip.width) < 0.001 || abs(frame.height - clip.height) < 0.001),
                "\(frame) in \(clip)", sourceLocation: sourceLocation)
    }

    /// The card's picture stands in the window's middle, inside the window, so it is drawn through the window's
    /// perspective: a small card's fills the window, cropped by it, a banner's is as wide as it, and a pill's shows
    /// exactly as at rest, at its own size, uniformly smaller only in a window smaller than it
    private func expectPicture(in flight: StoriesFlight, card: CGRect, sourceLocation: SourceLocation = #_sourceLocation) {
        let picture = flight.inside, clip = flight.clip.bounds.size
        #expect(picture.superview === flight.pictureLayer, sourceLocation: sourceLocation)
        // A pill's outline and rim show only once the window is about its size; larger, only its interior shows
        if flight.isNarrow {
            #expect(flight.interior.transform == picture.transform && flight.interior.center == picture.center, sourceLocation: sourceLocation)
            if max(clip.width / card.width, clip.height / card.height) > 1.15 + 0.001 {
                #expect(picture.alpha == 0, "\(clip)", sourceLocation: sourceLocation)
            }
        }
        #expect(picture.transform.a == picture.transform.d && picture.transform.b == 0 && picture.transform.c == 0,
                sourceLocation: sourceLocation)
        let shown = CGSize(width: card.width * picture.transform.a, height: card.height * picture.transform.a)
        if flight.isWide {
            #expect(abs(shown.width - clip.width) < 0.01, "\(shown) in \(clip)", sourceLocation: sourceLocation)
        } else if flight.isNarrow {
            let scale = min(1, clip.width / card.width, clip.height / card.height)
            #expect(abs(picture.transform.a - scale) < 0.0001, "\(shown) in \(clip)", sourceLocation: sourceLocation)
        } else {
            #expect(shown.width >= clip.width - 0.01 && shown.height >= clip.height - 0.01
                    && (abs(shown.width - clip.width) < 0.01 || abs(shown.height - clip.height) < 0.01),
                    "\(shown) in \(clip)", sourceLocation: sourceLocation)
        }
        #expect(abs(picture.center.x - clip.width / 2) < 0.001 && abs(picture.center.y - clip.height / 2) < 0.001,
                sourceLocation: sourceLocation)
    }

    /// Where `point`, in `layer`'s own space, is drawn in its superlayer's, through the layer's transform
    private func project(_ point: CGPoint, through layer: CALayer) -> CGPoint {
        let t = layer.transform
        let x = point.x - layer.bounds.minX - layer.bounds.width * layer.anchorPoint.x
        let y = point.y - layer.bounds.minY - layer.bounds.height * layer.anchorPoint.y
        let w = x * t.m14 + y * t.m24 + t.m44
        return CGPoint(x: layer.position.x + (x * t.m11 + y * t.m21 + t.m41) / w, y: layer.position.y + (x * t.m12 + y * t.m22 + t.m42) / w)
    }

    /// The window's corners stand on `rect`'s: top left, top right, bottom left, bottom right
    private func expectCorners(_ corners: [CGPoint], of rect: CGRect, sourceLocation: SourceLocation = #_sourceLocation) {
        let expected = [CGPoint(x: rect.minX, y: rect.minY), CGPoint(x: rect.maxX, y: rect.minY),
                        CGPoint(x: rect.minX, y: rect.maxY), CGPoint(x: rect.maxX, y: rect.maxY)]
        #expect(corners.count == 4, sourceLocation: sourceLocation)
        for (corner, point) in zip(corners, expected) {
            #expect(abs(corner.x - point.x) < 0.01 && abs(corner.y - point.y) < 0.01, "\(corners)", sourceLocation: sourceLocation)
        }
    }

    /// The window is drawn in perspective, not only scaled
    private func clipIsProjective(_ clip: UIView) -> Bool {
        let transform = clip.layer.transform
        return abs(transform.m14) > 1e-7 || abs(transform.m24) > 1e-7
    }

    private func expectColor(_ color: UIColor?, _ expected: UIColor, sourceLocation: SourceLocation = #_sourceLocation) {
        var (r1, g1, b1, a1): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        var (r2, g2, b2, a2): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        _ = color?.getRed(&r1, green: &g1, blue: &b1, alpha: &a1)
        _ = expected.getRed(&r2, green: &g2, blue: &b2, alpha: &a2)
        #expect(abs(r1 - r2) < 0.01 && abs(g1 - g2) < 0.01 && abs(b1 - b2) < 0.01 && abs(a1 - a2) < 0.01,
                "\(String(describing: color))", sourceLocation: sourceLocation)
    }

    /// The pill's window is drawn as large as its corners stand apart, so nothing in it is stretched, and its picture
    /// keeps its proportions
    private func expectUnstretched(_ flight: StoriesFlight, card: CGRect, sourceLocation: SourceLocation = #_sourceLocation) {
        let corners = flight.corners
        let length = { (a: CGPoint, b: CGPoint) in hypot(b.x - a.x, b.y - a.y) }
        let window = flight.clip.bounds.size
        #expect(abs(window.width - (length(corners[0], corners[1]) + length(corners[2], corners[3])) / 2) < 0.01
                && abs(window.height - (length(corners[0], corners[2]) + length(corners[1], corners[3])) / 2) < 0.01,
                "\(window) \(corners)", sourceLocation: sourceLocation)
        let picture = flight.inside.transform
        #expect(picture.a == picture.d && picture.b == 0 && picture.c == 0, sourceLocation: sourceLocation)
        let image = flight.inside.image?.size ?? .zero
        #expect(abs(image.width - card.width) < 0.01 && abs(image.height - card.height) < 0.01, sourceLocation: sourceLocation)
    }

    /// The window's corners are as round as a capsule's while it is low, and as the open window's from there, never less
    private func expectRounded(_ flight: StoriesFlight, sourceLocation: SourceLocation = #_sourceLocation) {
        let height = flight.clip.bounds.height
        #expect(flight.radius >= min(height / 2, flight.openRadius) - 0.5 && flight.radius <= height / 2 + 0.01,
                "\(flight.radius) at \(flight.clip.bounds.size)", sourceLocation: sourceLocation)
    }

    /// A close's fades, as the landing its flight foresees times them: the content fades out over half the flight, but
    /// 60 ms at least and 120 ms at most, and from when it is half gone the story crossfades into the source's picture
    /// over 60 % of the flight, but 80 ms at least and 150 ms at most, ending by 90 % of the flight unless that leaves it
    /// shorter than 80 ms
    private func closeFades(landing: TimeInterval) -> (content: TimeInterval, start: TimeInterval, crossfade: TimeInterval) {
        let content = min(0.12, max(0.06, 0.5 * landing))
        var crossfade = min(0.15, max(0.08, 0.6 * landing))
        if content / 2 + crossfade > 0.9 * landing { crossfade = max(0.08, 0.9 * landing - content / 2) }
        return (content, content / 2, crossfade)
    }

    /// Both fades of a close fit into its flight from its first frame, timed from the landing it foresaw, and the window
    /// lands as foreseen, to the frame, unless its flight is shorter than its fades, when it rests on the source until
    /// they have ended
    private func expectCloseFades(_ frames: [CloseFrame], landed: TimeInterval, foreseen: TimeInterval,
                                  sourceLocation: SourceLocation = #_sourceLocation) {
        let fades = closeFades(landing: foreseen), frame = 1.0 / 120, slack = 0.0001
        let shown = frames.last { $0.content == 1 }?.time ?? -1, gone = frames.first { $0.content == 0 }?.time ?? .infinity
        let alone = frames.last { $0.picture == 0 }?.time ?? -1, full = frames.first { $0.picture == 1 }?.time ?? .infinity
        let timing = "for a landing at \(foreseen) s: the content from \(shown) s to \(gone) s, the crossfade from \(alone) s to \(full) s"
        // The content fades from the first frame, over its whole time
        #expect(shown <= (frames.first?.time ?? 0) + slack && gone >= fades.content - slack && gone <= fades.content + frame + slack,
                "\(timing)", sourceLocation: sourceLocation)
        // The crossfade starts as the content is half gone and takes its whole time, ending by 90 % of the flight, or
        // 80 ms after it started
        #expect(alone <= fades.start + slack && alone > fades.start - frame - slack, "\(timing)", sourceLocation: sourceLocation)
        #expect(full >= fades.start + fades.crossfade - slack && full <= fades.start + fades.crossfade + frame + slack,
                "\(timing)", sourceLocation: sourceLocation)
        #expect(full <= max(0.9 * foreseen, fades.content / 2 + 0.08) + frame + slack, "\(timing)", sourceLocation: sourceLocation)
        // The story's background stays opaque until the crossfade, by when the content is mostly gone, and halfway
        // through the crossfade both show
        #expect(frames.allSatisfy { $0.content == 1 || $0.picture > 0 || $0.story == 1 }, sourceLocation: sourceLocation)
        if let first = frames.first(where: { $0.picture > 0 }) { #expect(first.content <= 0.5, "\(first)", sourceLocation: sourceLocation) }
        let middle = fades.start + fades.crossfade / 2
        if let halfway = frames.min(by: { abs($0.time - middle) < abs($1.time - middle) }) {
            #expect(halfway.story > 0.25 && halfway.picture > 0.25, "\(halfway)", sourceLocation: sourceLocation)
        }
        // The window lands as foreseen, or once both fades have ended, never waiting on the source otherwise
        let due = max(foreseen, fades.start + fades.crossfade, fades.content)
        #expect(abs(landed - due) <= frame + slack, "Landed at \(landed) s, due at \(due) s, \(timing)", sourceLocation: sourceLocation)
        if foreseen >= 0.13 { #expect(landed - foreseen <= frame + slack, "Landed at \(landed) s, \(timing)", sourceLocation: sourceLocation) }
    }

    /// The story and the source's layer, its picture over a pill's color, crossfade straight into each other in the
    /// window, with nothing else in it. A pill's layer covers the whole window, its color under its label at the same
    /// opacity, so it never shows as a band across the window.
    private func expectCrossfade(of story: UIView, in flight: StoriesFlight, sourceLocation: SourceLocation = #_sourceLocation) {
        let layer = flight.pictureLayer, window = flight.clip.bounds
        #expect(abs(story.alpha + layer.alpha - 1) < 0.0001, "\(story.alpha) and \(layer.alpha)", sourceLocation: sourceLocation)
        #expect(flight.clip.backgroundColor == nil && flight.clip.subviews.allSatisfy { $0 === story || $0 === layer },
                sourceLocation: sourceLocation)
        #expect(abs(layer.frame.width - window.width) < 0.001 && abs(layer.frame.height - window.height) < 0.001
                && abs(layer.frame.minX) < 0.001 && abs(layer.frame.minY) < 0.001 && flight.pictureBackground.frame == layer.bounds,
                "\(layer.frame) in \(window)", sourceLocation: sourceLocation)
        #expect([flight.pictureBackground, flight.interior, flight.inside].allSatisfy { $0.superview === layer }, sourceLocation: sourceLocation)
        // The window casts no shadow
        let layers = sequence(state: [flight.view.layer]) { (queue: inout [CALayer]) -> CALayer? in
            guard !queue.isEmpty else { return nil }
            let next = queue.removeFirst()
            queue.append(contentsOf: next.sublayers ?? [])
            return next
        }
        #expect(layers.allSatisfy { $0.shadowOpacity == 0 }, sourceLocation: sourceLocation)
        if flight.isNarrow {
            let opacity = flight.pictureBackground.backgroundColor?.cgColor.alpha ?? 0
            #expect(opacity == 1 && flight.pictureBackground.alpha == 1 && flight.interior.alpha == 1 && !flight.interior.isHidden,
                    sourceLocation: sourceLocation)
        } else {
            #expect(flight.pictureBackground.backgroundColor == nil && flight.interior.isHidden, sourceLocation: sourceLocation)
        }
    }

    /// The color of an opaque pixel of a picture, counting from its top left
    private func color(of image: CGImage, at point: CGPoint) -> UIColor {
        var pixel: [UInt8] = [0, 0, 0, 0]
        pixel.withUnsafeMutableBytes { bytes in
            guard let context = CGContext(data: bytes.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return }
            context.interpolationQuality = .none
            context.draw(image, in: CGRect(x: -point.x.rounded(.down), y: point.y.rounded(.down) + 1 - CGFloat(image.height),
                                           width: CGFloat(image.width), height: CGFloat(image.height)))
        }
        return UIColor(red: CGFloat(pixel[0]) / 255, green: CGFloat(pixel[1]) / 255, blue: CGFloat(pixel[2]) / 255, alpha: 1)
    }

    /// The opacity of a picture's pixel, from 0 to 255, counting from its top left
    private func opacity(of image: CGImage, at point: CGPoint) -> UInt8 {
        var pixel: [UInt8] = [0, 0, 0, 0]
        pixel.withUnsafeMutableBytes { bytes in
            guard let context = CGContext(data: bytes.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return }
            context.interpolationQuality = .none
            context.draw(image, in: CGRect(x: -point.x.rounded(.down), y: point.y.rounded(.down) + 1 - CGFloat(image.height),
                                           width: CGFloat(image.width), height: CGFloat(image.height)))
        }
        return pixel[3]
    }

    private func expectFrame(_ frame: CGRect, _ expected: CGRect, sourceLocation: SourceLocation = #_sourceLocation) {
        #expect(abs(frame.minX - expected.minX) < 0.001 && abs(frame.minY - expected.minY) < 0.001
                && abs(frame.width - expected.width) < 0.001 && abs(frame.height - expected.height) < 0.001, sourceLocation: sourceLocation)
    }

    private func waitUntil(timeout: TimeInterval = 5, sourceLocation: SourceLocation = #_sourceLocation,
                           _ condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            try #require(Date() < deadline, "Timed out", sourceLocation: sourceLocation)
            try await Task.sleep(for: .milliseconds(10))
        }
    }
}

/// A card on a screen the stories open from, or have opened from and close into
@MainActor private struct StoryTransitionStage {
    let controller: StoriesViewController
    let context: StoryTransitionContext
    let window: UIWindow
    let card: UIView

    /// `screenColor` puts the card on a screen of that color, which shows behind the card but isn't one of its own
    /// backgrounds; `label` writes on the card in white, and `rim` draws its edge in that color. The page draws `makeScene`
    /// if given, and the card is drawn of the parts `morph` gives.
    init(isPresenting: Bool, card cardFrame: CGRect = CGRect(x: 16, y: 120, width: 370, height: 270), cornerRadius: CGFloat = 26,
         keepsViewVisible: Bool = false, cardColor: UIColor = .blue, screenColor: UIColor? = nil, label: String? = nil,
         rim: UIColor? = nil, makeScene: (@MainActor () -> any StoryScene)? = nil, morph: StoriesMorphSource? = nil) throws {
        controller = StoriesViewController(pages: [
            .init(id: "intro", title: "Title", body: "Body", buttonTitle: "Next", makeScene: makeScene),
        ])
        // The stories move whatever other tests do to the app's state, which decides it in the app
        controller.isMotionEnabled = { true }
        context = StoryTransitionContext(controller: controller, isPresenting: isPresenting)
        window = UIWindow(frame: context.containerView.bounds)
        window.rootViewController = context.presenter
        window.makeKeyAndVisible()
        window.addSubview(context.containerView)
        card = UIView(frame: cardFrame)
        card.backgroundColor = cardColor
        card.layer.cornerRadius = cornerRadius
        if let rim {
            card.layer.borderWidth = 1.5
            card.layer.borderColor = rim.cgColor
        }
        if let label {
            let text = UILabel(frame: card.bounds)
            text.text = label
            text.textAlignment = .center
            text.textColor = .white
            text.font = .systemFont(ofSize: 13, weight: .semibold)
            card.addSubview(text)
        }
        if let screenColor {
            let screen = UIView(frame: context.containerView.bounds)
            let background = UIView(frame: screen.bounds)
            background.backgroundColor = screenColor
            screen.addSubview(background)
            screen.addSubview(card)
            context.containerView.addSubview(screen)
        } else {
            context.containerView.addSubview(card)
        }
        let source = StoriesPresentationSource(view: card, cornerRadius: cornerRadius)
        source.keepsViewVisible = keepsViewVisible
        source.morph = morph
        controller.presentationSource = source
        guard !isPresenting else { return }
        let anchor = try #require(source.resolve(in: context.containerView))
        _ = source.makeSnapshot(anchor)
        source.hide(anchor)
        controller.view.frame = context.containerView.bounds
        context.containerView.addSubview(controller.view)
        controller.view.layoutIfNeeded()
    }
}

/// A page's scene with a card of its own, unlike the source's
@MainActor private final class StoryCardScene: UIView, StoryScene {
    let card = UIView(frame: CGRect(x: 40, y: 120, width: 322, height: 200))
    var contentArea: CGRect = .zero

    override init(frame: CGRect) {
        super.init(frame: frame)
        addSubview(card)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    func show(at time: TimeInterval) {}
    func storyPart(_ name: StoryPartName) -> UIView? { name == .card ? card : nil }
    func storyPartIsLikeSource(_ name: StoryPartName) -> Bool { false }
}

/// A source drawn of a title and a card, whose copy grows straight into the page's card
@MainActor private final class StoryMorphSourceProbe: StoriesMorphSource {
    final class Card: StoriesMorphCard {
        let view = UIView()
        let frame = CGRect(x: 200, y: 8, width: 160, height: 166)

        func grow(_ share: CGFloat, toward size: CGSize) -> CGSize {
            let size = size == .zero ? frame.size : size
            return CGSize(width: frame.width + (size.width - frame.width) * share,
                          height: frame.height + (size.height - frame.height) * share)
        }
    }

    let card = Card()

    func morphPictures(in view: UIView) -> [StoriesMorphPicture] {
        [StoriesMorphPicture(name: .title, frame: CGRect(x: 20, y: 30, width: 120, height: 24), image: UIImage(), fontSize: 20),
         StoriesMorphPicture(name: .close, frame: CGRect(x: 337, y: 21, width: 12, height: 12), image: UIImage())]
    }

    func makeMorphCard(in view: UIView) -> StoriesMorphCard? { card }
}

/// A screen that tells when it has appeared, which UIKit waits for before it presents from it
@MainActor private final class StoryAppearingController: UIViewController {
    private(set) var hasAppeared = false

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        hasAppeared = true
    }
}

/// A scene that remembers the times it was shown at
@MainActor private final class StoryClockProbe: UIView, StoryScene {
    var times: [TimeInterval] = []
    var contentArea: CGRect = .zero

    func show(at time: TimeInterval) { times.append(time) }
}

/// A frame of a close: its time, and how much the story, its content and the source's picture showed
private typealias CloseFrame = (time: TimeInterval, story: CGFloat, content: CGFloat, picture: CGFloat)

/// A finger that took hold at `start` and has moved `distance` down and `sideways` across since, at `speed`
@MainActor private final class StoryPanGesture: UIPanGestureRecognizer {
    var phase: UIGestureRecognizer.State = .possible
    var start = CGPoint(x: 201, y: 300)
    var distance: CGFloat = 0
    var sideways: CGFloat = 0
    var speed: CGPoint = .zero
    override func location(in view: UIView?) -> CGPoint { CGPoint(x: start.x + sideways, y: start.y + distance) }
    override var state: UIGestureRecognizer.State {
        get { phase }
        set { phase = newValue }
    }
    override func translation(in view: UIView?) -> CGPoint { CGPoint(x: sideways, y: distance) }
    override func velocity(in view: UIView?) -> CGPoint { speed }
}

@MainActor private final class StoryTransitionContext: NSObject, UIViewControllerContextTransitioning {
    let containerView = UIView(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
    let presenter = UIViewController()
    private let controller: StoriesViewController
    private let isPresenting: Bool
    let transitionWasCancelled = false
    var isCompleted: Bool?
    let isAnimated = true
    let isInteractive = false
    let presentationStyle: UIModalPresentationStyle = .custom
    let targetTransform = CGAffineTransform.identity

    init(controller: StoriesViewController, isPresenting: Bool) {
        self.controller = controller
        self.isPresenting = isPresenting
    }

    func viewController(forKey key: UITransitionContextViewControllerKey) -> UIViewController? {
        (key == .to) == isPresenting ? controller : presenter
    }

    func view(forKey key: UITransitionContextViewKey) -> UIView? {
        viewController(forKey: key == .to ? .to : .from)?.view
    }

    func initialFrame(for viewController: UIViewController) -> CGRect { containerView.bounds }
    func finalFrame(for viewController: UIViewController) -> CGRect { containerView.bounds }
    func updateInteractiveTransition(_ percentComplete: CGFloat) {}
    func finishInteractiveTransition() {}
    func cancelInteractiveTransition() {}
    func pauseInteractiveTransition() {}
    func completeTransition(_ isCompleted: Bool) { self.isCompleted = isCompleted }
}
