
import SwiftUI
import UIKit
import UIComponents
import WalletContext
import Kingfisher

struct SendDappWarningView: View {
    /// A dangerous request, most likely a scam, gets a red warning headed by what the SDK tells makes it dangerous.
    /// Any other gets the orange warning of an unclear payload.
    var isDangerous = false
    /// The heading the SDK gave the danger, a localization key
    var dangerTitle: String?

    var body: some View {
        if isDangerous {
            WarningView(text: dangerText, kind: .error)
                .textStyle(.footnoteEmphasized, scaling: .dynamic)
        } else {
            WarningView(text: lang("$hardware_payload_warning"), kind: .warning)
                .textStyle(.footnoteEmphasized, scaling: .dynamic)
        }
    }

    private var dangerText: String {
        let scamWarning = lang("$dangerous_transaction_warning")
        guard let dangerTitle else { return "**\(scamWarning)**" }
        return "**\(lang(dangerTitle))** \(scamWarning)"
    }
}
