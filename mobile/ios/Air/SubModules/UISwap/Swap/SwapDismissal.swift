/// A swipe can dismiss the sheet before a remembered session reports whether the swap may have gone out
@MainActor
final class SwapDismissal {
    private var isSent: Bool? = false
    private var pendingDismissal: ((Bool) -> Void)?

    func beginConfirmation() {
        isSent = nil
    }

    func report(to onDismiss: @escaping (Bool) -> Void) {
        if let isSent {
            onDismiss(isSent)
        } else {
            pendingDismissal = onDismiss
        }
    }

    func resolve(isSent: Bool) {
        self.isSent = isSent
        let onDismiss = pendingDismissal
        pendingDismissal = nil
        onDismiss?(isSent)
    }
}
