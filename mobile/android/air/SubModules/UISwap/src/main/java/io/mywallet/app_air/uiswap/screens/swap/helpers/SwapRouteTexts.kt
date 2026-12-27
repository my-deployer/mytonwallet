package io.mywallet.app_air.uiswap.screens.swap.helpers

import io.mywallet.app_air.uiswap.screens.swap.cexProviderName
import io.mywallet.app_air.walletbasecontext.utils.smartDecimalsCount
import io.mywallet.app_air.walletbasecontext.utils.toString
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.math.RoundingMode

/** The names of the DEX routers a quote labels */
private val ROUTER_NAMES = mapOf(
    "dedust-router-v2" to "DeDust",
    "omniston" to "Omniston",
    "jupiter" to "Jupiter",
    "uniswap" to "Uniswap",
    "lifi" to "LI.FI",
    "layerzero" to "LayerZero"
)

// What an amount reads as while amounts are hidden, as on iOS and Classic
private const val HIDDEN_AMOUNT = "***"

/** What a swap route's screens write of it: its path, its hops and venues, and its amounts */
object SwapRouteTexts {
    /**
     * A decimal amount and the symbol of its token, such as "1,250.5 GRAM", with the decimals the amount has, or a mask
     * and the symbol while amounts are hidden, such as "*** GRAM"
     */
    fun amount(amount: String, symbol: String, isHidden: Boolean = false): String {
        if (isHidden) return "$HIDDEN_AMOUNT $symbol".trimEnd()
        val value = amount.toBigDecimalOrNull()?.stripTrailingZeros()
            ?: return listOf(amount, symbol).filter { it.isNotEmpty() }.joinToString(" ")
        val decimals = value.scale().coerceAtLeast(0)
        val units = value.movePointRight(decimals).toBigInteger()
        return units.toString(
            decimals = decimals,
            currency = symbol,
            currencyDecimals = units.smartDecimalsCount(decimals),
            showPositiveSign = false,
            rounding = RoundingMode.DOWN
        )
    }

    /** The symbols of a route's tokens in the order it swaps them, such as "DUST → TON → GRAM" */
    fun path(symbols: List<String>): String = symbols.joinToString(" → ")

    /** A hop's pair, such as "DUST → TON" */
    fun pair(from: String, to: String): String = "$from → $to"

    /**
     * The name of the venue a swap goes through: the exchange of a CEX swap, the router of a DEX one. A router this
     * build doesn't know is named as it is labelled, and a DEX swap that names none has no venue to show.
     */
    fun venue(route: String?, label: String?, providerName: String? = null): String? {
        if (route == "cex") return cexProviderName(label, providerName)
        if (label.isNullOrEmpty()) return null
        return ROUTER_NAMES[label] ?: label
    }

    /** Empty for a token the app doesn't know */
    fun symbol(tokenId: String): String = TokenStore.getToken(tokenId)?.symbol.orEmpty()

    /** Amounts of native coins by chain, such as the network fees of a route's hops, each with its coin's symbol */
    fun nativeAmounts(amounts: Map<String, String>): String = amounts.entries.joinToString(", ") {
        val symbol = MBlockchain.valueOfOrNull(it.key)?.nativeTokenId?.let(::symbol).orEmpty()
        amount(it.value, symbol)
    }
}
