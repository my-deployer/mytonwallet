package io.mywallet.app_air.uifutures.viewControllers.futuresEdit

import io.mywallet.app_air.uicomponents.helpers.FuturesCurrency
import io.mywallet.app_air.uicomponents.helpers.toFuturesMinimumString
import io.mywallet.app_air.uicomponents.helpers.toFuturesMoneyString
import io.mywallet.app_air.uifutures.viewControllers.demo.PerpsSampleAccount
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toCoinAmountString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toFuturesTokenEstimate
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.FuturesAmountModel
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.FuturesFundsHint
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.FuturesOrderPrefill
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.FuturesPaymentFee
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.getFuturesHyperliquidBalance
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.getFuturesWalletBalance
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.toFuturesDollars
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.toFuturesInput
import io.mywallet.app_air.uifutures.viewControllers.futuresRoute.isCross
import io.mywallet.app_air.uiswap.screens.tokenTrade.TokenTradeAmountInput
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcore.models.MToken
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDepositAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDraftRequest
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote
import io.mywallet.app_air.walletcore.moshi.PERPS_FUNDING_BALANCE
import io.mywallet.app_air.walletcore.moshi.PERPS_FUNDING_BRIDGE
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN_REMOVAL
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_REDUCE
import io.mywallet.app_air.walletcore.moshi.PERPS_UNIT_CURRENCY
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.BalanceStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.math.BigDecimal
import java.math.BigInteger
import java.math.RoundingMode
import kotlin.math.ceil
import kotlin.math.log10
import kotlin.math.min

/**
 * The size and isolated margin tabs share the amount, its unit and what pays; the quote is of the
 * open tab.
 */
