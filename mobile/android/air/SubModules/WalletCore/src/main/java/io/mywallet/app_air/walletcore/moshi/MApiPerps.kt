package io.mywallet.app_air.walletcore.moshi

import com.squareup.moshi.Json
import com.squareup.moshi.JsonClass
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcore.stores.PerpsStore
import java.math.BigDecimal
import kotlin.math.abs

const val PERPS_CHAIN_HYPERLIQUID = "hyperliquid"

@JsonClass(generateAdapter = false)
enum class MApiPerpsSide(private val labelKey: String) {
    @Json(name = "long")
    LONG("Long"),

    @Json(name = "short")
    SHORT("Short");

    val title: String
        get() = LocaleController.getString(labelKey)
}

@JsonClass(generateAdapter = true)
data class MApiPerpsOpenOrder(
    val oid: String,
    val coin: String,
    val side: String,
    val limitPx: String,
    val sz: String,
    val orderType: String,
    val isTrigger: Boolean,
    val triggerPx: String,
    val reduceOnly: Boolean
)

@JsonClass(generateAdapter = true)
data class MApiPerpsAssetContext(
    val funding: String? = null,
    val openInterest: String? = null,
    val prevDayPx: String? = null,
    val dayNtlVlm: String? = null,
    val markPx: String? = null,
    val midPx: String? = null,
    val oraclePx: String? = null,
    val percentChange24h: Double? = null,
    /** Already a percentage. */
    val fundingPercent: String? = null,
    val fundingIntervalHours: Int? = null,
    val openInterestUsd: String? = null
)

/** The streamed part of a market's context, which replaces the catalogue's. */
@JsonClass(generateAdapter = true)
data class MApiPerpsLiveContext(
    val markPx: String,
    val isFallbackMark: Boolean = false,
    val sparkline: List<Double>? = null,
    /** Null for a market without a two-sided book. */
    val midPx: String? = null,
    val percentChange24h: Double? = null,
    val openInterestUsd: String? = null,
    /** Already a percentage. */
    val fundingPercent: String? = null,
    val fundingIntervalHours: Int? = null,
    val dayNtlVlm: String? = null
)

@JsonClass(generateAdapter = true)
data class MApiPerpsListedAsset(
    val id: String,
    val index: Int,
    val name: String,
    val chain: String,
    val provider: String,
    val dex: String = "",
    val symbol: String,
    val image: String? = null,
    val tintColor: String? = null,
    val szDecimals: Int = 0,
    val maxLeverage: Int = 1,
    val onlyIsolated: Boolean? = null,
    val isDelisted: Boolean? = null,
    val context: MApiPerpsAssetContext? = null,
    val displayName: String? = null,
    val label: String? = null,
    val description: String? = null,
    val keywords: List<String>? = null,
    /** Recent prices for a section's chart, when the backend sends them. */
    val sparkline: List<Double>? = null,
    /** Absent in the cached catalogue. */
    val tradingAvailability: MApiPerpsTradingAvailability? = null
) {
    val markPrice: Double?
        get() = context?.markPx?.toDoubleOrNull()

    val isRwaStock: Boolean
        get() = keywords?.contains("rwa") == true

    val isTradingUnavailable: Boolean
        get() = tradingAvailability?.isAvailable == false || isDelisted == true

    /** Change of the mark price over the last 24 hours, in percent. */
    val change24h: Double?
        get() {
            context?.percentChange24h?.let { return it }
            val price = markPrice ?: return null
            val previous = context?.prevDayPx?.toDoubleOrNull()?.takeIf { it > 0 } ?: return null
            return (price / previous - 1) * 100
        }

    val volume24h: Double
        get() = context?.dayNtlVlm?.toDoubleOrNull() ?: 0.0
}

@JsonClass(generateAdapter = true)
data class MApiPerpsLeverage(val type: String, val value: Double)

@JsonClass(generateAdapter = true)
data class MApiPerpsCumFunding(val allTime: String, val sinceOpen: String, val sinceChange: String)

@JsonClass(generateAdapter = true)
data class MApiPerpsPosition(
    val coin: String,
    val cumFunding: MApiPerpsCumFunding? = null,
    val entryPx: String? = null,
    val leverage: MApiPerpsLeverage,
    val liquidationPx: String? = null,
    val marginUsed: String,
    val positionValue: String,
    val returnOnEquity: String,
    val szi: String,
    val unrealizedPnl: String
)

