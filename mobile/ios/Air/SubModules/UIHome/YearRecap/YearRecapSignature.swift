import SwiftUI
import UIComponents
import WalletContext

/// Next to the logo's side
private let NAME_SIZE: CGFloat = 0.6875
private let NAME_GAP: CGFloat = 0.28

/// The app's logo and its name in white
struct YearRecapSignature: View {
    let logo: CGImage
    let side: CGFloat

    var body: some View {
        HStack(spacing: side * NAME_GAP) {
            Image(decorative: logo, scale: 1)
                .resizable()
                .frame(width: side, height: side)
            Text(APP_NAME)
                .font(IS_GRAMWALLET ? .system(size: side * NAME_SIZE, weight: .semibold) : .calSans(size: side * NAME_SIZE))
                .foregroundStyle(.white)
        }
        .environment(\.layoutDirection, .leftToRight)
    }
}
