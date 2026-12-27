import CoreMotion
import XCTest
@testable import UIAgent
import UIComponents
import WalletContext
@testable import WalletCore
import WalletResources

@MainActor
final class AgentSnowfallTests: XCTestCase {
    override static func setUp() {
        super.setUp()
        _ = WalletResourcesBundle.bundle.load()
    }

    override func setUpWithError() throws {
        try super.setUpWithError()
        try XCTSkipIf(
            UIAccessibility.isReduceMotionEnabled || ProcessInfo.processInfo.isLowPowerModeEnabled,
            "No snow falls with Reduce Motion or Low Power Mode on"
        )
        let wereAnimationsEnabled = AppStorageHelper.animations
        AppStorageHelper.animations = true
        addTeardownBlock { AppStorageHelper.animations = wereAnimationsEnabled }
    }

    func testPhrasesStartAndStopTheSnowInEveryLanguageInAnyCaseAndPunctuation() {
        let starts = [
            "let it snow", "Let It Snow!", "  LET IT SNOW ❄️\n", "Let it... snow", "Пусть идёт снег", "пусть идет снег!",
            "¡Qué nieve!", "Lass es schneien", "下雪吧", "ให้ หิมะ ตก", "لتتساقط الثلوج",
            // Capitals and keyboards without Turkish letters, vowel marks, and the Arabic kaf of a Persian phrase
            "KAR YAĞSIN", "kar yagsin", "لِتَتَساقَطِ الثُّلوج", "بگذار برف ببارد",
        ]
        for text in starts {
            XCTAssertEqual(AgentSnowPhrase(text), .start, text)
        }
        let stops = [
            "Stop the snow", "stop the snow ⛔️", "Останови снег.", "Stopp den Schnee", "停止下雪", "Zatrzymaj snieg",
            "KARI DURDUR", "kari durdur", "اوقف الثلج", "برف را متوقف كن",
        ]
        for text in stops {
            XCTAssertEqual(AgentSnowPhrase(text), .stop, text)
        }
        for text in ["", "snow", "let it snowball", "Who wrote Let It Snow?", "Stop", "снег"] {
            XCTAssertNil(AgentSnowPhrase(text), text)
        }
    }

    func testSnowBeginsOnceTheAgentStartsOnTheUsersRequestWhileTheThemeIsOn() throws {
        try setSeasonalTheme("newYear")
        let backend = AgentTestChat.Backend()
        let chat = AgentVC(model: AgentModel(backend: backend))
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()

        show([AgentMessage(role: .assistant, text: "Let it snow", isStreaming: false)], in: backend)
        XCTAssertNil(chat.snowfallView, "Only the user's own message asks for the snow")

        let question = AgentMessage(role: .user, text: "What's new?", isStreaming: false)
        let request = AgentMessage(role: .user, text: "Let it snow!", isStreaming: false)
        show([.message(question), .typingIndicator(AgentTypingIndicator()), .message(request)], in: backend)
        XCTAssertNil(chat.snowfallView, "The request waits behind the question the Agent is thinking over")

        show([request], in: backend)
        XCTAssertNil(chat.snowfallView, "The snow waits for the Agent to start on the request")

        show([.message(request), .typingIndicator(AgentTypingIndicator())], in: backend)
        XCTAssertNotNil(chat.snowfallView, "The snow begins as the Agent begins to think the request over")

        show([request, AgentMessage(role: .assistant, text: "A little winter magic!", isStreaming: false)], in: backend)
        XCTAssertNotNil(chat.snowfallView)

        try setSeasonalTheme("valentine")
        chat.walletCore(event: .configChanged)
        XCTAssertNil(chat.snowfallView)

        try setSeasonalTheme("newYear")
        chat.walletCore(event: .configChanged)
        XCTAssertNotNil(chat.snowfallView)

        show([AgentMessage(role: .user, text: "Help", isStreaming: false)], in: backend)
        XCTAssertNil(chat.snowfallView)
    }

    func testFailureAfterTheRequestBringsNoSnow() throws {
        try setSeasonalTheme("newYear")
        let backend = AgentTestChat.Backend()
        let chat = AgentVC(model: AgentModel(backend: backend))
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()

        show([
            AgentMessage(role: .user, text: "Let it snow", isStreaming: false),
            AgentMessage(role: .assistant, text: "Couldn't send the question", isStreaming: false, systemStyle: .failure),
        ], in: backend)
        XCTAssertNil(chat.snowfallView, "Only the Agent's own answer brings the snow")
    }

    func testStopPhraseTakesTheSnowAwayOnceTheAgentStartsOnIt() throws {
        try setSeasonalTheme("newYear")
        let backend = AgentTestChat.Backend()
        let chat = AgentVC(model: AgentModel(backend: backend))
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let timeline: [AgentTimelineItem] = [
            .message(AgentMessage(role: .user, text: "Let it snow", isStreaming: false)),
            .message(AgentMessage(role: .assistant, text: "A little winter magic!", isStreaming: false)),
        ]
        show(timeline, in: backend)
        XCTAssertNotNil(chat.snowfallView)

        let stop = AgentTimelineItem.message(AgentMessage(role: .user, text: "Останови снег", isStreaming: false))
        show(timeline + [stop], in: backend)
        XCTAssertNotNil(chat.snowfallView, "The snow waits for the Agent to start on the phrase")

        show(timeline + [stop, .typingIndicator(AgentTypingIndicator())], in: backend)
        XCTAssertNil(chat.snowfallView)

        let stopped = timeline + [stop, .message(AgentMessage(role: .assistant, text: "Done!", isStreaming: false))]
        show(stopped, in: backend)
        XCTAssertNil(chat.snowfallView)

        let request = AgentTimelineItem.message(AgentMessage(role: .user, text: "Пусть идёт снег", isStreaming: false))
        let requestTime = CACurrentMediaTime()
        show(stopped + [request, .typingIndicator(AgentTypingIndicator())], in: backend)
        window.layoutIfNeeded()
        XCTAssertNotNil(chat.snowfallView, "The snow comes back with the next request")
        for fall in try findFalls(in: chat) {
            XCTAssertGreaterThanOrEqual(fall.beginTime, requestTime, "The snow falls in again")
        }
    }

    func testRequestTheAgentWasStoppedOnBringsNoSnowWithTheNextQuestion() throws {
        try setSeasonalTheme("newYear")
        let backend = AgentTestChat.Backend()
        let chat = AgentVC(model: AgentModel(backend: backend))
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let request = AgentTimelineItem.message(AgentMessage(role: .user, text: "Let it snow", isStreaming: false))
        show([request, .typingIndicator(AgentTypingIndicator())], in: backend)
        XCTAssertNotNil(chat.snowfallView)

        // A stop before the Agent writes anything leaves only the request
        show([request], in: backend)
        XCTAssertNil(chat.snowfallView)

        let question = AgentTimelineItem.message(AgentMessage(role: .user, text: "What's the TON price?", isStreaming: false))
        show([request, question, .typingIndicator(AgentTypingIndicator())], in: backend)
        XCTAssertNil(chat.snowfallView, "The next question asks for no snow")
    }

