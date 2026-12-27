package io.mywallet.app_air.walletcore.stores

import io.mywallet.app_air.walletbasecontext.DEBUG_MODE
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote

/**
 * States the demo menu puts the Futures screens in, in debug builds, until they are turned off or the app restarts. The
 * screens read them over the SDK's data, which stays as it is, and open screens follow a change at once.
 */
object PerpsDemo {
    private const val QUOTE_LIFETIME_MS = 5_000L

    /** Every position shows as near liquidation */
    var isLiquidationRiskForced = false
        set(value) {
            if (!DEBUG_MODE || field == value) return
            field = value
            WalletCore.notifyEvent(WalletEvent.PerpsUpdated)
        }

    /** Futures home shows its positions as saved after reads failed, until Retry */
    var isDataOutdatedForced = false
        set(value) {
            if (!DEBUG_MODE || field == value) return
            field = value
            WalletCore.notifyEvent(WalletEvent.PerpsUpdated)
        }

    /** The sample Futures account stands in for every account's own, which isn't saved meanwhile */
    var isSampleAccountShown = false
        set(value) {
            if (!DEBUG_MODE) return
            field = value
        }

    /** The sample Futures account takes USDT on TON through a route, as a wallet without a direct deposit does */
    var isDepositRouted = false
        set(value) {
            if (!DEBUG_MODE) return
            field = value
        }

    /** A review's quote expires 5 s after it arrives, so the review asks for a new one soon */
    var shouldExpireQuotesSoon = false
        set(value) {
            if (!DEBUG_MODE) return
            field = value
        }

    /** [quote] as a review keeps it, expiring 5 s from now at the latest while [shouldExpireQuotesSoon] */
    fun shortenExpiry(quote: MApiPerpsQuote): MApiPerpsQuote {
        if (!shouldExpireQuotesSoon) return quote
        return quote.copy(
            expiresAt = minOf(quote.expiresAt, System.currentTimeMillis() + QUOTE_LIFETIME_MS)
        )
    }
}