/** Normalized position of the shared SDK; monetary values are USD decimal strings. */
@JsonClass(generateAdapter = true)
data class MApiPerpsNativePosition(
    val id: String,
    val assetId: String,
    val dex: String = "",
    val side: MApiPerpsSide,
    val size: String,
    val collateral: String,
    val equity: String,
    val isNearLiquidation: Boolean? = null,
    val liquidationWarningPrice: String? = null,
    /** A ratio: `0.1` is 10%. */
    val returnOnEquity: String? = null,
    /** Positive when received. */
    val funding: String? = null,
    val raw: MApiPerpsPosition
) {
    /** Only the displayed flag follows the stream. The SDK owns the threshold and the saved snapshot. */
    fun withLiveMark(context: MApiPerpsLiveContext?): MApiPerpsNativePosition {
        if (context == null || context.isFallbackMark) return this
        val threshold = liquidationWarningPrice?.toBigDecimalOrNull() ?: return this
        val mark = context.markPx.toBigDecimalOrNull() ?: return this
        if (mark.signum() <= 0 || threshold.signum() <= 0) return this
        val atRisk = if (side == MApiPerpsSide.LONG) mark <= threshold else mark >= threshold
        return if (isNearLiquidation == atRisk) this else copy(isNearLiquidation = atRisk)
    }

    val coin: String
        get() = raw.coin

    val asset: MApiPerpsListedAsset?
        get() = PerpsStore.assetsById[assetId]

    val symbol: String
        get() = asset?.symbol ?: coin

    val image: String?
        get() = asset?.image

    val markPrice: Double?
        get() = asset?.markPrice

    val leverage: Int
        get() = raw.leverage.value.toInt()

    val sideText: String
        get() = "${side.title} ${leverage}x"

    val sizeAmount: Double
        get() = size.toDoubleOrNull() ?: 0.0

    /** Invested margin plus unrealized PnL. */
    val value: Double
        get() = equity.toDoubleOrNull() ?: 0.0

    /** Notional value of the position. */
    val positionValue: Double
        get() = raw.positionValue.toDoubleOrNull() ?: 0.0

    val pnl: Double
        get() = raw.unrealizedPnl.toDoubleOrNull() ?: 0.0

    val pnlPercent: Double
        get() = (returnOnEquity?.toDoubleOrNull() ?: 0.0) * 100

    val invested: Double
        get() = collateral.toDoubleOrNull() ?: 0.0

    val entryPrice: Double?
        get() = raw.entryPx?.toDoubleOrNull()

    val liquidationPrice: Double?
        get() = raw.liquidationPx?.toDoubleOrNull()

    val fundingReceived: Double?
        get() = funding?.toDoubleOrNull()
}

/** A backend Futures group; its assets are resolved against the trading catalogue. */
@JsonClass(generateAdapter = true)
data class MApiPerpsMarketSection(
    val id: String,
    val title: String,
    /** `largeHorizontal`, `grid` or `rows`. */
    val layout: String,
    val limit: Int? = null,
    val mobileLimit: Int? = null,
    /** The backend has markets beyond those it sent. */
    val hasMore: Boolean = false,
    val assets: List<MApiPerpsListedAsset> = emptyList()
) {
    /** Markets shown before Show All. */
    val displayLimit: Int
        get() = (mobileLimit ?: limit ?: assets.size).coerceAtLeast(1)

    val visibleAssets: List<MApiPerpsListedAsset>
        get() = assets.take(displayLimit)

    val hasHiddenAssets: Boolean
        get() = assets.size > displayLimit

    val showsSeeAll: Boolean
        get() = hasMore || hasHiddenAssets
}

@JsonClass(generateAdapter = true)
data class MApiPerpsLeverageEstimate(val leverage: Int, val liquidationPrice: String? = null)

@JsonClass(generateAdapter = true)
data class MApiPerpsWorstTrade(
    val activityId: String,
    val assetId: String,
    val coin: String,
    val side: MApiPerpsSide,
    val time: Long,
    val realizedPnl: String,
    val leverage: Int? = null
)

/** What a deposit needs on Arbitrum; amounts are decimal strings. */
@JsonClass(generateAdapter = true)
data class MApiPerpsFundingRequirements(
    val requiredUsdc: String,
    /** Paymaster cost in USDC when the deposit is gasless. `"0"` when the wallet pays gas in ETH. */
    val requiredGasUsdc: String = "0",
    val requiredEth: String,
    /** Approximate USD value of [requiredEth]. */
    val requiredEthUsd: String,
    val needsUsdc: Boolean,
    val buyUsdc: String? = null,
    val needsEth: Boolean,
    /** The most a new order can post as margin, after the fees it pays. */
    val availableCollateral: String? = null,
    val usdcBalance: String? = null,
    val ethBalance: String? = null
)

/** `reason` is a localization key. */
@JsonClass(generateAdapter = true)
data class MApiPerpsTradingAvailability(val isAvailable: Boolean, val reason: String? = null)

/** The markets catalogue as cached between launches. */
@JsonClass(generateAdapter = true)
data class MApiPerpsCatalogue(
    val assets: List<MApiPerpsListedAsset> = emptyList(),
    val marketSections: List<MApiPerpsMarketSection>? = null
)

@JsonClass(generateAdapter = true)
data class MApiPerpsMarketSnapshot(
    val assets: List<MApiPerpsListedAsset> = emptyList(),
    val marketSections: List<MApiPerpsMarketSection>? = null,
    /** Zero when unknown. */
    val assetsFetchedAt: Long = 0
)

