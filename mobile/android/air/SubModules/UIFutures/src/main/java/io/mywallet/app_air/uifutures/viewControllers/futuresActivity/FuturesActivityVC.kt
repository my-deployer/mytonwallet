package io.mywallet.app_air.uifutures.viewControllers.futuresActivity

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.text.Spannable
import android.text.SpannableString
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import androidx.core.view.isVisible
import io.mywallet.app_air.icons.R
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.showAlert
import io.mywallet.app_air.uicomponents.commonViews.HeaderActionsView
import io.mywallet.app_air.uicomponents.commonViews.KeyValueRowView
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.helpers.spans.WTypefaceSpan
import io.mywallet.app_air.uicomponents.helpers.toFuturesAmountString
import io.mywallet.app_air.uicomponents.helpers.toFuturesMoneyString
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.viewControllers.ActivityDetailsVC
import io.mywallet.app_air.uicomponents.widgets.WAlertLabel
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uifutures.FuturesScreen
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.formatFuturesChange
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.formatFuturesDuration
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.futuresInvestedHint
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toFillSlippageString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toPriceString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toUsdcString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toWithdrawalUsdcText
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.wrapLtrInRtl
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesReceipt.Event
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesReceipt.Tone
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.futuresErrorText
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.marginActivity
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.formatDateAndTime
import io.mywallet.app_air.walletbasecontext.utils.formatStartEndAddress
import io.mywallet.app_air.walletbasecontext.utils.requireDrawableCompat
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.moshi.MApiPerpsActivityType
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFill
import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.MApiTransaction
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.OperationsStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.util.Date

/**
 * The receipt of a Futures trade, order or withdrawal, as iOS's `PerpsPositionReceiptVC`: a sheet that opens half way
 * with the title and its date, the coin with the direction and leverage on it, the amount and what it is, and
 * Details and Share; expanded, it shows the details.
 */
