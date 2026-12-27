package io.mywallet.app_air.uifutures.viewControllers.demo

import io.mywallet.app_air.uifutures.viewControllers.operations.OperationSamples
import io.mywallet.app_air.walletbasecontext.DEBUG_MODE
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.JSWebViewBridge
import io.mywallet.app_air.walletcore.TONCOIN_TOKEN_ID
import io.mywallet.app_air.walletcore.TON_USDT_TOKEN_ID
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.models.MBridgeError
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsActivityDeposit
import io.mywallet.app_air.walletcore.moshi.MApiPerpsActivityHistory
import io.mywallet.app_air.walletcore.moshi.MApiPerpsActivityWithdrawal
import io.mywallet.app_air.walletcore.moshi.MApiPerpsBalanceWithdrawal
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDepositAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsDraftRequest
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFees
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFill
import io.mywallet.app_air.walletcore.moshi.MApiPerpsFundingRequirements
import io.mywallet.app_air.walletcore.moshi.MApiPerpsLeverage
import io.mywallet.app_air.walletcore.moshi.MApiPerpsLeverageEstimate
import io.mywallet.app_air.walletcore.moshi.MApiPerpsListedAsset
import io.mywallet.app_air.walletcore.moshi.MApiPerpsNativePosition
import io.mywallet.app_air.walletcore.moshi.MApiPerpsOperation
import io.mywallet.app_air.walletcore.moshi.MApiPerpsPosition
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuote
import io.mywallet.app_air.walletcore.moshi.MApiPerpsQuoteRoute
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSide
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSnapshot
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSwapDepositDraft
import io.mywallet.app_air.walletcore.moshi.MApiPerpsSwapDepositQuote
import io.mywallet.app_air.walletcore.moshi.MApiPerpsTradingAvailability
import io.mywallet.app_air.walletcore.moshi.OPERATION_KIND_PERPS_ORDER
import io.mywallet.app_air.walletcore.moshi.PERPS_FUNDING_BALANCE
import io.mywallet.app_air.walletcore.moshi.PERPS_FUNDING_NEAR_INTENTS
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.PERPS_OPERATION_RUNNING
import io.mywallet.app_air.walletcore.moshi.PERPS_PAYMENT_TOKEN_ID
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_CLOSE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_LEVERAGE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_OPEN
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_REDUCE
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_UNCHANGED
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_WITHDRAW
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.OperationsStore
import io.mywallet.app_air.walletcore.stores.PerpsDemo
import io.mywallet.app_air.walletcore.stores.PerpsStore
import java.math.BigDecimal
import java.math.RoundingMode
import java.util.Locale
import java.util.UUID
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/** The Arbitrum USDC the sample wallet pays orders with, which the order form shows as the wallet's */
internal val PERPS_SAMPLE_WALLET_USDC = BigDecimal(1_000)

/**
 * The Futures account the demo menu's Sample positions shows in place of every wallet's own, in debug builds, on
 * Futures home, the wallet's positions and the other Futures screens: a long in profit and a short near liquidation,
 * with a balance. Orders, edits and withdrawals work on it without sending anything, and those that move funds to or
 * from the wallet run for a few seconds as long operations. Turning it off brings the wallets' own data back.
 */
internal object PerpsSampleAccount {
    private const val READ_INTERVAL_MS = 20_000L
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var book: PerpsSampleBook? = null
    private var reading: Job? = null

    // Never outside debug builds, where orders would go to the SDK while the order form offered the sample's funds
    val isShown: Boolean
        get() = DEBUG_MODE && book != null

    fun setShown(isShown: Boolean) {
        if (!DEBUG_MODE || isShown == this.isShown) return
        reading?.cancel()
        reading = null
        book?.stop()
        book = null
        if (!isShown) {
            WalletCore.demoResponder = null
            PerpsDemo.isSampleAccountShown = false
            PerpsStore.reloadAccounts()
            return
        }
        val book = PerpsSampleBook(scope)
        this.book = book
        PerpsDemo.isSampleAccountShown = true
        WalletCore.demoResponder = { method -> book.answer(method) }
        AccountStore.activeAccountId?.let(OperationsStore::load)
        PerpsStore.reloadAccounts()
        // Nothing pushes the sample's positions, so they are read as often as Futures home reads an account
        reading = scope.launch {
            while (isActive) {
                delay(READ_INTERVAL_MS)
                PerpsStore.loadSnapshot(force = true)
            }
        }
    }
}

/** An SDK error code, which the Futures screens read as they read the SDK's */
private fun sampleError(methodName: String, code: String) = JSWebViewBridge.ApiError(
    methodName = methodName,
    raw = JSONObject().put("message", code).toString(),
    parsed = MBridgeError.Type.UNKNOWN
)

/**
 * The sample account of each wallet, which starts at its first read, and what its orders do. The catalogue and the
 * charts stay the SDK's.
 */
private class PerpsSampleBook(private val scope: CoroutineScope) {
    private class Account(
        val positions: MutableList<Position>,
        // The USDC on the Futures balance, which every market can spend
        var balance: Double,
        // Newest first
        val fills: MutableList<MApiPerpsFill> = mutableListOf(),
        val quotes: MutableMap<String, MApiPerpsQuote> = mutableMapOf(),
        val withdrawalQuotes: MutableMap<String, MApiPerpsBalanceWithdrawal> = mutableMapOf(),
        val operations: MutableMap<String, MApiPerpsOperation> = mutableMapOf()
    )

    private data class Position(
        val assetId: String,
        val coin: String,
        val dex: String,
        val side: MApiPerpsSide,
        val leverage: Int,
        val collateral: Double,
        val size: Double,
        val entry: Double,
        val funding: Double,
        val openedAt: Long
    )

    // A position at the catalogue's mark price
    private class Valuation(
        val price: Double,
        val profitLoss: Double,
        val equity: Double,
        val liquidationPrice: Double?,
        val isNearLiquidation: Boolean
    )

    private val accounts = mutableMapOf<String, Account>()
    private val longOperationIds = mutableSetOf<String>()
    private var lastOrderId = System.currentTimeMillis() / 100

    /** Stops the long operations under way and takes them out of the app's store */
    fun stop() {
        scope.coroutineContext.cancelChildren()
        longOperationIds.forEach { OperationSamples.forget(it) }
        longOperationIds.clear()
    }

