package io.mywallet.app_air.uifutures.viewControllers.futuresOpen

import android.annotation.SuppressLint
import android.content.Context
import android.os.SystemClock
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.widgets.menu.WMenuPopup
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.fundingText
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.FuturesAmountVC
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.FuturesOrderPrefill
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.MIN_HYPERLIQUID_BALANCE
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.FuturesEditPositionView
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.formatOrderFee
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.loadFuturesFunding
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.networkFeeText
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.previewFuturesQuote
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFundingRequirements
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.stores.PerpsStore
import java.math.BigDecimal
import java.math.RoundingMode
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.launch

/** Opens an isolated long or short with the entered budget and the picked leverage. */
@SuppressLint("ViewConstructor")
class FuturesOpenPositionVC(
    context: Context,
    private val asset: MApiPerpsListedAsset,
    private val side: MApiPerpsSide,
    override val displayName: String,
    budget: String? = null,
    leverage: Int? = null,
    isFromBalance: Boolean = false,
    /** What a retried order fills the form in with */
    private val prefill: FuturesOrderPrefill? = null
) : FuturesAmountVC(context) {
    @Suppress("PropertyName")
    override val TAG = "FuturesOpenPosition"

    override val model =
        FuturesOpenPositionModel(asset, side, displayedAccount.accountId, budget, leverage).apply {
            if (budget != null) selectFunding(isFromBalance)
        }
    private var fundingJob: Job? = null
    private var lastCheckedFundingLeverage: Int? = null
    private var prefetchedFunding: PrefetchedFunding? = null

    private data class PrefetchedFunding(
        val leverage: Int,
        val walletBalance: BigDecimal?,
        val futuresBalance: BigDecimal?,
        val startedAt: Long,
        val wallet: Deferred<MApiPerpsFundingRequirements?>,
        val futures: Deferred<MApiPerpsFundingRequirements?>
    ) {
        fun cancel() {
            wallet.cancel()
            futures.cancel()
        }
    }

    override val amountView = FuturesEditPositionView(
        context,
        model,
        onLeverageTap = ::presentLeverage,
        onFundsAction = ::presentFundsAction,
        onFundingTap = ::presentFundingPicker,
        onChange = ::onInputChanged,
        onReview = ::openReview
    )

    override val navTitle: String
        get() = LocaleController.getStringWithKeyValues(
            if (side == MApiPerpsSide.SHORT) "\$perps_order_short" else "\$perps_order_long",
            listOf("%asset%" to displayName)
        )

    override val reviewedPosition: MApiPerpsNativePosition? = null

    override val explanationKeys = listOf("\$perps_position_size_hint")

    override fun setupViews() {
        prefill?.let(model::prefill)
        super.setupViews()
        refreshFunding()
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            is WalletEvent.PerpsPreviewPriceChanged -> {
                if (walletEvent.accountId == displayedAccount.accountId &&
                    walletEvent.assetId == model.asset.id
                ) {
                    refreshEstimate()
                }
            }

            WalletEvent.BalanceChanged -> onBalanceChanged()

            WalletEvent.TokensChanged -> onTokensChanged()

            WalletEvent.BaseCurrencyChanged -> onBaseCurrencyChanged()

            // A streamed price moves only the shown price; the estimate follows its own refreshes
            WalletEvent.PerpsPricesUpdated -> {
                val asset = PerpsStore.assetsById[model.asset.id]
                if (asset == null || asset == model.asset || holdsCoinPrice) return
                model.asset = asset
                updatePriceSubtitle()
                amountView.render()
                if (model.isPaidThroughRoute && model.isCoinAmount) refreshEstimate()
            }

            WalletEvent.PerpsUpdated -> {
                if (!holdsCoinPrice) {
                    PerpsStore.assetsById[model.asset.id]?.let { model.asset = it }
                }
                updatePriceSubtitle()
                refreshMissingFunding()
                refreshEstimate()
                amountView.render()
            }

            else -> {}
        }
    }

    override fun refreshFunding() {
        refreshEmptyFunding()
        scheduleEstimate()
    }

    override fun refreshSelectedFunding() {
        refreshEmptyFunding(reusePrefetch = true)
        scheduleEstimate()
    }

    override fun refreshBlockedFunding() {
        refreshEmptyFunding()
        refreshHeldEstimate()
    }

    override fun scheduleEstimate() {
        if (model.margin <= 0 || model.isFundingSourceLoading) {
            cancelEstimate()
            return
        }
        val key = model.currentKey
        estimate {
            val result = previewFuturesQuote(displayedAccount.accountId, model.draft(key))
            model.setEstimate(key, result)
            result
        }
    }

    override fun reviewRequest(): ReviewRequest {
        val key = model.currentKey
        return ReviewRequest(model.draft(key)) { model.setEstimate(key, it, fromReview = true) }
    }

    override fun menuItems(): List<WMenuPopup.Item> = listOfNotNull(
        model.currentEstimate?.formatOrderFee()?.let { menuItem("Fee", it) },
        model.currentEstimate?.networkFeeText(shouldRoundUsdc = true)?.let {
            menuItem("Network Fee", it)
        },
        menuItem("Funding Rate", fundingRateText()).apply { hasSeparator = true }
    )

    // An isolate, as `wrapLtrInRtl` would reverse the letters of the translated interval
    private fun fundingRateText(): String? = model.asset.context?.fundingText()?.let {
        if (LocaleController.isRTL) "\u2066$it\u2069" else it
    }

    private fun refreshMissingFunding() {
        if (fundingJob?.isActive == true) return
        if (model.hasAvailableCollateral && !model.isFundingSourceLoading &&
            !canCheckDefaultFunding()
        ) {
            return
        }
        refreshEmptyFunding()
    }

    private fun canChooseDefaultFunding(): Boolean = lastCheckedFundingLeverage != model.leverage &&
        !model.hasChosenFunding

    private fun canCheckDefaultFunding(): Boolean = canChooseDefaultFunding() &&
        model.hyperliquidBalance?.let { it > MIN_HYPERLIQUID_BALANCE } == true

    private fun refreshEmptyFunding(reusePrefetch: Boolean = false) {
        fundingJob?.cancel()
        val accountId = displayedAccount.accountId
        val waitsForBalance = canChooseDefaultFunding() && WalletCore.isBridgeReady &&
            PerpsStore.isLoadingPositions(accountId)
        val checksDefault = canCheckDefaultFunding()
        val fundingRequests = prefetchedFunding?.takeIf { reusePrefetch && it.isCurrent() } ?: run {
            prefetchedFunding?.cancel()
            if (checksDefault) prefetchFunding(accountId) else null
        }
        prefetchedFunding = fundingRequests
        val wasHoldingEstimate = model.isFundingSourceLoading
        model.isCheckingFundingSource = waitsForBalance || checksDefault
        val holdsEstimate = wasHoldingEstimate || model.isFundingSourceLoading
        amountView.render()

        if (waitsForBalance) {
            PerpsStore.loadSnapshot()
            return
        }

        fundingJob = scope.launch {
            val balance = model.hyperliquidBalance
            if (balance != null && canCheckDefaultFunding()) {
                val balanceKey = model.currentKey.copy(
                    amount = balance.setScale(2, RoundingMode.DOWN).toPlainString(),
                    isFromBalance = true,
                    deposit = null
                )
                val preview = previewFuturesQuote(accountId, model.draft(balanceKey))
                if (model.leverage == balanceKey.leverage && canCheckDefaultFunding()) {
                    val isConclusive = preview.quote != null ||
                        preview.error == "PerpsAmountTooSmall" ||
                        preview.error == "PerpsInsufficientBalance"
                    lastCheckedFundingLeverage = balanceKey.leverage.takeIf { isConclusive }
                    if (preview.quote != null) {
                        model.selectDefaultFunding()
                    }
                }
            }
            model.isCheckingFundingSource = false
            amountView.render()
            // An amount typed while the source was unknown is quoted now
            if (holdsEstimate) scheduleEstimate()

            val key = model.currentKey.copy(amount = "")
            val prefetched = fundingRequests?.takeIf { it.isCurrent() }
                ?.let { if (key.isFromBalance) it.futures else it.wallet }
                ?.await()
                ?.takeIf { fundingRequests.isCurrent() }
            if (prefetched == null && fundingRequests != null &&
                prefetchedFunding === fundingRequests
            ) {
                fundingRequests.cancel()
                prefetchedFunding = null
            }
            val funding = prefetched ?: loadFuturesFunding(accountId, model.draft(key))
            model.emptyFunding = funding
            amountView.render()
        }
    }

    /** Funding requested for the leverage, balances and source still shown. */
    private fun PrefetchedFunding.isCurrent(): Boolean = leverage == model.leverage &&
        walletBalance == model.walletBalance &&
        futuresBalance == model.hyperliquidBalance &&
        model.selectedDeposit == null &&
        SystemClock.elapsedRealtime() - startedAt < FUNDING_PREFETCH_MAX_AGE_MS

    private fun prefetchFunding(accountId: String?): PrefetchedFunding {
        val key = model.currentKey.copy(amount = "", deposit = null)
        val walletDraft = model.draft(key.copy(isFromBalance = false))
        val futuresDraft = model.draft(key.copy(isFromBalance = true))
        return PrefetchedFunding(
            key.leverage,
            model.walletBalance,
            model.hyperliquidBalance,
            SystemClock.elapsedRealtime(),
            wallet = scope.async { loadFuturesFunding(accountId, walletDraft) },
            futures = scope.async { loadFuturesFunding(accountId, futuresDraft) }
        )
    }

    private fun presentLeverage() {
        val window = window ?: return
        val margin = model.margin
        val key = model.currentKey
        val accountId = displayedAccount.accountId
        val nav = WNavigationController(
            window,
            WNavigationController.PresentationConfig(
                style = WNavigationController.PresentationStyle.BottomSheet,
                aboveKeyboard = true
            )
        )
        nav.setRoot(
            FuturesLeverageVC(
                context,
                maxLeverage = asset.maxLeverage,
                leverage = model.leverage,
                priceTitle = LocaleController.getStringWithKeyValues(
                    "\$perps_asset_price",
                    listOf("%asset%" to displayName)
                ),
                markPrice = model.markPrice,
                sizeDecimals = model.asset.szDecimals,
                estimate = model.liquidationPrice?.let { FuturesLeverageVC.Estimate(it) },
                loadEstimate = if (margin > 0 && accountId != null) {
                    { leverage ->
                        FuturesLeverageVC.Estimate(
                            WalletCore.call(
                                ApiMethod.Perps.GetLeverageEstimate(
                                    accountId,
                                    model.draft(key.copy(leverage = leverage))
                                )
                            ).liquidationPrice?.toDoubleOrNull()
                        )
                    }
                } else {
                    null
                }
            ) { leverage ->
                model.setLeverage(leverage)
                refreshEmptyFunding()
                onInputChanged()
            }
        )
        window.present(nav)
    }

    private companion object {
        const val FUNDING_PREFETCH_MAX_AGE_MS = 10_000L
    }
}
