package io.mywallet.app_air.uifutures.viewControllers.futuresEdit

import android.graphics.Typeface
import android.text.Spannable
import android.text.SpannableString
import android.text.style.StyleSpan
import io.mywallet.app_air.uicomponents.helpers.toFuturesMinimumString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.budgetEstimate
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.isolateInRtl
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toFuturesFeeString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toFuturesTokenEstimate
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.wrapLtrInRtl
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.FuturesFundsHint
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.FUTURES_ROUTE_ORDER_SECRET_READS
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDepositAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDraftRequest
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFundingRequirements
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote
import io.mywallet.app_air.walletcore.moshi.PERPS_FUNDING_BALANCE
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.moshi.isPerpsSwapFunding
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.math.BigDecimal
import java.math.RoundingMode
import kotlinx.coroutines.CancellationException
import org.json.JSONObject

internal const val PERPS_INSUFFICIENT_DEPOSIT = "PerpsInsufficientDeposit"
private const val PERPS_ORDER_TOO_SMALL = "PerpsOrderTooSmall"

// The smallest order value Hyperliquid accepts
private const val PERPS_MIN_ORDER_VALUE_USD = 10.0

/**
 * A reviewed order quote, or the SDK's validation code when the draft cannot be ordered; with
 * the Arbitrum funding it misses, when that is why.
 */
data class FuturesQuoteResult(
    val quote: MApiPerpsQuote?,
    val error: String?,
    val funding: MApiPerpsFundingRequirements? = null,
    val errorDetails: JSONObject? = null
) {
    val needsBook: Boolean
        get() = error == "PerpsBookUnavailable" || error == "Insufficient liquidity" ||
            error == "PerpsOrderSizeRounding"

    val isDepositShortfall: Boolean
        get() = error == PERPS_INSUFFICIENT_DEPOSIT
}

internal fun FuturesQuoteResult.getDepositBuyToken(
    deposit: MApiPerpsDepositAsset?,
    accountId: String?
): MToken? {
    if (!isDepositShortfall || AccountStore.accountById(accountId)?.supportsSwap != true) {
        return null
    }
    val feeTokenId = errorDetails?.optString("feeTokenId").orEmpty()
    val token = if (feeTokenId.isEmpty()) {
        deposit?.walletToken()
    } else {
        TokenStore.getToken(
            feeTokenId
        )
    }
    return token?.takeIf {
        TokenStore.swapAssetsMap?.containsKey(it.tokenId) ==
            true
    }
}

/** Display only; Review needs [prepareFuturesQuote]. */
internal suspend fun previewFuturesQuote(
    accountId: String?,
    draft: MApiPerpsDraftRequest
): FuturesQuoteResult = loadFuturesQuote(accountId, draft) {
    ApiMethod.Perps.PreviewOrder(it, draft)
}

internal suspend fun prepareFuturesQuote(
    accountId: String?,
    draft: MApiPerpsDraftRequest,
    loadsFunding: Boolean = true,
    confirmedQuoteId: String? = null
): FuturesQuoteResult = loadFuturesQuote(accountId, draft, loadsFunding) {
    ApiMethod.Perps.PrepareOrder(it, draft, confirmedQuoteId)
}

private suspend fun loadFuturesQuote(
    accountId: String?,
    draft: MApiPerpsDraftRequest,
    loadsFunding: Boolean = true,
    method: (String) -> ApiMethod<MApiPerpsQuote>
): FuturesQuoteResult {
    accountId ?: return FuturesQuoteResult(null, PERPS_QUOTE_FAILED)
    return try {
        val quote = WalletCore.call(method(accountId))
        FuturesQuoteResult(quote, null, quote.fundingRequirements)
    } catch (e: CancellationException) {
        throw e
    } catch (e: JSWebViewBridge.ApiError) {
        val error = e.thrownMessage ?: PERPS_QUOTE_FAILED
        val funding = if (loadsFunding && draft.marginTopUp != true &&
            error.startsWith("PerpsInsufficient") &&
            error != PERPS_INSUFFICIENT_DEPOSIT
        ) {
            loadFuturesFunding(accountId, draft)
        } else {
            null
        }
        FuturesQuoteResult(null, error, funding, perpsErrorDetails(e.raw))
    } catch (_: Throwable) {
        FuturesQuoteResult(null, PERPS_QUOTE_FAILED)
    }
}

