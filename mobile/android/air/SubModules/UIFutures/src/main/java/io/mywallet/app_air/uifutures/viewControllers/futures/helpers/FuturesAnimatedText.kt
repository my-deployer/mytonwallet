package io.mywallet.app_air.uifutures.viewControllers.futures.helpers

import io.mywallet.app_air.uicomponents.helpers.FuturesCurrency
import io.mywallet.app_air.uicomponents.widgets.WEvaporateLabel
import io.mywallet.app_air.uicomponents.widgets.balance.WBalanceView
import java.math.BigDecimal
import java.math.RoundingMode

/**
 * Sets a Futures value as token rows set theirs: a value that changes in place, such as after a
 * base currency change, evaporates into the new one, and the first value of a row appears at once
 */
fun WEvaporateLabel.setAnimatedText(text: CharSequence, animated: Boolean) {
    val shown = this.text
    if (shown?.toString() == text.toString()) return
    animateText(text, animated && !shown.isNullOrEmpty())
}

/**
 * A dollar value of Futures for a balance that rolls to a new amount, as the Home balance does: in
 * the base currency with the fraction digits of that currency
 */
fun futuresBalanceConfig(
    usd: Double,
    animated: Boolean,
    rounding: RoundingMode = RoundingMode.HALF_UP,
    decimals: Int = FuturesCurrency.currency.decimalsCount
): WBalanceView.AnimateConfig {
    val currency = FuturesCurrency.currency
    val amount = BigDecimal.valueOf(FuturesCurrency.convert(usd)).setScale(decimals, rounding)
    return WBalanceView.AnimateConfig(
        amount = amount.unscaledValue(),
        decimals = decimals,
        currency = currency.sign,
        animated = animated,
        setInstantly = !animated,
        forceCurrencyToRight = false,
        decimalsCount = decimals,
        rounding = rounding
    )
}
