package io.mywallet.app_air.uiswap.screens.swap.models

import io.mywallet.app_air.uicomponents.helpers.Rate
import io.mywallet.app_air.uiswap.screens.swap.NativeFeeGate
import io.mywallet.app_air.uiswap.screens.swap.helpers.SwapHelpers
import io.mywallet.app_air.uiswap.screens.swap.resolveNativeFeeGate
import io.mywallet.app_air.walletbasecontext.utils.max
import io.mywallet.app_air.walletbasecontext.utils.smartDecimalsCount
import io.mywallet.app_air.walletbasecontext.utils.toString
import io.mywallet.app_air.walletcontext.utils.CoinUtils
import io.mywallet.app_air.walletcore.MAX_PRICE_IMPACT_VALUE
import io.mywallet.app_air.walletcore.balanceDecimalsCount
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.models.SwapType
import io.mywallet.app_air.walletcore.moshi.IApiToken
import io.mywallet.app_air.walletcore.moshi.MApiGaslessCexDepositEstimate
import io.mywallet.app_air.walletcore.moshi.MApiSwapCexEstimateResponse
import io.mywallet.app_air.walletcore.moshi.MApiSwapEstimateResponse
import io.mywallet.app_air.walletcore.moshi.MApiSwapHint
import io.mywallet.app_air.walletcore.moshi.MApiSwapRouteQuote
import io.mywallet.app_air.walletcore.moshi.MDieselStatus
import java.math.BigDecimal
import java.math.BigInteger
import java.math.RoundingMode

