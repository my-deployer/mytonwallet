package io.mywallet.app_air.walletcore.pushNotifications

import com.google.firebase.messaging.RemoteMessage

internal const val PUSH_TYPE_KEY = "type"
internal const val PUSH_OPERATION_ID_KEY = "operationId"
internal const val OPERATION_ACTION_PUSH_TYPE = "operationAction"
private const val OPERATION_WAKE_PUSH_TYPE = "operationWake"
private const val PUSH_TITLE_KEY = "title"

/** A data message the backend sends when a step the app takes of an operation it started stalls */
internal sealed class OperationPush {
    abstract val operationId: String

    /** Silent: the step is ready, and the app may take it by itself */
    data class Wake(override val operationId: String) : OperationPush()

    /** Asks the user to open the app and finish the operation, named by [title] */
    data class Action(override val operationId: String, val title: String?) : OperationPush()

    companion object {
        /** Null for every other message, which keeps the handling FCM gives it */
        fun parse(data: Map<String, String>): OperationPush? {
            val operationId = data[PUSH_OPERATION_ID_KEY]?.takeIf { it.isNotEmpty() } ?: return null
            return when (data[PUSH_TYPE_KEY]) {
                OPERATION_WAKE_PUSH_TYPE -> Wake(operationId)

                OPERATION_ACTION_PUSH_TYPE -> Action(
                    operationId,
                    data[PUSH_TITLE_KEY]?.takeIf { it.isNotBlank() }
                )

                else -> null
            }
        }

        /**
         * Whether FCM delivered a message sent with high priority as a normal one, which leaves the app too little
         * time to run. `RemoteMessage` numbers high priority below normal.
         */
        fun isDeprioritized(priority: Int, originalPriority: Int): Boolean =
            originalPriority == RemoteMessage.PRIORITY_HIGH &&
                priority == RemoteMessage.PRIORITY_NORMAL
    }
}
