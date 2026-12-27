package io.mywallet.app_air.walletcore.pushNotifications

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking

/**
 * Handles the data messages about operations itself. Every other message is handled as FCM does without this service:
 * FCM shows a notification message by itself while the app is in the background, and one that arrives while the app
 * is in the foreground goes unshown.
 */
class PushMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        // The wake's window runs from here, however late the system starts its work
        val wakeDeadlineAt = OperationWakeWorker.windowEnd(receivedAt = System.currentTimeMillis())
        val push = OperationPush.parse(message.data) ?: return
        val isDeprioritized =
            OperationPush.isDeprioritized(message.priority, message.originalPriority)
        // The operations and the bridge belong to the main thread, and FCM keeps the app running until this returns
        runBlocking(Dispatchers.Main.immediate) {
            when (push) {
                is OperationPush.Wake ->
                    OperationWakeWorker.enqueue(
                        applicationContext,
                        push.operationId,
                        isDeprioritized,
                        wakeDeadlineAt
                    )

                is OperationPush.Action -> OperationNotifications.postAction(
                    applicationContext,
                    push
                )
            }
        }
    }

    // The token is read from FCM again once the app's storage is ready
    override fun onNewToken(token: String) {
        AirPushNotifications.onNewToken()
    }
}
