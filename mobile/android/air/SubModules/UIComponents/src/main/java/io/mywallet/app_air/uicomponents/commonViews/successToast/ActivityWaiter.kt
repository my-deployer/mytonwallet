package io.mywallet.app_air.uicomponents.commonViews.successToast

import android.os.Handler
import android.os.Looper
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.moshi.MApiTransaction
import io.mywallet.app_air.walletcore.stores.ActivityStore

/**
 * Finds the activity a confirmed action made, which comes after its toast does, so a tap on the toast opens it. It
 * stops looking once the activity comes or after a while. A request to unstake opens with its expected payout.
 */
class ActivityWaiter(
    private val accountId: String,
    private val estimatedUnstakePayoutAt: Long? = null,
    private val isUnstakeResult: Boolean = false,
    private val matches: (MApiTransaction) -> Boolean
) : WalletCore.EventObserver {
    private val handler = Handler(Looper.getMainLooper())
    private val stopRunnable = Runnable { stop() }
    private var activity: MApiTransaction? = null
    private var shouldOpenOnArrival = false

    init {
        val arrived = ActivityStore.getLocalAndPendingActivities(
            accountId,
            null
        )?.firstOrNull(matches)
        if (arrived != null) {
            activity = arrived
        } else {
            WalletCore.registerObserver(this)
            handler.postDelayed(stopRunnable, TIMEOUT_MS)
        }
    }

    /** Opens the activity, at once or as soon as it comes */
    fun open() {
        val activity = activity ?: run {
            shouldOpenOnArrival = true
            return
        }
        WalletCore.notifyEvent(
            WalletEvent.OpenActivity(
                accountId,
                activity,
                estimatedUnstakePayoutAt = estimatedUnstakePayoutAt,
                isUnstakeResult = isUnstakeResult
            )
        )
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        val arrived = when (walletEvent) {
            is WalletEvent.NewLocalActivities ->
                walletEvent.localActivities
                    ?.takeIf { walletEvent.accountId == null || walletEvent.accountId == accountId }

            is WalletEvent.ReceivedPendingActivities ->
                walletEvent.pendingActivities
                    ?.takeIf { walletEvent.accountId == null || walletEvent.accountId == accountId }

            // A local activity reported before the waiter began comes again once the store has it
            is WalletEvent.ReceivedNewActivities ->
                walletEvent.newActivities
                    ?.takeIf { walletEvent.accountId == null || walletEvent.accountId == accountId }

            else -> null
        }?.firstOrNull(matches) ?: return
        activity = arrived
        stop()
        if (shouldOpenOnArrival) open()
    }

    private fun stop() {
        handler.removeCallbacks(stopRunnable)
        WalletCore.unregisterObserver(this)
    }

    private companion object {
        const val TIMEOUT_MS = 60_000L
    }
}
