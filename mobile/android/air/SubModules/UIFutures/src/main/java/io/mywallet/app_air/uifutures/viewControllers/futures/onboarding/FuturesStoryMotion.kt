package io.mywallet.app_air.uifutures.viewControllers.futures.onboarding

import kotlin.math.min

/** Seconds of each page; all of a scene's motion runs on this clock, with the progress bar. */
internal const val STORY_DURATION = 7.0

private const val BEZIER_STEPS = 48
private const val PULSE_PEAK_OPACITY = 0.4
private const val PULSE_GROWTH = 2.0

/** A CSS `cubic-bezier()` timing function. */
internal class StoryEase(
    private val x1: Double,
    private val y1: Double,
    private val x2: Double,
    private val y2: Double
) {
    private val isLinear = x1 == y1 && x2 == y2

    fun ease(progress: Double): Double {
        if (progress <= 0.0) return 0.0
        if (progress >= 1.0) return 1.0
        if (isLinear) return progress
        var low = 0.0
        var high = 1.0
        repeat(BEZIER_STEPS) {
            val middle = (low + high) / 2
            if (sample(x1, x2, middle) < progress) low = middle else high = middle
        }
        return sample(y1, y2, (low + high) / 2)
    }

    /** The progress at which a rising curve reaches [value]. */
    fun invert(value: Double): Double {
        var low = 0.0
        var high = 1.0
        repeat(BEZIER_STEPS) {
            val middle = (low + high) / 2
            if (ease(middle) < value) low = middle else high = middle
        }
        return (low + high) / 2
    }

    private fun sample(first: Double, second: Double, step: Double): Double {
        val rest = 1 - step
        return 3 * first * rest * rest * step + 3 * second * rest * step * step + step * step * step
    }

    companion object {
        val LINEAR = StoryEase(0.0, 0.0, 1.0, 1.0)

        /** Entrances, with a slight overshoot. */
        val SPRING = StoryEase(0.34, 1.4, 0.64, 1.0)
        val OUT = StoryEase(0.22, 1.0, 0.36, 1.0)
        val IN_OUT = StoryEase(0.65, 0.0, 0.35, 1.0)

        /** The chart's reveal and the slider's drag. */
        val DRAW = StoryEase(0.45, 0.0, 0.3, 1.0)

        /** Material's emphasized curve, for the container transform. */
        val EMPHASIZED = StoryEase(0.2, 0.0, 0.0, 1.0)

        /** The ease-out of the funding and finale timelines, the same on every platform. */
        val SHARED_OUT = StoryEase(0.33, 1.0, 0.68, 1.0)

        /** CSS `ease-in-out`, for the background's drift and float. */
        val SOFT_IN_OUT = StoryEase(0.42, 0.0, 0.58, 1.0)
    }
}

/** The values of a keyframe and the curve that leads to the next one. */
internal class StoryKey(val time: Double, val values: DoubleArray, val ease: StoryEase)

/** Times past the page's end land on its last moment, as CSS percentages clamp. */
internal fun key(time: Double, vararg values: Double, ease: StoryEase = StoryEase.LINEAR) =
    StoryKey(time.coerceIn(0.0, STORY_DURATION), values, ease)

/**
 * Keyframes as CSS plays them: the first and last values hold, and each stretch eases by the
 * curve of its first key.
 */
internal class StoryMotion(vararg keys: StoryKey) {
    private val keys = keys.sortedBy { it.time }

    operator fun get(time: Double): Double = value(time, 0)

    fun value(time: Double, index: Int): Double {
        val last = keys.indexOfLast { it.time <= time }
        if (last < 0) return keys.first().values[index]
        if (last == keys.lastIndex) return keys[last].values[index]
        val from = keys[last]
        val to = keys[last + 1]
        val start = from.values[index]
        val progress = (time - from.time) / (to.time - from.time)
        return start + (to.values[index] - start) * from.ease.ease(progress)
    }
}

/** Texts that switch at [times]: `values[0]` until `times[0]`, and so on. */
internal class StoryTicker(val values: List<String>, val times: List<Double>) {
    fun index(time: Double): Int = times.count { it <= time }

    operator fun get(time: Double): String = values[index(time)]
}

/** A halo ring that appears at 40 % at each of [times] and grows threefold as it fades out. */
internal class StoryPulses(private val times: List<Double>, private val duration: Double) {
    /** The eased progress of the running pulse, or `null` when none runs. */
    fun progress(time: Double): Double? {
        val start = times.lastOrNull { it <= time } ?: return null
        val end = min(start + duration, STORY_DURATION)
        if (time >= end) return null
        return StoryEase.OUT.ease((time - start) / (end - start))
    }

    companion object {
        fun scale(progress: Double) = 1 + PULSE_GROWTH * progress

        fun opacity(progress: Double) = PULSE_PEAK_OPACITY * (1 - progress)
    }
}

/** A rolling counter: each new value rolls up from below as the old one rolls away. */
internal class StoryRoller(
    private val times: List<Double>,
    private val duration: Double,
    private val ease: StoryEase
) {
    /** Where value [index] is, in its heights: 1 below, 0 in place, -1 above. */
    fun offset(index: Int, time: Double): Double {
        if (index > 0) {
            val enter = times[index - 1]
            if (time < enter) return 1.0
            if (time < enter + duration) return 1 - ease.ease((time - enter) / duration)
        }
        if (index < times.size) {
            val exit = times[index]
            if (time >= exit + duration) return -1.0
            if (time >= exit) return -ease.ease((time - exit) / duration)
        }
        return 0.0
    }
}
