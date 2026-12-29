package io.mywallet.app_air.uifutures.viewControllers.futuresEdit

import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDepositAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDraftRequest
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuoteRoute
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.stores.BalanceStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.math.BigDecimal
import java.math.BigInteger
import kotlinx.coroutines.CancellationException
import org.json.JSONObject

/** The wallet token a deposit-asset id names, when this wallet lists it. */
internal fun MApiPerpsDepositAsset.walletToken(): MToken? {
    TokenStore.getToken(tokenId)?.let { return it }
    // A route takes the token under the wallet's own ID alone
    if (isRoute) return null
    val chain =
        MBlockchain.entries.firstOrNull { it.name.equals(blockchain, ignoreCase = true) }
            ?: return null
    val parts = tokenId.split(":", limit = 2)
    if (parts.size == 2 && parts[1] == "native") return TokenStore.getToken(chain.nativeTokenId)
    val address = contract ?: parts.getOrNull(1) ?: return null
    return TokenStore.getToken(address, searchMinterAddress = true)
        ?.takeIf { it.chain.equals(chain.name, ignoreCase = true) }
}

/** Arbitrum USDC is already the wallet row of the payment menu. */
internal fun MApiPerpsDepositAsset.isArbitrumUsdc(): Boolean = tokenId == PERPS_PAYMENT_TOKEN_ID

/** Decimal balance of the origin token, or zero when the wallet lists it and holds none. */
internal fun MApiPerpsDepositAsset.balance(accountId: String?): BigDecimal? {
    val token = walletToken() ?: return null
    val units = BalanceStore.getBalances(accountId)?.get(token.tokenId) ?: BigInteger.ZERO
    return BigDecimal(units, token.decimals)
}

/** What the wallet's holding of the token falls short of what the swap of a routed quote takes, or null */
internal fun MApiPerpsQuote.routeShortfall(accountId: String?): FuturesQuoteResult? {
    val route = route ?: return null
    val units = BalanceStore.getBalances(accountId)?.get(route.tokenId) ?: BigInteger.ZERO
    if (route.isCoveredBy(units)) return null
    val balance = BigDecimal(units, route.decimals)
    return FuturesQuoteResult(
        null,
        PERPS_INSUFFICIENT_DEPOSIT,
        errorDetails = JSONObject()
            .put("symbol", route.symbol)
            .put("availableBalance", balance.stripTrailingZeros().toPlainString())
    )
}

internal fun MApiPerpsQuoteRoute.isCoveredBy(units: BigInteger): Boolean {
    val required = amountIn.toBigDecimalOrNull() ?: return false
    return required <= BigDecimal(units, decimals)
}

/** The tokens that can pay for an order, or null when they can't be read */
internal suspend fun loadDepositAssets(accountId: String): List<MApiPerpsDepositAsset>? = try {
    WalletCore.call(ApiMethod.Perps.GetDepositAssets(accountId))
} catch (e: CancellationException) {
    throw e
} catch (_: Throwable) {
    null
}

/**
 * The token as the catalogue has it now, as a route is quoted for what the dollars buy at its price. A token moves to a
 * route when its own deposit is refused, and back.
 */
internal fun MApiPerpsDepositAsset.withRoutePriceOf(
    catalogue: List<MApiPerpsDepositAsset>
): MApiPerpsDepositAsset =
    catalogue.firstOrNull { it.tokenId == tokenId && (isRoute || it.isRoute) } ?: this

/**
 * The token as [quote] takes it. The SDK goes to a route when the token's own deposit is refused, before the form has the
 * catalogue that says so.
 */
internal fun MApiPerpsDepositAsset.asPaidIn(quote: MApiPerpsQuote?): MApiPerpsDepositAsset =
    if (!isRoute && quote?.route?.tokenId == tokenId) copy(sources = listOf(ROUTE_SOURCE)) else this

private const val ROUTE_SOURCE = "route"

/** The price of a route's token, which each refresh of the quote reads first */
internal class FuturesRoutePrice {
    /** The last read failed, so a quote at the price the form has would take a wrong amount of the token */
    var isOutdated = false
        private set

