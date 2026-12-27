import Photos
import UIKit
import WalletContext

public extension UIViewController {
    /// Saves the pictures that `load` returns to Photos, after asking for access. Tells the person why it could not, with
    /// `deniedText` where there is no access, and returns whether they are saved.
    func saveToPhotos(deniedText: String, load: () async throws -> [UIImage]) async -> Bool {
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard status == .authorized || status == .limited else {
            showAlert(
                title: lang("Permission Denied"),
                text: deniedText,
                button: lang("Settings"),
                buttonPressed: {
                    if let url = URL(string: UIApplication.openSettingsURLString) {
                        UIApplication.shared.open(url)
                    }
                },
                secondaryButton: lang("Cancel")
            )
            return false
        }

        do {
            let images = try await load()
            try await PHPhotoLibrary.shared().performChanges {
                for image in images { PHAssetChangeRequest.creationRequestForAsset(from: image) }
            }
            return true
        } catch {
            showAlert(
                title: lang("Error"),
                text: lang("Could not save the image. Please try again."),
                button: lang("OK")
            )
            return false
        }
    }
}