    /** The sample's answer to a Futures call, or null for the SDK to answer, as for the catalogue and the charts */
    suspend fun answer(method: ApiMethod<*>): WalletCore.DemoAnswer? {
        // Named apart from the other Futures calls, it must not send a sample quote for real
        if (method is ApiMethod.Perps.StartRouteOrder) return startRouteOrder(method)
        if (!method.name.startsWith(PERPS_METHOD_PREFIX)) return null
        val arguments = JSONArray(method.arguments)
        val accountId = arguments.optString(0)
        val value: Any? = when (method) {
            is ApiMethod.Perps.GetSnapshot -> readSnapshot(method.name, accountId)

            is ApiMethod.Perps.GetDepositAssets ->
                if (PerpsDemo.isDepositRouted) ROUTED_DEPOSIT_ASSETS else return null

            is ApiMethod.Perps.GetActivityHistory ->
                MApiPerpsActivityHistory(
                    loadAccount(method.name, accountId).fills.toList(),
                    hasActivity = loadAccount(method.name, accountId).fills.isNotEmpty()
                )

            is ApiMethod.Perps.PrepareOrder ->
                makeQuote(method.name, accountId, readDraft(arguments), isKept = true)

            is ApiMethod.Perps.PreviewOrder ->
                makeQuote(method.name, accountId, readDraft(arguments), isKept = false)

            is ApiMethod.Perps.GetFundingRequirements ->
                makeFundingRequirements(method.name, accountId, readDraft(arguments))

            is ApiMethod.Perps.GetLeverageEstimate -> makeLeverageEstimate(
                method.name,
                readDraft(arguments)
            )

            is ApiMethod.Perps.ExecuteReviewedOrder ->
                execute(method.name, accountId, arguments.optString(2), arguments.optString(3))

            // The sample's orders never leave their proceeds on the balance, so there is nothing to withdraw again
            is ApiMethod.Perps.PrepareWithdrawal, is ApiMethod.Perps.RetryWithdrawal ->
                throw sampleError(method.name, "PerpsUnavailable")

            is ApiMethod.Perps.PrepareBalanceWithdrawal ->
                prepareBalanceWithdrawal(method.name, accountId)

            is ApiMethod.Perps.ExecuteBalanceWithdrawal -> executeBalanceWithdrawal(
                method.name,
                accountId,
                arguments.optString(2),
                arguments.optString(3)
            )

            // An order of another sample has no record here, as the SDK has none; the wallet's own stay the SDK's
            is ApiMethod.Perps.ReconcileOperation -> {
                val id = arguments.optJSONObject(1)?.optString("id").orEmpty()
                accounts[accountId]?.operations?.get(id) ?: return null
            }

            else -> return null
        }
        return WalletCore.DemoAnswer(value)
    }

    private fun startRouteOrder(method: ApiMethod.Perps.StartRouteOrder): WalletCore.DemoAnswer =
        WalletCore.DemoAnswer(
            OperationSamples.playFuturesRouteOrder(
                OperationSamples.FuturesRouteEnd.COMPLETED,
                method.order,
                method.route.amountIn
            ) ?: throw sampleError(method.name, "PerpsUnavailable")
        )

    // Reads

    private suspend fun readSnapshot(methodName: String, accountId: String): MApiPerpsSnapshot {
        // The SDK's catalogue, with its mark prices, which the sample's positions are worth at
        val market = try {
            WalletCore.call(ApiMethod.Perps.GetMarketSnapshot(WGlobalStorage.getLangCode()))
        } catch (_: JSWebViewBridge.ApiError) {
            throw sampleError(methodName, "PerpsUnavailable")
        }
        val assets = market.assets.associateBy { it.id }
        val account = loadAccount(methodName, accountId, assets)
        var totalEquity = 0.0
        var totalProfitLoss = 0.0
        var totalCollateral = 0.0
        val positions = account.positions.map { position ->
            val valuation = makeValuation(position, assets[position.assetId])
            totalEquity += valuation.equity
            totalProfitLoss += valuation.profitLoss
            totalCollateral += position.collateral
            val sign = if (position.side == MApiPerpsSide.LONG) 1 else -1
            MApiPerpsNativePosition(
                id = "sample:" + position.assetId,
                assetId = position.assetId,
                dex = position.dex,
                side = position.side,
                size = formatNumber(position.size),
                collateral = formatNumber(position.collateral),
                equity = formatNumber(valuation.equity),
                isNearLiquidation = valuation.isNearLiquidation,
                returnOnEquity = formatNumber(valuation.profitLoss / position.collateral),
                funding = formatNumber(position.funding),
                raw = MApiPerpsPosition(
                    coin = position.coin,
                    entryPx = formatNumber(position.entry),
                    leverage = MApiPerpsLeverage("isolated", position.leverage.toDouble()),
                    liquidationPx = valuation.liquidationPrice?.let(::formatNumber),
                    marginUsed = formatNumber(position.collateral),
                    positionValue = formatNumber(position.size * valuation.price),
                    returnOnEquity = formatNumber(valuation.profitLoss / position.collateral),
                    szi = formatNumber(position.size * sign),
                    unrealizedPnl = formatNumber(valuation.profitLoss)
                )
            )
        }
        val dexes = (market.assets.map { it.dex } + account.positions.map { it.dex } + "").toSet()
        return MApiPerpsSnapshot(
            assets = market.assets,
            marketSections = market.marketSections,
            assetsFetchedAt = market.assetsFetchedAt,
            positions = positions,
            totalEquity = formatNumber(totalEquity),
            totalPnl = formatNumber(totalProfitLoss),
            totalReturnOnEquity = if (totalCollateral > 0) {
                formatNumber(totalProfitLoss / totalCollateral)
            } else {
                null
            },
            timestamp = System.currentTimeMillis(),
            tradingAvailability = MApiPerpsTradingAvailability(isAvailable = true),
            balanceWithdrawal = if (account.balance > MINIMUM_WITHDRAWAL_USD) {
                MApiPerpsBalanceWithdrawal(
                    balance = formatNumber(account.balance),
                    amount = formatNumber(account.balance),
                    bridgeFee = formatNumber(BRIDGE_FEE),
                    receiveAmount = formatNumber(account.balance - BRIDGE_FEE)
                )
            } else {
                null
            },
            spendableUsdcByDex = dexes.associateWith { formatNumber(account.balance) }
        )
    }

