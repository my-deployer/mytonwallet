package io.mywallet.app_air.uifutures.viewControllers.futures.onboarding

import android.graphics.Rect
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.widget.Button
import android.widget.SeekBar
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat.AccessibilityActionCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat.RangeInfoCompat
import androidx.customview.widget.ExploreByTouchHelper
import kotlin.math.roundToInt

/** A page's controls drawn on its picture, as buttons and a slider for accessibility services. */
internal class FuturesStoryAccessibility(private val host: FuturesStorySceneView) :
    ExploreByTouchHelper(host) {
    private val bounds = Rect()

    init {
        ViewCompat.setAccessibilityDelegate(host, this)
    }

    override fun getVirtualViewAt(x: Float, y: Float): Int =
        host.accessibleControlAt(x, y) ?: INVALID_ID

    override fun getVisibleVirtualViews(virtualViewIds: MutableList<Int>) {
        host.accessibleControls().forEach { virtualViewIds.add(it.id) }
    }

    override fun onPopulateNodeForVirtualView(id: Int, node: AccessibilityNodeInfoCompat) {
        val control = host.accessibleControls().firstOrNull { it.id == id }
        if (control == null) {
            // Gone since the service asked: an empty node, as the helper requires bounds
            node.contentDescription = ""
            node.setBoundsInParent(EMPTY_BOUNDS)
            return
        }
        host.findViewBounds(control.bounds, bounds)
        node.setBoundsInParent(bounds)
        node.contentDescription = control.text
        val range = control.range
        if (range == null) {
            node.className = Button::class.java.name
            node.addAction(AccessibilityNodeInfoCompat.ACTION_CLICK)
            return
        }
        node.className = SeekBar::class.java.name
        @Suppress("DEPRECATION")
        node.rangeInfo = RangeInfoCompat.obtain(
            RangeInfoCompat.RANGE_TYPE_INT,
            range.min.toFloat(),
            range.max.toFloat(),
            range.value.toFloat()
        )
        node.stateDescription = range.text
        if (range.value < range.max) node.addAction(AccessibilityActionCompat.ACTION_SCROLL_FORWARD)
        if (range.value >
            range.min
        ) {
            node.addAction(AccessibilityActionCompat.ACTION_SCROLL_BACKWARD)
        }
        node.addAction(AccessibilityActionCompat.ACTION_SET_PROGRESS)
    }

    override fun onPerformActionForVirtualView(id: Int, action: Int, arguments: Bundle?): Boolean {
        val storyAction = when (action) {
            AccessibilityNodeInfoCompat.ACTION_CLICK -> StoryAccessibleAction.CLICK
            AccessibilityNodeInfoCompat.ACTION_SCROLL_FORWARD -> StoryAccessibleAction.INCREASE
            AccessibilityNodeInfoCompat.ACTION_SCROLL_BACKWARD -> StoryAccessibleAction.DECREASE
            AccessibilityActionCompat.ACTION_SET_PROGRESS.id -> StoryAccessibleAction.SET
            else -> return false
        }
        val value = arguments
            ?.getFloat(AccessibilityNodeInfoCompat.ACTION_ARGUMENT_PROGRESS_VALUE)
            ?.roundToInt() ?: 0
        if (!host.performAccessibleAction(id, storyAction, value)) return false
        invalidateVirtualView(id)
        if (storyAction == StoryAccessibleAction.CLICK) {
            sendEventForVirtualView(id, AccessibilityEvent.TYPE_VIEW_CLICKED)
        }
        return true
    }

    private companion object {
        val EMPTY_BOUNDS = Rect(0, 0, 1, 1)
    }
}
