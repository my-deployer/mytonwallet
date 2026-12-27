package io.mywallet.app_air.walletcontext.helpers

import android.os.Handler
import android.os.Looper
import io.mywallet.app_air.walletcontext.WalletContextManager
import java.util.Timer
import java.util.TimerTask

class AutoLockHelper {
    companion object {
        private var timer: Timer? = null
        private var period: Int? = null
        private var timerStartAt: Long? = null

        fun start(period: Int?) {
            AutoLockHelper.period = period
            resetTimer()
        }

        fun resetTimer(remainingTimeMs: Long? = null) {
            timer?.cancel()

            period?.let { period ->
                timer = Timer()
                timerStartAt = System.currentTimeMillis()
                timer?.schedule(
                    object : TimerTask() {
                        override fun run() {
                            Handler(Looper.getMainLooper()).post {
                                WalletContextManager.delegate?.get()?.lockScreen()
                            }
                        }
                    },
                    remainingTimeMs ?: (period * 1000L)
                )
            }
        }

        fun appResumed() {
            val timerStartAt = timerStartAt ?: return
            val period = period ?: return
            val now = System.currentTimeMillis()
            if (isLockDue(timerStartAt, period, now)) {
                WalletContextManager.delegate?.get()?.lockScreen()
            } else {
                resetTimer(timerStartAt + period * 1000L - now)
            }
        }

        /**
         * The app locks, or has locked, since nobody used it for the auto-lock period. The timer of a process the
         * system froze fires late, so this reads the clock, as the app does when it is shown again.
         */
        fun isLockDue() = isLockDue(timerStartAt, period, System.currentTimeMillis())

        internal fun isLockDue(timerStartAt: Long?, period: Int?, now: Long): Boolean {
            if (timerStartAt == null || period == null) return false
            return now - timerStartAt >= period * 1000L
        }

        fun stop() {
            timer?.cancel()
        }
    }
}