    // Orders

    private fun makeQuote(
        methodName: String,
        accountId: String,
        draft: MApiPerpsDraftRequest,
        isKept: Boolean
    ): MApiPerpsQuote {
        val account = loadAccount(methodName, accountId)
        val quote = buildQuote(methodName, draft, accountId, account)
        if (isKept) account.quotes[quote.id] = quote
        return quote
    }

    // The order a draft makes, worked out as the SDK does: the amount is the position's margin after the order
    private fun buildQuote(
        methodName: String,
        draft: MApiPerpsDraftRequest,
        accountId: String,
        account: Account
    ): MApiPerpsQuote {
        val asset = PerpsStore.assetsById[draft.assetId]
        val price =
            asset?.markPrice?.takeIf { it > 0 } ?: throw sampleError(methodName, "PerpsUnavailable")
        val position = account.positions.firstOrNull { it.assetId == draft.assetId }
        if (draft.editing == true &&
            position == null
        ) {
            throw sampleError(methodName, "PerpsPositionChanged")
        }
        if (draft.editing != true &&
            position != null
        ) {
            throw sampleError(methodName, "PerpsPositionExists")
        }
        val leverage = draft.leverage
        if (leverage < 1 || (leverage > asset.maxLeverage && leverage != position?.leverage)) {
            throw sampleError(methodName, "PerpsInvalidLeverage")
        }
        val target = resolveTarget(draft, position, account.balance)
        if (position == null && target <= 0) throw sampleError(methodName, "PerpsInvalidAmount")
        val kind = makeKind(position, target, leverage)
        if (position != null && kind != PERPS_QUOTE_LEVERAGE && kind != PERPS_QUOTE_CLOSE &&
            leverage != position.leverage
        ) {
            throw sampleError(methodName, "PerpsChangeLeverageSeparately")
        }
        val isEntry = kind == PERPS_QUOTE_OPEN || kind == PERPS_QUOTE_INCREASE
        val isExit = kind == PERPS_QUOTE_REDUCE || kind == PERPS_QUOTE_CLOSE
        val keepsProceeds = kind == PERPS_QUOTE_CLOSE && draft.withdrawToWallet == false
        val isNearIntents = isEntry && draft.depositFrom != null
        val isFromBalance = isPaidFromBalance(draft) && (isEntry || kind == PERPS_QUOTE_LEVERAGE)
        val depositFee = if (isEntry && !isFromBalance && !isNearIntents) BRIDGE_FEE else 0.0
        val oldSize = position?.size ?: 0.0
        val delta = target - (position?.collateral ?: 0.0)
        val payment = if (isEntry) round(delta + depositFee, 6, RoundingMode.UP) else 0.0
        val tradeSize = when (kind) {
            PERPS_QUOTE_CLOSE -> oldSize

            PERPS_QUOTE_REDUCE -> min(
                round(-delta * leverage / price, asset.szDecimals, RoundingMode.UP),
                oldSize
            )

            PERPS_QUOTE_OPEN, PERPS_QUOTE_INCREASE ->
                round(delta * leverage / price, asset.szDecimals, RoundingMode.DOWN)

            else -> 0.0
        }
        if (kind == PERPS_QUOTE_REDUCE &&
            -delta <= BRIDGE_FEE
        ) {
            throw sampleError(methodName, "PerpsAmountTooSmall")
        }
        if (isEntry &&
            tradeSize * price < MINIMUM_ORDER_USD
        ) {
            throw sampleError(methodName, "PerpsAmountTooSmall")
        }
        val isRouted = isNearIntents && PerpsDemo.isDepositRouted &&
            draft.depositFrom?.tokenId == TON_USDT_TOKEN_ID
        val exchangeFee = tradeSize * price * EXCHANGE_FEE_RATE
        val serviceFee = tradeSize * price * SERVICE_FEE_RATE
        if (isFromBalance &&
            payment + exchangeFee + serviceFee > account.balance + AMOUNT_TOLERANCE
        ) {
            throw sampleError(methodName, "PerpsInsufficientBalance")
        }
        val bridgeFee = if (!isFromBalance && !isNearIntents && !keepsProceeds &&
            (payment > 0 || isExit)
        ) {
            BRIDGE_FEE
        } else {
            0.0
        }
        val side = position?.side ?: draft.side
        val size = if (isExit) oldSize - tradeSize else oldSize + tradeSize
        val now = System.currentTimeMillis()
        // The least the swap may deliver leaves this much less in the position
        val leastTarget = target - max(delta, 0.0) * ROUTE_SLIPPAGE
        val entry = if (isEntry && size > 0) {
            (oldSize * (position?.entry ?: 0.0) + tradeSize * price) / size
        } else {
            position?.entry ?: price
        }
        val valuation = position?.let { makeValuation(it, asset) }
        val receiveAmount = if (isExit && position != null && valuation != null) {
            val share = if (kind == PERPS_QUOTE_CLOSE) 1.0 else tradeSize / position.size
            valuation.equity * share - exchangeFee - serviceFee - bridgeFee
        } else {
            null
        }
        return MApiPerpsQuote(
            id = UUID.randomUUID().toString(),
            accountId = accountId,
            assetId = asset.id,
            kind = kind,
            side = side,
            leverage = leverage,
            inputAmount = formatNumber(target),
            collateral = formatNumber(target),
            previousCollateral = position?.let { formatNumber(it.collateral) },
            previousLeverage = position?.leverage?.toDouble(),
            estimatedCollateral = formatNumber(target).takeIf { size > 0 },
            estimatedRemainingCollateral = if (isFromBalance) {
                formatNumber(account.balance - payment - exchangeFee - serviceFee)
            } else {
                null
            },
            equity = valuation?.let { formatNumber(it.equity) },
            profitLoss = valuation?.let { formatNumber(it.profitLoss) },
            returnOnEquity = if (position != null && valuation != null) {
                formatNumber(valuation.profitLoss / position.collateral)
            } else {
                null
            },
            size = formatNumber(size),
            previousSize = position?.let { formatNumber(it.size) },
            notional = formatNumber(size * price),
            previousNotional = position?.let { formatNumber(it.size * price) },
            markPrice = formatNumber(price),
            slippage = if (kind != PERPS_QUOTE_LEVERAGE && kind != PERPS_QUOTE_UNCHANGED) {
                draft.slippage ?: DEFAULT_SLIPPAGE
            } else {
                null
            },
            entryPrice = position?.let { formatNumber(it.entry) },
            liquidationPrice = valuation?.liquidationPrice?.let(::formatNumber),
            estimatedLiquidationPrice = if (size > 0) {
                makeLiquidationPrice(side, entry, target, size)?.let(::formatNumber)
            } else {
                null
            },
            paymentAmount = formatNumber(payment),
            receiveStatus = "pending".takeIf { isExit },
            withdrawToWallet = false.takeIf { keepsProceeds },
            estimatedReceiveAmount = receiveAmount?.takeIf { it > 0 }?.let(::formatNumber),
            bridgeFee = formatNumber(bridgeFee),
            estimatedFees = MApiPerpsFees(
                exchange = formatNumber(exchangeFee),
                service = formatNumber(serviceFee),
                trading = formatNumber(exchangeFee + serviceFee),
                bridge = bridgeFee.takeIf { it > 0 }?.let(::formatNumber),
                total = formatNumber(exchangeFee + serviceFee + bridgeFee)
            ),
            funding = when {
                isNearIntents -> PERPS_FUNDING_NEAR_INTENTS
                isFromBalance -> PERPS_FUNDING_BALANCE
                else -> null
            },
            // A sample of the token's amount: one unit a dollar
            swapDeposit = when {
                isRouted -> MApiPerpsSwapDepositQuote(
                    tokenId = TONCOIN_TOKEN_ID,
                    symbol = "TON",
                    decimals = 9,
                    blockchain = "ton",
                    amountIn = formatNumber(payment / ROUTE_COIN_PRICE),
                    amountOut = formatNumber(payment)
                )

                isNearIntents -> draft.depositFrom?.let { deposit ->
                    MApiPerpsSwapDepositQuote(
                        tokenId = deposit.tokenId,
                        symbol = deposit.symbol,
                        decimals = deposit.decimals,
                        blockchain = deposit.blockchain,
                        contract = deposit.contract,
                        amountIn = formatNumber(payment),
                        amountOut = formatNumber(payment)
                    )
                }

                else -> null
            },
            originNetworkFee = ROUTE_DEPOSIT_FEE.takeIf { isRouted },
            openPayment = if (isRouted && kind == PERPS_QUOTE_OPEN) {
                MApiPerpsQuote.OpenPayment(
                    amount = formatNumber(payment),
                    transferAmount = formatNumber(payment),
                    breakdown = MApiPerpsQuote.OpenPayment.Breakdown(
                        feesUsdc = formatNumber(exchangeFee + serviceFee),
                        nativeFee = MApiPerpsQuote.OpenPayment.Fee("0.06", "TON"),
                        remaining = "0"
                    )
                )
            } else {
                null
            },
            expiresAt = now + QUOTE_LIFETIME_MS,
            createdAt = now,
            route = if (isRouted) {
                MApiPerpsQuoteRoute(
                    tokenId = TON_USDT_TOKEN_ID,
                    symbol = "USDT",
                    decimals = 6,
                    amountIn = formatNumber(payment),
                    quote = mapOf(
                        "toAmount" to formatNumber(payment / ROUTE_COIN_PRICE + ROUTE_GAS_RESERVE),
                        "spendAmount" to formatNumber(payment / ROUTE_COIN_PRICE),
                        "networkFeeByChain" to mapOf("ton" to "0.05")
                    ),
                    minimum = MApiPerpsQuoteRoute.Minimum(
                        depositAmount = formatNumber(payment * (1 - ROUTE_SLIPPAGE)),
                        notional = formatNumber(leastTarget * leverage),
                        collateral = formatNumber(leastTarget)
                    )
                )
            } else {
                null
            }
        )
    }

