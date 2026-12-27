package io.mywallet.app_air.uicomponents.commonViews.toast

import androidx.annotation.DrawableRes
import java.util.concurrent.atomic.AtomicInteger
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.onCompletion
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

object ToastManager {

    data class Toast(
        @param:DrawableRes
        val iconResId: Int? = null,
        val text: CharSequence,
        val actionTitle: CharSequence? = null,
        val duration: Duration = DURATION_DEFAULT,
        val onAction: (() -> Unit)? = null
    ) {

        companion object {
            val DURATION_DEFAULT: Duration = 5.seconds
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val toastsChannel = Channel<Toast>(Channel.RENDEZVOUS)

    // The hosts showing toasts, which only the main Home has
    private val hostCount = AtomicInteger()
    val toastsFlow: Flow<Toast> = toastsChannel.receiveAsFlow()
        .onStart { hostCount.incrementAndGet() }
        .onCompletion { hostCount.decrementAndGet() }

    fun show(toast: Toast, onUndelivered: (() -> Unit)? = null) {
        // A toast with somewhere else to go goes there at once when no host shows it
        if (onUndelivered != null && hostCount.get() == 0) {
            scope.launch { onUndelivered() }
            return
        }
        scope.launch {
            val delivered = withTimeoutOrNull(if (onUndelivered == null) 5.seconds else 2.seconds) {
                toastsChannel.send(toast)
                true
            } == true
            if (!delivered) onUndelivered?.invoke()
        }
    }
}
