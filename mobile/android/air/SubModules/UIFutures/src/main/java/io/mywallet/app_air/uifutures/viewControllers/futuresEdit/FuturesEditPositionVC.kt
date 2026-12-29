package io.mywallet.app_air.uifutures.viewControllers.futuresEdit

import android.annotation.SuppressLint
import android.content.Context
import io.mywallet.app_air.uicomponents.widgets.menu.WMenuPopup
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toPriceString
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.FuturesAmountVC
import io.mywallet.app_air.uifutures.viewControllers.futuresAmount.FuturesOrderPrefill
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.stores.PerpsStore
import java.math.BigDecimal
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** Changes the margin of a position, previewing the result before review. */
@SuppressLint("ViewConstructor")
class FuturesEditPositionVC(
    context: Context,
    position: MApiPerpsNativePosition,
    override val displayName: String,
    /** What a retried order fills the form in with */
    private val prefill: FuturesOrderPrefill? = null,
    private val marginTarget: BigDecimal? = null
) : FuturesAmountVC(context) {
    @Suppress("PropertyName")
    override val TAG = "FuturesEditPosition"

    override val model = FuturesEditPositionModel(position, displayedAccount.accountId).apply {
        this@FuturesEditPositionVC.marginTarget?.let(::prefillMargin)
    }

    private var shownPrice = model.markPrice

    override val amountView = FuturesEditPositionView(
        context,
        model,
        onMarginSelected = if (position.raw.leverage.type == "isolated") {
            model::selectMargin
        } else {
            null
        },
        onFundsAction = ::presentFundsAction,
        onFundingTap = ::presentFundingPicker,
        onChange = ::onInputChanged,
        onReview = ::openReview
    )

    override val navTitle: String
        get() = LocaleController.getStringWithKeyValues(
            if (model.position.side == MApiPerpsSide.SHORT) {
                "\$perps_edit_short"
            } else {
                "\$perps_edit_long"
            },
            listOf("%asset%" to model.position.symbol)
        )

    override val reviewedPosition: MApiPerpsNativePosition
        get() = model.position

    override val explanationKeys =
        listOf("\$perps_edit_liquidation_hint", "\$perps_position_size_hint")

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            is WalletEvent.PerpsPreviewPriceChanged -> {
                if (walletEvent.accountId == displayedAccount.accountId &&
                    walletEvent.assetId == model.position.asset?.id
                ) {
                    refreshEstimate()
                }
            }

            WalletEvent.BalanceChanged -> {
                followBalances()
                onBalanceChanged()
            }

            WalletEvent.TokensChanged -> onTokensChanged()

            WalletEvent.BaseCurrencyChanged -> onBaseCurrencyChanged()

            // A streamed price moves what is shown; changed coins take it with the next estimate
            WalletEvent.PerpsPricesUpdated -> {
                val price = model.markPrice
                if (price == shownPrice) return
                shownPrice = price
                model.followStreamedPrice()
                updatePriceSubtitle()
                amountView.render()
            }

            WalletEvent.PerpsUpdated -> {
                val assetId = model.position.asset?.id ?: return
                val isOutdated = PerpsStore.snapshotFor(displayedAccount.accountId)?.openPositions
                    ?.firstOrNull { it.assetId == assetId }
                    ?.let { model.refreshPosition(it, keepsRefusal) } == true
                // The Futures balance comes with the positions
                followBalances()
                updatePriceSubtitle()
                if (isOutdated) restartEstimate() else refreshEstimate()
                amountView.render()
            }

            else -> {}
        }
    }

    override fun setupViews() {
        prefill?.let(model::prefill)
        model.preselectFunding()
        super.setupViews()
        if (prefill != null || marginTarget != null) scheduleEstimate()
        followCoinPrice()
    }

    override fun viewWillAppear() {
        super.viewWillAppear()
        if (isViewConfigured) followBalances()
    }

    /** A changed amount keeps its source while a review or another screen covers the form */
    private fun followBalances() {
        if (model.isChanged && isDisappeared) return
        changeFunding(model::preselectFunding)
    }

    /** Changed coins take the streamed price only this often, so a price tick doesn't change the order */
    private fun followCoinPrice() {
        scope.launch {
            while (isActive) {
                delay(COIN_PRICE_REFRESH_INTERVAL_MS)
                if (model.hasOutdatedCoins) refreshEstimate()
            }
        }
    }

    override fun refreshFunding() = scheduleEstimate()

    override fun refreshBlockedFunding() = refreshHeldEstimate()

    override fun scheduleEstimate() {
        // Every quote takes the current price of the coins. The review keeps the money the form shows.
        if (model.revalueCoins()) amountView.render()
        if (!model.isChanged || model.targetMargin <= 0 || model.position.asset == null) {
            cancelEstimate()
            return
        }
        val draft = model.draft
        if (model.isMargin) {
            val reason = model.position.marginRestriction(displayedAccount.accountId)
            if (reason != null) {
                cancelEstimate()
                model.setEstimate(draft, FuturesQuoteResult(null, reason))
                amountView.render()
                return
            }
        }
        val revision = model.positionRevision
        estimate {
            val result = previewFuturesQuote(displayedAccount.accountId, draft)
            model.setEstimate(draft, result, revision)
            result
        }
    }

    override fun reviewRequest(): ReviewRequest {
        val draft = model.draft
        val revision = model.positionRevision
        val preview = model.currentEstimate
        return ReviewRequest(draft) { result ->
            val reviewed = result.quote
            val changed = reviewed != null && (
                preview?.kind != reviewed.kind ||
                    preview.paymentAmount != reviewed.paymentAmount ||
                    preview.previousCollateral != reviewed.previousCollateral
                )
            if (draft.marginTarget == true && changed) {
                model.setEstimate(draft, FuturesQuoteResult(null, "PerpsPositionChanged"))
            } else {
                model.setEstimate(draft, result, revision)
            }
        }
    }

    override fun menuItems(): List<WMenuPopup.Item> {
        val price = menuItem("Current Price", model.markPrice.toPriceString(model.sizeDecimals))
        if (model.isMargin && (!model.isIncrease || model.isFundedFromBalance)) {
            return listOf(
                price,
                menuItem("Futures Balance", model.hyperliquidBalance?.let { "$it USDC" })
            )
        }
        val quote = model.currentEstimate
        val networkFee = quote?.networkFeeText()
        return listOfNotNull(
            price,
            quote?.formatOrderFee()?.let {
                menuItem("Fee", it).apply { hasSeparator = networkFee == null }
            },
            networkFee?.let { menuItem("Network Fee", it).apply { hasSeparator = true } }
        )
    }

    private companion object {
        const val COIN_PRICE_REFRESH_INTERVAL_MS = 10_000L
    }
}