/** What the draft needs on Arbitrum; `null` when it cannot be checked. */
internal suspend fun loadFuturesFunding(
    accountId: String?,
    draft: MApiPerpsDraftRequest
): MApiPerpsFundingRequirements? {
    accountId ?: return null
    return try {
        WalletCore.call(ApiMethod.Perps.GetFundingRequirements(accountId, draft))
    } catch (e: CancellationException) {
        throw e
    } catch (_: Throwable) {
        null
    }
}

/** The funding banner for missing USDC, ETH for the fee, or both, as on iOS. */
internal fun MApiPerpsFundingRequirements.toFundsHint(isEditing: Boolean): FuturesFundsHint? {
    val usdc = fundingUsdc()
    val eth = requiredEth.toFundingAmount()
    val hasNoWalletFunds = !isEditing && usdcBalance?.toBigDecimalOrNull()?.signum() == 0 &&
        ethBalance?.toBigDecimalOrNull()?.signum() == 0
    return when {
        needsUsdc && needsEth -> FuturesFundsHint(
            title = LocaleController.getString("PerpsFundingMissingTitle"),
            message = LocaleController.getStringWithKeyValues(
                "\$perps_funding_missing",
                listOf("%minUSDC%" to usdc, "%feeETH%" to eth)
            ),
            buttonTitle = LocaleController.getString("Not Enough Funds"),
            tokenId = PERPS_PAYMENT_TOKEN_ID,
            buyUsdc = buyUsdc
        )

        needsUsdc -> FuturesFundsHint(
            title = if (hasNoWalletFunds) {
                LocaleController.getString("PerpsFundingMissingTitle")
            } else {
                LocaleController.getStringWithKeyValues(
                    "\$not_enough_symbol_lowercase",
                    listOf("%symbol%" to futuresPaymentSymbol)
                )
            },
            message = LocaleController.getStringWithKeyValues(
                if (isEditing) "\$perps_funding_usdc_increase" else "\$perps_funding_usdc",
                listOf("%minUSDC%" to usdc)
            ),
            buttonTitle = if (hasNoWalletFunds) {
                LocaleController.getString("Not Enough Funds")
            } else {
                notEnoughText(futuresPaymentSymbol)
            },
            tokenId = PERPS_PAYMENT_TOKEN_ID,
            buyUsdc = buyUsdc,
            action = if (hasNoWalletFunds && buyUsdc == null) {
                FuturesFundsHint.Action.RECEIVE
            } else {
                FuturesFundsHint.Action.BUY
            }
        )

        needsEth -> FuturesFundsHint(
            title = LocaleController.getString("PerpsFundingGasTitle"),
            message = LocaleController.getStringWithKeyValues(
                "\$perps_funding_gas",
                listOf(
                    "%feeETH%" to eth,
                    "%feeFiat%" to
                        wrapLtrInRtl(
                            requiredEthUsd.toDoubleOrNull()?.toFuturesFeeString().orEmpty()
                        )
                )
            ),
            buttonTitle = notEnoughText(feeTokenSymbol),
            tokenId = MBlockchain.arbitrum.nativeTokenId
        )

        else -> null
    }
}

internal fun MApiPerpsQuote.formatOrderFee(): String? {
    val isBridged = funding != PERPS_FUNDING_BALANCE && !isPerpsSwapFunding(funding)
    val fee = estimatedFees?.let { if (isBridged) it.total else it.trading }
        ?: bridgeFee.takeIf { isBridged && estimatedFees == null }
    return fee?.toDoubleOrNull()?.toFuturesFeeString()
}

/**
 * The secret reads the confirmation covers past the first: those of a routed order, or the swap history proof and the
 * origin transfer of a deposit
 */
internal val MApiPerpsQuote.extraAuthUsages: Int
    get() = when {
        route != null -> FUTURES_ROUTE_ORDER_SECRET_READS - 1
        swapDeposit != null -> 2
        else -> 0
    }

