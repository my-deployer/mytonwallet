import ContextMenuKit
import Dependencies
import UIKit
import XCTest
@testable import UIAssets
import WalletCore

@MainActor
final class WalletAssetsTabMenuBackdropTests: XCTestCase {
    func testAssetsTabMenuCoversTheContentBehindTheTabWithItsBackdrop() throws {
        let account = MAccount.sampleMnemonic
        try withDependencies {
            $0.accountStore = .makePreview(accounts: [account], selectedAccountId: account.id)
        } operation: {
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
            window.rootViewController = UIViewController()
            window.makeKeyAndVisible()
            defer { window.isHidden = true }
            let tab = UIView(frame: CGRect(x: 141, y: 62, width: 120, height: 36))
            window.rootViewController?.view.addSubview(tab)
            let providers = WalletAssetsTabContextMenuProviders(
                accountSource: .accountId(account.id),
                nftsVCManager: NftsVCManager(tabsViewModel: WalletAssetsViewModel(accountSource: .accountId(account.id))),
                sourceViewProvider: { tab },
                onReorder: {}
            )
            let provider = try XCTUnwrap(providers.provider(for: .tokens))
            let interaction = ContextMenuInteraction(triggers: [.tap], sourcePortal: provider.sourcePortal) { _ in
                provider.makeConfiguration()
            }
            interaction.attach(to: tab)
            defer { interaction.dismiss() }

            interaction.present()

            let overlay = try XCTUnwrap(window.subviews.last { String(describing: type(of: $0)) == "ContextMenuOverlayView" })
            overlay.layoutIfNeeded()
            let tabCenter = overlay.convert(CGPoint(x: tab.bounds.midX, y: tab.bounds.midY), from: tab)
            let backdrops = overlay.subviews.filter { $0.frame == overlay.bounds }
            XCTAssertFalse(backdrops.isEmpty)
            for backdrop in backdrops {
                let mask = backdrop.layer.mask as? CAShapeLayer
                let isDrawnBehindTab = mask.map {
                    $0.path?.contains(tabCenter, using: $0.fillRule == .evenOdd ? .evenOdd : .winding) == true
                } ?? (backdrop.layer.mask == nil)
                XCTAssertTrue(isDrawnBehindTab, "\(type(of: backdrop)) leaves the content behind the tab uncovered")
            }
        }
    }
}
