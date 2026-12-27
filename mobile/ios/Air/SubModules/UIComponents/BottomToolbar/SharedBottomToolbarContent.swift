import UIKit

public struct SharedBottomToolbarAction: Equatable, Identifiable, Sendable {
    public enum Style: Equatable, Sendable {
        case neutral
        case accent
        case positive
        case negative
    }

    public let id: String
    public var title: String
    public var accessibilityLabel: String
    public var accessibilityIdentifier: String?
    /// What VoiceOver reads after the label, such as why a disabled action is unavailable
    public var accessibilityHint: String?
    public var style: Style
    /// A template image before the title, in the title's color
    public var image: UIImage?
    /// A disabled action fades its tint, and a tap on it goes to the provider's `explainDisabledSharedBottomToolbarAction`
    public var isEnabled: Bool

    public init(
        id: String,
        title: String,
        accessibilityLabel: String? = nil,
        accessibilityIdentifier: String? = nil,
        accessibilityHint: String? = nil,
        style: Style = .accent,
        image: UIImage? = nil,
        isEnabled: Bool = true
    ) {
        self.id = id
        self.title = title
        self.accessibilityLabel = accessibilityLabel ?? title
        self.accessibilityIdentifier = accessibilityIdentifier
        self.accessibilityHint = accessibilityHint
        self.style = style
        self.image = image
        self.isEnabled = isEnabled
    }
}

/// A screen can donate actions to a navigation container's shared bottom toolbar.
///
/// The provider owns action behavior while the container owns presentation and
/// transitions. This keeps feature-specific routing out of the toolbar view.
@MainActor
public protocol SharedBottomToolbarContentProviding: AnyObject {
    var isSharedBottomToolbarEnabled: Bool { get }
    var sharedBottomToolbarActions: [SharedBottomToolbarAction] { get }
    /// Accessibility identifier of the toolbar's collapsed search field while this screen hosts it
    var sharedBottomToolbarSearchAccessibilityIdentifier: String? { get }
    /// Notify the host when actions or toolbar availability change.
    var onSharedBottomToolbarActionsChange: (() -> Void)? { get set }

    func setSharedBottomToolbarHosted(_ isHosted: Bool)
    func performSharedBottomToolbarAction(id: String)
    /// A tap on a disabled action, which the provider can explain over the action's button
    func explainDisabledSharedBottomToolbarAction(id: String, from sourceView: UIView)
}

extension SharedBottomToolbarContentProviding {
    public var isSharedBottomToolbarEnabled: Bool { true }
    public var sharedBottomToolbarSearchAccessibilityIdentifier: String? { nil }
    public func explainDisabledSharedBottomToolbarAction(id: String, from sourceView: UIView) {}
}
