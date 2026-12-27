import UIKit

public enum ContextMenuOverlay {
    /// Whether a menu shown as an overlay stands in `window`, from its opening until it is gone. Such a menu is a view of the window
    /// and no presented screen, so the screens under it cannot tell that it is there.
    @MainActor
    public static func isShown(in window: UIWindow) -> Bool {
        window.subviews.contains { $0 is ContextMenuOverlayView }
    }
}
