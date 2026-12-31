package io.mywallet.app_air.uifutures.viewControllers.futuresActivity

import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.fillSlippage
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.reviewedPrice
import io.mywallet.app_air.uifutures.viewControllers.futuresEdit.marginActivity
import io.mywallet.app_air.walletcore.moshi.MApiPerpsActivityType
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFees
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFill
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_FAILED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_PARTIAL
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_RUNNING
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_UNKNOWN
import io.mywallet.app_air.walletcore.moshi.PERPS_PARTIAL_FILL_ERROR
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_LEVERAGE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_MARGIN_REMOVAL
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_REDUCE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_WITHDRAW
import io.mywallet.app_air.walletcore.moshi.PERPS_WITHDRAWAL_REJECTED_ERROR
import io.mywallet.app_air.walletcore.moshi.isPerpsMarginChange
import kotlin.math.abs

/**
 * What the receipt of a Futures trade or withdrawal shows, as iOS's `PerpsPositionReceiptDisplayData`: amounts in USD
 * or USDC, null where unknown, and texts as locale keys. Built from a trade of the history, from an order the SDK
 * recorded, or from a withdrawal of the balance.
 */
internal data class FuturesReceipt(
    val event: Event,
    val asset: MApiPerpsListedAsset?,
    val side: MApiPerpsSide,
    /** None for a withdrawal or where the trade doesn't tell it */
    val leverage: Int,
    /** The summary's amount: the result of a trade that ends the position, the margin after any other */
    val margin: Double?,
    /** Milliseconds since the Unix epoch */
    val timestamp: Long,
    val positionSize: Double?,
    val price: Double?,
    /** USDC paid for the trade, or received from it */
    val paymentAmount: Double?,
    val fee: Double?,
    val feeSymbol: String = USDC,
    /** The trade's fees aren't known until it executes */
    val isFeeAtExecution: Boolean = false,
    val transferId: String? = null,
    /** Chain of [transferId]: a withdrawal stays on Arbitrum, a Near Intents deposit uses its origin chain */
    val transferChain: String = ARBITRUM,
    val status: Status = Status.Completed,
    /** The trade's size, shown in the summary of a trade whose margin is unknown */
    val summaryTradeSize: Double? = null,
    /** [positionSize] is the trade's size, as the position's is unknown */
    val isTradeSize: Boolean = false,
    val slippage: Slippage? = null,
    val feeRows: List<FeeRow> = emptyList(),
    val feesAreEstimated: Boolean = false,
    val remainingCollateral: Double? = null
) {
    sealed interface Event {
        val titleKey: String

        data object Opened : Event {
            override val titleKey = "Position Opened"
        }

        data object LeverageChanged : Event {
            override val titleKey = "Leverage"
        }

        data class Increased(val previous: Change) : Event {
            override val titleKey = "Position Increased"
        }

        /** A reduction, or one a liquidation forced, after which the rest of the position stays open */
        data class Reduced(
            val previous: Change,
            val profitLoss: Double?,
            val entryPrice: Double?,
            val isPartialLiquidation: Boolean = false
        ) : Event {
            override val titleKey: String
                get() = if (isPartialLiquidation) {
                    "Position Partially Liquidated"
                } else {
                    "Position Reduced"
                }
        }

        data class Closed(val outcome: Outcome) : Event {
            override val titleKey = "Position Closed"
        }

        data class Liquidated(val outcome: Outcome) : Event {
            override val titleKey = "Position Liquidated"
        }

        data class BalanceWithdrawal(val withdrawal: Withdrawal) : Event {
            override val titleKey = "PerpsWithdrawalCompleted"
        }

        data class MarginChange(
            val previousMargin: Double?,
            val isRemoval: Boolean,
            /** A local quote records invested collateral. The remote journal reports equity. */
            val reviewedOperationId: String?
        ) : Event {
            override val titleKey = if (isRemoval) "Margin Removed" else "Margin Added"
            val actionKey = if (isRemoval) "Remove Margin" else "Add Margin"
        }
    }

    /** The position before a trade that changed it */
    data class Change(val margin: Double?, val positionSize: Double?)

    /** How a position that ended came out */
    data class Outcome(
        val invested: Double?,
        /** What reached the wallet, once the close's withdrawal completed; never for a liquidation */
        val closingValue: Double?,
        val entryPrice: Double?,
        val exitPrice: Double?,
        val profitLoss: Double?,
        /** How long the position was held, where its open is known */
        val heldMillis: Long? = null
    )

    /** What a withdrawal of the balance takes from Hyperliquid, costs and sends where, all in USDC */
    data class Withdrawal(
        val receiveAmount: Double?,
        val amount: Double?,
        /** The bridge fee and the first transfer's, together */
        val fee: Double?,
        val bridgeFee: Double?,
        val firstTransferFee: Double?,
        val destination: String?
    )

    /** How far the trade went from the price the user confirmed, as a fraction, and that price */
    data class Slippage(val value: Double, val reviewedPrice: Double)

    /** One fee of a trade's, by its title's key; null where unknown */
    data class FeeRow(val titleKey: String, val value: Double?)

    sealed interface Status {
        data object Pending : Status
        data object Submitted : Status
        data object Completed : Status
        data class Attention(val message: String) : Status
        data class Failed(val message: String) : Status
    }

    enum class Tone { NEUTRAL, POSITIVE, NEGATIVE }

    val titleKey: String
        get() = when (status) {
            Status.Pending -> "In Progress"

            is Status.Attention ->
                if (isBalanceWithdrawal) "PerpsWithdrawalStatus" else "PerpsOperationStatus"

            is Status.Failed -> "Failed"

            Status.Submitted, Status.Completed -> event.titleKey
        }

    /** What the status warns of, under the summary */
    val statusMessage: String?
        get() = when (val status = status) {
            is Status.Attention -> status.message
            is Status.Failed -> status.message
            else -> null
        }

    val canShare: Boolean
        get() = status == Status.Submitted || status == Status.Completed

    val isBalanceWithdrawal: Boolean
        get() = event is Event.BalanceWithdrawal

    val isLiquidated: Boolean
        get() = event is Event.Liquidated

    val isPartiallyLiquidated: Boolean
        get() = (event as? Event.Reduced)?.isPartialLiquidation == true

    val outcome: Outcome?
        get() = when (val event = event) {
            is Event.Closed -> event.outcome
            is Event.Liquidated -> event.outcome
            else -> null
        }

    val previous: Change?
        get() = when (val event = event) {
            is Event.Increased -> event.previous
            is Event.Reduced -> event.previous
            else -> null
        }

    /** A close shows a plus on its profit */
    val showsPlus: Boolean
        get() = event is Event.Closed

    /** Where it was withdrawing to while it ran, and on its way once Hyperliquid accepted it */
    val balanceWithdrawalNoteKey: String?
        get() = when (status) {
            Status.Pending -> "PerpsWithdrawalProcessing"
            Status.Submitted, Status.Completed -> "PerpsWithdrawalOnItsWay"
            else -> null
        }

    val summaryAmount: Double?
        get() = summaryTradeSize ?: margin

    /** Keep the sign even when the result is less than a cent. */
    val summaryTone: Tone
        get() {
            if (outcome == null) return Tone.NEUTRAL
            val result = margin ?: return Tone.NEUTRAL
            return when {
                result > 0 -> Tone.POSITIVE
                result < 0 -> Tone.NEGATIVE
                else -> Tone.NEUTRAL
            }
        }

    val summaryPreviousMargin: Double?
        get() = when {
            event is Event.MarginChange -> event.previousMargin
            summaryTradeSize == null -> previous?.margin
            else -> null
        }

    /**
     * Under the summary's amount: a result is a profit or a loss, a trade's size says so, and an open or an increase
     * shows what it put in, as Activity names it
     */
    val summaryTitleKey: String?
        get() = when {
            summaryAmount == null -> null

            outcome != null -> if (summaryTone == Tone.NEGATIVE) "Loss" else "Profit"

            summaryTradeSize != null -> "Trade Size"

            event is Event.MarginChange -> if (event.reviewedOperationId !=
                null
            ) {
                "Invested"
            } else {
                "Equity"
            }

            event == Event.Opened || event is Event.Increased -> "Invested"

            else -> null
        }

    val positionSizeTitleKey: String
        get() = if (isTradeSize) "Trade Size" else "Position Size"

    companion object {
        const val USDC = "USDC"
        const val ARBITRUM = "arbitrum"

        /**
         * A trade of the history, as iOS's `PerpsSDKAdapter.receipt(fill:asset:)`, with how far it went from the price
         * of [reviewedQuote] where an order of this app made it, and the invested amounts of that review
         */
        fun fromFill(
            fill: MApiPerpsFill,
            localize: (String) -> String,
            reviewedQuote: MApiPerpsQuote? = null,
            asset: MApiPerpsListedAsset? = fill.asset
        ): FuturesReceipt {
            val kind = fill.activityType
            val endsPosition = kind == MApiPerpsActivityType.CLOSED ||
                kind == MApiPerpsActivityType.LIQUIDATED
            val pnl = fill.realizedPnl
            val receivedAmount = fill.withdrawal
                ?.takeIf { kind == MApiPerpsActivityType.CLOSED && it.status == COMPLETED }
                ?.receivedAmount?.toDoubleOrNull()
            val (investedBefore, investedAfter) = readInvested(fill, reviewedQuote)
            val outcome = Outcome(
                invested = investedBefore,
                closingValue = receivedAmount,
                entryPrice = fill.entryPriceAmount,
                exitPrice = fill.price,
                profitLoss = pnl,
                heldMillis = fill.heldMillis()
            )
            val previous = Change(
                margin = investedBefore,
                positionSize = fill.notionalBeforeAmount()
            )
            val event = when (kind) {
                MApiPerpsActivityType.LIQUIDATED -> Event.Liquidated(outcome)

                MApiPerpsActivityType.CLOSED -> Event.Closed(outcome)

                MApiPerpsActivityType.REDUCED ->
                    Event.Reduced(
                        previous,
                        pnl,
                        fill.entryPriceAmount,
                        fill.isPartialLiquidation == true
                    )

                MApiPerpsActivityType.INCREASED -> Event.Increased(previous)

                MApiPerpsActivityType.OPENED -> Event.Opened

                MApiPerpsActivityType.MARGIN -> return fromMargin(fill, asset, localize)
            }
            val margin = if (endsPosition) pnl else investedAfter
            val positionSize = if (endsPosition) {
                fill.notionalBeforeAmount()
            } else {
                fill.notionalAfterAmount()
            }
            val tradeSize = fill.notional?.toDoubleOrNull()?.takeIf { it >= 0 }
            return FuturesReceipt(
                event = event,
                asset = asset,
                side = fill.resolvedSide,
                leverage = fill.leverage ?: 0,
                margin = margin,
                timestamp = fill.time,
                positionSize = positionSize ?: tradeSize,
                price = fill.price,
                paymentAmount = fill.deposit?.grossAmount?.toDoubleOrNull()
                    ?: fill.withdrawal?.takeIf {
                        it.status == COMPLETED
                    }?.receivedAmount?.toDoubleOrNull(),
                fee = (fill.receiptFees?.total ?: fill.fee)?.toDoubleOrNull(),
                feeSymbol = fill.feeToken,
                transferId = fill.deposit?.txHash ?: fill.withdrawal?.txHash,
                transferChain = fill.deposit?.takeIf { it.txHash != null }?.chain ?: ARBITRUM,
                summaryTradeSize = tradeSize?.takeIf { !endsPosition && margin == null },
                isTradeSize = positionSize == null && tradeSize != null,
                slippage = reviewedQuote?.let { quote ->
                    val reviewedPrice = quote.reviewedPrice.toDoubleOrNull()
                    quote.fillSlippage(fill.price)?.let { value ->
                        reviewedPrice?.let { Slippage(value, it) }
                    }
                },
                status = if (fill.isFailed) Status.Failed(localize("Failed")) else Status.Completed,
                feeRows = fill.receiptFees?.let(::feeRows).orEmpty()
            )
        }

        /**
         * Invested before and after a trade. A reduction that sold the reviewed size leaves the reviewed amount
         * invested, while the journal adds profit or loss.
         */
        private fun readInvested(
            fill: MApiPerpsFill,
            quote: MApiPerpsQuote?
        ): Pair<Double?, Double?> {
            val sizeAfter = fill.sizeAfter?.toDoubleOrNull()?.let(::abs)
            if (quote?.kind == PERPS_QUOTE_REDUCE && quote.estimatedCollateral != null &&
                sizeAfter != null && sizeAfter == quote.size.toDoubleOrNull()
            ) {
                return quote.previousCollateral?.toDoubleOrNull() to
                    quote.estimatedCollateral?.toDoubleOrNull()
            }
            return fill.collateralBefore?.toDoubleOrNull() to fill.collateralAfter?.toDoubleOrNull()
        }

        /** Only a completed transfer changes the receipt margin. */
        internal fun fromMargin(
            fill: MApiPerpsFill,
            asset: MApiPerpsListedAsset?,
            localize: (String) -> String,
            reviewedOperationId: String? = null
        ): FuturesReceipt {
            val before = fill.collateralBefore?.toDoubleOrNull()
            val after = fill.collateralAfter?.toDoubleOrNull()?.takeIf { fill.status == COMPLETED }
            return FuturesReceipt(
                event = Event.MarginChange(
                    previousMargin = before.takeIf { after != null },
                    isRemoval = fill.eventKind == PERPS_QUOTE_MARGIN_REMOVAL,
                    reviewedOperationId = reviewedOperationId
                ),
                asset = asset,
                side = fill.resolvedSide,
                leverage = fill.leverage ?: 0,
                margin = after ?: before,
                timestamp = fill.time,
                positionSize = null,
                price = null,
                paymentAmount = fill.marginAmount?.toDoubleOrNull(),
                fee = fill.fee?.toDoubleOrNull(),
                status = when (fill.status) {
                    COMPLETED -> Status.Completed
                    PERPS_OPERATION_FAILED -> Status.Failed(localize("Failed"))
                    PERPS_OPERATION_UNKNOWN -> Status.Attention(localize("PerpsExecutionUnknown"))
                    else -> Status.Pending
                }
            )
        }

        /**
         * An order the SDK recorded, with its trade where the history has it, as iOS's
         * `PerpsSDKAdapter.receipt(operation:asset:fill:)`; null without the quote it was reviewed with. A running,
         * completed or stopped order shows what its review estimated until its trade tells otherwise.
         */
        fun fromOperation(
            operation: MApiPerpsOperation,
            asset: MApiPerpsListedAsset?,
            fill: MApiPerpsFill?,
            localize: (String) -> String,
            errorText: (String?) -> String
        ): FuturesReceipt? {
            val quote = operation.reviewedQuote ?: return null
            val isClose = operation.kind == PERPS_QUOTE_CLOSE
            val isPartialFill = operation.error == PERPS_PARTIAL_FILL_ERROR
            val isWithdrawalRejected =
                operation.error?.startsWith(PERPS_WITHDRAWAL_REJECTED_ERROR) == true
            val status = operationStatus(
                operation,
                isPartialFill,
                isWithdrawalRejected,
                localize,
                errorText
            )
            if (isPerpsMarginChange(operation.kind)) {
                return fromMargin(
                    quote.marginActivity(operation, asset?.name),
                    asset,
                    localize,
                    reviewedOperationId = operation.id
                ).copy(status = status)
            }
            val canUseEstimate = !isPartialFill && !isWithdrawalRejected &&
                (
                    operation.state == PERPS_OPERATION_RUNNING ||
                        operation.state == PERPS_OPERATION_COMPLETED
                    )
            val estimate = { value: String? -> value?.takeIf { canUseEstimate }?.toDoubleOrNull() }
            val settledFees = fill?.receiptFees
            val receivedAmount = fill?.withdrawal
                ?.takeIf { it.status == COMPLETED }?.receivedAmount?.toDoubleOrNull()
            val price = fill?.price ?: operation.averagePrice?.toDoubleOrNull()
            val invested = fill?.let { readInvested(it, quote) }
            val previous = Change(
                margin = invested?.first ?: quote.previousCollateral?.toDoubleOrNull(),
                positionSize =
                    fill?.notionalBeforeAmount() ?: quote.previousNotional?.toDoubleOrNull()
            )
            var pnl = fill?.realizedPnl
            if (isClose && fill == null) pnl = estimate(quote.profitLoss)
            val entryPrice = (fill?.entryPrice ?: quote.entryPrice)?.toDoubleOrNull()
            val event = when (operation.kind) {
                PERPS_QUOTE_INCREASE -> Event.Increased(previous)

                PERPS_QUOTE_REDUCE -> Event.Reduced(previous, pnl, entryPrice)

                PERPS_QUOTE_LEVERAGE -> Event.LeverageChanged

                PERPS_QUOTE_CLOSE -> Event.Closed(
                    Outcome(
                        invested = previous.margin,
                        closingValue = receivedAmount,
                        entryPrice = entryPrice,
                        exitPrice = price,
                        profitLoss = pnl,
                        heldMillis = fill?.heldMillis()
                    )
                )

                else -> Event.Opened
            }
            val margin = if (isClose) {
                fill?.realizedPnl ?: estimate(quote.profitLoss)
            } else {
                invested?.second ?: estimate(quote.estimatedCollateral ?: quote.collateral)
            }
            val positionSize = if (isClose) {
                fill?.notionalBeforeAmount() ?: quote.previousNotional?.toDoubleOrNull()
            } else {
                fill?.notionalAfterAmount() ?: estimate(quote.notional)
            }
            val fee = settledFees?.total?.toDoubleOrNull()
                ?: fill?.fee?.toDoubleOrNull()
                ?: estimate(quote.estimatedFees?.total)
            val transferChain = if (fill?.withdrawal?.txHash == null) {
                if (fill?.deposit?.txHash != null) fill.deposit?.chain else operation.depositChain
            } else {
                null
            }
            val estimatedFees = quote.estimatedFees?.takeIf {
                settledFees == null && canUseEstimate
            }
            return FuturesReceipt(
                event = event,
                asset = asset,
                side = fill?.positionSide ?: quote.side,
                leverage = fill?.leverage ?: quote.leverage,
                margin = margin,
                timestamp = fill?.time ?: operation.createdAt,
                positionSize = positionSize,
                price = price,
                paymentAmount = if (isClose || operation.kind == PERPS_QUOTE_REDUCE) {
                    receivedAmount
                } else {
                    (fill?.deposit?.grossAmount ?: quote.chargedAmount).toDoubleOrNull()
                },
                fee = fee,
                feeSymbol = if (settledFees == null && fill != null) fill.feeToken else USDC,
                isFeeAtExecution = fee == null,
                transferId =
                    fill?.deposit?.txHash ?: fill?.withdrawal?.txHash ?: operation.depositTxHash,
                transferChain = transferChain ?: ARBITRUM,
                status = status,
                slippage = quote.fillSlippage(price)?.let { value ->
                    quote.reviewedPrice.toDoubleOrNull()?.let { Slippage(value, it) }
                },
                feeRows = (settledFees ?: estimatedFees)?.let(::feeRows).orEmpty(),
                feesAreEstimated = estimatedFees != null,
                remainingCollateral = estimate(quote.estimatedRemainingCollateral)?.takeIf {
                    it > 0
                }
            )
        }

        /**
         * A withdrawal of the balance, as iOS's `PerpsSDKAdapter.balanceWithdrawalReceipt`; null without the figures
         * it was reviewed with
         */
        fun fromBalanceWithdrawal(
            operation: MApiPerpsOperation,
            localize: (String) -> String,
            errorText: (String?) -> String
        ): FuturesReceipt? {
            val quote = operation.balanceWithdrawal ?: return null
            val bridgeFee = quote.bridgeFee.toDoubleOrNull()
            val firstTransferFee = quote.firstTransferFee?.toDoubleOrNull()
            val withdrawal = Withdrawal(
                // A refused withdrawal leaves the USDC on the balance, so nothing is on its way
                receiveAmount = quote.receiveAmount.toDoubleOrNull()
                    ?.takeIf { operation.state != PERPS_OPERATION_FAILED },
                amount = quote.amount.toDoubleOrNull(),
                fee = bridgeFee?.let { bridge ->
                    if (quote.firstTransferFee ==
                        null
                    ) {
                        bridge
                    } else {
                        firstTransferFee?.let { bridge + it }
                    }
                },
                bridgeFee = bridgeFee,
                firstTransferFee = firstTransferFee,
                destination = quote.destination
            )
            val status = when (operation.state) {
                PERPS_OPERATION_RUNNING ->
                    if (operation.stage == WITHDRAWAL_STAGE) Status.Submitted else Status.Pending

                PERPS_OPERATION_COMPLETED -> Status.Completed

                PERPS_OPERATION_FAILED -> Status.Failed(
                    operationMessage(operation, localize, errorText)
                )

                else -> Status.Attention(operationMessage(operation, localize, errorText))
            }
            return FuturesReceipt(
                event = Event.BalanceWithdrawal(withdrawal),
                asset = null,
                side = MApiPerpsSide.LONG,
                leverage = 0,
                margin = null,
                timestamp = operation.createdAt,
                positionSize = null,
                price = null,
                paymentAmount = withdrawal.receiveAmount,
                fee = null,
                status = status
            )
        }

        private fun operationStatus(
            operation: MApiPerpsOperation,
            isPartialFill: Boolean,
            isWithdrawalRejected: Boolean,
            localize: (String) -> String,
            errorText: (String?) -> String
        ): Status = when (operation.state) {
            PERPS_OPERATION_RUNNING -> when {
                isPerpsMarginChange(operation.kind) -> Status.Pending
                isPartialFill -> Status.Attention(localize(PERPS_PARTIAL_FILL_ERROR))
                operation.stage in SUBMITTED_STAGES -> Status.Submitted
                else -> Status.Pending
            }

            PERPS_OPERATION_FAILED -> Status.Failed(errorText(operation.error))

            PERPS_OPERATION_PARTIAL -> Status.Attention(localize("PerpsWithdrawalPending"))

            PERPS_OPERATION_COMPLETED -> when {
                isWithdrawalRejected -> Status.Attention(errorText(operation.error))
                isPartialFill -> Status.Attention(localize(PERPS_PARTIAL_FILL_ERROR))
                else -> Status.Completed
            }

            else -> Status.Attention(localize("PerpsExecutionUnknown"))
        }

        /** What an operation's receipt warns of, as iOS's `PerpsFormatting.operationMessage` */
        private fun operationMessage(
            operation: MApiPerpsOperation,
            localize: (String) -> String,
            errorText: (String?) -> String
        ): String {
            val isWithdrawal = operation.kind == PERPS_QUOTE_WITHDRAW
            if (!isWithdrawal &&
                operation.error?.startsWith(PERPS_WITHDRAWAL_REJECTED_ERROR) == true
            ) {
                return errorText(operation.error)
            }
            if (isWithdrawal) {
                return when (operation.state) {
                    PERPS_OPERATION_RUNNING -> localize("PerpsWithdrawalProcessing")
                    PERPS_OPERATION_UNKNOWN -> localize("PerpsWithdrawalUnknown")
                    PERPS_OPERATION_FAILED -> errorText(operation.error)
                    else -> localize("PerpsWithdrawalOnItsWay")
                }
            }
            return when (operation.state) {
                PERPS_OPERATION_RUNNING -> localize("PerpsProcessing")

                PERPS_OPERATION_PARTIAL -> localize("PerpsWithdrawalPending")

                PERPS_OPERATION_UNKNOWN -> localize("PerpsExecutionUnknown")

                PERPS_OPERATION_FAILED -> errorText(operation.error)

                else -> localize(
                    if (operation.error ==
                        PERPS_PARTIAL_FILL_ERROR
                    ) {
                        PERPS_PARTIAL_FILL_ERROR
                    } else {
                        "PerpsReconciled"
                    }
                )
            }
        }

        /** A trade's fees one by one, as iOS's `PerpsSDKAdapter.feeRows` */
        fun feeRows(fees: MApiPerpsFees): List<FeeRow> {
            val rows = mutableListOf<FeeRow>()
            val exchange = fees.exchange
            val service = fees.service
            if (exchange != null && service != null) {
                rows += FeeRow("PerpsExchangeFee", exchange.toDoubleOrNull())
                rows += FeeRow("PerpsServiceFee", service.toDoubleOrNull())
            } else {
                rows += FeeRow("Trading Fee", fees.trading?.toDoubleOrNull())
            }
            rows += FeeRow("PerpsBridgeFee", fees.bridge?.toDoubleOrNull())
            fees.firstTransfer?.let {
                rows += FeeRow("PerpsFirstWithdrawalFee", it.toDoubleOrNull())
            }
            if (fees.bridge != null) rows += FeeRow("PerpsTotalFees", fees.total.toDoubleOrNull())
            return rows
        }

        private const val COMPLETED = "completed"
        private const val WITHDRAWAL_STAGE = "withdrawal"
        private val SUBMITTED_STAGES = setOf("deposit", "trade", WITHDRAWAL_STAGE)

        private fun MApiPerpsFill.notionalBeforeAmount(): Double? =
            (notionalBefore ?: previousNotional)?.toDoubleOrNull()

        private fun MApiPerpsFill.notionalAfterAmount(): Double? =
            (notionalAfter ?: positionNotional)?.toDoubleOrNull()

        private fun MApiPerpsFill.heldMillis(): Long? =
            positionOpenedAt?.takeIf { it <= time }?.let { time - it }
    }
}
