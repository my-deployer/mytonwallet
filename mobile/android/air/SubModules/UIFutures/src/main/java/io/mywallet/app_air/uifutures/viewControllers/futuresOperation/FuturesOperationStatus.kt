package io.mywallet.app_air.uifutures.viewControllers.futuresOperation

import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.theme.WColor
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsActivityType
import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_FAILED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_PARTIAL
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_RUNNING
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_UNKNOWN
import io.mywallet.app_air.walletcore.moshi.PERPS_PARTIAL_FILL_ERROR
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN_REMOVAL
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_REDUCE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_WITHDRAW
import io.mywallet.app_air.walletcore.moshi.PERPS_WITHDRAWAL_REJECTED_ERROR
import io.mywallet.app_air.walletcore.moshi.isPerpsMarginChange

private const val STEP_RUNNING = "running"
private const val STEP_DONE = "done"
private const val TRADE_STEP = "trade"
private const val FINISHED_STAGE = "finished"

/**
 * The order as the long operation that records it reads, as the SDK mirrors that record: running while it runs,
 * completed once it traded, and failed otherwise. Keep the saved quote where the SDK has it.
 */
internal fun MApiOperation.mirroredPerpsOperation(
    saved: MApiPerpsOperation? = null
): MApiPerpsOperation? {
    val order = order ?: return null
    val isActive = canContinueUnattended
    // The trade can fill in part before the SDK has finished following its withdrawal.
    val partialFill = PERPS_PARTIAL_FILL_ERROR.takeIf { order.result?.isPartialFill == true }
    if (saved != null && (!isActive || saved.state == PERPS_OPERATION_RUNNING)) {
        if (partialFill == null || !saved.error.isNullOrEmpty()) return saved
        return saved.copy(error = partialFill)
    }
    val isTraded = state == OPERATION_COMPLETED || stepState(TRADE_STEP) == STEP_DONE
    return MApiPerpsOperation(
        id = id,
        accountId = accountId,
        assetId = order.assetId,
        kind = order.kind,
        state = when {
            isActive -> PERPS_OPERATION_RUNNING
            isTraded -> PERPS_OPERATION_COMPLETED
            else -> PERPS_OPERATION_FAILED
        },
        stage = if (isActive) {
            steps.firstOrNull { it.state == STEP_RUNNING }?.id ?: TRADE_STEP
        } else {
            FINISHED_STAGE
        },
        createdAt = createdAt,
        depositTxHash = order.deposit?.txHash,
        orderId = order.result?.orderId,
        withdrawalAmount = order.withdrawalAmount,
        error = error?.message?.takeIf { !isActive && it.isNotEmpty() } ?: partialFill
    )
}

/** A close that filled in part left the position open. */
internal val MApiPerpsOperation.tradeKind: String
    get() = if (kind == PERPS_QUOTE_CLOSE && error == PERPS_PARTIAL_FILL_ERROR) {
        PERPS_QUOTE_REDUCE
    } else {
        kind
    }

/**
 * What the status of a Futures order or withdrawal shows. [recordedStatus] is what the banner of the order's long
 * operation says, [isStopped] that this operation stopped, and [isUncertain] that it stopped where what it did may have
 * gone through, so it reads as under way and tells where to look rather than failing, as its row in Activity does.
 */
