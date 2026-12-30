package io.mywallet.app_air.uiswap.screens.swap.helpers

import io.mywallet.app_air.uiswap.screens.swap.models.SwapEstimateResponse
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.utils.boldSubstring

/** The warning about a rate far from the market: a bold headline with the side and the size, then the advice */
internal fun SwapEstimateResponse.rateWarningMessage(): CharSequence {
    val values = listOf(Pair("%value%", rateGapFmt))
    val headline = if (isRateAboveMarket) {
        LocaleController.getStringWithKeyValues("The exchange rate is above market value!", values)
    } else {
        LocaleController.getStringWithKeyValues("The exchange rate is below market value!", values)
    }
    val advice = if (isRateAboveMarket) {
        LocaleController.getString(
            "The price of one of the tokens may be wrong. Make sure that both tokens are genuine."
        )
    } else {
        LocaleController.getString(
            "We do not recommend to perform an exchange, try to specify a lower amount."
        )
    }
    return "$headline\n$advice".boldSubstring(headline)
}
