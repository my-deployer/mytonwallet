import UIKit
import WalletContext

/// The onboarding stays one tap away without crowding the screen, as on Android and Classic: a pill at the bottom of
/// a market, a position and Futures Home
public final class PerpsOnboardingPill: StoriesPill {
    public init() {
        super.init(title: lang("How Futures Work"), accessibilityIdentifier: "futures_market_onboarding")
    }
}
