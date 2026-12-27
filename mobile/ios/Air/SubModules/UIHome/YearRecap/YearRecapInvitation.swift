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

private func yearRecapBannerId(_ year: Int) -> String { "year-recap-\(year)" }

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
    /// The year this wallet may ask for a recap of now. A wallet whose recap has been shown or turned down asks no more: the id of the
    /// recap's banner is kept with the banners the wallet has closed.
    @MainActor var yearRecapYear: Int? {
        guard let year = YearRecapStore.shared.year, account.network == .mainnet,
              !settings.dismissedHomeBannerIds.contains(yearRecapBannerId(year)) else { return nil }
        return year
    }

    /// The recap of an account that has one to show: a wallet without swaps and transfers this year is not invited. It stays through
    /// its one show, which begins after the wallet is noted as shown.
    @MainActor var yearRecap: YearRecapStore.Entry? {
        guard let entry = YearRecapStore.shared.entry(of: account),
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

    /// Asks for the recap at once: the backend's push says it is counted
    @MainActor public func hurryYearRecap() async {
        YearRecapStore.shared.hurry(accountId)
        await settleYearRecap()
    }

    /// Notes for good that the wallet's recap has been shown or turned down, so that it is neither asked for nor shown again
    @MainActor func closeYearRecapForGood() {
        guard let year = YearRecapStore.shared.year else { return }
        settings.dismissHomeBanner(id: yearRecapBannerId(year))
    }
}