    // The margin the position is to have: the typed amount, the current one, or a share of either
    private fun resolveTarget(
        draft: MApiPerpsDraftRequest,
        position: Position?,
        balance: Double
    ): Double {
        val current = position?.collateral ?: 0.0
        var target = draft.amount.toDoubleOrNull() ?: 0.0
        if (draft.reset == true || draft.leverageOnly == true) target = current
        draft.fraction?.let { fraction ->
            target = if (position != null) {
                current * (100 + fraction) / 100
            } else {
                val available = if (isPaidFromBalance(draft)) {
                    makeAvailableCollateral(balance, draft.leverage)
                } else {
                    WALLET_USDC - BRIDGE_FEE - DEPOSIT_GAS_USDC
                }
                max(available, 0.0) * fraction / 100
            }
        }
        return if (draft.close == true) 0.0 else round(target, 6, RoundingMode.DOWN)
    }

    private fun makeKind(position: Position?, target: Double, leverage: Int): String {
        position ?: return PERPS_QUOTE_OPEN
        if (target <= 0) return PERPS_QUOTE_CLOSE
        val delta = target - position.collateral
        return when {
            delta > AMOUNT_TOLERANCE -> PERPS_QUOTE_INCREASE
            delta < -AMOUNT_TOLERANCE -> PERPS_QUOTE_REDUCE
            leverage != position.leverage -> PERPS_QUOTE_LEVERAGE
            else -> PERPS_QUOTE_UNCHANGED
        }
    }

