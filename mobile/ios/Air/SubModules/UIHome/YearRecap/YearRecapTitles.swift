import WalletContext
import WalletCore

/// The largest share of the wallets that is still called the top
private let TOP_SHARE_LIMIT = 0.1

/// What the pages of the recap say about their numbers, by how large those are
extension ApiYearRecap {
    var swapsTitle: String {
        let volumeShare = topShares?.swapVolume ?? 1, countShare = topShares?.swapCount ?? 1
        let topTitle = volumeShare <= countShare
            ? topTitle(volumeShare, L10n.yearRecapSwapsTitleTopVolume)
            : topTitle(countShare, L10n.yearRecapSwapsTitleTopCount)
        if let topTitle { return topTitle }
        return switch swapCount {
        case 100...: lang("$year_recap_swaps_title_most")
        case 2..<10 where !hasMore: lang("$year_recap_swaps_title_few")
        case 1 where !hasMore: lang("$year_recap_swaps_title_one")
        default: lang("$year_recap_swaps_title_many")
        }
    }

    var transfersTitle: String {
        // The transfers that the recap has not read could turn any of the other results around
        if hasMore { return lang("$year_recap_transfers_title_sent") }
        if sentCount == 0 { return lang("$year_recap_transfers_title_only_received") }
        if receivedCount == 0 { return lang("$year_recap_transfers_title_only_sent") }
        if sentCount == receivedCount { return lang("$year_recap_transfers_title_equal") }
        return sentCount > receivedCount ? lang("$year_recap_transfers_title_sent") : lang("$year_recap_transfers_title_received")
    }

    var stakingTitle: String {
        if let title = topTitle(topShares?.stakingProfit, L10n.yearRecapStakingTitleTop) { return title }
        return switch stakingProfit?.value ?? 0 {
        case 500...: lang("$year_recap_staking_title_most")
        case 50...: lang("$year_recap_staking_title_many")
        default: lang("$year_recap_staking_title_few")
        }
    }

    var starsTitle: String {
        if let title = topTitle(topShares?.boughtStarCount, L10n.yearRecapStarsTitleTop) { return title }
        return switch boughtStarCount {
        case 10_000...: lang("$year_recap_stars_title_most")
        case 100...: lang("$year_recap_stars_title_many")
        default: lang("$year_recap_stars_title_few")
        }
    }

    var giftsTitle: String {
        if let title = topTitle(topShares?.giftCount, L10n.yearRecapGiftsTitleTop) { return title }
        return switch giftCount {
        case 1 where !hasMore: lang("$year_recap_gifts_title_one")
        case 2..<5 where !hasMore: lang("$year_recap_gifts_title_few")
        default: lang("$year_recap_gifts_title_many")
        }
    }

    /// The counts are lower bounds, so nothing is said that holds for an exact one only
    private var hasMore: Bool { isPartial == true }

    private func topTitle(_ share: Double?, _ title: (String) -> String) -> String? {
        guard let share, share <= TOP_SHARE_LIMIT else { return nil }
        return title(formatPercent(max(0.01, share), decimals: 0, showPlus: false))
    }
}
