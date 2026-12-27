package io.mywallet.app_air.uifutures.viewControllers.operations

import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.doOnLayout
import io.mywallet.app_air.uicomponents.base.WWindow
import io.mywallet.app_air.uicomponents.commonViews.successToast.SuccessToastOverlay
import io.mywallet.app_air.uicomponents.commonViews.toast.ToastShine
import io.mywallet.app_air.uicomponents.extensions.dp
import io.mywallet.app_air.uicomponents.helpers.CubicBezierInterpolator
import io.mywallet.app_air.uicomponents.helpers.HapticType
import io.mywallet.app_air.uicomponents.helpers.Haptics
import io.mywallet.app_air.uicomponents.helpers.PopupHelpers
import io.mywallet.app_air.walletcore.WalletCore
import io.mywallet.app_air.walletcore.WalletEvent
import io.mywallet.app_air.walletcore.moshi.MApiOperation
import io.mywallet.app_air.walletcore.moshi.OPERATION_NEEDS_AUTHORIZATION
import io.mywallet.app_air.walletcore.stores.AccountStore
import io.mywallet.app_air.walletcore.stores.ConfigStore
import io.mywallet.app_air.walletcore.stores.OperationsStore
import kotlin.math.abs
import kotlin.math.min
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/** How an operation or an action ended, or that an operation waits for the user, which the toast shows for a moment */
interface OperationToastSubject {
    /**
     * Null once there is nothing to show, which hides the toast; a completed or failed one shows, and an operation that
     * waits for the user to confirm its next step shows while it waits
     */
    val data: OperationDisplayData?

    /** Once it went through, the toast shows the token it was about, as the toast after the confirmation does */
    val showsToken: Boolean
        get() = false

    /** The operation whose card and banner wait while the toast tells of it, from [OperationToastController.show] */
    val heldOperationId: String?
        get() = null

    /** Opens what a tap on the operation's row in Activity opens, its status or receipt */
    fun open(window: WWindow)
}

/**
 * Tells how a long operation ended, or that it waits for the user to confirm its next step, in a toast at the bottom of
 * the window, where the app's toasts rest, above every screen and sheet. Its progress shows only in the banners and
 * Activity. The toast hides by itself, a swipe down puts it away sooner, and a tap opens the operation, or the
 * confirmation it waits for. It takes the place of the toast after a confirmed action once that has landed, as on iOS.
 * While it shows, the banner of a completed operation waits for it; the banner of one that failed, may have gone
 * through or waits for the user stays, as does that of a close filled in part, and acting on that banner puts the toast
 * away.
 */
object OperationToastController : WalletCore.EventObserver {
    private var subject: OperationToastSubject? = null

    // The account shown when the result came, which the toast stays with
    private var accountId: String? = null
    private var view: OperationToastView? = null
    private var isDragging = false

    // A result that waits for the toast after a confirmed action to land, with the account shown when it came
    private var waiting: Pair<OperationToastSubject, String?>? = null
    private val handler = Handler(Looper.getMainLooper())
    private val hideByItself = Runnable { if (!isDragging) hide(animated = true) }

    // The toast keeps to the screen under it as screens open and close, as the toast after a confirmed action does
    private val followScreen = object : Runnable {
        override fun run() {
            followScreen()
            handler.postDelayed(this, FOLLOW_INTERVAL_MS)
        }
    }
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    /**
     * Shows how [subject] ended, or that it waits for the user, in place of a toast showing already. The operation it
     * holds waits from now until the toast goes, or until it turns out the toast won't show.
     */
    fun show(subject: OperationToastSubject) {
        // Every subject comes through here, an addon's receipt included, so none shows over the lock screen or away
        if (subject.data?.isShown != true || !OperationResultToasts.isAppShown) return
        subject.heldOperationId?.let(OperationsPresentation::holdBanner)
        if (SuccessToastOverlay.isShowing) {
            val isWaiting = waiting != null
            waiting?.first?.let(::release)
            waiting = subject to AccountStore.activeAccountId
            if (!isWaiting) SuccessToastOverlay.replaceWhenSettled(::showWaiting)
            return
        }
        present(subject)
    }

    private fun showWaiting() {
        val (subject, accountId) = waiting ?: return
        waiting = null
        // The app may have locked or gone while the toast before it played
        if (accountId == AccountStore.activeAccountId && OperationResultToasts.isAppShown) {
            present(subject)
        } else {
            release(subject)
        }
    }

