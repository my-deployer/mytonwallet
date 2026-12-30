package io.mywallet.app_air.walletcore.moshi

import com.squareup.moshi.JsonClass
import com.squareup.moshi.JsonDataException
import com.squareup.moshi.Moshi
import com.squareup.moshi.Types
import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.app_air.walletcore.WalletCore
import java.io.IOException
import java.lang.reflect.Type
import java.math.BigDecimal
import org.json.JSONObject

/** A swap no provider quotes as a pair, made as hops through native coins, one step per hop */
const val OPERATION_KIND_SWAP_ROUTE = "swapRoute"

/** The secret reads of one hop, as of any swap: the backend auth token, the signature and the submit */
const val SWAP_ROUTE_HOP_SECRET_READS = 3

/** A pair `swapRouteEstimate` quotes as a route, by the amount it sells */
@JsonClass(generateAdapter = true)
data class MApiSwapRouteEstimateRequest(
    val from: String,
    val to: String,
    /** Decimal */
    val fromAmount: String,
    val slippage: Float,
    /** The wallet's native coins by chain, decimal, which pay a later hop's gas before the route keeps a reserve for it */
    val nativeBalances: Map<String, String>? = null
)

/**
 * A route the backend quoted: [raw] as the SDK sent it, which `swapRouteStart` takes back unchanged, so the fields this
 * version doesn't read reach the start too, and [value], what the swap form shows of it
 */
class MApiSwapRouteQuote(val raw: JSONObject, val value: Value) {
    @JsonClass(generateAdapter = true)
    data class Value(
        val fromAmount: BigDecimal,
        val toAmount: BigDecimal,
        /** The least the route may deliver: the quoted output less the slippage, which its hops share */
        val toMinAmount: BigDecimal,
        val impact: Double,
        /** A hop's venue values its output above its input, so `impact` is no loss */
        val isRateAboveMarket: Boolean? = null,
        /** The network fees of the hops by the chain they are paid on, decimal, in its native coin */
        val networkFeeByChain: Map<String, String> = emptyMap(),
        /** The native coin the route leaves on each chain in the middle of it, decimal */
        val gasReserves: Map<String, String> = emptyMap(),
        val hops: List<Hop>,
        /** Tester-only diagnostics of the route search from the backend `debug` field */
        val debug: MApiSwapEstimateDebug? = null
    )

    @JsonClass(generateAdapter = true)
    data class Hop(val from: String, val to: String, val estimate: Estimate)

    /** The hop's own quote, of a DEX or of an exchange, as far as the form shows it */
    @JsonClass(generateAdapter = true)
    data class Estimate(
        /** `dex` or `cex` */
        val route: String,
        /** Decimal, in the native coin of the hop's chain */
        val networkFee: String? = null,
        val realNetworkFee: String? = null,
        val dexRouterLabel: String? = null,
        val cexLabel: String? = null,
        val providerName: String? = null,
        val termsOfUseUrl: String? = null,
        val privacyPolicyUrl: String? = null,
        val amlKycPolicyUrl: String? = null
    ) {
        val isCex: Boolean
            get() = route == "cex"
    }

    /** The secret reads the route may take, each hop as many as a swap */
    val secretReads: Int
        get() = value.hops.size * SWAP_ROUTE_HOP_SECRET_READS

    /**
     * The exchange a hop goes through, whichever venue the first hop takes, whose terms the user accepts as for any swap
     * on it
     */
    val exchange: MApiSwapCexEstimateResponse?
        get() = value.hops.firstOrNull { it.estimate.isCex }?.estimate?.let {
            MApiSwapCexEstimateResponse(
                route = it.route,
                cexLabel = it.cexLabel,
                providerName = it.providerName,
                termsOfUseUrl = it.termsOfUseUrl,
                privacyPolicyUrl = it.privacyPolicyUrl,
                amlKycPolicyUrl = it.amlKycPolicyUrl
            )
        }

    /**
     * The route with [fee], decimal in the native coin of [chain], among its fees by chain, as of an exchange deposit its
     * first hop makes: the wallet prices that one itself, and the backend counts the fees of DEX hops alone. The start
     * takes [raw] as it was.
     */
    fun withNetworkFee(chain: String, fee: BigDecimal): MApiSwapRouteQuote {
        val total = (value.networkFeeByChain[chain]?.toBigDecimalOrNull() ?: BigDecimal.ZERO) + fee
        return MApiSwapRouteQuote(
            raw,
            value.copy(
                networkFeeByChain = value.networkFeeByChain +
                    (chain to total.stripTrailingZeros().toPlainString())
            )
        )
    }

    companion object {
        /** Null for a quote this version can't read, which leaves the pair unquoted */
        fun parse(raw: JSONObject, moshi: Moshi = WalletCore.moshi): MApiSwapRouteQuote? {
            val value = try {
                moshi.adapter(Value::class.java).fromJson(raw.toString())
            } catch (e: IOException) {
                Logger.e(Logger.LogTag.SWAP, "Unreadable swap route quote: ${e.message}")
                null
            } catch (e: JsonDataException) {
                Logger.e(Logger.LogTag.SWAP, "Unreadable swap route quote: ${e.message}")
                null
            }
            return value?.let { MApiSwapRouteQuote(raw, it) }
        }
    }
}

/**
 * The fields of a [OPERATION_KIND_SWAP_ROUTE] operation: the route as the user confirmed it, and its hops, which fill in
 * what each swapped and delivered as it goes. The funds of a route that stopped are where the last hop that delivered
 * left them, or still in [Route.from] when none did.
 */
class MApiSwapRouteOperation(val route: Route, val hops: List<Hop>) {
    @JsonClass(generateAdapter = true)
    data class Token(
        val tokenId: String,
        /** Empty for a token the app doesn't know */
        val symbol: String = ""
    )

    @JsonClass(generateAdapter = true)
    data class Route(
        val from: Token,
        val to: Token,
        /** Decimal amounts, as quoted */
        val fromAmount: String,
        val toAmount: String,
        val toMinAmount: String,
        /** What reached the wallet once it completed */
        val receivedAmount: String? = null
    )

    @JsonClass(generateAdapter = true)
    data class Hop(
        val from: Token,
        val to: Token,
        /** What the hop swaps, once the hop before it delivered */
        val fromAmount: String? = null,
        /** What the hop delivered */
        val toAmount: String? = null,
        /** The venue the hop was built for, `dex` or `cex`, and its label */
        val route: String? = null,
        val label: String? = null
    )
}

/** Null for another kind, and for a route whose fields don't read, which costs its own banner and not the screen */
val MApiOperation.swapRoute: MApiSwapRouteOperation?
    get() {
        if (kind != OPERATION_KIND_SWAP_ROUTE) return null
        val route = decodedField("route") {
            decodeRouteField<MApiSwapRouteOperation.Route>(
                it,
                MApiSwapRouteOperation.Route::class.java
            )
        } ?: return null
        val hops = decodedField("hops") {
            decodeRouteField<List<MApiSwapRouteOperation.Hop>>(
                it,
                Types.newParameterizedType(List::class.java, MApiSwapRouteOperation.Hop::class.java)
            )
        } ?: return null
        return MApiSwapRouteOperation(route, hops)
    }

private val routeFieldsMoshi: Moshi by lazy { Moshi.Builder().build() }

internal fun <T> MApiOperation.decodeRouteField(value: Any, type: Type): T? = try {
    routeFieldsMoshi.adapter<T>(type).fromJsonValue(value)
} catch (e: JsonDataException) {
    Logger.e(Logger.LogTag.WALLET_CORE, "Operation $id ($kind) has a malformed field: ${e.message}")
    null
}