@JsonClass(generateAdapter = true)
data class MApiPerpsSnapshot(
    val assets: List<MApiPerpsListedAsset> = emptyList(),
    /** Absent on an older backend; an empty list shows no sections. */
    val marketSections: List<MApiPerpsMarketSection>? = null,
    /** Zero when unknown. */
    val assetsFetchedAt: Long = 0,
    val positions: List<MApiPerpsNativePosition> = emptyList(),
    val totalEquity: String = "0",
    val totalPnl: String = "0",
    /** A ratio: `0.1` is 10%. */
    val totalReturnOnEquity: String? = null,
    val timestamp: Long = 0,
    /** Books that failed to load; the totals then miss their positions. */
    val unavailableDexs: List<String> = emptyList(),
    val tradingAvailability: MApiPerpsTradingAvailability? = null,
    val abstractionMode: String? = null,
    /** Free USDC on Hyperliquid. */
    val balanceWithdrawal: MApiPerpsBalanceWithdrawal? = null,
    /** Free USDC in the withdrawal source when it is below the minimum. */
    val belowMinimumWithdrawalBalance: String? = null,
    /** Hyperliquid USDC each book can post as margin; `""` is the native book. */
    val spendableUsdcByDex: Map<String, String>? = null
) {
    /** A closed position can stay listed with zero size. */
    val openPositions: List<MApiPerpsNativePosition>
        get() = positions.filter { it.sizeAmount != 0.0 }

    val totalEquityAmount: Double
        get() = totalEquity.toDoubleOrNull() ?: 0.0

    /**
     * [totalEquity] at the mark prices of a day ago, which [dayAgoPrice] gives by asset id: each position's signed
     * notional less its size at that price is taken off. A position without that price adds no change. Decimal, as
     * the equity of a day ago can be exactly zero, which tells the change line to leave out its percent.
     */
    fun totalEquityAtDayAgoPrices(dayAgoPrice: (assetId: String) -> String?): Double {
        val equity = totalEquity.toBigDecimalOrNull() ?: BigDecimal.ZERO
        val change = positions.fold(BigDecimal.ZERO) { sum, position ->
            val size = position.raw.szi.toBigDecimalOrNull()?.takeIf { it.signum() != 0 }
                ?: return@fold sum
            val price =
                dayAgoPrice(position.assetId)?.toBigDecimalOrNull()?.takeIf { it.signum() > 0 }
                    ?: return@fold sum
            val notional = position.raw.positionValue.toBigDecimalOrNull()?.abs()
                ?: return@fold sum
            sum + notional * BigDecimal(size.signum()) - size * price
        }
        return (equity - change).toDouble()
    }

    val totalPnlAmount: Double
        get() = totalPnl.toDoubleOrNull() ?: 0.0

    val totalPnlPercent: Double
        get() = (totalReturnOnEquity?.toDoubleOrNull() ?: 0.0) * 100
}

@JsonClass(generateAdapter = true)
data class MApiPerpsFillLiquidation(val markPx: String? = null, val method: String? = null)

@JsonClass(generateAdapter = true)
data class MApiPerpsActivityDeposit(
    val grossAmount: String,
    val bridgeFee: String? = null,
    val creditedAmount: String? = null,
    /** Chain `txHash` was broadcast on. Arbitrum for a CCTP burn, the origin chain for Near Intents. */
    val chain: String? = null,
    val txHash: String? = null,
    /** 1Click swap id of a Near Intents deposit */
    val correlationId: String? = null,
    /** The address a Near Intents deposit was sent to. The SDK matches the transfer of the wallet by it. */
    val depositAddress: String? = null,
    val depositMemo: String? = null
)

@JsonClass(generateAdapter = true)
data class MApiPerpsActivityWithdrawal(
    val amount: String,
    val bridgeFee: String? = null,
    val receivedAmount: String? = null,
    val status: String? = null,
    val txHash: String? = null
)

/**
 * Fees of one trade; [total] includes the bridge fee. [exchange] and [service] split [trading] where
 * the SDK knows them, and [firstTransfer] is Hyperliquid's fee on the account's first outbound
 * transfer when a withdrawal the order makes pays it.
 */
@JsonClass(generateAdapter = true)
data class MApiPerpsFees(
    val exchange: String? = null,
    val service: String? = null,
    val trading: String? = null,
    val bridge: String? = null,
    val firstTransfer: String? = null,
    val total: String
)

/**
 * [underWayTitleKey] names an order of this kind while it runs, in the present, as a swap in
 * progress, and [failedTitleKey] names what didn't happen once it failed, as a failed swap
 */
enum class MApiPerpsActivityType(
    val titleKey: String,
    val underWayTitleKey: String? = null,
    val failedTitleKey: String? = null
) {
    MARGIN("Add Margin"),
    OPENED(
        "\$perps_activity_opened",
        "\$perps_activity_opening",
        "\$perps_activity_open_action"
    ),
    INCREASED(
        "\$perps_activity_increased",
        "\$perps_activity_increasing",
        "\$perps_activity_increase_action"
    ),
    REDUCED(
        "\$perps_activity_reduced",
        "\$perps_activity_reducing",
        "\$perps_activity_reduce_action"
    ),
    CLOSED(
        "\$perps_activity_closed",
        "\$perps_activity_closing",
        "\$perps_activity_close_action"
    ),
    LIQUIDATED("\$perps_activity_liquidated")
}