    // The sample wallet always has the USDC and the gas an order asks for
    private fun makeFundingRequirements(
        methodName: String,
        accountId: String,
        draft: MApiPerpsDraftRequest
    ): MApiPerpsFundingRequirements {
        val account = loadAccount(methodName, accountId)
        val isFromBalance = isPaidFromBalance(draft)
        val current =
            account.positions.firstOrNull { it.assetId == draft.assetId }?.collateral ?: 0.0
        val deposit = max((draft.amount.toDoubleOrNull() ?: 0.0) - current, 0.0)
        val available = if (isFromBalance) {
            makeAvailableCollateral(account.balance, draft.leverage)
        } else {
            WALLET_USDC - BRIDGE_FEE - DEPOSIT_GAS_USDC
        }
        return MApiPerpsFundingRequirements(
            requiredUsdc = formatNumber(
                if (isFromBalance ||
                    deposit == 0.0
                ) {
                    0.0
                } else {
                    deposit + BRIDGE_FEE
                }
            ),
            requiredGasUsdc = formatNumber(if (isFromBalance) 0.0 else DEPOSIT_GAS_USDC),
            requiredEth = "0",
            requiredEthUsd = "0",
            needsUsdc = false,
            needsEth = false,
            availableCollateral = formatNumber(max(available, 0.0)),
            usdcBalance = formatNumber(if (isFromBalance) account.balance else WALLET_USDC),
            ethBalance = "0"
        )
    }

    private fun makeLeverageEstimate(
        methodName: String,
        draft: MApiPerpsDraftRequest
    ): MApiPerpsLeverageEstimate {
        val price = PerpsStore.assetsById[draft.assetId]?.markPrice?.takeIf { it > 0 }
        if (draft.leverage < 1 || price == null) throw sampleError(methodName, "PerpsUnavailable")
        val distance = price * LIQUIDATION_MARGIN_SHARE / draft.leverage
        return MApiPerpsLeverageEstimate(
            leverage = draft.leverage,
            liquidationPrice = formatNumber(
                if (draft.side == MApiPerpsSide.LONG) price - distance else price + distance
            )
        )
    }

    /**
     * Orders paid from the Futures balance and closes that keep the proceeds settle at once.
     * Wallet deposits and withdrawals run as long operations until the transfer settles.
     */
    private suspend fun execute(
        methodName: String,
        accountId: String,
        quoteId: String,
        operationId: String
    ): MApiPerpsOperation {
        val account = loadAccount(methodName, accountId)
        val quote =
            account.quotes.remove(quoteId)?.takeIf { it.expiresAt >= System.currentTimeMillis() }
                ?: throw sampleError(methodName, "PerpsQuoteExpired")
        if (quote.kind == PERPS_QUOTE_UNCHANGED) throw sampleError(methodName, "PerpsUnchanged")
        if (account.positions.any { it.assetId == quote.assetId } ==
            (quote.kind == PERPS_QUOTE_OPEN)
        ) {
            throw sampleError(methodName, "PerpsPositionChanged")
        }
        val createdAt = System.currentTimeMillis()
        var operation = MApiPerpsOperation(
            id = operationId,
            accountId = accountId,
            assetId = quote.assetId,
            kind = quote.kind,
            state = PERPS_OPERATION_RUNNING,
            stage = "trade",
            createdAt = createdAt,
            withdrawToWallet = quote.withdrawToWallet,
            reviewedQuote = quote
        )
        val orderId = ++lastOrderId
        val isExit = quote.kind == PERPS_QUOTE_REDUCE || quote.kind == PERPS_QUOTE_CLOSE
        val depositsFromWallet = !isExit && (
            quote.funding == PERPS_FUNDING_NEAR_INTENTS ||
                (
                    quote.funding != PERPS_FUNDING_BALANCE &&
                        (quote.paymentAmount.toDoubleOrNull() ?: 0.0) > 0
                    )
            )
        if (depositsFromWallet) {
            // The deposit leaves the wallet and arrives, then the order is placed and fills
            operation = operation.copy(
                stage = "deposit",
                depositTxHash = "sample-deposit-$orderId",
                depositChain = quote.swapDeposit?.blockchain ?: "arbitrum"
            )
            record(
                account,
                operation,
                quote,
                "running",
                listOf(
                    "deposit" to "running",
                    "trade" to "pending"
                )
            )
            delay(DEPOSIT_SENT_DELAY_MS)
            record(
                account,
                operation,
                quote,
                "waiting",
                listOf(
                    "deposit" to "done",
                    "trade" to "pending"
                )
            )
            delay(ORDER_PLACED_DELAY_MS)
            operation = operation.copy(stage = "trade")
            record(
                account,
                operation,
                quote,
                "running",
                listOf(
                    "deposit" to "done",
                    "trade" to "running"
                )
            )
            delay(ORDER_FILLED_DELAY_MS)
            var fill = trade(methodName, quote, orderId, account)
            if (fill != null) {
                val payment = quote.paymentAmount.toDoubleOrNull() ?: 0.0
                val credited =
                    quote.swapDeposit?.amountOut?.toDoubleOrNull() ?: (payment - BRIDGE_FEE)
                fill = fill.copy(
                    deposit = MApiPerpsActivityDeposit(
                        grossAmount = formatNumber(payment),
                        bridgeFee = formatNumber(payment - credited),
                        chain = operation.depositChain
                    )
                )
                account.fills.add(0, fill)
            }
            operation = settle(operation, quote, orderId, fill).copy(
                state = PERPS_OPERATION_COMPLETED,
                stage = "finished"
            )
            record(
                account,
                operation,
                quote,
                "completed",
                listOf(
                    "deposit" to "done",
                    "trade" to "done"
                )
            )
            return operation
        }
        var fill = trade(methodName, quote, orderId, account)
        operation = settle(operation, quote, orderId, fill)
        val receiveAmount = quote.estimatedReceiveAmount?.toDoubleOrNull() ?: 0.0
        if (!isExit || quote.withdrawToWallet == false) {
            if (quote.withdrawToWallet == false) account.balance += receiveAmount
            fill?.let { account.fills.add(0, it) }
            operation = operation.copy(state = PERPS_OPERATION_COMPLETED, stage = "finished")
            account.operations[operationId] = operation
            return operation
        }
        // The proceeds of a reduce or a close reach the wallet a few seconds later
        operation =
            operation.copy(stage = "withdrawal", withdrawalAmount = formatNumber(receiveAmount))
        fill = fill?.copy(
            withdrawal = MApiPerpsActivityWithdrawal(
                amount = formatNumber(receiveAmount + BRIDGE_FEE),
                receivedAmount = formatNumber(receiveAmount),
                status = "pending"
            )
        )
        fill?.let { account.fills.add(0, it) }
        record(
            account,
            operation,
            quote,
            "running",
            listOf(
                "trade" to "done",
                "withdrawal" to "running"
            )
        )
        delay(WITHDRAWAL_DELAY_MS)
        operation = operation.copy(state = PERPS_OPERATION_COMPLETED, stage = "finished")
        val index = account.fills.indexOfFirst { it.oid == orderId }
        if (index >= 0) {
            account.fills[index] = account.fills[index].let {
                it.copy(withdrawal = it.withdrawal?.copy(status = "completed"))
            }
        }
        record(
            account,
            operation,
            quote,
            "completed",
            listOf(
                "trade" to "done",
                "withdrawal" to "done"
            )
        )
        return operation
    }