    /** Returns whether there is a current price to quote at */
    suspend fun refresh(
        load: suspend () -> List<MApiPerpsDepositAsset>?,
        onLoad: (List<MApiPerpsDepositAsset>) -> Unit
    ): Boolean {
        val catalogue = load()
        isOutdated = catalogue == null
        catalogue?.let(onLoad)
        return catalogue != null
    }
}

/**
 * Prepares an order paid through a route at the token's current price, as its swap is quoted for what the dollars buy
 * of it. Without that price there is no quote, as an old one would take a wrong amount of the token.
 */
internal suspend fun prepareRoutedQuote(
    accountId: String,
    draft: MApiPerpsDraftRequest,
    loadsFunding: Boolean = true,
    confirmedQuoteId: String? = null
): Pair<MApiPerpsDraftRequest, FuturesQuoteResult> {
    val priced = draft.withRoutePriceOf(loadDepositAssets(accountId).orEmpty())
        ?: return draft to FuturesQuoteResult(null, "PerpsUnavailable")
    return priced to prepareFuturesQuote(accountId, priced, loadsFunding, confirmedQuoteId)
}

/** Null once the catalogue has no such token or no price for it */
internal fun MApiPerpsDraftRequest.withRoutePriceOf(
    catalogue: List<MApiPerpsDepositAsset>
): MApiPerpsDraftRequest? {
    val deposit = depositFrom ?: return null
    val asset = catalogue.firstOrNull {
        it.isRoute && it.tokenId == deposit.tokenId && it.priceUsd > 0
    } ?: return null
    return copy(depositFrom = deposit.copy(priceUsd = asset.priceUsd))
}

/** The token that holds the funds of a stopped order, once the catalogue has it with a price and the wallet holds it */
internal fun List<MApiPerpsDepositAsset>.findFunds(
    tokenId: String,
    balance: (MApiPerpsDepositAsset) -> BigDecimal?
): MApiPerpsDepositAsset? = firstOrNull { it.tokenId == tokenId && it.priceUsd > 0 }
    ?.takeIf { (balance(it)?.signum() ?: 0) > 0 }

/**
 * Without the tokens that have to be swapped first and that the wallet holds none of. Most of the catalogue is such
 * tokens, so they go before anything is computed for them.
 */
internal fun List<MApiPerpsDepositAsset>.withoutEmptyRoutes(
    accountId: String?
): List<MApiPerpsDepositAsset> {
    val balances = BalanceStore.getBalances(accountId).orEmpty()
    return filter { !it.isRoute || (balances[it.tokenId] ?: BigInteger.ZERO).signum() > 0 }
}

/**
 * The wallet's token an order can take that is worth the most, when it is worth more than the [usdc]
 * that pays otherwise, from the wallet or the Futures balance; the wallet's own USDC row is not
 * among them. A token that has to be swapped first is one only where nothing pays directly.
 */
internal fun List<MApiPerpsDepositAsset>.findLargerThanUsdc(
    accountId: String?,
    usdc: BigDecimal
): MApiPerpsDepositAsset? {
    val sources = largestSources(accountId)
    sources.direct?.let { if (it.value > usdc) return it.deposit }
    return sources.routed?.deposit?.takeIf { usdc.signum() <= 0 }
}

/** The wallet's tokens worth the most: one that pays directly and one that has to be swapped first */
internal class FuturesWalletSources(
    val direct: FuturesFundingSource?,
    val routed: FuturesFundingSource?
)

internal fun List<MApiPerpsDepositAsset>.largestSources(accountId: String?): FuturesWalletSources {
    val (routed, direct) = withoutEmptyRoutes(accountId)
        .filterNot { it.isArbitrumUsdc() }
        .map { FuturesFundingSource(it.valueUsd(accountId), it) }
        .filter { it.value.signum() > 0 }
        .partition { it.isRoute }
    return FuturesWalletSources(direct.maxByOrNull { it.value }, routed.maxByOrNull { it.value })
}

/** Dollar value used to sort the payment menu. The wallet price wins over the catalogue price. */
internal fun MApiPerpsDepositAsset.valueUsd(accountId: String?): BigDecimal {
    val holding = balance(accountId) ?: BigDecimal.ZERO
    val listed = walletToken()?.priceUsd ?: 0.0
    val price = if (listed > 0) listed else priceUsd
    if (price <= 0) return BigDecimal.ZERO
    return holding.multiply(BigDecimal.valueOf(price))
}
