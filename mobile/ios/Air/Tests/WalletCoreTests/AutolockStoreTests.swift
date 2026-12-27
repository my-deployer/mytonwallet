import Foundation
import Testing
@testable import WalletCore

@Suite("Autolock")
struct AutolockStoreTests {
    private let backgroundedAt = Date(timeIntervalSince1970: 1_800_000_000)

    @Test
    func `the lock is due once the app stayed in the background for the autolock period`() {
        #expect(!AutolockStore.isAutolockDue(backgroundedAt: backgroundedAt, option: .thirtySeconds, now: backgroundedAt + 29))
        #expect(AutolockStore.isAutolockDue(backgroundedAt: backgroundedAt, option: .thirtySeconds, now: backgroundedAt + 30))
        #expect(!AutolockStore.isAutolockDue(backgroundedAt: backgroundedAt, option: .threeMinutes, now: backgroundedAt + 2 * 60))
        #expect(AutolockStore.isAutolockDue(backgroundedAt: backgroundedAt, option: .threeMinutes, now: backgroundedAt + 4 * 60))
        #expect(!AutolockStore.isAutolockDue(backgroundedAt: backgroundedAt, option: .tenMinutes, now: backgroundedAt + 9 * 60))
        #expect(AutolockStore.isAutolockDue(backgroundedAt: backgroundedAt, option: .tenMinutes, now: backgroundedAt + 10 * 60))
    }

    @Test
    func `the lock is never due while the app is active or when autolock is off`() {
        #expect(!AutolockStore.isAutolockDue(backgroundedAt: nil, option: .thirtySeconds, now: backgroundedAt + 60))
        #expect(!AutolockStore.isAutolockDue(backgroundedAt: backgroundedAt, option: .never, now: backgroundedAt + 24 * 60 * 60))
    }
}
