import CoreText
import Dependencies
import Foundation
import Testing
@testable import UIComponents
import UIKit
import WalletContext
import WalletCore
import WalletResources
@testable import UIAssets

@MainActor @Suite(.serialized)
struct PerpsOnboardingTests {
    init() { _ = WalletResourcesBundle.bundle.load() }

    @Test func onlyConfirmedEmptyAccountShowsOnboarding() async throws {
        let store = store(client: client())
        #expect(!PerpsHomeAdapter.home(store: store, accountId: "wallet").showsOnboarding)
        await store.refresh(accountId: "wallet")
        #expect(PerpsHomeAdapter.home(store: store, accountId: "wallet").showsOnboarding)
        #expect(!PerpsHomeAdapter.home(store: store, accountId: "other").showsOnboarding)
    }

    @Test(arguments: ["snapshot-failure", "history-failure", "partial-snapshot"])
    func incompleteInitialReadsDoNotClaimTheAccountIsNew(_ mode: String) async throws {
        var client = client()
        if mode == "snapshot-failure" { client.positions = { _ in throw PerpsError.invalidResponse } }
        if mode == "history-failure" { client.history = { _, _ in throw PerpsError.invalidResponse } }
        if mode == "partial-snapshot" {
            var snapshot = try emptySnapshot()
            snapshot.unavailableDexs = ["xyz"]
            client.positions = { _ in snapshot }
        }
        let store = store(client: client)
        await store.refresh(accountId: "wallet")
        #expect(!PerpsHomeAdapter.home(store: store, accountId: "wallet").showsOnboarding)
    }

    @Test(arguments: ["unknown-fill", "unlisted-trade", "cursor"])
    func historyThatIsNotRenderedStillHidesOnboarding(_ kind: String) async throws {
        var client = client()
        let history: ApiPerpsActivityHistory
        switch kind {
        case "unknown-fill":
            let fill = try JSONDecoder().decode(ApiPerpsFill.self, from: Data("""
            {"coin":"UNKNOWN","time":1000,"feeToken":"USDC","eventKind":"opened","positionSide":"long"}
            """.utf8))
            history = .init(fills: [fill])
        case "unlisted-trade": history = .init(fills: [], hasActivity: true)
        default: history = .init(fills: [], nextCursor: "older")
        }
        client.history = { _, _ in history }
        let store = store(client: client)
        await store.refresh(accountId: "wallet")
        let data = PerpsHomeAdapter.home(store: store, accountId: "wallet")
        #expect(data.activities.isEmpty)
        #expect(!data.showsOnboarding)
    }

    @Test func pendingOperationSuppressesBannerForItsAccount() async {
        var operation = ApiPerpsOperation(id: "pending", accountId: "wallet", assetId: "btc", kind: "open", createdAt: 0)
        operation.stage = "trade"
        operation.activityId = "activity"
        let store = store(client: client(), operations: [operation])
        await store.refresh(accountId: "wallet")
        await store.refresh(accountId: "other")
        #expect(!PerpsHomeAdapter.home(store: store, accountId: "wallet").showsOnboarding)
        #expect(PerpsHomeAdapter.home(store: store, accountId: "other").showsOnboarding)
    }

    @Test(arguments: ["completed", "partial"])
    func submittedOperationHidesBannerBeforeBackendHistoryCatchesUp(_ state: String) async {
        var operation = ApiPerpsOperation(id: "submitted", accountId: "wallet", assetId: "btc", kind: "open", createdAt: 0)
        operation.state = state
        let store = store(client: client(), operations: [operation])
        await store.refresh(accountId: "wallet")
        await store.refresh(accountId: "other")
        #expect(store.hasActivityHistory["wallet"] == false)
        #expect(!PerpsHomeAdapter.home(store: store, accountId: "wallet").showsOnboarding)
        #expect(PerpsHomeAdapter.home(store: store, accountId: "other").showsOnboarding)
    }