    // Fills [quote] at its reviewed price on [account], and returns its trade, which a leverage change has none of
    private fun trade(
        methodName: String,
        quote: MApiPerpsQuote,
        orderId: Long,
        account: Account
    ): MApiPerpsFill? {
        val asset = PerpsStore.assetsById[quote.assetId]
        val price = quote.markPrice.toDoubleOrNull()
        if (asset == null || price == null) throw sampleError(methodName, "PerpsUnavailable")
        val index = account.positions.indexOfFirst { it.assetId == quote.assetId }
        val before = account.positions.getOrNull(index)
        val size = quote.size.toDoubleOrNull() ?: 0.0
        val collateral = quote.collateral.toDoubleOrNull() ?: 0.0
        val fee = quote.estimatedFees?.trading?.toDoubleOrNull() ?: 0.0
        val now = System.currentTimeMillis()
        var profitLoss: Double? = null
        val (after, event) = when {
            quote.kind == PERPS_QUOTE_OPEN -> Position(
                asset.id,
                asset.name,
                asset.dex,
                quote.side,
                quote.leverage,
                collateral,
                size,
                price,
                0.0,
                now
            ) to "opened"

            before == null -> throw sampleError(methodName, "PerpsPositionChanged")

            quote.kind == PERPS_QUOTE_INCREASE -> before.copy(
                entry = (before.size * before.entry + (size - before.size) * price) / size,
                size = size,
                collateral = collateral
            ) to "increased"

            quote.kind == PERPS_QUOTE_REDUCE || quote.kind == PERPS_QUOTE_CLOSE -> {
                val sign = if (before.side == MApiPerpsSide.LONG) 1 else -1
                profitLoss = (price - before.entry) * (before.size - size) * sign - fee
                val isClose = quote.kind == PERPS_QUOTE_CLOSE
                (if (isClose) null else before.copy(size = size, collateral = collateral)) to
                    (if (isClose) "closed" else "reduced")
            }

            quote.kind == PERPS_QUOTE_LEVERAGE -> before.copy(leverage = quote.leverage) to null

            else -> throw sampleError(methodName, "PerpsPositionChanged")
        }
        when {
            index >= 0 && after != null -> account.positions[index] = after
            index >= 0 -> account.positions.removeAt(index)
            after != null -> account.positions.add(after)
        }
        if (quote.funding == PERPS_FUNDING_BALANCE) {
            account.balance -= (quote.paymentAmount.toDoubleOrNull() ?: 0.0) + fee
        }
        event ?: return null
        val position = after ?: before ?: return null
        val tradeSize = abs(size - (before?.size ?: 0.0))
        return MApiPerpsFill(
            activityId = "sample-fill-$orderId",
            coin = position.coin,
            oid = orderId,
            time = now,
            px = formatNumber(price),
            size = formatNumber(tradeSize),
            fee = formatNumber(fee),
            leverage = position.leverage,
            collateralBefore = formatNumber(before?.collateral ?: 0.0),
            collateralAfter = formatNumber(after?.collateral ?: 0.0),
            receiptFees = quote.estimatedFees,
            eventKind = event,
            positionSide = position.side,
            netPnl = profitLoss?.let(::formatNumber),
            notional = formatNumber(tradeSize * price),
            sizeBefore = formatNumber(before?.size ?: 0.0),
            sizeAfter = formatNumber(after?.size ?: 0.0),
            notionalBefore = formatNumber((before?.size ?: 0.0) * price),
            notionalAfter = formatNumber((after?.size ?: 0.0) * price),
            entryPrice = formatNumber(position.entry),
            positionOpenedAt = position.openedAt
        )
    }

    // The order's result as the SDK records it once it filled
    private fun settle(
        operation: MApiPerpsOperation,
        quote: MApiPerpsQuote,
        orderId: Long,
        fill: MApiPerpsFill?
    ): MApiPerpsOperation {
        fill ?: return operation
        return operation.copy(
            orderId = orderId,
            orderStatus = "filled",
            submittedOrderSize = fill.size,
            filledSize = fill.size,
            positionSize = quote.size,
            averagePrice = fill.px
        )
    }

    // Balance withdrawal

    private fun prepareBalanceWithdrawal(
        methodName: String,
        accountId: String
    ): MApiPerpsBalanceWithdrawal {
        val account = loadAccount(methodName, accountId)
        if (account.balance <=
            MINIMUM_WITHDRAWAL_USD
        ) {
            throw sampleError(methodName, "PerpsNothingToWithdraw")
        }
        val quote = MApiPerpsBalanceWithdrawal(
            balance = formatNumber(account.balance),
            amount = formatNumber(account.balance),
            bridgeFee = formatNumber(BRIDGE_FEE),
            receiveAmount = formatNumber(account.balance - BRIDGE_FEE),
            id = UUID.randomUUID().toString(),
            accountId = accountId,
            destination = AccountStore.accountById(accountId)?.addressByChain?.get("arbitrum"),
            expiresAt = System.currentTimeMillis() + QUOTE_LIFETIME_MS
        )
        account.withdrawalQuotes[quote.id!!] = quote
        return quote
    }

