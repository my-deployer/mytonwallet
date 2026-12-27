#if DEBUG
import UIKit

/// UI tests: the date the year recap takes for today, set by `mtw://e2e-year-recap-date` and kept until the app's data is cleared
public enum E2EYearRecapDate {
    static let userDefaultsKey = "debug_e2eYearRecapDate"

    static var value: Date? { UserDefaults.standard.object(forKey: userDefaultsKey) as? Date }

    @MainActor public static func set(_ date: Date) {
        UserDefaults.standard.set(date, forKey: userDefaultsKey)
        // `YearRecapStore` reads its year again on this notification
        NotificationCenter.default.post(name: UIApplication.significantTimeChangeNotification, object: nil)
    }
}
#endif
