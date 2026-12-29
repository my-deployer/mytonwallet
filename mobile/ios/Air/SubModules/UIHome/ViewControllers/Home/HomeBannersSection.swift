import Perception
import SwiftUI
import UIActivityList
import UIComponents
import UISettings
import UIKit
import WalletContext
import WalletCore

/// Between the capsule of the year recap, with its room for taps, and the banners under it
private let CAPSULE_GAP: CGFloat = 8
/// Moves the banners and the capsule together with the list under them, which `UIView.animateAdaptive` moves
private let CLOSING: Animation = .spring(response: 0.4, dampingFraction: 1)
private let BANNERS_SPACE = "banners"
/// What a warning above the banners leaves there while it has nothing to show
private let IDLE_WARNING_SPACING: CGFloat = 12

@MainActor @Perceptible
public final class HomeBannersSection {
    public let id = "home-banners"
    // Snapshot builders must not subscribe unrelated section observers to banner visibility
    @PerceptionIgnored public private(set) var isVisible = false
    private var accountContext: AccountContext?
    @PerceptionIgnored private var showsBanners = true
    @PerceptionIgnored private var hasCapsule = false
    private let topSpacing: CGFloat
    private let bottomSpacing: CGFloat

    @PerceptionIgnored private lazy var registration = UICollectionView.CellRegistration<UICollectionViewCell, ActivityListViewController.Row> { [weak self] cell, _, _ in
        guard let self, let accountContext else { return }
        let (topSpacing, showsBanners) = (topSpacing, showsBanners)
        cell.contentConfiguration = UIHostingConfiguration {
            if showsBanners {
                HomeAccountBannersView(accountContext: accountContext, topSpacing: topSpacing)
            } else {
                WithPerceptionTracking {
                    if let title = accountContext.yearRecapCapsuleTitle {
                        YearRecapCapsule(accountContext: accountContext, title: title).padding(.top, IDLE_WARNING_SPACING)
                    }
                }
            }
        }
        .background { Color.clear }
        .margins(.all, 0)
    }

    @PerceptionIgnored public lazy var descriptor = ActivityListViewController.CustomSectionDescriptor(id: id, usesInsetGroupedMargins: true, bottomSpacing: bottomSpacing) { [unowned self] collectionView, indexPath in
        collectionView.dequeueConfiguredReusableCell(using: registration, for: indexPath, item: .custom(id))
    } willDisplay: { cell in
        // The list moves up over the banner that fades out
        cell.layer.zPosition = -1
    }

    public init(topSpacing: CGFloat = 0, bottomSpacing: CGFloat = 8) {
        self.topSpacing = topSpacing
        self.bottomSpacing = bottomSpacing
        // UIKit requires registration before the diffable data source requests a cell.
        _ = registration
    }

    /// `canFloat` is whether this Home follows the current account, whose banners float above the toolbar instead
    /// while `HomePromotionPlacement.isOverlay` is set. The capsule of the year recap stays in the list.
    public func update(accountContext: AccountContext, canFloat: Bool) -> Bool {
        // Read before the short circuits so that a change of its inputs, such as the balance, starts its lookup
        let invites = accountContext.shouldInviteToQuantumProtection
        let hasYearRecap = accountContext.shouldInviteToYearRecap
        let hasCapsule = accountContext.yearRecapCapsuleTitle != nil
        let showsBanners = !(canFloat && HomePromotionPlacement.shared.isOverlay)
        let isFloating = !showsBanners && !hasCapsule
        let hasRecovery = accountContext.account.type == .mnemonic
            && accountContext.account.getChainInfo(chain: .ton)?.mfaRecovery?.isRunning == true
        let isVisible = !isFloating && (hasRecovery || invites || hasYearRecap
            || !accountContext.config.banners.home.isEmpty)
        let changed = self.accountContext?.accountId != accountContext.accountId || self.isVisible != isVisible
        Task { await accountContext.settleQuantumProtection() }
        Task { await accountContext.settleYearRecap() }
        if self.accountContext?.accountId != accountContext.accountId { self.accountContext = accountContext }
        if self.isVisible != isVisible { self.isVisible = isVisible }
        let hasOtherContent = self.showsBanners != showsBanners || self.hasCapsule != hasCapsule
        self.showsBanners = showsBanners
        self.hasCapsule = hasCapsule
        return changed || hasOtherContent
    }
}

