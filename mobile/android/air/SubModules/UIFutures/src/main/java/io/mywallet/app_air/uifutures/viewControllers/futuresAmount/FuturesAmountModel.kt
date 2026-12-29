package io.mywallet.app_air.uifutures.viewControllers.futuresAmount

import io.mywallet.app_air.uicomponents.helpers.FuturesCurrency
import io.mywallet.app_air.uifutures.viewControllers.demo.PERPS_SAMPLE_WALLET_USDC
import io.mywallet.app_air.uifutures.viewControllers.demo.PerpsSampleAccount
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesQuoteResult
import io.mywallet.app_air.uiswap.screens.tokenTrade.TokenTradeAmountInput
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDepositAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDraftRequest
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.stores.BalanceStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.math.BigDecimal
import java.math.RoundingMode

/** Funding the order misses on Arbitrum, with the token the action buys. */
data class FuturesFundsHint(
    val title: String,
    val message: String,
    val buttonTitle: String,
    val tokenId: String,
    val buyUsdc: String? = null,
    val action: Action = Action.BUY
) {
    enum class Action { BUY, RECEIVE }

    /** Empty, which hides the action, until the token loads. */
    val actionTitle: String
        get() {
            if (action == Action.RECEIVE) {
                return LocaleController.getStringWithKeyValues(
                    "Receive %value%",
                    listOf("%value%" to "USDC")
                )
            }
            val token = TokenStore.getToken(tokenId) ?: return ""
            return LocaleController.getStringWithKeyValues(
                "Buy %token%",
                listOf("%token%" to token.symbol)
            )
        }
}

/** The margin entry screens' state: editing a position and opening one share the layout. */
interface FuturesAmountModel {
    val input: TokenTradeAmountInput
    val inputDecimals: Int
    val isCoinAmount: Boolean
    val sizeDecimals: Int?
    val markPrice: Double
    val symbol: String

    /**
     * In the other unit: the money of a coin amount, or in coins the position size a new order
     * opens and what the amount of an edit is worth.
     */
    val conversionText: String

    /** The field holds a new amount. */
    val isChanged: Boolean

    /** The margin the field started from, linked to reset it; `null` hides the link. */
    val currentMarginText: String?
    val currentResult: FuturesQuoteResult?
    val isEstimating: Boolean
    val liquidationPrice: Double?

    /** Editing an existing position, which also shows its liquidation price. */
    val isEditing: Boolean
    val isMargin: Boolean
        get() = false

    /** Shown as a tappable pill. */
    val leverage: Int

    /** The money one coin of the field stands for: the margin of a coin of size for a new order. */
    val coinMarginPrice: Double
        get() = markPrice / leverage

    /** The field holds an amount that only the price converts, and the price has not come yet. */
    val isConversionLoading: Boolean
        get() = coinMarginPrice <= 0 && input.amount(inputDecimals).signum() > 0
    val canSelectLeverage: Boolean
    val positionValue: Double?

    val paymentTokenId: String?
    val paymentTitle: String

    /** Shown dimmed until the quote tells paying from receiving. */
    val isPaymentTitleKnown: Boolean
        get() = true
    val paymentAmount: Double?
    val paymentFee: FuturesPaymentFee?
        get() = null

    /** A swap provider quotes the payment, as it does for each token but USDC */
    val isPaidBySwap: Boolean
        get() = selectedDeposit != null

    /** The token has to be swapped first, so each quote also quotes a swap. */
    val isPaidThroughRoute: Boolean
        get() = selectedDeposit?.isRoute == true

    /** USDC the form reads to the cent, as its dollar figures, rather than to six fraction digits */
    val shouldRoundPaymentToCents: Boolean
        get() = false
    val paymentSymbol: String

    val isFundedFromBalance: Boolean

    val isFundingSourceLoading: Boolean
        get() = false

    /** `null` until balances load. */
    val walletBalance: BigDecimal?

    /** `null` until the Futures balance loads. */
    val hyperliquidBalance: BigDecimal?

    val hasFundingShortfall: Boolean

    /** The estimate waits for funds, so another balance may free it. */
    val isHeldByFunds: Boolean
    val requiredMargin: BigDecimal
    val shouldShowFundingSource: Boolean
        get() = true

    /** Whether the row of the payment tells of margin that goes back to the Futures balance. */
    val isMarginReturned: Boolean
        get() = false

    val canSelectFunding: Boolean
    fun selectFunding(isFromBalance: Boolean)