class FuturesEditPositionModel(position: MApiPerpsNativePosition, private val accountId: String?) :
    FuturesAmountModel {
    /** Replaced by each snapshot, so the mark price and estimates stay current. */
    var position = position
        set(value) {
            field = value
            if (isCoinAmount && markPrice <= 0) {
                isCoinAmount = false
                input = targetInput()
            }
        }

    /**
     * Rises once the position no longer fits the quotes asked before. A quote answered under another revision is ignored.
     */
    var positionRevision = 0
        private set

    // The margin the quotes of this revision count from
    private var quotedCollateral = position.collateral.toBigDecimal()

    /** Returns whether the quotes asked before no longer fit, so another has to be asked at once */
    fun refreshPosition(current: MApiPerpsNativePosition, keepsRefusal: Boolean = false): Boolean {
        val changed = position.side != current.side || position.size != current.size ||
            position.leverage != current.leverage ||
            position.raw.entryPx != current.raw.entryPx
        val collateral = current.collateral.toBigDecimal()
        val baselineChanged = position.collateral.toBigDecimal().compareTo(collateral) != 0
        // The margin of a cross position moves with the price, and that of an isolated one by its rounding
        val isOutdated = changed || (
            !current.isCross && (collateral - quotedCollateral).abs() >= QUOTED_COLLATERAL_STEP
            )
        if (isOutdated) {
            positionRevision++
            quotedCollateral = collateral
        }
        val shouldReset = changed || !isChanged || (isMargin && baselineChanged)
        if (isOutdated || baselineChanged) {
            // The same target can reverse the transfer after a margin change on another device
            if (isChanged && (isMargin || !changed)) hasStaleMargin = true
            // A routed quote or a refusal that still fits stays until its own refresh
            if (isOutdated || (!isPaidThroughRoute && !keepsRefusal)) {
                estimate = null
                estimateDraft = null
            }
        }
        position = current
        if (shouldReset) {
            resetToCurrent()
        } else if (!isPaidThroughRoute && !keepsRefusal) {
            revalueCoins()
        }
        return isOutdated
    }

    /** The coins of the current amount follow each price, as the amount itself doesn't change. */
    fun followStreamedPrice() {
        if (isCoinAmount && !isChanged && markPrice > 0) resetToCurrent()
    }

    /** Whether the price has moved since the money of the changed coins was counted. */
    val hasOutdatedCoins: Boolean
        get() = isCoinAmount && isChanged && markPrice > 0 && markPrice != coinsPrice

    /**
     * Changed coins stay as typed, and the money they are worth takes the price of the next quote.
     * At the same price the money stays too, as the coins shown for it can be cut off. Returns
     * whether they were valued again.
     */
    fun revalueCoins(): Boolean {
        if (!hasOutdatedCoins) return false
        coinsPrice = markPrice
        editedTarget = input.toTarget()
        return true
    }

    override var isMargin = false
        private set
    private var hasStaleMargin = false

    /** Both tabs set the money in the position, so the amount stays as it is. */
    fun selectMargin(enabled: Boolean) {
        if (isMargin == enabled) return
        isMargin = enabled
        replaceRouteForTab()
        if (enabled && hasStaleMargin) resetToCurrent()
        estimate = null
        estimateDraft = null
    }

    override var isCoinAmount = false
        private set
    override var input = currentInput()
        private set

    // The dollars to come to, exact in either unit; `null` for an untouched field, which follows
    // the position even if a rate update changes the amount it shows
    private var editedTarget: BigDecimal? = null

    // The price at which the coins in the field are worth `editedTarget`
    private var coinsPrice = 0.0

    // What the field held before it switched to coins, with the dollars it stood for
    private var currencyInput: Pair<BigDecimal?, TokenTradeAmountInput>? = null
    override var isFundedFromBalance = false
        private set
    private var catalogue: List<MApiPerpsDepositAsset> = emptyList()

    // The margin of a position takes no token that has to be swapped first
    override val depositAssets: List<MApiPerpsDepositAsset>
        get() = if (isMargin) catalogue.filterNot { it.isRoute } else catalogue
    override var selectedDeposit: MApiPerpsDepositAsset? = null
        private set

    // The user has picked what pays, which a preselection then leaves alone
    private var hasChosenFunding = false
    override val leverage: Int
        get() = position.leverage
    var estimate: FuturesQuoteResult? = null
        private set
    private var estimateDraft: MApiPerpsDraftRequest? = null

    override val sizeDecimals: Int?
        get() = position.asset?.szDecimals

    override val markPrice: Double
        get() = position.markPrice ?: 0.0

    override val symbol: String
        get() = position.symbol

    override val currentMarginText: String?
        get() = if (isChanged) position.invested.toFuturesMoneyString() else null

    override val isEditing = true

    override val canSelectLeverage = false

    override val quickChanges = listOf(-25, -5, 5, 25)
    override val areQuickChangesEnabled: Boolean
        get() = input.amount(inputDecimals).signum() > 0

    override fun applyQuickChange(percent: Int) {
        val units = BigDecimal(input.amount(inputDecimals))
            .multiply(BigDecimal.valueOf(100L + percent))
            .movePointLeft(2)
            .setScale(0, RoundingMode.HALF_UP)
        userEditedInput(TokenTradeAmountInput.of(units.toBigIntegerExact(), inputDecimals))
    }

    override val inputDecimals: Int
        get() = if (isCoinAmount) {
            // Coins stay as typed when a lower price needs fewer digits
            maxOf(coinDecimals, input.text.substringAfter('.', "").length)
        } else {
            FuturesCurrency.inputDecimals
        }

    /** The coins are what the amount is worth, with no leverage, so the tabs read the same. */
    override val coinMarginPrice: Double
        get() = markPrice

    // Such coins are no order, so they take enough digits to tell one cent from another
    private val coinDecimals: Int
        get() = if (markPrice > 0) {
            (ceil(log10(markPrice)).toInt() + USD_DECIMALS).coerceIn(0, COIN_DECIMALS)
        } else {
            COIN_DECIMALS
        }

    private val currentTarget: BigDecimal
        get() = position.collateral.toBigDecimal()

    private val target: BigDecimal
        get() = editedTarget?.let {
            // A size takes whole cents, and the margin of a retried change can have more
            if (isMargin) it else it.setScale(min(it.scale(), USD_DECIMALS), RoundingMode.DOWN)
        } ?: currentTarget

    /** The dollars the field holds, or `null` for the current ones, which the field may round. */
    private fun TokenTradeAmountInput.toTarget(): BigDecimal? {
        val units = amount(inputDecimals)
        if (units == currentInput().amount(inputDecimals)) return null
        if (!isCoinAmount) return toFuturesDollars()
        return BigDecimal(units, inputDecimals).multiply(BigDecimal.valueOf(markPrice))
            .setScale(USD_DECIMALS, RoundingMode.DOWN)
    }

    val targetMargin: Double
        get() = target.toDouble()

    override val isChanged: Boolean
        get() = target.compareTo(currentTarget) != 0

    override val isConversionLoading: Boolean
        get() = markPrice <= 0 && target.signum() > 0

    val marginDelta: Double
        get() = if (isChanged) {
            BigDecimal.valueOf(targetMargin - position.invested)
                .setScale(USD_DECIMALS, RoundingMode.HALF_UP)
                .toDouble()
        } else {
            0.0
        }

    val isIncrease: Boolean
        get() = if (isMargin) target > currentTarget else marginDelta > 0

    /** Target total collateral sent to the SDK; the change is relative to the position's own. */
    val requestAmount: String
        get() = if (isMargin) {
            target.stripTrailingZeros().toPlainString()
        } else {
            targetMargin.toPerpsAmount()
        }

    val draft: MApiPerpsDraftRequest
        get() = if (isMargin) {
            MApiPerpsDraftRequest(
                assetId = position.assetId,
                side = position.side,
                amount = requestAmount,
                unit = PERPS_UNIT_CURRENCY,
                leverage = leverage,
                marginTopUp = true,
                marginTarget = true,
                funding = when {
                    !isIncrease || isFundedFromBalance -> PERPS_FUNDING_BALANCE
                    payingDeposit != null -> null
                    else -> PERPS_FUNDING_BRIDGE
                },
                depositFrom = payingDeposit?.toSwapDepositDraft()
            )
        } else {
            MApiPerpsDraftRequest(
                assetId = position.asset?.id.orEmpty(),
                side = position.side,
                amount = requestAmount,
                unit = PERPS_UNIT_CURRENCY,
                leverage = leverage,
                editing = true,
                funding = PERPS_FUNDING_BALANCE.takeIf {
                    isFundedFromBalance &&
                        payingDeposit == null
                },
                depositFrom = payingDeposit?.toSwapDepositDraft(),
                slippage = PerpsStore.slippage
            )
        }

    override val currentResult: FuturesQuoteResult?
        get() = estimate?.takeIf { estimateDraft == draft }

    /** The quote of the change now entered, if it arrived. */
    val currentEstimate: MApiPerpsQuote?
        get() = currentResult?.quote?.takeIf {
            if (isMargin) {
                it.matchesMarginTarget(accountId, position, target, draft)
            } else {
                it.kind == PERPS_QUOTE_INCREASE || it.kind == PERPS_QUOTE_REDUCE
            }
        }

    /** More than the margin can give back. The quote still tells the sum, which nobody receives. */
    private val isRemovalOverLimit: Boolean
        get() = isMargin && !isIncrease &&
            currentEstimate?.marginTopUp?.error == PERPS_INSUFFICIENT_MARGIN_ERROR

    /** Waiting for the quote of a change that can be quoted; an empty or zero field has none. */
    override val isEstimating: Boolean
        get() = isChanged && targetMargin > 0 && estimateDraft != draft

    override val conversionText: String
        get() {
            if (isCoinAmount) return targetMargin.toFuturesMoneyString()
            val coins = if (markPrice > 0) targetMargin / markPrice else 0.0
            // An empty field shows zero coins; the view shows one awaiting the price as loading
            return coins.toCoinAmountString(position.symbol, coinDecimals, markPrice)
        }

    override val liquidationPrice: Double?
        get() = if (isChanged) {
            currentEstimate?.takeIf { !isRemovalOverLimit }
                ?.estimatedLiquidationPrice?.toDoubleOrNull()
        } else {
            position.liquidationPrice
        }

    override val positionValue: Double?
        get() = if (isChanged && !isMargin) {
            currentEstimate?.notional?.toDoubleOrNull()
        } else {
            position.positionValue
        }

    override val paymentTitle: String
        get() = LocaleController.getString(
            when (currentEstimate?.kind.takeIf { !isRemovalOverLimit }) {
                PERPS_QUOTE_INCREASE, PERPS_QUOTE_MARGIN -> "You Pay"
                PERPS_QUOTE_REDUCE, PERPS_QUOTE_MARGIN_REMOVAL -> "You Receive"
                else -> "You Pay or Receive"
            }
        )

    override val isPaymentTitleKnown: Boolean
        get() = currentEstimate != null && !isRemovalOverLimit

    /** The origin token of an increase. A reduce releases margin and ignores it. */
    private val payingDeposit: MApiPerpsDepositAsset?
        get() = selectedDeposit?.takeIf { isIncrease || !isChanged }

    /** Paid for an increase; a reduction's estimated proceeds */
    override val paymentAmount: Double?
        get() {
            val quote = currentEstimate?.takeIf { !isRemovalOverLimit } ?: return null
            if (isMargin && !isIncrease) return quote.paymentAmount.toDoubleOrNull()
            return if (isIncrease) {
                payingDeposit?.let {
                    (quote.route?.amountIn ?: quote.swapDeposit?.amountIn)?.toDoubleOrNull()
                }
                    ?: quote.chargedAmount.toDoubleOrNull()
            } else {
                quote.estimatedReceiveAmount?.toDoubleOrNull()
            }
        }

    override val isPaidBySwap: Boolean
        get() = payingDeposit != null

    override val isPaidThroughRoute: Boolean
        get() = payingDeposit?.isRoute == true

    /**
     * An increase paid through a route pays the network fee of its swap beside the token. A fee below $0.50 that the wallet
     * covers stays out of the form, as the SDK marks it for a new position.
     */
    override val paymentFee: FuturesPaymentFee?
        get() {
            val quote = currentEstimate?.takeIf { isIncrease } ?: return null
            val chain = quote.swapDeposit?.blockchain ?: return null
            val fee = quote.route?.networkFee(chain) ?: return null
            val token = MBlockchain.valueOfOrNull(chain)
                ?.let { TokenStore.getToken(it.nativeTokenId) } ?: return null
            val amount = fee.toBigDecimalOrNull() ?: return null
            val balance = BalanceStore.getBalances(accountId)
                ?.let { BigDecimal(it[token.tokenId] ?: BigInteger.ZERO, token.decimals) }
            val isInsufficient =
                currentResult?.errorDetails?.optString("feeTokenId") == token.tokenId ||
                    (balance != null && balance < amount)
            val priceUsd = token.priceUsd.takeIf { it.isFinite() && it > 0 }
            val isSmall = priceUsd != null && amount * priceUsd.toBigDecimal() < SMALL_FEE_USD
            if (balance != null && !isInsufficient && isSmall) return null
            return FuturesPaymentFee(
                fee.toFuturesTokenEstimate(token.symbol),
                token.symbol,
                isInsufficient,
                token.tokenId.takeIf {
                    isInsufficient && AccountStore.accountById(accountId)?.supportsSwap == true &&
                        TokenStore.swapAssetsMap?.containsKey(it) == true
                }
            )
        }

    // A route spends the token itself for the dollars it adds, so the wallet has to hold it
    private val routeShortfall: FuturesQuoteResult?
        get() = currentEstimate?.takeIf { isIncrease }?.routeShortfall(accountId)

    override val shouldRoundPaymentToCents: Boolean
        get() = !isMargin && !isIncrease

    override val paymentTokenId: String?
        get() = payingDeposit?.tokenId
            ?: PERPS_PAYMENT_TOKEN_ID.takeIf { currentEstimate != null }

    override val paymentSymbol: String
        get() = payingDeposit?.symbol ?: futuresPaymentSymbol

    override val walletBalance: BigDecimal?
        get() = getFuturesWalletBalance(accountId)

    override val hyperliquidBalance: BigDecimal?
        get() = getFuturesHyperliquidBalance(
            accountId,
            position.asset?.dex ?: position.dex
        )

    override val requiredMargin: BigDecimal
        get() = BigDecimal.valueOf(marginDelta.coerceAtLeast(0.0))

    override val hasFundingShortfall: Boolean
        get() = currentResult?.error in FUTURES_FUNDING_ERRORS ||
            currentResult?.funding?.needsUsdc == true

    /** Only a larger amount is paid for, so a smaller one has no source, whether its quote is in or not. */
    override val shouldShowFundingSource: Boolean
        get() = !isChanged || isIncrease

    // Told by the last quote, so the row stays as it is while the next one loads
    override val isMarginReturned: Boolean
        get() {
            val quote = estimate?.quote ?: return false
            return isMargin && !shouldShowFundingSource &&
                quote.kind == PERPS_QUOTE_MARGIN_REMOVAL &&
                quote.marginTopUp?.error != PERPS_INSUFFICIENT_MARGIN_ERROR
        }

    override val canSelectFunding: Boolean
        get() = shouldShowFundingSource && (
            isFundedFromBalance || catalogue.isNotEmpty() || selectedDeposit != null ||
                hyperliquidBalance != null
            )

    override fun selectFunding(isFromBalance: Boolean) {
        hasChosenFunding = true
        routeOfSizeTab = null
        if (selectedDeposit == null && isFromBalance == isFundedFromBalance) return
        if (isFromBalance && !canSelectFunding) return
        isFundedFromBalance = isFromBalance
        selectedDeposit = null
    }

    override fun setDepositAssets(assets: List<MApiPerpsDepositAsset>) {
        catalogue = assets
        selectedDeposit = selectedDeposit?.withRoutePriceOf(assets)
        routeOfSizeTab = routeOfSizeTab?.withRoutePriceOf(assets)
        if (isMargin && selectedDeposit?.isRoute == true) replaceRouteForTab()
        hasReadCatalogue = true
        preselectFunding()
    }

    private var hasReadCatalogue = false

    // Picked with the catalogue and the balances in. Balances of chains load one by one, so the source
    // follows them until the amount changes, and then moves only as `sourceForIncrease` has it.
    private var isFundingPreselected = false

    // What there was of USDC when the source was picked
    private var pickedUsdc = FuturesUsdc(BigDecimal.ZERO, BigDecimal.ZERO)

    /**
     * Pays with the source worth the most, unless one is picked: the Futures balance, first among
     * equals since it crosses no bridge, the wallet's USDC on Arbitrum or another token. Before the
     * catalogue is in, only the first two are known, and before the balances are, none.
     */
    fun preselectFunding() {
        if (hasChosenFunding) return
        // A retried order pays as it did
        val prefilledTokenId = prefilledDepositTokenId
        if (prefilledTokenId != null) {
            depositAssets.firstOrNull { it.tokenId == prefilledTokenId && !it.isArbitrumUsdc() }
                ?.let(::selectDeposit)
            return
        }
        // The sample account pays from the sample wallet's USDC
        if (PerpsSampleAccount.isShown) return
        val usdc = FuturesUsdc(hyperliquidBalance ?: BigDecimal.ZERO, walletBalance ?: return)
        if (isFundingPreselected && isChanged) {
            // A review being prepared, like a smaller amount, keeps the source
            if (!isIncrease || isPreparingReview) return
            val current = FuturesFundingSource(
                value = selectedDeposit?.valueUsd(accountId)
                    ?: if (isFundedFromBalance) usdc.balance else usdc.wallet,
                deposit = selectedDeposit
            )
            current.sourceForIncrease(requiredMargin, usdc, pickedUsdc, findLargestSource(usdc))
                ?.let(::payFrom)
            return
        }
        payFrom(findLargestSource(usdc))
        pickedUsdc = usdc
        isFundingPreselected = hasReadCatalogue
    }

    private fun findLargestSource(usdc: FuturesUsdc): FuturesFundingSource {
        val sources = depositAssets.largestSources(accountId)
        return findLargestFundingSource(usdc, sources.direct, sources.routed, requiredMargin)
    }

    // The token the size tab pays with, which the margin tab doesn't take
    private var routeOfSizeTab: MApiPerpsDepositAsset? = null

    private fun replaceRouteForTab() {
        val route = selectedDeposit?.takeIf { it.isRoute } ?: routeOfSizeTab
        if (isMargin && route != null) {
            routeOfSizeTab = route
            payFrom(
                findLargestSource(
                    FuturesUsdc(
                        hyperliquidBalance ?: BigDecimal.ZERO,
                        walletBalance ?: BigDecimal.ZERO
                    )
                )
            )
        } else if (route != null) {
            routeOfSizeTab = null
            payFrom(FuturesFundingSource(route.valueUsd(accountId), route))
        }
    }

    private fun payFrom(source: FuturesFundingSource) {
        selectedDeposit = source.deposit
        isFundedFromBalance = source.isFromBalance
    }

    // The token a retried order paid with, chosen once the catalogue is in
    private var prefilledDepositTokenId: String? = null

    /** Fills the form in as a retried order asked: the margin to come to and the token it paid with */
    fun prefill(prefill: FuturesOrderPrefill) {
        prefill.margin?.let {
            setTarget(BigDecimal.valueOf(it).setScale(USD_DECIMALS, RoundingMode.DOWN))
        }
        prefilledDepositTokenId = prefill.depositTokenId
        if (prefill.isFromBalance) {
            hasChosenFunding = true
            isFundedFromBalance = true
        }
        prefill.deposit?.let {
            hasChosenFunding = true
            selectedDeposit = it
        }
    }

    /** Fills in the margin of a stopped change, whose funds are already on the Futures balance */
    fun prefillMargin(target: BigDecimal) {
        hasChosenFunding = true
        isFundedFromBalance = true
        selectedDeposit = null
        selectMargin(true)
        setTarget(target)
    }

    override fun selectDeposit(asset: MApiPerpsDepositAsset) {
        hasChosenFunding = true
        routeOfSizeTab = null
        if (!canSelectFunding || selectedDeposit?.tokenId == asset.tokenId) return
        selectedDeposit = asset
        isFundedFromBalance = false
    }

    private val hasEnoughBalance: Boolean
        get() {
            if (payingDeposit != null) return true
            currentEstimate ?: return true
            val amount = paymentAmount ?: return true
            val balance = if (isFundedFromBalance) {
                hyperliquidBalance ?: return true
            } else {
                walletBalance ?: BigDecimal.ZERO
            }
            return balance >= BigDecimal.valueOf(amount)
        }

    /** Why the change cannot be reviewed, or `null` once it can. */
    override val reviewBlocker: String?
        get() {
            if (input.text.isEmpty()) return LocaleController.getString("Enter Amount")
            if (targetMargin <= 0) return LocaleController.getString("Invalid amount")
            if (isMargin && (!isIncrease || isFundedFromBalance)) return null
            val result = currentResult ?: return null
            if (hasFundingShortfall) return notEnoughText(paymentSymbol)
            if (result.error != null) return null
            currentEstimate ?: return LocaleController.getString("Invalid amount")
            if (isIncrease && !hasEnoughBalance) {
                return LocaleController.getStringWithKeyValues(
                    "Insufficient %symbol% Balance",
                    listOf("%symbol%" to paymentSymbol)
                )
            }
            return null
        }

    override var isPreparingReview = false

    override val canReview: Boolean
        get() = isChanged && currentEstimate != null && reviewBlocker == null &&
            routeShortfall == null && paymentFee?.isInsufficient != true &&
            (!isMargin || marginError == null)

    override val fundsHint: FuturesFundsHint?
        get() = currentResult?.funding?.toFundsHint(isEditing = true)

    private val marginError: String?
        get() = position.marginRestriction(accountId) ?: currentResult?.error
            ?: currentEstimate?.marginTopUp?.error

    override val quoteError: String?
        get() = if (isMargin) {
            val estimate = currentEstimate?.marginTopUp
            when {
                hasStaleMargin -> futuresErrorText("PerpsPositionChanged")

                !isChanged -> null

                estimate != null && !isIncrease && position.marginRestriction(accountId) == null ->
                    estimate.removalNotice(
                        FuturesCurrency.toInput(currentTarget, RoundingMode.HALF_UP)
                    )

                else -> marginError?.let { futuresErrorText(it, currentResult?.errorDetails) }
            }
        } else {
            val result = routeShortfall ?: currentResult
            result?.error?.takeIf {
                fundsHint == null && paymentFee?.isInsufficient != true
            }?.let {
                futuresErrorText(it, result.errorDetails, ::minimumText)
            }
        }

    override val quoteErrorBuyToken: MToken?
        get() = (routeShortfall ?: currentResult)?.getDepositBuyToken(selectedDeposit, accountId)

    override val isHeldByFunds: Boolean
        get() = estimate?.funding != null || hasDepositShortfall

    private val hasDepositShortfall: Boolean
        get() = (routeShortfall ?: currentResult)?.isDepositShortfall == true

    override fun userEditedInput(input: TokenTradeAmountInput) {
        hasStaleMargin = false
        this.input = input
        coinsPrice = markPrice
        editedTarget = input.toTarget()
        // Another amount may need another source than the one picked for the form
        if (isFundingPreselected) preselectFunding()
    }

    override fun resetToCurrent() {
        currencyInput = null
        editedTarget = null
        input = currentInput()
    }

    override fun updateBaseCurrency() {
        currencyInput = null
        if (!isCoinAmount) input = editedTarget?.toFuturesInput(input) ?: currentInput()
    }

    /** The other unit shows the same amount, which keeps the digits the coins cut off. */
    override fun toggleUnit() {
        if (markPrice <= 0) return
        val restored = currencyInput?.takeIf { isCoinAmount && it.first == editedTarget }?.second
        currencyInput = if (isCoinAmount) null else editedTarget to input
        isCoinAmount = !isCoinAmount
        input = restored ?: targetInput()
    }

    fun setEstimate(
        draft: MApiPerpsDraftRequest,
        estimate: FuturesQuoteResult,
        revision: Int = positionRevision
    ) {
        val isCurrent = draft == this.draft && revision == positionRevision
        selectedDeposit = selectedDeposit?.asPaidIn(estimate.quote)
        // Else the source picked by itself would go back to the token as the old catalogue has it
        catalogue = catalogue.map { it.asPaidIn(estimate.quote) }
        if (!isCurrent) return
        // The draft of a routed token also has its price
        estimateDraft = this.draft
        this.estimate = if (isMargin && estimate.quote != null &&
            !estimate.quote.matchesMarginTarget(accountId, position, target, draft)
        ) {
            FuturesQuoteResult(null, "PerpsPositionChanged")
        } else {
            estimate
        }
    }

    private fun setTarget(dollars: BigDecimal) {
        editedTarget = dollars.takeIf { it.compareTo(currentTarget) != 0 }
        input = targetInput()
    }

    private fun targetInput(): TokenTradeAmountInput {
        coinsPrice = markPrice
        val dollars = editedTarget ?: return currentInput()
        return if (isCoinAmount) dollars.toCoinInput() else dollars.toFuturesInput()
    }

    private fun currentInput(): TokenTradeAmountInput {
        if (isCoinAmount) return currentTarget.toCoinInput()
        val value = FuturesCurrency.toInput(currentTarget, RoundingMode.HALF_UP)
        return TokenTradeAmountInput.of(value.unscaledValue(), value.scale())
    }

    private fun BigDecimal.toCoinInput(rounding: RoundingMode = RoundingMode.DOWN) =
        TokenTradeAmountInput.of(
            // A refresh can lose the price before the field returns to the currency
            if (markPrice > 0) {
                divide(BigDecimal.valueOf(markPrice), coinDecimals, rounding).unscaledValue()
            } else {
                BigInteger.ZERO
            },
            coinDecimals
        )

    // The minimum to come to in the field's unit
    private fun minimumText(usd: BigDecimal): String {
        if (!isCoinAmount || markPrice <= 0) return usd.toDouble().toFuturesMinimumString()
        return "${usd.toCoinInput(RoundingMode.UP).text} $symbol"
    }

    private companion object {
        const val USD_DECIMALS = 2
        const val COIN_DECIMALS = 8
        val QUOTED_COLLATERAL_STEP = BigDecimal("0.01")
        val SMALL_FEE_USD = BigDecimal("0.5")
    }
}
