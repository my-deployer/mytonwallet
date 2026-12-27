package io.mywallet.uihome.tabs

import android.content.Context
import android.graphics.Canvas
import android.graphics.Rect
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewTreeObserver
import android.widget.FrameLayout
import androidx.recyclerview.widget.RecyclerView
import androidx.viewpager2.widget.ViewPager2
import io.mywallet.app_air.uicomponents.base.WNavigationController
import io.mywallet.app_air.uicomponents.commonViews.InfoBannerStackView
import io.mywallet.app_air.uicomponents.extensions.cancelSpringScroll
import io.mywallet.app_air.uicomponents.extensions.exactly
import io.mywallet.app_air.uicomponents.helpers.ScrollLockHost
import io.mywallet.uihome.home.views.header.seasonal.GarlandTouch
import kotlin.math.abs

internal class TabPageView(context: Context, private val tabPager: ViewPager2) :
    FrameLayout(context),
    ScrollLockHost {
    init {
        layoutParams = RecyclerView.LayoutParams(MATCH_PARENT, MATCH_PARENT)
        // The Agent list's bar stays on the toolbar past its page's edge while paging
        clipChildren = false
    }

    /** Whether the page draws past its edges, so it keeps drawing while it lies beside the pager */
    var shouldDrawOffScreen = false

    // A page draws only while some of it is on screen: the pages beside the shown one stay laid out, and drawing them
    // would make every frame prepare their pictures for the GPU, crowding the shown ones out of its cache
    private var isOnScreen = true
    private val updateOnScreenBeforeDraw = ViewTreeObserver.OnPreDrawListener {
        updateOnScreen()
        true
    }

    private fun updateOnScreen() {
        val pages = parent as? View
        val pageLeft = left + translationX
        val isNowOnScreen = shouldDrawOffScreen || pages == null ||
            (pageLeft < pages.width && pageLeft + width > 0)
        if (isOnScreen != isNowOnScreen) {
            isOnScreen = isNowOnScreen
            invalidate()
            updateLayoutHold()
        }
    }

    /**
     * Whether the page lays out nothing while it lies beside the pager: an update of a hidden tab then waits for the
     * hold to end, so it takes no frame from the motion on the shown page
     */
    var shouldHoldLayoutOffScreen = false
        set(value) {
            if (field == value) return
            field = value
            updateLayoutHold()
        }
    private var isLayoutHeld = false

    /** Whether the page has a layout to do once its hold ends */
    var hasHeldLayout = false
        private set

    private fun updateLayoutHold() {
        val isNowHeld = shouldHoldLayoutOffScreen && !isOnScreen
        if (isLayoutHeld == isNowHeld) return
        isLayoutHeld = isNowHeld
        if (!isNowHeld && hasHeldLayout) {
            hasHeldLayout = false
            requestLayout()
        }
    }

    private var isWaitingToLayOutAlone = false

    // A held request leaves the views that asked marked, so the page lays them out once the hold ends.
    //
    // A page fills the pager whatever it holds, so its content lays out without the pager. A layout of the pager detaches
    // and attaches every page, and each attach tells every view of every tab again whether it shows.
    override fun requestLayout() {
        if (isLayoutHeld) {
            hasHeldLayout = true
            return
        }
        val pagerHost = if (isLaidOut) tabPager.parent as? View else null
        if (pagerHost == null || (parent as? RecyclerView)?.isComputingLayout != false) {
            super.requestLayout()
            return
        }
        isWaitingToLayOutAlone = true
        forceLayout()
        pagerHost.requestLayout()
    }

    /** Called by the parent of the pager after its own layout: lays out what the content of the page asked for */
    fun layOutIfWaiting() {
        if (!isWaitingToLayOutAlone) return
        isWaitingToLayOutAlone = false
        // The pager lays the page out itself when it has a layout to do
        if (!isLayoutRequested) return
        measure(width.exactly, height.exactly)
        layout(left, top, right, bottom)
    }

    // A direct tab transition moves its pages in a later pre-draw listener of the same frame
    override fun setTranslationX(translationX: Float) {
        super.setTranslationX(translationX)
        updateOnScreen()
    }

    private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
    private val hitRect = Rect()
    private var initialRawX = 0f
    private var initialRawY = 0f
    private var lastRawX = 0f
    private var trackingGesture = false
    private var horizontalGesture = false
    private var verticalGesture = false
    private var allowParentPager = false
    private var nestedOwnsHorizontalGesture = false
    private var releaseScrollLock: (() -> Unit)? = null

    // The down time of the current touch, by which the garland of a card claims it
    private var downTime = 0L

    /** Whether a finger is on the page */
    val isTouched: Boolean
        get() = trackingGesture || releaseScrollLock != null

    override fun acquireScrollLock(): (() -> Unit)? {
        if (releaseScrollLock != null || tabPager.isFakeDragging ||
            tabPager.scrollState != ViewPager2.SCROLL_STATE_IDLE
        ) {
            return null
        }
        val inputWasEnabled = tabPager.isUserInputEnabled
        tabPager.isUserInputEnabled = false
        allowParentPager = false
        super.requestDisallowInterceptTouchEvent(true)
        var released = false
        val release = {
            if (!released) {
                released = true
                releaseScrollLock = null
                tabPager.isUserInputEnabled = inputWasEnabled
            }
        }
        releaseScrollLock = release
        return release
    }

    fun bind(navigationController: WNavigationController) {
        if (childCount == 1 && getChildAt(0) === navigationController) return
        removeAllViews()
        (navigationController.parent as? ViewGroup)?.removeView(navigationController)
        addView(navigationController, LayoutParams(MATCH_PARENT, MATCH_PARENT))
    }

    fun unbind() {
        releaseScrollLock?.invoke()
        // Recycling mid-swipe would otherwise strand the fake drag, since only this view's
        // touch stream ends it, and every later beginFakeDrag() would fail.
        if (tabPager.isFakeDragging) tabPager.endFakeDrag()
        resetGestureTracking()
        removeAllViews()
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        downTime = event.downTime
        // A touch on the garland of a card pages no tabs, even when the card got no scroll lock
        if (releaseScrollLock != null || GarlandTouch.owns(downTime)) {
            super.requestDisallowInterceptTouchEvent(true)
            val handled = super.dispatchTouchEvent(event)
            if (event.actionMasked == MotionEvent.ACTION_UP ||
                event.actionMasked == MotionEvent.ACTION_CANCEL
            ) {
                resetGestureTracking()
            }
            return handled
        }
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                initialRawX = event.rawX
                initialRawY = event.rawY
                lastRawX = event.rawX
                trackingGesture = true
                horizontalGesture = false
                verticalGesture = false
                val canScrollLeft =
                    hasTouchedScrollableChild(
                        this,
                        initialRawX.toInt(),
                        initialRawY.toInt(),
                        -1
                    )
                val canScrollRight = hasTouchedScrollableChild(
                    this,
                    initialRawX.toInt(),
                    initialRawY.toInt(),
                    1
                )
                nestedOwnsHorizontalGesture = canScrollLeft && canScrollRight
                allowParentPager = !canScrollLeft && !canScrollRight
                super.requestDisallowInterceptTouchEvent(!allowParentPager)
            }

            MotionEvent.ACTION_MOVE -> {
                val dx = event.rawX - initialRawX
                val dy = event.rawY - initialRawY
                val stepDx = event.rawX - lastRawX
                lastRawX = event.rawX
                if (!horizontalGesture && !verticalGesture) {
                    if (abs(dx) > touchSlop && abs(dx) > abs(dy)) {
                        horizontalGesture = true
                    } else if (abs(dy) > touchSlop && abs(dy) > abs(dx)) {
                        verticalGesture = true
                        allowParentPager = false
                        super.requestDisallowInterceptTouchEvent(true)
                    }
                }
                if (horizontalGesture) {
                    if (tabPager.isFakeDragging) {
                        tabPager.fakeDragBy(stepDx)
                        return true
                    }
                    if (!nestedOwnsHorizontalGesture) {
                        val direction = if (dx < 0f) 1 else -1
                        val nestedCanScroll = hasTouchedScrollableChild(
                            this,
                            initialRawX.toInt(),
                            initialRawY.toInt(),
                            direction
                        )
                        val shouldFakeDrag =
                            !allowParentPager && !nestedCanScroll && tabPager.isUserInputEnabled
                        // A tapped tab's spring would call `setCurrentItem` mid-drag, so the finger takes over
                        if (shouldFakeDrag) tabPager.cancelSpringScroll()
                        if (shouldFakeDrag && tabPager.beginFakeDrag()) {
                            val cancelEvent = MotionEvent.obtain(event).apply {
                                action = MotionEvent.ACTION_CANCEL
                            }
                            super.dispatchTouchEvent(cancelEvent)
                            cancelEvent.recycle()
                            tabPager.fakeDragBy(stepDx)
                            return true
                        }
                        nestedOwnsHorizontalGesture = nestedCanScroll
                        allowParentPager = !nestedCanScroll
                        super.requestDisallowInterceptTouchEvent(!allowParentPager)
                    }
                }
            }
        }

        if (
            (
                event.actionMasked == MotionEvent.ACTION_UP ||
                    event.actionMasked == MotionEvent.ACTION_CANCEL
                ) &&
            tabPager.isFakeDragging
        ) {
            tabPager.endFakeDrag()
            resetGestureTracking()
            return true
        }
        val handled = super.dispatchTouchEvent(event)
        if (event.actionMasked == MotionEvent.ACTION_UP ||
            event.actionMasked == MotionEvent.ACTION_CANCEL
        ) {
            resetGestureTracking()
        }
        return handled
    }

    private fun resetGestureTracking() {
        trackingGesture = false
        horizontalGesture = false
        verticalGesture = false
        allowParentPager = false
        nestedOwnsHorizontalGesture = false
        super.requestDisallowInterceptTouchEvent(releaseScrollLock != null)
    }

    override fun requestDisallowInterceptTouchEvent(disallowIntercept: Boolean) {
        if (releaseScrollLock != null || GarlandTouch.owns(downTime)) {
            super.requestDisallowInterceptTouchEvent(true)
        } else if (trackingGesture) {
            super.requestDisallowInterceptTouchEvent(!allowParentPager)
        } else {
            super.requestDisallowInterceptTouchEvent(disallowIntercept)
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        viewTreeObserver.addOnPreDrawListener(updateOnScreenBeforeDraw)
    }

    override fun onDetachedFromWindow() {
        viewTreeObserver.removeOnPreDrawListener(updateOnScreenBeforeDraw)
        releaseScrollLock?.invoke()
        super.onDetachedFromWindow()
    }

    override fun dispatchDraw(canvas: Canvas) {
        if (isOnScreen) super.dispatchDraw(canvas)
    }

    private fun hasTouchedScrollableChild(
        candidate: View,
        rawX: Int,
        rawY: Int,
        direction: Int
    ): Boolean {
        if (!candidate.isShown ||
            !candidate.getGlobalVisibleRect(hitRect) ||
            !hitRect.contains(rawX, rawY)
        ) {
            return false
        }
        if (candidate is InfoBannerStackView && !candidate.containsBannerTouch(rawX, rawY)) {
            return false
        }
        if (candidate is ViewGroup) {
            for (index in candidate.childCount - 1 downTo 0) {
                if (
                    hasTouchedScrollableChild(
                        candidate.getChildAt(index),
                        rawX,
                        rawY,
                        direction
                    )
                ) {
                    return true
                }
            }
        }
        return candidate !== this && candidate.canScrollHorizontally(direction)
    }
}
