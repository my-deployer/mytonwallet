package io.mywallet.app_air.uifutures

import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.FuturesWalletRestriction
import io.mywallet.app_air.uifutures.viewControllers.futures.onboarding.findListedMarket
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcore.deeplink.isGramTicker
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.PerpsStore

// The tickers of the Gram market, the current one first
private val GRAM_MARKET_SYMBOLS = listOf("GRAM", "TON")

/** The market of a link to a new order, or the text that says why the order can't open there */
sealed interface FuturesLinkMarket {
    data class Open(val asset: MApiPerpsListedAsset) : FuturesLinkMarket

    data class Refused(val title: String, val message: String) : FuturesLinkMarket
}

/** Finds the market of [ticker] where the active account can open a position, once its positions load */
suspend fun loadFuturesLinkMarket(ticker: String?): FuturesLinkMarket {
    val account = AccountStore.activeAccount
    FuturesWalletRestriction.forAccount(account)?.let {
        return FuturesLinkMarket.Refused(it.title, it.message)
    }
    if (account == null || !PerpsStore.supportsTradeForms(account)) {
        return refused("PerpsUnsupportedAccount")
    }
    ConfigStore.perpsRegionAccess.tradeRefusalCode(PERPS_QUOTE_OPEN)?.let { return refused(it) }

    val snapshot = PerpsStore.loadSnapshot()?.await()
    if (snapshot?.tradingAvailability?.isAvailable != true) {
        return refused(snapshot?.tradingAvailability?.reason ?: "PerpsUnavailable")
    }

    val symbols = ticker?.let { if (isGramTicker(it)) GRAM_MARKET_SYMBOLS else listOf(it) }
    val asset = findListedMarket(PerpsStore.assetsById.values, symbols.orEmpty())
        ?: return refused("\$unsupported_deeplink_parameter")
    return when {
        asset.dex in snapshot.unavailableDexs -> refused("PerpsUnavailable")

        asset.isTradingUnavailable ->
            refused(asset.tradingAvailability?.reason ?: "PerpsTradingUnavailable")

        asset.markPrice == null -> refused("PerpsUnavailable")

        snapshot.openPositions.any { it.assetId == asset.id } -> refused("PerpsPositionExists")

        PerpsStore.pendingOperation(account.accountId, asset.id, PERPS_QUOTE_OPEN) != null ->
            refused("PerpsOperationPending")

        else -> FuturesLinkMarket.Open(asset)
    }
}

private fun refused(key: String) = FuturesLinkMarket.Refused(
    LocaleController.getString("Error"),
    LocaleController.getString(key)
)