/** A backend trade activity, or a Hyperliquid fill the SDK classified. */
@JsonClass(generateAdapter = true)
data class MApiPerpsFill(
    val activityId: String? = null,
    /** Catalogue id of the market, which the SDK's trades carry */
    val assetId: String? = null,
    val coin: String,
    val tid: Long? = null,
    val oid: Long? = null,
    val time: Long,
    val px: String? = null,
    /** SDK trade size; Hyperliquid venue fills use [sz]. */
    val size: String? = null,
    val sz: String? = null,
    val side: String? = null,
    val dir: String? = null,
    val startPosition: String? = null,
    val closedPnl: String? = null,
    val fee: String? = null,
    val feeToken: String = "USDC",
    val leverage: Int? = null,
    /** Margin before and after this trade; backend activities only. */
    val collateralBefore: String? = null,
    val collateralAfter: String? = null,
    val receiptFees: MApiPerpsFees? = null,
    val deposit: MApiPerpsActivityDeposit? = null,
    val withdrawal: MApiPerpsActivityWithdrawal? = null,
    /** `opened`, `increased`, `reduced`, `closed` or `liquidated`. */
    val eventKind: String? = null,
    /** A reduction that a liquidation forced. The rest of the position stays open, unlike after `liquidated`. */
    val isPartialLiquidation: Boolean? = null,
    val positionSide: MApiPerpsSide? = null,
    val netPnl: String? = null,
    /** Executed size × price, not margin. */
    val notional: String? = null,
    val sizeBefore: String? = null,
    val sizeAfter: String? = null,
    val notionalBefore: String? = null,
    val notionalAfter: String? = null,
    val previousNotional: String? = null,
    val positionNotional: String? = null,
    val entryPrice: String? = null,
    /** Only when the fills reach back to the position's open. */
    val positionOpenedAt: Long? = null,
    /** A journal row that failed and has no Hyperliquid fill. A venue fill leaves this unset. */
    val status: String? = null,
    val liquidation: MApiPerpsFillLiquidation? = null,
    /** Exact USDC payment of a margin journal row. */
    @Transient val marginAmount: String? = null
) {
    /** `tid` alone is not unique across coins and times. */
    val identity: String
        get() = activityId ?: "$time:$coin:$tid"

    val isFailed: Boolean
        get() = status == "failed"

    val asset: MApiPerpsListedAsset?
        get() = PerpsStore.assetsByCoin[coin]

    /** The trade's market, by its own id where the SDK gave it, or by the catalogue */
    fun isInMarket(assetId: String): Boolean = (this.assetId ?: asset?.id) == assetId

    val symbol: String
        get() = asset?.symbol ?: coin

    val name: String
        get() = asset?.displayName ?: asset?.symbol ?: coin

    val resolvedSide: MApiPerpsSide
        get() = positionSide ?: if (dir.orEmpty().substringAfter(" > ").contains("Short")) {
            MApiPerpsSide.SHORT
        } else {
            MApiPerpsSide.LONG
        }

    val price: Double?
        get() = px?.toDoubleOrNull()

    private fun sizeAmount(): Double = size?.toDoubleOrNull() ?: sz?.toDoubleOrNull() ?: 0.0

    private fun startSize(): Double = abs(startPosition?.toDoubleOrNull() ?: 0.0)

    /** The SDK classifies fills whose history proves it; the rest follow Hyperliquid's `dir`. */
    val activityType: MApiPerpsActivityType
        get() = when (eventKind) {
            PERPS_QUOTE_MARGIN, PERPS_QUOTE_MARGIN_REMOVAL -> MApiPerpsActivityType.MARGIN

            "opened" -> MApiPerpsActivityType.OPENED

            "increased" -> MApiPerpsActivityType.INCREASED

            "reduced" -> MApiPerpsActivityType.REDUCED

            "closed" -> MApiPerpsActivityType.CLOSED

            "liquidated" -> MApiPerpsActivityType.LIQUIDATED

            else -> when {
                liquidation != null -> MApiPerpsActivityType.LIQUIDATED

                dir.orEmpty().contains(" > ") || dir.orEmpty().startsWith("Open") ->
                    if (startSize() == 0.0 || dir.orEmpty().contains(" > ")) {
                        MApiPerpsActivityType.OPENED
                    } else {
                        MApiPerpsActivityType.INCREASED
                    }

                sizeAmount() >= startSize() -> MApiPerpsActivityType.CLOSED

                else -> MApiPerpsActivityType.REDUCED
            }
        }

    /** Closes and liquidations show their profit or loss rather than an amount. */
    val isResult: Boolean
        get() = activityType == MApiPerpsActivityType.CLOSED ||
            activityType == MApiPerpsActivityType.LIQUIDATED

    private fun fillNotional(): Double =
        notional?.toDoubleOrNull() ?: price?.let { sizeAmount() * it } ?: 0.0

    /** What the fill traded, executed size × price, as iOS and Classic show it in Activity */
    val tradeNotional: Double
        get() = fillNotional()

    /**
     * The collateral the trade added, where the journal tells it after the trade, if it added any. Only an open had none
     * before it, so another trade without the collateral before it tells nothing, as on iOS.
     */
    val invested: Double?
        get() {
            val after = collateralAfter?.toDoubleOrNull() ?: return null
            val before = collateralBefore?.toDoubleOrNull()
                ?: if (activityType == MApiPerpsActivityType.OPENED) 0.0 else return null
            return (after - before).takeIf { it > 0 }
        }

    /** A reduce, a close or a liquidation realizes a profit or loss, which Activity shows */
    val realizesProfitLoss: Boolean
        get() = activityType == MApiPerpsActivityType.REDUCED || isResult

    private fun previousNotionalAmount(): Double? = notionalBefore?.toDoubleOrNull()
        ?: previousNotional?.toDoubleOrNull()
        ?: startPosition?.toDoubleOrNull()?.let { start -> price?.let { abs(start) * it } }

    private fun positionNotionalAmount(): Double? = notionalAfter?.toDoubleOrNull()
        ?: positionNotional?.toDoubleOrNull()

    /** The position's notional after the trade, or the profit or loss of a [isResult] one. */
    val amount: Double
        get() {
            val previous = previousNotionalAmount()
            return when (activityType) {
                MApiPerpsActivityType.MARGIN -> marginAmount?.toDoubleOrNull() ?: 0.0

                MApiPerpsActivityType.OPENED -> fillNotional()

                MApiPerpsActivityType.INCREASED -> if (previous == null) {
                    fillNotional()
                } else {
                    positionNotionalAmount() ?: (previous + fillNotional())
                }

                MApiPerpsActivityType.REDUCED -> if (previous == null) {
                    fillNotional()
                } else {
                    positionNotionalAmount() ?: (previous - fillNotional())
                }

                MApiPerpsActivityType.CLOSED, MApiPerpsActivityType.LIQUIDATED ->
                    netPnl?.toDoubleOrNull() ?: closedPnl?.toDoubleOrNull() ?: 0.0
            }
        }

    /** Profit or loss realized by a reduction, close or liquidation, after trading fees when known. */
    val realizedPnl: Double?
        get() = netPnl?.toDoubleOrNull() ?: closedPnl?.toDoubleOrNull()

    val entryPriceAmount: Double?
        get() = entryPrice?.toDoubleOrNull()

    val badgeText: String
        get() = leverage?.let { "${it}x ${resolvedSide.title}" } ?: resolvedSide.title

    /** What the trade did, or what didn't happen once it failed */
    val title: String
        get() = if (isPerpsMarginChange(eventKind)) {
            val key = if (eventKind == PERPS_QUOTE_MARGIN_REMOVAL) {
                if (status == "completed") "Margin Removed" else "Remove Margin"
            } else {
                if (status == "completed") "Margin Added" else "Add Margin"
            }
            LocaleController.getString(key) + " · " + symbol
        } else {
            LocaleController.getStringWithKeyValues(
                when {
                    isPartialLiquidation == true -> "\$perps_activity_partially_liquidated"
                    isFailed -> activityType.failedTitleKey ?: activityType.titleKey
                    else -> activityType.titleKey
                },
                listOf("%asset%" to symbol)
            )
        }
}

