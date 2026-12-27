package io.mywallet.uihome.yearRecap.glass

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.tanh

/** How far a finger has turned the artwork. Once it is let go, the artwork swings back to its place. */
internal class GlassSwing {
    private val sideways = Axis(LIMIT_SIDEWAYS)
    private val upright = Axis(LIMIT_UPRIGHT)
    private var isHeld = false

    /** To the right and down, in degrees. */
    val turn get() = Vec2(sideways.turn, upright.turn)

    fun grab() {
        isHeld = true
        sideways.grab()
        upright.grab()
    }

    /** [x] and [y] are how far the finger has gone since it took hold, in dp. */
    fun drag(x: Float, y: Float) {
        if (!isHeld) return
        sideways.drag(x)
        upright.drag(y)
    }

    /** It swings on as fast as the finger moved, in dp a second. */
    fun letGo(speedX: Float, speedY: Float) {
        if (!isHeld) return
        isHeld = false
        sideways.velocity = speedX / REACH
        upright.velocity = speedY / REACH
    }

    fun advance(interval: Double) {
        if (isHeld || interval <= 0 || (sideways.isResting && upright.isResting)) return
        val duration = min(interval, LONGEST_STEP)
        val steps = max(1, ceil(duration * STEPS_PER_SECOND).toInt())
        repeat(steps) {
            sideways.advance(duration / steps)
            upright.advance(duration / steps)
        }
        if (sideways.isSettled && upright.isSettled) {
            sideways.rest()
            upright.rest()
        }
    }

    /** One way of turning, in radians before the limit. */
    private class Axis(private val limit: Double) {
        private var lean = 0.0
        private var start = 0.0
        var velocity = 0.0

        val turn get() = Math.toDegrees(limit * tanh(lean / limit)).toFloat()
        val isResting get() = lean == 0.0 && velocity == 0.0
        val isSettled get() = abs(lean) < 0.0005 && abs(velocity) < 0.005

        fun grab() {
            start = lean
            velocity = 0.0
        }

        fun drag(way: Float) {
            lean = start + way / REACH
        }

        fun advance(step: Double) {
            velocity -= (lean * FREQUENCY * FREQUENCY + velocity * 2 * DAMPING * FREQUENCY) * step
            lean += velocity * step
        }

        fun rest() {
            lean = 0.0
            velocity = 0.0
        }
    }

    private companion object {
        /** How far a finger has to go to turn the artwork by a radian while it is far from its limits, in dp. */
        const val REACH = 150.0

        /**
         * The most the artwork turns to a side and tips up or down, in radians. It follows the finger ever slower toward
         * them.
         */
        const val LIMIT_SIDEWAYS = 0.45
        const val LIMIT_UPRIGHT = 0.2

        /** Of the spring that brings it back. */
        const val FREQUENCY = 2 * PI / 0.75
        const val DAMPING = 0.42
        const val LONGEST_STEP = 0.05
        const val STEPS_PER_SECOND = 480
    }
}
