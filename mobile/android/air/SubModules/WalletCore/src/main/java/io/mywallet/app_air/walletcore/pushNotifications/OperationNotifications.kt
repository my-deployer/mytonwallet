package io.mywallet.app_air.walletcore.pushNotifications

import android.Manifest
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.R as MessagingR
import io.mywallet.app_air.walletbasecontext.WBaseStorage
import io.mywallet.app_air.walletbasecontext.localization.LocaleController
import io.mywallet.app_air.walletbasecontext.utils.ApplicationContextHolder
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_AUTHORIZATION
import io.mywallet.app_air.walletcore.stores.OperationsStore

/** The notifications the app posts itself about operations */
object OperationNotifications {
    // Where FCM posts the backend's pushes, which name no channel
    private const val PUSH_CHANNEL_ID = "fcm_fallback_notification_channel"
    private const val PROGRESS_CHANNEL_ID = "operations"

    // Tagged with the operation id
    private const val ACTION_NOTIFICATION_ID = 2_402

    /**
     * Asks the user to open the app and finish an operation, unless the app knows it no longer needs that. A process
     * that cannot tell, such as one FCM has just started, posts it: a missing call to finish is worse than an extra one.
     * Called on the main thread, which the operations belong to.
     */
    internal fun postAction(context: Context, push: OperationPush.Action) {
        if (OperationsStore.operation(push.operationId)?.needsWakeAction == false) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        // A process FCM started has not read the app's language yet
        if (!WBaseStorage.isInitialized) {
            WBaseStorage.init(context)
            LocaleController.init(context, WBaseStorage.getActiveLanguage())
        }
        val notification = NotificationCompat.Builder(context, pushChannel(context))
            .setSmallIcon(smallIcon(context))
            .setContentTitle(LocaleController.getString("push_operation_title"))
            .setContentText(
                push.title?.let {
                    LocaleController.getStringWithKeyValues(
                        "push_operation_needs_confirmation",
                        listOf("%title%" to it)
                    )
                }
            )
            .setAutoCancel(true)
            .setContentIntent(openOperationIntent(context, push.operationId))
            .build()
        NotificationManagerCompat.from(context)
            .notify(push.operationId, ACTION_NOTIFICATION_ID, notification)
    }

    /** Removes the notification that asks to finish each operation it no longer applies to, as the store replaces them */
    fun cancelResolvedActions(
        previous: Map<String, MApiOperation>,
        operations: List<MApiOperation>
    ) {
        val current = operations.associateBy { it.id }
        val resolvedIds = (previous.keys + current.keys).filter {
            isActionResolved(previous[it], current[it])
        }
        if (resolvedIds.isEmpty()) return
        val manager = NotificationManagerCompat.from(ApplicationContextHolder.applicationContext)
        resolvedIds.forEach { manager.cancel(it, ACTION_NOTIFICATION_ID) }
    }

    /** Removes the notifications that ask to finish the operations, as when their wallets are removed or reset */
    fun cancelActions(operationIds: Collection<String>) {
        if (operationIds.isEmpty()) return
        val manager = NotificationManagerCompat.from(ApplicationContextHolder.applicationContext)
        operationIds.forEach { manager.cancel(it, ACTION_NOTIFICATION_ID) }
    }

    /** The channel of the notifications that show an operation in progress */
    fun progressChannel(context: Context): String {
        NotificationManagerCompat.from(context).createNotificationChannel(
            NotificationChannelCompat.Builder(
                PROGRESS_CHANNEL_ID,
                NotificationManagerCompat.IMPORTANCE_LOW
            )
                .setName(LocaleController.getString("In Progress"))
                .setShowBadge(false)
                .build()
        )
        return PROGRESS_CHANNEL_ID
    }

    /** The app's own notification icon, as push notifications use it */
    fun smallIcon(context: Context): Int = try {
        context.packageManager.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
            .metaData?.getInt("com.google.firebase.messaging.default_notification_icon")
            ?.takeIf { it != 0 }
    } catch (_: Exception) {
        null
    } ?: context.applicationInfo.icon

    // Created as FCM creates it, for a push that comes before any of FCM's own
    private fun pushChannel(context: Context): String {
        NotificationManagerCompat.from(context).createNotificationChannel(
            NotificationChannelCompat.Builder(
                PUSH_CHANNEL_ID,
                NotificationManagerCompat.IMPORTANCE_DEFAULT
            )
                .setName(
                    context.getString(MessagingR.string.fcm_fallback_notification_channel_label)
                )
                .build()
        )
        return PUSH_CHANNEL_ID
    }

    // Opens the operation as a tap on any push opens what it names, through the launch activity's extras
    private fun openOperationIntent(context: Context, operationId: String): PendingIntent? {
        val intent = context.packageManager.getLaunchIntentForPackage(context.packageName)
            ?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
            ?.putExtra(PUSH_TYPE_KEY, OPERATION_ACTION_PUSH_TYPE)
            ?.putExtra(PUSH_OPERATION_ID_KEY, operationId)
            ?: return null
        return PendingIntent.getActivity(
            context,
            operationId.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    // The user took it on by leaving `needsAuthorization`, or the app learned it ended or no longer needs the user
    private fun isActionResolved(previous: MApiOperation?, operation: MApiOperation?): Boolean =
        when {
            operation == null -> previous?.needsWakeAction == true

            operation.wake == null -> false

            previous?.state == OPERATION_NEEDS_AUTHORIZATION &&
                operation.state != OPERATION_NEEDS_AUTHORIZATION -> true

            else -> !operation.needsWakeAction && previous?.needsWakeAction != false
        }
}