    func testSnowOfALongChatGoesOnWhileItsRequestIsOlderThanTheLoadedMessages() async throws {
        try setSeasonalTheme("newYear")
        let threadId = "snow-long-chat"
        forgetSnow(threadId: threadId)
        let answer = "A little winter magic!"

        let isSnowing = try await isSnowFalling(threadId: threadId, messages: [(1, "Let it snow"), (2, answer)])
        XCTAssertTrue(isSnowing)
        // Many questions later, older messages than the latest are still to load
        let isStillSnowing = try await isSnowFalling(
            threadId: threadId, messages: [(50, "What's new?"), (51, "Nothing much.")], olderMessagesCursor: "older"
        )
        XCTAssertTrue(isStillSnowing, "The snow goes on while its request is beyond the loaded messages")
        // The request is gone from among the loaded messages, as when it is edited
        let isSnowingAfterEdit = try await isSnowFalling(
            threadId: threadId, messages: [(1, "What's new?"), (2, answer)], olderMessagesCursor: "older"
        )
        XCTAssertFalse(isSnowingAfterEdit)

        _ = try await isSnowFalling(threadId: threadId, messages: [(1, "Let it snow"), (2, answer)])
        // The chat holds no request once all its messages have loaded, as once it is cleared
        let isSnowingInAClearedChat = try await isSnowFalling(threadId: threadId, messages: [(60, "What's new?"), (61, "Nothing much.")])
        XCTAssertFalse(isSnowingInAClearedChat)
    }

    func testEditingARepeatedRequestKeepsTheSnowOfALongChat() async throws {
        try setSeasonalTheme("newYear")
        let threadId = "snow-long-chat-edited-request"
        forgetSnow(threadId: threadId)
        let request = [(1, "Let it snow"), (2, "A little winter magic!")]
        _ = try await isSnowFalling(threadId: threadId, messages: request)
        let latest = [(50, "What's new?"), (51, "Nothing much.")]
        let isSnowingAfterRepeat = try await isSnowFalling(
            threadId: threadId, messages: latest + [(52, "Let it snow"), (53, "Still snowing!")], olderMessagesCursor: "older"
        )
        XCTAssertTrue(isSnowingAfterRepeat)
        let isSnowingLater = try await isSnowFalling(
            threadId: threadId, messages: [(56, "Any news?"), (57, "Not yet.")], olderMessagesCursor: "older"
        )
        XCTAssertTrue(isSnowingLater, "The repeated request changes nothing")

        // The repeated request is edited into another question
        let edited = latest + [(52, "What's the TON price?"), (54, "$5")]
        let isSnowingAfterEdit = try await isSnowFalling(threadId: threadId, messages: edited, olderMessagesCursor: "older")
        XCTAssertTrue(isSnowingAfterEdit, "The first request still stands")
        let isSnowingWithAllMessages = try await isSnowFalling(threadId: threadId, messages: request + edited)
        XCTAssertTrue(isSnowingWithAllMessages)
    }

    func testEditingARepeatedRequestInAnOpenLongChatKeepsItsSnow() async throws {
        try setSeasonalTheme("newYear")
        let threadId = "snow-long-chat-request-edited-in-chat"
        forgetSnow(threadId: threadId)
        _ = try await isSnowFalling(threadId: threadId, messages: [(1, "Let it snow"), (2, "A little winter magic!")])
        let history = try makeHydration(
            threadId: threadId,
            messages: [(50, "What's new?"), (51, "Nothing much."), (52, "Let it snow"), (53, "Still snowing!")],
            nextCursor: "older"
        )
        let client = FakeAgentV2Client(hydrationResult: history, shouldCompleteRun: true)
        client.blocksRunStart = true
        let model = AgentV2Model(client: client, thread: history.thread)
        defer {
            model.stop()
            client.resumeRunStart()
        }
        await model.waitForInitialLoad()
        let chat = AgentVC(model: model)
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        XCTAssertNotNil(chat.snowfallView)
        let repeatedRequest = try XCTUnwrap(model.itemIDs.last { model.message(for: $0)?.text == "Let it snow" })

        model.send(text: "What's the TON price?", editingMessageID: repeatedRequest)
        try await waitUntil { client.startedCommands.count == 1 }
        XCTAssertNotNil(chat.snowfallView, "The first request still stands")
    }

    func testEditingTheStopOfALongChatBringsItsSnowBack() async throws {
        try setSeasonalTheme("newYear")
        let threadId = "snow-long-chat-edited-stop"
        forgetSnow(threadId: threadId)
        _ = try await isSnowFalling(threadId: threadId, messages: [(1, "Let it snow"), (2, "A little winter magic!")])
        let latest = [(50, "What's new?"), (51, "Nothing much.")]
        let isSnowingAfterStop = try await isSnowFalling(
            threadId: threadId, messages: latest + [(52, "Stop the snow"), (53, "Done!")], olderMessagesCursor: "older"
        )
        XCTAssertFalse(isSnowingAfterStop)
        let isSnowingLater = try await isSnowFalling(
            threadId: threadId, messages: [(56, "Any news?"), (57, "Not yet.")], olderMessagesCursor: "older"
        )
        XCTAssertFalse(isSnowingLater, "The stop still holds beyond the loaded messages")

        // The stop is edited into another question
        let isSnowingAfterEdit = try await isSnowFalling(
            threadId: threadId, messages: latest + [(52, "Any news?"), (54, "Not yet.")], olderMessagesCursor: "older"
        )
        XCTAssertTrue(isSnowingAfterEdit, "The request stands again")
    }

    func testRepeatedRequestTheAgentWasStoppedOnKeepsTheSnowOfALongChat() async throws {
        try setSeasonalTheme("newYear")
        let threadId = "snow-long-chat-stopped-request"
        forgetSnow(threadId: threadId)
        _ = try await isSnowFalling(threadId: threadId, messages: [(1, "Let it snow"), (2, "A little winter magic!")])
        let latest = [(50, "What's new?"), (51, "Nothing much.")]
        let history = try makeHydration(threadId: threadId, messages: latest, nextCursor: "older")
        let client = FakeAgentV2Client(hydrationResult: history, shouldCompleteRun: true)
        client.blocksRunStart = true
        let model = AgentV2Model(client: client, thread: history.thread)
        defer {
            model.stop()
            client.resumeRunStart()
        }
        await model.waitForInitialLoad()
        model.send(text: "Let it snow")
        try await waitUntil { client.startedCommands.count == 1 }
        let chat = AgentVC(model: model)
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        XCTAssertTrue(
            model.itemIDs.contains { if case .typingIndicator? = model.item(for: $0) { return true }; return false },
            "The Agent is at work on the request"
        )

        // A stop before the Agent writes anything
        model.stopAnswer()
        try await waitUntil { !model.hasActiveRun }
        XCTAssertNotNil(chat.snowfallView, "The earlier request still stands")

        let isSnowingOnOpening = try await isSnowFalling(
            threadId: threadId, messages: latest + [(52, "Let it snow")], olderMessagesCursor: "older"
        )
        XCTAssertTrue(isSnowingOnOpening)
    }

    func testRequestTheAgentWasStoppedOnAfterItWroteIsKeptForALongChat() async throws {
        try setSeasonalTheme("newYear")
        let threadId = "snow-long-chat-stopped-answer"
        forgetSnow(threadId: threadId)
        let answer = try await startAnsweringSnowRequestInLongChat(threadId: threadId)
        XCTAssertNotNil(answer.chat.snowfallView)

        // A stop once the Agent has written something on the request
        answer.model.stopAnswer()
        try await waitUntil { !answer.model.hasActiveRun }

        XCTAssertNotNil(answer.chat.snowfallView, "The request stands")
        XCTAssertEqual(
            AgentSnowRequests.shared.getChangeDates(threadId: threadId), [try answer.findRequestDate()],
            "The device keeps the date of the request the Agent wrote on"
        )
    }

