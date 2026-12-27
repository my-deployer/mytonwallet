package io.mywallet.app_air.walletcore.pushNotifications

import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.app_air.walletcontext.WalletContextManager
import io.mywallet.app_air.walletcontext.helpers.AutoLockHelper
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.moshi.MApiOperationWakeResult
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import kotlinx.coroutines.CancellationException

/** What the app knows of itself when a push wakes it for an operation */
internal data class OperationWakeConditions(
    val isWalletReady: Boolean,
    val isAppUnlocked: Boolean,
    val isAutoLockDue: Boolean
) {
    /**
     * Why the operation must not sign now. It signs only in an app that is ready and unlocked, whose lock is not due.
     */
    val skipReason: String?
        get() = when {
            !isWalletReady -> "the wallet is not ready"
            !isAppUnlocked -> "the app is locked"
            isAutoLockDue -> "the app lock is due"
            else -> null
        }

    companion object {
        /** As the app stands now; called on the main thread, which the lock belongs to */
        fun current(): OperationWakeConditions {
            val delegate = WalletContextManager.delegate?.get()
            return OperationWakeConditions(
                isWalletReady = delegate?.isWalletReady() == true,
                isAppUnlocked = delegate?.isAppUnlocked() == true,
                isAutoLockDue = AutoLockHelper.isLockDue()
            )
        }
    }
}

/** The SDK's side of the push that wakes the app for an operation */
internal class OperationWaker(
    private val wake: suspend (operationId: String, deadlineAt: Long) -> MApiOperationWakeResult,
    private val reportUnable: suspend (operationId: String, reason: String) -> Unit
) {
    /**
     * Has the SDK take the operation's ready step, unless [deadlineAt], in epoch milliseconds, has passed by the time
     * the SDK could start it: the wake's window has then ended and the user may already see the backend's call. An app
     * that may not sign tells the backend instead, which then asks the user at once rather than at its deadline. Null
     * when the app took no step. A wake that comes once the window ended takes no step and tells the backend nothing.
     */
    suspend fun run(
        operationId: String,
        conditions: OperationWakeConditions,
        deadlineAt: Long,
        now: Long = System.currentTimeMillis()
    ): MApiOperationWakeResult? {
        if (now >= deadlineAt) return null
        val skipReason = conditions.skipReason ?: return wake(operationId, deadlineAt)
        reportUnable(operationId, skipReason)
        return null
    }

    companion object {
        val live = OperationWaker(
            wake = { operationId, deadlineAt ->
                WalletCore.call(ApiMethod.Operations.Wake(operationId, deadlineAt))
            },
            reportUnable = { operationId, reason ->
                Logger.i(Logger.LogTag.AIR_APPLICATION, "operationsWake skipped: $reason")
                try {
                    WalletCore.call(ApiMethod.Operations.ReportUnableWake(operationId))
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Logger.w(Logger.LogTag.AIR_APPLICATION, "operationsWakeReport: ${e.message}")
                }
            }
        )
    }
}
