package io.mywallet.app_air.uifutures.viewControllers.operations

import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.isolateInRtl
import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.wrapLtrInRtl
import io.mywallet.app_air.uiswap.screens.swap.helpers.SwapRouteTexts
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.moshi.MApiFuturesRouteOrder
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.OPERATION_CANCELLED
import io.mywallet.app_air.walletcore.moshi.OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.OPERATION_FAILED
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_ATTENTION
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_AUTHORIZATION
import io.mywallet.app_air.walletcore.moshi.OPERATION_STEP_DONE
import io.mywallet.app_air.walletcore.moshi.PERPS_PARTIAL_FILL_ERROR
import io.mywallet.app_air.walletcore.moshi.PERPS_QUOTE_INCREASE
import io.mywallet.app_air.walletcore.moshi.futuresRouteOrder
import io.mywallet.app_air.walletcore.stores.PerpsStore

/** Why a routed order stopped, or where to look for what became of it, by the code of its error */
private val FUTURES_ROUTE_FAILURE_KEYS = mapOf(
    "route_not_sent" to "\$swap_route_not_sent",
    "hop_failed" to "\$swap_route_hop_failed",
    "hop_short" to "\$swap_route_hop_short",
    "hop_uncertain" to "\$swap_route_hop_uncertain",
    "price_moved" to "\$futures_route_price_moved",
    "open_not_sent" to "\$futures_route_open_not_sent",
    "open_expired" to "\$futures_route_open_expired",
    "deposit_uncertain" to "\$operation_check_activity",
    "order_failed" to "\$perps_operation_in_balance",
    "order_uncertain" to "\$operation_check_positions"
)

private const val CHECK_ACTIVITY_KEY = "\$operation_check_activity"
private const val SWAP_STEP = "swap"
private const val DEPOSIT_STEP = "deposit"
private const val TRADE_STEP = "trade"

/** How a routed order reads on its banner: its position, the path to it, the step under way or where its funds are */
internal fun OperationDisplayAdapter.makeFuturesRouteOrder(
    operation: MApiOperation
): OperationDisplayData? {
    val routeOrder = operation.futuresRouteOrder ?: return null
    val order = routeOrder.order.toPerpsOrder()
    val phase = phase(operation.state)
    val isHidden = WGlobalStorage.getIsSensitiveDataProtectionOn()
    val asset = PerpsStore.assetsById[order.assetId]
    return OperationDisplayData(
        operation.id,
        phase,
        perpsOrderTitle(order, phase, asset?.symbol, isHidden),
        SwapRouteTexts.path(
            listOf(
                routeOrder.route.from.symbol,
                routeOrder.route.to.symbol,
                perpsPositionLabel(order)
            )
        ),
        futuresRouteOrderStatus(operation, routeOrder, isHidden),
        progress(operation),
        asset?.image,
        if (phase == OperationDisplayData.Phase.NEEDS_ACTION) {
            LocaleController.getString("Continue")
        } else {
            null
        },
        isFilledInPart = isPartialRouteOrder(operation)
    )
}

/** The swap with its amounts, the deposit of the native coin and the order with its position */
internal fun OperationDisplayAdapter.futuresRouteOrderSteps(
    operation: MApiOperation,
    routeOrder: MApiFuturesRouteOrder
): List<OperationDisplayData.Step> {
    val isHidden = WGlobalStorage.getIsSensitiveDataProtectionOn()
    val (route, order) = routeOrder.route to routeOrder.order
    return steps(
        operation,
        detail = { stepId ->
            when (stepId) {
                SWAP_STEP -> wrapLtrInRtl(
                    listOfNotNull(
                        SwapRouteTexts.amount(route.fromAmount, route.from.symbol, isHidden),
                        route.receivedAmount?.let {
                            SwapRouteTexts.amount(it, route.to.symbol, isHidden)
                        }
                    ).joinToString(" → ", transform = ::isolateInRtl)
                )

                DEPOSIT_STEP -> order.fromAmount?.let {
                    SwapRouteTexts.amount(it, route.to.symbol, isHidden)
                }

                TRADE_STEP -> listOfNotNull(
                    perpsPositionLabel(order.toPerpsOrder()),
                    if (isPartialRouteOrder(operation)) {
                        order.result?.filledSize?.let {
                            val asset = PerpsStore.assetsById[order.assetId]
                            val symbol = asset?.symbol ?: order.assetId.substringAfterLast(":")
                            isolateInRtl(SwapRouteTexts.amount(it, symbol, isHidden))
                        }
                    } else {
                        order.amount?.let { isolateInRtl(money(it, isHidden)) }
                    }
                ).joinToString(" · ")

                else -> null
            }
        },
        title = { stepId ->
            when (stepId) {
                SWAP_STEP -> SwapRouteTexts.pair(route.from.symbol, route.to.symbol)

                DEPOSIT_STEP -> LocaleController.getString("PerpsDeposit")

                TRADE_STEP -> LocaleController.getString(
                    if (order.kind == PERPS_QUOTE_INCREASE) {
                        "\$futures_operation_increase"
                    } else {
                        "\$futures_operation_open"
                    }
                )

                else -> null
            }
        }
    )
}