    // The balance goes at once, and reaches the wallet a few seconds later
    private fun executeBalanceWithdrawal(
        methodName: String,
        accountId: String,
        quoteId: String,
        operationId: String
    ): MApiPerpsOperation {
        val account = loadAccount(methodName, accountId)
        val quote = account.withdrawalQuotes.remove(quoteId)
            ?.takeIf { (it.expiresAt ?: 0) >= System.currentTimeMillis() }
            ?: throw sampleError(methodName, "PerpsQuoteExpired")
        val amount =
            quote.amount.toDoubleOrNull()?.takeIf { it <= account.balance + AMOUNT_TOLERANCE }
                ?: throw sampleError(methodName, "PerpsReviewChanged")
        account.balance = max(account.balance - amount, 0.0)
        val operation = MApiPerpsOperation(
            id = operationId,
            accountId = accountId,
            assetId = "USDC",
            kind = PERPS_QUOTE_WITHDRAW,
            state = PERPS_OPERATION_RUNNING,
            stage = "withdrawal",
            createdAt = System.currentTimeMillis(),
            withdrawalAmount = quote.amount,
            balanceWithdrawal = quote
        )
        account.operations[operationId] = operation
        scope.launch {
            delay(WITHDRAWAL_DELAY_MS)
            val settled = operation.copy(state = PERPS_OPERATION_COMPLETED, stage = "finished")
            account.operations[operationId] = settled
            PerpsStore.saveOperation(settled)
            PerpsStore.loadSnapshot(force = true)
        }
        return operation
    }

    // Long operations

    /**
     * Records the order's step as the SDK's watch would, in the store and as the long operation that its toast, its
     * banners and Futures Activity show, and reads the positions and Activity it left once it ends
     */
    private fun record(
        account: Account,
        operation: MApiPerpsOperation,
        quote: MApiPerpsQuote,
        state: String,
        steps: List<Pair<String, String>>
    ) {
        account.operations[operation.id] = operation
        publishOrder(operation, quote, state, steps)
        PerpsStore.saveOperation(operation)
        if (state == "completed") {
            PerpsStore.loadSnapshot(force = true)
            PerpsStore.loadFills(force = true)
        }
    }

    private fun publishOrder(
        operation: MApiPerpsOperation,
        quote: MApiPerpsQuote,
        state: String,
        steps: List<Pair<String, String>>
    ) {
        val isExit = quote.kind == PERPS_QUOTE_REDUCE || quote.kind == PERPS_QUOTE_CLOSE
        val amount = if (isExit) {
            operation.withdrawalAmount ?: "0"
        } else {
            quote.swapDeposit?.amountOut
                ?: formatNumber((quote.paymentAmount.toDoubleOrNull() ?: 0.0) - BRIDGE_FEE)
        }
        val deposit = if (isExit) {
            null
        } else {
            quote.swapDeposit?.let {
                MApiOperation.Order.Deposit(it.tokenId, it.symbol, it.amountIn)
            } ?: MApiOperation.Order.Deposit(PERPS_PAYMENT_TOKEN_ID, "USDC", quote.paymentAmount)
        }
        longOperationIds.add(operation.id)
        OperationSamples.publish(
            MApiOperation(
                id = operation.id,
                kind = OPERATION_KIND_PERPS_ORDER,
                accountId = operation.accountId,
                state = state,
                steps = steps.map { (id, stepState) -> MApiOperation.Step(id, stepState) },
                createdAt = operation.createdAt,
                updatedAt = System.currentTimeMillis(),
                order = MApiOperation.Order(
                    kind = quote.kind,
                    assetId = quote.assetId,
                    side = quote.side,
                    leverage = quote.leverage,
                    amount = amount,
                    deposit = deposit,
                    withdrawalAmount = operation.withdrawalAmount.takeIf {
                        isExit &&
                            state == "completed"
                    },
                    result = operation.orderId?.let { MApiOperation.Order.Result(it) }
                )
            )
        )
    }

    // Account

    // The wallet's sample account, which starts once the catalogue it trades in is read
    private fun loadAccount(
        methodName: String,
        accountId: String,
        assets: Map<String, MApiPerpsListedAsset> = PerpsStore.assetsById
    ): Account {
        accounts[accountId]?.let { return it }
        if (assets.isEmpty()) throw sampleError(methodName, "PerpsUnavailable")
        return makeAccount(assets).also { accounts[accountId] = it }
    }

    // A 10x long whose price rose 5%, and a 10x short whose price rose 7.5%, a little short of its liquidation price
    private fun makeAccount(assets: Map<String, MApiPerpsListedAsset>): Account {
        val now = System.currentTimeMillis()
        val account = Account(mutableListOf(), FUTURES_BALANCE)
        for (sample in SAMPLES) {
            val asset = assets.values.firstOrNull { it.name == sample.name } ?: continue
            val price = asset.markPrice?.takeIf { it > 0 } ?: continue
            val entry = price / sample.priceChange
            val leverage = min(SAMPLE_LEVERAGE, asset.maxLeverage)
            val position = Position(
                asset.id,
                asset.name,
                asset.dex,
                sample.side,
                leverage,
                sample.notional / leverage,
                round(sample.notional / entry, asset.szDecimals, RoundingMode.DOWN),
                entry,
                sample.funding,
                now - sample.ageMs
            )
            account.positions.add(position)
            account.fills.add(makeOpeningFill(position))
        }
        account.fills.sortByDescending { it.time }
        return account
    }

    private fun makeOpeningFill(position: Position): MApiPerpsFill {
        val notional = position.size * position.entry
        val orderId = ++lastOrderId
        return MApiPerpsFill(
            activityId = "sample-fill-$orderId",
            coin = position.coin,
            oid = orderId,
            time = position.openedAt,
            px = formatNumber(position.entry),
            size = formatNumber(position.size),
            fee = formatNumber(notional * (EXCHANGE_FEE_RATE + SERVICE_FEE_RATE)),
            leverage = position.leverage,
            collateralBefore = formatNumber(0.0),
            collateralAfter = formatNumber(position.collateral),
            eventKind = "opened",
            positionSide = position.side,
            notional = formatNumber(notional),
            sizeBefore = formatNumber(0.0),
            sizeAfter = formatNumber(position.size),
            notionalBefore = formatNumber(0.0),
            notionalAfter = formatNumber(notional),
            entryPrice = formatNumber(position.entry),
            positionOpenedAt = position.openedAt
        )
    }

    private fun makeValuation(position: Position, asset: MApiPerpsListedAsset?): Valuation {
        val price = asset?.markPrice?.takeIf { it > 0 } ?: position.entry
        val sign = if (position.side == MApiPerpsSide.LONG) 1 else -1
        val profitLoss = (price - position.entry) * position.size * sign
        val liquidationPrice = makeLiquidationPrice(position)
        val distance = liquidationPrice?.let { abs(position.entry - it) } ?: 0.0
        val movement = (position.entry - price) * sign
        return Valuation(
            price,
            profitLoss,
            position.collateral + profitLoss,
            liquidationPrice,
            distance > 0 && movement >= distance * NEAR_LIQUIDATION_SHARE
        )
    }

