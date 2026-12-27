package io.mywallet.app_air.walletcore.moshi

import com.squareup.moshi.JsonAdapter
import com.squareup.moshi.JsonClass
import com.squareup.moshi.JsonDataException
import com.squareup.moshi.JsonReader
import com.squareup.moshi.JsonWriter
import com.squareup.moshi.Moshi
import com.squareup.moshi.Types
import io.mywallet.app_air.walletbasecontext.logger.Logger
import java.lang.reflect.Type

/**
 * A Futures order paid by a token that first swaps to the native coin of its chain: one operation from the swap to the
 * position
 */
const val OPERATION_KIND_FUTURES_ROUTE_ORDER = "futuresRouteOrder"

/** The secret reads of a routed order: its swap, then preparing its deposit, signing it and signing the trade */
const val FUTURES_ROUTE_ORDER_SECRET_READS = SWAP_ROUTE_HOP_SECRET_READS + 5

/**
 * The swap that precedes the deposit of a routed open or increase. The quote's own `swapDeposit` is the deposit of what
 * this swap is quoted to leave for the order.
 */
@JsonClass(generateAdapter = true)
data class MApiPerpsQuoteRoute(
    /** The token the user pays with, and what the swap takes of it */
    val tokenId: String,
    val symbol: String,
    val decimals: Int,
    val amountIn: String,
    /** The swap as the SDK sent it, which `futuresRouteOrderStart` takes back unchanged */
    val quote: Map<String, Any?>,
    val minimum: Minimum? = null
) {
    /** The order at the least the swap may deliver. Present on a review. */
    @JsonClass(generateAdapter = true)
    data class Minimum(
        /** USDC the deposit credits, which the order is held to: for less it is not sent */
        val depositAmount: String,
        val orderSize: String? = null,
        val notional: String? = null,
        val collateral: String? = null
    )

    /** The native coin the swap is quoted to deliver, decimal */
    val toAmount: String?
        get() = quote["toAmount"] as? String

    /** The native coin that stays in the wallet for gas: what the swap delivers over what the order spends */
    val gasReserve: String?
        get() {
            val delivered = toAmount?.toBigDecimalOrNull() ?: return null
            val spent = (quote["spendAmount"] as? String)?.toBigDecimalOrNull() ?: return null
            return (delivered - spent).takeIf { it.signum() > 0 }
                ?.stripTrailingZeros()?.toPlainString()
        }

    /** The network fee of the swap on [chain], decimal, in its native coin */
    fun networkFee(chain: String): String? =
        (quote["networkFeeByChain"] as? Map<*, *>)?.get(chain) as? String
}

private const val SWAP_STEP = "swap"

/** The secret reads of the steps a routed order has left. Its deposit and its trade are authorized together. */
val MApiOperation.routeOrderSecretReads: Int
    get() = if (stepState(SWAP_STEP) == OPERATION_STEP_DONE) {
        FUTURES_ROUTE_ORDER_SECRET_READS - SWAP_ROUTE_HOP_SECRET_READS
    } else {
        FUTURES_ROUTE_ORDER_SECRET_READS
    }

/** The order `futuresRouteOrderStart` sends once the swap delivered */
@JsonClass(generateAdapter = true)
data class MApiFuturesRouteOrderRequest(
    /** `open` or `increase` */
    val kind: String,
    val assetId: String,
    val side: MApiPerpsSide,
    val leverage: Int,
    /** The market price the review showed, which the order is held to within the review tolerance */
    val price: String,
    /** The least USDC the deposit must credit for the order to be sent */
    val minAmount: String? = null,
    /** The size of the order at that least deposit */
    val orderSize: String? = null,
    /** What an increase adds to, which the position must still have when the swap starts */
    val previousCollateral: String? = null,
    /** The size of that position, which its least size in the review counts on */
    val previousSize: String? = null,
    val slippage: Double? = null
)

/** The market price a routed order is held to, which its review shows */
val MApiPerpsQuote.routeOrderPrice: String
    get() = referencePrice ?: markPrice

/**
 * Whether a renewed quote takes no more of the token and promises no less than the [reviewed] one, so its confirmation
 * can go on. Quotes without a route have no such terms.
 */
fun MApiPerpsQuote.keepsRouteTermsOf(reviewed: MApiPerpsQuote): Boolean {
    if (listOf(this, reviewed).none { it.route != null || it.hasUnreadableRoute }) return true
    val before = reviewed.route ?: return false
    val after = route ?: return false
    val spent = before.amountIn.toBigDecimalOrNull() ?: return false
    val spends = after.amountIn.toBigDecimalOrNull() ?: return false
    val promised = before.minimum ?: return false
    val promises = after.minimum ?: return false
    return before.tokenId == after.tokenId && spends <= spent &&
        promised.depositAmount.isKeptBy(promises.depositAmount) &&
        isOptionalKept(promised.orderSize, promises.orderSize) &&
        isOptionalKept(promised.notional, promises.notional) &&
        isOptionalKept(promised.collateral, promises.collateral)
}