/** `null` when the quote deposits nothing. With [shouldRoundUsdc], a fee in USDC reads as the order form shows it. */
internal fun MApiPerpsQuote.networkFeeText(shouldRoundUsdc: Boolean = false): String? {
    openPayment?.networkFee?.let {
        return if (shouldRoundUsdc) it.formText else it.amount.toFuturesTokenEstimate(it.symbol)
    }
    routeNetworkFee()?.let { return it }
    originNetworkFee?.let { return it.amount.toFuturesTokenEstimate(it.symbol) }
    estimatedNetworkFeeUsdc?.let {
        return if (shouldRoundUsdc) it.budgetEstimate("USDC") else it.toFuturesTokenEstimate("USDC")
    }
    estimatedNetworkFeeUsd?.toDoubleOrNull()?.let { return it.toFuturesFeeString() }
    estimatedNetworkFeeEth?.takeIf { it.toBigDecimalOrNull() != null }?.let {
        return it.toFuturesTokenEstimate(feeTokenSymbol)
    }
    val isDeposit = funding != PERPS_FUNDING_BALANCE && !isPerpsSwapFunding(funding) &&
        receiveStatus != PERPS_RECEIVE_PENDING &&
        (paymentAmount.toDoubleOrNull() ?: 0.0) > 0
    return if (isDeposit) "—" else null
}

/** What the swap and the deposit of an order paid through a route cost together, both in the native coin */
internal fun MApiPerpsQuote.routeNetworkFee(): String? {
    val deposit = swapDeposit ?: return null
    val swapFee = route?.networkFee(deposit.blockchain)?.toBigDecimalOrNull() ?: return null
    val depositFee = (originNetworkFee?.amount ?: estimatedNetworkFeeEth)?.toBigDecimalOrNull()
    return (swapFee + (depositFee ?: BigDecimal.ZERO)).toPlainString()
        .toFuturesTokenEstimate(deposit.symbol)
}

/**
 * The order form reads a network fee in USDC to the cent, as the payment beside it, and one in another token to five
 * significant digits
 */
internal val MApiPerpsQuote.OpenPayment.NetworkFee.formText: String
    get() = if (tokenId == PERPS_PAYMENT_TOKEN_ID) {
        amount.budgetEstimate(symbol)
    } else {
        amount.toFuturesTokenEstimate(symbol)
    }

private val feeTokenSymbol: String
    get() = TokenStore.getToken(MBlockchain.arbitrum.nativeTokenId)?.symbol ?: "ETH"

internal val FUTURES_FUNDING_ERRORS = setOf("PerpsInsufficientUsdc", "PerpsInsufficientBalance")

internal fun notEnoughText(symbol: String) =
    LocaleController.getStringWithKeyValues("Not Enough %symbol%", listOf("%symbol%" to symbol))

private fun String.toFundingAmount(): String = toBigDecimalOrNull()?.toPerpsAmount() ?: this

/** Deposit plus the gasless paymaster reserve. Buying only the deposit leaves the reserve unpaid. */
private fun MApiPerpsFundingRequirements.fundingUsdc(): String {
    val deposit = requiredUsdc.toBigDecimalOrNull() ?: return requiredUsdc
    val gas = requiredGasUsdc.toBigDecimalOrNull() ?: BigDecimal.ZERO
    return deposit.add(gas).toPerpsAmount()
}

/** The token an opening pays with, whose equivalent a minimum tells where it isn't USDC */
internal class FuturesPayment(val symbol: String, val priceUsd: Double)

/** Paying with this token, named by the wallet's own symbol for it, as USD₮ */
internal fun MApiPerpsDepositAsset.toFuturesPayment(isOpening: Boolean = false) = FuturesPayment(
    walletToken()?.symbol ?: symbol,
    if (isOpening) openPriceUsd ?: priceUsd else priceUsd
)

/**
 * A minimum the amount field shows as [amount], followed by what its [usd] come to in the token of [payment] where that
 * isn't USDC, rounded up to about four significant digits and to no less than whole cents, as in Classic
 */
