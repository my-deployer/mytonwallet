import ContextMenuKit
import Perception
import SwiftUI
import UIActivityList
import UIComponents
import UISettings
import UIKit
import WalletContext
import WalletCore

/// In seconds. How often a counted recap looks whether its stories can open by themselves by now.
private let YEAR_RECAP_SELF_OPENING_CHECK_PERIOD: TimeInterval = 0.5

@MainActor @Perceptible
public final class HomeBannersSection {
    public let id = "home-banners"
    // Snapshot builders must not subscribe unrelated section observers to banner visibility
    @PerceptionIgnored public private(set) var isVisible = false
    private var accountContext: AccountContext?
    private let topSpacing: CGFloat
    private let bottomSpacing: CGFloat

    @PerceptionIgnored private lazy var registration = UICollectionView.CellRegistration<UICollectionViewCell, ActivityListViewController.Row> { [weak self] cell, _, _ in
        guard let accountContext = self?.accountContext else { return }
        cell.contentConfiguration = UIHostingConfiguration {
            HomeAccountBannersView(accountContext: accountContext)
        }
        .background { Color.clear }
        .margins(.all, 0)
    }

    @PerceptionIgnored public lazy var descriptor = ActivityListViewController.CustomSectionDescriptor(id: id, usesInsetGroupedMargins: true, topSpacing: topSpacing, bottomSpacing: bottomSpacing) { [unowned self] collectionView, indexPath in
        collectionView.dequeueConfiguredReusableCell(using: registration, for: indexPath, item: .custom(id))
    }

    public init(topSpacing: CGFloat = 0, bottomSpacing: CGFloat = 8) {
        self.topSpacing = topSpacing
        self.bottomSpacing = bottomSpacing
        // UIKit requires registration before the diffable data source requests a cell.
        _ = registration
    }

    /// `canFloat` is whether this Home follows the current account, whose banners float above the toolbar instead
    /// while `HomePromotionPlacement.isOverlay` is set
    public func update(accountContext: AccountContext, canFloat: Bool) -> Bool {
        // Read before the short circuits so that a change of its inputs, such as the balance, starts its lookup
        let invites = accountContext.shouldInviteToQuantumProtection
        let hasYearRecap = accountContext.shouldInviteToYearRecap
        let isFloating = canFloat && HomePromotionPlacement.shared.isOverlay
        let hasRecovery = accountContext.account.type == .mnemonic
            && accountContext.account.getChainInfo(chain: .ton)?.mfaRecovery?.isRunning == true
        let isVisible = !isFloating && (hasRecovery || invites || hasYearRecap
            || !accountContext.config.banners.home.isEmpty)
        let changed = self.accountContext?.accountId != accountContext.accountId || self.isVisible != isVisible
        Task { await accountContext.settleQuantumProtection() }
        Task { await accountContext.settleYearRecap() }
        if self.accountContext?.accountId != accountContext.accountId { self.accountContext = accountContext }
        if self.isVisible != isVisible { self.isVisible = isVisible }
        return changed
    }
}

public struct HomeAccountBannersView: View {
    private let accountContext: AccountContext
    private let style: HomePromotionStackStyle
    /// Whether Home is the screen in front. The banners of the split layout stay on the screen beside every section, so their
    /// host tells whether the section is the wallet's.
    private let isHomeInFront: @MainActor () -> Bool
    @State private var storiesAnchor = YearRecapStoriesAnchor()

    public init(accountContext: AccountContext, style: HomePromotionStackStyle = .inline,
                isHomeInFront: @escaping @MainActor () -> Bool = { true }) {
        self.accountContext = accountContext
        self.style = style
        self.isHomeInFront = isHomeInFront
    }

