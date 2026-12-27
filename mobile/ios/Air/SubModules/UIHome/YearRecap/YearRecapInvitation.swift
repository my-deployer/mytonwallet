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

/// The id of the banner that invites to the stories. Once the user closes the banner, the wallet keeps the id with the banners it has
/// closed, and has no year to look back on from then on.
private func yearRecapBannerId(_ year: Int) -> String { "year-recap-banner-\(year)" }

func yearRecapBanner(for recap: ApiYearRecap) -> ApiPromotion {
    ApiPromotion(
        id: yearRecapBannerId(recap.year),
        infoBanner: .init(
            title: L10n.yearRecapBannerTitle(year: String(recap.year)),
            description: lang("$year_recap_banner_text"),
            actionButton: .init(title: lang("$year_recap_banner_button"), onClickAction: .yearRecap)
        )
    )
}

extension AccountContext {
    /// The year this wallet may ask for a recap of now. A wallet whose user has closed the recap's banner asks no more: the id of the
    /// banner is kept with the banners the wallet has closed.
    @MainActor var yearRecapYear: Int? {
        guard let year = YearRecapStore.shared.year, account.network == .mainnet,
              !settings.dismissedHomeBannerIds.contains(yearRecapBannerId(year)) else { return nil }
        return year
    }

    /// The recap of an account that its banner invites to: a wallet without swaps and transfers this year is not invited, and one whose
    /// user has closed the banner has no year to look back on any more. A wallet that has seen its stories keeps its recap for another
    /// look.
    @MainActor var yearRecap: YearRecapStore.Entry? {
        guard yearRecapYear != nil, let entry = YearRecapStore.shared.entry(of: account),
              entry.recap.swapCount + entry.recap.sentCount + entry.recap.receivedCount > 0 else { return nil }
        return entry
    }

    @MainActor public var shouldInviteToYearRecap: Bool { yearRecap != nil }

    @MainActor var yearRecapInvitation: ApiPromotion? { yearRecap.map { yearRecapBanner(for: $0.recap) } }

    /// Asks for the recap ahead of the banner, so that the stories open at once
    @MainActor public func settleYearRecap() async {
        guard isCurrent, yearRecapYear != nil else { return }
        await YearRecapStore.shared.load(AccountContext(source: .accountId(accountId)))
    }
}