    @Test func restoredConfirmedEmptyAccountShowsBannerBeforeRefreshingAndAfterOfflineFailure() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let original = store(client: client(), directory: directory)
        await original.refresh(accountId: "wallet")
        var offline = client()
        offline.positions = { _ in throw PerpsError.invalidResponse }
        offline.history = { _, _ in throw PerpsError.invalidResponse }
        let restored = store(client: offline, directory: directory)
        await restored.loadFromCache(accountIds: ["wallet"])
        #expect(PerpsHomeAdapter.home(store: restored, accountId: "wallet").showsOnboarding)
        await restored.refresh(accountId: "wallet")
        #expect(PerpsHomeAdapter.home(store: restored, accountId: "wallet").showsOnboarding)
    }

    @Test func bannerMatchesDesignGeometryAndReleasesItsActionOnReuse() throws {
        let cell = PerpsOnboardingBannerCell(frame: CGRect(x: 0, y: 0, width: 370, height: 182))
        cell.layoutIfNeeded()
        let title = try #require(descendants(cell).first { $0.accessibilityIdentifier == "futures_home_onboarding_title" })
        let description = try #require(descendants(cell).first { $0.accessibilityIdentifier == "futures_home_onboarding_description" })
        let card = try #require(descendants(cell).first { $0.accessibilityIdentifier == "futures_home_onboarding_illustration" })
        let button = try #require(descendants(cell).first { $0.accessibilityIdentifier == "futures_home_onboarding_open" } as? UIControl)
        let dismiss = try #require(descendants(cell).first { $0.accessibilityIdentifier == "futures_home_onboarding_dismiss" } as? UIControl)
        // The approved board: text 20 pt in, the title on one line up to the close button, the line under it beside the
        // card, whose leading edge stands at 206 pt and 54 pt down, running past the trailing and bottom edges; the home
        // banners' cross 5 pt in from the top and trailing edges
        #expect(cell.contentView.layer.cornerRadius == 28)
        #expect(title.frame.origin == CGPoint(x: 20, y: 20) && title.frame.width == 301)
        #expect(title.frame.height == 28)
        #expect(description.frame.minX == 20 && description.frame.width == 174)
        #expect(description.frame.minY - title.frame.maxY == 4)
        #expect(description.frame.height == 40)
        #expect(button.frame.minX == 20 && button.frame.minY == 122 && button.frame.height == 40)
        #expect(card.frame.minX == 206 && card.frame.minY == 54 && card.frame.maxX > 370 && card.frame.maxY > 182)
        #expect(dismiss.frame == CGRect(x: 321, y: 5, width: 44, height: 44))
        #expect(!cell.acceptsBannerTouch(on: dismiss))
        let attributes = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: 0, section: 0))
        attributes.size = CGSize(width: 370, height: 270)
        let height = cell.preferredLayoutAttributesFitting(attributes).size.height
        #expect(height == 182)
        cell.frame.size = CGSize(width: 720, height: 204)
        cell.setNeedsLayout()
        cell.layoutIfNeeded()
        #expect(title.frame.minX == 28 && title.frame.width == 300)
        #expect(button.frame.minY - description.frame.maxY == 30 && button.frame.height == 40)
        #expect(card.frame.minX == 392 && card.frame.minY == 52)
        #expect(dismiss.frame == CGRect(x: 671, y: 5, width: 44, height: 44))
        let wideAttributes = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: 0, section: 0))
        wideAttributes.size = CGSize(width: 720, height: 140)
        let wideHeight = cell.preferredLayoutAttributesFitting(wideAttributes).size.height
        #expect(wideHeight == 204)
        var count = 0
        cell.onOpen = { count += 1 }
        cell.onDismiss = { count += 10 }
        button.sendActions(for: .touchUpInside)
        #expect(count == 1)
        dismiss.sendActions(for: .touchUpInside)
        #expect(count == 11)
        cell.prepareForReuse()
        button.sendActions(for: .touchUpInside)
        dismiss.sendActions(for: .touchUpInside)
        #expect(count == 11)
    }

    @Test(arguments: ["ru", "uk"])
    func keepLocalizedTitleWordsWholeWhenResizing(_ language: String) throws {
        try withMessageLanguage(language) {
            let cell = PerpsOnboardingBannerCell(frame: .zero)
            for width: CGFloat in [370, 343, 603, 370] {
                let attributes = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: 0, section: 0))
                attributes.size = CGSize(width: width, height: 270)
                cell.frame = CGRect(origin: .zero, size: cell.preferredLayoutAttributesFitting(attributes).size)
                cell.setNeedsLayout()
                cell.layoutIfNeeded()
                let title = try #require(descendants(cell).first { $0.accessibilityIdentifier == "futures_home_onboarding_title" } as? UILabel)
                let description = try #require(descendants(cell).first { $0.accessibilityIdentifier == "futures_home_onboarding_description" })
                let button = try #require(descendants(cell).first { $0.accessibilityIdentifier == "futures_home_onboarding_open" })
                let text = try #require(title.attributedText)
                let path = CGPath(rect: title.bounds, transform: nil)
                let frame = CTFramesetterCreateFrame(CTFramesetterCreateWithAttributedString(text), CFRange(), path, nil)
                let lines = CTFrameGetLines(frame) as! [CTLine]
                let renderedLines = lines.map { line in
                    let range = CTLineGetStringRange(line)
                    return (text.string as NSString).substring(with: NSRange(location: range.location, length: range.length))
                }
                for word in text.string.split(whereSeparator: \.isWhitespace) {
                    #expect(renderedLines.contains { $0.contains(word) }, "Width \(width): \(renderedLines), word: \(word)")
                }
                #expect(description.frame.maxY + 12 <= button.frame.minY)
                if language == "ru" {
                    Attachment.record(try #require(cell.contentView.makeLayerImage().pngData()), named: "onboarding-ru-\(Int(width)).png")
                }
            }
        }
    }

    @Test func onboardingReplacesHeroAndKeepsMarketDividerSpacing() throws {
        try withDependencies { $0.context = .live } operation: {
            var data = homeData(account: "wallet", showsOnboarding: true)
            data.marketSections = [.init(id: "market", title: "Market", layout: .grid,
                tokens: [.init(id: "btc", token: .TONCOIN, change: .init("1%", tone: .positive))])]
            let controller = PerpsHomeVC(data: data) { _ in }
            controller.loadViewIfNeeded()
            controller.view.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
            controller.view.layoutIfNeeded()
            let collection = try #require(descendants(controller.view).compactMap { $0 as? UICollectionView }.first)
            let banner = try #require(collection.cellForItem(at: IndexPath(item: 0, section: 0)) as? PerpsOnboardingBannerCell)
            let divider = try #require(collection.layoutAttributesForItem(at: IndexPath(item: 0, section: 1)))
            #expect(banner.frame.minX == 16 && banner.frame.width == 370)
            #expect(banner.frame.height == 182)
            #expect(divider.frame.minY == banner.frame.maxY)
            #expect(divider.frame.height == 70)
            #expect(descendants(controller.view).allSatisfy { !($0 is PerpsPositionsSummaryCell) })
        }
    }

    @Test func bannerAndGlassButtonActivateOnceWithoutCompetingForTheSameTouch() throws {
        let cell = PerpsOnboardingBannerCell(frame: CGRect(x: 0, y: 0, width: 370, height: 182))
        cell.layoutIfNeeded()
        let button = try #require(descendants(cell).first { $0.accessibilityIdentifier == "futures_home_onboarding_open" } as? WInteractiveGlassButton)
        let title = try #require(button.titleLabel)
        let tap = try #require(cell.gestureRecognizers?.compactMap { $0 as? PerpsOnboardingPressGestureRecognizer }.first)
        var count = 0
        cell.onOpen = { count += 1 }
        #expect(cell.acceptsBannerTouch(on: cell.contentView))
        #expect(!cell.acceptsBannerTouch(on: button))
        #expect(!cell.acceptsBannerTouch(on: title))
        tap.beginTracking(at: CGPoint(x: 40, y: 40))
        tap.endTracking()
        tap.endTracking()
        #expect(count == 1)
        button.sendActions(for: .touchUpInside)
        #expect(count == 2)
    }

    @Test(arguments: ["scroll", "cancel", "reuse"])
    func cancelledBannerPressDoesNotOpenStories(_ reason: String) throws {
        let cell = PerpsOnboardingBannerCell(frame: CGRect(x: 0, y: 0, width: 370, height: 182))
        cell.layoutIfNeeded()
        let tap = try #require(cell.gestureRecognizers?.compactMap { $0 as? PerpsOnboardingPressGestureRecognizer }.first)
        var count = 0
        cell.onOpen = { count += 1 }
        tap.beginTracking(at: CGPoint(x: 40, y: 40))
        switch reason {
        case "scroll": tap.moveTracking(to: CGPoint(x: 40, y: 70))
        case "cancel": tap.cancelTracking()
        default: cell.prepareForReuse()
        }
        tap.endTracking()
        #expect(count == 0)
        #expect(cell.contentView.transform == .identity)
        #expect(CATransform3DIsIdentity(cell.layer.sublayerTransform))
    }

    @Test func bannerPressKeepsLayoutAndTouchCoordinatesStable() throws {
        let cell = PerpsOnboardingBannerCell(frame: CGRect(x: 0, y: 0, width: 370, height: 182))
        cell.layoutIfNeeded()
        let tap = try #require(cell.gestureRecognizers?.compactMap { $0 as? PerpsOnboardingPressGestureRecognizer }.first)
        let contentFrame = cell.contentView.frame
        let frames = cell.contentView.subviews.map(\.frame)
        tap.onPress?(true)
        cell.setNeedsLayout()
        cell.layoutIfNeeded()
        #expect(tap.view === cell)
        #expect(cell.contentView.transform == .identity)
        #expect(cell.contentView.frame == contentFrame)
        #expect(cell.contentView.subviews.map(\.frame) == frames)
        if TradeMotion.enabled {
            #expect(abs(cell.layer.sublayerTransform.m11 - 355 / 370) < 0.0001)
        }
        cell.prepareForReuse()
        #expect(CATransform3DIsIdentity(cell.layer.sublayerTransform))
        #expect(cell.layer.animationKeys()?.isEmpty != false)
    }

    @Test func pressedCollectionCardKeepsItsIllustrationGeometryThroughSnapshotAndReturn() async throws {
        try await withDependencies { $0.context = .live } operation: {
            let controller = PerpsHomeVC(data: homeData(account: "wallet", showsOnboarding: true)) { _ in }
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
            window.rootViewController = controller
            window.makeKeyAndVisible()
            defer { window.isHidden = true }
            controller.view.layoutIfNeeded()
            let container = controller.view!
            let collection = try #require(descendants(container).compactMap { $0 as? UICollectionView }.first)
            let cell = try #require(collection.cellForItem(at: IndexPath(item: 0, section: 0)) as? PerpsOnboardingBannerCell)
            let illustration = try #require(descendants(cell).first { $0.accessibilityIdentifier == "futures_home_onboarding_illustration" })
            let originalBounds = cell.contentView.bounds
            let illustrationFrame = illustration.frame
            let illustrationInContainer = illustration.convert(illustration.bounds, to: container)
            let pressedWidth = originalBounds.width - 15
            let pressedScale = pressedWidth / originalBounds.width
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            cell.layer.sublayerTransform = CATransform3DMakeScale(pressedScale, pressedScale, 1)
            CATransaction.commit()
            try await Task.sleep(for: .milliseconds(50))

            let source = cell.presentationSource()
            let anchor = try #require(source.resolve(in: container))
            #expect(abs(anchor.frame.width - pressedWidth) < 0.0001)
            #expect(cell.contentView.transform == .identity)
            collection.collectionViewLayout.invalidateLayout()
            collection.setNeedsLayout()
            collection.layoutIfNeeded()
            let snapshot = try #require(source.makeSnapshot(anchor))
            #expect(cell.contentView.bounds == originalBounds)
            #expect(illustration.frame == illustrationFrame)
            #expect(snapshot.bounds.size == originalBounds.size)

            source.hide(anchor)
            #expect(cell.contentView.isHidden)
            #expect(CATransform3DIsIdentity(cell.layer.sublayerTransform))
            let returnAnchor = try #require(source.resolve(in: container))
            #expect(returnAnchor.frame.size == originalBounds.size)
            #expect(source.makeSnapshot(returnAnchor) === snapshot)
            #expect(snapshot.bounds.size == originalBounds.size)
            source.restore()
            #expect(!cell.contentView.isHidden)
            #expect(illustration.convert(illustration.bounds, to: container) == illustrationInContainer)
        }
    }

    @Test func storiesAreDrawnOnTheDeviceWithoutMediaFromTheBackend() {
        let pages = PerpsOnboarding.pages()
        #expect(pages.map(\.id) == ["intro", "long", "short", "leverage", "liquidation", "funding", "finale"])
        #expect(pages.allSatisfy { $0.makeScene != nil && $0.image == nil && $0.videoURL == nil && $0.duration == 7 })
        #expect(pages.allSatisfy { !$0.title.isEmpty && !$0.body.isEmpty && !$0.title.hasPrefix("PerpsStory") })
        #expect(pages.dropLast().allSatisfy { $0.buttonTitle == nil })
        #expect(pages.last?.buttonTitle == lang("PerpsStoryViewMarkets"))
        #expect(pages.last?.body.contains("%app_name%") == false)
    }

    @Test(arguments: [
        ("intro", "$94,106", "$96,420"),
        ("long", "$96,420", "$98,811"),
        ("short", "$96,420", "$94,029"),
        ("liquidation", "$96,420", "$78,340"),
    ])
    func chartPriceCountsToItsLastPointAndStartsOverWhenThePageIsShownAgain(_ id: String, first: String, last: String) throws {
        let scene = try #require(PerpsOnboarding.pages().first { $0.id == id }?.makeScene?())
        scene.show(at: 0)
        #expect(texts(in: scene).contains(first))
        scene.show(at: 7)
        #expect(texts(in: scene).contains(last))
        #expect(!texts(in: scene).contains(first))
        scene.show(at: 0)
        #expect(texts(in: scene).contains(first))
    }

    /// Long's line draws from 2.2 s, after its press, and Short's from 1.2 s, as Short starts on its pill
    @Test(arguments: [("long", 2.0), ("short", 1.0)])
    func positionEarnsTwelveDollarsFortyByTheEndOfItsPage(_ id: String, beforeTheLine: TimeInterval) throws {
        let scene = try #require(PerpsOnboarding.pages().first { $0.id == id }?.makeScene?())
        scene.show(at: beforeTheLine)
        #expect(texts(in: scene).contains("$0.00"))
        scene.show(at: 7)
        #expect(texts(in: scene).contains("+$12.40"))
    }

    @Test func eachStoryTakesOverOnlyFromThePageBeforeIt() throws {
        let pages = PerpsOnboarding.pages()
        for (previous, next) in zip(pages, pages.dropFirst()) {
            let previousScene = try #require(previous.makeScene?())
            let scene = try #require(next.makeScene?())
            #expect(scene.handOff(from: previousScene), "\(previous.id) → \(next.id)")
            #expect(previousScene.isDescendant(of: scene))
        }
        let scenes = try pages.map { page in try #require(page.makeScene?()) }
        #expect(!scenes[2].handOff(from: scenes[0]))
        #expect(!scenes[0].handOff(from: scenes[6]))
        #expect(!scenes[3].handOff(from: scenes[3]))
    }

    /// Closing as Leverage takes over from Short takes back the panel that shows then, the glass turning from Short's
    /// into Leverage's, not Leverage's own, whose glass shows only once the hand-off has ended
    @Test func panelTurningIntoLeveragesIsTheCardTheBannerTakesBack() throws {
        let pages = PerpsOnboarding.pages()
        let short = try #require(pages.first { $0.id == "short" }?.makeScene?() as? PerpsStorySceneView)
        let leverage = try #require(pages.first { $0.id == "leverage" }?.makeScene?() as? PerpsStorySceneView)
        leverage.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        short.show(at: 7)
        #expect(leverage.handOff(from: short))
        leverage.layoutIfNeeded()
        leverage.show(at: PERPS_STORY_HAND_OFF / 2)
        let panel = try #require(leverage.storyPart(.card))
        #expect(panel is PerpsStoryGlassView && !panel.isHidden && panel.isDescendant(of: leverage))
        leverage.show(at: PERPS_STORY_HAND_OFF + 0.1)
        #expect(leverage.storyPart(.card) !== panel)
    }

    /// Closing as the finale takes over from Funding takes back the funding card, which shows then as it fades out, not
    /// the finale's grid, whose tiles show only later
    @Test func fundingCardFadingOutIsTheCardTheBannerTakesBack() throws {
        let pages = PerpsOnboarding.pages()
        let funding = try #require(pages.first { $0.id == "funding" }?.makeScene?() as? PerpsStorySceneView)
        let finale = try #require(pages.first { $0.id == "finale" }?.makeScene?() as? PerpsStorySceneView)
        finale.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        funding.show(at: 7)
        #expect(finale.handOff(from: funding))
        finale.layoutIfNeeded()
        finale.show(at: PERPS_STORY_HAND_OFF_LEAVE / 2)
        let card = try #require(finale.storyPart(.card))
        #expect(card === funding.handOffSurface?.surface && card.isDescendant(of: finale))
        // The icons of both pages' backgrounds, which show together then, go along with it
        #expect(finale.storyPartShown(.card) == nil && finale.storyPartCompanions(.card).count == 2)
        finale.show(at: PERPS_STORY_HAND_OFF_LEAVE + 0.05)
        #expect(finale.storyPart(.card) !== card && finale.storyPartShown(.card) != nil)
    }

    /// Closing as the finale's tiles come in takes back the grid as it shows: before their beats every tile is 0.9 of its
    /// size in the middle of its place. In the first tile's own space, two steps of 111⅓ pt then take 2 × 111⅓ / 0.9 pt
    /// across, and one takes 111⅓ / 0.9 pt down, with a tile of 99⅓ pt after them.
    @Test func gridComingInIsMeasuredAsItShows() throws {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.isHidden = false
        defer { window.isHidden = true }
        let finale = try #require(PerpsOnboarding.pages().first { $0.id == "finale" }?.makeScene?() as? PerpsStorySceneView)
        finale.frame = window.bounds
        window.addSubview(finale)
        finale.layoutIfNeeded()
        finale.show(at: 0.5)
        CATransaction.flush()
        let coming = try #require(finale.storyPartShown(.card))
        #expect(abs(coming.width - 346.74) < 0.1 && abs(coming.height - 223.04) < 0.1, "\(coming)")
        finale.show(at: 5)
        CATransaction.flush()
        let settled = try #require(finale.storyPartShown(.card))
        #expect(abs(settled.width - 322) < 0.1 && abs(settled.height - 210.67) < 0.1, "\(settled)")
    }

    @Test func shortTakesOverFromLongWithoutRewindingAsThePriceAndTheAmountCrossfade() throws {
        let pages = PerpsOnboarding.pages()
        let long = try #require(pages.first { $0.id == "long" }?.makeScene?())
        let short = try #require(pages.first { $0.id == "short" }?.makeScene?())
        long.show(at: 7)
        #expect(short.handOff(from: long))
        // Short draws Long's last frame itself: Long's own content is hidden from the start
        short.show(at: 0)
        #expect((long as? PerpsStorySceneView)?.stage.isHidden == true)
        func alpha(of text: String) -> CGFloat? {
            descendants(short).filter { !$0.isDescendant(of: long) }.compactMap { $0 as? UILabel }.first { $0.text == text }?.alpha
        }
        #expect(alpha(of: "$98,811") == 1 && alpha(of: "$96,420") == 0)
        #expect(alpha(of: "+$12.40") == 1 && alpha(of: "$0.00") == 0)
        // Long's price and amount have gone by 0.12 s, and Short's show fully from 0.25 s
        short.show(at: 0.12)
        #expect((alpha(of: "$98,811") ?? 1) < 0.001 && (alpha(of: "+$12.40") ?? 1) < 0.001)
        short.show(at: 0.25)
        #expect((alpha(of: "$96,420") ?? 0) > 0.999 && (alpha(of: "$0.00") ?? 0) > 0.999)
        #expect(long.isDescendant(of: short))
        // No counting down: the price and the amount only ever show Long's last values and Short's first
        for time in stride(from: 0.0, to: 0.35, by: 1.0 / 60) {
            short.show(at: time)
            let shown = descendants(short).filter { !$0.isDescendant(of: long) }.compactMap { $0 as? UILabel }
                .filter { $0.alpha > 0.01 }.compactMap(\.text).filter { $0.hasPrefix("$") || $0.hasPrefix("+$") }
            #expect(Set(shown).isSubset(of: ["$98,811", "$96,420", "+$12.40", "$0.00"]), "\(time): \(shown)")
        }
        #expect(long.isDescendant(of: short))
        // Short lets Long go once the hand-off has ended
        short.show(at: 0.35)
        #expect(!long.isDescendant(of: short))
    }

    /// A tap to the next or the previous page while a page still plays brings that page up on its own, with nothing of
    /// another page showing in it: Short reached from Long part way, or back from Leverage, shows no green on its chart,
    /// such as Long's end dot, and Long reached back from Short shows none of the intro's dashed paths or their dots
    @Test func pageReachedByATapShowsNothingOfAnotherPage() throws {
        let controller = StoriesViewController(pages: PerpsOnboarding.pages().filter { ["long", "short", "leverage"].contains($0.id) })
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        controller.view.layoutIfNeeded()
        controller.viewDidAppear(false)
        // Long is a second in, its buttons gone and its line not yet drawn
        controller.advance(by: 1)
        func scene(_ kind: PerpsStoryKind) throws -> PerpsStorySceneView {
            let scenes = descendants(controller.view).compactMap { $0 as? PerpsStorySceneView }.filter { $0.kind == kind }
            #expect(scenes.count == 1, "\(kind): \(scenes.count)")
            return try #require(scenes.last)
        }
        func expectNoGreen(on short: PerpsStorySceneView, sourceLocation: SourceLocation = #_sourceLocation) throws {
            #expect(!descendants(short).contains { ($0 as? PerpsStorySceneView)?.kind == .long }, sourceLocation: sourceLocation)
            let card = try #require(descendants(short).compactMap { $0 as? PerpsStoryChartCard }.first, sourceLocation: sourceLocation)
            let green = PerpsStoryColor.green.cgColor
            for time in stride(from: 0.0, through: 7, by: 0.25) {
                short.show(at: time)
                let shown = shownLayers(under: card.plot, in: short, at: time).filter { layer in
                    let shape = layer as? CAShapeLayer
                    return layer.backgroundColor == green || shape?.strokeColor == green || shape?.fillColor == green
                }
                #expect(shown.isEmpty, "\(time): \(shown)", sourceLocation: sourceLocation)
            }
        }
        controller.perform(NSSelectorFromString("nextPressed"))
        #expect(controller.playback.index == 1)
        try expectNoGreen(on: try scene(.short))
        // Back from Short, Long shows none of the intro's dashed paths or the dots on their ends
        _ = controller.perform(NSSelectorFromString("accessibilityPrevious"))
        #expect(controller.playback.index == 0)
        let long = try scene(.long)
        let card = try #require(descendants(long).compactMap { $0 as? PerpsStoryChartCard }.first)
        for time in stride(from: 0.0, through: 7, by: 0.25) {
            long.show(at: time)
            let shown = shownLayers(under: card.plot, in: long, at: time)
            #expect(!shown.contains { ($0 as? CAShapeLayer)?.lineDashPattern == [8, 7] }, "\(time)")
            #expect(!shown.contains { $0.bounds.width == 12 && $0.sublayers?.count == 1 && $0.sublayers?.first?.bounds.width == 8 }, "\(time)")
        }
        // On to Leverage and back, Short again shows nothing of Long
        controller.perform(NSSelectorFromString("nextPressed"))
        controller.perform(NSSelectorFromString("nextPressed"))
        #expect(controller.playback.index == 2)
        _ = controller.perform(NSSelectorFromString("accessibilityPrevious"))
        #expect(controller.playback.index == 1)
        try expectNoGreen(on: try scene(.short))
    }

    @Test func longsPillTakesShortsLookWhereItStandsFromATenthOfASecond() throws {
        let pages = PerpsOnboarding.pages()
        let long = try #require(pages.first { $0.id == "long" }?.makeScene?())
        let short = try #require(pages.first { $0.id == "short" }?.makeScene?())
        long.show(at: 7)
        #expect(short.handOff(from: long))
        // The titles in the app's language, which the simulator's may make other than English
        func titles() -> [UILabel] {
            descendants(short).filter { !$0.isDescendant(of: long) }.compactMap { $0 as? UILabel }
                .filter { [lang("Long"), lang("Short")].contains($0.text) && $0.alpha > 0.01 }
        }
        short.show(at: 0.1)
        #expect(titles().map(\.text) == [lang("Long")])
        // Halfway from 0.10 s to 0.35 s, where the in-out curve is halfway too
        short.show(at: 0.225)
        #expect(titles().count == 2)
        #expect(titles().allSatisfy { abs($0.alpha - 0.5) < 0.001 })
        #expect(!descendants(short).filter { !$0.isDescendant(of: long) }.contains { $0 is PerpsStoryTradeButton })
    }

    @Test func entryCaptionStandsInOnePlaceAboveItsLineOnLongAndShort() throws {
        let pages = PerpsOnboarding.pages()
        var frames: [CGRect] = []
        for id in ["long", "short"] {
            let scene = try #require(pages.first { $0.id == id }?.makeScene?())
            scene.show(at: 7)
            let captions = descendants(scene).compactMap { $0 as? UILabel }.filter { $0.text == lang("$perps_chart_entry") && $0.alpha > 0.01 }
            #expect(captions.count == 1, "\(id)")
            let caption = try #require(captions.first)
            frames.append(caption.frame)
        }
        #expect(frames[0] == frames[1])
        // Above the line: the caption ends 4 pt over the entry's level
        let market = PerpsStoryMarketChart()
        #expect(frames[0].maxY == PerpsStoryChartCard.plotTop + market.now.y - 4)
    }

    @Test func shortStartsOnItsPillWithNoButtonsAndLongsButtonTurnsStraightIntoThePillWithItsAmount() throws {
        let pages = PerpsOnboarding.pages()
        let short = try #require(pages.first { $0.id == "short" }?.makeScene?())
        short.show(at: 0)
        #expect(!descendants(short).contains { $0 is PerpsStoryTradeButton })
        let shortAmount = try #require(descendants(short).compactMap { $0 as? UILabel }.first { $0.text == "$0.00" })
        #expect(shortAmount.alpha == 1)
        let long = try #require(pages.first { $0.id == "long" }?.makeScene?())
        // The amount shows as the title darkens, from 1.35 s to 1.65 s, during the morph, with no widening after it
        long.show(at: 1.5)
        let longAmount = try #require(descendants(long).compactMap { $0 as? UILabel }.first { $0.text == "$0.00" })
        #expect(longAmount.alpha > 0 && longAmount.alpha < 1)
        long.show(at: PerpsStoryTradePill.morphEnd)
        #expect(longAmount.alpha == 1)
        let pill = try #require(descendants(long).compactMap { $0 as? PerpsStoryTradePill }.first)
        let restingWidth = pill.bounds.width
        long.show(at: 2.1)
        #expect(pill.bounds.width == restingWidth)
    }

    /// The pills set their titles as the app's position badge does and their amounts and the card's price in the app's
    /// own fonts, unchanged, so the system face keeps its figures and its tracking
    @Test func longAndShortSetTheirTitlesAndAmountsAsTheAppDoes() throws {
        let pages = PerpsOnboarding.pages()
        let badge = WTypography.uiFont(.subheadlineEmphasized)
        let figures = WTypography.uiFont(.callout, content: .technical)
        let price = UIFont.roundedNative(ofSize: 24, weight: .semibold)
        for (id, title) in [("long", lang("Long")), ("short", lang("Short"))] {
            let scene = try #require(pages.first { $0.id == id }?.makeScene?())
            scene.show(at: 7)
            let labels = descendants(scene).compactMap { $0 as? UILabel }.filter { $0.alpha > 0.01 }
            let pill = try #require(descendants(scene).compactMap { $0 as? PerpsStoryTradePill }.first)
            let pillTitle = try #require(labels.first { $0.text == title && $0.isDescendant(of: pill) })
            let amount = try #require(labels.first { $0.text == "+$12.40" && $0.isDescendant(of: pill) })
            let cardPrice = try #require(labels.first { $0.text == (id == "long" ? "$98,811" : "$94,029") })
            for (label, font) in [(pillTitle, badge), (amount, figures), (cardPrice, price)] {
                let shown = try #require(label.font)
                #expect(shown.fontName == font.fontName && shown.pointSize == font.pointSize, "\(id) \(label.text ?? "")")
                #expect(shown.fontDescriptor.object(forKey: .featureSettings) == nil, "\(id) \(label.text ?? "")")
                let text = label.text ?? ""
                #expect(PerpsStoryFont.width(of: text, font: shown) == PerpsStoryFont.width(of: text, font: font), "\(id) \(text)")
            }
        }
        // The widths as the stories set them before, with figures rebuilt as tabular and a 16 pt semibold title, and now
        let rebuilt = UIFont(descriptor: figures.fontDescriptor.addingAttributes([
            .featureSettings: [[UIFontDescriptor.FeatureKey.type: kNumberSpacingType,
                                UIFontDescriptor.FeatureKey.selector: kMonospacedNumbersSelector]],
        ]), size: 0)
        var measures: [(text: String, before: UIFont, now: UIFont)] = [("+$12.40", rebuilt, figures)]
        for word in ["Long", "Short", "Лонг", "Шорт"] { measures.append((word, WTypography.uiFont(.calloutStrong), badge)) }
        let report = measures.map { measure in
            let describe = { (font: UIFont) in
                String(format: "%.2f pt in %@ %.0f", (measure.text as NSString).size(withAttributes: [.font: font]).width, font.fontName, font.pointSize)
            }
            return "\(measure.text): \(describe(measure.before)) → \(describe(measure.now))"
        }
        print("Futures stories typesetting, before → now: " + report.joined(separator: "; "))
    }

    @Test func storiesStartedPartWayShowEveryCounterAtTheSceneTime() throws {
        let controller = StoriesViewController(pages: PerpsOnboarding.pages().filter { ["long", "short"].contains($0.id) })
        controller.start(at: 6)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        controller.view.layoutIfNeeded()
        controller.viewDidAppear(false)
        let long = try #require(descendants(controller.view).first { ($0 as? PerpsStorySceneView)?.kind == .long })
        #expect(texts(in: long).contains("$98,811"))
        #expect(texts(in: long).contains("+$12.40"))
    }

    /// Page 1: at 2.4 s the Long and Short buttons appear and both dashed paths start drawing, together, until 3.0 s; each
    /// path's end dot rides its head, scaled in by 2.55 s, and arrives with it
    @Test func introShowsItsButtonsAndBothDashedPathsTogetherWithTheEndDotsOnTheirHeads() throws {
        let intro = try #require(PerpsOnboarding.pages().first { $0.id == "intro" }?.makeScene?())
        let slots = descendants(intro).filter { $0 is PerpsStoryTradeButton }.compactMap(\.superview?.layer)
        let all = layers(in: intro.layer, skipping: CALayer())
        let masks = all.filter { ($0 as? CAShapeLayer)?.lineDashPattern == [8, 7] }.compactMap { $0.superlayer?.mask }
        let dots = all.filter { $0.bounds.width == 12 && $0.sublayers?.count == 1 && $0.sublayers?.first?.bounds.width == 8 }
        try #require(slots.count == 2 && masks.count == 2 && dots.count == 2)
        let market = PerpsStoryMarketChart()
        let ends = [PerpsStorySeries.rise, PerpsStorySeries.fall].compactMap { market.continuation($0).points.last }
        // Each path's head: its mask uncovers it from now toward the plot's right edge
        func heads(at time: TimeInterval) -> [CGFloat] {
            masks.map { $0.position.x + $0.bounds.width * CGFloat(storyNumber(of: $0, "transform.scale.x", at: time) ?? -1) }
        }
        func opacities(_ layers: [CALayer], at time: TimeInterval) -> [Double] {
            layers.map { storyNumber(of: $0, "opacity", at: time) ?? -1 }
        }
        #expect(opacities(slots + dots, at: 2.39).allSatisfy { $0 == 0 })
        #expect(heads(at: 2.39).allSatisfy { abs($0 - market.nowX) < 0.001 })
        // Both buttons and both paths move from 2.4 s, with no stagger between them
        for time in stride(from: 2.42, through: 3.0, by: 0.04) {
            let shown = opacities(slots, at: time), drawn = heads(at: time)
            #expect(shown[0] > 0 && abs(shown[0] - shown[1]) < 1e-9, "\(time)")
            #expect(drawn[0] > market.nowX && abs(drawn[0] - drawn[1]) < 1e-9, "\(time)")
            for dot in dots {
                let position = try #require(storyPoint(of: dot, at: time))
                #expect(abs(position.x - drawn[0]) < 1, "\(time)")
            }
        }
        #expect(opacities(dots, at: 2.47).allSatisfy { $0 > 0 && $0 < 1 })
        #expect(opacities(dots, at: 2.55).allSatisfy { abs($0 - 1) < 1e-6 })
        #expect(dots.allSatisfy { abs((storyNumber(of: $0, "transform", at: 2.55) ?? 0) - 1) < 1e-6 })
        // The paths have drawn to the right edge by 3.0 s, with their dots on their ends
        #expect(heads(at: 3.0).allSatisfy { abs($0 - PerpsStoryChartCard.plotWidth) < 0.001 })
        let arrivals = try dots.map { dot in try #require(storyPoint(of: dot, at: 3.0)) }
        #expect(ends.allSatisfy { end in arrivals.contains { hypot($0.x - end.x, $0.y - end.y) < 0.001 } })
    }

    @Test func longStartsFromTheIntrosLastFrameWithItsDashedPathsShown() throws {
        let pages = PerpsOnboarding.pages()
        let intro = try #require(pages.first { $0.id == "intro" }?.makeScene?())
        let long = try #require(pages.first { $0.id == "long" }?.makeScene?())
        #expect(long.handOff(from: intro))
        long.show(at: 0)
        let dashes = layers(in: long.layer, skipping: intro.layer).filter { ($0 as? CAShapeLayer)?.lineDashPattern == [8, 7] }
        #expect(dashes.count == 2)
        // Each path's end dot stands on its end from the first frame
        let market = PerpsStoryMarketChart()
        let dots = layers(in: long.layer, skipping: intro.layer)
            .filter { $0.bounds.width == 12 && $0.sublayers?.count == 1 && $0.sublayers?.first?.bounds.width == 8 }
        #expect(dots.count == 2 && dots.allSatisfy { $0.animationKeys() == nil && $0.opacity == 1 })
        for series in [PerpsStorySeries.rise, PerpsStorySeries.fall] {
            let end = try #require(market.continuation(series).points.last)
            #expect(dots.contains { hypot($0.position.x - end.x, $0.position.y - end.y) < 0.001 })
        }
        // Nothing animates implicitly on the stopped clock, and every fade starts from fully shown
        for dash in dashes {
            for layer in sequence(first: dash, next: \.superlayer).prefix(while: { $0 !== long.layer }) {
                #expect(!layer.isHidden)
                for key in layer.animationKeys() ?? [] {
                    #expect(key.hasPrefix("story."), "\(key)")
                    if let fade = layer.animation(forKey: key) as? CAKeyframeAnimation, fade.keyPath == "opacity" {
                        #expect((fade.values?.first as? NSNumber)?.doubleValue == 1)
                    }
                }
            }
        }
    }

    @Test func leverageStoryUsesTheSystemSliderWhoseFirstTouchStopsTheScript() throws {
        let page = try #require(PerpsOnboarding.pages().first { $0.id == "leverage" })
        // The text tells the scripted drag's 5x and its $50 position until the person sets another leverage
        #expect(page.body.contains("5×") && page.body.contains("$50"))
        let scene = try #require(page.makeScene?())
        var holds: [Bool] = []
        scene.onHold = { holds.append($0) }
        var bodies: [String] = []
        scene.onBodyChange = { bodies.append($0) }
        scene.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        scene.layoutIfNeeded()
        // The system's own slider, on the trade sheet's scale: 1x, 2x, 5x, 10x, 20x and 40x at 0, 6 %, 35.3 %, 64.7 %,
        // 94 % and the end of the track
        let slider = try #require(descendants(scene).first { $0.accessibilityIdentifier == "perps_story_leverage_slider" } as? UISlider)
        #expect(slider.minimumValue == 0 && slider.maximumValue == 1)
        // Before the person touches it, the script sets the slider's value: 1x before the drag, 5x after it
        scene.show(at: 0.5)
        #expect(slider.value == 0)
        scene.show(at: 5)
        #expect(abs(slider.value - Float(0.06 + 0.88 / 3)) < 0.0001)
        scene.show(at: 2)
        let scripted = slider.value
        #expect(scripted > 0 && scripted < Float(0.06 + 0.88 / 3))
        let sliderCenter = slider.convert(CGPoint(x: slider.bounds.midX, y: slider.bounds.midY), to: scene)
        #expect(scene.hitTest(sliderCenter, with: nil) === slider)
        let besideSlider = slider.convert(CGPoint(x: slider.bounds.midX, y: -60), to: scene)
        #expect(scene.hitTest(besideSlider, with: nil) == nil)
        // The stories wait while the slider is held, from where the script left it, and from then on the slider is the
        // person's: the script no longer moves it
        slider.sendActions(for: .touchDown)
        #expect(holds == [true])
        scene.show(at: 5)
        #expect(slider.value == scripted)
        // Halfway between the 10x and 20x stops is 15x
        slider.value = Float(0.06 + 0.88 * 2.5 / 3)
        slider.sendActions(for: .valueChanged)
        slider.sendActions(for: .touchUpInside)
        #expect(holds == [true, false])
        scene.show(at: 6)
        #expect(texts(in: scene).contains("15x"))
        #expect(texts(in: scene).contains("$150"))
        #expect(bodies.last.map { $0.contains("15×") && $0.contains("$150") } == true)
        // The card's first row is the amount, never the margin
        #expect(texts(in: scene).contains(lang("Amount")))
        #expect(texts(in: scene).contains("$10"))
        #expect(scene.hitTest(besideSlider, with: nil) != nil)
        let max = try #require(descendants(scene).first { $0.accessibilityIdentifier == "perps_story_leverage_max" } as? UIControl)
        max.sendActions(for: .touchDown)
        max.sendActions(for: .touchUpInside)
        #expect(slider.value == 1)
        #expect(texts(in: scene).contains("40x"))
        #expect(texts(in: scene).contains("$400"))
        #expect(bodies.last.map { $0.contains("40×") && $0.contains("$400") } == true)
        let min = try #require(descendants(scene).first { $0.accessibilityIdentifier == "perps_story_leverage_min" } as? UIControl)
        min.sendActions(for: .touchDown)
        min.sendActions(for: .touchUpInside)
        #expect(slider.value == 0)
        #expect(texts(in: scene).contains("1x"))
        #expect(bodies.last.map { $0.contains("1×") && !$0.contains("$50") } == true)
        // Min and Max hold the stories only while they are pressed
        #expect(holds == [true, false, true, false, true, false])
        // The slider's track is white where it has filled and faintly white beyond, and its thumb is the system's own
        var (white, alpha): (CGFloat, CGFloat) = (0, 0)
        _ = slider.minimumTrackTintColor?.getWhite(&white, alpha: &alpha)
        #expect(white == 1 && alpha == 1)
        _ = slider.maximumTrackTintColor?.getWhite(&white, alpha: &alpha)
        #expect(white == 1 && abs(alpha - 0.35) < 0.001)
        #expect(slider.thumbTintColor == nil && slider.thumbImage(for: .normal) == nil)
        #expect(!descendants(scene).contains { $0 is TradePresetSlider })
    }

    /// The stories wait on the leverage page only while the slider is held, and once it is let go play on to the next
    /// page with the leverage the person set
    @Test func leverageSliderHoldsThePageOnlyWhileItIsHeld() throws {
        let controller = StoriesViewController(pages: PerpsOnboarding.pages().filter { ["leverage", "liquidation"].contains($0.id) })
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        controller.view.layoutIfNeeded()
        controller.viewDidAppear(false)
        try #require(!controller.playback.isPaused)
        controller.advance(by: 2)
        let scene = try #require(descendants(controller.view).compactMap { $0 as? PerpsStoryLeverageScene }.first)
        scene.slider.sendActions(for: .touchDown)
        #expect(controller.playback.pauseReasons.contains(.interaction))
        controller.advance(by: 10)
        #expect(controller.playback.index == 0 && controller.playback.elapsed == 2)
        // Halfway between the 10x and 20x stops is 15x
        scene.slider.value = Float(0.06 + 0.88 * 2.5 / 3)
        scene.slider.sendActions(for: .valueChanged)
        scene.slider.sendActions(for: .touchUpInside)
        #expect(!controller.playback.pauseReasons.contains(.interaction))
        controller.advance(by: 3)
        #expect(controller.playback.index == 0)
        #expect(texts(in: scene).contains("15x") && texts(in: scene).contains("$150"))
        controller.advance(by: 2.1)
        #expect(controller.playback.index == 1)
    }

    @Test func voiceOverAdjustsTheLeverageSliderAndPressesMinAndMax() throws {
        let scene = try #require(PerpsOnboarding.pages().first { $0.id == "leverage" }?.makeScene?())
        var holds: [Bool] = []
        scene.onHold = { holds.append($0) }
        var bodies: [String] = []
        scene.onBodyChange = { bodies.append($0) }
        scene.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        scene.layoutIfNeeded()
        scene.show(at: 7)
        let elements = try #require(scene.accessibilityElements as? [UIView])
        try #require(elements.map(\.accessibilityIdentifier) == ["perps_story_leverage_min", "perps_story_leverage_max", "perps_story_leverage_slider"])
        let min = elements[0], max = elements[1], slider = elements[2]
        #expect(min.accessibilityLabel == lang("Min") && min.accessibilityTraits.contains(.button))
        #expect(max.accessibilityLabel == lang("Max") && max.accessibilityTraits.contains(.button))
        #expect(slider.accessibilityLabel == lang("Leverage"))
        #expect(slider.accessibilityTraits.contains(.adjustable))
        #expect(slider.accessibilityValue == "5x")
        // A swipe up moves the scripted 5x a whole leverage up, as on the trade sheet, and the text follows
        slider.accessibilityIncrement()
        #expect(slider.accessibilityValue == "6x")
        #expect(texts(in: scene).contains("$60"))
        #expect(bodies.last.map { $0.contains("6×") && $0.contains("$60") } == true)
        // VoiceOver's adjustments never hold the stories
        #expect(holds.isEmpty)
        slider.accessibilityDecrement()
        slider.accessibilityDecrement()
        #expect(slider.accessibilityValue == "4x")
        #expect(max.accessibilityActivate())
        #expect(slider.accessibilityValue == "40x")
        #expect(min.accessibilityActivate())
        #expect(slider.accessibilityValue == "1x")
        slider.accessibilityDecrement()
        #expect(slider.accessibilityValue == "1x")
        #expect(!holds.contains(true) || holds.last == false)
    }

    @Test func voiceOverReadsTheFinaleTilesAsButtonsWithTheirMarketsNameAndChange() async throws {
        var client = client()
        let bitcoinAsset = try perpsAsset("BTC", change: 2.48)
        client.marketSnapshot = { .init(assets: [bitcoinAsset], assetsFetchedAt: 1) }
        let store = store(client: client)
        await store.refresh(accountId: "wallet")
        var selected: [String] = []
        let scene = try #require(PerpsOnboarding.pages(store: store) { selected.append($0) }.first { $0.id == "finale" }?.makeScene?())
        scene.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        scene.layoutIfNeeded()
        scene.show(at: 7)
        try await Task.sleep(for: .milliseconds(100))
        let tiles = try #require(scene.accessibilityElements as? [UIView])
        try #require(tiles.map(\.accessibilityLabel) == ["Bitcoin", "Ethereum", "Solana", "Gram", "Hyperliquid", "BNB"])
        let bitcoin = tiles[0]
        #expect(bitcoin.accessibilityTraits == .button)
        #expect(bitcoin.accessibilityValue?.hasPrefix("+") == true && bitcoin.accessibilityValue?.hasSuffix("2.48%") == true)
        // A market with no data yet is read, but can't be opened
        let ethereum = tiles[1]
        #expect(ethereum.accessibilityTraits.contains(.notEnabled))
        #expect(ethereum.accessibilityValue == nil)
        #expect(!ethereum.accessibilityActivate())
        #expect(bitcoin.accessibilityActivate())
        #expect(selected == ["hyperliquid:hl:BTC"])
    }

    @Test func finaleTilesShowTheirMarketsChangeTodayAndOnlyMarketsWithDataOpen() async throws {
        var client = client()
        let assets = [try perpsAsset("BTC", change: 2.48), try perpsAsset("ETH", change: -0.84), try perpsAsset("SOL", change: nil)]
        client.marketSnapshot = { .init(assets: assets, assetsFetchedAt: 1) }
        let store = store(client: client)
        var selected: [String] = []
        let scene = try #require(PerpsOnboarding.pages(store: store) { selected.append($0) }.first { $0.id == "finale" }?.makeScene?())
        scene.show(at: 7)
        #expect(!texts(in: scene).contains { $0.hasSuffix("%") })
        // The tiles follow the market data as it arrives
        await store.refresh(accountId: "wallet")
        try await Task.sleep(for: .milliseconds(100))
        let changes = texts(in: scene).filter { $0.hasSuffix("%") }
        #expect(changes.count == 2)
        #expect(changes.contains { $0.hasPrefix("+") && $0.hasSuffix("2.48%") })
        #expect(changes.contains { $0.hasPrefix("-") && $0.hasSuffix("0.84%") })
        for market in ["SOL", "GRAM"] {
            let tile = try #require(descendants(scene).first { $0.accessibilityIdentifier == "perps_story_market_" + market } as? UIControl)
            #expect(!tile.isUserInteractionEnabled)
            tile.sendActions(for: .touchUpInside)
        }
        let bitcoin = try #require(descendants(scene).first { $0.accessibilityIdentifier == "perps_story_market_BTC" } as? UIControl)
        #expect(bitcoin.isUserInteractionEnabled)
        bitcoin.sendActions(for: .touchUpInside)
        #expect(selected == ["hyperliquid:hl:BTC"])
    }

    /// Gram trades on a builder's book, where the catalogue lists it as `xyz:GRAM`: its tile shows its change today and
    /// opens that market
    @Test func finaleGramTileFindsGramOnItsBuildersBook() async throws {
        var client = client()
        let assets = [try perpsAsset("BTC", change: 2.48), try perpsAsset("GRAM", dex: "xyz", change: 3.15)]
        client.marketSnapshot = { .init(assets: assets, assetsFetchedAt: 1) }
        let store = store(client: client)
        var selected: [String] = []
        let scene = try #require(PerpsOnboarding.pages(store: store) { selected.append($0) }.first { $0.id == "finale" }?.makeScene?())
        scene.show(at: 7)
        await store.refresh(accountId: "wallet")
        try await Task.sleep(for: .milliseconds(100))
        let gram = try #require(descendants(scene).first { $0.accessibilityIdentifier == "perps_story_market_GRAM" } as? UIControl)
        #expect(gram.isUserInteractionEnabled)
        #expect(gram.accessibilityValue?.hasSuffix("3.15%") == true)
        gram.sendActions(for: .touchUpInside)
        #expect(selected == ["hyperliquid:xyz:GRAM"])
    }

    @Test func storiesCloseIntoThePillCrossfadingTheirPageIntoIt() async throws {
        // A window shows, and UIKit presents in it, only on a scene of the test host
        guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene else { return }
        let root = StoryTestRoot()
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        window.rootViewController = root
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let pill = UIView(frame: CGRect(x: 106, y: 420, width: 190, height: 30))
        root.view.addSubview(pill)
        let appearance = Date().addingTimeInterval(5)
        while !root.hasAppeared, Date() < appearance { try await Task.sleep(for: .milliseconds(10)) }
        try #require(root.hasAppeared)
        let stories = StoriesViewController(pages: PerpsOnboarding.pages().filter { $0.id == "short" })
        stories.isMotionEnabled = { true }
        let source = StoriesPresentationSource(view: pill, cornerRadius: 15)
        source.keepsViewVisible = true
        stories.presentationSource = source
        root.present(stories, animated: false)
        let presented = Date().addingTimeInterval(5)
        while stories.presentingViewController == nil, Date() < presented { try await Task.sleep(for: .milliseconds(10)) }
        stories.dismiss(animated: true)
        let closing = Date().addingTimeInterval(5)
        while stories.flight == nil, Date() < closing { try await Task.sleep(for: .milliseconds(10)) }
        let flight = try #require(stories.flight)
        // The Short page closes into the pill as itself: its content fades out over its red background, which then
        // crossfades straight into the pill, its color over the whole window and its picture, with no color of its own
        // in between
        #expect(flight.isNarrow)
        var shows: TimeInterval?
        for time in stride(from: 0.0, to: 2, by: 1.0 / 120) {
            let isInPlace = flight.update(at: time)
            #expect(flight.clip.backgroundColor == nil && flight.clip.subviews.allSatisfy { $0 === stories.view || $0 === flight.pictureLayer })
            #expect(abs(stories.view.alpha + flight.pictureLayer.alpha - 1) < 0.0001, "\(time)")
            if flight.pictureLayer.alpha > 0, shows == nil { shows = time }
            if isInPlace { break }
        }
        _ = try #require(shows)
        #expect(flight.pictureLayer.alpha == 1 && stories.contentAlpha == 0)
    }

    @Test func finaleMarketClosesTheStoriesAndThenOpensThatMarket() async throws {
        var client = client()
        let bitcoin = try perpsAsset("BTC", change: 2.48)
        client.marketSnapshot = { .init(assets: [bitcoin], assetsFetchedAt: 1) }
        let store = store(client: client)
        await store.refresh(accountId: "wallet")
        var opened: [String] = []
        let stories = PerpsOnboarding.makeViewController(store: store) { opened.append($0) }
        // The stories close as they do with motion, whatever state other tests leave the app in
        stories.isMotionEnabled = { true }
        // A window shows, and UIKit presents in it, only on a scene of the test host
        guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene else { return }
        let root = StoryTestRoot()
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        window.rootViewController = root
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        // UIKit presents from a screen, and dismisses back to it, only once it has appeared
        let appearance = Date().addingTimeInterval(5)
        while !root.hasAppeared, Date() < appearance { try await Task.sleep(for: .milliseconds(10)) }
        try #require(root.hasAppeared)
        root.present(stories, animated: false)
        try await Task.sleep(for: .milliseconds(400))
        for _ in 0..<6 { stories.perform(NSSelectorFromString("accessibilityNext")) }
        #expect(stories.playback.index == 6)
        stories.view.layoutIfNeeded()
        let tile = try #require(descendants(stories.view).first { $0.accessibilityIdentifier == "perps_story_market_BTC" } as? UIControl)
        tile.sendActions(for: .touchUpInside)
        // The market opens once the stories have closed. A frame moves the close on by a thirtieth of a second at most,
        // so a slow simulator takes longer than the close's 0.25 s.
        #expect(opened.isEmpty)
        let deadline = Date().addingTimeInterval(5)
        while stories.presentingViewController != nil, Date() < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        #expect(stories.presentingViewController == nil)
        #expect(opened == ["hyperliquid:hl:BTC"])
    }

    @Test func backgroundCoversTheWindowAndTheGroupCentersBesideTheStatusArea() throws {
        for page in PerpsOnboarding.pages() {
            let scene = try #require(page.makeScene?() as? PerpsStorySceneView)
            scene.frame = CGRect(x: 0, y: 0, width: 466, height: 678)
            // The status area moves from one side to the other as the phone turns
            for (left, center) in [(CGFloat(0), CGFloat(190)), (86, 276)] {
                scene.contentArea = CGRect(x: left, y: 72, width: 380, height: 380)
                scene.layoutIfNeeded()
                let background = try #require(descendants(scene).compactMap { $0 as? PerpsStoryBackgroundView }.first)
                let canvas = try #require(background.layer.sublayers?.first)
                let mesh = try #require(canvas.sublayers?.first)
                #expect(canvas.convert(mesh.frame, to: background.layer).contains(background.bounds))
                #expect(abs(scene.stage.center.x - center) < 0.01)
                let columns = (background.patternLayer.sublayers ?? []).map { canvas.convert($0.position, to: background.layer).x }
                let first = try #require(columns.min()), last = try #require(columns.max())
                #expect(abs((first + last) / 2 - center) < 0.01)
                #expect(first >= left && last <= left + 380)
            }
        }
    }

    @Test func backgroundIconsFlowUpOnTheLeftAndDownOnTheRightAt12PointsASecond() throws {
        let background = PerpsStoryBackgroundView(kind: .intro)
        background.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        // The content stands 250 to 610 pt down, so the icons show from 210 to 650 pt, largest at 430 pt
        background.update(scale: 1, content: CGRect(x: 40, y: 250, width: 322, height: 360), copyTop: 760)
        let icons = try #require(background.layer.sublayers?.first?.sublayers?.last?.sublayers)
        let visible = { icons.filter { $0.opacity > 0.01 }.map { (position: $0.position, scale: $0.transform.m11) } }
        background.showPattern(at: 0)
        let start = visible()
        #expect(Set(start.map(\.position.x)).count == 2)
        background.showPattern(at: 1)
        let later = visible()
        for icon in later where icon.position.y > 240 && icon.position.y < 620 {
            let previous = icon.position.y + (icon.position.x < 201 ? 12 : -12)
            #expect(start.contains { $0.position.x == icon.position.x && abs($0.position.y - previous) < 0.001 })
        }
        // Sizes follow height: 18 pt level with the content's middle, 12 pt at the reach of the columns
        let middle = try #require(later.min { abs($0.position.y - 430) < abs($1.position.y - 430) })
        let farthest = try #require(later.max { abs($0.position.y - 430) < abs($1.position.y - 430) })
        #expect(middle.scale > farthest.scale)
        #expect(middle.scale <= 18.0 / 24 && farthest.scale >= 12.0 / 24)
    }

    @Test func liquidationAndFundingTitlesStayOnOneLineInEveryAppLanguage() throws {
        for language in Language.supportedLanguages {
            try withMessageLanguage(language.langCode) {
                let controller = StoriesViewController(pages: PerpsOnboarding.pages().filter { ["liquidation", "funding"].contains($0.id) })
                let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
                window.rootViewController = controller
                window.makeKeyAndVisible()
                defer { window.isHidden = true }
                for _ in 0..<2 {
                    controller.view.layoutIfNeeded()
                    let title = try #require(descendants(controller.view).first { $0.accessibilityIdentifier == "Stories.Title" } as? UILabel)
                    let text = try #require(title.attributedText)
                    let path = CGPath(rect: CGRect(x: 0, y: 0, width: title.bounds.width, height: 1_000), transform: nil)
                    let frame = CTFramesetterCreateFrame(CTFramesetterCreateWithAttributedString(text), CFRange(), path, nil)
                    #expect(title.bounds.width > 300)
                    #expect((CTFrameGetLines(frame) as! [CTLine]).count == 1, "\(language.langCode): \(text.string)")
                    controller.perform(NSSelectorFromString("accessibilityNext"))
                }
            }
        }
    }

    @Test func liquidationArtExistsForEveryAppLanguage() {
        for language in Language.supportedLanguages {
            #expect(UIImage.airBundleOptional("PerpsStoryLiquidated-" + language.langCode) != nil, "\(language.langCode)")
        }
        #expect(UIImage.airBundleOptional("PerpsStoryCoin") != nil)
        #expect(UIImage.airBundleOptional("PerpsStoryGram") != nil)
    }

    /// A catalogue market as the SDK lists it: on the main book, or on a builder's `dex`, whose coin names carry it
    private func perpsAsset(_ symbol: String, dex: String = "", change: Double?) throws -> ApiPerpsAsset {
        let changeField = change.map { ",\"percentChange24h\":\($0)" } ?? ""
        let name = dex.isEmpty ? symbol : dex + ":" + symbol
        return try JSONDecoder().decode(ApiPerpsAsset.self, from: Data("""
        {"id":"hyperliquid:\(dex.isEmpty ? "hl" : dex):\(symbol)","name":"\(name)","symbol":"\(symbol)","dex":"\(dex)","szDecimals":2,
         "maxLeverage":40,"context":{"markPx":"100"\(changeField)}}
        """.utf8))
    }

    private func emptySnapshot() throws -> ApiPerpsAccountSnapshot {
        try JSONDecoder().decode(ApiPerpsAccountSnapshot.self, from: Data("""
        {"positions":[],"totalEquity":"0","totalPnl":"0","timestamp":0,"unavailableDexs":[]}
        """.utf8))
    }

    private func client() -> PerpsClient {
        var client = PerpsClient()
        client.supported = { true }
        client.marketSnapshot = { .init(assets: [], assetsFetchedAt: 0) }
        client.positions = { _ in try emptySnapshot() }
        client.history = { _, _ in .init(fills: []) }
        return client
    }

    private func store(client: PerpsClient, directory: URL? = nil, operations: [ApiPerpsOperation] = []) -> PerpsStore {
        PerpsStore(client: client, cacheDirectory: directory, load: { operations }, save: { _ in },
            loadDismissedStatuses: { [] }, saveDismissedStatuses: { _ in })
    }

    private func homeData(account: String, showsOnboarding: Bool) -> PerpsHomeDisplayData {
        .init(positions: .init(accountID: account, totalValue: .fromDouble(0, .USD), profitLoss: .init("—"), positions: []),
            showsOnboarding: showsOnboarding)
    }

    private func descendants(_ view: UIView) -> [UIView] { view.subviews.flatMap { [$0] + descendants($0) } }

    /// The layers under `root` in `scene` that show at page time `time`: neither they nor a layer above them hidden or
    /// clear, by their story keyframes where they have them
    private func shownLayers(under root: CALayer, in scene: UIView, at time: TimeInterval) -> [CALayer] {
        layers(in: root, skipping: CALayer()).filter { layer in
            sequence(first: layer, next: \.superlayer).prefix { $0 !== scene.layer.superlayer }.allSatisfy { ancestor in
                !ancestor.isHidden && (storyNumber(of: ancestor, "opacity", at: time) ?? Double(ancestor.opacity)) > 0.01
            }
        }
    }

    private func layers(in layer: CALayer, skipping skipped: CALayer) -> [CALayer] {
        guard layer !== skipped else { return [] }
        return [layer] + (layer.sublayers ?? []).flatMap { layers(in: $0, skipping: skipped) }
    }

    /// The number a layer's story keyframes give `keyPath` at page time `time`; for a transform, its horizontal scale
    private func storyNumber(of layer: CALayer, _ keyPath: String, at time: TimeInterval) -> Double? {
        guard let segment = storySegment(of: layer, keyPath, at: time) else { return nil }
        let number = { (value: Any) -> Double? in
            (value as? NSNumber).map(\.doubleValue) ?? (value as? NSValue).map { Double($0.caTransform3DValue.m11) }
        }
        guard let start = number(segment.from), let end = number(segment.to) else { return nil }
        return start + (end - start) * segment.progress
    }

    /// Where a layer's story keyframes put it at page time `time`
    private func storyPoint(of layer: CALayer, at time: TimeInterval) -> CGPoint? {
        guard let segment = storySegment(of: layer, "position", at: time),
              let start = (segment.from as? NSValue)?.cgPointValue, let end = (segment.to as? NSValue)?.cgPointValue else { return nil }
        let progress = CGFloat(segment.progress)
        return CGPoint(x: start.x + (end.x - start.x) * progress, y: start.y + (end.y - start.y) * progress)
    }

    /// The keyframes around page time `time` and the eased progress between them, as Core Animation plays them
    private func storySegment(of layer: CALayer, _ keyPath: String, at time: TimeInterval) -> (from: Any, to: Any, progress: Double)? {
        let animation = (layer.animationKeys() ?? []).compactMap { layer.animation(forKey: $0) as? CAKeyframeAnimation }
            .last { $0.keyPath == keyPath }
        guard let animation, let values = animation.values, let keyTimes = animation.keyTimes?.map(\.doubleValue),
              values.count == keyTimes.count, let first = values.first else { return nil }
        let fraction = (time - animation.beginTime) / animation.duration
        guard let index = keyTimes.indices.dropLast().last(where: { keyTimes[$0] <= fraction }) else { return (first, first, 0) }
        let span = keyTimes[index + 1] - keyTimes[index]
        let linear = span > 0 ? min(1, (fraction - keyTimes[index]) / span) : 1
        guard let function = animation.timingFunctions?[index] else { return (values[index], values[index + 1], linear) }
        var control1: [Float] = [0, 0], control2: [Float] = [0, 0]
        function.getControlPoint(at: 1, values: &control1)
        function.getControlPoint(at: 2, values: &control2)
        func bezier(_ u: Double, _ a: Float, _ b: Float) -> Double {
            3 * (1 - u) * (1 - u) * u * Double(a) + 3 * (1 - u) * u * u * Double(b) + u * u * u
        }
        var low = 0.0, high = 1.0
        for _ in 0..<50 {
            let middle = (low + high) / 2
            if bezier(middle, control1[0], control2[0]) < linear { low = middle } else { high = middle }
        }
        return (values[index], values[index + 1], bezier((low + high) / 2, control1[1], control2[1]))
    }

    private func texts(in view: UIView) -> Set<String> {
        Set(descendants(view).compactMap { ($0 as? UILabel)?.text })
    }
}

/// A screen that tells when it has appeared
@MainActor private final class StoryTestRoot: UIViewController {
    private(set) var hasAppeared = false

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        hasAppeared = true
    }
}

@MainActor private final class StoryTestTouch: UITouch {
    private let point: CGPoint

    init(at point: CGPoint) {
        self.point = point
        super.init()
    }

    override func location(in view: UIView?) -> CGPoint { point }
}
