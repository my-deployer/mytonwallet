import AVFoundation
import Testing
import UIKit
@testable import UIComponents
import WalletResources

@Suite("Story playback")
struct StoryPlaybackTests {
    private func pages(_ durations: [TimeInterval] = [10, 10, 10]) -> [StoryPage] {
        durations.enumerated().map { index, duration in
            StoryPage(id: "\(index)", title: "Title", body: "Body", buttonTitle: "Next", duration: duration)
        }
    }

    @Test func progressStopsForEveryPauseReasonAndResumesAtTheSamePosition() {
        var state = StoryPlaybackState(pages: pages())
        #expect(state.advance(by: 3) == .none)
        #expect(state.elapsed == 0)
        state.setPaused(false, for: .hidden)
        #expect(state.advance(by: 3) == .none)
        #expect(state.progress == 0.3)
        for reason in [StoryPlaybackState.PauseReason.touch, .scrolling, .background, .voiceOver, .dismissal] {
            state.setPaused(true, for: reason)
            #expect(state.advance(by: 100) == .none)
            #expect(state.progress == 0.3)
            state.setPaused(false, for: reason)
        }
        #expect(state.advance(by: 7) == .page)
        #expect(state.index == 1)
        #expect(state.progress == 0)
    }

    @Test func seekingStaysWithinTheCurrentPageAndRunsOutFromThere() {
        var state = StoryPlaybackState(pages: pages([7, 7]))
        state.seek(to: 60)
        #expect(state.elapsed == 7)
        state.seek(to: -1)
        #expect(state.elapsed == 0)
        state.seek(to: 6)
        #expect(state.index == 0)
        state.setPaused(false, for: .hidden)
        #expect(state.advance(by: 0.5) == .none)
        #expect(state.advance(by: 0.5) == .page)
        #expect(state.index == 1)
        #expect(state.elapsed == 0)
    }

    @Test func overlappingPauseReasonsDoNotResumeEachOther() {
        var state = StoryPlaybackState(pages: pages())
        state.setPaused(false, for: .hidden)
        state.setPaused(true, for: .touch)
        state.setPaused(true, for: .background)
        state.setPaused(false, for: .touch)
        #expect(state.isPaused)
        #expect(state.advance(by: 20) == .none)
        state.setPaused(false, for: .background)
        #expect(!state.isPaused)
    }

    @Test func navigationRestartsPreviousPagesAndCompletesExactlyOnce() {
        var state = StoryPlaybackState(pages: pages())
        #expect(state.previous() == .page)
        #expect(state.index == 0)
        #expect(state.next() == .page)
        state.setPaused(false, for: .hidden)
        #expect(state.advance(by: 4) == .none)
        #expect(state.previous() == .page)
        #expect(state.index == 0)
        #expect(state.elapsed == 0)
        #expect(state.next() == .page)
        #expect(state.next() == .page)
        #expect(state.next() == .completed)
        #expect(state.isPaused)
        #expect(state.progress == 1)
        #expect(state.next() == .none)
        #expect(state.advance(by: 10) == .none)
    }

    @Test func delayedFramesNeverSkipUnreadPagesAndInvalidDurationsAreSafe() {
        let stories = pages([.nan, -.infinity, 0, -5])
        #expect(stories.allSatisfy { $0.duration == 10 })
        var state = StoryPlaybackState(pages: stories)
        state.setPaused(false, for: .hidden)
        #expect(state.advance(by: .infinity) == .none)
        #expect(state.advance(by: -3) == .none)
        #expect(state.advance(by: 60) == .page)
        #expect(state.index == 1)
        #expect(state.elapsed == 0)
        var empty = StoryPlaybackState(pages: [])
        empty.setPaused(false, for: .hidden)
        #expect(empty.isPaused)
        #expect(empty.next() == .none)
        #expect(empty.previous() == .none)
    }

    @Test func firstFrameStartsProgressAndLaterBufferingDoesNotResetIt() {
        var state = StoryPlaybackState(pages: pages([7, 7]))
        state.setPaused(false, for: .hidden)
        #expect(state.advance(by: 1.5, isWaitingForMedia: true) == .none)
        #expect(state.elapsed == 0)
        #expect(state.advance(by: 0.5) == .none)
        #expect(state.elapsed == 0.5)
        #expect(state.advance(by: 1, isWaitingForMedia: true) == .none)
        #expect(state.elapsed == 1.5)
        #expect(state.next() == .page)
        #expect(state.advance(by: 1, isWaitingForMedia: true) == .none)
        #expect(state.elapsed == 0)
        #expect(state.previous() == .page)
        #expect(state.advance(by: 1, isWaitingForMedia: true) == .none)
        #expect(state.elapsed == 0)
    }

    @Test func firstFrameWaitIsBoundedAndPausesWithTheStory() {
        var state = StoryPlaybackState(pages: pages([7, 7]))
        state.setPaused(false, for: .hidden)
        #expect(state.advance(by: 1, isWaitingForMedia: true) == .none)
        state.setPaused(true, for: .touch)
        #expect(state.advance(by: 30, isWaitingForMedia: true) == .none)
        state.setPaused(false, for: .touch)
        #expect(state.advance(by: 0.5, isWaitingForMedia: true) == .none)
        #expect(state.elapsed == 0)
        #expect(state.advance(by: 1, isWaitingForMedia: true) == .none)
        #expect(state.elapsed == 0.5)
        #expect(state.advance(by: 6.5, isWaitingForMedia: true) == .page)
        #expect(state.index == 1)
    }
}