@JsonClass(generateAdapter = true)
data class MApiPerpsMarginTopUp(
    val activityId: String,
    val assetId: String,
    val side: MApiPerpsSide,
    val marginAmount: String,
    val leverage: Int,
    val collateralBefore: String? = null,
    val collateralAfter: String? = null,
    val status: String,
    val timestamp: Long,
    val kind: String = PERPS_QUOTE_MARGIN
) {
    /** Margin events use the activity list and receipt, but never the trade chart. */
    fun activity() = MApiPerpsFill(
        activityId = activityId,
        assetId = assetId,
        coin = PerpsStore.assetsById[assetId]?.name ?: assetId.substringAfterLast(':'),
        time = timestamp,
        eventKind = kind,
        positionSide = side,
        leverage = leverage,
        collateralBefore = collateralBefore,
        collateralAfter = if (status == "completed") collateralAfter else collateralBefore,
        status = status,
        marginAmount = marginAmount
    )
}

@JsonClass(generateAdapter = true)
data class MApiPerpsMarginEstimate(
    val maxMarginAmount: String,
    val maxRemovableMargin: String? = null,
    val minimumCollateral: String? = null,
    val removalRestricted: Boolean = false,
    val error: String? = null,
    val amount: String? = null
)

@JsonClass(generateAdapter = true)
data class MApiPerpsFillReplay(
    val fill: MApiPerpsFill,
    val intervalMs: Long,
    val before: List<Candle>,
    val reveal: List<Candle>
) {
    @JsonClass(generateAdapter = true)
    data class Candle(
        val time: Long,
        val open: String,
        val high: String,
        val low: String,
        val close: String
    )
}

/** One page of the account's activity, newest first. */
@JsonClass(generateAdapter = true)
data class MApiPerpsActivityHistory(
    val fills: List<MApiPerpsFill> = emptyList(),
    /** Continues with older activity; absent on the last page. */
    val nextCursor: String? = null,
    /** Any trade exists, rendered or not. */
    val hasActivity: Boolean = false,
    val marginTopUps: List<MApiPerpsMarginTopUp>? = null,
    val nextMarginTopUpCursor: String? = null
) {
    val hasMore: Boolean get() = nextCursor != null || nextMarginTopUpCursor != null
}

@JsonClass(generateAdapter = true)
data class MApiPerpsAssetDetail(
    val history: MApiPerpsActivityHistory,
    val asset: MApiPerpsAssetDescription? = null
)

/** What a market's details tell of its asset that the catalogue leaves out */
@JsonClass(generateAdapter = true)
data class MApiPerpsAssetDescription(
    val description: String? = null,
    /** The English text that [description] translates */
    val originalDescription: String? = null
)

@JsonClass(generateAdapter = true)
data class MApiPerpsOpenBudget(val amount: String, val isFromBalance: Boolean)