    private fun present(subject: OperationToastSubject) {
        // Observes while a toast shows; `WalletCore.destroyBridge` drops every observer, so it registers anew each time
        WalletCore.unregisterObserver(this)
        WalletCore.registerObserver(this)
        // A toast already showing takes the new result in place, and lets its own operation show again
        this.subject?.takeIf { it !== subject }?.let(::release)
        this.subject = subject
        accountId = AccountStore.activeAccountId
        val data = subject.data?.takeIf { it.isShown } ?: return hide(animated = true)
        val shown = view?.takeIf { it.parent != null }
        val toast = shown ?: attach() ?: return hide(animated = false)
        // A toast already showing takes the new result in place
        toast.configure(data, animated = shown != null, showsToken = subject.showsToken)
        // One that waits for the user, or may have gone through, taps lightly, as on iOS
        val haptic = when (data.shownPhase) {
            OperationDisplayData.Phase.FAILED -> HapticType.ERROR
            OperationDisplayData.Phase.NEEDS_ACTION -> HapticType.LIGHT_TAP
            else -> HapticType.SUCCESS
        }
        Haptics.play(toast, haptic)
        scheduleHide()
        handler.removeCallbacks(followScreen)
        handler.postDelayed(followScreen, FOLLOW_INTERVAL_MS)
    }

    /** The toast of [operationId] goes once the user acts on its banner, which tells the same */
    fun dismiss(operationId: String) {
        waiting?.first?.takeIf { it.data?.id == operationId }?.let {
            release(it)
            waiting = null
        }
        if (subject?.data?.id == operationId) hide(animated = true)
    }

    /** A swipe sends the toast down off the screen; otherwise it shrinks away where it is, as it came */
    fun hide(animated: Boolean, isSwipe: Boolean = false) {
        WalletCore.unregisterObserver(this)
        handler.removeCallbacks(hideByItself)
        handler.removeCallbacks(followScreen)
        // The operation shows again as the toast goes
        subject?.let(::release)
        subject = null
        accountId = null
        val toast = view ?: return
        view = null
        if (!animated || !isOperationMotionAllowed) {
            (toast.parent as? ViewGroup)?.removeView(toast)
            return
        }
        val scale = if (isSwipe) 0.9f else 0.8f
        val bottomMargin = (toast.layoutParams as? ViewGroup.MarginLayoutParams)?.bottomMargin ?: 0
        toast.animate()
            .translationY(if (isSwipe) (toast.height + bottomMargin).toFloat() else 12f.dp)
            .scaleX(scale)
            .scaleY(scale)
            .alpha(0f)
            .setInterpolator(SpringInterpolator(0.7))
            .setDuration(MOVE_MS)
            .withEndAction { (toast.parent as? ViewGroup)?.removeView(toast) }
            .start()
    }

    private fun release(subject: OperationToastSubject) {
        subject.heldOperationId?.let(OperationsPresentation::releaseBanner)
    }

    // Glides to where the app's toasts rest on the screen that shows now, above its bar or buttons, when that has moved
    private fun followScreen() {
        val toast = view ?: return
        val window = toast.context as? WWindow ?: return
        val params = toast.layoutParams as? FrameLayout.LayoutParams ?: return
        if (isDragging) return
        val shift = SuccessToastOverlay.bottomInset(window) - params.bottomMargin
        if (abs(shift) < FOLLOW_TOLERANCE_PX) return
        params.bottomMargin += shift
        toast.layoutParams = params
        toast.translationY += shift
        toast.animate().translationY(0f).setInterpolator(CubicBezierInterpolator.EASE_OUT)
            .setDuration(MOVE_MS).start()
    }

    // A toast goes once its feature turns off, which leaves it no data, once its operation stops waiting for the user, or
    // once another account shows
    private fun render() {
        if (subject?.data?.isShown != true || AccountStore.activeAccountId != accountId) {
            hide(animated = true)
        }
    }

    // A failure, or a step that waits for the user, stays a little longer, as the toast of a failed order does
    private fun scheduleHide() {
        handler.removeCallbacks(hideByItself)
        if (isDragging) return
        val isSuccess = subject?.data?.shownPhase == OperationDisplayData.Phase.COMPLETED
        val duration = if (isSuccess) SUCCESS_DURATION_MS else FAILURE_DURATION_MS
        handler.postDelayed(hideByItself, duration)
    }

