package io.mywallet.app_air.uicomponents.widgets.stories

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.RectF
import android.os.Build
import android.view.View
import android.view.animation.AnimationUtils
import io.mywallet.app_air.walletbasecontext.DEBUG_MODE

/** A story page's picture, drawn for a moment of the page's run under its progress bar and copy. */
abstract class StorySceneView(context: Context) : View(context) {
    /** The top of the free band between the close button and the copy, in this view. */
    protected var stageTop = 0
        private set

    /** The bottom of the free band, above the copy. */
    protected var stageBottom = 0
        private set

    /** What the system's bars take at the sides of the free band. */
    protected var stageLeftInset = 0
        private set
    protected var stageRightInset = 0
        private set

    /** A view of the picture's own that stands right under this one, for what a plain view cannot draw. */
    open val canvas: View? get() = null

    /** The page starts as the previous one ended: the stories advanced by themselves. */
    protected var isContinuing = false
        private set

    /** The previous page's free band, which the picture starts in while it continues. */
    protected var previousStageTop = 0
        private set
    protected var previousStageBottom = 0
        private set

    internal fun setStage(top: Int, bottom: Int, leftInset: Int, rightInset: Int) {
        if (top == stageTop && bottom == stageBottom && leftInset == stageLeftInset &&
            rightInset == stageRightInset
        ) {
            return
        }
        stageTop = top
        stageBottom = bottom
        stageLeftInset = leftInset
        stageRightInset = rightInset
        onStageChanged()
    }

    internal fun setContinuing(isContinuing: Boolean, previousTop: Int, previousBottom: Int) {
        this.isContinuing = isContinuing
        previousStageTop = previousTop
        previousStageBottom = previousBottom
        onContinuingChanged()
    }

    internal var onHoldPage: ((isHeld: Boolean) -> Unit)? = null
    internal var onCloseStories: ((then: () -> Unit) -> Unit)? = null
    internal var onBodyChange: ((String) -> Unit)? = null

    /** When the stories opened, in [AnimationUtils.currentAnimationTimeMillis]. */
    internal var openedAt = 0L

    /**
     * How much of what the picture draws over its own background shows, from 0 to 1: the stories
     * fade it as they close into their source and open from it. The background always shows.
     */
    var contentAlpha = 1f
        internal set(value) {
            if (field == value) return
            field = value
            onContentAlphaChanged()
        }

    /** Seconds since the stories opened: a clock that runs on through pages and pauses. */
    protected val storiesTime: Double
        get() = (AnimationUtils.currentAnimationTimeMillis() - openedAt) / 1000.0

    /** Whether motion on the picture's own clock may run: not while debug turns animators off. */
    protected val areAnimatorsEnabled: Boolean
        get() = !DEBUG_MODE || Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
            ValueAnimator.areAnimatorsEnabled()

    /** Seconds since the page started, or `null` for its last frame while motion is off. */
    abstract fun setTime(seconds: Double?)

    /**
     * Puts where the picture's card stands in this view now into [out], for a source's card to
     * turn into as the stories open out of it, and tells whether it has one.
     */
    open fun findMorphCard(out: RectF): Boolean = false

    /** Draws the picture's card standing at [rect] of this view at [alpha], or in place for `null`. */
    open fun moveMorphCard(rect: RectF?, alpha: Float) {}

    /**
     * Whether the picture's card looks as a source's card does, so the source's can cover it at
     * once rather than turn into it.
     */
    open val isMorphCardLikeSource: Boolean get() = true

    /**
     * How many of this view's pixels a unit of the picture's design takes, which a source's card
     * draws its details at as it turns into the picture's card; 0 where it has no such units.
     */
    open val morphCardUnitScale: Float get() = 0f

    /** Shows the picture's surfaces in place from its first frame, as a source's parts turn into them. */
    open fun skipEntrance() {}

    /**
     * Whether a touch starting at [x], [y] is for the picture's own controls, which then get the
     * whole touch: the stories don't take it as a tap, a hold or a swipe.
     */
    open fun isControl(x: Float, y: Float): Boolean = false

    /**
     * A finger dragged across the page any way but down, which closes the stories, takes hold of the picture. Only in
     * stories whose pages turn by buttons alone, and not while motion is off.
     */
    open fun startPan() {}

    /** The finger that holds the picture has gone [dx] and [dy] pixels since it took hold. */
    open fun pan(dx: Float, dy: Float) {}

    /** The finger lets the picture go at a speed in pixels a second. */
    open fun endPan(velocityX: Float, velocityY: Float) {}

    /**
     * The user holds one of the picture's controls, or let go of it: the page's progress and time
     * stand still while [isHeld], and go on from where they stopped after.
     */
    protected fun holdPage(isHeld: Boolean) {
        onHoldPage?.invoke(isHeld)
    }

    /** Closes the stories, then runs [then] once they are gone. */
    protected fun closeStories(then: () -> Unit) {
        onCloseStories?.invoke(then)
    }

    /** Shows [text] as the page's body, as the user changes what the picture shows. */
    protected fun setBody(text: String) {
        onBodyChange?.invoke(text)
    }

    protected open fun onStageChanged() {
        invalidate()
    }

    protected open fun onContinuingChanged() {
        invalidate()
    }

    protected open fun onContentAlphaChanged() {
        invalidate()
    }
}
