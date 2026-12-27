package io.mywallet.app_air.uifutures.viewControllers.futuresActivity

import io.mywallet.app_air.walletcore.moshi.MApiPerpsFill
import io.mywallet.app_air.walletcore.moshi.PerpsWithdrawalStop

/** A row of Futures activity: a trade, or an order that runs as a long operation or stopped */
sealed class FuturesActivityEntry(
    /** What its row keeps its view by */
    val key: String,
    val time: Long
) {
    class Trade(
        val fill: MApiPerpsFill,
        /** The order of this app that made the trade sent its proceeds to the wallet no further, which the trade tells */
        val withdrawalStop: PerpsWithdrawalStop? = null,
        /**
         * The order of this app a failed trade failed for, whose amount and caption it shows, as the order's row did:
         * the margin it was to put in, or the result its review expected
         */
        val failedOrder: FuturesOperationActivity? = null
    ) : FuturesActivityEntry(fill.identity, fill.time)

    class Order(val operation: FuturesOperationActivity) :
        FuturesActivityEntry("operation:${operation.id}", operation.time)

    companion object {
        /**
         * The rows newest first by time, so an order that stopped stands among the trades as a failed swap stands
         * among the transfers, rather than above them, as on iOS. Both lists come newest first; an order stands above a
         * trade of the same time. An order is its trade once the trades list it, which tells how the order's proceeds
         * stopped, if they did, unless the history lists it as failed, as on iOS and Classic.
         */
        fun merge(
            operations: List<FuturesOperationActivity>,
            trades: List<MApiPerpsFill>
        ): List<FuturesActivityEntry> {
            val stops = HashMap<String, PerpsWithdrawalStop>()
            val failedOrders = HashMap<String, FuturesOperationActivity>()
            val listed = operations.filter { operation ->
                val trade = trades.firstOrNull(operation::isTrade) ?: return@filter true
                val stop = operation.withdrawalStop
                if (stop != null && !trade.isFailed) stops[trade.identity] = stop
                if (trade.isFailed && operation.isFailed) failedOrders[trade.identity] = operation
                false
            }
            val merged = ArrayList<FuturesActivityEntry>(listed.size + trades.size)
            val toTrade = { fill: MApiPerpsFill ->
                Trade(fill, stops[fill.identity], failedOrders[fill.identity])
            }
            var index = 0
            for (operation in listed) {
                while (index < trades.size && trades[index].time > operation.time) {
                    merged.add(toTrade(trades[index]))
                    index++
                }
                merged.add(Order(operation))
            }
            trades.subList(index, trades.size).mapTo(merged, toTrade)
            return merged
        }
    }
}
