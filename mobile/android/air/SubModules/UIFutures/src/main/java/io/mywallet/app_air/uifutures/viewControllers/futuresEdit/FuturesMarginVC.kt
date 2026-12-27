package io.mywallet.app_air.uifutures.viewControllers.futuresEdit

import io.mywallet.app_air.uicomponents.helpers.FuturesCurrency
import io.mywallet.app_air.uicomponents.helpers.paymentText
import io.mywallet.app_air.uicomponents.helpers.toFuturesAmountString
import io.mywallet.app_air.uicomponents.helpers.toFuturesFieldString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toPriceString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.wrapLtrInRtl
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.models.MBaseCurrency
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDraftRequest
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFill
import io.mywallet.app_air.walletcore.moshi.MApiPerpsMarginEstimate
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote
import io.mywallet.app_air.walletcore.moshi.PERPS_FUNDING_BALANCE
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_RUNNING
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN_REMOVAL
import io.mywallet.app_air.walletcore.moshi.isPerpsSwapFunding
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import java.math.BigDecimal
import java.math.RoundingMode

private const val CENT_DECIMALS = 2

internal fun MApiPerpsNativePosition.marginRestriction(accountId: String?): String? {
    if (accountId == null || AccountStore.activeAccountId != accountId ||
        !PerpsStore.canTrade(AccountStore.activeAccount)
    ) {
        return "PerpsUnavailable"
    }
    ConfigStore.perpsRegionAccess.refusalCode?.let { return it }
    if (PerpsStore.pendingOperation(accountId) != null) return "PerpsOperationPending"
    val asset = asset ?: return "PerpsIncompleteData"
    val snapshot = PerpsStore.snapshotFor(accountId) ?: return "PerpsIncompleteData"
    val current =
        snapshot.openPositions.firstOrNull { it.id == id } ?: return "PerpsPositionChanged"
    if (current.side != side || current.leverage != leverage || current.size != size ||
        current.collateral != collateral || current.raw.leverage.type != "isolated"
    ) {
        return "PerpsPositionChanged"
    }
    if (asset.dex in snapshot.unavailableDexs || asset.tradingAvailability?.isAvailable != true ||
        PerpsStore.isSnapshotExpired(snapshot) || snapshot.abstractionMode == null ||
        snapshot.abstractionMode == "dexAbstraction" ||
        snapshot.spendableUsdcByDex?.get(asset.dex)?.toBigDecimalOrNull() == null
    ) {
        return "PerpsIncompleteData"
    }
    return null
}

private val MApiPerpsQuote.marginDelta: BigDecimal?
    get() = (marginTopUp?.amount ?: paymentAmount).toBigDecimalOrNull()?.let {
        if (kind == PERPS_QUOTE_MARGIN_REMOVAL) -it else it
    }

/** A fresh quote must still transfer the reviewed difference on the same position. */
internal fun MApiPerpsQuote.matchesMarginTarget(
    account: String?,
    position: MApiPerpsNativePosition,
    target: BigDecimal,
    draft: MApiPerpsDraftRequest
): Boolean {
    val before = position.collateral.toBigDecimalOrNull() ?: return false
    val change = target - before
    val expectedKind = if (change.signum() > 0) PERPS_QUOTE_MARGIN else PERPS_QUOTE_MARGIN_REMOVAL
    val matchesFunding = when {
        change.signum() < 0 || draft.funding == PERPS_FUNDING_BALANCE ->
            funding == PERPS_FUNDING_BALANCE

        draft.depositFrom != null ->
            isPerpsSwapFunding(funding) && swapDeposit?.tokenId == draft.depositFrom?.tokenId

        else -> funding == null
    }
    return change.signum() != 0 && kind == expectedKind && marginTopUp != null &&
        accountId == account && assetId == position.assetId && !isCross &&
        matchesFunding && side == position.side &&
        leverage == position.leverage && entryPrice == position.raw.entryPx &&
        size == position.size && previousSize == position.size &&
        previousCollateral?.toBigDecimalOrNull()?.compareTo(before) == 0 &&
        collateral.toBigDecimalOrNull()?.compareTo(target) == 0 &&
        marginDelta?.compareTo(change) == 0
}