@MainActor @Suite("Story layout", .serialized)
struct StoriesLayoutTests {
    init() { _ = WalletResourcesBundle.bundle.load() }

    @Test func pagesWithoutActionsKeepNavigationAndRevealTheFinalAction() throws {
        let controller = StoriesViewController(pages: [
            .init(id: "intro", title: "Title", body: "Body"),
            .init(id: "finale", title: "Finale", body: "Body", buttonTitle: "View Markets"),
        ])
        controller.loadViewIfNeeded()
        let action = try #require(find("Stories.Next", in: controller.view) as? UIButton)
        #expect(action.isHidden)
        let title = try #require(find("Stories.Title", in: controller.view))
        #expect(title.accessibilityCustomActions?.count == 2)
        controller.perform(NSSelectorFromString("accessibilityNext"))
        #expect(controller.playback.index == 1)
        #expect(!action.isHidden)
        #expect(action.accessibilityLabel == "View Markets")
        controller.perform(NSSelectorFromString("accessibilityPrevious"))
        #expect(controller.playback.index == 0)
        #expect(action.isHidden)
    }

    @Test func finaleActionMaterializesAndSurvivesRapidNavigation() async throws {
        let controller = StoriesViewController(pages: [
            .init(id: "funding", title: "Funding", body: "Body"),
            .init(id: "finale", title: "Finale", body: "Body", buttonTitle: "View Markets"),
        ])
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        controller.view.layoutIfNeeded()
        let button = try #require(find("Stories.Next", in: controller.view) as? WInteractiveGlassButton)
        let glass = try #require(button.subviews.compactMap { $0 as? WGlassView }.first)
        #expect(!glass.isMaterialized)
        #expect(!button.isUserInteractionEnabled)
        try await Task.sleep(for: .milliseconds(30))
        controller.perform(NSSelectorFromString("accessibilityNext"))
        #expect(!button.isHidden)
        #expect(button.alpha == 1)
        // The action comes with the new copy, in place within 150 ms
        try await Task.sleep(for: .milliseconds(300))
        #expect(button.transform == .identity)
        #expect(glass.isMaterialized)
        controller.perform(NSSelectorFromString("accessibilityPrevious"))
        #expect(!button.isUserInteractionEnabled)
        #expect(button.accessibilityElementsHidden)
        controller.perform(NSSelectorFromString("accessibilityNext"))
        try await Task.sleep(for: .milliseconds(550))
        #expect(!button.isHidden)
        #expect(button.isUserInteractionEnabled)
        #expect(!button.accessibilityElementsHidden)
        #expect(glass.isMaterialized)
        #expect(glass.contentView.alpha == 1)
        controller.perform(NSSelectorFromString("accessibilityPrevious"))
        controller.finishActionTransition()
        #expect(button.isHidden)
        #expect(!glass.isMaterialized)
    }

    @Test func pageChangeFadesTheOldCopyOutWhereItStandsBeforeTheNewCopyRisesIntoPlace() async throws {
        let controller = StoriesViewController(pages: [
            .init(id: "funding", title: "Funding rate", body: "When it's positive, longs pay shorts.", duration: 7),
            .init(id: "finale", title: "Futures Market", body: "Trade the markets you know, with up to 40x leverage.",
                  buttonTitle: "View Markets", duration: 7),
        ])
        controller.isMotionEnabled = { true }
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        controller.view.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(30))
        controller.perform(NSSelectorFromString("accessibilityNext"))
        try await Task.sleep(for: .milliseconds(600))
        let title = try #require(find("Stories.Title", in: controller.view) as? UILabel)
        let copy = try #require(title.superview?.superview as? UIScrollView)
        let button = try #require(find("Stories.Next", in: controller.view))
        let shownCopy = copy.convert(copy.bounds, to: controller.view)
        let buttonFrame = button.frame
        controller.perform(NSSelectorFromString("accessibilityPrevious"))
        // The finale's copy stays where it was, and the funding copy, already in its own place, waits hidden
        let outgoing = try #require(find("Stories.OutgoingCopy", in: controller.view))
        #expect(isClose(outgoing.frame, shownCopy))
        #expect(outgoing.alpha == 1)
        #expect(title.text == "Funding rate")
        #expect(copy.alpha == 0)
        let resting = (center: copy.center, bounds: copy.bounds)
        for _ in 0..<40 {
            try await Task.sleep(for: .milliseconds(10))
            #expect(isClose(outgoing.frame, shownCopy))
            #expect(copy.center == resting.center && copy.bounds == resting.bounds)
            #expect(button.frame == buttonFrame)
            // By the time the new copy shows, the old one has nearly gone, and the new one rises only as it fades in
            if copy.alpha > 0 { #expect(outgoing.alpha < 0.25) }
            #expect(abs(copy.transform.ty - 8 * (1 - copy.alpha)) < 0.001)
        }
        #expect(outgoing.superview == nil)
        #expect(copy.alpha == 1)
        #expect(copy.transform == .identity)
        #expect(button.isHidden)
    }

