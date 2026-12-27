import AVFoundation
import XCTest
@testable import WalletContext

final class AudioHelpersTests: XCTestCase {
    @MainActor
    func testMutedVideoOnlyChangesTheDefaultAudioSession() throws {
        let session = AVAudioSession.sharedInstance()
        let previousCategory = session.category
        let previousMode = session.mode
        let previousOptions = session.categoryOptions
        defer { try? session.setCategory(previousCategory, mode: previousMode, options: previousOptions) }

        try session.setCategory(.soloAmbient, mode: .default)
        let resume = AudioHelpers.suspendSounds()
        XCTAssertFalse(AudioHelpers.prepareForMutedVideo())
        XCTAssertEqual(session.category, .soloAmbient)
        resume()

        XCTAssertTrue(AudioHelpers.prepareForMutedVideo())
        XCTAssertEqual(session.category, .ambient)
        XCTAssertFalse(session.categoryOptions.contains(.duckOthers))
        XCTAssertFalse(session.categoryOptions.contains(.interruptSpokenAudioAndMixWithOthers))

        let cases: [(AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions, Bool)] = [
            (.ambient, .default, [], true),
            (.record, .default, [], false),
            (.playAndRecord, .voiceChat, [], false),
            (.playAndRecord, .default, .mixWithOthers, false),
            (.playback, .moviePlayback, [], false),
            (.playback, .default, .duckOthers, false),
            (.playback, .default, .interruptSpokenAudioAndMixWithOthers, false),
            (.playback, .moviePlayback, .mixWithOthers, true),
        ]
        for (category, mode, options, canPlay) in cases {
            try session.setCategory(category, mode: mode, options: options)
            let configuredOptions = session.categoryOptions
            XCTAssertEqual(AudioHelpers.prepareForMutedVideo(), canPlay, "\(category) \(mode) \(options)")
            XCTAssertEqual(session.category, category)
            XCTAssertEqual(session.mode, mode)
            XCTAssertEqual(session.categoryOptions, configuredOptions)
        }
    }

    @MainActor
    func testNestedSoundSuspensionsSuppressPlaybackUntilEveryOwnerReleases() {
        var playbackCount = 0
        let playback: (AudioHelpers.Sound) -> Void = { _ in playbackCount += 1 }

        AudioHelpers.play(sound: .incomingTransaction, using: playback)
        XCTAssertEqual(playbackCount, 1)

        let resumeFirst = AudioHelpers.suspendSounds()
        defer { resumeFirst() }
        AudioHelpers.play(sound: .incomingTransaction, using: playback)
        XCTAssertEqual(playbackCount, 1)

        let resumeSecond = AudioHelpers.suspendSounds()
        defer { resumeSecond() }
        AudioHelpers.play(sound: .incomingTransaction, using: playback)
        XCTAssertEqual(playbackCount, 1)

        resumeFirst()
        resumeFirst()
        AudioHelpers.play(sound: .incomingTransaction, using: playback)
        XCTAssertEqual(playbackCount, 1)

        resumeSecond()
        AudioHelpers.play(sound: .incomingTransaction, using: playback)
        XCTAssertEqual(playbackCount, 2)
    }
}
