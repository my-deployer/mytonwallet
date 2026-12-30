package io.mywallet.app_air.uifutures.viewControllers.futuresOperation

import android.annotation.SuppressLint
import android.content.Context
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.appcompat.widget.AppCompatImageView
import androidx.constraintlayout.widget.ConstraintLayout
import androidx.constraintlayout.widget.ConstraintSet
import androidx.core.view.forEach
import androidx.core.view.isGone
import androidx.core.view.isVisible
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.base.showAlert
import io.mywallet.app_air.uicomponents.commonViews.KeyValueRowView
import io.mywallet.app_air.uicomponents.commonViews.cells.activity.PerpsActivityRow
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.extensions.setPaddingDp
import io.mywallet.app_air.uicomponents.helpers.WFont
import io.mywallet.app_air.uicomponents.image.Content
import io.mywallet.app_air.uicomponents.viewControllers.ActivityDetailsVC
import io.mywallet.app_air.uicomponents.widgets.WAlertLabel
import io.mywallet.app_air.uicomponents.widgets.WButton
import io.mywallet.app_air.uicomponents.widgets.WLabel
import io.mywallet.app_air.uicomponents.widgets.WThemedView
import io.mywallet.app_air.uicomponents.widgets.WView
import io.mywallet.app_air.uicomponents.widgets.setBackgroundColor
import io.mywallet.app_air.uifutures.FuturesPasscodeConfirmVC
import io.mywallet.app_air.uifutures.FuturesScreen
import io.mywallet.app_air.uifutures.viewControllers.futures.cells.message
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.FuturesWithdrawalStatus
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toCoinAmountString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toPriceString
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.toWithdrawalUsdcText
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.withdrawalStatus
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesActivityHeaderView
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.FuturesReceipt
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.futuresTransferIdRow
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.isTradeOf
import io.mywallet.app_air.uifutures.viewControllers.futuresActivity.presentFuturesActivity
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.PERPS_QUOTE_EXPIRED_ERROR
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.futuresErrorText
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.futuresPaymentSymbol
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayAdapter
import io.mywallet.app_air.uifutures.viewControllers.operations.OperationDisplayData
import io.mywallet.app_air.uifutures.viewControllers.operations.perpsWithdrawalFailedTitle
import io.mywallet.app_air.uipasscode.ProtectedActionAuth
import io.mywallet.app_air.uipasscode.viewControllers.passcodeConfirm.PasscodeViewState
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.ViewConstants
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletbasecontext.theme.color
import io.mywallet.app_air.walletbasecontext.utils.formatDateAndTime
import io.mywallet.app_air.walletbasecontext.utils.formatStartEndAddress
import io.mywallet.app_air.walletcontext.utils.colorWithAlpha
import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.models.blockchain.MBlockchain
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFill
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_AUTHORIZATION
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_FAILED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_PARTIAL
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_RUNNING
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_UNKNOWN
import io.mywallet.app_air.walletcore.moshi.PERPS_PARTIAL_FILL_ERROR
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_WITHDRAW
import io.mywallet.app_air.walletcore.moshi.PERPS_WITHDRAWAL_REJECTED_ERROR
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.OperationsStore
import io.mywallet.app_air.walletcore.stores.PerpsStore
import io.mywallet.app_air.walletcore.stores.TokenStore
import java.util.Date
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

private const val EXECUTION_UNKNOWN_ERROR = "PerpsExecutionUnknown"
private val PRE_SUBMISSION_ERRORS = listOf(
    "PerpsUnchanged",
    "PerpsReviewChanged",
    "PerpsNetworkFeeChanged",
    PERPS_QUOTE_EXPIRED_ERROR,
    "PerpsUnsupportedAccount",
    "PerpsOperationPending",
    "PerpsInvalidOperation"
)

/** The status of an order or a withdrawal, in a sheet as Activity shows an action */
internal fun WViewController.presentFuturesOperation(operation: MApiPerpsOperation) {
    val window = window ?: return
    val nav = WNavigationController(
        window,
        WNavigationController.PresentationConfig(
            style = WNavigationController.PresentationStyle.BottomSheet
        )
    )
    nav.setRoot(FuturesOperationVC(context, operation.accountId, operation.id, operation))
    window.present(nav)
}

internal fun futuresOperationSymbol(operation: MApiPerpsOperation): String =
    PerpsStore.snapshotFor(operation.accountId)?.assets
        ?.firstOrNull { it.id == operation.assetId }?.symbol
        ?: operation.assetId.substringAfterLast(":")

