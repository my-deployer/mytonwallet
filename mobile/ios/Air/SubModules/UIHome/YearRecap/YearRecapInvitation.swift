import Foundation
import Perception
import UIComponents
import WalletContext
import WalletCore

/// The app asks for a recap over the holidays: from December 20 for the year that ends, through January for the one that ended. The backend
/// decides within these days when the recaps are given out.
func yearRecapYear(at date: Date = today, timeZone: TimeZone = .current) -> Int? {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = timeZone
    let parts = calendar.dateComponents([.year, .month, .day], from: date)
    guard let year = parts.year, let month = parts.month, let day = parts.day else { return nil }
    switch (month, day) {
    case (12, 20...): return year
    case (1, _): return year - 1
    default: return nil
    }
}

private var today: Date {
    #if DEBUG
    return E2EYearRecapDate.value ?? Date()
    #else
    return Date()
    #endif
}

/// The wallet keeps the id with the banners the user has closed in it
private func yearRecapBannerId(_ year: Int) -> String { "year-recap-banner-\(year)" }

private func yearRecapTitle(of recap: ApiYearRecap) -> String { L10n.yearRecapBannerTitle(year: String(recap.year)) }

func yearRecapBanner(for recap: ApiYearRecap) -> ApiPromotion {
    ApiPromotion(
        id: yearRecapBannerId(recap.year),
        infoBanner: .init(
            title: yearRecapTitle(of: recap),
            description: lang("$year_recap_banner_text"),
            actionButton: .init(title: lang("$year_recap_banner_button"), onClickAction: .yearRecap)
        )
    )
}

extension ApiYearRecap {
    /// A wallet without swaps and transfers this year has no stories to open, and none has once the season is over, when there is
    /// no `year` to look back on
    func hasStories(in year: Int?) -> Bool {
        self.year == year && swapCount + sentCount + receivedCount > 0
    }
}

/// What Home shows of a recap: the banner, or the capsule that stays in its place once the user closes it, if the backend turns it on
enum YearRecapInvitation {
    case banner, capsule

    init?(to recap: ApiYearRecap?, year: Int?, closedBannerIds: Set<String>, isCapsuleEnabled: Bool) {
        guard let recap, recap.hasStories(in: year) else { return nil }
        if !closedBannerIds.contains(yearRecapBannerId(recap.year)) {
            self = .banner
        } else if isCapsuleEnabled {
            self = .capsule
        } else {
            return nil
        }
    }
}

extension AccountContext {
    /// The year this wallet may ask for a recap of now
    @MainActor var yearRecapYear: Int? { account.network == .mainnet ? YearRecapStore.shared.year : nil }

    @MainActor private var yearRecapInvitation: YearRecapInvitation? {
        YearRecapInvitation(to: YearRecapStore.shared.entry(of: account)?.recap, year: yearRecapYear,
                            closedBannerIds: settings.dismissedHomeBannerIds, isCapsuleEnabled: YearRecapStore.shared.isCapsuleEnabled)
    }

    /// The recap whose stories the wallet can open, whether Home still invites to it or not. It stays for another look once the wallet
    /// has seen them.
    @MainActor var yearRecap: YearRecapStore.Entry? {
        YearRecapStore.shared.entry(of: account).flatMap { $0.recap.hasStories(in: yearRecapYear) ? $0 : nil }
    }

    /// The year of the stories that the wallet can open now
    @MainActor public var yearRecapStoriesYear: Int? { yearRecap?.recap.year }

    @MainActor public var isShowingYearRecap: Bool { YearRecapStore.shared.isShowing(accountId) }

    @MainActor public var shouldInviteToYearRecap: Bool { yearRecapInvitation != nil }

    @MainActor var yearRecapPromotion: ApiPromotion? {
        yearRecapInvitation == .banner ? yearRecap.map { yearRecapBanner(for: $0.recap) } : nil
    }

    @MainActor var yearRecapCapsuleTitle: String? {
        yearRecapInvitation == .capsule ? yearRecap.map { yearRecapTitle(of: $0.recap) } : nil
    }

    /// Asks for the recap ahead of the banner, so that the stories open at once
    @MainActor public func settleYearRecap() async {
        guard isCurrent, yearRecapYear != nil else { return }
        await YearRecapStore.shared.load(AccountContext(source: .accountId(accountId)))
    }
}
