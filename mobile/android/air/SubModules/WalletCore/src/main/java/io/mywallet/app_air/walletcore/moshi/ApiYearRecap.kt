package io.mywallet.app_air.walletcore.moshi

import com.squareup.moshi.JsonClass
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain

/**
 * What an account did over a calendar year in UTC, as the backend counted it ahead of the request. All that a recap
 * shows comes in the backend's one answer.
 */
@JsonClass(generateAdapter = true)
data class ApiYearRecap(
    val year: Int,
    val swapCount: Int,
    /** The most frequent first */
    val topSwapTokenIds: List<String>,
    val sentCount: Int,
    val receivedCount: Int,
    /** The chain with the most swaps, transfers and Telegram Stars purchases. Absent without any. */
    val favoriteChain: MBlockchain? = null,
    /** The Telegram Stars paid for on Fragment */
    val boughtStarCount: Int,
    /** The Telegram gifts that came to the wallet as NFTs */
    val giftCount: Int,
    /** What TON staking has earned, in Toncoin as a decimal string. Absent with no earnings. */
    val stakingProfit: String? = null,
    /**
     * The highest daily net worth of the account in the year. The backend does not count the balance of a year, so it
     * is absent, and so is the page of the portfolio's peak.
     */
    val peakBalance: PeakBalance? = null,
    /** Pairs of a Unix time in seconds and the day's net worth, which [peakBalance] is taken from. Empty without it. */
    val balanceHistory: ApiHistoryList = emptyList(),
    /** A part of the history is not counted, as it is longer than the backend reads, so the counts are lower bounds */
    val isPartial: Boolean? = null,
    val topShares: TopShares? = null
) {
    /** [timestamp] is the start of the day in UTC, in milliseconds */
    @JsonClass(generateAdapter = true)
    data class PeakBalance(val timestamp: Long, val value: Double)

    /**
     * The share of the wallets with a result that have at least as much, from 0.01 to 0.1. A result that does not
     * reach the top tenth has no share.
     */
    @JsonClass(generateAdapter = true)
    data class TopShares(
        val swapVolume: Double? = null,
        val swapCount: Double? = null,
        val boughtStarCount: Double? = null,
        val giftCount: Double? = null,
        val stakingProfit: Double? = null
    )
}

/** The backend's answer about the recap of an account */
@JsonClass(generateAdapter = true)
data class ApiYearRecapAnswer(
    /** [READY], [PENDING] or [DISABLED] */
    val status: String,
    /** With [READY] */
    val recap: ApiYearRecap? = null,
    /** With [PENDING]: when to ask again, in milliseconds. The backend sends a push once the recap is counted. */
    val retryAfterMs: Long? = null
) {
    companion object {
        const val READY = "ready"

        /** The recap is being counted */
        const val PENDING = "pending"

        /** There is no recap to show: they are not given out now, or the account has no token of a TON wallet */
        const val DISABLED = "disabled"
    }
}