    func testRequestTheAgentFinishedWritingIsKeptForALongChat() async throws {
        try setSeasonalTheme("newYear")
        let threadId = "snow-long-chat-finished-answer"
        forgetSnow(threadId: threadId)
        let answer = try await startAnsweringSnowRequestInLongChat(threadId: threadId)
        for delta in [", more and more", " snow!"] {
            try answer.deliver("textDelta", ["messageId": "snow-answer", "delta": delta])
        }
        try await waitUntil { answer.findAnswer()?.text == "More winter, more and more snow!" }
        XCTAssertEqual(AgentSnowRequests.shared.getChangeDates(threadId: threadId), [], "The date waits while the Agent writes")

        try answer.deliver("messageCompleted", ["messageId": "snow-answer", "finishReason": "complete"])
        try await waitUntil { answer.findAnswer()?.isStreaming == false }

        XCTAssertNotNil(answer.chat.snowfallView)
        XCTAssertEqual(
            AgentSnowRequests.shared.getChangeDates(threadId: threadId), [try answer.findRequestDate()],
            "The device keeps the date of the request the Agent wrote on"
        )
    }

    func testSignOutForgetsTheSnowOfLongChats() async throws {
        try setSeasonalTheme("newYear")
        let threadId = "snow-signed-out-chat"
        forgetSnow(threadId: threadId)
        _ = try await isSnowFalling(threadId: threadId, messages: [(1, "Let it snow"), (2, "A little winter magic!")])
        let laterMessages = [(50, "What's new?"), (51, "Nothing much.")]
        let isSnowing = try await isSnowFalling(threadId: threadId, messages: laterMessages, olderMessagesCursor: "older")
        XCTAssertTrue(isSnowing)

        AgentPreloader(client: FakeAgentV2Client()).walletCore(event: .accountsReset)

        let isSnowingAfterSignOut = try await isSnowFalling(threadId: threadId, messages: laterMessages, olderMessagesCursor: "older")
        XCTAssertFalse(isSnowingAfterSignOut, "The snow the chat asked for is forgotten")
        XCTAssertEqual(AgentSnowRequests(userDefaults: .standard).getChangeDates(threadId: threadId), [], "The device keeps no date of it")
    }

    func testDeletingAChatForgetsItsSnow() async throws {
        try setSeasonalTheme("newYear")
        let threadId = "snow-deleted-chat"
        forgetSnow(threadId: threadId)
        _ = try await isSnowFalling(threadId: threadId, messages: [(1, "Let it snow"), (2, "A little winter magic!")])
        XCTAssertEqual(
            AgentSnowRequests(userDefaults: .standard).getChangeDates(threadId: threadId), [try makeDate(second: 1)],
            "The device keeps the chat's request"
        )

        AgentPreloader(client: FakeAgentV2Client()).walletCore(event: .agentThreadDeleted(threadId: threadId))

        XCTAssertEqual(
            AgentSnowRequests(userDefaults: .standard).getChangeDates(threadId: threadId), [],
            "The device keeps no date of a deleted chat"
        )
    }

    func testSnowOfALongChatGoesOnThroughItsCachedMessages() async throws {
        try setSeasonalTheme("newYear")
        let threadId = "snow-cached-chat"
        forgetSnow(threadId: threadId)
        _ = try await isSnowFalling(threadId: threadId, messages: [(3, "Let it snow"), (4, "A little winter magic!")])
        let requestDates = [try makeDate(second: 3)]
        XCTAssertEqual(AgentSnowRequests.shared.getChangeDates(threadId: threadId), requestDates)
        let latest = [(50, "What's new?"), (51, "Nothing much.")]

        let fromLatestCopy = try await isSnowFalling(threadId: threadId, cachedMessages: latest, messages: latest)
        XCTAssertTrue(fromLatestCopy.isFallingOverCache, "The cached messages are only the latest ones")
        XCTAssertTrue(fromLatestCopy.isFallingOnceLoaded)
        XCTAssertEqual(AgentSnowRequests.shared.getChangeDates(threadId: threadId), requestDates)

        // A copy saved before the request
        let oldCopy = [(1, "What's new?"), (2, "Nothing much.")]
        let fromOldCopy = try await isSnowFalling(threadId: threadId, cachedMessages: oldCopy, messages: latest)
        XCTAssertFalse(fromOldCopy.isFallingOverCache)
        XCTAssertTrue(fromOldCopy.isFallingOnceLoaded, "The cached messages keep the saved date")
        XCTAssertEqual(AgentSnowRequests.shared.getChangeDates(threadId: threadId), requestDates)

        let outdatedCopy = [(40, "Any news?"), (41, "Not yet.")]
        let fromOutdatedCopy = try await isSnowFalling(threadId: threadId, cachedMessages: outdatedCopy, messages: latest)
        XCTAssertTrue(fromOutdatedCopy.isFallingOverCache)
        XCTAssertTrue(fromOutdatedCopy.keepsItsSnow, "The loaded messages take the place of the cached ones under the same snow")
    }