    private fun makeLiquidationPrice(position: Position): Double? =
        makeLiquidationPrice(position.side, position.entry, position.collateral, position.size)

    private fun makeLiquidationPrice(
        side: MApiPerpsSide,
        entry: Double,
        collateral: Double,
        size: Double
    ): Double? {
        if (size <= 0) return null
        val distance = collateral * LIQUIDATION_MARGIN_SHARE / size
        val price = if (side == MApiPerpsSide.LONG) entry - distance else entry + distance
        return price.takeIf { it > 0 }
    }

    // The margin the balance pays for, with the trading fee of the order it opens on top
    private fun makeAvailableCollateral(balance: Double, leverage: Int): Double = round(
        balance / (1 + (EXCHANGE_FEE_RATE + SERVICE_FEE_RATE) * leverage),
        6,
        RoundingMode.DOWN
    )

    private fun isPaidFromBalance(draft: MApiPerpsDraftRequest): Boolean =
        draft.depositFrom == null && draft.funding == PERPS_FUNDING_BALANCE

    // The draft as the screens sent it, from its JSON
    private fun readDraft(arguments: JSONArray): MApiPerpsDraftRequest {
        val draft = arguments.getJSONObject(1)
        fun optBoolean(name: String) = if (draft.has(name)) draft.optBoolean(name) else null
        fun optString(name: String) = draft.optString(name).takeIf {
            draft.has(name) &&
                !draft.isNull(name)
        }
        val deposit = draft.optJSONObject("depositFrom")?.let {
            MApiPerpsSwapDepositDraft(
                tokenId = it.optString("tokenId"),
                symbol = it.optString("symbol"),
                decimals = it.optInt("decimals"),
                blockchain = it.optString("blockchain"),
                contract = it.optString("contract").takeIf { _ ->
                    it.has("contract") &&
                        !it.isNull("contract")
                }
            )
        }
        return MApiPerpsDraftRequest(
            assetId = draft.optString("assetId"),
            side = if (draft.optString("side") ==
                "short"
            ) {
                MApiPerpsSide.SHORT
            } else {
                MApiPerpsSide.LONG
            },
            amount = draft.optString("amount"),
            unit = draft.optString("unit"),
            leverage = draft.optInt("leverage", 1),
            editing = optBoolean("editing"),
            close = optBoolean("close"),
            withdrawToWallet = optBoolean("withdrawToWallet"),
            fraction = if (draft.has("fraction")) draft.optInt("fraction") else null,
            reset = optBoolean("reset"),
            funding = optString("funding"),
            depositFrom = deposit,
            leverageOnly = optBoolean("leverageOnly"),
            slippage = if (draft.has("slippage")) draft.optDouble("slippage") else null
        )
    }

    private class Sample(
        val name: String,
        val side: MApiPerpsSide,
        val notional: Double,
        val priceChange: Double,
        val funding: Double,
        val ageMs: Long
    )

    private companion object {
        const val PERPS_METHOD_PREFIX = "perps"
        const val QUOTE_LIFETIME_MS = 60_000L

        // Hyperliquid's taker fee and the service fee, as shares of the traded notional
        const val EXCHANGE_FEE_RATE = 0.000_45
        const val SERVICE_FEE_RATE = 0.000_25

        // The CCTP fee of a deposit from the wallet, and of proceeds sent back to it
        const val BRIDGE_FEE = 0.2

        // What the paymaster takes for a gasless deposit
        const val DEPOSIT_GAS_USDC = 0.05
        const val WALLET_USDC = 1_000.0
        const val FUTURES_BALANCE = 150.0

        // A position is liquidated once its loss takes this share of its margin
        const val LIQUIDATION_MARGIN_SHARE = 0.9

        // How far along the way to its liquidation price a position is near it, as the SDK tells
        const val NEAR_LIQUIDATION_SHARE = 0.8
        const val DEFAULT_SLIPPAGE = 0.05
        const val MINIMUM_ORDER_USD = 10.0
        const val MINIMUM_WITHDRAWAL_USD = 1.0
        const val AMOUNT_TOLERANCE = 0.000_001
        const val DEPOSIT_SENT_DELAY_MS = 3_000L
        const val ORDER_PLACED_DELAY_MS = 3_500L
        const val ORDER_FILLED_DELAY_MS = 2_500L
        const val WITHDRAWAL_DELAY_MS = 8_000L
        const val SAMPLE_LEVERAGE = 10

        // A route's swap to TON: what a coin costs, what it may lose of the quote and what it leaves for gas
        const val ROUTE_COIN_PRICE = 3.0
        const val ROUTE_SLIPPAGE = 0.02
        const val ROUTE_GAS_RESERVE = 0.1
        val ROUTE_DEPOSIT_FEE = MApiPerpsQuote.OpenPayment.Fee("0.01", "TON")
        val ROUTED_DEPOSIT_ASSETS = listOf(
            MApiPerpsDepositAsset(
                tokenId = TON_USDT_TOKEN_ID,
                symbol = "USDT",
                name = "Tether USD",
                decimals = 6,
                blockchain = "ton",
                priceUsd = 1.0,
                sources = listOf("route")
            )
        )
        const val DAY_MS = 86_400_000L
        const val HOUR_MS = 3_600_000L

        // A 10x long whose price rose 5%, and a 10x short whose price rose 7.5%
        val SAMPLES = listOf(
            Sample("BTC", MApiPerpsSide.LONG, 2_000.0, 1.05, -1.2, 2 * DAY_MS),
            Sample("ETH", MApiPerpsSide.SHORT, 1_000.0, 1.075, 0.4, 5 * HOUR_MS)
        )

        // As the SDK writes amounts: digits and a point, whatever the locale
        fun formatNumber(value: Double): String = String.format(Locale.US, "%.8f", value)

        fun round(value: Double, decimals: Int, mode: RoundingMode): Double =
            BigDecimal(value).setScale(decimals, mode).toDouble()
    }
}