internal fun futuresMinimumWithPayment(
    amount: String,
    usd: BigDecimal,
    payment: FuturesPayment?
): String {
    if (payment == null || payment.symbol == USDC_SYMBOL || payment.priceUsd <= 0) return amount
    val tokens = usd.divide(BigDecimal.valueOf(payment.priceUsd), ETH_DECIMALS, RoundingMode.UP)
    val scale = maxOf(CENT_SCALE, SIGNIFICANT_DIGITS - tokens.precision() + tokens.scale())
    val equivalent = tokens.setScale(scale, RoundingMode.UP).stripTrailingZeros().toPlainString()
    return "$amount ($equivalent ${payment.symbol})"
}

/**
 * The text for an SDK error code, as iOS shows it. [details] are the error's own properties, which tell a minimum
 * amount or a balance. [formatMinimum] tells a minimum margin, in dollars, in the unit of the amount field; without
 * it the minimum is in the base currency.
 */
internal fun futuresErrorText(
    error: String,
    details: JSONObject? = null,
    formatMinimum: ((BigDecimal) -> String)? = null
): String {
    if (error == "PerpsBookUnavailable") return LocaleController.getString("PerpsDataOutdated")
    if (error.contains(PERPS_ORDER_TOO_SMALL)) {
        return LocaleController.getStringWithKeyValues(
            "\$perps_order_too_small",
            listOf(
                "%amount%" to wrapLtrInRtl(PERPS_MIN_ORDER_VALUE_USD.toFuturesMinimumString())
            )
        )
    }
    if (details != null) futuresInputErrorText(error, details, formatMinimum)?.let { return it }
    if (error.contains(PERPS_INSUFFICIENT_DEPOSIT)) {
        val symbol = details?.optString("symbol").orEmpty()
        val available = details?.optString("availableBalance").orEmpty()
        val required = details?.optString("requiredBalance").orEmpty()
        if (symbol.isNotEmpty() && available.isNotEmpty()) {
            val values = listOf("%available%" to available, "%symbol%" to symbol)
            return if (required.isNotEmpty()) {
                LocaleController.getStringWithKeyValues(
                    "\$perps_required_deposit",
                    values + ("%required%" to required)
                )
            } else {
                LocaleController.getStringWithKeyValues("\$perps_available_deposit", values)
            }
        }
    }
    val key = PERPS_ERROR_KEYS.firstOrNull { error.contains(it) }
    if (key != null) return LocaleController.getString(key)
    // The exchange refused the signed order, so Futures itself is available
    if (error.contains("[HL_EXCHANGE_ERROR]")) {
        return LocaleController.getString("PerpsOrderRejected")
    }
    return MBridgeError.fromErrorName(error)?.toLocalized
        ?: LocaleController.getString("PerpsUnavailable")
}

private val PERPS_ERROR_KEYS = listOf(
    "PerpsIncompleteData",
    "PerpsReviewChanged", PERPS_NETWORK_FEE_CHANGED_ERROR,
    "PerpsWithdrawalPending", "PerpsQuoteExpired", "PerpsInsufficientUsdc",
    "PerpsInsufficientDeposit", "PerpsInsufficientBalance", "PerpsMarketNeedsUnifiedAccount",
    "PerpsInsufficientGas", "PerpsDepositRequiresUnified",
    "PerpsAmountTooSmall", "PerpsOrderSizeRounding",
    "PerpsUnchanged", "PerpsOrderTooSmall", "PerpsOrderNotFilled",
    "PerpsInsufficientMargin", "PerpsOrderRejected", "PerpsPositionChanged", "PerpsPositionExists",
    "PerpsOperationPending", "PerpsUnsupportedAccount", "PerpsInvalidLeverage",
    "PerpsInvalidAmount", "PerpsChangeLeverageSeparately", "PerpsTradingUnavailable",
    "PerpsNothingToWithdraw", "PerpsWithdrawalRejected", "PerpsOrderNotPlaced",
    "PerpsOrderNotSigned", "PerpsRouteUnavailable", "PerpsRegionCloseOnly", "PerpsRegionRestricted"
)

internal val futuresPaymentSymbol: String
    get() = TokenStore.getToken(PERPS_PAYMENT_TOKEN_ID)?.symbol ?: "USDC"

/** USD collateral as the SDK's decimal string. */
internal fun Double.toPerpsAmount(): String = BigDecimal.valueOf(this).toPerpsAmount()

