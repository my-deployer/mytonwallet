#if DEBUG
import Foundation
import Testing
import UIKit
@testable import UIHome

@MainActor
struct E2EYearRecapDateTests {
    @Test func liveStoreFollowsTheSetDate() throws {
        let store = YearRecapStore.shared
        defer {
            UserDefaults.standard.removeObject(forKey: E2EYearRecapDate.userDefaultsKey)
            NotificationCenter.default.post(name: UIApplication.significantTimeChangeNotification, object: nil)
        }

        E2EYearRecapDate.set(try Date("2031-12-26T12:00:00Z", strategy: .iso8601))
        #expect(store.year == 2031)

        E2EYearRecapDate.set(try Date("2031-07-01T12:00:00Z", strategy: .iso8601))
        #expect(store.year == nil)
    }
}
#endif