data class SwapEstimateResponse(
    val request: SwapEstimateRequest,
    val dex: MApiSwapEstimateResponse?,
    val cex: MApiSwapCexEstimateResponse?,
    val fee: BigInteger?,
    val realFee: BigInteger?,
    val error: MBridgeError?,
    val hint: MApiSwapHint? = null,
    /** Tester-only estimate fan-out summary from the backend `debug.summary` field. */
    val debugSummary: String? = null,
    val cexDepositDiesel: MApiGaslessCexDepositEstimate? = null,
    /**
     * Set when no provider quotes the pair and the backend quoted it as a route of hops through native coins. The fee
     * is then that of its first hop, and the amounts, the minimum and the impact are the whole route's.
     */
    val swapRoute: MApiSwapRouteQuote? = null
) {
    private val fromAmountDec = cex?.fromAmount ?: dex?.fromAmount ?: swapRoute?.value?.fromAmount
    private val toAmountDec = cex?.toAmount ?: dex?.toAmount ?: swapRoute?.value?.toAmount

    val dieselStatus: MDieselStatus?
        get() = dex?.dieselStatus ?: cexDepositDiesel?.status

    val explainedFee = SwapHelpers.explainApiSwapFee(this)

    /** The most a relayer may take in the sold token for a gasless CEX deposit. Null sends it with the native fee. */
    val cexDepositDieselFeeCap: BigInteger?
        get() = cexDepositDiesel?.feeCap?.takeIf { explainedFee.isGasless }

    val fromAmount = CoinUtils.fromDecimal(fromAmountDec, request.tokenToSend.decimals)
    val toAmount = CoinUtils.fromDecimal(toAmountDec, request.tokenToReceive.decimals)

    val fromAmountDecimalStr =
        fromAmount?.let {
            CoinUtils.toDecimalString(
                max(BigInteger.ZERO, it),
                request.tokenToSend.decimals
            )
        }
    val toAmountDecimalStr =
        toAmount?.let {
            if (it > BigInteger.ZERO) {
                CoinUtils.toDecimalString(
                    it,
                    request.tokenToReceive.decimals
                )
            } else {
                null
            }
        }

    private val toAmountMin =
        CoinUtils.fromDecimal(
            dex?.toMinAmount ?: swapRoute?.value?.toMinAmount ?: toAmountDec,
            request.tokenToReceive.decimals
        ) ?: BigInteger.ZERO

    internal val fromAmountMin =
        cex?.fromMin?.let { fromMin ->
            CoinUtils.fromDecimal(
                fromMin,
                request.tokenToSend.decimals
            )
        }
    val fromAmountMax = CoinUtils.fromDecimal(cex?.fromMax, request.tokenToSend.decimals)

    val rate = Rate.build(
        sendAmount = fromAmountDec ?: BigDecimal.ZERO,
        receiveAmount = toAmountDec ?: BigDecimal.ZERO
    )
    val rateSendFmt = rate.fmtSend(
        request.tokenToSend.symbol,
        decimals = rate.sendAmount.smartDecimalsCount(),
        round = false
    )
    val rateReceiveFmt = rate.fmtReceive(
        request.tokenToReceive.symbol,
        decimals = rate.receiveAmount.smartDecimalsCount(),
        round = false
    )

    /*val confirmSubtitleFmt = LocaleController.getString(
        "%1$@ to %2$@", listOf(
            fromAmountDecimalStr + " " + request.tokenToSend.symbol,
            toAmountDecimalStr + " " + request.tokenToReceive.symbol
        )
    )*/

    val impact: Double?
        get() = dex?.impact ?: swapRoute?.value?.impact

    /** The venue values the output above the input: the gap to the market is no loss, a token's price is wrong */
    val isRateAboveMarket: Boolean
        get() = (dex?.isRateAboveMarket ?: swapRoute?.value?.isRateAboveMarket) == true

    /** The exchange whose terms the user accepts: that of a CEX quote, or of any hop of a route */
    val exchange: MApiSwapCexEstimateResponse?
        get() = cex ?: swapRoute?.exchange

    /** How far the rate is from the market on either side, as the warning about it shows it */
    val rateGapFmt = formatPercent(impact ?: 0.0)

    // The swap service reports an impact the venue does not measure as a negative number
    val priceImpactFmt = (if (isRateAboveMarket) 0.0 else impact ?: 0.0).takeIf { it >= 0 }
        ?.let { formatPercent(it) } ?: "—"

    val minReceivedFmt = toAmountMin.toString(
        decimals = request.tokenToReceive.decimals,
        currency = request.tokenToReceive.symbol ?: "",
        currencyDecimals = toAmountMin.smartDecimalsCount(request.tokenToReceive.decimals),
        showPositiveSign = false,
        rounding = RoundingMode.DOWN
    )

    /** Rounded "<from> → <to>" line, as the swap confirmation shows the amounts. */
    val summaryFmt = listOf(
        amountFmt(fromAmount, request.tokenToSend),
        "→",
        amountFmt(toAmount, request.tokenToReceive)
    ).joinToString(" ")

    val swapType: SwapType
        get() {
            return SwapHelpers.swapType(
                tokenToSend = request.tokenToSend,
                tokenToReceive = request.tokenToReceive,
                walletAddressByChain = request.wallet.addressByChain
            )
        }

    /** Null while the amount or the fee is unknown: the swap can't go ahead then, but nothing is short */
    val isEnoughBalance: Boolean?
        get() {
            if (swapType == SwapType.CROSS_CHAIN_TO_WALLET) return true
            if (fromAmount == null) return null

            // Only a missing fee is unknown: a known one without a native part, like an EVM
            // paymaster's, takes none of the native balance
            val nativeFee = explainedFee.fullFee?.let { it.networkTerms?.native ?: BigInteger.ZERO }
            val feeGate = resolveNativeFeeGate(
                fee = nativeFee,
                // The wallet holds none of a native token missing from its balances
                nativeBalance = request.wallet.balances[request.nativeTokenToSend.tokenId]
                    ?: BigInteger.ZERO,
                isSourceChainSupported = request.tokenToSendIsSupported
            )
            if (feeGate == NativeFeeGate.Unknown) return null

            val maxAmount = SwapHelpers.calcSwapMaxBalance(
                request.tokenToSend,
                request.tokenToReceive,
                request.wallet.addressByChain,
                request.wallet.balances,
                this
            )
            return fromAmount <= maxAmount && feeGate == NativeFeeGate.Ok
        }

    val isAmountGreaterThanBalance: Boolean
        get() {
            val fromAmount = fromAmount ?: return false
            val balanceIn = request.wallet.balances[request.tokenToSend.tokenId] ?: return false
            return fromAmount > balanceIn
        }

    val hasInsufficientFeeError: Boolean
        get() {
            return isEnoughBalance == false &&
                !isAmountGreaterThanBalance &&
                dieselStatus != MDieselStatus.NOT_AUTHORIZED &&
                dieselStatus != MDieselStatus.PENDING_PREVIOUS
        }

    val transactionFeeFmt2: String?
        get() {
            val selectedFee = if (hasInsufficientFeeError) {
                explainedFee.fullFee
            } else {
                explainedFee.realFee ?: explainedFee.fullFee
            }
            return selectedFee?.toString(
                request.tokenToSend,
                appendNonNative = explainedFee.isGasless
            )
        }

    val shouldShowPriceImpactWarning: Boolean
        get() = (impact ?: return false) > MAX_PRICE_IMPACT_VALUE

    private fun formatPercent(value: Double) = value.toString(
        decimals = 2,
        currency = "",
        currencyDecimals = 2,
        smartDecimals = true
    ) + "%"

    private fun amountFmt(amount: BigInteger?, token: IApiToken): String = amount?.toString(
        decimals = token.decimals,
        currency = token.symbol ?: "",
        currencyDecimals = amount.balanceDecimalsCount(token),
        showPositiveSign = false,
        rounding = RoundingMode.DOWN
    ) ?: token.symbol.orEmpty()

    val isBatchTx: Boolean
        get() = SwapHelpers.isBatchSwapTx(dex, request.tokenToSend)

    val reservesBatchKeyRead: Boolean
        get() = SwapHelpers.reservesBatchKeyRead(dex, request.tokenToSend)
}