/** The order as the texts of any Futures order take it */
internal fun MApiFuturesRouteOrder.Order.toPerpsOrder() = MApiOperation.Order(
    kind = kind,
    assetId = assetId,
    side = side,
    leverage = leverage,
    amount = amount.orEmpty(),
    result = result
)

private fun OperationDisplayAdapter.futuresRouteOrderStatus(
    operation: MApiOperation,
    routeOrder: MApiFuturesRouteOrder,
    isHidden: Boolean
): String {
    val route = routeOrder.route
    return when (operation.state) {
        OPERATION_COMPLETED -> if (isPartialRouteOrder(operation)) {
            LocaleController.getString(PERPS_PARTIAL_FILL_ERROR)
        } else {
            routeOrder.order.amount?.let { money(it, isHidden) }
                ?: perpsPositionLabel(routeOrder.order.toPerpsOrder())
        }

        OPERATION_NEEDS_AUTHORIZATION -> LocaleController.getString("\$operation_step_authorize")

        OPERATION_NEEDS_ATTENTION, OPERATION_FAILED, OPERATION_CANCELLED -> {
            val key = FUTURES_ROUTE_FAILURE_KEYS[operation.error?.code]
            when {
                // Where the funds are is not known before the outcome of the swap is
                isOutcomeUnknown(operation) ->
                    LocaleController.getString(key ?: CHECK_ACTIVITY_KEY)

                operation.hasFundsOnFutures ->
                    LocaleController.getString("\$perps_operation_in_balance")

                operation.state == OPERATION_FAILED ->
                    LocaleController.getString(key ?: CHECK_ACTIVITY_KEY)

                else -> {
                    // In the native coin once the swap delivered, or still in the token
                    val amount = route.receivedAmount?.let {
                        SwapRouteTexts.amount(it, route.to.symbol, isHidden)
                    } ?: SwapRouteTexts.amount(route.fromAmount, route.from.symbol, isHidden)
                    val funds = LocaleController.getStringWithKeyValues(
                        "\$swap_route_funds",
                        listOf("%amount%" to isolateInRtl(amount))
                    )
                    listOfNotNull(key?.let(LocaleController::getString), funds)
                        .joinToString(" ")
                }
            }
        }

        // Running, waiting, or a state this version doesn't know
        else -> {
            val step = operation.steps.firstOrNull { it.state != OPERATION_STEP_DONE }
            when (step?.id) {
                null, SWAP_STEP -> LocaleController.getStringWithKeyValues(
                    "\$swap_route_hop_in_progress",
                    listOf("%from%" to route.from.symbol, "%to%" to route.to.symbol)
                )

                TRADE_STEP -> LocaleController.getString("\$operation_step_order")

                // The deposit is sent once the order is signed, and then waits to arrive
                else -> LocaleController.getString(
                    if (step.state == "running") {
                        "\$operation_step_arrival"
                    } else {
                        "\$operation_step_deposit"
                    }
                )
            }
        }
    }
}

/** Whether a routed order stopped past its deposit, which left its funds on the Futures balance */
internal val MApiOperation.hasFundsOnFutures: Boolean
    get() = stepState(DEPOSIT_STEP) == OPERATION_STEP_DONE || error?.code == "order_failed"