/** [current] is the margin of the position as the field shows it, in the base currency. */
internal fun MApiPerpsMarginEstimate.removalNotice(current: BigDecimal): String {
    if (removalRestricted || error == "PerpsMarketUnavailable") {
        return LocaleController.getString("PerpsMarginRemovalUnavailable")
    }
    val code = error
    val limits = removalLimits(current)
    return when {
        code == null -> listOfNotNull(
            limits,
            LocaleController.getString("PerpsMarginRemovalWarning")
        ).joinToString("\n")

        code == PERPS_INSUFFICIENT_MARGIN_ERROR && limits != null -> limits

        else -> futuresErrorText(code)
    }
}

/**
 * What must stay and what can go, both in the base currency. The field takes whole cents, so the minimum
 * is rounded up to pass once typed. What can go is what it leaves of the [current] margin on screen, so
 * taking it off passes too.
 */
private fun MApiPerpsMarginEstimate.removalLimits(current: BigDecimal): String? {
    val minimum = minimumCollateral?.toBigDecimalOrNull()
        ?.setScale(CENT_DECIMALS, RoundingMode.UP)
        ?.let { FuturesCurrency.toInput(it, RoundingMode.UP) } ?: return null
    val removable = (current - minimum).takeIf { it.signum() > 0 }
    return listOfNotNull(
        LocaleController.getStringWithKeyValues(
            "\$perps_margin_minimum",
            listOf("%amount%" to wrapLtrInRtl(minimum.toFuturesFieldString()))
        ),
        removable?.let {
            LocaleController.getStringWithKeyValues(
                "\$perps_margin_removable",
                listOf("%amount%" to wrapLtrInRtl(it.toFuturesFieldString()))
            )
        }
    ).joinToString(" ")
}

/** A reviewed transfer shows invested collateral. The remote journal only reports equity. */
internal fun MApiPerpsQuote.marginActivity(result: MApiPerpsOperation, coin: String?) =
    MApiPerpsFill(
        eventKind = kind,
        activityId = result.activityId ?: result.id,
        coin = coin ?: assetId.substringAfterLast(':'),
        positionSide = side,
        marginAmount = marginTopUp?.amount ?: paymentAmount,
        leverage = leverage,
        collateralBefore = previousCollateral,
        collateralAfter = collateral,
        status = if (result.state == PERPS_OPERATION_RUNNING) "pending" else result.state,
        time = result.createdAt,
        fee = estimatedFees?.total
    )

internal fun MApiPerpsQuote.marginChanges(
    sizeDecimals: Int?,
    currency: MBaseCurrency = FuturesCurrency.currency,
    rate: Double = FuturesCurrency.rate
): List<Pair<String, String>> {
    val balance = marginTopUp?.maxMarginAmount?.toBigDecimalOrNull()
    val remaining = marginDelta?.let { balance?.minus(it) }
    fun usdc(amount: BigDecimal?) = amount?.let { it.paymentText() + " USDC" } ?: "—"
    fun price(value: String?) =
        value?.toDoubleOrNull()?.toPriceString(sizeDecimals, currency, rate) ?: "—"
    fun invested(value: String?) =
        value?.toDoubleOrNull()?.toFuturesAmountString(currency = currency, rate = rate) ?: "—"

    // Two prices have no letters, so without a direction set they swap places in Arabic
    fun change(before: String, after: String) = wrapLtrInRtl("$before → $after")

    val fromBalance = funding == PERPS_FUNDING_BALANCE
    val paymentKey = if (kind == PERPS_QUOTE_MARGIN_REMOVAL) "You Receive" else "You Pay"
    return listOfNotNull(
        (paymentKey to usdc(paymentAmount.toBigDecimalOrNull())).takeIf { fromBalance },
        ("PerpsBalance" to change(usdc(balance), usdc(remaining))).takeIf { fromBalance },
        "Invested" to change(invested(previousCollateral), invested(collateral)),
        "Liquidation Price" to change(price(liquidationPrice), price(estimatedLiquidationPrice))
    )
}