internal fun futuresOperationTitle(operation: MApiPerpsOperation): String {
    val key = when (operation.tradeKind) {
        "marginTopUp" -> "Add Margin"
        "marginRemoval" -> "Remove Margin"
        "open" -> "Open Position"
        "increase" -> "Increase Position"
        "reduce" -> "Reduce Position"
        "close" -> "Close Position"
        "leverage" -> "PerpsChangeLeverage"
        PERPS_QUOTE_WITHDRAW -> "Withdrawal"
        else -> "Edit Position"
    }
    val symbol = futuresOperationSymbol(operation)
    return LocaleController.getString(key) + if (symbol.isEmpty()) "" else " · $symbol"
}

/** "Couldn't Withdraw $12", as its banner reads */
internal fun futuresWithdrawalFailedTitle(operation: MApiPerpsOperation): String =
    perpsWithdrawalFailedTitle(operation.balanceWithdrawal?.amount ?: operation.withdrawalAmount)

internal fun futuresOperationMessage(operation: MApiPerpsOperation): String = when {
    operation.kind == PERPS_QUOTE_WITHDRAW -> futuresWithdrawalMessage(operation)

    operation.error?.startsWith(PERPS_WITHDRAWAL_REJECTED_ERROR) == true ->
        futuresErrorText(operation.error.orEmpty())

    else -> futuresStateMessage(operation)
}

private fun futuresWithdrawalMessage(operation: MApiPerpsOperation): String =
    when (val status = operation.withdrawalStatus()) {
        FuturesWithdrawalStatus.WITHDRAWING, FuturesWithdrawalStatus.TAKING_LONGER ->
            LocaleController.getString(
                if (operation.state == PERPS_OPERATION_RUNNING) {
                    "PerpsWithdrawalProcessing"
                } else {
                    "PerpsWithdrawalOnItsWay"
                }
            )

        FuturesWithdrawalStatus.ARRIVED -> status.message(operation)

        FuturesWithdrawalStatus.FAILED -> futuresErrorText(operation.error.orEmpty())

        FuturesWithdrawalStatus.NOT_CONFIRMED -> LocaleController.getString(
            "PerpsWithdrawalUnknown"
        )
    }

/**
 * Only errors the SDK raises before submitting are safe to treat as failed. A sent order whose outcome the SDK can
 * still learn stays running, which keeps a second one from being sent.
 */
internal fun futuresSubmissionFailure(
    current: MApiPerpsOperation,
    error: Throwable
): MApiPerpsOperation {
    if (current.isSentFromBalance) return current
    val thrownMessage = (error as? JSWebViewBridge.ApiError)?.thrownMessage
    val rejection = PRE_SUBMISSION_ERRORS.firstOrNull { thrownMessage?.contains(it) == true }
    return if (rejection != null) {
        current.copy(state = PERPS_OPERATION_FAILED, stage = "finished", error = rejection)
    } else {
        current.copy(state = PERPS_OPERATION_UNKNOWN, error = EXECUTION_UNKNOWN_ERROR)
    }
}

private fun futuresStateMessage(operation: MApiPerpsOperation): String = when (operation.state) {
    PERPS_OPERATION_RUNNING -> LocaleController.getString("PerpsProcessing")

    PERPS_OPERATION_PARTIAL -> LocaleController.getString("PerpsWithdrawalPending")

    PERPS_OPERATION_UNKNOWN -> LocaleController.getString("PerpsExecutionUnknown")

    PERPS_OPERATION_FAILED -> futuresErrorText(operation.error.orEmpty())

    else -> LocaleController.getString(
        if (operation.error == PERPS_PARTIAL_FILL_ERROR) {
            PERPS_PARTIAL_FILL_ERROR
        } else {
            "PerpsReconciled"
        }
    )
}

/**
 * The status of a Futures order or withdrawal, laid out as Activity shows an action: a sheet that opens half way with
 * the summary under the title and its state, and Details, which expands it to the details, or opens the trade's
 * receipt once there is one. The button under them shows only for what the order waits on the user for.
 */