private fun isOptionalKept(promised: String?, promises: String?): Boolean =
    promised == null || promised.isKeptBy(promises)

private fun String.isKeptBy(promises: String?): Boolean {
    val least = toBigDecimalOrNull() ?: return false
    return promises?.toBigDecimalOrNull()?.let { it >= least } == true
}

/** What starts the order the user reviewed, for no less than the least the review showed */
fun MApiPerpsQuote.toRouteOrderRequest(route: MApiPerpsQuoteRoute) = MApiFuturesRouteOrderRequest(
    kind = kind,
    assetId = assetId,
    side = side,
    leverage = leverage,
    price = routeOrderPrice,
    minAmount = route.minimum?.depositAmount,
    orderSize = route.minimum?.orderSize,
    previousCollateral = previousCollateral.takeIf { kind == PERPS_QUOTE_INCREASE },
    previousSize = previousSize.takeIf { kind == PERPS_QUOTE_INCREASE },
    slippage = slippage
)

/**
 * The fields of a [OPERATION_KIND_FUTURES_ROUTE_ORDER] operation. The funds of one that stopped before its deposit are in
 * [MApiSwapRouteOperation.Route.to] once the swap delivered, or still in [MApiSwapRouteOperation.Route.from].
 */
class MApiFuturesRouteOrder(
    val route: MApiSwapRouteOperation.Route,
    val order: Order,
    /** The [OPERATION_KIND_PERPS_ORDER] record that took the order over once it was built */
    val orderId: String?
) {
    @JsonClass(generateAdapter = true)
    data class Order(
        /** `open` or `increase` */
        val kind: String,
        val assetId: String,
        val side: MApiPerpsSide,
        val leverage: Int,
        /** What the order spends of the native coin, once the swap delivered */
        val fromAmount: String? = null,
        /** USDC the order puts in the position, once its deposit is quoted */
        val amount: String? = null,
        /** What the order did, once it traded */
        val result: MApiOperation.Order.Result? = null
    )
}

/** Null for another kind, and for an order whose fields don't read, which costs its own banner and not the screen */
val MApiOperation.futuresRouteOrder: MApiFuturesRouteOrder?
    get() {
        if (kind != OPERATION_KIND_FUTURES_ROUTE_ORDER) return null
        val route = decodedField("route") {
            decodeRouteField<MApiSwapRouteOperation.Route>(
                it,
                MApiSwapRouteOperation.Route::class.java
            )
        } ?: return null
        val order = decodedField("order") {
            decodeRouteField<MApiFuturesRouteOrder.Order>(
                it,
                MApiFuturesRouteOrder.Order::class.java
            )
        } ?: return null
        return MApiFuturesRouteOrder(route, order, fields["orderId"] as? String)
    }

/** The routed order that a [OPERATION_KIND_PERPS_ORDER] record belongs to, which shows in its place */
val MApiOperation.routeOperationId: String?
    get() = ((fields["order"] as? Map<*, *>)?.get("route") as? Map<*, *>)
        ?.get("operationId") as? String

/**
 * Reads the route of an [MApiPerpsQuote] apart from the rest, so a route this build can't read leaves a quote that
 * [MApiPerpsQuote.hasUnreadableRoute] and not one that passes for a direct deposit
 */
object PerpsQuoteRouteAdapterFactory : JsonAdapter.Factory {
    override fun create(type: Type, annotations: Set<Annotation>, moshi: Moshi): JsonAdapter<*>? {
        if (annotations.isNotEmpty() || Types.getRawType(type) != MApiPerpsQuote::class.java) {
            return null
        }
        val delegate = moshi.nextAdapter<MApiPerpsQuote>(this, type, annotations)
        val routeAdapter = moshi.adapter(MApiPerpsQuoteRoute::class.java)
        return object : JsonAdapter<MApiPerpsQuote>() {
            override fun fromJson(reader: JsonReader): MApiPerpsQuote? {
                val value = reader.readJsonValue()
                val quote = delegate.fromJsonValue(value) ?: return null
                val rawRoute = (value as? Map<*, *>)?.get("route") ?: return quote
                val route = try {
                    routeAdapter.fromJsonValue(rawRoute)
                } catch (e: JsonDataException) {
                    Logger.e(Logger.LogTag.WALLET_CORE, "Unreadable Futures route: ${e.message}")
                    null
                }
                return quote.copy(route = route, hasUnreadableRoute = route == null)
            }

            override fun toJson(writer: JsonWriter, value: MApiPerpsQuote?) {
                delegate.toJson(writer, value)
            }
        }
    }
}
