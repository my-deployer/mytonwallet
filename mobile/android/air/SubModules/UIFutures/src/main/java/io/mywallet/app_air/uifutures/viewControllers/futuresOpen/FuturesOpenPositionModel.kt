package io.mywallet.app_air.uifutures.viewControllers.futuresOpen

import io.mywallet.app_air.uicomponents.helpers.FuturesCurrency
import io.mywallet.app_air.uicomponents.helpers.toFuturesMinimumString
import io.mywallet.app_air.uicomponents.helpers.toFuturesMoneyString
import io.mywallet.app_air.uifutures.viewControllers.demo.PerpsSampleAccount
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toCoinAmountString
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.FuturesAmountModel
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.FuturesFundsHint
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.FuturesOrderPrefill
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.FuturesPaymentFee
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.futuresCoinFieldAmount
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.getFuturesHyperliquidBalance
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.getFuturesWalletBalance
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.toFuturesDollars
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.toFuturesInput
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FUTURES_FUNDING_ERRORS
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesQuoteResult
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.asPaidIn
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.balance
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.findLargerThanUsdc
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.formText
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.futuresErrorText
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.futuresMinimumWithPayment
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.futuresPaymentSymbol
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.getDepositBuyToken
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.isArbitrumUsdc
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.notEnoughText
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.toFundsHint
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.toFuturesPayment
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.withRoutePriceOf
import io.mywallet.app_air.uiswap.screens.tokenTrade.TokenTradeAmountInput
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDepositAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDraftRequest
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFundingRequirements
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.PERPS_FUNDING_BALANCE
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.moshi.PERPS_UNIT_CURRENCY
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.BalanceStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.math.BigDecimal
import java.math.BigInteger
import java.math.RoundingMode