@SuppressLint("ViewConstructor")
class FuturesOperationVC(
    context: Context,
    private val accountId: String,
    private val operationId: String,
    /** The record shown once the store lets the settled operation go */
    private var lastKnown: MApiPerpsOperation? = null
) : ActivityDetailsVC(context),
    FuturesScreen,
    WalletCore.EventObserver {
    @Suppress("PropertyName")
    override val TAG = "FuturesOperation"

    /** The operation this screen follows to its end, whose result toast it takes the place of */
    internal val followedOperationId: String
        get() = operationId

    override val shouldDisplayBottomBar = false

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    override val displayedAccount =
        DisplayedAccount(accountId, AccountStore.isPushedTemporary)
    private val actions = FuturesOperationActions(
        this,
        accountId,
        scope,
        onBusyChanged = { updateContent() },
        onUpdated = { lastKnown = it }
    )
    private var status: FuturesOperationStatus? = null
    private var fill: MApiPerpsFill? = null

    // What the summary and the details were built from, so a read that changes nothing keeps them as they are
    private var shownSummary: Summary? = null
    private var shownDetails: List<Any?>? = null

    override val headerView = LinearLayout(context).apply {
        id = View.generateViewId()
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        setPadding(0, SUMMARY_TOP_PADDING.dp, 0, SUMMARY_BOTTOM_PADDING.dp)
    }

    private val sectionViews = ArrayList<LinearLayout>()
    override val detailsView = LinearLayout(context).apply {
        id = View.generateViewId()
        orientation = LinearLayout.VERTICAL
    }

    private val actionButton = WButton(context).apply {
        id = View.generateViewId()
        type = WButton.Type.PRIMARY
        isGone = true
        setOnClickListener { performAction() }
    }
    override val footerView: View = actionButton

    override val hasDetailsScreen: Boolean
        get() = status?.canOpenReceipt == true

    private val titleLabel = WLabel(context).apply {
        setStyle(TITLE_SIZE, WFont.Medium)
        setSingleLine()
        ellipsize = TextUtils.TruncateAt.MARQUEE
        isSelected = true
        isHorizontalFadingEdgeEnabled = true
    }

    // The state beside the title, as Activity shows a swap's
    private val badgeLabel = WLabel(context).apply {
        setPaddingDp(BADGE_PADDING, 0, BADGE_PADDING, 0)
        setStyle(BADGE_SIZE, WFont.Medium)
        gravity = Gravity.CENTER
        setSingleLine()
        isGone = true
    }

    private val titleView = WView(context).apply {
        addView(titleLabel, ConstraintLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        addView(badgeLabel, ConstraintLayout.LayoutParams(WRAP_CONTENT, BADGE_HEIGHT.dp))
        setConstraints {
            toTop(titleLabel)
            toBottom(titleLabel)
            toStart(titleLabel)
            endToStart(titleLabel, badgeLabel)
            constrainedWidth(titleLabel.id, true)
            setHorizontalChainStyle(titleLabel.id, ConstraintSet.CHAIN_PACKED)
            setHorizontalBias(titleLabel.id, 0f)
            toTop(badgeLabel)
            toBottom(badgeLabel)
            startToEnd(badgeLabel, titleLabel, BADGE_GAP.toFloat())
            toEnd(badgeLabel)
        }
    }

    override fun setupViews() {
        super.setupViews()
        navigationBar?.setTitleView(titleView, animated = false)
        WalletCore.registerObserver(this)
        updateContent()
    }

    override fun viewWillAppear() {
        super.viewWillAppear()
        PerpsStore.refreshOperations()
        PerpsStore.watch(this, isWatchingOperation = true)
    }

    override fun viewWillDisappear() {
        super.viewWillDisappear()
        PerpsStore.unwatch(this)
    }

    override fun updateTheme() {
        super.updateTheme()
        titleLabel.setTextColor(WColor.PrimaryText.color)
        updateBadge()
        sectionViews.forEach {
            it.setBackgroundColor(
                WColor.Background.color,
                ViewConstants.BLOCK_RADIUS.dp,
                clipToBounds = true
            )
        }
        headerView.forEach { (it as? WThemedView)?.updateTheme() }
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        if (walletEvent != WalletEvent.PerpsUpdated &&
            walletEvent != WalletEvent.OperationsUpdated
        ) {
            return
        }
        updateContent()
    }

    override fun onDestroy() {
        WalletCore.unregisterObserver(this)
        scope.cancel()
        PerpsStore.dismissOperationStatus(operationId)
        super.onDestroy()
    }

    override fun showDetailsScreen() {
        fill?.let(::presentFuturesActivity)
    }

    /** The long operation that records the order, which its banner follows */
    private val recorded: MApiOperation?
        get() = OperationsStore.operation(operationId)?.takeIf { it.accountId == accountId }

    /**
     * The SDK's record of the order, or the long operation that records it where the SDK has none or fails it as one
     * it doesn't know while that operation still runs. Settled operations leave the store, so the last one stays, or
     * how it ended if it was still running. The long operation keeps what the user reviewed from the SDK's record, so
     * a close under way shows the result it expects, as its receipt does.
     */
    private fun readOperation(recorded: MApiOperation?): MApiPerpsOperation? {
        val saved = PerpsStore.operation(accountId, operationId)
        val operation = recorded?.mirroredPerpsOperation(saved)
            ?.let { it.copy(reviewedQuote = it.reviewedQuote ?: saved?.reviewedQuote) }
            ?: saved
            ?: lastKnown?.takeIf { !it.isUnresolved }
            ?: PerpsStore.endedOperation(accountId, operationId)
        return (operation ?: lastKnown).also { lastKnown = it }
    }

    /** The order's trade in the history, whose receipt Details opens */
    private fun findFill(operation: MApiPerpsOperation?, recorded: MApiOperation?): MApiPerpsFill? {
        val fills = PerpsStore.fillsFor(accountId) ?: return null
        val activityId = recorded?.order?.activityId
        val orderId = operation?.orderId ?: recorded?.order?.result?.orderId
        val assetId = operation?.assetId ?: recorded?.order?.assetId ?: return null
        return fills.firstOrNull { it.isTradeOf(activityId, orderId, assetId) }
    }

    private fun updateContent() {
        val recorded = recorded
        val operation = readOperation(recorded)
        val fill = findFill(operation, recorded)
        val hadReceipt = status?.canOpenReceipt
        // What the long operation's banner says: its step while it runs or waits, or where its funds stayed once it
        // stopped
        val display = recorded?.let(OperationDisplayAdapter::make)
        val summary = makeSummary(operation, recorded, fill)
        val status = FuturesOperationStatus(
            operation,
            operation?.let(::futuresOperationSymbol).orEmpty(),
            hasAmount = summary.hasAmount,
            recordedStatus = display?.status?.takeIf {
                display.phase != OperationDisplayData.Phase.COMPLETED
            },
            isAwaitingConfirmation = recorded?.state == OPERATION_NEEDS_AUTHORIZATION,
            isStopped = display?.phase == OperationDisplayData.Phase.FAILED,
            hasReceipt = fill != null,
            isUncertain = display?.isOutcomeUnknown == true
        )
        this.status = status
        this.fill = fill
        titleLabel.text = status.title
        operation?.let {
            setNavSubtitle(
                Date(it.createdAt).formatDateAndTime(usesFullMonth = true),
                animated = false
            )
        }
        updateBadge()
        updateSummary(summary, status)
        updateDetails(operation)
        val actionTitle = status.actionTitle
        val wasShowingAction = actionButton.isVisible
        actionButton.isGone = actionTitle == null
        actionTitle?.let { actionButton.text = it }
        actionButton.isLoading = actions.isBusy
        actionButton.isEnabled = !actions.isBusy
        if (hadReceipt != status.canOpenReceipt) reloadActions()
        if (wasShowingAction != actionButton.isVisible) headerHeightChanged()
    }

    private fun updateBadge() {
        val badge = status?.badge
        badgeLabel.isGone = badge == null
        badge ?: return
        badgeLabel.text = badge.text
        badgeLabel.setTextColor(badge.color.color)
        badgeLabel.setBackgroundColor(
            badge.color.color.colorWithAlpha(BADGE_ALPHA),
            BADGE_RADIUS.dp
        )
    }

    /** What heads the status: the summary the order's receipt has, or else the order its long operation records */
    private fun makeSummary(
        operation: MApiPerpsOperation?,
        recorded: MApiOperation?,
        fill: MApiPerpsFill?
    ): Summary {
        operation ?: return Summary.Glyph(PerpsActivityRow.Kind.OPEN)
        val asset = PerpsStore.assetsById[operation.assetId]
        val localize = { key: String -> LocaleController.getString(key) }
        val errorText = { error: String? -> futuresErrorText(error.orEmpty()) }
        val receipt = if (operation.kind == PERPS_QUOTE_WITHDRAW) {
            FuturesReceipt.fromBalanceWithdrawal(operation, localize, errorText)
        } else {
            asset?.let { FuturesReceipt.fromOperation(operation, it, fill, localize, errorText) }
        }
        if (receipt != null) {
            (receipt.event as? FuturesReceipt.Event.BalanceWithdrawal)?.let {
                return Summary.Withdrawal(it.withdrawal.receiveAmount)
            }
            // The margin moved, as its long operation records it, rather than what the position holds
            val isMarginChange = receipt.event is FuturesReceipt.Event.MarginChange
            return Summary.Position(
                asset,
                receipt.side,
                if (receipt.leverage >
                    0
                ) {
                    "${receipt.leverage}x ${receipt.side.title}"
                } else {
                    receipt.side.title
                },
                if (isMarginChange) receipt.paymentAmount else receipt.summaryAmount,
                previousAmount = receipt.summaryPreviousMargin.takeUnless { isMarginChange },
                showsSign = receipt.showsPlus,
                tone = receipt.summaryTone
            )
        }
        if (operation.kind == PERPS_QUOTE_WITHDRAW) {
            val order = recorded?.order
            val amount = (order?.withdrawalAmount ?: order?.amount)?.toDoubleOrNull()
            return Summary.Withdrawal(amount)
        }
        val order = recorded?.order
        asset ?: return Summary.Glyph(
            PerpsActivityRow.orderKind(operation.kind) ?: PerpsActivityRow.Kind.REDUCE,
            order?.side
        )
        val side = order?.side ?: return Summary.Position(asset, null, null, null)
        return Summary.Position(
            asset,
            side,
            order.leverage?.let { "${it}x ${side.title}" } ?: side.title,
            order.amount.takeUnless { order.result?.isPartialFill == true }?.toDoubleOrNull()
        )
    }

    // The summary, then what didn't happen or what the order is, then its step or a notice
    private fun updateSummary(summary: Summary, status: FuturesOperationStatus) {
        val content =
            listOf(summary, status.caption, status.message, status.messageStyle, status.badge)
        if (shownSummary == summary && headerView.tag == content) return
        shownSummary = summary
        headerView.tag = content
        headerView.removeAllViews()
        headerView.addView(
            makeSummaryView(summary, status),
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
        )
        status.caption?.let { caption ->
            headerView.addView(
                WLabel(context).apply {
                    gravity = Gravity.CENTER
                    text = caption
                    if (status.hasAmount) {
                        setStyle(NOTE_SIZE)
                        setTextColor(WColor.SecondaryText.color)
                    } else {
                        setStyle(CAPTION_SIZE, WFont.Medium)
                        setTextColor(WColor.PrimaryText.color)
                    }
                },
                LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                    topMargin = CAPTION_GAP.dp
                    marginStart = MESSAGE_SIDE_PADDING.dp
                    marginEnd = MESSAGE_SIDE_PADDING.dp
                }
            )
        }
        status.message?.let { message ->
            val isNote = status.messageStyle == FuturesOperationStatus.MessageStyle.NOTE
            val view = if (isNote) {
                WLabel(context).apply {
                    setStyle(NOTE_SIZE)
                    gravity = Gravity.CENTER
                    setTextColor(WColor.SecondaryText.color)
                    text = message
                }
            } else {
                val color = if (status.messageStyle == FuturesOperationStatus.MessageStyle.ERROR) {
                    WColor.Red
                } else {
                    WColor.Orange
                }
                WAlertLabel(context, message, color.color, coloredText = true)
            }
            headerView.addView(
                view,
                LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                    topMargin = (if (isNote) NOTE_GAP else NOTICE_GAP).dp
                    val side = if (isNote) MESSAGE_SIDE_PADDING.dp else NOTICE_SIDE_PADDING.dp
                    marginStart = side
                    marginEnd = side
                }
            )
        }
        headerHeightChanged()
    }

    private fun makeSummaryView(summary: Summary, status: FuturesOperationStatus): View =
        when (summary) {
            is Summary.Position -> FuturesActivityHeaderView(
                context,
                summary.asset,
                summary.side,
                summary.badgeText,
                summary.amount,
                previousAmount = summary.previousAmount,
                showsSign = summary.showsSign,
                // A profit is green, and a loss reads in the text color, as a sent transfer does
                amountColor = WColor.Green.takeIf { summary.tone == FuturesReceipt.Tone.POSITIVE },
                isSensitiveData = true
            )

            is Summary.Withdrawal -> FuturesActivityHeaderView(
                context,
                asset = null,
                side = null,
                badgeText = null,
                amount = summary.amount,
                isSensitiveData = true,
                iconContent = TokenStore.getToken(PERPS_PAYMENT_TOKEN_ID)?.let {
                    Content.of(it, false)
                },
                amountSymbol = FuturesReceipt.USDC
            )

            // The icon of an order whose market isn't read yet, on the gradient of its row in Activity
            is Summary.Glyph -> FrameLayout(context).apply {
                addView(
                    AppCompatImageView(context).apply {
                        setImageResource(PerpsActivityRow.icon(summary.kind, summary.side))
                        scaleType = ImageView.ScaleType.CENTER_INSIDE
                        setPadding(
                            GLYPH_SIZE.dp / 4,
                            GLYPH_SIZE.dp / 4,
                            GLYPH_SIZE.dp / 4,
                            GLYPH_SIZE.dp / 4
                        )
                        background = PerpsActivityRow.iconBackground(
                            summary.kind,
                            isFailed = status.badge == FuturesOperationStatus.Badge.FAILED
                        )
                    },
                    FrameLayout.LayoutParams(
                        GLYPH_SIZE.dp,
                        GLYPH_SIZE.dp,
                        Gravity.CENTER_HORIZONTAL
                    ).apply {
                        bottomMargin = GLYPH_BOTTOM_GAP.dp
                    }
                )
            }
        }

    private fun updateDetails(operation: MApiPerpsOperation?) {
        val content = listOf(
            operation?.state,
            operation?.orderId,
            operation?.filledSize,
            operation?.averagePrice,
            operation?.depositTxHash,
            operation?.balanceWithdrawal
        )
        if (shownDetails == content) return
        shownDetails = content
        detailsView.removeAllViews()
        sectionViews.clear()
        operation ?: return
        detailSections(operation).filter { it.isNotEmpty() }.forEachIndexed { index, rows ->
            val section = LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                rows.forEachIndexed { rowIndex, row ->
                    row.setLast(rowIndex == rows.lastIndex)
                    addView(row, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
                }
                setBackgroundColor(
                    WColor.Background.color,
                    ViewConstants.BLOCK_RADIUS.dp,
                    clipToBounds = true
                )
            }
            sectionViews.add(section)
            detailsView.addView(
                section,
                LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                    if (index > 0) topMargin = ViewConstants.GAP.dp
                }
            )
        }
    }

    // What the order was and what it traded, or where a withdrawal goes, and the transfer it was paid with
    private fun detailSections(operation: MApiPerpsOperation): List<List<KeyValueRowView>> {
        val symbol = futuresOperationSymbol(operation)
        val withdrawal = operation.balanceWithdrawal
        val first = if (withdrawal != null) {
            listOfNotNull(
                row("You Receive", usdcText(withdrawal.receiveAmount))
                    .takeIf { operation.state != PERPS_OPERATION_FAILED },
                row("PerpsWithdrawalFromHyperliquid", usdcText(withdrawal.amount)),
                row("PerpsBridgeFee", usdcText(withdrawal.bridgeFee)),
                withdrawal.destination?.let {
                    row(
                        "PerpsWithdrawalToWallet",
                        it.formatStartEndAddress(ADDRESS_EDGE, ADDRESS_EDGE)
                    )
                }
            )
        } else {
            listOfNotNull(
                row("Order", futuresOperationTitle(operation)),
                operation.orderId?.let { row("Order ID", it.toString()) }
            )
        }
        val trade = listOfNotNull(
            operation.filledSize?.let { size ->
                val asset = PerpsStore.assetsById[operation.assetId]
                val amount = size.toDoubleOrNull()?.toCoinAmountString(
                    symbol,
                    asset?.szDecimals,
                    asset?.context?.markPx?.toDoubleOrNull()
                )
                row("Position Size", amount ?: "$size $symbol".trim())
            },
            operation.averagePrice?.toDoubleOrNull()
                ?.takeIf { operation.filledSize != null }
                ?.let {
                    val sizeDecimals = PerpsStore.assetsById[operation.assetId]?.szDecimals
                    row("Price", it.toPriceString(sizeDecimals))
                }
        )
        val transfer = listOfNotNull(
            operation.depositTxHash?.let {
                futuresTransferIdRow(it, operation.depositChain ?: MBlockchain.arbitrum.name)
            }
        )
        return listOf(first, trade, transfer)
    }

    private fun row(key: String, value: CharSequence) =
        KeyValueRowView(context, LocaleController.getString(key), value)

    private fun usdcText(amount: String): String =
        amount.toDoubleOrNull()?.toWithdrawalUsdcText() ?: "$amount $futuresPaymentSymbol"

    /** Does what the order waits on the user for, as [FuturesOperationStatus.actionTitle] names it */
    private fun performAction() {
        if (actions.isBusy) return
        val operation = status?.operation
        val recorded = recorded
        when {
            operation?.state == PERPS_OPERATION_PARTIAL -> actions.withdrawReleasedMargin(operation)

            recorded?.state == OPERATION_NEEDS_AUTHORIZATION ->
                FuturesOperationFlows.continueOperation(this, recorded)
        }
    }

    /** What heads the status, as the summary heads the receipt */
    private sealed interface Summary {
        val hasAmount: Boolean

        /** A trade: its market with the direction and leverage, and the amount it puts in or takes out */
        data class Position(
            val asset: MApiPerpsListedAsset?,
            val side: MApiPerpsSide?,
            val badgeText: String?,
            val amount: Double?,
            val previousAmount: Double? = null,
            val showsSign: Boolean = false,
            val tone: FuturesReceipt.Tone = FuturesReceipt.Tone.NEUTRAL
        ) : Summary {
            override val hasAmount: Boolean
                get() = amount != null
        }

        data class Withdrawal(val amount: Double?) : Summary {
            override val hasAmount: Boolean
                get() = amount != null
        }

        /** The icon of an order whose market isn't read yet, as its row in Activity has */
        data class Glyph(val kind: PerpsActivityRow.Kind, val side: MApiPerpsSide? = null) :
            Summary {
            override val hasAmount = false
        }
    }

    private companion object {
        const val SUMMARY_TOP_PADDING = 24
        const val SUMMARY_BOTTOM_PADDING = 8
        const val TITLE_SIZE = 22f
        const val BADGE_SIZE = 14f
        const val BADGE_HEIGHT = 20
        const val BADGE_PADDING = 4
        const val BADGE_GAP = 8
        const val BADGE_RADIUS = 4f
        const val BADGE_ALPHA = 25
        const val CAPTION_SIZE = 22f
        const val CAPTION_GAP = 4
        const val NOTE_SIZE = 15f
        const val NOTE_GAP = 8
        const val NOTICE_GAP = 12
        const val MESSAGE_SIDE_PADDING = 24
        const val NOTICE_SIDE_PADDING = 16
        const val GLYPH_SIZE = 80
        const val GLYPH_BOTTOM_GAP = 20
        const val ADDRESS_EDGE = 6
    }
}

