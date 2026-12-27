package io.mywallet.app_air.uifutures.viewControllers.futuresEdit

import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.MIN_HYPERLIQUID_BALANCE
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDepositAsset
import java.math.BigDecimal

/**
 * What pays for an edit, worth [value] dollars: the token of [deposit], or with none USDC, from the
 * Futures balance or the wallet
 */
internal data class FuturesFundingSource(
    val value: BigDecimal,
    val deposit: MApiPerpsDepositAsset? = null,
    val isFromBalance: Boolean = false
) {
    /** The token has to be swapped first */
    val isRoute: Boolean
        get() = deposit?.isRoute == true
}

/** The USDC that pays with no exchange: on the Futures balance and in the wallet on Arbitrum */
internal data class FuturesUsdc(val balance: BigDecimal, val wallet: BigDecimal)

// Room for the fees of the order, the bridge and the network, over the dollars an edit adds
private val FEE_FACTOR = BigDecimal("1.05")
private val FEE_DOLLARS = BigDecimal.ONE

/**
 * What pays for an edit by default: the Futures balance, first among equals since it crosses no bridge, the wallet's
 * USDC or the [direct] token, whichever is worth the most. The [routed] token pays where the others hold nothing, or
 * less than [required], the dollars the edit adds.
 */
internal fun findLargestFundingSource(
    usdc: FuturesUsdc,
    direct: FuturesFundingSource?,
    routed: FuturesFundingSource?,
    required: BigDecimal
): FuturesFundingSource {
    val isBalance = usdc.balance.signum() > 0 && usdc.balance >= usdc.wallet
    val largest = direct?.takeIf { it.value > usdc.balance.max(usdc.wallet) }
        ?: FuturesFundingSource(usdc.balance.max(usdc.wallet), isFromBalance = isBalance)
    routed ?: return largest
    if (largest.value < required && largest.value < routed.value) return routed
    val isWalletEmpty = usdc.wallet.signum() <= 0 && direct == null
    return if (isWalletEmpty && usdc.balance <= MIN_HYPERLIQUID_BALANCE) routed else largest
}

/**
 * The source that takes over from this one by itself once the amount has changed, or `null` while
 * this one stays, as it does as long as it is USDC and covers [required], the dollars the edit adds.
 * USDC that has come in since [picked] takes over once it covers them. A source that holds too
 * little gives way to the [largest] one if that covers them.
 */
internal fun FuturesFundingSource.sourceForIncrease(
    required: BigDecimal,
    usdc: FuturesUsdc,
    picked: FuturesUsdc,
    largest: FuturesFundingSource
): FuturesFundingSource? {
    val isCovered = value >= required
    if (isCovered && deposit == null) return null

    val requiredWithFees = required.multiply(FEE_FACTOR).add(FEE_DOLLARS)
    return when {
        usdc.balance > picked.balance && usdc.balance >= requiredWithFees ->
            FuturesFundingSource(usdc.balance, isFromBalance = true)

        usdc.wallet > picked.wallet && usdc.wallet >= requiredWithFees ->
            FuturesFundingSource(usdc.wallet)

        // A token that has to be swapped first pays only while the others don't cover the change
        largest.isRoute != isRoute -> largest

        !isCovered && largest.value >= requiredWithFees -> largest

        else -> null
    }
}
