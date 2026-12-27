package io.mywallet.uihome.yearRecap

import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.utils.withLocalizedNumbers
import io.mywallet.app_air.walletcore.moshi.ApiYearRecap
import kotlin.math.max
import kotlin.math.roundToInt

/** The largest share of the wallets that is still called the top. */
private const val TOP_SHARE_LIMIT = 0.1
private const val LEAST_SHARE = 0.01

/** What the pages of the recap say about their numbers, by how large those are. */
internal class YearRecapTitles(private val recap: ApiYearRecap) {
    private val topShares = recap.topShares

    /** The counts are lower bounds, so nothing is said that holds for an exact one only. */
    private val hasMore = recap.isPartial == true

    val swaps: String
        get() {
            val volumeShare = topShares?.swapVolume ?: 1.0
            val countShare = topShares?.swapCount ?: 1.0
            val topTitle = if (volumeShare <= countShare) {
                getTopTitle(volumeShare, "\$year_recap_swaps_title_top_volume")
            } else {
                getTopTitle(countShare, "\$year_recap_swaps_title_top_count")
            }
            val count = recap.swapCount
            return topTitle ?: LocaleController.getString(
                when {
                    count >= 100 -> "\$year_recap_swaps_title_most"
                    count in 2..9 && !hasMore -> "\$year_recap_swaps_title_few"
                    count == 1 && !hasMore -> "\$year_recap_swaps_title_one"
                    else -> "\$year_recap_swaps_title_many"
                }
            )
        }

    val transfers: String
        get() = LocaleController.getString(
            when {
                // The transfers that the recap has not read could turn any of the other results around
                hasMore -> "\$year_recap_transfers_title_sent"

                recap.sentCount == 0 -> "\$year_recap_transfers_title_only_received"

                recap.receivedCount == 0 -> "\$year_recap_transfers_title_only_sent"

                recap.sentCount == recap.receivedCount -> "\$year_recap_transfers_title_equal"

                recap.sentCount > recap.receivedCount -> "\$year_recap_transfers_title_sent"

                else -> "\$year_recap_transfers_title_received"
            }
        )

    fun getStaking(profit: Double): String =
        getTopTitle(topShares?.stakingProfit, "\$year_recap_staking_title_top")
            ?: LocaleController.getString(
                when {
                    profit >= 500 -> "\$year_recap_staking_title_most"
                    profit >= 50 -> "\$year_recap_staking_title_many"
                    else -> "\$year_recap_staking_title_few"
                }
            )

    val stars: String
        get() = getTopTitle(topShares?.boughtStarCount, "\$year_recap_stars_title_top")
            ?: LocaleController.getString(
                when {
                    recap.boughtStarCount >= 10_000 -> "\$year_recap_stars_title_most"
                    recap.boughtStarCount >= 100 -> "\$year_recap_stars_title_many"
                    else -> "\$year_recap_stars_title_few"
                }
            )

    val gifts: String
        get() = getTopTitle(topShares?.giftCount, "\$year_recap_gifts_title_top")
            ?: LocaleController.getString(
                when {
                    recap.giftCount == 1 && !hasMore -> "\$year_recap_gifts_title_one"
                    recap.giftCount in 2..4 && !hasMore -> "\$year_recap_gifts_title_few"
                    else -> "\$year_recap_gifts_title_many"
                }
            )

    private fun getTopTitle(share: Double?, key: String): String? {
        if (share == null || share > TOP_SHARE_LIMIT) return null
        val percent = "${(max(LEAST_SHARE, share) * 100).roundToInt()}%".withLocalizedNumbers
        return LocaleController.getStringWithKeyValues(key, listOf("%percent%" to percent))
    }
}
