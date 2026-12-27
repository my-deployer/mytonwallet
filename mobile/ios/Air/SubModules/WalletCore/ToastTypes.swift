import Foundation

public enum ToastIcon: Equatable {
    case animatedCopy
    /// The bundle's `<name>.tgs`, drawn in a square of `size` centred where the icon goes, playing once as the copy
    /// animation does and resting on its last frame
    case animation(name: String, size: CGFloat)
    case symbolImage(String)
    /// A check on a green circle, or a cross on a red one, as how an operation ended
    case outcome(isSuccess: Bool)
    /// An exclamation mark on a blue circle, as an operation that waits for the user, or whose outcome is unknown
    case needsAction
    case networkImage(URL)
    /// A token's round icon, as large as the picture of the toast after a confirmation, as what an operation that went
    /// through was about
    case token(URL)
}

/// A toast as Telegram's undo overlay: dark glass 12 pt from the screen's edges with 14 pt white text on up to two
/// lines. It fades in as it grows from 96% on a spring, and fades out as it shrinks back.
public struct ToastConfig {
    /// What the toast is about, for toasts that can read alike and open different things
    public var id: String?
    public var icon: ToastIcon?
    public var message: String
    /// A second line in regular weight under `message`, which then reads in bold, as the toast after a confirmation has
    /// them
    public var detail: String?
    public var duration: Double
    public var actionTitle: String?
    public var action: (() -> ())?
    /// A tap opens the details of what the toast tells, such as how an operation ended: a chevron ends it, and a light
    /// sweeps across it as it comes
    public var opensDetails: Bool
    /// Tells of something that went through, so a check ends it in place of the chevron
    public var isDone: Bool
    /// Runs once the toast has left the screen: it hid, by itself or on a tap, or another toast took its place
    public var onHide: (() -> ())?

    public init(id: String? = nil, icon: ToastIcon? = nil, message: String, detail: String? = nil, duration: Double? = nil,
                actionTitle: String? = nil,
                opensDetails: Bool = false, isDone: Bool = false, action: (() -> ())? = nil, onHide: (() -> ())? = nil) {
        self.id = id
        self.icon = icon
        self.message = message
        self.detail = detail
        self.duration = duration ?? 3.0
        self.actionTitle = actionTitle
        self.opensDetails = opensDetails
        self.isDone = isDone
        self.action = action
        self.onHide = onHide
    }
}