private fun BigDecimal.toPerpsAmount(): String =
    setScale(USDC_DECIMALS, RoundingMode.DOWN).stripTrailingZeros().toPlainString()

internal const val PERPS_QUOTE_FAILED = "quoteFailed"
internal const val PERPS_QUOTE_EXPIRED_ERROR = "PerpsQuoteExpired"
internal const val PERPS_REVIEW_CHANGED_ERROR = "PerpsReviewChanged"
internal const val PERPS_INSUFFICIENT_MARGIN_ERROR = "PerpsInsufficientMargin"
internal const val PERPS_NETWORK_FEE_CHANGED_ERROR = "PerpsNetworkFeeChanged"
private const val USDC_DECIMALS = 6
private const val USDC_SYMBOL = "USDC"
private const val CENT_SCALE = 2
private val CENT = BigDecimal("0.01")

private const val SIGNIFICANT_DIGITS = 4
private const val ETH_DECIMALS = 18
private const val PERPS_RECEIVE_PENDING = "pending"

// A minimum the order falls short of, or the balance it needs, from the error's own properties
private fun futuresInputErrorText(
    error: String,
    details: JSONObject,
    formatMinimum: ((BigDecimal) -> String)?
): String? {
    if (error.contains("PerpsAmountTooSmall")) {
        parseInputAmount(details.optString("minimumAmount"))?.let { minimum ->
            val isExclusive = details.optBoolean("isMinimumExclusive", false)
            var rounded = minimum.setScale(
                CENT_SCALE,
                if (isExclusive) RoundingMode.DOWN else RoundingMode.UP
            )
            if (isExclusive) rounded = rounded.add(CENT)
            // In the unit typed into the field, rounded up so that typing the amount shown reaches the minimum
            val amount = formatMinimum?.invoke(rounded)
                ?: rounded.toDouble().toFuturesMinimumString()
            return LocaleController.getStringWithKeyValues(
                "\$perps_minimum_value",
                listOf("%amount%" to isolateInRtl(amount))
            )
        }
        parseInputAmount(details.optString("minimumReduction"))?.let {
            return LocaleController.getStringWithKeyValues(
                "\$perps_minimum_reduction",
                listOf("%amount%" to it.toPerpsAmount())
            )
        }
    }
    if (error.contains("PerpsRouteUnavailable")) {
        val symbol = details.optString("symbol").ifEmpty { return null }
        val token = "$symbol ${details.optString("network")}".trim()
        return LocaleController.getStringWithKeyValues(
            "\$perps_payment_token_unavailable",
            listOf("%token%" to isolateInRtl(token))
        )
    }
    if (error.contains("PerpsInsufficientBalance")) {
        val available = parseInputAmount(details.optString("availableBalance")) ?: return null
        val required = parseInputAmount(details.optString("requiredBalance"))
            ?: return LocaleController.getStringWithKeyValues(
                "\$perps_available_balance",
                listOf("%available%" to available.toPerpsAmount())
            )
        return LocaleController.getStringWithKeyValues(
            "\$perps_required_balance",
            listOf(
                "%required%" to required.toPerpsAmount(),
                "%available%" to available.toPerpsAmount()
            )
        )
    }
    return null
}

// Digits with at most one point, as the SDK writes amounts
private fun parseInputAmount(value: String?): BigDecimal? {
    if (value.isNullOrEmpty() || value.none { it.isDigit() }) return null
    if (value.any { !it.isDigit() && it != '.' } || value.count { it == '.' } > 1) return null
    return value.toBigDecimalOrNull()
}

// The Android bridge sends an `Error` the SDK threw as its own properties beside its message; iOS nests them
internal fun perpsErrorDetails(raw: String?): JSONObject? = try {
    raw?.let(::JSONObject)
} catch (_: Throwable) {
    null
}

/** A "Title – explanation" string with its title in bold. */
internal fun futuresExplanation(key: String): CharSequence {
    val text = LocaleController.getString(key)
    val titleEnd = text.indexOf(" – ").takeIf { it > 0 } ?: return text
    return SpannableString(text).apply {
        setSpan(StyleSpan(Typeface.BOLD), 0, titleEnd, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
}
