package io.mywallet.app_air.uicomponents.widgets.stories

import android.animation.ValueAnimator
import android.os.Build
import android.view.Choreographer
import io.mywallet.app_air.walletbasecontext.DEBUG_MODE

/**
 * Runs a motion on the display's frames by a [StoryFrameClock]: [onFrame] gets the seconds the
 * motion has run on each frame and tells whether it has ended, and then [onEnd] runs. While debug
 * turns animators off, the motion jumps to its end, [duration] seconds in, at once.
 */
internal class StoryFrameDriver(
    private val duration: Double,
    private val onFrame: (seconds: Double) -> Boolean,
    private val onEnd: () -> Unit
) : Choreographer.FrameCallback {
    private val choreographer = Choreographer.getInstance()
    private val clock = StoryFrameClock()
    private var isRunning = false

    fun start() {
        if (DEBUG_MODE && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !ValueAnimator.areAnimatorsEnabled()
        ) {
            onFrame(duration)
            onEnd()
            return
        }
        isRunning = true
        choreographer.postFrameCallback(this)
    }

    fun stop() {
        isRunning = false
        choreographer.removeFrameCallback(this)
    }

    override fun doFrame(frameTimeNanos: Long) {
        if (!isRunning) return
        if (!onFrame(clock.step(frameTimeNanos))) {
            choreographer.postFrameCallback(this)
            return
        }
        isRunning = false
        onEnd()
    }
}