/** Offers a blocked operation's way out in an alert, in place of its status screen. */
internal fun WViewController.showFuturesOperationAlert(
    operation: MApiPerpsOperation,
    actions: FuturesOperationActions
) {
    if (actions.isBusy) return
    val title = futuresOperationTitle(operation)
    val withdrawalStatus = operation.takeIf { it.kind == PERPS_QUOTE_WITHDRAW }?.withdrawalStatus()
    when {
        withdrawalStatus == FuturesWithdrawalStatus.FAILED -> showAlert(
            title,
            futuresOperationMessage(operation),
            button = LocaleController.getString("Retry"),
            buttonPressed = { actions.withdrawBalance() },
            secondaryButton = LocaleController.getString("Close")
        )

        withdrawalStatus == FuturesWithdrawalStatus.NOT_CONFIRMED -> showAlert(
            title,
            futuresOperationMessage(operation),
            button = LocaleController.getString("Refresh"),
            buttonPressed = { PerpsStore.refreshOperations() },
            secondaryButton = LocaleController.getString("Close")
        )

        operation.state == PERPS_OPERATION_PARTIAL -> showAlert(
            title,
            futuresOperationMessage(operation),
            button = LocaleController.getString("PerpsWithdrawReleased"),
            buttonPressed = { actions.withdrawReleasedMargin(operation) },
            secondaryButton = LocaleController.getString("Cancel")
        )

        else -> {
            PerpsStore.refreshOperations()
            showAlert(title, futuresOperationMessage(operation))
            if (operation.isUnseenPartialFill || operation.isUnconfirmed) {
                PerpsStore.dismissOperationStatus(operation.id)
            }
        }
    }
}

