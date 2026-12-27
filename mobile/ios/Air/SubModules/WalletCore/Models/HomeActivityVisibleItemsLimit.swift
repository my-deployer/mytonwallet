import Foundation
import UIKit
import WalletContext

public enum HomeActivityVisibleItemsLimit: Int, CaseIterable, Equatable, Sendable {
    case top1 = 1
    case top3 = 3
    case top5 = 5
    case top10 = 10
    case top30 = 30

    public static let defaultValue: Self = .top5
    /// The Futures screens list fewer of their actions than the wallet's home does until the user picks otherwise
    public static let futuresDefaultValue: Self = .top3

    public init(storedValue: Int) {
        self = Self(rawValue: storedValue) ?? .defaultValue
    }

    public var title: String {
        let title = switch self {
        case .top1: lang("Top 1")
        case .top3: lang("Top 3")
        case .top5: lang("Top 5")
        case .top10: lang("Top 10")
        case .top30: lang("Top 30")
        }
        return localizedIntegerDigits(in: title)
    }

    /// The menu of a list's Show All row that picks how many items the list shows, with the current choice checked
    @MainActor public static func menu(
        current: @escaping @Sendable () -> Self,
        select: @escaping @Sendable (Self) -> Void
    ) -> UIMenu {
        UIMenu(options: [.displayInline, .singleSelection], children: [
            UIDeferredMenuElement.uncached { completion in
                let currentLimit = current()
                completion(allCases.map { limit in
                    UIAction(title: limit.title, state: currentLimit == limit ? .on : .off) { _ in
                        select(limit)
                    }
                })
            }
        ])
    }
}