public struct HomeAccountBannersView: View {
    private let accountContext: AccountContext
    private let style: HomePromotionStackStyle
    private let topSpacing: CGFloat
    @State private var storiesAnchor = YearRecapStoriesAnchor()
    @State private var hasWarningAbove = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// The capsule of the year recap takes the `topSpacing` for itself when it stands first
    public init(accountContext: AccountContext, style: HomePromotionStackStyle = .inline, topSpacing: CGFloat = 0) {
        self.accountContext = accountContext
        self.topSpacing = topSpacing
        self.style = style
    }

    public var body: some View {
        WithPerceptionTracking {
            let banners = accountContext.config.banners
            let invitation = accountContext.quantumProtectionInvitation
            let yearRecap = accountContext.yearRecapPromotion
            let capsuleTitle = style == .inline ? accountContext.yearRecapCapsuleTitle : nil
            // Only the top card is readable, so the warning about an outdated system keeps it
            let noticeCount = banners.home.first?.id == SYSTEM_UPDATE_NOTICE_ID ? 1 : 0
            // The recap is around for a few weeks a year, so it goes before what can wait
            let promotions = Array(banners.home.prefix(noticeCount)) + [yearRecap, invitation].compactMap { $0 }
                + banners.home.dropFirst(noticeCount)
            let hasCapsule = capsuleTitle != nil
            let capsuleHeight = YearRecapCapsule.height(at: dynamicTypeSize)
            let capsuleRise = hasWarningAbove ? 0 : topSpacing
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
                            accountContext.openYearRecap(from: storiesAnchor.source)
                        case .openEarn, .unstakeForeign:
                            AppActions.showAddStake(accountContext: accountContext, tokenId: TONCOIN_TOKEN_ID)
                        }
                    },
                    onDismiss: { promotion in
                        // Built on the device, so the banners of the account config do not know these ids
                        if promotion.id == yearRecap?.id || promotion.id == invitation?.id {
                            accountContext.settings.dismissHomeBanner(id: promotion.id)
                        } else {
                            banners.dismissHome(id: promotion.id)
                        }
                    }
                )
                .opacity(storiesAnchor.isBannerHidden ? 0 : 1)
                .background(alignment: .top) { YearRecapStoriesAnchorView(anchor: storiesAnchor) }
                // Keep the same spacing to assets when the final backplate disappears.
                .padding(.bottom, style == .inline && promotions.count == 1 ? 8 : 0)
                .padding(.top, hasCapsule ? capsuleHeight - capsuleRise + CAPSULE_GAP : 0)
                .padding(.bottom, hasCapsule && promotions.isEmpty ? -CAPSULE_GAP : 0)
                .background(alignment: .top) {
                    if let capsuleTitle {
                        YearRecapCapsule(accountContext: accountContext, title: capsuleTitle)
                            .offset(y: -capsuleRise)
                            .transition(reduceMotion ? .opacity.animation(.easeOut(duration: 0.2)) : .opacity)
                    }
                }
                .animation(reduceMotion ? nil : CLOSING, value: hasCapsule)
                .onGeometryChange(for: Bool.self) { $0.frame(in: .named(BANNERS_SPACE)).minY > IDLE_WARNING_SPACING } action: { hasWarningAbove = $0 }
            }
            .coordinateSpace(name: BANNERS_SPACE)
            .padding(.top, topSpacing)
            // A list cell on its way to a new height, shorter or taller than the banners, would hold them by their middle
            .fixedSize(horizontal: false, vertical: style == .inline)
            .frame(minHeight: style == .inline ? 0 : nil, maxHeight: style == .inline ? .infinity : nil, alignment: .top)
        }
    }
}