@SuppressLint("ViewConstructor")
class FuturesActivityVC internal constructor(
    context: Context,
    private val receipt: FuturesReceipt,
    /** A margin transfer awaiting confirmation from the venue. */
    private val pendingMargin: MApiPerpsFill? = null
) : ActivityDetailsVC(context),
    FuturesScreen,
    WalletCore.EventObserver {
    @Suppress("PropertyName")
    override val TAG = "FuturesActivity"

    private val summaryView = if (receipt.isBalanceWithdrawal) {
        FuturesActivityHeaderView(
            context,
            asset = null,
            side = null,
            badgeText = null,
            amount = withdrawal?.receiveAmount,
            isSensitiveData = true,
            iconContent = TokenStore.getToken(PERPS_PAYMENT_TOKEN_ID)?.let {
                Content.of(it, false)
            },
            amountGap = AMOUNT_GAP,
            amountSymbol = FuturesReceipt.USDC
        )
    } else {
        FuturesActivityHeaderView(
            context,
            receipt.asset,
            receipt.side,
            badgeText(),
            receipt.summaryAmount,
            previousAmount = receipt.summaryPreviousMargin,
            showsSign = receipt.showsPlus,
            amountColor = toneColor(),
            isSensitiveData = true,
            caption = receipt.summaryTitleKey?.let(LocaleController::getString),
            amountGap = AMOUNT_GAP
        )
    }

    private val statusLabel = if (receipt.statusMessage != null || pendingMargin != null) {
        WAlertLabel(context, receipt.statusMessage, WColor.Red.color, coloredText = true).apply {
            isVisible = receipt.statusMessage != null
        }
    } else {
        null
    }

    override val headerView = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(0, HEADER_TOP_PADDING.dp, 0, HEADER_BOTTOM_PADDING.dp)
        addView(summaryView, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        statusLabel?.let { label ->
            addView(
                label,
                LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                    topMargin = NOTICE_GAP.dp
                    marginStart = NOTICE_SIDE_PADDING.dp
                    marginEnd = NOTICE_SIDE_PADDING.dp
                }
            )
        }
    }

    override fun actions() = listOfNotNull(
        HeaderActionsView.Item(
            HeaderActionsView.Identifier.SHARE,
            context.requireDrawableCompat(R.drawable.ic_act_share_outline),
            LocaleController.getString("Share")
        ).takeIf { receipt.canShare }
    )

    override fun onAction(identifier: HeaderActionsView.Identifier) {
        if (identifier == HeaderActionsView.Identifier.SHARE) sharePressed()
    }

    private val sectionViews = ArrayList<LinearLayout>()
    override val detailsView = LinearLayout(context).apply {
        id = View.generateViewId()
        orientation = LinearLayout.VERTICAL
        if (receipt.isLiquidated || receipt.isPartiallyLiquidated) {
            addView(
                liquidationNoticeView(),
                LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                    bottomMargin = ViewConstants.GAP.dp
                }
            )
        }
        val sections = detailSections() + listOf(
            listOfNotNull(
                receipt.remainingCollateral?.let {
                    row(
                        "PerpsUnallocatedCollateral",
                        it.toUsdcString(FuturesReceipt.USDC, isEstimated = true),
                        hint = LocaleController.getString("PerpsUnallocatedCollateralHint")
                    )
                }
            ),
            listOfNotNull(
                receipt.transferId?.takeIf { it.isNotEmpty() }?.let {
                    futuresTransferIdRow(it, receipt.transferChain)
                }
            )
        )
        sections.filter { it.isNotEmpty() }.forEachIndexed { index, rows ->
            rows.forEachIndexed { rowIndex, row -> row.setLast(rowIndex == rows.lastIndex) }
            val section = LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                rows.forEach { addView(it, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)) }
            }
            sectionViews.add(section)
            addView(
                section,
                LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                    if (index > 0 || receipt.isLiquidated) topMargin = ViewConstants.GAP.dp
                }
            )
            // A withdrawal tells under its figures how far it got
            if (index ==
                0
            ) {
                receipt.balanceWithdrawalNoteKey?.takeIf { receipt.isBalanceWithdrawal }?.let {
                    addView(
                        noteView(LocaleController.getString(it)),
                        LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                            topMargin = NOTE_GAP.dp
                            marginStart = NOTE_SIDE_PADDING.dp
                            marginEnd = NOTE_SIDE_PADDING.dp
                        }
                    )
                }
            }
        }
    }

    override fun setupViews() {
        super.setupViews()
        if (pendingMargin != null) WalletCore.registerObserver(this)
        setNavTitle(LocaleController.getString(receipt.titleKey), animated = false)
        setNavSubtitle(
            Date(receipt.timestamp).formatDateAndTime(usesFullMonth = true),
            animated = false
        )
    }

    override fun viewWillAppear() {
        super.viewWillAppear()
        if (pendingMargin != null) {
            PerpsStore.watch(this, isWatchingOperation = true)
            updateMargin()
        }
    }

    override fun viewWillDisappear() {
        super.viewWillDisappear()
        if (pendingMargin != null) PerpsStore.unwatch(this)
    }

    override fun onDestroy() {
        if (pendingMargin != null) WalletCore.unregisterObserver(this)
        super.onDestroy()
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        if (walletEvent == WalletEvent.PerpsUpdated ||
            walletEvent == WalletEvent.OperationsUpdated
        ) {
            updateMargin()
        }
    }

    // Keep the receipt in sync with the margin transfer status.
    private fun updateMargin() {
        val margin = pendingMargin ?: return
        val accountId = AccountStore.activeAccountId ?: return
        val operationId = (receipt.event as? Event.MarginChange)?.reviewedOperationId
        // PerpsStore drops settled orders. The SDK operation keeps the reason for a failure.
        val operation = OperationsStore.operations(accountId).firstOrNull {
            if (operationId != null) {
                it.id == operationId
            } else {
                margin.activityId != null && (it.order?.activityId ?: it.id) == margin.activityId
            }
        }
        val activityId = operation?.order?.activityId ?: margin.activityId
        val updated = PerpsStore.marginActivities(accountId).firstOrNull {
            it.activityId == activityId && it.coin == margin.coin &&
                it.status != margin.status
        } ?: return
        val settled = if (operationId != null) {
            FuturesReceipt.fromMargin(
                margin.copy(status = updated.status),
                receipt.asset,
                LocaleController::getString,
                reviewedOperationId = operationId
            )
        } else {
            FuturesReceipt.fromFill(updated, LocaleController::getString)
        }
        setNavTitle(LocaleController.getString(settled.titleKey), animated = false)
        summaryView.updateAmount(settled.summaryPreviousMargin, settled.summaryAmount)
        val message = operation?.error?.message?.takeIf { updated.isFailed && it.isNotBlank() }
            ?.let { futuresErrorText(it) } ?: settled.statusMessage
        if (statusLabel != null && statusLabel.text?.toString() != message.orEmpty()) {
            statusLabel.text = message
            statusLabel.isVisible = message != null
            headerHeightChanged()
        }
    }

    override fun updateTheme() {
        super.updateTheme()
        summaryView.updateTheme()
        sectionViews.forEach {
            it.setBackgroundColor(
                WColor.Background.color,
                ViewConstants.BLOCK_RADIUS.dp,
                clipToBounds = true
            )
        }
    }

    private val withdrawal: FuturesReceipt.Withdrawal?
        get() = (receipt.event as? Event.BalanceWithdrawal)?.withdrawal

    // A profit is green, and a loss reads in the text color, as a sent transfer does
    private fun toneColor(): WColor? = WColor.Green.takeIf { receipt.summaryTone == Tone.POSITIVE }

    private fun badgeText(): String = if (receipt.leverage > 0) {
        "${receipt.leverage}x ${receipt.side.title}"
    } else {
        receipt.side.title
    }

    private fun heldDuration(millis: Long): String {
        val minutes = (millis / MINUTE_MS).coerceAtLeast(1)
        val hours = minutes / 60
        val days = hours / 24
        return when {
            days > 0 -> formatFuturesDuration(days = days, hours = hours % 24)
            hours > 0 -> formatFuturesDuration(hours = hours, minutes = minutes % 60)
            else -> formatFuturesDuration(minutes = minutes)
        }
    }

    private fun detailSections(): List<List<KeyValueRowView>> = when (val event = receipt.event) {
        Event.Opened, Event.LeverageChanged, is Event.Increased -> metricsSections()
        is Event.Reduced -> reducedSections(event)
        is Event.Closed -> outcomeSections(event.outcome)
        is Event.Liquidated -> outcomeSections(event.outcome)
        is Event.BalanceWithdrawal -> withdrawalSections(event.withdrawal)
        is Event.MarginChange -> marginSections(event)
    }

    /** An open, an increase or a change of leverage: the position's size, its prices, and what it was paid with */
    private fun metricsSections(): List<List<KeyValueRowView>> {
        val previous = receipt.previous
        return listOf(
            listOf(positionSizeRow(previous)),
            listOfNotNull(
                row(
                    LocaleController.getStringWithKeyValues(
                        "\$perps_asset_price",
                        listOf("%asset%" to assetName())
                    ),
                    priceText(receipt.price),
                    isKey = false
                ),
                slippageRow()
            ),
            listOf(
                row(
                    if (receipt.event == Event.Opened) "You Pay" else "You Paid",
                    usdcText(receipt.paymentAmount),
                    isSensitiveData = true
                ),
                feeSummaryRow()
            )
        )
    }

    /**
     * A reduction: its result, its size and prices, and what reached the wallet. A liquidation forced pays nothing out.
     */
    private fun reducedSections(event: Event.Reduced): List<List<KeyValueRowView>> = listOf(
        listOf(profitLossRow(event.profitLoss)),
        listOfNotNull(
            positionSizeRow(event.previous, isReduction = true),
            row(
                if (event.isPartialLiquidation) {
                    "Entry / Liquidation Price"
                } else {
                    "Entry / Exit Price"
                },
                "${priceText(event.entryPrice)} / ${priceText(receipt.price)}"
            ),
            slippageRow()
        ),
        listOfNotNull(
            row("You Received", usdcText(receipt.paymentAmount), isSensitiveData = true)
                .takeIf { !event.isPartialLiquidation },
            feeSummaryRow()
        )
    )

    /**
     * A closed or liquidated position: what was invested, and what remained of a liquidation, as the header shows the
     * result; the size and prices; how long it was held; and what reached the wallet and the fees. Unknown values stay
     * out.
     */
    private fun outcomeSections(outcome: FuturesReceipt.Outcome): List<List<KeyValueRowView>> {
        val result = outcome.closingValue?.takeIf { receipt.isLiquidated }?.let {
            row(
                "Closing Value",
                it.toFuturesAmountString(),
                hint = LocaleController.getString("\$perps_closing_value_hint"),
                isSensitiveData = true
            )
        }
        val prices = listOfNotNull(
            if (outcome.entryPrice != null || outcome.exitPrice != null) {
                row(
                    if (receipt.isLiquidated) "Entry / Liquidation Price" else "Entry / Exit Price",
                    "${priceText(outcome.entryPrice)} / ${priceText(outcome.exitPrice)}"
                )
            } else {
                null
            },
            slippageRow()
        )
        val availableFeeRows = receipt.feeRows.filter { it.value != null }
        val received = listOfNotNull(
            receipt.paymentAmount?.let {
                row("You Received", usdcText(it), isSensitiveData = true)
            },
            feeText()?.takeIf { availableFeeRows.isEmpty() }?.let {
                row(
                    "Fees",
                    it,
                    hint = LocaleController.getString("\$perps_fees_hint"),
                    isSensitiveData = true
                )
            }
        )
        return listOf(
            listOfNotNull(
                outcome.invested?.let {
                    row(
                        "Invested",
                        it.toFuturesMoneyString(),
                        hint = futuresInvestedHint(),
                        isSensitiveData = true
                    )
                },
                result
            ),
            listOfNotNull(
                receipt.positionSize?.let {
                    row(
                        receipt.positionSizeTitleKey,
                        it.toFuturesAmountString(),
                        hint = if (receipt.isTradeSize) {
                            null
                        } else {
                            LocaleController.getString("\$perps_position_size_details_hint")
                        },
                        isSensitiveData = true
                    )
                }
            ) + prices,
            listOfNotNull(
                outcome.heldMillis?.let { row("Time in Position", heldDuration(it)) }
            ),
            if (availableFeeRows.isNotEmpty()) {
                received + feeSummaryRow(availableFeeRows)
            } else {
                received
            }
        )
    }

    private fun marginSections(event: Event.MarginChange): List<List<KeyValueRowView>> = listOf(
        listOfNotNull(
            row(event.actionKey, usdcText(receipt.paymentAmount), isSensitiveData = true),
            receipt.fee?.let {
                row(
                    "Fees",
                    usdcText(it),
                    hint = LocaleController.getString("PerpsFeeEstimateHint"),
                    isSensitiveData = true
                )
            }
        )
    )

    private fun withdrawalSections(
        withdrawal: FuturesReceipt.Withdrawal
    ): List<List<KeyValueRowView>> {
        val rows = listOfNotNull(
            FuturesReceipt.FeeRow("PerpsBridgeFee", withdrawal.bridgeFee),
            withdrawal.firstTransferFee?.let {
                FuturesReceipt.FeeRow("PerpsFirstWithdrawalFee", it)
            }
        )
        return listOf(
            listOf(
                row(
                    "PerpsWithdrawalFromHyperliquid",
                    withdrawal.amount?.toWithdrawalUsdcText() ?: EMPTY_VALUE,
                    isSensitiveData = true
                ),
                feeSummaryRow(
                    rows,
                    fee = withdrawal.fee?.toWithdrawalUsdcText() ?: EMPTY_VALUE,
                    rowText = { it.toWithdrawalUsdcText() }
                ),
                row(
                    "PerpsWithdrawalToWallet",
                    withdrawal.destination?.formatStartEndAddress(ADDRESS_EDGE, ADDRESS_EDGE)
                        ?: EMPTY_VALUE
                )
            )
        )
    }

    private fun positionSizeRow(
        previous: FuturesReceipt.Change?,
        isReduction: Boolean = false
    ): KeyValueRowView {
        val hint = when {
            receipt.isTradeSize -> null
            isReduction || previous != null -> "\$perps_position_size_change_hint"
            else -> "\$perps_position_size_details_hint"
        }
        return row(
            receipt.positionSizeTitleKey,
            formatFuturesChange(
                previous?.positionSize?.takeIf { !receipt.isTradeSize }?.toString(),
                receipt.positionSize?.toString()
            ),
            hint = hint?.let(LocaleController::getString),
            isSensitiveData = true
        )
    }

    private fun profitLossRow(profitLoss: Double?): KeyValueRowView {
        val isLoss = profitLoss != null && profitLoss < 0
        val value = profitLoss?.let {
            // A loss reads in the text color, as a sent transfer does
            val color = if (it > 0) WColor.Green else WColor.PrimaryText
            SpannableString(
                wrapLtrInRtl(it.toFuturesAmountString(showPositiveSign = true))
            ).apply {
                setSpan(
                    ForegroundColorSpan(color.color),
                    0,
                    length,
                    Spannable.SPAN_EXCLUSIVE_EXCLUSIVE
                )
            }
        } ?: EMPTY_VALUE
        return row(
            if (isLoss) "Loss" else "Profit",
            value,
            hint = LocaleController.getString(
                if (isLoss) "\$perps_loss_hint" else "\$perps_profit_hint"
            ),
            isSensitiveData = true
        )
    }

    /** How far the order went from the price the user confirmed, once that is worth showing */
    private fun slippageRow(): KeyValueRowView? {
        val slippage = receipt.slippage ?: return null
        return row(
            "Slippage",
            wrapLtrInRtl(slippage.value.toFillSlippageString()),
            hint = LocaleController.getStringWithKeyValues(
                "\$perps_slippage_receipt_hint",
                listOf("%price%" to wrapLtrInRtl(priceText(slippage.reviewedPrice)))
            )
        )
    }

    /** The fee, its parts in its hint, and that it was estimated */
    private fun feeSummaryRow(
        rows: List<FuturesReceipt.FeeRow> = receipt.feeRows,
        fee: CharSequence = feeText() ?: EMPTY_VALUE,
        rowText: (Double) -> String = ::feeAmountText
    ): KeyValueRowView {
        val sections = mutableListOf<String>()
        if (rows.isNotEmpty()) {
            sections += rows.joinToString("\n") { row ->
                LocaleController.getString(row.titleKey) + ": " +
                    (row.value?.let(rowText) ?: EMPTY_VALUE)
            }
        } else {
            sections += LocaleController.getString("\$perps_fees_hint")
        }
        if (receipt.feesAreEstimated) sections += LocaleController.getString("PerpsFeeEstimateHint")
        return row("Fee", fee, hint = sections.joinToString("\n\n"), isSensitiveData = true)
    }

    private fun feeText(): String? = when {
        receipt.fee != null -> receipt.fee.toUsdcString(receipt.feeSymbol, isEstimated = false)
        receipt.isFeeAtExecution -> LocaleController.getString("PerpsFeesAtExecution")
        else -> null
    }

    private fun feeAmountText(amount: Double): String =
        amount.toUsdcString(FuturesReceipt.USDC, isEstimated = false)

    private fun priceText(price: Double?): String =
        price?.toPriceString(receipt.asset?.szDecimals) ?: EMPTY_VALUE

    private fun usdcText(amount: Double?): String =
        amount?.toUsdcString(FuturesReceipt.USDC, isEstimated = false) ?: EMPTY_VALUE

    private fun assetName(): String =
        receipt.asset?.displayName ?: receipt.asset?.symbol ?: FuturesReceipt.USDC

    private fun liquidationNoticeView(): WAlertLabel {
        val title = LocaleController.getString(
            if (receipt.isPartiallyLiquidated) {
                "\$perps_partially_liquidated_title"
            } else {
                "\$perps_liquidated_title"
            }
        )
        val text = SpannableStringBuilder(title)
            .append("\n")
            .append(LocaleController.getString("\$perps_liquidated_message"))
        text.setSpan(WTypefaceSpan(WFont.Bold), 0, title.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        return WAlertLabel(context, text, WColor.Red.color, coloredText = true)
    }

    private fun noteView(text: String) = WLabel(context).apply {
        setStyle(NOTE_SIZE)
        setTextColor(WColor.SecondaryText.color)
        this.text = text
    }

    private fun row(
        key: String,
        value: CharSequence,
        hint: String? = null,
        isSensitiveData: Boolean = false,
        isKey: Boolean = true
    ) = KeyValueRowView(context, if (isKey) LocaleController.getString(key) else key, value).apply {
        this.isSensitiveData = isSensitiveData
        hint?.let { setHint { showAlert(this.key, it) } }
    }

    /** As iOS shares a receipt: what it is, when, its size and price or where a withdrawal goes, and the result */
    private fun sharePressed() {
        val lines = mutableListOf(
            LocaleController.getString(receipt.titleKey) + " · " + assetName(),
            Date(receipt.timestamp).formatDateAndTime(usesFullMonth = true)
        )
        val withdrawal = withdrawal
        if (withdrawal != null) {
            lines += LocaleController.getString("You Receive") + ": " +
                (withdrawal.receiveAmount?.toWithdrawalUsdcText() ?: EMPTY_VALUE)
            lines += LocaleController.getString("PerpsWithdrawalToWallet") + ": " +
                (
                    withdrawal.destination?.formatStartEndAddress(ADDRESS_EDGE, ADDRESS_EDGE)
                        ?: EMPTY_VALUE
                    )
        } else if (receipt.event is Event.MarginChange) {
            lines +=
                LocaleController.getString(receipt.event.actionKey) + ": " +
                usdcText(receipt.paymentAmount)
        } else {
            lines += LocaleController.getString(receipt.positionSizeTitleKey) + ": " +
                (receipt.positionSize?.toFuturesAmountString() ?: EMPTY_VALUE)
            lines += LocaleController.getString("Price") + ": " + priceText(receipt.price)
        }
        val profitLoss = when (val event = receipt.event) {
            is Event.Closed -> event.outcome.profitLoss to true
            is Event.Liquidated -> event.outcome.profitLoss to true
            is Event.Reduced -> event.profitLoss to true
            else -> null to false
        }
        if (profitLoss.second) {
            val value = profitLoss.first
            lines +=
                LocaleController.getString(if (value != null && value < 0) "Loss" else "Profit") +
                ": " +
                (value?.toFuturesAmountString(showPositiveSign = true) ?: EMPTY_VALUE)
        }
        receipt.transferId?.let {
            lines += LocaleController.getString("Operation ID") + ": " + it
        }
        val shareIntent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, lines.joinToString("\n"))
        }
        window?.startActivity(
            Intent.createChooser(shareIntent, LocaleController.getString("Share"))
        )
    }

    private companion object {
        const val EMPTY_VALUE = "—"
        const val MINUTE_MS = 60_000L
        const val AMOUNT_GAP = 24f
        const val HEADER_TOP_PADDING = 24
        const val HEADER_BOTTOM_PADDING = 26
        const val NOTICE_GAP = 12
        const val NOTICE_SIDE_PADDING = 16
        const val NOTE_SIZE = 13f
        const val NOTE_GAP = 8
        const val NOTE_SIDE_PADDING = 16
        const val ADDRESS_EDGE = 6
    }
}

