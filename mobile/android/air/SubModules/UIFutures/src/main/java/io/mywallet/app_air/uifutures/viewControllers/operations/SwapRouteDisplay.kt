package io.mywallet.app_air.uifutures.viewControllers.operations

import io.mywallet.app_air.uifutures.viewControllers.futures.helpers.isolateInRtl
import io.mywallet.app_air.uiswap.screens.swap.helpers.SwapRouteTexts
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.MApiSwapRouteOperation
import io.mywallet.app_air.walletcore.moshi.OPERATION_CANCELLED
import io.mywallet.app_air.walletcore.moshi.OPERATION_COMPLETED
import io.mywallet.app_air.walletcore.moshi.OPERATION_FAILED
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_ATTENTION
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_AUTHORIZATION
import io.mywallet.app_air.walletcore.moshi.OPERATION_STEP_DONE
import io.mywallet.app_air.walletcore.moshi.swapRoute

/** Why a route stopped, by the code of its error */
private val SWAP_ROUTE_FAILURE_KEYS = mapOf(
    "route_not_sent" to "\$swap_route_not_sent",
    "price_moved" to "\$swap_route_price_moved",
    "no_quote" to "\$swap_route_no_quote",
    "hop_not_sent" to "\$swap_route_hop_not_sent",
    "hop_not_arrived" to "\$swap_route_hop_not_arrived",
    "hop_funds_unknown" to "\$swap_route_hop_not_sent",
    "hop_failed" to "\$swap_route_hop_failed",
    "hop_short" to "\$swap_route_hop_short",
    "hop_uncertain" to "\$swap_route_hop_uncertain",
    "hop_expired" to "\$swap_route_hop_expired"
)

/** How a swap route reads on its banner: the pair, the path, the hop under way or where its funds are */
internal fun OperationDisplayAdapter.makeSwapRoute(
    operation: MApiOperation
): OperationDisplayData? {
    val swapRoute = operation.swapRoute ?: return null
    val route = swapRoute.route
    val phase = phase(operation.state)
    // A route stopped while a hop's outcome is not known may still land, so it reads as under way, as on iOS and Classic
    val titleKey = when {
        phase == OperationDisplayData.Phase.COMPLETED -> "\$swap_route_title_completed"

        phase == OperationDisplayData.Phase.FAILED && !isOutcomeUnknown(operation) ->
            "\$swap_route_title_failed"

        else -> "\$swap_route_title_in_progress"
    }
    // Hidden amounts read as a mask in the banner, as on iOS and Classic
    val isHidden = WGlobalStorage.getIsSensitiveDataProtectionOn()
    return OperationDisplayData(
        operation.id,
        phase,
        LocaleController.getStringWithKeyValues(
            titleKey,
            listOf(
                "%from%" to isolateInRtl(route.from.symbol),
                "%to%" to isolateInRtl(route.to.symbol)
            )
        ),
        SwapRouteTexts.path(swapRoute.hops.map { it.from.symbol } + route.to.symbol),
        swapRouteStatus(operation, swapRoute, isHidden),
        progress(operation),
        actionTitle = if (phase == OperationDisplayData.Phase.NEEDS_ACTION) {
            LocaleController.getString("Continue")
        } else {
            null
        }
    )
}

/** A step for each hop: its pair, and under it where it swaps and, once known, what it swapped and delivered */
internal fun OperationDisplayAdapter.swapRouteSteps(
    operation: MApiOperation,
    swapRoute: MApiSwapRouteOperation
): List<OperationDisplayData.Step> {
    val hopsByStep = operation.steps.withIndex().associate { (index, step) ->
        step.id to swapRoute.hops.getOrNull(index)
    }
    val isHidden = WGlobalStorage.getIsSensitiveDataProtectionOn()
    return steps(
        operation,
        detail = { stepId -> hopsByStep[stepId]?.let { hopDetail(it, isHidden) } },
        title = { stepId ->
            hopsByStep[stepId]?.let { SwapRouteTexts.pair(it.from.symbol, it.to.symbol) }
        }
    )
}

private fun hopDetail(hop: MApiSwapRouteOperation.Hop, isHidden: Boolean): String? {
    val amounts = hop.fromAmount?.let { fromAmount ->
        listOfNotNull(
            SwapRouteTexts.amount(fromAmount, hop.from.symbol, isHidden),
            hop.toAmount?.let { SwapRouteTexts.amount(it, hop.to.symbol, isHidden) }
        ).joinToString(" → ")
    }
    return listOfNotNull(SwapRouteTexts.venue(hop.route, hop.label), amounts)
        .joinToString(" · ")
        .ifEmpty { null }
}

/**
 * What the route received once it completed, what waits for the user, why it stopped, with where its funds are when that
 * is known, or else the hop under way
 */
private fun OperationDisplayAdapter.swapRouteStatus(
    operation: MApiOperation,
    swapRoute: MApiSwapRouteOperation,
    isHidden: Boolean
): String {
    val route = swapRoute.route
    return when (operation.state) {
        OPERATION_COMPLETED ->
            SwapRouteTexts.amount(route.receivedAmount ?: route.toAmount, route.to.symbol, isHidden)

        OPERATION_NEEDS_AUTHORIZATION ->
            LocaleController.getString("\$swap_route_needs_confirmation")

        OPERATION_NEEDS_ATTENTION, OPERATION_FAILED, OPERATION_CANCELLED -> {
            val reason = operation.error?.let {
                LocaleController.getString(
                    SWAP_ROUTE_FAILURE_KEYS[it.code] ?: "\$swap_route_stopped"
                )
            }
            // Where the funds are isn't known while the outcome of a hop isn't, as that hop may have spent what the
            // hop before it delivered, and a route that failed moved none
            val isAway = operation.error?.code in listOf("hop_not_arrived", "hop_funds_unknown")
            if (isOutcomeUnknown(operation) || operation.state == OPERATION_FAILED || isAway) {
                return reason ?: LocaleController.getString("\$swap_route_stopped")
            }
            val funds = LocaleController.getStringWithKeyValues(
                "\$swap_route_funds",
                listOf("%amount%" to isolateInRtl(swapRouteFunds(swapRoute, isHidden)))
            )
            if (reason != null) "$reason $funds" else funds
        }

        // Running, waiting, or a state this version doesn't know
        else -> {
            val stop = operation.steps.indexOfFirst { it.state != OPERATION_STEP_DONE }
            val hop = swapRoute.hops.getOrNull(stop.coerceAtLeast(0))
            LocaleController.getStringWithKeyValues(
                "\$swap_route_hop_in_progress",
                listOf("%from%" to hop?.from?.symbol.orEmpty(), "%to%" to hop?.to?.symbol.orEmpty())
            )
        }
    }
}

/**
 * Where the funds of a route that stopped are: in what the last hop that delivered left in the wallet, or still in the
 * token it started with
 */
private fun swapRouteFunds(swapRoute: MApiSwapRouteOperation, isHidden: Boolean): String {
    val delivered = swapRoute.hops.lastOrNull { it.toAmount != null }
    val deliveredAmount = delivered?.toAmount
    return if (delivered != null && deliveredAmount != null) {
        SwapRouteTexts.amount(deliveredAmount, delivered.to.symbol, isHidden)
    } else {
        SwapRouteTexts.amount(swapRoute.route.fromAmount, swapRoute.route.from.symbol, isHidden)
    }
}