    @Test func reducedMotionUsesTheCompletedArtworkWithoutLoadingVideo() throws {
        let preview = UIImage(systemName: "circle")!
        let still = UIImage(systemName: "star")!
        let media = StoryMediaView(page: .init(id: "intro", title: "Title", body: "Body",
            image: preview, reducedMotionImage: still, videoURL: URL(string: "https://example.com/story.mp4")!))
        media.setPlaying(true, reduceMotion: true)
        let image = try #require(media.subviews.compactMap { $0 as? UIImageView }.first)
        let video = try #require(media.subviews.compactMap { $0.layer as? AVPlayerLayer }.first)
        #expect(image.image === still)
        #expect(video.player == nil)
        #expect(image.alpha == 1)
        #expect(!media.isWaitingForFirstFrame)
        #expect(!media.isPlaybackRequested)
    }

    @Test func prepareSilentVideoToMixWithBackgroundAudio() throws {
        let session = AVAudioSession.sharedInstance()
        let previousCategory = session.category
        let previousMode = session.mode
        let previousOptions = session.categoryOptions
        defer {
            try? session.setCategory(previousCategory, mode: previousMode, options: previousOptions)
        }
        try session.setCategory(.soloAmbient, mode: .default)
        let media = StoryMediaView(page: .init(id: "intro", title: "Title", body: "Body",
            videoURL: URL.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")))

        media.preparePlayback()

        let video = try #require(media.subviews.compactMap { $0.layer as? AVPlayerLayer }.first)
        let player = try #require(video.player)
        #expect(player.isMuted)
        #expect(player.rate == 0)
        #expect(session.category == .ambient || session.categoryOptions.contains(.mixWithOthers))
        #expect(!session.categoryOptions.contains(.duckOthers))
        #expect(!session.categoryOptions.contains(.interruptSpokenAudioAndMixWithOthers))
    }

    @Test func upcomingMediaIsPreparedWithoutPlayingAndReusedOnAdvance() async throws {
        let controller = StoriesViewController(pages: [
            .init(id: "intro", title: "Intro", body: "Body"),
            .init(id: "funding", title: "Funding", body: "Body"),
            .init(id: "finale", title: "Finale", body: "Body", buttonTitle: "View Markets"),
        ])
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        controller.view.layoutIfNeeded()
        controller.viewDidAppear(false)
        let views = controller.view.subviews.flatMap(\.subviews).compactMap { $0 as? StoryMediaView }
        if UIAccessibility.isReduceMotionEnabled {
            #expect(views.count == 1)
            return
        }
        #expect(views.count == 2)
        let upcoming = try #require(views.first { $0.alpha == 0 })
        #expect(!upcoming.isPlaybackRequested)
        controller.perform(NSSelectorFromString("accessibilityNext"))
        #expect(upcoming.alpha == 1)
        #expect(upcoming.superview != nil)
        try await Task.sleep(for: .milliseconds(550))
        let nextViews = controller.view.subviews.flatMap(\.subviews).compactMap { $0 as? StoryMediaView }
        #expect(nextViews.contains { $0 === upcoming })
        #expect(nextViews.count <= 2)
        #expect(nextViews.filter { $0.isPlaybackRequested }.count <= 1)
    }

    @Test func failedVideoReleasesTheFirstFrameWaitAndShowsTheCompletedArtwork() async throws {
        let preview = UIImage(systemName: "circle")!
        let still = UIImage(systemName: "star")!
        let media = StoryMediaView(page: .init(id: "intro", title: "Title", body: "Body",
            image: preview, reducedMotionImage: still,
            videoURL: URL.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")))
        media.setPlaying(true, reduceMotion: false)
        let deadline = ContinuousClock.now + .seconds(5)
        while media.isWaitingForFirstFrame, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        #expect(!media.isWaitingForFirstFrame)
        #expect(media.subviews.compactMap { $0 as? UIImageView }.first?.image === still)
    }

    @Test func geometryUsesSafeAreasAndLeavesControlsOutsideTheTextScroller() throws {
        let controller = StoriesViewController(pages: [
            .init(id: "intro", title: "Meet perpetual\nfutures", body: "Open positions on rising\nand falling prices.", buttonTitle: "Start"),
            .init(id: "next", title: "Next", body: "Body", buttonTitle: "Next"),
        ])
        controller.loadViewIfNeeded()
        controller.view.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        controller.additionalSafeAreaInsets = .init(top: 62, left: 0, bottom: 34, right: 0)
        controller.view.layoutIfNeeded()
        controller.viewDidLayoutSubviews()
        controller.view.layoutIfNeeded()
        let progress = try #require(find("Stories.Progress", in: controller.view))
        let close = try #require(find("Stories.Close", in: controller.view))
        let content = try #require(find("Stories.Content", in: controller.view))
        let next = try #require(find("Stories.Next", in: controller.view))
        let title = try #require(find("Stories.Title", in: controller.view) as? UILabel)
        let safeFrame = controller.view.safeAreaLayoutGuide.layoutFrame
        #expect(progress.frame == CGRect(x: safeFrame.minX + 24, y: safeFrame.minY + 4, width: safeFrame.width - 48, height: 3))
        #expect(close.frame == CGRect(x: safeFrame.maxX - 68, y: safeFrame.minY + 23, width: 44, height: 44))
        #expect(content.frame == CGRect(x: safeFrame.minX + 24, y: safeFrame.maxY - 239, width: safeFrame.width - 48, height: 233))
        #expect(next.bounds.height == 52)
        #expect(next.superview === content)
        #expect(title.accessibilityTraits.contains(.header))
        let paragraph = title.attributedText?.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle
        #expect(paragraph?.alignment == .center)
        #expect(title.accessibilityCustomActions?.count == 2)
        #expect(progress.layer.sublayers?.count == 2)
        #expect(progress.layer.sublayers?.first?.bounds.height == 3)
        if #available(iOS 26, *) {
            for control in [next, close] {
                let button = try #require(control as? UIButton)
                let glass = try #require(button.subviews.first { $0 is UIVisualEffectView } as? UIVisualEffectView)
                let effect = try #require(glass.effect as? UIGlassEffect)
                #expect(effect.isInteractive)
                #expect(glass.cornerConfiguration != nil)
                #expect(glass.bounds.size == button.bounds.size)
                #expect(button.configuration?.background.visualEffect == nil)
            }
        }
    }

    @Test func longCopyCanScrollWhileTheActionRemainsVisible() throws {
        let controller = StoriesViewController(pages: [
            .init(id: "long", title: "A longer title", body: String(repeating: "Story content. ", count: 150), buttonTitle: "Next"),
        ])
        controller.loadViewIfNeeded()
        controller.view.frame = CGRect(x: 0, y: 0, width: 320, height: 568)
        controller.additionalSafeAreaInsets = .init(top: 20, left: 0, bottom: 0, right: 0)
        controller.view.layoutIfNeeded()
        controller.viewDidLayoutSubviews()
        controller.view.layoutIfNeeded()
        let content = try #require(find("Stories.Content", in: controller.view))
        let scroll = try #require(content.subviews.first { $0 is UIScrollView } as? UIScrollView)
        let next = try #require(find("Stories.Next", in: controller.view))
        let close = try #require(find("Stories.Close", in: controller.view))
        #expect(content.frame.minY >= close.frame.maxY + 24)
        #expect(scroll.contentSize.height > scroll.bounds.height)
        #expect(next.convert(next.bounds, to: controller.view).maxY == controller.view.safeAreaLayoutGuide.layoutFrame.maxY - 6)
        #expect(next.isUserInteractionEnabled)
    }

    @Test func missingMediaPreservesTheBackdropAndReducedMotionPausesPlayback() throws {
        let backdrop = UIView()
        backdrop.backgroundColor = .blue
        let page = StoryPage(id: "static", title: "Static story", body: "Content", buttonTitle: "Next")
        let controller = StoriesViewController(pages: [page], backgroundView: backdrop)
        controller.loadViewIfNeeded()
        controller.view.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        controller.view.layoutIfNeeded()
        #expect(backdrop.superview === controller.view)
        #expect(backdrop.frame == controller.view.bounds)
        #expect(controller.view.layer.sublayers?.contains { ($0 as? CAGradientLayer)?.colors?.count == 3 } == true)
        let media = StoryMediaView(page: page)
        media.setPlaying(true, reduceMotion: false)
        #expect(media.isPlaybackRequested)
        media.setPlaying(true, reduceMotion: true)
        #expect(!media.isPlaybackRequested)
        media.setPlaying(false, reduceMotion: false)
        #expect(!media.isPlaybackRequested)
        #expect(media.backgroundColor == nil)
    }

    @Test func readingScrollableCopyPausesThroughDecelerationAndResetsOnNavigation() throws {
        let controller = StoriesViewController(pages: [
            .init(id: "long", title: "Title", body: String(repeating: "Story content. ", count: 150), buttonTitle: "Next"),
            .init(id: "next", title: "Next", body: "Body", buttonTitle: "Done"),
        ])
        controller.loadViewIfNeeded()
        controller.view.frame = CGRect(x: 0, y: 0, width: 320, height: 568)
        controller.view.layoutIfNeeded()
        let content = try #require(find("Stories.Content", in: controller.view))
        let scroll = try #require(content.subviews.first { $0 is UIScrollView } as? UIScrollView)
        let hold = try #require(controller.view.gestureRecognizers?.first { $0 is UILongPressGestureRecognizer })
        let dismissPan = try #require(controller.view.gestureRecognizers?.first { $0 is UIPanGestureRecognizer })
        #expect(scroll.delegate === controller)
        #expect(!hold.cancelsTouchesInView)
        #expect(controller.gestureRecognizer(hold, shouldRecognizeSimultaneouslyWith: scroll.panGestureRecognizer))
        #expect(controller.gestureRecognizer(hold, shouldRecognizeSimultaneouslyWith: dismissPan))
        #expect(controller.gestureRecognizer(dismissPan, shouldRecognizeSimultaneouslyWith: hold))
        #expect(!controller.gestureRecognizer(dismissPan, shouldRecognizeSimultaneouslyWith: scroll.panGestureRecognizer))

        controller.scrollViewWillBeginDragging(scroll)
        #expect(controller.playback.pauseReasons.contains(.scrolling))
        controller.scrollViewDidEndDragging(scroll, willDecelerate: true)
        #expect(controller.playback.pauseReasons.contains(.scrolling))
        controller.scrollViewDidEndDecelerating(scroll)
        #expect(!controller.playback.pauseReasons.contains(.scrolling))

        controller.scrollViewWillBeginDragging(scroll)
        controller.scrollViewDidEndDragging(scroll, willDecelerate: false)
        #expect(!controller.playback.pauseReasons.contains(.scrolling))
        controller.scrollViewWillBeginDragging(scroll)
        controller.perform(NSSelectorFromString("nextPressed"))
        #expect(controller.playback.index == 1)
        #expect(!controller.playback.pauseReasons.contains(.scrolling))
    }

    @Test func slowDownwardDragsUseDirectionEvenWhenInstantaneousVelocityIsZero() {
        let controller = StoriesViewController(pages: [.init(id: "intro", title: "Title", body: "Body", buttonTitle: "Next")])
        controller.loadViewIfNeeded()
        let pan = StoryTestPan()
        pan.delta = CGPoint(x: 2, y: 15)
        #expect(controller.gestureRecognizerShouldBegin(pan))
        pan.delta = CGPoint(x: 15, y: 2)
        #expect(!controller.gestureRecognizerShouldBegin(pan))
        pan.delta = CGPoint(x: 2, y: -15)
        #expect(!controller.gestureRecognizerShouldBegin(pan))
        pan.delta = .zero
        #expect(!controller.gestureRecognizerShouldBegin(pan))
    }

    @Test(arguments: [false, true]) func horizontalSwipesNavigateInReadingOrder(isRTL: Bool) throws {
        let controller = StoriesViewController(pages: [
            .init(id: "intro", title: "Title", body: "Body", buttonTitle: "Start"),
            .init(id: "next", title: "Next", body: "Body", buttonTitle: "Next"),
        ])
        controller.loadViewIfNeeded()
        controller.view.semanticContentAttribute = isRTL ? .forceRightToLeft : .forceLeftToRight
        let swipes = controller.view.gestureRecognizers?.compactMap { $0 as? UISwipeGestureRecognizer } ?? []
        #expect(swipes.count == 2)
        #expect(swipes.contains { $0.direction == .left })
        #expect(swipes.contains { $0.direction == .right })
        let swipe = StoryTestSwipe()
        swipe.direction = isRTL ? .right : .left
        swipe.testState = .cancelled
        controller.perform(NSSelectorFromString("swiped:"), with: swipe)
        #expect(controller.playback.index == 0)
        swipe.testState = .ended
        controller.perform(NSSelectorFromString("swiped:"), with: swipe)
        #expect(controller.playback.index == 1)
        swipe.direction = isRTL ? .left : .right
        controller.perform(NSSelectorFromString("swiped:"), with: swipe)
        #expect(controller.playback.index == 0)
        #expect(!controller.playback.pauseReasons.contains(.dismissal))
        #expect(controller.view.transform == .identity)

        let content = try #require(find("Stories.Content", in: controller.view))
        let scroll = try #require(content.subviews.first { $0 is UIScrollView } as? UIScrollView)
        let hold = try #require(controller.view.gestureRecognizers?.first { $0 is UILongPressGestureRecognizer })
        let dismissPan = try #require(controller.view.gestureRecognizers?.first { $0 is UIPanGestureRecognizer })
        #expect(controller.gestureRecognizer(swipe, shouldRecognizeSimultaneouslyWith: scroll.panGestureRecognizer))
        #expect(controller.gestureRecognizer(swipe, shouldRecognizeSimultaneouslyWith: hold))
        #expect(!controller.gestureRecognizer(swipe, shouldRecognizeSimultaneouslyWith: dismissPan))
    }

    @Test func actionTitleAnimatesOnlyWhenTheTextChanges() async throws {
        let controller = StoriesViewController(pages: [
            .init(id: "intro", title: "Title", body: "Body", buttonTitle: "Start"),
            .init(id: "long", title: "Long", body: "Body", buttonTitle: "Next"),
            .init(id: "short", title: "Short", body: "Body", buttonTitle: "Next"),
            .init(id: "done", title: "Done", body: "Body", buttonTitle: "Got It"),
        ])
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        controller.view.layoutIfNeeded()
        let button = try #require(find("Stories.Next", in: controller.view) as? WInteractiveGlassButton)
        #expect(button.glassTitleLabel.layer.animationKeys()?.isEmpty != false)
        try await Task.sleep(for: .milliseconds(30))
        controller.perform(NSSelectorFromString("nextPressed"))
        #expect(button.title(for: .normal) == "Next")
        if TradeMotion.enabled {
            let outgoing = try #require(button.glassContentView.subviews.compactMap { $0 as? UILabel }.first { $0.text == "Start" })
            #expect(!outgoing.isAccessibilityElement)
            for _ in 0..<5 {
                try await Task.sleep(for: .milliseconds(30))
                let oldOpacity = outgoing.layer.presentation()?.opacity ?? Float(outgoing.alpha)
                let newOpacity = button.glassTitleLabel.layer.presentation()?.opacity ?? Float(button.glassTitleLabel.alpha)
                #expect(oldOpacity + newOpacity > 0.8)
            }
        }
        try await Task.sleep(for: .milliseconds(350))
        #expect(button.glassContentView.subviews.compactMap { $0 as? UILabel }.count == 1)
        controller.perform(NSSelectorFromString("nextPressed"))
        #expect(button.glassTitleLabel.layer.animationKeys()?.isEmpty != false)
        #expect(button.glassContentView.subviews.compactMap { $0 as? UILabel }.count == 1)
        controller.perform(NSSelectorFromString("nextPressed"))
        #expect(button.title(for: .normal) == "Got It")
        let swipe = StoryTestSwipe()
        swipe.direction = .right
        controller.perform(NSSelectorFromString("swiped:"), with: swipe)
        #expect(button.title(for: .normal) == "Next")
        #expect(button.accessibilityLabel == "Next")
        #expect(button.glassTitleLabel.alpha == 1)
        #expect(button.glassTitleLabel.transform == .identity)
    }

    @Test func sceneShowsTheStoryProgressAndItsLastFrameWhileMotionIsReduced() {
        let scene = StorySceneProbe()
        let media = StoryMediaView(page: .init(id: "scene", title: "Title", body: "Body", duration: 7, makeScene: { scene }))
        #expect(scene.superview === media)
        #expect(!media.isWaitingForFirstFrame)
        media.setPlaying(true, reduceMotion: false)
        media.showScene(at: 2.5)
        #expect(scene.times.last == 2.5)
        media.setPlaying(true, reduceMotion: true)
        #expect(scene.times.last == 7)
        media.showScene(at: 3)
        #expect(scene.times.last == 7)
        media.setPlaying(false, reduceMotion: false)
        #expect(scene.times.last == 3)
    }

    @Test func sceneShowsItsLastFrameWhileVoiceOverRuns() {
        let scene = StorySceneProbe()
        let media = StoryMediaView(page: .init(id: "scene", title: "Title", body: "Body", duration: 7, makeScene: { scene }))
        media.setPlaying(false, reduceMotion: false, isVoiceOverRunning: true)
        media.showScene(at: 2)
        #expect(scene.times.last == 7)
        media.setPlaying(true, reduceMotion: false, isVoiceOverRunning: false)
        #expect(scene.times.last == 2)
    }

    @Test func voiceOverReachesOnlyTheShownPagesScene() throws {
        let first = StorySceneProbe()
        let second = StorySceneProbe()
        let controller = StoriesViewController(pages: [
            .init(id: "leverage", title: "Leverage", body: "Body", duration: 7, makeScene: { first }),
            .init(id: "liquidation", title: "Liquidation", body: "Body", duration: 7, makeScene: { second }),
            .init(id: "artwork", title: "Artwork", body: "Body", duration: 7, image: UIImage()),
        ])
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        controller.view.layoutIfNeeded()
        let firstMedia = try #require(first.superview)
        #expect(!firstMedia.accessibilityElementsHidden)
        controller.perform(NSSelectorFromString("accessibilityNext"))
        let secondMedia = try #require(second.superview)
        #expect(!secondMedia.accessibilityElementsHidden)
        #expect(firstMedia.superview == nil || firstMedia.accessibilityElementsHidden)
        // Media without a scene stays hidden from VoiceOver, as its artwork is
        controller.perform(NSSelectorFromString("accessibilityNext"))
        #expect(secondMedia.superview == nil || secondMedia.accessibilityElementsHidden)
        let shown = mediaViews(in: controller.view).filter { !$0.accessibilityElementsHidden }
        #expect(shown.isEmpty)
    }

    @Test func sceneContinuesFromThePreviousPageUnlessItShowsLastFrames() {
        let previousScene = StorySceneProbe()
        let previous = StoryMediaView(page: .init(id: "long", title: "Title", body: "Body", duration: 7, makeScene: { previousScene }))
        let scene = StorySceneProbe()
        scene.continuesPreviousScene = true
        let media = StoryMediaView(page: .init(id: "short", title: "Title", body: "Body", duration: 7, makeScene: { scene }))
        media.setPlaying(true, reduceMotion: true)
        #expect(!media.continueScene(from: previous))
        #expect(scene.previousScenes.isEmpty)
        media.setPlaying(true, reduceMotion: false)
        #expect(media.continueScene(from: previous))
        #expect(scene.previousScenes.count == 1)
        #expect(scene.previousScenes.first === previousScene)
    }

    @Test func pageThatRunsOutHandsItsSceneOverInOneFrameAndManualNavigationDoesNot() throws {
        let first = StorySceneProbe()
        let second = StorySceneProbe()
        second.continuesPreviousScene = true
        let controller = StoriesViewController(pages: [
            .init(id: "long", title: "Long", body: "Body", duration: 7, makeScene: { first }),
            .init(id: "short", title: "Short", body: "Body", duration: 7, makeScene: { second }),
        ])
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        controller.view.layoutIfNeeded()
        controller.viewDidAppear(false)
        try #require(!controller.playback.isPaused)
        controller.advance(by: 7)
        #expect(controller.playback.index == 1)
        guard !UIAccessibility.isReduceMotionEnabled else { return }
        #expect(second.previousScenes.count == 1)
        #expect(second.previousScenes.first === first)
        let views = controller.view.subviews.flatMap(\.subviews).compactMap { $0 as? StoryMediaView }
        #expect(views.count == 1)
        #expect(views.first?.mask == nil)
        #expect(second.times.last == 0)
        controller.perform(NSSelectorFromString("accessibilityPrevious"))
        controller.perform(NSSelectorFromString("accessibilityNext"))
        #expect(controller.playback.index == 1)
        #expect(second.previousScenes.count == 1)
    }

    @Test func sceneIsCenteredBetweenTheCloseButtonAndCopyRestingOnTheBottom() throws {
        let scene = StorySceneProbe()
        let controller = StoriesViewController(pages: [
            .init(id: "scene", title: "Meet perpetual futures", body: "Profit when prices rise — or fall.", makeScene: { scene }),
            .init(id: "finale", title: "Ready to try futures?", body: "Pick a market.", buttonTitle: "View Markets"),
        ])
        controller.loadViewIfNeeded()
        controller.view.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        controller.additionalSafeAreaInsets = .init(top: 62, left: 0, bottom: 34, right: 0)
        controller.view.layoutIfNeeded()
        controller.viewDidLayoutSubviews()
        controller.view.layoutIfNeeded()
        let close = try #require(find("Stories.Close", in: controller.view))
        let title = try #require(find("Stories.Title", in: controller.view))
        let body = try #require(find("Stories.Body", in: controller.view))
        let titleFrame = title.convert(title.bounds, to: controller.view)
        let bodyFrame = body.convert(body.bounds, to: controller.view)
        let safeFrame = controller.view.safeAreaLayoutGuide.layoutFrame
        #expect(abs(bodyFrame.maxY - (safeFrame.maxY - 38)) < 1)
        #expect(abs(scene.contentArea.minY - close.frame.maxY) < 0.5)
        #expect(abs(scene.contentArea.maxY - titleFrame.minY) < 1)
        #expect(scene.contentArea.width == controller.view.bounds.width)
    }

    @Test func scenesWithoutAnActionKeepTheRegionAboveTheTallestCopy() throws {
        let first = StorySceneProbe()
        let second = StorySceneProbe()
        let finale = StorySceneProbe()
        let controller = StoriesViewController(pages: [
            .init(id: "intro", title: "Futures", body: "Profit when prices rise.", makeScene: { first }),
            .init(id: "long", title: "Go Long", body: "Long earns when the price rises and loses when it falls. Leverage makes both the gain "
                  + "and the loss bigger, so it is wise to start small.", makeScene: { second }),
            .init(id: "finale", title: "Ready?", body: "Pick a market.", buttonTitle: "View Markets", makeScene: { finale }),
        ])
        // The copy stands in place at once, rather than rising into it
        controller.isMotionEnabled = { false }
        controller.loadViewIfNeeded()
        controller.view.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        controller.additionalSafeAreaInsets = .init(top: 62, left: 0, bottom: 34, right: 0)
        let layOut = {
            controller.view.layoutIfNeeded()
            controller.viewDidLayoutSubviews()
            controller.view.layoutIfNeeded()
        }
        layOut()
        let title = try #require(find("Stories.Title", in: controller.view))
        let firstTitleTop = title.convert(title.bounds, to: controller.view).minY
        let region = first.contentArea
        controller.perform(NSSelectorFromString("accessibilityNext"))
        layOut()
        let secondTitleTop = title.convert(title.bounds, to: controller.view).minY
        #expect(secondTitleTop < firstTitleTop - 10)
        #expect(second.contentArea.minY == region.minY)
        #expect(abs(second.contentArea.maxY - region.maxY) < 1)
        #expect(abs(region.maxY - secondTitleTop) < 1)
        controller.perform(NSSelectorFromString("accessibilityNext"))
        layOut()
        let finaleTitleTop = title.convert(title.bounds, to: controller.view).minY
        #expect(abs(finale.contentArea.maxY - finaleTitleTop) < 1)
    }

    @Test func holdingASceneControlKeepsTheStoriesOnItsPageOnlyWhileItIsHeld() throws {
        let first = StorySceneProbe()
        let second = StorySceneProbe()
        let controller = StoriesViewController(pages: [
            .init(id: "leverage", title: "Leverage", body: "Body", duration: 7, makeScene: { first }),
            .init(id: "liquidation", title: "Liquidation", body: "Body", duration: 7, makeScene: { second }),
        ])
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        controller.view.layoutIfNeeded()
        controller.viewDidAppear(false)
        try #require(!controller.playback.isPaused)
        controller.advance(by: 2)
        let hold = try #require(first.onHold)
        hold(true)
        #expect(controller.playback.pauseReasons.contains(.interaction))
        controller.advance(by: 10)
        #expect(controller.playback.index == 0)
        #expect(controller.playback.elapsed == 2)
        // Let go, the page plays on from where it waited, and moves on at its end
        hold(false)
        #expect(!controller.playback.pauseReasons.contains(.interaction))
        controller.advance(by: 3)
        #expect(controller.playback.index == 0 && abs(controller.playback.elapsed - 5) < 0.001)
        hold(true)
        controller.perform(NSSelectorFromString("accessibilityNext"))
        #expect(controller.playback.index == 1)
        #expect(!controller.playback.pauseReasons.contains(.interaction))
        // The page left behind can no longer stop the stories
        hold(true)
        #expect(!controller.playback.pauseReasons.contains(.interaction))
    }

    @Test func sceneReplacesItsPagesBodyUntilThePageIsLeft() throws {
        let first = StorySceneProbe()
        let controller = StoriesViewController(pages: [
            .init(id: "leverage", title: "Leverage", body: "With 5x, $10 controls a $50 position.", duration: 7, makeScene: { first }),
            .init(id: "liquidation", title: "Liquidation", body: "Watch the liquidation price.", duration: 7, makeScene: { StorySceneProbe() }),
        ])
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        controller.view.layoutIfNeeded()
        let body = try #require(find("Stories.Body", in: controller.view) as? UILabel)
        #expect(body.text == "With 5x, $10 controls a $50 position.")
        let change = try #require(first.onBodyChange)
        change("With 12x, $10 controls a $120 position.")
        #expect(body.text == "With 12x, $10 controls a $120 position.")
        controller.perform(NSSelectorFromString("accessibilityNext"))
        #expect(body.text == "Watch the liquidation price.")
        // The page left behind can no longer change the copy, and its own body is back when it is shown again
        change("With 40x, $10 controls a $400 position.")
        #expect(body.text == "Watch the liquidation price.")
        controller.perform(NSSelectorFromString("accessibilityPrevious"))
        #expect(body.text == "With 5x, $10 controls a $50 position.")
    }

    @Test func touchesOnASceneControlNeverReachTheStoriesGestures() throws {
        let scene = StorySceneProbe()
        let control = UIControl(frame: CGRect(x: 100, y: 300, width: 120, height: 60))
        scene.addSubview(control)
        let controller = StoriesViewController(pages: [
            .init(id: "leverage", title: "Leverage", body: "Body", duration: 7, makeScene: { scene }),
        ])
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        controller.view.layoutIfNeeded()
        let onControl = control.convert(CGPoint(x: 60, y: 30), to: controller.view)
        #expect(controller.view.hitTest(onControl, with: nil) === control)
        let elsewhere = controller.view.hitTest(CGPoint(x: 40, y: 200), with: nil)
        #expect(elsewhere?.isDescendant(of: scene) != true)
        for recognizer in controller.view.gestureRecognizers ?? [] {
            #expect(!controller.gestureRecognizer(recognizer, shouldReceive: StoryTestTouch(view: control)))
        }
        let tap = try #require(controller.view.gestureRecognizers?.first { $0 is UITapGestureRecognizer })
        #expect(controller.gestureRecognizer(tap, shouldReceive: StoryTestTouch(view: controller.view)))
    }

    private func isClose(_ frame: CGRect, _ expected: CGRect) -> Bool {
        abs(frame.minX - expected.minX) < 0.01 && abs(frame.minY - expected.minY) < 0.01
            && abs(frame.width - expected.width) < 0.01 && abs(frame.height - expected.height) < 0.01
    }

    @Test func theScreenOfAPagesButtonKeepsTheStoriesOnThePageUntilItCloses() async throws {
        let controller = StoriesViewController(pages: [
            .init(id: "summary", title: "Summary", body: "Body", buttonTitle: "Share", duration: 7,
                  makeActionScreen: { WNavigationController(rootViewController: UIViewController()) }),
        ])
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        controller.view.layoutIfNeeded()
        controller.viewDidAppear(false)
        try #require(!controller.playback.isPaused)
        controller.advance(by: 2)
        controller.perform(NSSelectorFromString("nextPressed"))
        let screen = try #require(controller.presentedViewController as? WNavigationController)
        controller.advance(by: 10)
        #expect(controller.playback.elapsed == 2 && !controller.playback.isCompleted)
        screen.onPresentationDismissed?()
        controller.advance(by: 3)
        #expect(abs(controller.playback.elapsed - 5) < 0.001)
    }

    private func mediaViews(in view: UIView) -> [StoryMediaView] {
        view.subviews.flatMap { [$0].compactMap { $0 as? StoryMediaView } + mediaViews(in: $0) }
    }

    private func find(_ identifier: String, in view: UIView) -> UIView? {
        if view.accessibilityIdentifier == identifier { return view }
        return view.subviews.lazy.compactMap { find(identifier, in: $0) }.first
    }
}

@MainActor private final class StorySceneProbe: UIView, StoryScene {
    var times: [TimeInterval] = []
    var contentArea: CGRect = .zero
    var continuesPreviousScene = false
    var previousScenes: [any StoryScene] = []
    var onHold: ((Bool) -> Void)?
    var onBodyChange: ((String) -> Void)?

    func show(at time: TimeInterval) { times.append(time) }

    func handOff(from previous: any StoryScene) -> Bool {
        guard continuesPreviousScene else { return false }
        previousScenes.append(previous)
        return true
    }
}

@MainActor private final class StoryTestTouch: UITouch {
    private let touchedView: UIView

    init(view: UIView) {
        touchedView = view
        super.init()
    }

    override var view: UIView? { touchedView }
}

@MainActor private final class StoryTestPan: UIPanGestureRecognizer {
    var delta = CGPoint.zero
    override func translation(in view: UIView?) -> CGPoint { delta }
    override func velocity(in view: UIView?) -> CGPoint { .zero }
}

@MainActor private final class StoryTestSwipe: UISwipeGestureRecognizer {
    var testState: UIGestureRecognizer.State = .ended
    override var state: UIGestureRecognizer.State {
        get { testState }
        set { testState = newValue }
    }
}