/** What the user entered; the SDK resolves it into a quote. */
@JsonClass(generateAdapter = true)
data class MApiPerpsDraftRequest(
    val assetId: String,
    val side: MApiPerpsSide,
    val amount: String,
    /** `currency` for USD collateral, `asset` for the leveraged asset quantity. */
    val unit: String,
    val leverage: Int,
    /** The amount is the target total collateral of the existing position. */
    val editing: Boolean? = null,
    val close: Boolean? = null,
    val withdrawToWallet: Boolean? = null,
    val fraction: Int? = null,
    val reset: Boolean? = null,
    /**
     * [PERPS_FUNDING_BALANCE] pays from Hyperliquid.
     * Absent and [PERPS_FUNDING_BRIDGE] pay by a CCTP deposit.
     */
    val funding: String? = null,
    /**
     * Origin token of an open or increase funded by a swap deposit. The SDK picks its source.
     * On opens, the USD budget includes the source network fee.
     */
    val depositFrom: MApiPerpsSwapDepositDraft? = null,
    /** Changes leverage at the current position size. */
    val leverageOnly: Boolean? = null,
    /** How far the order may fill from the reviewed price, as its fraction. Absent: SDK default. */
    val slippage: Double? = null,
    val marginTopUp: Boolean? = null,
    val marginTarget: Boolean? = null,
    val amountIncludesFees: Boolean? = null
)

/** Origin token sent to `from` on a perps swap deposit. */
@JsonClass(generateAdapter = true)
data class MApiPerpsSwapDepositDraft(
    val tokenId: String,
    val symbol: String,
    val decimals: Int,
    val blockchain: String,
    val contract: String? = null,
    val priceUsd: Double? = null
)

/** A token from `perpsGetDepositAssets`. */
@JsonClass(generateAdapter = true)
data class MApiPerpsDepositAsset(
    val tokenId: String,
    val symbol: String,
    val name: String,
    val decimals: Int,
    val blockchain: String,
    val contract: String? = null,
    val image: String = "",
    val priceUsd: Double = 0.0,
    val openPriceUsd: Double? = null,
    /** What can take the token: `nearIntents`, `relay`, or `route` alone. Null from an SDK that names none. */
    val sources: List<String>? = null
) {
    /** No swap deposit takes the token, so it first swaps to the native coin of its chain */
    val isRoute: Boolean
        get() = !sources.isNullOrEmpty() && sources.none(::isPerpsSwapFunding)

    /** A route is quoted for what the dollars buy of the token, so its draft carries the price */
    fun toSwapDepositDraft() = MApiPerpsSwapDepositDraft(
        tokenId,
        symbol,
        decimals,
        blockchain,
        contract,
        priceUsd.takeIf { isRoute }
    )
}

/** Origin amount of a swap deposit's quote. `amountOut` is the USDC credited. */
@JsonClass(generateAdapter = true)
data class MApiPerpsSwapDepositQuote(
    val tokenId: String,
    val symbol: String,
    val decimals: Int,
    val blockchain: String,
    val contract: String? = null,
    val amountIn: String,
    val amountOut: String
)

/** A reviewed order, held by the SDK for 60 seconds. */
@JsonClass(generateAdapter = true)
data class MApiPerpsQuote(
    val id: String,
    val accountId: String,
    val assetId: String,
    /** `open`, `increase`, `reduce`, `close`, `leverage` or `unchanged`. */
    val kind: String,
    val side: MApiPerpsSide,
    val leverage: Int,
    val isCross: Boolean = false,
    val inputAmount: String,
    val collateral: String,
    val previousCollateral: String? = null,
    val previousLeverage: Double? = null,
    val estimatedCollateral: String? = null,
    /** Deposit left free on Hyperliquid after margin and fees. */
    val estimatedRemainingCollateral: String? = null,
    val equity: String? = null,
    val profitLoss: String? = null,
    val returnOnEquity: String? = null,
    val size: String,
    val previousSize: String? = null,
    val notional: String,
    val previousNotional: String? = null,
    val markPrice: String,
    /** The average fill price of the order, or the mid when the book cannot price it */
    val referencePrice: String? = null,
    /** How far the order may fill from [referencePrice], as its fraction. Absent without an order. */
    val slippage: Double? = null,
    /** Set when this quote renews a confirmed one on terms no worse than its own, so the confirmation can go on. */
    val confirmedWorstPrice: String? = null,
    val entryPrice: String? = null,
    /** The current position's, not the reviewed target's. */
    val liquidationPrice: String? = null,
    val estimatedLiquidationPrice: String? = null,
    /** Gross Arbitrum USDC paid with the bridge fee, or the margin taken from Hyperliquid. */
    val paymentAmount: String,
    val marginTopUp: MApiPerpsMarginEstimate? = null,
    val estimatedBalanceCharge: String? = null,
    /** `pending` until the released margin of a reduce or close is known. */
    val receiveStatus: String? = null,
    val withdrawToWallet: Boolean? = null,
    val estimatedReceiveAmount: String? = null,
    /** Set when the order deposits; `needsUsdc`/`needsEth` are false on a prepared quote. */
    val fundingRequirements: MApiPerpsFundingRequirements? = null,
    val bridgeFee: String,
    /** Absent when rates are unavailable; fees are then known at execution. */
    val estimatedFees: MApiPerpsFees? = null,
    /** Arbitrum gas of a wallet deposit, apart from [estimatedFees]. */
    val estimatedNetworkFeeEth: String? = null,
    val estimatedNetworkFeeUsd: String? = null,
    val estimatedNetworkFeeUsdc: String? = null,
    val originNetworkFee: OpenPayment.Fee? = null,
    val switchesToUnified: Boolean? = null,
    /**
     * [PERPS_FUNDING_BALANCE] from Hyperliquid. [PERPS_FUNDING_NEAR_INTENTS] or [PERPS_FUNDING_RELAY] from an
     * origin-token swap, see [isPerpsSwapFunding]. A CCTP deposit leaves this absent; [PERPS_FUNDING_BRIDGE] is not a
     * quote value.
     */
    val funding: String? = null,
    /** Origin token and amounts when [funding] is a swap deposit. */
    val swapDeposit: MApiPerpsSwapDepositQuote? = null,
    val openPayment: OpenPayment? = null,
    val expiresAt: Long,
    val createdAt: Long,
    /** The swap that precedes the deposit, for a token no swap deposit takes. See [PerpsQuoteRouteAdapterFactory]. */
    @Transient val route: MApiPerpsQuoteRoute? = null,
    /** Paid through a route this build can't read, so the order can't be confirmed */
    @Transient val hasUnreadableRoute: Boolean = false
) {
    @JsonClass(generateAdapter = true)
    data class OpenPayment(
        val amount: String,
        val fee: Fee? = null,
        val balanceBudget: String? = null,
        val breakdown: Breakdown? = null,
        val transferAmount: String? = null,
        val networkFee: NetworkFee? = null
    ) {
        @JsonClass(generateAdapter = true)
        data class Breakdown(
            val feesUsdc: String? = null,
            val nativeFee: Fee? = null,
            val remaining: String? = null
        )

        @JsonClass(generateAdapter = true)
        data class NetworkFee(
            val tokenId: String,
            val amount: String,
            val symbol: String,
            val requiredBalance: String,
            val canHideIfCovered: Boolean
        )

        @JsonClass(generateAdapter = true)
        data class Fee(val amount: String, val symbol: String)
    }

    val chargedAmount: String
        get() = openPayment?.amount ?: estimatedBalanceCharge ?: paymentAmount

    /** The collateral an opening or an increase is expected to add, as Activity names it Invested */
    val expectedInvested: Double?
        get() {
            if (kind != PERPS_QUOTE_OPEN && kind != PERPS_QUOTE_INCREASE) return null
            val after = estimatedCollateral?.toDoubleOrNull() ?: return null
            val before = previousCollateral?.toDoubleOrNull()
                ?: if (kind == PERPS_QUOTE_OPEN) 0.0 else return null
            return (after - before).takeIf { it > 0 }
        }

    val displayPaymentAmount: String
        get() = route?.amountIn ?: openPayment?.balanceBudget ?: openPayment?.transferAmount
            ?: chargedAmount
}

