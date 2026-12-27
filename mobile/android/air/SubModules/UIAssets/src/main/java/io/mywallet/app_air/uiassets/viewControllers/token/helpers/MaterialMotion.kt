package io.mywallet.app_air.uiassets.viewControllers.token.helpers

import android.view.animation.Interpolator
import io.mywallet.app_air.uicomponents.helpers.CubicBezierInterpolator
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The Material 3 motion of the token screen: the duration and easing tokens Material Components gives as
 * `m3_sys_motion`, and the springs of Material 3 Expressive's motion scheme
 */
object MaterialMotion {
    /** The duration tokens from short1 to extra-long4, in milliseconds */
    private val DURATIONS_MS =
        longArrayOf(50, 100, 150, 200, 250, 300, 350, 400, 450, 500, 550, 600, 700, 800, 900, 1000)

    /** The duration token nearest to [milliseconds] */
    fun durationToken(milliseconds: Double) = DURATIONS_MS.minBy { abs(it - milliseconds) }

    /** The standard easing, for small changes that begin and end on screen */
    val STANDARD_EASING: Interpolator = CubicBezierInterpolator(0.2, 0.0, 0.0, 1.0)

    /**
     * Android's no-bounce spring, `SpringForce.DAMPING_RATIO_NO_BOUNCY` at [stiffness], led by another such spring
     * instead of going straight for its target. A spring let go from rest speeds up at once; following the leading one,
     * it starts as softly as it settles: an easy ease with a spring's tail.
     */
    class EasedSpring(stiffness: Float) {
        private val omega = sqrt(stiffness)

        /** The time it takes to settle within a thousandth of its change, in seconds */
        val settleTime = 13.05f / omega

        /** The progress from 0 toward 1 at [time] seconds after it is let go */
        fun step(time: Float): Float {
            if (time <= 0f) return 0f
            val phase = omega * time
            return 1 - exp(-phase) * (1 + phase + phase * phase / 2 + phase * phase * phase / 6)
        }
    }

    /** A spring of Material's motion schemes, by its stiffness and its damping ratio */
    class Spring(private val stiffness: Float, private val dampingRatio: Float) {
        /**
         * The progress from 0 toward 1 at [time] seconds after the spring is let go with [initialVelocity] in progress
         * per second: a damping ratio under 1 carries it past 1 and back
         */
        fun step(time: Float, initialVelocity: Float = 0f): Float {
            if (time <= 0f) return 0f
            val omega = sqrt(stiffness)
            if (dampingRatio >= 1f) {
                return 1 - exp(-omega * time) * (1 + (omega - initialVelocity) * time)
            }
            val dampedOmega = omega * sqrt(1 - dampingRatio * dampingRatio)
            val decay = exp(-dampingRatio * omega * time)
            val sine =
                (dampingRatio * omega - initialVelocity) / dampedOmega * sin(dampedOmega * time)
            return 1 - decay * (cos(dampedOmega * time) + sine)
        }
    }

    /**
     * The springs of Material 3 Expressive's motion scheme: its spatial springs, for what moves or resizes, overshoot a
     * little and settle, its effects springs, for opacity, do not
     */
    object Expressive {
        val FAST_SPATIAL = Spring(800f, 0.6f)
        val DEFAULT_SPATIAL = Spring(380f, 0.8f)
        val FAST_EFFECTS = Spring(3800f, 1f)
        val DEFAULT_EFFECTS = Spring(1600f, 1f)

        /** The time the default spatial spring takes to settle within a thousandth of its change */
        const val DEFAULT_SPATIAL_SETTLE_TIME = 0.5f

        /** The time the default effects spring takes to settle within a thousandth of its change */
        const val DEFAULT_EFFECTS_SETTLE_TIME = 0.24f
    }

    /**
     * One content turning into another in place, on the effects springs: the old one fades out on the fast spring,
     * and once it is all but gone the new one takes its place and fades in on the default spring, so the two never
     * show together
     */
    object Crossfade {
        /** The time the old content is all but gone at, when the new one takes its place */
        const val SWITCH_TIME = 0.08f
        const val DURATION = SWITCH_TIME + Expressive.DEFAULT_EFFECTS_SETTLE_TIME

        /** The old content's alpha at [time] since it began to fade out from [startAlpha] */
        fun outgoingAlpha(time: Float, startAlpha: Float = 1f) =
            startAlpha * (1 - Expressive.FAST_EFFECTS.step(time))

        /** The new content's alpha at [time] since it began to fade in from [startAlpha] */
        fun incomingAlpha(time: Float, startAlpha: Float = 0f) =
            startAlpha + (1 - startAlpha) * Expressive.DEFAULT_EFFECTS.step(time)
    }
}