    /** Origin tokens loaded for the payment menu. */
    val depositAssets: List<MApiPerpsDepositAsset>
    fun setDepositAssets(assets: List<MApiPerpsDepositAsset>)

    /** The Near Intents token paying an open or an increase. */
    val selectedDeposit: MApiPerpsDepositAsset?
    fun selectDeposit(asset: MApiPerpsDepositAsset)

    val canReview: Boolean
    val reviewBlocker: String?

    var isPreparingReview: Boolean

    /** Blocks Review while set. */
    val fundsHint: FuturesFundsHint?

    /** Shown only without a [fundsHint]. */
    val quoteError: String?
    val quoteErrorBuyToken: MToken?

    /**
     * In percent: changes of the entered amount for an edit, in a menu, and shares of the balance
     * otherwise.
     */
    val quickChanges: List<Int>
    val areQuickChangesEnabled: Boolean
    fun applyQuickChange(percent: Int)

    fun userEditedInput(input: TokenTradeAmountInput)
    fun toggleUnit()
    fun resetToCurrent()

    /** Redisplay the same dollar amount after a currency or exchange rate change */
    fun updateBaseCurrency()
}

/** Whether a new balance asks for another estimate at once. A routed one waits for its turn, as its swaps are limited. */
internal val FuturesAmountModel.requotesOnBalance: Boolean
    get() = isHeldByFunds && !isPaidThroughRoute

/** Whether the form takes the quote before its review opens, and so can find that it no longer fits */
internal fun MApiPerpsDraftRequest.isCheckedByForm(quote: MApiPerpsQuote): Boolean =
    amountIncludesFees == true || marginTarget == true || quote.route != null

internal fun TokenTradeAmountInput.toFuturesDollars(): BigDecimal =
    text.toBigDecimalOrNull()?.let(FuturesCurrency::toDollars) ?: BigDecimal.ZERO

/** Show at least the quoted dollars even when the base currency cannot represent every cent. */
internal fun BigDecimal.toFuturesInput(
    previous: TokenTradeAmountInput? = null
): TokenTradeAmountInput {
    val value = FuturesCurrency.toInput(this, RoundingMode.UP)
    // Keep an unfinished decimal such as "0.00" intact while the user is typing.
    if (previous != null && previous.text.toBigDecimalOrNull()?.compareTo(value) == 0 &&
        previous.text.substringAfter('.', "").length <= value.scale()
    ) {
        return previous
    }
    return TokenTradeAmountInput.of(value.unscaledValue(), value.scale())
}

/** The opening budget or target margin and funding source for a retried order. */
data class FuturesOrderPrefill(
    /** Null leaves the form as it opens, at the current margin of a position */
    val margin: Double?,
    val leverage: Int?,
    val depositTokenId: String?,
    val isFromBalance: Boolean = false,
    /** The token that holds the funds, known before the form opens, so nothing else pays meanwhile */
    val deposit: MApiPerpsDepositAsset? = null
)

data class FuturesPaymentFee(
    val text: String,
    val symbol: String,
    val isInsufficient: Boolean,
    val buyTokenId: String?
)

internal fun getFuturesWalletBalance(accountId: String?): BigDecimal? {
    // The sample wallet of the demo's sample account pays its orders
    if (PerpsSampleAccount.isShown) return PERPS_SAMPLE_WALLET_USDC
    val balances = BalanceStore.getBalances(accountId) ?: return null
    val units = balances[PERPS_PAYMENT_TOKEN_ID] ?: return BigDecimal.ZERO
    val decimals = TokenStore.getToken(PERPS_PAYMENT_TOKEN_ID)?.decimals ?: USDC_DECIMALS
    return BigDecimal(units, decimals)
}

internal fun getFuturesHyperliquidBalance(accountId: String?, dex: String): BigDecimal? =
    PerpsStore.snapshotFor(accountId)?.spendableUsdcByDex?.get(dex)?.toBigDecimalOrNull()

/** A coin size in the field's lots, never less than one lot for a size above zero, which would read as no amount */
internal fun futuresCoinFieldAmount(
    coins: Double,
    decimals: Int,
    rounding: RoundingMode = RoundingMode.DOWN
): BigDecimal {
    val amount = BigDecimal.valueOf(coins).setScale(decimals, rounding)
    return if (amount.signum() == 0 && coins > 0) BigDecimal.ONE.movePointLeft(decimals) else amount
}

private const val USDC_DECIMALS = 6
internal val MIN_HYPERLIQUID_BALANCE = BigDecimal("0.25")