    private fun attach(): OperationToastView? {
        val host = PopupHelpers.popupHost ?: return null
        val window = host.context as? WWindow ?: return null
        val toast = OperationToastView(
            host.context,
            onTap = ::openSubject,
            onSwipeAway = { hide(animated = true, isSwipe = true) },
            onDragChanged = { isDragging ->
                this.isDragging = isDragging
                if (!isDragging) scheduleHide()
            },
            currentData = { subject?.data?.takeIf { it.isShown } }
        )
        // As iOS's overlay toast: 12 dp inside the safe area at the sides, as wide as on a large phone, and where the
        // toast after a confirmed action rests
        val insets = ViewCompat.getRootWindowInsets(host)?.getInsets(
            WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        )
        val width = host.width.takeIf { it > 0 } ?: host.resources.displayMetrics.widthPixels
        val safeWidth = width - (insets?.left ?: 0) - (insets?.right ?: 0)
        toast.maxWidth = min(MAXIMUM_WIDTH.dp, safeWidth - 2 * SIDE_INSET.dp)
        host.addView(
            toast,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
            ).apply {
                bottomMargin = SuccessToastOverlay.bottomInset(window)
                leftMargin = insets?.left ?: 0
                rightMargin = insets?.right ?: 0
            }
        )
        view = toast
        // A toast whose window goes takes its result away with it. The view stays with the window, which is taking
        // its children down.
        toast.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(v: View) = Unit

            override fun onViewDetachedFromWindow(v: View) {
                v.removeOnAttachStateChangeListener(this)
                if (view !== v) return
                view = null
                isDragging = false
                hide(animated = false)
            }
        })
        // It grows from 80% as it fades in, rising from the bottom, as on iOS
        if (isOperationMotionAllowed) {
            toast.alpha = 0f
            toast.translationY = 12f.dp
            toast.scaleX = 0.8f
            toast.scaleY = 0.8f
            toast.animate().alpha(1f).translationY(0f).scaleX(1f).scaleY(1f)
                .setInterpolator(SpringInterpolator(0.7)).setDuration(MOVE_MS).start()
        }
        // A tap opens the operation: a light sweeps across it once it is laid out, as it comes
        toast.doOnLayout {
            ToastShine.play(it, OperationToastView.CORNER_RADIUS.dp.toFloat(), SHINE_DELAY_MS)
        }
        return toast
    }

    private fun openSubject() {
        val subject = subject ?: return
        val window = (view?.context as? WWindow) ?: return
        hide(animated = true)
        if (OperationResultToasts.isAppShown) subject.open(window)
    }

    override fun onWalletEvent(walletEvent: WalletEvent) {
        when (walletEvent) {
            // The toast belongs to the moment; leaving or locking the app puts it away
            WalletEvent.AppBackground, WalletEvent.AppLocked -> hide(animated = false)

            is WalletEvent.AccountChanged,
            WalletEvent.AddonsChanged,
            WalletEvent.FuturesAvailabilityChanged -> if (subject != null) render()

            else -> {}
        }
    }

    // How it ended, or a stored operation that waits for the user to confirm its next step, while it waits, as on iOS.
    // Another subject that waits for the user, such as a receipt asking for a look, shows none.
    private val OperationDisplayData.isShown: Boolean
        get() = when (phase) {
            OperationDisplayData.Phase.COMPLETED, OperationDisplayData.Phase.FAILED -> true

            OperationDisplayData.Phase.NEEDS_ACTION ->
                OperationsStore.operation(id)?.state == OPERATION_NEEDS_AUTHORIZATION

            OperationDisplayData.Phase.IN_PROGRESS -> false
        }

    private const val SUCCESS_DURATION_MS = 3_000L
    private const val FAILURE_DURATION_MS = 4_000L
    private const val MAXIMUM_WIDTH = 480
    private const val SIDE_INSET = 12
    private const val MOVE_MS = 350L
    private const val SHINE_DELAY_MS = 300L
    private const val FOLLOW_INTERVAL_MS = 100L
    private const val FOLLOW_TOLERANCE_PX = 1
}

/** An action that is done once sent, such as a deposit, shown completed at once while [isShown] */
class CompletedToastSubject(
    private val completed: OperationDisplayData,
    private val isShown: () -> Boolean,
    private val onOpen: (WWindow) -> Unit
) : OperationToastSubject {
    override val data: OperationDisplayData?
        get() = completed.takeIf { isShown() }

    override fun open(window: WWindow) = onOpen(window)
}