/**
 * A trade's receipt, with how far it went from the price of the order of this app that made it, as in progress while
 * the operation of a row of the wallet feed is still under way
 */
internal fun WViewController.presentFuturesActivity(
    activity: MApiPerpsFill,
    isPending: Boolean = false
) {
    val receipt = FuturesReceipt.fromFill(
        activity,
        LocaleController::getString,
        PerpsStore.reviewedQuote(AccountStore.activeAccountId, activity.oid)
    )
    presentFuturesReceipt(
        if (isPending && !activity.isFailed) {
            receipt.copy(status = FuturesReceipt.Status.Pending)
        } else {
            receipt
        },
        pendingMargin = activity.takeIf {
            it.activityType == MApiPerpsActivityType.MARGIN && it.status == "pending"
        }
    )
}

/**
 * The receipt of an order the SDK recorded, or of a withdrawal of the balance, with how it stands; false where it
 * has none, as an order without the quote it was reviewed with
 */
internal fun WViewController.presentFuturesOperationReceipt(
    operation: MApiPerpsOperation,
    fill: MApiPerpsFill?
): Boolean {
    val localize = { key: String -> LocaleController.getString(key) }
    val errorText = { error: String? -> futuresErrorText(error.orEmpty()) }
    val receipt = if (operation.balanceWithdrawal != null) {
        FuturesReceipt.fromBalanceWithdrawal(operation, localize, errorText)
    } else {
        FuturesReceipt.fromOperation(
            operation,
            PerpsStore.assetsById[operation.assetId],
            fill,
            localize,
            errorText
        )
    } ?: return false
    val pendingMargin = if (receipt.event is Event.MarginChange &&
        receipt.status == FuturesReceipt.Status.Pending
    ) {
        operation.reviewedQuote?.marginActivity(operation, receipt.asset?.name)
    } else {
        null
    }
    presentFuturesReceipt(receipt, pendingMargin)
    return true
}

private fun WViewController.presentFuturesReceipt(
    receipt: FuturesReceipt,
    pendingMargin: MApiPerpsFill? = null
) {
    val window = window ?: return
    val nav = WNavigationController(
        window,
        WNavigationController.PresentationConfig(
            style = WNavigationController.PresentationStyle.BottomSheet
        )
    )
    nav.setRoot(FuturesActivityVC(context, receipt, pendingMargin))
    window.present(nav)
}

/**
 * Opens the receipt of a perps row of the wallet feed, as still under way while the row is pending. Says whether
 * there is one: a wallet whose Futures is not on has no receipts, and neither has a row that is no trade.
 */
fun WViewController.presentWalletFuturesActivity(
    accountId: String,
    activity: MApiTransaction.Perps
): Boolean {
    if (!ConfigStore.isFuturesEnabled) return false
    val fill = PerpsStore.fillOf(accountId, activity) ?: return false
    presentFuturesActivity(fill, isPending = activity.isPendingForUser())
    return true
}
