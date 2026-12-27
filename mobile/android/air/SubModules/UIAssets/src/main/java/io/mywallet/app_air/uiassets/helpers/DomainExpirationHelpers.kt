package io.mywallet.app_air.uiassets.helpers

import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcore.moshi.ApiNft
import io.mywallet.app_air.walletcore.stores.NftStore
import java.util.Calendar
import kotlin.math.roundToInt
import kotlin.time.Duration.Companion.days

// How long a TON DNS domain has left, in days, the same on the NFT grid, its menus and its page
object DomainExpirationHelpers {
    // Calendar days to the day it expires, as iOS counts them: 0 later today, 1 tomorrow. Negative once the time has
    // passed, even on the day itself
    fun daysLeft(expirationMs: Long, nowMs: Long = System.currentTimeMillis()): Int {
        if (expirationMs <= nowMs) return -1
        // Rounded, as a day across a daylight saving change is an hour shorter or longer
        return (
            (startOfDayMs(expirationMs) - startOfDayMs(nowMs)).toDouble() /
                1.days.inWholeMilliseconds
            )
            .roundToInt()
    }

    // Null for an NFT that is not one of the account's domains
    fun daysLeft(accountId: String, nft: ApiNft): Int? {
        val nftData = NftStore.nftData?.takeIf { it.accountId == accountId } ?: return null
        val expirationMs = nftData.expirationByAddress?.get(nft.address) ?: return null
        return daysLeft(expirationMs)
    }

    fun text(daysLeft: Int): String {
        if (daysLeft < 0) return LocaleController.getString("\$nft_expired")
        return LocaleController.getString("\$one_domain_expires %days%")
            .replace("%days%", LocaleController.getRelativeDays(daysLeft))
    }

    private fun startOfDayMs(timeMs: Long): Long = Calendar.getInstance().apply {
        timeInMillis = timeMs
        set(Calendar.HOUR_OF_DAY, 0)
        set(Calendar.MINUTE, 0)
        set(Calendar.SECOND, 0)
        set(Calendar.MILLISECOND, 0)
    }.timeInMillis
}