internal class FuturesOperationStatus(
    val operation: MApiPerpsOperation?,
    symbol: String,
    /** Whether the summary heading the status shows an amount */
    val hasAmount: Boolean,
    recordedStatus: String?,
    isAwaitingConfirmation: Boolean,
    isStopped: Boolean,
    hasReceipt: Boolean,
    isUncertain: Boolean = false
) {
    /** Beside the title, as Activity shows a swap */
    enum class Badge(private val key: String, val color: WColor) {
        IN_PROGRESS("In Progress", WColor.SecondaryText),
        HOLD("On Hold", WColor.Orange),
        FAILED("Failed", WColor.Red);

        val text: String
            get() = LocaleController.getString(key)
    }

    enum class MessageStyle {
        /** What is happening now, under the summary */
        NOTE,

        /** A notice that something needs checking, such as an unconfirmed result */
        CAUTION,

        /** A notice of what went wrong */
        ERROR
    }

    /** What the order does, as its row in Activity names it */
    val title: String

    /** In Progress while the order runs or waits, Failed once it stopped */
    val badge: Badge?

    /** What didn't happen once the order failed, or what the order is when no amount heads it */
    val caption: String?
    val message: String?
    val messageStyle: MessageStyle

    /** Details opens the receipt of the order's trade */
    val canOpenReceipt = hasReceipt

    /** The button at the bottom, for what the order waits on the user to do */
    val actionTitle: String?

    init {
        if (operation == null) {
            title = LocaleController.getString("PerpsOperationStatus")
            badge = null
            caption = null
            message = LocaleController.getString("Unavailable")
            messageStyle = MessageStyle.NOTE
            actionTitle = null
        } else {
            title = makeTitle(
                operation,
                symbol,
                isUnderWay = isAwaitingConfirmation ||
                    operation.state == PERPS_OPERATION_RUNNING ||
                    operation.state == PERPS_OPERATION_UNKNOWN ||
                    isUncertain,
                isStopped = isStopped
            )
            val statusMessage = futuresOperationMessage(operation)
            // A stopped order tells where its funds stayed, as its banner does, and never that Futures is unavailable
            val stopMessage = (recordedStatus ?: statusMessage)
                .takeIf { it != LocaleController.getString("PerpsUnavailable") }
            // An order that waits for the user to authorize its withdrawal reads as one under way, with that step,
            // in its caption as in its badge
            val state = if (isAwaitingConfirmation) PERPS_OPERATION_RUNNING else operation.state
            caption = when {
                state == PERPS_OPERATION_FAILED && !isUncertain -> makeFailedTitle(operation)

                // The order traded and its long operation stopped after it, so sending its proceeds is what failed
                state == PERPS_OPERATION_COMPLETED && isStopped && !isUncertain ->
                    futuresWithdrawalFailedTitle(operation)

                hasAmount -> null

                else -> futuresOperationTitle(operation)
            }
            actionTitle = when {
                operation.state == PERPS_OPERATION_PARTIAL ->
                    LocaleController.getString("PerpsWithdrawReleased")

                isAwaitingConfirmation -> LocaleController.getString("\$perps_operation_finish")

                else -> null
            }
            val isWithdrawalRejected = operation.kind != PERPS_QUOTE_WITHDRAW &&
                operation.error?.startsWith(PERPS_WITHDRAWAL_REJECTED_ERROR) == true
            // Before its trade, or after it as a withdrawal of its proceeds can
            val hasStopped = state == PERPS_OPERATION_FAILED ||
                (state == PERPS_OPERATION_COMPLETED && isStopped)
            when {
                state == PERPS_OPERATION_RUNNING -> {
                    badge = Badge.IN_PROGRESS
                    message = recordedStatus ?: statusMessage
                    messageStyle = MessageStyle.NOTE
                }

                state == PERPS_OPERATION_PARTIAL -> {
                    badge = Badge.HOLD
                    message = statusMessage
                    messageStyle = MessageStyle.CAUTION
                }

                state == PERPS_OPERATION_UNKNOWN -> {
                    badge = Badge.IN_PROGRESS
                    message = statusMessage
                    messageStyle = MessageStyle.CAUTION
                }

                isUncertain && hasStopped -> {
                    badge = null
                    message = stopMessage
                    messageStyle = MessageStyle.CAUTION
                }

                state == PERPS_OPERATION_FAILED -> {
                    badge = Badge.FAILED
                    message = stopMessage
                    // Where the funds of a stopped long operation stayed is a notice to check them, not an error
                    messageStyle =
                        if (recordedStatus == null) MessageStyle.ERROR else MessageStyle.CAUTION
                }

                // The order traded and its long operation stopped after it, as a withdrawal of its proceeds can
                state == PERPS_OPERATION_COMPLETED && isStopped -> {
                    badge = Badge.FAILED
                    message = stopMessage
                    messageStyle = MessageStyle.CAUTION
                }

                state == PERPS_OPERATION_COMPLETED &&
                    (operation.error == PERPS_PARTIAL_FILL_ERROR || isWithdrawalRejected) -> {
                    badge = null
                    message = statusMessage
                    messageStyle = MessageStyle.CAUTION
                }

                state == PERPS_OPERATION_COMPLETED -> {
                    badge = null
                    // A trade with its receipt needs no message
                    message = if (hasReceipt) null else statusMessage
                    messageStyle = MessageStyle.NOTE
                }

                else -> {
                    badge = null
                    message = LocaleController.getString("Unavailable")
                    messageStyle = MessageStyle.NOTE
                }
            }
        }
    }

    private companion object {
        // The title of the order's row in Activity: in the present while it is under way, and what
        // didn't happen once it failed. A filled close or reduce whose proceeds then stopped reads as
        // the trade it made, as its row does.
        fun makeTitle(
            operation: MApiPerpsOperation,
            symbol: String,
            isUnderWay: Boolean,
            isStopped: Boolean
        ): String {
            if (operation.kind == PERPS_QUOTE_WITHDRAW) {
                return LocaleController.getString("Futures Withdrawal")
            }
            if (isPerpsMarginChange(operation.kind)) {
                val isDone = operation.state == PERPS_OPERATION_COMPLETED && !isUnderWay
                val key = if (operation.kind == PERPS_QUOTE_MARGIN_REMOVAL) {
                    if (isDone) "Margin Removed" else "Remove Margin"
                } else {
                    if (isDone) "Margin Added" else "Add Margin"
                }
                return LocaleController.getString(key) + " · " + symbol
            }
            val isWithdrawalStopped = (operation.state == PERPS_OPERATION_COMPLETED && isStopped) ||
                (operation.state == PERPS_OPERATION_FAILED && operation.isExitFilled)
            val activityType = when (operation.tradeKind) {
                PERPS_QUOTE_OPEN -> MApiPerpsActivityType.OPENED
                PERPS_QUOTE_INCREASE -> MApiPerpsActivityType.INCREASED
                PERPS_QUOTE_CLOSE -> MApiPerpsActivityType.CLOSED
                else -> MApiPerpsActivityType.REDUCED
            }
            val key = when {
                isWithdrawalStopped -> null
                isUnderWay -> activityType.underWayTitleKey
                operation.state == PERPS_OPERATION_FAILED -> activityType.failedTitleKey
                else -> null
            } ?: activityType.titleKey
            return LocaleController.getStringWithKeyValues(key, listOf("%asset%" to symbol))
        }

        fun makeFailedTitle(operation: MApiPerpsOperation): String? {
            // A filled close or reduce stopped at sending its proceeds, so the withdrawal failed
            if (operation.isExitFilled) return futuresWithdrawalFailedTitle(operation)
            val key = when (operation.kind) {
                PERPS_QUOTE_WITHDRAW -> "PerpsWithdrawalFailedTitle"
                PERPS_QUOTE_OPEN -> "Position Didn't Open"
                PERPS_QUOTE_CLOSE -> "Position Didn't Close"
                PERPS_QUOTE_REDUCE -> "Position Didn't Reduce"
                PERPS_QUOTE_INCREASE -> "Position Didn't Increase"
                else -> return null
            }
            return LocaleController.getString(key)
        }
    }
}