    /// A counted recap opens by itself when its wallet is the one on the screen, the app is unlocked and in front, and nothing stands
    /// over Home. Its banner is there for a tap all the while. Returns whether there is nothing left to wait for.
    private func openYearRecapBySelf() -> Bool {
        guard accountContext.yearRecap != nil, !YearRecapStore.shared.isShowing(accountContext.accountId) else { return true }
        guard accountContext.isCurrent, isHomeInFront(), UIApplication.shared.applicationState == .active,
              WalletContextManager.delegate?.isAppUnlocked == true, let window = UIApplication.shared.sceneKeyWindow,
              window.rootViewController?.presentedViewController == nil,
              // A menu such as the one of the addresses is a view of the window, and no presented screen
              !ContextMenuOverlay.isShown(in: window) else { return false }
        return accountContext.openYearRecap(from: storiesAnchor)
    }

    public var body: some View {
        WithPerceptionTracking {
            let banners = accountContext.config.banners
            let invitation = accountContext.quantumProtectionInvitation
            let yearRecap = accountContext.yearRecapInvitation
            // Only the top card is readable, so the warning about an outdated system keeps it
            let noticeCount = banners.home.first?.id == SYSTEM_UPDATE_NOTICE_ID ? 1 : 0
            // The recap is around for a few weeks a year, so it goes before what can wait
            let promotions = Array(banners.home.prefix(noticeCount)) + [yearRecap, invitation].compactMap { $0 }
                + banners.home.dropFirst(noticeCount)
            let accessibilityIdentifiers = invitation.map {
                [$0.id: HomePromotionAccessibilityIdentifiers(
                    card: "home_quantum_banner",
                    action: "home_quantum_banner_action",
                    dismiss: "home_quantum_banner_close"
                )]
            } ?? [:]
            VStack(spacing: 12) {
                MfaRecoveryWarning(accountContext: accountContext)
                HomePromotionStack(
                    promotions: promotions,
                    style: style,
                    transition: style == .overlay ? HomePromotionStack.overlayTransition : HomePromotionStack.defaultTransition,
                    accessibilityIdentifiers: accessibilityIdentifiers,
                    onAction: { promotion in
                        guard promotions.first == promotion, let button = promotion.infoBanner?.actionButton else { return }
                        if button.isOfficeAction {
                            guard accountContext.isCurrent, accountContext.config.banners === banners,
                                  banners.home.first == promotion else { return }
                        }
                        switch button.onClickAction {
                        case .openAppStore:
                            if let url = URL(string: APP_STORE_URL) { UIApplication.shared.open(url) }
                        case .openMintCardModal:
                            AppActions.showMintCard(accountContext: accountContext)
                        case .openInAppBrowser:
                            if let url = button.browserURL { AppActions.openBannerInBrowser(url) }
                        case .openSystemUpdate:
                            AppActions.showSystemUpdate()
                        case .quantumProtection:
                            AppActions.showQuantumProtection(accountContext: accountContext)
                        case .yearRecap:
                            accountContext.openYearRecap(from: storiesAnchor)
                        case .openEarn, .unstakeForeign:
                            AppActions.showAddStake(accountContext: accountContext, tokenId: TONCOIN_TOKEN_ID)
                        }
                    },
                    onDismiss: { promotion in
                        // Built on the device, so the banners of the account config do not know these ids
                        if promotion.id == yearRecap?.id {
                            accountContext.closeYearRecapForGood()
                            YearRecapStore.shared.close(accountContext.accountId)
                        } else if promotion.id == invitation?.id {
                            accountContext.settings.dismissHomeBanner(id: promotion.id)
                        } else {
                            banners.dismissHome(id: promotion.id)
                        }
                    }
                )
                .opacity(storiesAnchor.isBannerHidden ? 0 : 1)
                .background(alignment: .top) { YearRecapStoriesAnchorView(anchor: storiesAnchor) }
                // Runs when the recap is counted, which brings its banner. Nothing tells when the app is unlocked or a screen over Home
                // is gone, so the stories look again until they can open.
                .task(id: yearRecap?.id) {
                    while !Task.isCancelled, !openYearRecapBySelf() {
                        try? await Task.sleep(for: .seconds(YEAR_RECAP_SELF_OPENING_CHECK_PERIOD))
                    }
                }
                // Keep the same spacing to assets when the final backplate disappears.
                .padding(.bottom, style == .inline && promotions.count == 1 ? 8 : 0)
            }
        }
    }
}