    func testStoppedSnowFallsOutAtTheBottom() throws {
        try setSeasonalTheme("newYear")
        let backend = AgentTestChat.Backend()
        let chat = AgentVC(model: AgentModel(backend: backend))
        let timeline: [AgentTimelineItem] = [
            .message(AgentMessage(role: .user, text: "Let it snow", isStreaming: false)),
            .message(AgentMessage(role: .assistant, text: "A little winter magic!", isStreaming: false)),
        ]
        show(timeline, in: backend)
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let snowfall = try XCTUnwrap(chat.snowfallView)
        CATransaction.flush()

        let stopTime = CACurrentMediaTime()
        let stop = AgentTimelineItem.message(AgentMessage(role: .user, text: "Stop the snow", isStreaming: false))
        show(timeline + [stop, .typingIndicator(AgentTypingIndicator())], in: backend)
        let stoppedTime = CACurrentMediaTime()

        XCTAssertNil(chat.snowfallView)
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.3))
        XCTAssertNotNil(snowfall.superview, "The snow stays on the screen while its flakes fall")
        for view in [snowfall, snowfall.headerView, snowfall.footerView] {
            XCTAssertEqual(view.alpha, 1, "The snow stays in full while its flakes fall")
            XCTAssertNil(view.layer.animation(forKey: "opacity"))
        }
        let flakes = try XCTUnwrap(snowfall.layer.sublayers)
        XCTAssertFalse(flakes.isEmpty, "The flakes in sight go on falling")
        let copies = findFlakes(in: snowfall.headerView.layer) + findFlakes(in: snowfall.footerView.layer)
        XCTAssertEqual(copies.count, 2 * flakes.count, "The flakes over the backdrops fall with them")
        for flake in flakes + copies {
            let fall = try XCTUnwrap(flake.animation(forKey: "fall") as? CABasicAnimation)
            XCTAssertLessThanOrEqual(fall.beginTime, stoppedTime, "Each flake goes on from where it is")
            XCTAssertGreaterThan(fall.beginTime + fall.duration, stopTime)
            XCTAssertGreaterThan(
                try XCTUnwrap(fall.toValue as? NSNumber).doubleValue,
                snowfall.bounds.height,
                "Each flake falls on out at the bottom"
            )
            XCTAssertEqual(fall.repeatCount, 0, "No flake comes in at the top again")
            XCTAssertEqual(fall.fillMode, .forwards, "Each stays out of sight")
        }
    }

    func testSnowStoppedBeforeAnyFlakeComesInLeavesAtOnce() throws {
        try setSeasonalTheme("newYear")
        let backend = AgentTestChat.Backend()
        let chat = AgentVC(model: AgentModel(backend: backend))
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let request = AgentTimelineItem.message(AgentMessage(role: .user, text: "Let it snow", isStreaming: false))
        show([request, .typingIndicator(AgentTypingIndicator())], in: backend)
        window.layoutIfNeeded()
        let snowfall = try XCTUnwrap(chat.snowfallView)
        CATransaction.flush()

        show([
            request,
            .message(AgentMessage(role: .assistant, text: "A little winter magic!", isStreaming: false)),
            .message(AgentMessage(role: .user, text: "Stop the snow", isStreaming: false)),
            .typingIndicator(AgentTypingIndicator()),
        ], in: backend)
        let stoppedTime = CACurrentMediaTime()

        let flakes = snowfall.layer.sublayers ?? []
        for flake in flakes {
            let fall = try XCTUnwrap(flake.animation(forKey: "fall") as? CABasicAnimation)
            XCTAssertLessThanOrEqual(fall.beginTime, stoppedTime, "No flake waiting above the top comes in")
        }
        // A flake that came in before the stop falls out, and the snow stays for it
        guard flakes.isEmpty else { return }
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.2))
        XCTAssertNil(snowfall.superview)
        XCTAssertNil(snowfall.headerView.superview)
        XCTAssertNil(snowfall.footerView.superview)
    }

    func testSnowThePhraseBringsBeginsAtTheTop() throws {
        try setSeasonalTheme("newYear")
        let request = AgentMessage(role: .user, text: "Let it snow", isStreaming: false)
        let answer = AgentMessage(role: .assistant, text: "A little winter magic!", isStreaming: false)
        // The Agent starts to think over the request it has just got, or answers it at once
        let updates: [[[AgentTimelineItem]]] = [
            [[.message(request), .typingIndicator(AgentTypingIndicator())]],
            [[.message(request)], [.message(request), .message(answer)]],
        ]
        for timelines in updates {
            let backend = AgentTestChat.Backend()
            let chat = AgentVC(model: AgentModel(backend: backend))
            let window = makeKeyWindow(showing: chat)
            defer { window.isHidden = true }
            window.layoutIfNeeded()

            let startTime = CACurrentMediaTime()
            for timeline in timelines {
                show(timeline, in: backend)
            }
            window.layoutIfNeeded()

            let falls = try findFalls(in: chat)
            XCTAssertFalse(falls.isEmpty)
            for fall in falls {
                XCTAssertGreaterThanOrEqual(fall.beginTime, startTime, "No flake is on the screen as the snow begins")
                // The first flakes come in over a few seconds, and each comes in within its first fall after them
                XCTAssertLessThanOrEqual(fall.beginTime - startTime, fall.duration + 5)
            }
        }
    }

    func testSnowComesInAtTheTopOfTheScreenOverTheHeader() throws {
        try setSeasonalTheme("newYear")
        let backend = AgentTestChat.Backend()
        let chat = AgentVC(model: AgentModel(backend: backend))
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let request = AgentMessage(role: .user, text: "Let it snow", isStreaming: false)
        show([request], in: backend)
        show([request, AgentMessage(role: .assistant, text: "A little winter magic!", isStreaming: false)], in: backend)
        window.layoutIfNeeded()

        let snowfall = try XCTUnwrap(chat.snowfallView)
        let headerBackground = try XCTUnwrap(chat.navigationBarBackground)
        XCTAssertEqual(snowfall.headerView.frame.minY, snowfall.frame.minY)
        XCTAssertEqual(snowfall.headerView.frame.maxY, headerBackground.frame.maxY)
        try assertFlakes(of: chat, showIn: snowfall.headerView, over: headerBackground)
    }

    func testSnowFallsToTheBottomOfTheScreenOverTheComposersBackdrop() throws {
        try setSeasonalTheme("newYear")
        let backend = AgentTestChat.Backend()
        let chat = AgentVC(model: AgentModel(backend: backend))
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let request = AgentMessage(role: .user, text: "Let it snow", isStreaming: false)
        show([request], in: backend)
        show([request, AgentMessage(role: .assistant, text: "A little winter magic!", isStreaming: false)], in: backend)
        window.layoutIfNeeded()

        let snowfall = try XCTUnwrap(chat.snowfallView)
        let backdrop = chat.bottomEdgeEffectView
        XCTAssertEqual(snowfall.footerView.frame, backdrop.frame)
        XCTAssertEqual(snowfall.footerView.frame.maxY, snowfall.frame.maxY)
        try assertFlakes(of: chat, showIn: snowfall.footerView, over: backdrop)
        let views = chat.view.subviews
        XCTAssertLessThan(
            try XCTUnwrap(views.firstIndex(of: snowfall.footerView)),
            try XCTUnwrap(views.firstIndex(of: chat.composerView)),
            "The snow falls under the composer"
        )
    }

    func testSnowOfAnOpenedChatIsFallingAlready() throws {
        try setSeasonalTheme("newYear")
        let backend = AgentTestChat.Backend()
        let chat = AgentVC(model: AgentModel(backend: backend))
        show([
            AgentMessage(role: .user, text: "Let it snow", isStreaming: false),
            AgentMessage(role: .assistant, text: "A little winter magic!", isStreaming: false),
        ], in: backend)

        let openingTime = CACurrentMediaTime()
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()

        let falls = try findFalls(in: chat)
        XCTAssertFalse(falls.isEmpty)
        for fall in falls {
            XCTAssertLessThanOrEqual(fall.beginTime, openingTime + 1, "Every flake is falling as the chat opens")
        }
        XCTAssertGreaterThan(Set(falls.map(\.timeOffset)).count, falls.count / 2, "The flakes are all over the screen")
    }

    func testSnowThatShowsOnAnOpenChatWithoutFallingInFadesIn() throws {
        try setSeasonalTheme("newYear")
        let backend = AgentTestChat.Backend()
        let chat = AgentVC(model: AgentModel(backend: backend))
        show([
            AgentMessage(role: .user, text: "Let it snow", isStreaming: false),
            AgentMessage(role: .assistant, text: "A little winter magic!", isStreaming: false),
        ], in: backend)
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        XCTAssertNil(try XCTUnwrap(chat.snowfallView).layer.animation(forKey: "opacity"), "The snow shows with the chat")

        try setSeasonalTheme(nil)
        chat.walletCore(event: .configChanged)
        try setSeasonalTheme("newYear")
        chat.walletCore(event: .configChanged)
        try assertFadesIn(try XCTUnwrap(chat.snowfallView))
    }

    func testFlakesKeepFallingAsTheScreenGetsWiderOrNarrower() async throws {
        try setSeasonalTheme("newYear")
        let backend = AgentTestChat.Backend()
        let chat = AgentVC(model: AgentModel(backend: backend))
        show([
            AgentMessage(role: .user, text: "Let it snow", isStreaming: false),
            AgentMessage(role: .assistant, text: "A little winter magic!", isStreaming: false),
        ], in: backend)
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let snowfall = try XCTUnwrap(chat.snowfallView)
        let flakes = try XCTUnwrap(snowfall.layer.sublayers)
        let falls = try findFalls(in: chat)

        let wideningTime = CACurrentMediaTime()
        window.frame.size.width += 100
        window.layoutIfNeeded()
        let widerFlakes = try XCTUnwrap(snowfall.layer.sublayers)
        XCTAssertGreaterThan(widerFlakes.count, flakes.count, "A wider screen has more flakes")
        XCTAssertEqual(Array(widerFlakes.prefix(flakes.count)), flakes, "The flakes stay")
        for (flake, fall) in zip(flakes, falls) {
            let keptFall = try XCTUnwrap(flake.animation(forKey: "fall") as? CABasicAnimation)
            XCTAssertEqual(keptFall.beginTime, fall.beginTime, "Each flake goes on falling where it is")
            XCTAssertEqual(keptFall.timeOffset, fall.timeOffset)
        }
        for flake in widerFlakes.dropFirst(flakes.count) {
            let fall = try XCTUnwrap(flake.animation(forKey: "fall") as? CABasicAnimation)
            XCTAssertGreaterThanOrEqual(fall.beginTime, wideningTime, "A new flake comes in at the top")
        }
        XCTAssertEqual(findFlakes(in: snowfall.footerView.layer).count, widerFlakes.count)

        window.frame.size.width -= 200
        window.layoutIfNeeded()
        let narrowerFlakes = try XCTUnwrap(snowfall.layer.sublayers).filter { $0.opacity > 0 }
        XCTAssertLessThan(narrowerFlakes.count, flakes.count, "A narrower screen has fewer flakes")
        XCTAssertEqual(narrowerFlakes, Array(widerFlakes.prefix(narrowerFlakes.count)), "The other flakes stay")
        try await waitUntil { snowfall.layer.sublayers?.count == narrowerFlakes.count }
        XCTAssertEqual(findFlakes(in: snowfall.footerView.layer).count, narrowerFlakes.count, "The dropped flakes fade away")
    }

    func testFlakesKeepFallingWhereTheyAreAsTheScreenGetsTallerOrShorter() throws {
        try setSeasonalTheme("newYear")
        let backend = AgentTestChat.Backend()
        let chat = AgentVC(model: AgentModel(backend: backend))
        show([
            AgentMessage(role: .user, text: "Let it snow", isStreaming: false),
            AgentMessage(role: .assistant, text: "A little winter magic!", isStreaming: false),
        ], in: backend)
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let snowfall = try XCTUnwrap(chat.snowfallView)
        lean(snowfall, to: 30)
        CATransaction.flush()
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.5))
        // The snow's clock stands still, so the flakes are where they were as the screen resizes
        let snowTime = snowfall.layer.convertTime(CACurrentMediaTime(), from: nil)
        snowfall.layer.speed = 0
        snowfall.layer.timeOffset = snowTime
        CATransaction.flush()

        for heightChange in [-400.0, 400] {
            // Without the flakes a shorter screen dropped, which fade away
            let flakes = try XCTUnwrap(snowfall.layer.sublayers).filter { $0.opacity > 0 }
            let falls = try flakes.map { try XCTUnwrap($0.animation(forKey: "fall") as? CABasicAnimation) }
            let places = try flakes.map { try XCTUnwrap($0.presentation()?.position) }

            window.frame.size.height += heightChange
            window.layoutIfNeeded()
            CATransaction.flush()
            let height = snowfall.bounds.height

            let keptFlakes = try XCTUnwrap(snowfall.layer.sublayers).filter { $0.opacity > 0 }
            XCTAssertEqual(keptFlakes.prefix(flakes.count), flakes.prefix(keptFlakes.count), "The flakes stay")
            for (index, flake) in keptFlakes.prefix(flakes.count).enumerated() {
                let fall = try XCTUnwrap(flake.animation(forKey: "fall") as? CABasicAnimation)
                let (top, bottom) = try measureEnds(of: flake)
                XCTAssertEqual(bottom, height - top, accuracy: 0.001, "Each flake falls on to the new bottom")
                XCTAssertEqual(try measureSpeed(of: fall), try measureSpeed(of: falls[index]), accuracy: 0.001, "As fast")
                let place = try XCTUnwrap(flake.presentation()?.position)
                XCTAssertEqual(place.x, places[index].x, accuracy: 0.01, "Each flake stays where it drifted")
                if places[index].y < height {
                    XCTAssertEqual(place.y, places[index].y, accuracy: 0.01, "Each flake stays where it is")
                } else if abs(place.y - places[index].y) > 0.01 {
                    XCTAssertLessThan(place.y, 0, "A flake below the new bottom comes in at the top again")
                    XCTAssertGreaterThan(fall.beginTime, snowTime)
                }
            }
        }
    }

    func testFlakesWaitingAboveTheTopComeInWhenTheyWouldAsTheScreenResizes() throws {
        try setSeasonalTheme("newYear")
        let backend = AgentTestChat.Backend()
        let chat = AgentVC(model: AgentModel(backend: backend))
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let request = AgentTimelineItem.message(AgentMessage(role: .user, text: "Let it snow", isStreaming: false))
        show([request, .typingIndicator(AgentTypingIndicator())], in: backend)
        window.layoutIfNeeded()
        let snowfall = try XCTUnwrap(chat.snowfallView)

        for heightChange in [-300.0, 500] {
            // Without the flakes a shorter screen dropped, which fade away
            let flakes = try XCTUnwrap(snowfall.layer.sublayers).filter { $0.opacity > 0 }
            let falls = try flakes.map { try XCTUnwrap($0.animation(forKey: "fall") as? CABasicAnimation) }
            window.frame.size.height += heightChange
            window.layoutIfNeeded()
            let now = snowfall.layer.convertTime(CACurrentMediaTime(), from: nil)
            let height = snowfall.bounds.height

            let keptFlakes = try XCTUnwrap(snowfall.layer.sublayers).filter { $0.opacity > 0 }
            XCTAssertEqual(keptFlakes.prefix(flakes.count), flakes.prefix(keptFlakes.count), "The flakes stay")
            var waitingCount = 0
            for (flake, firstFall) in zip(keptFlakes, falls) where firstFall.beginTime > now {
                waitingCount += 1
                let fall = try XCTUnwrap(flake.animation(forKey: "fall") as? CABasicAnimation)
                XCTAssertEqual(fall.beginTime, firstFall.beginTime, "Each flake comes in when it would")
                XCTAssertEqual(try measureSpeed(of: fall), try measureSpeed(of: firstFall), accuracy: 0.001)
                let (top, bottom) = try measureEnds(of: flake)
                XCTAssertEqual(bottom, height - top, accuracy: 0.001, "Each flake falls to the new bottom")
            }
            XCTAssertGreaterThan(waitingCount, 0, "Flakes wait above the top as the snow begins")
        }
    }

    func testStoppedSnowFallsOutAtTheNewBottomAsTheScreenResizes() async throws {
        let screen = UIViewController()
        let window = makeKeyWindow(showing: screen)
        defer { window.isHidden = true }
        let snowfall = AgentSnowfallView(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        screen.view.addSubview(snowfall)
        snowfall.layoutIfNeeded()
        CATransaction.flush()
        snowfall.stopAndRemove()
        let flakes = try XCTUnwrap(snowfall.layer.sublayers)
        XCTAssertFalse(flakes.isEmpty)
        let lastFalls = try flakes.map { try XCTUnwrap($0.animation(forKey: "fall") as? CABasicAnimation) }

        snowfall.frame.size.height = 1200
        snowfall.layoutIfNeeded()
        XCTAssertEqual(snowfall.layer.sublayers ?? [], flakes, "The flakes in sight go on falling")
        for (flake, lastFall) in zip(flakes, lastFalls) {
            let fall = try XCTUnwrap(flake.animation(forKey: "fall") as? CABasicAnimation)
            XCTAssertEqual(fall.repeatCount, 0, "No flake comes in at the top again")
            XCTAssertEqual(fall.beginTime, lastFall.beginTime, "Each flake goes on from where it is")
            XCTAssertEqual(try measureSpeed(of: fall), try measureSpeed(of: lastFall), accuracy: 0.001, "As fast")
            let (top, bottom) = try measureEnds(of: flake)
            XCTAssertEqual(bottom, 1200 - top, accuracy: 0.001, "Each falls out at the new bottom")
        }

        // So low a screen that its flakes fall out of it within moments
        snowfall.frame.size.height = 1
        snowfall.layoutIfNeeded()
        try await waitUntil { snowfall.superview == nil }
    }

    func testFlakesOfTheStoppedSnowThatHaveFallenOutStayOutAsTheScreenGetsTaller() throws {
        let screen = UIViewController()
        let window = makeKeyWindow(showing: screen)
        defer { window.isHidden = true }
        let snowfall = AgentSnowfallView(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        screen.view.addSubview(snowfall)
        snowfall.layoutIfNeeded()
        CATransaction.flush()
        snowfall.stopAndRemove()
        let flakes = try XCTUnwrap(snowfall.layer.sublayers)
        let ends = try flakes.map { flake in
            let lastFall = try XCTUnwrap(flake.animation(forKey: "fall") as? CABasicAnimation)
            return lastFall.beginTime + lastFall.duration
        }
        // The snow's clock stands still once about half of the flakes have fallen out
        let snowTime = ends.sorted()[ends.count / 2]
        snowfall.layer.speed = 0
        snowfall.layer.timeOffset = snowTime
        CATransaction.flush()
        XCTAssertTrue(ends.contains { $0 < snowTime })
        XCTAssertTrue(ends.contains { $0 > snowTime })

        snowfall.frame.size.height = 1200
        snowfall.layoutIfNeeded()
        CATransaction.flush()
        for (flake, end) in zip(flakes, ends) {
            let isInSight = try flake.superlayer != nil && XCTUnwrap(flake.presentation()).frame.minY < 1200
            XCTAssertEqual(isInSight, end > snowTime, "Only the flakes still falling are in sight")
        }
    }

    func testSuggestionShowsOnlyWithTheNewYearTheme() throws {
        for (theme, isShown) in [(nil, false), ("valentine", false), ("newYear", true)] {
            try setSeasonalTheme(theme)
            let starterHints = AgentSupportRequest.makeStarterHints(makeServerHints(), isSupportVisible: true)
            XCTAssertEqual(starterHints.contains(.snowRequest), isShown, theme ?? "no theme")
            XCTAssertEqual(starterHints.count, 5)
            XCTAssertEqual(starterHints.last?.isSupportRequest, true)
        }
    }

    func testNoSnowFallsOrIsOfferedWhileTheAppsAnimationsAreOff() async throws {
        try setSeasonalTheme("newYear")
        try useSettingsDatabase()
        AppStorageHelper.animations = false
        XCTAssertFalse(AgentSupportRequest.makeStarterHints(makeServerHints(), isSupportVisible: false).contains(.snowRequest))
        let backend = AgentTestChat.Backend()
        let chat = AgentVC(model: AgentModel(backend: backend))
        show([
            AgentMessage(role: .user, text: "Let it snow", isStreaming: false),
            AgentMessage(role: .assistant, text: "A little winter magic!", isStreaming: false),
        ], in: backend)
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let snowfall = try XCTUnwrap(chat.snowfallView)
        XCTAssertTrue(snowfall.isHidden)
        XCTAssertEqual(snowfall.layer.sublayers ?? [], [])

        AppStorageHelper.animations = true
        try await waitUntil { !snowfall.isHidden }
        XCTAssertFalse(try XCTUnwrap(snowfall.layer.sublayers).isEmpty)
        try assertFadesIn(snowfall)
    }

    func testNoSnowFallsOrIsOfferedWhileSeasonalThemesAreOff() throws {
        try setSeasonalTheme("newYear")
        try useSettingsDatabase()
        let wasSeasonalThemingDisabled = AppStorageHelper.isSeasonalThemingDisabled
        AppStorageHelper.isSeasonalThemingDisabled = true
        addTeardownBlock { AppStorageHelper.isSeasonalThemingDisabled = wasSeasonalThemingDisabled }
        XCTAssertFalse(AgentSupportRequest.makeStarterHints(makeServerHints(), isSupportVisible: false).contains(.snowRequest))
        let backend = AgentTestChat.Backend()
        let chat = AgentVC(model: AgentModel(backend: backend))
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        show([
            AgentMessage(role: .user, text: "Let it snow", isStreaming: false),
            AgentMessage(role: .assistant, text: "A little winter magic!", isStreaming: false),
        ], in: backend)
        XCTAssertNil(chat.snowfallView)
    }

    func testEmptyChatOffersThePhraseInPlaceOfOneHintAndAsksItAsATypedQuestion() async throws {
        try setSeasonalTheme("newYear")
        let (model, client) = try await openEmptyChat(threadId: "snow-hint")
        let chat = AgentVC(model: model)
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()

        try await waitUntil { model.visibleHints.contains(where: \.isSnowRequest) }
        XCTAssertEqual(model.visibleHints.map(\.id), Array(serverHintIds.prefix(4)) + [AgentHint.snowRequest.id])
        let hintsSection = findDescendants(of: chat.view).compactMap { $0 as? AgentHintsSectionView }.first
        let button = try XCTUnwrap(hintsSection?.getButton(for: .snowRequest))
        button.sendActions(for: .touchUpInside)
        try await waitUntil { client.startedCommands.count == 1 }
        guard case .append(let text, _) = try XCTUnwrap(client.startedCommands.first).input else {
            return XCTFail("The suggestion asks a question")
        }
        XCTAssertEqual(AgentSnowPhrase(text), .start)
        XCTAssertTrue(text.hasSuffix(" ❄️"), text)
        XCTAssertEqual(client.startedCommands.map(\.entryPoint), [.agentTab])
    }

    func testEmptyChatTakesThePhraseAwayAndBackAsTheAppsAnimationsTurnOffAndOn() async throws {
        try setSeasonalTheme("newYear")
        try useSettingsDatabase()
        let (model, _) = try await openEmptyChat(threadId: "snow-hint-animations")
        let chat = AgentVC(model: model)
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let hintsSection = try XCTUnwrap(findDescendants(of: chat.view).compactMap { $0 as? AgentHintsSectionView }.first)
        let hintsWithThePhrase = Array(serverHintIds.prefix(4)) + [AgentHint.snowRequest.id]
        try await waitUntil {
            model.visibleHints.map(\.id) == hintsWithThePhrase && hintsSection.getButton(for: .snowRequest) != nil
        }

        AppStorageHelper.animations = false
        try await waitUntil {
            model.visibleHints.map(\.id) == serverHintIds && hintsSection.getButton(for: .snowRequest) == nil
        }

        AppStorageHelper.animations = true
        try await waitUntil {
            model.visibleHints.map(\.id) == hintsWithThePhrase && hintsSection.getButton(for: .snowRequest) != nil
        }
    }

    func testSuggestionOffersThePhraseInTheAppsLanguage() {
        XCTAssertEqual(withMessageLanguage("en") { AgentHint.snowRequest.prompt }, "Let it snow ❄️")
        XCTAssertEqual(withMessageLanguage("ru") { AgentHint.snowRequest.title }, "Пусть идёт снег ❄️")
        let english = withMessageLanguage("en") { (AgentSnowPhrase.start.text, AgentSnowPhrase.stop.text) }
        for language in Language.supportedLanguages {
            withMessageLanguage(language.langCode) {
                XCTAssertEqual(AgentSnowPhrase(AgentHint.snowRequest.prompt), .start, language.langCode)
                XCTAssertEqual(AgentSnowPhrase(AgentSnowPhrase.stop.text), .stop, language.langCode)
                if language.langCode != "en" {
                    XCTAssertNotEqual(AgentSnowPhrase.start.text, english.0, "Translated into \(language.langCode)")
                    XCTAssertNotEqual(AgentSnowPhrase.stop.text, english.1, "Translated into \(language.langCode)")
                }
            }
        }
    }

    func testSnowDriftsTowardTheSideThePhoneLeansTo() throws {
        // Upright, then leaning 2°, 15° and 30° with its right side down, 30° to the left and lying on its right side
        XCTAssertEqual(try measureSlant(leaningTo: 0), 0)
        XCTAssertEqual(try measureSlant(leaningTo: 2), 0, "A hand never holds the phone quite level")
        // The snow slants 26° for a lean of 15°, 46° for 30°, and 54° at most
        XCTAssertEqual(try measureSlant(leaningTo: 15), tan(26 * .pi / 180), accuracy: 0.02)
        XCTAssertEqual(try measureSlant(leaningTo: 30), tan(46 * .pi / 180), accuracy: 0.02)
        XCTAssertEqual(try measureSlant(leaningTo: -30), -tan(46 * .pi / 180), accuracy: 0.02)
        XCTAssertEqual(try measureSlant(leaningTo: 90), tan(54 * .pi / 180), accuracy: 0.03)
        // As much with the phone tilted back to read it in the hand, and none with it lying flat
        XCTAssertEqual(try measureSlant(leaningTo: 30, tiltedBack: 50), tan(46 * .pi / 180), accuracy: 0.02)
        XCTAssertEqual(try measureSlant(leaningTo: 30, tiltedBack: 90), 0)
    }

    /// How far the flakes go sideways for each point they fall, rightward when positive, once the phone has been held
    /// for a while at `degrees` clockwise from upright, its screen tilted back from upright by `tiltedBack` degrees
    private func measureSlant(leaningTo degrees: Double, tiltedBack: Double = 0) throws -> Double {
        let snowfall = AgentSnowfallView(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
        snowfall.layoutIfNeeded()
        lean(snowfall, to: degrees, tiltedBack: tiltedBack)

        let slants = try XCTUnwrap(snowfall.layer.sublayers).map { flake in
            let fall = try XCTUnwrap(flake.animation(forKey: "fall") as? CABasicAnimation)
            guard let wind = flake.animation(forKey: "wind") as? CABasicAnimation else { return 0.0 }
            return try measureSpeed(of: wind) / measureSpeed(of: fall)
        }
        let slant = try XCTUnwrap(slants.first)
        for other in slants { XCTAssertEqual(other, slant, accuracy: 0.001) }
        return slant
    }

    /// Holds the phone at `degrees` clockwise from upright, its screen tilted back from upright by `tiltedBack` degrees,
    /// until the snow drifts as fast as it does for that lean
    private func lean(_ snowfall: AgentSnowfallView, to degrees: Double, tiltedBack: Double = 0) {
        let lean = degrees * .pi / 180
        let tilt = tiltedBack * .pi / 180
        let gravity = CMAcceleration(x: sin(lean) * cos(tilt), y: -cos(lean) * cos(tilt), z: -sin(tilt))
        for _ in 0..<150 { snowfall.follow(gravity, in: .portrait) }
        // The snow takes a new speed only so often
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.1))
        snowfall.follow(gravity, in: .portrait)
    }

    /// Checks that each flake of the chat's snow shows in `overlay` too, which `backdrop` doesn't veil, where it is
    /// and falling with it
    private func assertFlakes(of chat: AgentVC, showIn overlay: UIView, over backdrop: UIView) throws {
        let views = chat.view.subviews
        XCTAssertGreaterThan(
            try XCTUnwrap(views.firstIndex(of: overlay)),
            try XCTUnwrap(views.firstIndex(of: backdrop)),
            "The backdrop doesn't veil it"
        )
        let snowfall = try XCTUnwrap(chat.snowfallView)
        let flakes = try XCTUnwrap(snowfall.layer.sublayers)
        let copies = findFlakes(in: overlay.layer)
        XCTAssertEqual(copies.count, flakes.count)
        let screen = chat.view.layer
        for (copy, flake) in zip(copies, flakes) {
            let place = copy.convert(CGPoint(x: copy.bounds.midX, y: copy.bounds.midY), to: screen)
            let flakePlace = flake.convert(CGPoint(x: flake.bounds.midX, y: flake.bounds.midY), to: screen)
            XCTAssertEqual(place.x, flakePlace.x, accuracy: 0.001, "Each flake shows over the backdrop where it is")
            XCTAssertEqual(place.y, flakePlace.y, accuracy: 0.001)
            let fall = try XCTUnwrap(flake.animation(forKey: "fall") as? CABasicAnimation)
            let copyFall = try XCTUnwrap(copy.animation(forKey: "fall") as? CABasicAnimation)
            XCTAssertEqual(copyFall.beginTime, fall.beginTime, "Each flake over the backdrop falls with its own")
            XCTAssertEqual(copyFall.duration, fall.duration)
            XCTAssertEqual(copyFall.fromValue as? NSNumber, fall.fromValue as? NSNumber)
            XCTAssertEqual(copyFall.toValue as? NSNumber, fall.toValue as? NSNumber)
        }
    }

    private func findFlakes(in layer: CALayer) -> [CALayer] {
        (layer.sublayers ?? []).flatMap { $0.animation(forKey: "fall") != nil ? [$0] : findFlakes(in: $0) }
    }

    private func findFalls(in chat: AgentVC) throws -> [CABasicAnimation] {
        let snowfall = try XCTUnwrap(chat.snowfallView)
        return try XCTUnwrap(snowfall.layer.sublayers).map { flake in
            try XCTUnwrap(flake.animation(forKey: "fall") as? CABasicAnimation)
        }
    }

    /// Where the flake's fall begins above the top of the screen and ends below its bottom
    private func measureEnds(of flake: CALayer) throws -> (top: Double, bottom: Double) {
        let fall = try XCTUnwrap(flake.animation(forKey: "fall") as? CABasicAnimation)
        let base = fall.isAdditive ? Double(flake.position.y) : 0
        let from = try XCTUnwrap(fall.fromValue as? NSNumber).doubleValue
        let to = try XCTUnwrap(fall.toValue as? NSNumber).doubleValue
        return (base + from, base + to)
    }

    private func measureSpeed(of animation: CABasicAnimation) throws -> Double {
        let from = try XCTUnwrap(animation.fromValue as? NSNumber).doubleValue
        let to = try XCTUnwrap(animation.toValue as? NSNumber).doubleValue
        return (to - from) / animation.duration
    }

    private func assertFadesIn(_ snowfall: AgentSnowfallView) throws {
        for view in [snowfall, snowfall.headerView, snowfall.footerView] {
            XCTAssertEqual(view.alpha, 1)
            let fade = try XCTUnwrap(view.layer.animation(forKey: "opacity") as? CABasicAnimation, "The snow fades in")
            XCTAssertEqual((fade.fromValue as? NSNumber)?.doubleValue, 0)
        }
    }

    private let serverHintIds = ["learn.swap", "action.send", "wallet.assets", "market.today", "agent.capabilities"]

    /// The empty chat `threadId`, loaded, whose server suggests `serverHintIds`
    private func openEmptyChat(threadId: String) async throws -> (AgentV2Model, FakeAgentV2Client) {
        let history = try makeHydration(threadId: threadId, messages: [])
        let client = FakeAgentV2Client(hydrationResult: history, shouldCompleteRun: true)
        let groups = ["learn", "action", "wallet", "market", "learn"]
        client.hintsResult = try JSONDecoder().decode(ApiAgentV2StarterHints.self, from: JSONSerialization.data(withJSONObject: [
            "catalogVersion": "agent-starter-hints-v2",
            "items": zip(serverHintIds, groups).map { ["id": $0, "group": $1] },
        ]))
        let model = AgentV2Model(client: client, thread: history.thread)
        addTeardownBlock { @MainActor in model.stop() }
        await model.waitForInitialLoad()
        return (model, client)
    }

    private func makeServerHints() -> [AgentHint] {
        (0..<5).map { AgentHint(id: "hint:\($0)", title: "Hint", subtitle: "", prompt: "Hint") }
    }

    @MainActor
    private struct SnowAnswer {
        let chat: AgentVC
        let model: AgentV2Model
        let threadId: String

        /// Sends the update `kind` of the answer's run with `fields`, as the server does. The chat gets it on a later
        /// turn of the main queue.
        func deliver(_ kind: String, _ fields: [String: Any]) throws {
            let update = fields.merging([
                "kind": kind, "clientRunId": "snow-run", "runId": "snow-server-run", "threadId": threadId,
            ]) { $1 }
            WalletCoreData.notify(event: .agentV2(try JSONDecoder().decode(
                ApiAgentV2ClientUpdate.self, from: JSONSerialization.data(withJSONObject: update)
            )))
        }

        /// The Agent's latest message, which is its answer once the answer has begun
        func findAnswer() -> AgentMessage? {
            model.itemIDs.compactMap(model.message(for:)).last { $0.role == .assistant }
        }

        /// When the user sent the "Let it snow" the Agent answers
        func findRequestDate() throws -> Date {
            let request = try XCTUnwrap(model.itemIDs.compactMap(model.message(for:)).last { $0.role == .user })
            XCTAssertEqual(request.text, "Let it snow")
            return request.timestamp
        }
    }

    /// The chat `threadId` until the test ends, open on its latest messages with older ones to load, in which the
    /// Agent has begun writing its answer "snow-answer" to the user's "Let it snow"
    private func startAnsweringSnowRequestInLongChat(threadId: String) async throws -> SnowAnswer {
        let history = try makeHydration(
            threadId: threadId, messages: [(50, "What's new?"), (51, "Nothing much.")], nextCursor: "older"
        )
        let client = FakeAgentV2Client(defaultThreadId: threadId, hydrationResult: history, shouldCompleteRun: true)
        client.clientRunIds = ["snow-run"]
        client.runResultRunId = "snow-server-run"
        client.blocksRunStart = true
        let model = AgentV2Model(client: client, thread: history.thread)
        addTeardownBlock { @MainActor in
            model.stop()
            client.resumeRunStart()
        }
        await model.waitForInitialLoad()
        let chat = AgentVC(model: model)
        let window = makeKeyWindow(showing: chat)
        addTeardownBlock { @MainActor in window.isHidden = true }
        window.layoutIfNeeded()
        let answer = SnowAnswer(chat: chat, model: model, threadId: threadId)

        model.send(text: "Let it snow")
        try await waitUntil { client.startedCommands.count == 1 }
        try answer.deliver("runStarted", ["threadRevision": 3])
        try answer.deliver("messageStarted", ["messageId": "snow-answer", "contentKind": "markdown"])
        try answer.deliver("textDelta", ["messageId": "snow-answer", "delta": "More winter"])
        try await waitUntil { answer.findAnswer()?.text == "More winter" }
        return answer
    }

    /// Clears what the device keeps of the snow of the chat `threadId`, now and once the test ends
    private func forgetSnow(threadId: String) {
        AgentSnowRequests.shared.setChangeDates([], threadId: threadId)
        addTeardownBlock { @MainActor in AgentSnowRequests.shared.setChangeDates([], threadId: threadId) }
    }

    /// Whether the snow falls in the chat `threadId` that opens with `messages`, the user's and the Agent's in turn,
    /// sent at their seconds past a minute, and older messages to load while `olderMessagesCursor` is set
    private func isSnowFalling(
        threadId: String,
        messages: [(second: Int, text: String)],
        olderMessagesCursor: String? = nil
    ) async throws -> Bool {
        let history = try makeHydration(threadId: threadId, messages: messages, nextCursor: olderMessagesCursor)
        let model = AgentV2Model(client: FakeAgentV2Client(hydrationResult: history), thread: history.thread)
        defer { model.stop() }
        await model.waitForInitialLoad()
        let chat = AgentVC(model: model)
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        return chat.snowfallView != nil
    }

    private struct SnowOverCache {
        let isFallingOverCache: Bool
        let isFallingOnceLoaded: Bool
        let keepsItsSnow: Bool
    }

    /// Whether the snow falls in the chat `threadId` as it opens with `cachedMessages`, and once its `messages` load with
    /// older ones to load after them
    private func isSnowFalling(
        threadId: String,
        cachedMessages: [(second: Int, text: String)],
        messages: [(second: Int, text: String)]
    ) async throws -> SnowOverCache {
        forgetChatReadState(threadId: threadId)
        let cached = try makeHydration(threadId: threadId, messages: cachedMessages)
        let client = FakeAgentV2Client(
            hydrationResult: try makeHydration(threadId: threadId, messages: messages, nextCursor: "older"),
            blockedHydrationAttempt: 1
        )
        let model = AgentV2Model(
            client: client,
            thread: cached.thread,
            cachedHistory: AgentCachedHistory(thread: cached.thread, messages: cached.messages)
        )
        defer { model.stop() }
        let chat = AgentVC(model: model)
        let window = makeKeyWindow(showing: chat)
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        XCTAssertTrue(model.isShowingCachedMessages)
        let snowOverCache = chat.snowfallView

        try await waitUntil { client.hydrationRequestCount == 1 }
        client.resumeBlockedHydration()
        try await waitUntil { !model.isShowingCachedMessages && model.olderMessagesCursor != nil }
        return SnowOverCache(
            isFallingOverCache: snowOverCache != nil,
            isFallingOnceLoaded: chat.snowfallView != nil,
            keepsItsSnow: snowOverCache != nil && chat.snowfallView === snowOverCache
        )
    }

    private func makeHydration(
        threadId: String,
        messages: [(second: Int, text: String)],
        nextCursor: String? = nil
    ) throws -> ApiAgentV2ThreadHydration {
        var hydration: [String: Any] = [
            "thread": [
                "id": threadId,
                "revision": 2,
                "createdAt": "2026-12-01T00:00:00.000Z",
                "updatedAt": "2026-12-01T00:01:00.000Z",
                "lastActivityAt": "2026-12-01T00:01:00.000Z",
                "messageCount": messages.count,
            ],
            "messages": messages.enumerated().map { index, message in
                [
                    "id": "\(threadId)-\(message.second)",
                    "threadId": threadId,
                    "role": index.isMultiple(of: 2) ? "user" : "assistant",
                    "status": "complete",
                    "content": ["kind": "markdown", "text": message.text],
                    "createdAt": String(format: "2026-12-01T00:00:%02d.000Z", message.second),
                ] as [String: Any]
            },
        ]
        hydration["nextCursor"] = nextCursor
        return try JSONDecoder().decode(ApiAgentV2ThreadHydration.self, from: JSONSerialization.data(withJSONObject: hydration))
    }

    /// The date of a message of `makeHydration(threadId:messages:nextCursor:)` sent at `second` past the minute
    private func makeDate(second: Int) throws -> Date {
        try XCTUnwrap(ISO8601DateFormatter().date(from: String(format: "2026-12-01T00:00:%02dZ", second)))
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        for _ in 0..<300 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("The condition was not met in time")
    }

    private func show(_ messages: [AgentMessage], in backend: AgentTestChat.Backend) {
        show(messages.map(AgentTimelineItem.message), in: backend)
    }

    private func show(_ timeline: [AgentTimelineItem], in backend: AgentTestChat.Backend) {
        backend.context?.replaceTimeline(with: timeline, animated: false)
    }
}
