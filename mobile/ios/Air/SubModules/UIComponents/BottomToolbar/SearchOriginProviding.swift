import UIKit

/// The section of universal search a screen's content belongs to
public enum SearchOrigin: Sendable {
    case tokens
    case collectibles
    case apps
    case futures
    case settings
    case chats
}

/// A screen whose own section search prefers when results match a query equally
@MainActor
public protocol SearchOriginProviding: UIViewController {
    var searchOrigin: SearchOrigin? { get }
}
