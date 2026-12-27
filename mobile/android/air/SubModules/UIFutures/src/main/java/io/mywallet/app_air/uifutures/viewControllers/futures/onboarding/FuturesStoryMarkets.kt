package io.mywallet.app_air.uifutures.viewControllers.futures.onboarding

import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toChangeText
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.stores.PerpsStore

/**
 * A market's coin, which opens it, and its 24 h change as the app's market rows show it, in the
 * stories' colors.
 */
internal class StoryMarketChange(val coin: String, val text: String, val color: Int)

/** The 24 h changes of the perps markets, with [onUpdate] called as they update while started. */
internal class FuturesStoryMarkets(private val onUpdate: () -> Unit) : WalletCore.EventObserver {
    fun start() {
        WalletCore.registerObserver(this)
    }

    fun stop() {
        WalletCore.unregisterObserver(this)
    }

    /** The change of the market listed under the first of [symbols]; `null` while it has none. */
    fun change(symbols: List<String>): StoryMarketChange? {
        val market = findListedMarket(PerpsStore.assetsById.values, symbols) ?: return null
        val change = market.change24h ?: return null
        val (text, color) = change.toChangeText()
        return StoryMarketChange(
            market.name,
            text,
            when (color) {
                WColor.Green -> StoryColors.green
                WColor.Red -> StoryColors.red
                else -> StoryColors.secondaryText
            }
        )
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            WalletEvent.PerpsUpdated,
            WalletEvent.PerpsPricesUpdated,
            WalletEvent.PerpsAssetsUpdated -> onUpdate()

            else -> {}
        }
    }
}

/**
 * The market [assets] list under the first of [symbols], their tickers, that they have, as the
 * Futures screen shows it: a listed one, on the main book before a builder's.
 */
internal fun findListedMarket(
    assets: Collection<MApiPerpsListedAsset>,
    symbols: List<String>
): MApiPerpsListedAsset? = symbols.firstNotNullOfOrNull { symbol ->
    val listed = assets.filter {
        it.isDelisted != true && it.symbol.equals(symbol, ignoreCase = true)
    }
    listed.firstOrNull { it.dex.isEmpty() } ?: listed.firstOrNull()
}