/** Withdraws the margin a partial order released. */
internal class FuturesOperationActions(
    private val host: WViewController,
    val accountId: String,
    private val scope: CoroutineScope,
    private val onBusyChanged: () -> Unit = {},
    private val onUpdated: (MApiPerpsOperation) -> Unit = {}
) {
    var isBusy = false
        private set
    private var passcodeNav: WNavigationController? = null

    fun withdrawReleasedMargin(saved: MApiPerpsOperation) {
        if (isBusy) return
        setBusy(true)
        scope.launch {
            val amount = callOrAlert(ApiMethod.Perps.PrepareWithdrawal(accountId, saved.id))
            setBusy(false)
            amount?.let { confirmWithdrawal(saved, it) }
        }
    }

    fun withdrawBalance() {
        if (isBusy) return
        PerpsStore.pendingOperation(accountId)?.let {
            host.showFuturesOperationAlert(it, this)
            return
        }
        setBusy(true)
        scope.launch {
            val quote = callOrAlert(ApiMethod.Perps.PrepareBalanceWithdrawal(accountId))
            setBusy(false)
            quote ?: return@launch
            host.presentInNavigation(FuturesBalanceWithdrawalVC(host.context, accountId, quote))
        }
    }

    private fun confirmWithdrawal(saved: MApiPerpsOperation, amount: String) {
        val task = { token: String -> withdraw(saved, token) }
        ProtectedActionAuth.confirm(
            onConfirmed = task,
            requiresFreshAuthentication = true,
            onPasscodeRequired = passcode@{
                if (!ConfigStore.isFuturesEnabled) return@passcode
                passcodeNav = host.presentInNavigation(
                    FuturesPasscodeConfirmVC(
                        host.context,
                        PasscodeViewState.CustomHeader(
                            withdrawalHeader(amount, releasedWithdrawalFee(saved)),
                            LocaleController.getString("Confirm")
                        ),
                        task = task
                    )
                )
            }
        )
    }

    /**
     * The Bridge Fee of a withdrawal of a reduce's or close's proceeds, which no review comes before: the fee its order
     * was reviewed with, or else the one a withdrawal of the balance costs now
     */
    private fun releasedWithdrawalFee(saved: MApiPerpsOperation): String? {
        val fee = saved.reviewedQuote?.bridgeFee
            ?: PerpsStore.snapshotFor(accountId)?.balanceWithdrawal?.bridgeFee
        return fee?.toDoubleOrNull()?.toWithdrawalUsdcText()
    }

    private fun withdrawalHeader(amount: String, fee: String?) = LinearLayout(host.context).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(0, 24.dp, 0, 24.dp)
        addView(
            WLabel(context).apply {
                setStyle(20f, WFont.Medium)
                gravity = Gravity.CENTER
                setTextColor(WColor.PrimaryText.color)
                text = LocaleController.getString("PerpsWithdrawReleased")
            },
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
        )
        addView(
            WLabel(context).apply {
                setStyle(17f)
                gravity = Gravity.CENTER
                setTextColor(WColor.SecondaryText.color)
                text = "$amount $futuresPaymentSymbol"
            },
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = 8.dp }
        )
        fee ?: return@apply
        addView(
            WLabel(context).apply {
                setStyle(14f)
                gravity = Gravity.CENTER
                setTextColor(WColor.SecondaryText.color)
                text = "${LocaleController.getString("PerpsBridgeFee")} $fee"
            },
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = 4.dp }
        )
    }

    private fun withdraw(saved: MApiPerpsOperation, enclaveToken: String) {
        if (!ConfigStore.isFuturesEnabled || isBusy) return
        setBusy(true)
        val execution = PerpsStore.execute(
            saved.copy(state = PERPS_OPERATION_RUNNING, stage = "preparing"),
            submit = {
                WalletCore.call(
                    ApiMethod.Perps.RetryWithdrawal(accountId, enclaveToken, saved.id)
                )
            },
            resolveFailure = { current, error ->
                // Unless the review had expired, the withdrawal may have been submitted
                val isExpired = (error as? JSWebViewBridge.ApiError)?.thrownMessage
                    ?.contains(PERPS_QUOTE_EXPIRED_ERROR) == true
                current.copy(
                    state = if (isExpired) PERPS_OPERATION_PARTIAL else PERPS_OPERATION_UNKNOWN,
                    stage = "withdrawal",
                    error = if (isExpired) PERPS_QUOTE_EXPIRED_ERROR else "PerpsExecutionUnknown"
                )
            }
        )
        scope.launch {
            val result = execution.await()
            onUpdated(result)
            passcodeNav?.let { nav ->
                passcodeNav = null
                host.window?.dismissNav(nav)
            }
            setBusy(false)
            if (result.state != PERPS_OPERATION_COMPLETED &&
                result.state != PERPS_OPERATION_RUNNING
            ) {
                host.showAlert(
                    LocaleController.getString("Error"),
                    futuresOperationMessage(result)
                )
            }
        }
    }

    private suspend fun <T> callOrAlert(method: ApiMethod<T>): T? = try {
        WalletCore.call(method)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Throwable) {
        host.showAlert(LocaleController.getString("Error"), errorText(e))
        null
    }

    /** The bridge reports an operation that carries an `error` as a failed call. */
    private suspend fun callOperation(method: ApiMethod<MApiPerpsOperation>): MApiPerpsOperation =
        try {
            WalletCore.call(method)
        } catch (e: JSWebViewBridge.ApiError) {
            e.parsedResult as? MApiPerpsOperation ?: throw e
        }

    private fun errorText(error: Throwable): String =
        (error as? JSWebViewBridge.ApiError)?.thrownMessage?.let(::futuresErrorText)
            ?: LocaleController.getString("PerpsUnavailable")

    private fun setBusy(isBusy: Boolean) {
        this.isBusy = isBusy
        onBusyChanged()
    }
}