@JsonClass(generateAdapter = true)
data class MApiPerpsBalanceDepositQuote(
    val id: String? = null,
    val expiresAt: Long? = null,
    val address: String,
    val receiveAmount: String,
    val source: Source,
    val bridgeFee: String? = null,
    val networkFee: Fee? = null,
    val depositAddress: String? = null,
    val depositMemo: String? = null
) {
    @JsonClass(generateAdapter = true)
    data class Source(
        val tokenId: String,
        val chain: String,
        val symbol: String,
        val amount: String,
        val tokenAddress: String? = null
    )

    @JsonClass(generateAdapter = true)
    data class Fee(val amount: String, val symbol: String, val isMaximum: Boolean = false)

    val isExpired get() = (expiresAt ?: 0L) <= System.currentTimeMillis()
}

@JsonClass(generateAdapter = true)
data class MApiPerpsBalanceDepositResult(
    val error: String? = null,
    val isPending: Boolean = false,
    val mfaRequestHash: String? = null
)

/** A snapshot preview, or a prepared review with [id]. */
@JsonClass(generateAdapter = true)
data class MApiPerpsBalanceWithdrawal(
    val balance: String,
    /** Includes the bridge fee. */
    val amount: String,
    val bridgeFee: String,
    val firstTransferFee: String? = null,
    val receiveAmount: String,
    val id: String? = null,
    val accountId: String? = null,
    val destination: String? = null,
    val expiresAt: Long? = null
)