/** The spending budget and leverage of a new position. */
class FuturesOpenPositionModel(
    asset: MApiPerpsListedAsset,
    val side: MApiPerpsSide,
    private val accountId: String?,
    budget: String? = null,
    initialLeverage: Int? = null
) : FuturesAmountModel {
    /** Replaced by each snapshot, so the mark price stays current. */
    var asset = asset
    override var isCoinAmount = false
        private set

    // Keep the dollar budget across rate changes, including when the field cannot represent every cent
    private var budgetUsd = budget?.toBigDecimalOrNull()?.setScale(USD_DECIMALS, RoundingMode.DOWN)
        ?: BigDecimal.ZERO
    override var input = budgetUsd.toFuturesInput()
        private set

    private var lastToggle: UnitToggle? = null
    override var leverage: Int = initialLeverage ?: DEFAULT_LEVERAGE.coerceAtMost(asset.maxLeverage)
        private set
    override var isFundedFromBalance = false
        private set
    override var depositAssets: List<MApiPerpsDepositAsset> = emptyList()
        private set
    override var selectedDeposit: MApiPerpsDepositAsset? = null
        private set
    var hasChosenFunding = false
        private set
    var isCheckingFundingSource = true

    override val isFundingSourceLoading: Boolean
        get() = isCheckingFundingSource && !hasChosenFunding
    override val isEditing = false
    override val canSelectLeverage = true
    var estimate: FuturesQuoteResult? = null
        private set
    private var estimateKey: EstimateKey? = null
    private var blockedFee: Pair<String, BigInteger?>? = null

    data class EstimateKey(
        val amount: String,
        val leverage: Int,
        val isFromBalance: Boolean,
        val deposit: MApiPerpsDepositAsset? = null
    )

    override val sizeDecimals: Int?
        get() = asset.szDecimals

    override val markPrice: Double
        get() = asset.context?.markPx?.toDoubleOrNull() ?: 0.0

    override val symbol: String
        get() = asset.symbol

    // The field takes the base currency, as every amount of Futures shows, and the order gets dollars
    override val inputDecimals: Int
        get() = if (isCoinAmount) asset.szDecimals else FuturesCurrency.inputDecimals

    private val marginUsd: BigDecimal
        get() {
            if (!isCoinAmount) return budgetUsd
            val amount = BigDecimal(input.amount(inputDecimals), inputDecimals)
            return BigDecimal.valueOf(amount.toDouble() * coinMarginPrice)
                .setScale(USD_DECIMALS, RoundingMode.DOWN)
        }

    val margin: Double
        get() = marginUsd.toDouble()

    val currentKey: EstimateKey
        get() = EstimateKey(
            marginUsd.stripTrailingZeros().toPlainString(),
            leverage,
            isFundedFromBalance,
            selectedDeposit
        )

    fun draft(key: EstimateKey = currentKey) = MApiPerpsDraftRequest(
        assetId = asset.id,
        side = side,
        amount = key.amount,
        amountIncludesFees = true,
        unit = PERPS_UNIT_CURRENCY,
        leverage = key.leverage,
        funding = PERPS_FUNDING_BALANCE.takeIf { key.isFromBalance && key.deposit == null },
        depositFrom = key.deposit?.let { it.toSwapDepositDraft().copy(priceUsd = it.priceUsd) },
        slippage = PerpsStore.slippage
    )

    override val currentResult: FuturesQuoteResult?
        get() = estimate?.takeIf { estimateKey == currentKey }

    override val isChanged: Boolean
        get() = input.text.isNotEmpty()

    override val currentMarginText: String? = null

    val currentEstimate: MApiPerpsQuote?
        get() = currentResult?.quote?.takeIf { it.kind == PERPS_QUOTE_OPEN }

    override val isEstimating: Boolean
        get() = margin > 0 && estimateKey != currentKey

    override val conversionText: String
        get() = if (isCoinAmount) {
            margin.toFuturesMoneyString()
        } else {
            // The estimate of the amount opens its size after fees, as Position Size shows, none where the fees take
            // all of it, and until it comes the coins convert at the mark price, none for less than one step of the
            // market. An empty field shows zero coins; the view shows one awaiting the price as loading
            shownCoins.toCoinAmountString(symbol, sizeDecimals, markPrice)
        }

    // The coins the capsule converts the amount to, before they are cut to the market's step
    private val shownCoins: Double
        get() = currentEstimate?.size?.toDoubleOrNull()
            ?: if (markPrice > 0 && coinMarginPrice > 0) margin / coinMarginPrice else 0.0

    override val liquidationPrice: Double?
        get() = currentEstimate?.estimatedLiquidationPrice?.toDoubleOrNull()

    override val positionValue: Double?
        get() = currentEstimate?.notional?.toDoubleOrNull()

    override val paymentTokenId: String?
        get() = selectedDeposit?.tokenId ?: PERPS_PAYMENT_TOKEN_ID

    override val paymentTitle: String
        get() = LocaleController.getString("You Pay")

    override val paymentAmount: Double?
        get() = currentEstimate?.displayPaymentAmount?.toDoubleOrNull()

    // USDC of the Arbitrum wallet or of the Futures Balance; Review keeps every digit of the transfer
    override val shouldRoundPaymentToCents: Boolean
        get() = selectedDeposit == null

    private fun feeBalance(tokenId: String) =
        BalanceStore.getBalances(accountId)?.let { it[tokenId] ?: BigInteger.ZERO }

    override val paymentFee: FuturesPaymentFee?
        get() {
            val fee = currentEstimate?.openPayment?.networkFee ?: return null
            val balance = feeBalance(fee.tokenId)
            val insufficient =
                currentResult?.errorDetails?.optString("feeTokenId") == fee.tokenId ||
                    (balance != null && balance < BigInteger(fee.requiredBalance))
            if (balance != null && !insufficient && fee.canHideIfCovered) return null
            val buyTokenId = fee.tokenId.takeIf {
                insufficient && AccountStore.accountById(accountId)?.supportsSwap == true &&
                    TokenStore.swapAssetsMap?.containsKey(it) == true
            }
            return FuturesPaymentFee(
                fee.formText,
                fee.symbol,
                insufficient,
                buyTokenId
            )
        }

    override val paymentSymbol: String
        get() = selectedDeposit?.symbol ?: futuresPaymentSymbol

    override val walletBalance: BigDecimal?
        get() = getFuturesWalletBalance(accountId)

    override val hyperliquidBalance: BigDecimal?
        get() = getFuturesHyperliquidBalance(accountId, asset.dex)

    override val requiredMargin: BigDecimal
        get() = BigDecimal.valueOf(margin)

    override val hasFundingShortfall: Boolean
        get() = currentResult?.error in FUTURES_FUNDING_ERRORS ||
            currentResult?.funding?.needsUsdc == true

    override val canSelectFunding: Boolean
        get() = isFundedFromBalance || hyperliquidBalance != null || depositAssets.isNotEmpty() ||
            selectedDeposit != null

    override fun selectFunding(isFromBalance: Boolean) {
        hasChosenFunding = true
        if (selectedDeposit == null && isFromBalance == isFundedFromBalance) return
        if (isFromBalance && !canSelectFunding) return
        isFundedFromBalance = isFromBalance
        selectedDeposit = null
        emptyFunding = null
    }

    override fun setDepositAssets(assets: List<MApiPerpsDepositAsset>) {
        val isFirstCatalogue = depositAssets.isEmpty()
        depositAssets = assets.filter { it.priceUsd > 0 }
        selectedDeposit = selectedDeposit?.withRoutePriceOf(depositAssets)
        if (!isFirstCatalogue) return
        // A retried order pays as it did
        val prefilledTokenId = prefilledDepositTokenId
        if (prefilledTokenId == null) {
            preselectLargestDeposit()
            return
        }
        val prefilled =
            depositAssets.firstOrNull { it.tokenId == prefilledTokenId && !it.isArbitrumUsdc() }
                ?: return
        selectDeposit(prefilled)
    }

    // The token a retried order paid with, chosen once the catalogue is in
    private var prefilledDepositTokenId: String? = null

    /** Fills the form in as a retried order asked: its budget, leverage and funding source */
    fun prefill(prefill: FuturesOrderPrefill) {
        prefill.leverage?.let(::setLeverage)
        prefill.margin?.let { setUsdInput(BigDecimal.valueOf(it)) }
        prefilledDepositTokenId = prefill.depositTokenId
        isFundedFromBalance = prefill.isFromBalance
        hasChosenFunding = prefill.isFromBalance || prefill.depositTokenId != null
        prefill.deposit?.let(::selectDeposit)
    }

    /**
     * A new position is paid for with the wallet's token the order can take that is worth the most, USDC unless another
     * is worth more, while nothing but the default is chosen
     */
    private fun preselectLargestDeposit() {
        // The sample account pays from the sample wallet's USDC
        if (PerpsSampleAccount.isShown) return
        if (hasChosenFunding || isFundedFromBalance || selectedDeposit != null) return
        val usdc = walletBalance ?: return
        selectedDeposit = depositAssets.findLargerThanUsdc(accountId, usdc) ?: return
        emptyFunding = null
    }

    override fun selectDeposit(asset: MApiPerpsDepositAsset) {
        hasChosenFunding = true
        if (selectedDeposit?.tokenId == asset.tokenId) return
        selectedDeposit = asset
        isFundedFromBalance = false
        emptyFunding = null
    }

    fun selectDefaultFunding() {
        if (hasChosenFunding) return
        selectFunding(isFromBalance = true)
    }

    override val reviewBlocker: String?
        get() {
            if (input.text.isEmpty()) return LocaleController.getString("Enter Amount")
            if (margin <= 0) return LocaleController.getString("Invalid amount")
            val result = currentResult ?: return null
            if (hasFundingShortfall) return notEnoughText(paymentSymbol)
            if (result.error != null) return null
            val quote = currentEstimate ?: return LocaleController.getString("Invalid amount")
            val payment = quote.openPayment ?: return LocaleController.getString("Invalid amount")
            val paysInToken = payment.fee != null || quote.route != null
            val available = if (paysInToken && selectedDeposit != null) {
                selectedDeposit?.balance(accountId)
            } else {
                availableBudget
            }
            val required = if (paysInToken) {
                (quote.route?.amountIn ?: payment.amount).toBigDecimalOrNull()
                    ?: return LocaleController.getString("Invalid amount")
            } else {
                marginUsd
            }
            if (available != null && available < required) return notEnoughText(paymentSymbol)
            return null
        }

    override var isPreparingReview = false

    override val canReview: Boolean
        get() = currentEstimate != null && reviewBlocker == null &&
            paymentFee?.isInsufficient != true

    /** Funding checked with an empty field, before there is anything to quote. */
    var emptyFunding: MApiPerpsFundingRequirements? = null

    /**
     * The latest quote's funding stays shown while the next one loads. A zero margin has no quote to wait for, so it
     * shows the funding of an empty field rather than the purchase of an earlier amount.
     */
    override val fundsHint: FuturesFundsHint?
        get() {
            val funding = if (input.text.isEmpty() || margin <= 0) {
                emptyFunding
            } else {
                (
                    currentResult
                        ?: estimate?.takeIf { estimateKey?.isFromBalance == isFundedFromBalance }
                    )
                    ?.funding
            }
            return funding?.toFundsHint(isEditing = false)
        }

    override val quoteError: String?
        get() = currentResult?.error?.takeIf {
            fundsHint == null && paymentFee?.isInsufficient != true
        }?.let {
            futuresErrorText(it, currentResult?.errorDetails, ::minimumText)
        }

    override val quoteErrorBuyToken: MToken?
        get() = currentResult?.getDepositBuyToken(selectedDeposit, accountId)

    override val isHeldByFunds: Boolean
        get() = estimate?.funding != null || hasDepositShortfall

    private val hasDepositShortfall: Boolean
        get() = currentResult?.isDepositShortfall == true

    override val quickChanges = listOf(25, 50, 100)

    private val availableBudget: BigDecimal?
        get() {
            selectedDeposit?.let {
                return it.balance(
                    accountId
                )?.multiply(BigDecimal.valueOf(it.openPriceUsd ?: it.priceUsd))
            }
            return (if (isFundedFromBalance) hyperliquidBalance else walletBalance)
                ?: emptyFunding?.usdcBalance?.toBigDecimalOrNull()
        }

    val hasAvailableCollateral: Boolean
        get() = availableBudget != null

    override val areQuickChangesEnabled: Boolean
        get() = !isFundingSourceLoading && availableBudget?.signum() == 1

    override fun applyQuickChange(percent: Int) {
        val available = availableBudget ?: return
        setUsdInput(available.multiply(BigDecimal(percent)).movePointLeft(2))
    }

    private fun setUsdInput(amount: BigDecimal) {
        lastToggle = null
        isCoinAmount = false
        budgetUsd = amount.setScale(USD_DECIMALS, RoundingMode.DOWN)
        input = budgetUsd.toFuturesInput()
    }

    override fun userEditedInput(input: TokenTradeAmountInput) {
        lastToggle = null
        this.input = input
        budgetUsd = if (isCoinAmount) BigDecimal.ZERO else input.toFuturesDollars()
    }

    override fun toggleUnit() {
        if (markPrice <= 0) return
        // Toggling back an amount left as it was converted brings back what was typed, unless the price or the
        // leverage has changed what the coin amount is worth since then
        val toggle = lastToggle?.takeIf {
            it.converted == input && it.coinMarginPrice == coinMarginPrice
        }
        lastToggle = null
        val typed = input
        val margin = marginUsd
        // The field takes the zero coins the capsule shows, so the two always read the same
        val shownSize = BigDecimal.valueOf(shownCoins).setScale(asset.szDecimals, RoundingMode.DOWN)
        val isNone = !isCoinAmount && shownSize.signum() == 0
        isCoinAmount = !isCoinAmount
        if (toggle != null) {
            input = toggle.typed
            return
        }
        if (typed.text.isEmpty()) return
        if (isCoinAmount) {
            input = if (isNone) {
                TokenTradeAmountInput("0")
            } else {
                val coins =
                    futuresCoinFieldAmount(margin.toDouble() / coinMarginPrice, inputDecimals)
                TokenTradeAmountInput.of(coins.unscaledValue(), inputDecimals)
            }
        } else {
            setUsdInput(margin)
        }
        lastToggle = UnitToggle(typed, input, coinMarginPrice)
    }

    override fun resetToCurrent() {
        userEditedInput(TokenTradeAmountInput())
    }

    override fun updateBaseCurrency() {
        if (isCoinAmount) {
            lastToggle = lastToggle?.copy(typed = budgetUsd.toFuturesInput())
        } else {
            input = budgetUsd.toFuturesInput(input)
            lastToggle = lastToggle?.copy(converted = input)
        }
    }

    fun setLeverage(leverage: Int) {
        this.leverage = leverage.coerceIn(1, asset.maxLeverage)
    }

    fun setEstimate(key: EstimateKey, estimate: FuturesQuoteResult, fromReview: Boolean = false) {
        val isCurrent = key == currentKey
        selectedDeposit = selectedDeposit?.asPaidIn(estimate.quote)
        depositAssets = depositAssets.map { it.asPaidIn(estimate.quote) }
        if (!isCurrent) return
        // A price refresh cannot clear a shortfall confirmed for this draft and balance.
        if (!fromReview && key == estimateKey) {
            blockedFee?.let { (tokenId, balance) ->
                if (feeBalance(tokenId) == balance) return
            }
        }
        // A live balance check may reject Review before the wallet receives its balance update.
        val feeTokenId = currentEstimate?.openPayment?.networkFee?.tokenId
        this.estimate = if (estimate.isDepositShortfall && feeTokenId != null &&
            estimate.errorDetails?.optString("feeTokenId") == feeTokenId
        ) {
            estimate.copy(quote = currentEstimate)
        } else {
            estimate
        }
        estimateKey = currentKey
        blockedFee = if (fromReview && paymentFee?.isInsufficient == true) {
            currentEstimate?.openPayment?.networkFee?.tokenId?.let { it to feeBalance(it) }
        } else {
            null
        }
    }

    // The minimum budget in the field's unit: the base currency, or the coin size it opens, with what that costs in the
    // token paying for it
    private fun minimumText(usd: BigDecimal): String {
        val payment = selectedDeposit?.toFuturesPayment(isOpening = true)
        if (!isCoinAmount || coinMarginPrice <= 0) {
            return futuresMinimumWithPayment(usd.toDouble().toFuturesMinimumString(), usd, payment)
        }
        val size = usd.divide(BigDecimal.valueOf(coinMarginPrice), inputDecimals, RoundingMode.UP)
        // The token pays for the size rounded up to a whole lot, which takes more dollars than the minimum
        val sizeUsd = BigDecimal.valueOf(size.toDouble() * coinMarginPrice)
            .setScale(USD_DECIMALS, RoundingMode.DOWN)
        val sizeText = size.toDouble().toCoinAmountString(symbol, sizeDecimals, markPrice)
        return futuresMinimumWithPayment(sizeText, sizeUsd, payment)
    }

    /** What was typed before the unit was toggled, what it became, and the coin margin price it was converted at */
    private data class UnitToggle(
        val typed: TokenTradeAmountInput,
        val converted: TokenTradeAmountInput,
        val coinMarginPrice: Double
    )

    private companion object {
        const val DEFAULT_LEVERAGE = 2
        const val USD_DECIMALS = 2
    }
}
