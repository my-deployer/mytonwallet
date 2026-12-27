package io.mywallet.app_air.walletcore.pushNotifications

import android.content.Context
import androidx.core.app.NotificationCompat
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.logger.Logger
import io.mywallet.app_air.walletcontext.globalStorage.WGlobalStorage
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_AUTHORIZATION
import io.mywallet.app_air.walletcore.moshi.api.ApiMethod
import io.mywallet.app_air.walletcore.stores.OperationsStore
import kotlin.coroutines.resume
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Lets an operation a silent push woke take its step while the app is in the background: the SDK takes the step if it
 * holds what that takes and tells the backend whether it does, and the job keeps the app running until the step is
 * done or the backend's wait for it ends. An app that is locked, or whose lock is due, tells the backend it is unable
 * instead. Expedited, so it starts at once and the system does not freeze the app meanwhile.
 */
class OperationWakeWorker(context: Context, params: WorkerParameters) :
    CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        val operationId = inputData.getString(PUSH_OPERATION_ID_KEY) ?: return Result.success()
        val isDeprioritized = inputData.getBoolean(IS_DEPRIORITIZED_KEY, false)
        // The window runs from the push's receipt, so work the system started late, as without the quota for expedited
        // work, wakes nothing. The SDK starts no step past it either, as the timeout cannot stop a call it has made.
        val deadlineAt = windowEnd(inputData, startedAt = System.currentTimeMillis())
        val remaining = deadlineAt - System.currentTimeMillis()
        if (remaining <= 0) return Result.success()
        withTimeoutOrNull(remaining) {
            withContext(Dispatchers.Main) { wake(operationId, isDeprioritized, deadlineAt) }
        }
        return Result.success()
    }

    // Shown only below Android 12, where expedited work runs as a foreground service
    override suspend fun getForegroundInfo() = ForegroundInfo(
        PROGRESS_NOTIFICATION_ID,
        NotificationCompat.Builder(
            applicationContext,
            OperationNotifications.progressChannel(applicationContext)
        )
            .setSmallIcon(OperationNotifications.smallIcon(applicationContext))
            .setContentTitle(LocaleController.getString("In Progress"))
            .setOngoing(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .build()
    )

    private suspend fun wake(operationId: String, isDeprioritized: Boolean, deadlineAt: Long) {
        // The SDK that took the push may have gone since
        if (!isSdkRunning()) return
        if (isDeprioritized) {
            try {
                WalletCore.call(ApiMethod.Operations.ReportDeprioritizedWake(operationId))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Logger.w(Logger.LogTag.AIR_APPLICATION, "operationsWakeReport: ${e.message}")
            }
        }
        val result = try {
            OperationWaker.live.run(operationId, OperationWakeConditions.current(), deadlineAt)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Logger.w(Logger.LogTag.AIR_APPLICATION, "operationsWake: ${e.message}")
            return
        } ?: return
        Logger.i(
            Logger.LogTag.AIR_APPLICATION,
            "operationsWake: isRunning=${result.isRunning} hasAuthorization=${result.hasAuthorization}"
        )
        if (result.isRunning) awaitStepLeft(operationId)
    }

    // Resolves once the operation no longer runs toward its wake's step, or the SDK has gone with the bridge
    private suspend fun awaitStepLeft(operationId: String) =
        suspendCancellableCoroutine { continuation ->
            val observer = object : WalletCore.EventObserver {
                override fun onWalletEvent(walletEvent: WalletEvent) {
                    val isOver = when (walletEvent) {
                        WalletEvent.OperationsUpdated -> !isTakingStep(operationId)
                        WalletEvent.BridgeDestroyed -> true
                        else -> false
                    }
                    if (!isOver || !continuation.isActive) return
                    WalletCore.unregisterObserver(this)
                    continuation.resume(Unit)
                }
            }
            continuation.invokeOnCancellation { WalletCore.unregisterObserver(observer) }
            if (isTakingStep(operationId)) {
                WalletCore.registerObserver(observer)
            } else {
                continuation.resume(Unit)
            }
        }

    // An operation the store has not read yet comes with the SDK's next update
    private fun isTakingStep(operationId: String): Boolean {
        val operation = OperationsStore.operation(operationId) ?: return true
        return operation.needsWakeAction && operation.state != OPERATION_NEEDS_AUTHORIZATION
    }

    companion object {
        private const val IS_DEPRIORITIZED_KEY = "isDeprioritized"
        private const val DEADLINE_AT_KEY = "deadlineAt"
        private const val PROGRESS_NOTIFICATION_ID = 2_403

        // As long as the backend waits after the SDK reports `awake`, before it asks the user to open the app
        private const val WAKE_PERIOD_MS = 25_000L

        /** When the wake of a push received at [receivedAt] ends, in epoch milliseconds */
        internal fun windowEnd(receivedAt: Long): Long = receivedAt + WAKE_PERIOD_MS

        /**
         * When the wake of the work's push ends, as its receipt set it. Work enqueued before the receipt was kept, by an
         * earlier version, gets a window from its start.
         */
        internal fun windowEnd(input: Data, startedAt: Long): Long =
            input.getLong(DEADLINE_AT_KEY, 0L).takeIf { it > 0 } ?: windowEnd(startedAt)

        internal fun inputData(
            operationId: String,
            isDeprioritized: Boolean,
            deadlineAt: Long
        ): Data = workDataOf(
            PUSH_OPERATION_ID_KEY to operationId,
            IS_DEPRIORITIZED_KEY to isDeprioritized,
            DEADLINE_AT_KEY to deadlineAt
        )

        /**
         * Wakes the operation when the SDK runs; without it nothing could take the step, and the backend asks the user
         * to open the app at its deadline. [isDeprioritized] reports that the push came with less priority than it was
         * sent with, and [deadlineAt] is when its wake ends, from the push's receipt. Called on the main thread, which
         * the bridge belongs to.
         */
        internal fun enqueue(
            context: Context,
            operationId: String,
            isDeprioritized: Boolean,
            deadlineAt: Long
        ) {
            if (!isSdkRunning()) return
            val request = OneTimeWorkRequestBuilder<OperationWakeWorker>()
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setInputData(inputData(operationId, isDeprioritized, deadlineAt))
                .build()
            WorkManager.getInstance(context)
                .enqueueUniqueWork("operationWake:$operationId", ExistingWorkPolicy.KEEP, request)
        }

        // A process FCM started runs no SDK, and has not opened the storage `WalletCore` reads as it loads
        private fun isSdkRunning() = WGlobalStorage.isInitialized && WalletCore.isBridgeReady
    }
}
