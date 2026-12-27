package io.mywallet.app_air.uicomponents.widgets.stories

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * An underdamped spring from 0 to 1, as UIKit's `UISpringTimingParameters(dampingRatio:)` with a
 * [response] in seconds defines it, evaluated in code.
 */
internal class StorySpring(private val damping: Double, val response: Double) {
    private val frequency = 2 * Math.PI / response
    private val decay = damping * frequency
    private val dampedFrequency = frequency * sqrt(1 - damping * damping)

    /** The same spring, [factor] times as slow to respond. */
    fun responding(factor: Double) = StorySpring(damping, response * factor)

    /** Where the spring is [time] seconds after it left 0 at [velocity], in units per second. */
    fun position(time: Double, velocity: Double): Double {
        val sine = (decay - velocity) / dampedFrequency
        val wave = cos(dampedFrequency * time) + sine * sin(dampedFrequency * time)
        return 1 - exp(-decay * time) * wave
    }

    fun velocity(time: Double, velocity: Double): Double {
        val sine = (decay - velocity) / dampedFrequency
        val envelope = exp(-decay * time)
        val cosine = cos(dampedFrequency * time)
        val sinus = sin(dampedFrequency * time)
        val wave = cosine + sine * sinus
        val slope = -dampedFrequency * sinus + sine * dampedFrequency * cosine
        return envelope * (decay * wave - slope)
    }

    /** Milliseconds until it rests within [SETTLED] of 1, from [velocity]. */
    fun duration(velocity: Double): Long {
        val amplitude = 1 + abs((decay - velocity) / dampedFrequency)
        val seconds = ln(amplitude / SETTLED) / decay
        return (seconds * 1000).toLong().coerceIn(MIN_DURATION, MAX_DURATION)
    }

    /**
     * How far from rest the spring is [time] seconds after it left [start] off rest at
     * [velocity], in the same units, as a motion that the spring takes over goes on.
     */
    fun offset(time: Double, start: Double, velocity: Double): Double {
        val sine = (velocity + decay * start) / dampedFrequency
        val wave = start * cos(dampedFrequency * time) + sine * sin(dampedFrequency * time)
        return exp(-decay * time) * wave
    }

    /** Milliseconds until it rests within [SETTLED] of rest from [start] off it at [velocity]. */
    fun duration(start: Double, velocity: Double): Long {
        val amplitude = abs(start) + abs((velocity + decay * start) / dampedFrequency)
        if (amplitude <= SETTLED) return MIN_DURATION
        val seconds = ln(amplitude / SETTLED) / decay
        return (seconds * 1000).toLong().coerceIn(MIN_DURATION, MAX_DURATION)
    }

    private companion object {
        const val SETTLED = 0.002
        const val MIN_DURATION = 120L
        const val MAX_DURATION = 900L
    }
}
