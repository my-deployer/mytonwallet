package io.mywallet.app_air.uicomponents.search

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.view.ViewParent
import android.widget.EditText
import androidx.lifecycle.Lifecycle
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.base.WViewController
import io.mywallet.app_air.uicomponents.widgets.fadeOut
import io.mywallet.app_air.uicomponents.widgets.hideKeyboard

/** A screen with a search field whose search stays under what it opens */
interface SearchResumeHost {
    val searchResume: SearchResume
}

/**
 * Keeps the open search of [screen] under the result it opened for ten seconds, its resume time. The [field] loses the
 * focus there, which closes a search otherwise. Coming back in time gives the focus back, and coming back later finds
 * the search closed. Used on the main thread.
 */
class SearchResume(
    private val screen: WViewController,
    private val field: () -> EditText,
    private val isSearchOpen: () -> Boolean,
    /** Closes the search and clears its query, at once as nobody sees it */
    private val closeSearch: () -> Unit,
    /** Whether the screen itself shows something over the search */
    private val isCoveredInside: () -> Boolean = { false }
) {
    private val handler = Handler(Looper.getMainLooper())
    private val expiration = Runnable { if (isCovered) expire() else reset() }

    /** When a result was opened over the search, on a clock that also runs while the device sleeps */
    private var openedAt: Long? = null
    private var isHidden = false

    /** Whether something the search opened is over it, so the loss of the focus does not close it */
    val isCovered: Boolean
        get() = isHidden || isCoveredInside() || isUnderAnotherStack || isAppInBackground

    fun onResultOpened() {
        if (openedAt != null || !isSearchOpen()) return
        openedAt = SystemClock.elapsedRealtime()
        handler.postDelayed(expiration, RESUME_TIME_MS)
    }

    /** Call before the field loses the focus because another screen takes the place of this one */
    fun onHidden() {
        isHidden = true
        onResultOpened()
    }

    /** Call as soon as the screen comes back, and again once nothing is over it */
    fun onShown() {
        isHidden = false
        val openedAt = openedAt ?: return
        if (isCoveredInside() || isUnderAnotherStack) return
        if (SystemClock.elapsedRealtime() - openedAt >= RESUME_TIME_MS) {
            expire()
            return
        }

        reset()
        // The view is back in the window by then, where the field can take the focus
        screen.view.post {
            if (isSearchOpen() && !isCovered) field().requestFocus()
        }
    }

    /** Closes the search with its query. A field that kept the focus while it is cleared would open an empty one. */
    fun close() {
        reset()
        field().takeIf { it.hasFocus() }?.hideKeyboard()
        closeSearch()
    }

    /** Call once the search closes */
    fun reset() {
        openedAt = null
        handler.removeCallbacks(expiration)
    }

    /**
     * Fades the closed search's [overlay] out and then calls [remove], at once for a covered one, as an animation of a
     * hidden view waits for it to show again
     */
    fun hideOverlay(overlay: View, duration: Long, remove: () -> Unit) {
        if (isCovered) remove() else overlay.fadeOut(duration, onCompletion = remove)
    }

    private fun expire() {
        if (isSearchOpen()) close() else reset()
    }

    // A sheet leaves the screens under it in their places
    private val isUnderAnotherStack: Boolean
        get() {
            val top = screen.window?.navigationControllers?.lastOrNull() ?: return false
            return screen.view.parent != null && !isInside(screen.view, top)
        }

    private val isAppInBackground: Boolean
        get() = screen.window?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.STARTED) == false

    private fun isInside(view: View, stack: WNavigationController): Boolean {
        var parent: ViewParent? = view.parent
        while (parent != null) {
            if (parent === stack) return true
            parent = parent.parent
        }
        return false
    }

    private companion object {
        const val RESUME_TIME_MS = 10_000L
    }
}