/** Progress of a reviewed order; clients persist it to recover after a restart. */
@JsonClass(generateAdapter = true)
data class MApiPerpsOperation(
    val id: String,
    val accountId: String,
    val assetId: String,
    val kind: String,
    /** `running`, `completed`, `partial`, `unknown` or `failed`. */
    val state: String,
    /** `preparing`, `deposit`, `trade`, `withdrawal` or `finished`. */
    val stage: String,
    val createdAt: Long,
    val canOpenOtherMarkets: Boolean = false,
    /** Set while the outcome is unknown, to let another market close with its proceeds kept in the Futures Balance */
    val canCloseOtherMarkets: Boolean = false,
    val withdrawToWallet: Boolean? = null,
    val depositTxHash: String? = null,
    /** Chain of [depositTxHash]. Arbitrum for CCTP, the origin chain for Near Intents. */
    val depositChain: String? = null,
    val acknowledgedAt: Long? = null,
    val orderId: Long? = null,
    /** Kept so that reconciling a restored record can tell a partial fill. */
    val submittedOrderSize: String? = null,
    val orderStatus: String? = null,
    val filledSize: String? = null,
    val positionSize: String? = null,
    val averagePrice: String? = null,
    val withdrawalAmount: String? = null,
    val withdrawalRequestedAmount: String? = null,
    val error: String? = null,
    val balanceWithdrawal: MApiPerpsBalanceWithdrawal? = null,
    /** Journal activity of a balance withdrawal, whose bridge status the SDK reads. */
    val bridgeActivityId: String? = null,
    val activityId: String? = null,
    val reservedBalance: String? = null,
    /** The reviewed values a restored reduce needs; kept when SDK progress replaces this record. */
    val reviewedQuote: MApiPerpsQuote? = null,
    /** Bridge status of a balance withdrawal: `pending`, `completed` or [PERPS_BRIDGE_UNTRACKED]. Kept by the client. */
    val bridgeStatus: String? = null,
    /** When a balance withdrawal arrived or failed, for hiding its banner a day later. Kept by the client. */
    val finishedAt: Long? = null,
    /** Whether the user has seen that the order [isUnconfirmed]. Kept by the client. */
    val isStatusDismissed: Boolean = false,
    /** The routed order this one belongs to, which shows in its place */
    val routeOperationId: String? = null
) {
    /** Still saved for recovery and reconciled. */
    val isUnresolved: Boolean
        get() = state != PERPS_OPERATION_COMPLETED && state != PERPS_OPERATION_FAILED

    val isUnseenPartialFill: Boolean
        get() = state == PERPS_OPERATION_COMPLETED && error == PERPS_PARTIAL_FILL_ERROR

    /** A withdrawal Hyperliquid refused, so its USDC stayed on Futures. */
    val isRejectedWithdrawal: Boolean
        get() = state == PERPS_OPERATION_FAILED &&
            error?.startsWith(PERPS_WITHDRAWAL_REJECTED_ERROR) == true

    /**
     * An order this process is still sending, or a withdrawal that can still be retried. The SDK finishes an unknown
     * margin change once nothing more is to be learned about it.
     */
    val blocksTrading: Boolean
        get() = state == PERPS_OPERATION_RUNNING || state == PERPS_OPERATION_PARTIAL ||
            (isPerpsMarginChange(kind) && isUnresolved && stage != "finished")

    /** An order paid from the Futures Balance that was sent, whose outcome the SDK learns by [activityId] */
    val isSentFromBalance: Boolean
        get() = stage == "trade" && activityId != null && !isPerpsMarginChange(kind)

    /** The SDK gave up on the outcome of a sent order, which no longer blocks another one but may have filled */
    val isUnconfirmed: Boolean
        get() = state == PERPS_OPERATION_UNKNOWN && (
            isSentFromBalance ||
                // It has neither an `activityId` nor a long operation
                (stage == "trade" && kind == PERPS_QUOTE_CLOSE && withdrawToWallet == false)
            )

    /** A close or reduce whose order filled, so only sending its proceeds can still fail */
    val isExitFilled: Boolean
        get() = (kind == PERPS_QUOTE_CLOSE || kind == PERPS_QUOTE_REDUCE) &&
            orderId != null && orderStatus == "filled"
}

const val PERPS_OPERATION_COMPLETED = "completed"
const val PERPS_OPERATION_FAILED = "failed"
const val PERPS_OPERATION_PARTIAL = "partial"
const val PERPS_OPERATION_RUNNING = "running"
const val PERPS_OPERATION_UNKNOWN = "unknown"
const val PERPS_BRIDGE_COMPLETED = "completed"
const val PERPS_BRIDGE_PENDING = "pending"

/** The backend does not track this withdrawal's bridge, like [PERPS_BRIDGE_UNTRACKED]. */
const val PERPS_BRIDGE_UNAVAILABLE = "unavailable"

/** Client-side: the backend answered without a bridge status, so it does not track this withdrawal. */
const val PERPS_BRIDGE_UNTRACKED = "untracked"
const val PERPS_PARTIAL_FILL_ERROR = "PerpsPartialFill"
const val PERPS_WITHDRAWAL_REJECTED_ERROR = "PerpsWithdrawalRejected"

const val PERPS_QUOTE_OPEN = "open"
const val PERPS_QUOTE_INCREASE = "increase"
const val PERPS_QUOTE_REDUCE = "reduce"
const val PERPS_QUOTE_CLOSE = "close"
const val PERPS_QUOTE_MARGIN = "marginTopUp"
const val PERPS_QUOTE_MARGIN_REMOVAL = "marginRemoval"
const val PERPS_QUOTE_LEVERAGE = "leverage"
const val PERPS_QUOTE_UNCHANGED = "unchanged"
const val PERPS_QUOTE_WITHDRAW = "withdraw"
const val PERPS_BALANCE_WITHDRAWAL_ASSET_ID = "USDC"

const val PERPS_LAYOUT_LARGE_HORIZONTAL = "largeHorizontal"
const val PERPS_LAYOUT_GRID = "grid"
const val PERPS_LAYOUT_ROWS = "rows"

fun isPerpsMarginChange(kind: String?) =
    kind == PERPS_QUOTE_MARGIN || kind == PERPS_QUOTE_MARGIN_REMOVAL

const val PERPS_UNIT_CURRENCY = "currency"
const val PERPS_FUNDING_BRIDGE = "bridge"
const val PERPS_FUNDING_BALANCE = "balance"
const val PERPS_FUNDING_NEAR_INTENTS = "nearIntents"
const val PERPS_FUNDING_RELAY = "relay"

/** The funding is a swap deposit, through Near Intents or Relay. */
fun isPerpsSwapFunding(funding: String?) =
    funding == PERPS_FUNDING_NEAR_INTENTS || funding == PERPS_FUNDING_RELAY

/** Token that funds perps and receives their payouts: USDC on Arbitrum, bridged to Hyperliquid. */
const val PERPS_PAYMENT_TOKEN_ID = "arbitrum:0xaf88d065e77c8cC2239327C5EDb3A432268e5831"
