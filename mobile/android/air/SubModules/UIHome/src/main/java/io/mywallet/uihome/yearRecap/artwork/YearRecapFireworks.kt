package io.mywallet.uihome.yearRecap.artwork

import io.mywallet.uihome.yearRecap.glass.GlassFrame
import io.mywallet.uihome.yearRecap.glass.GlassLight
import io.mywallet.uihome.yearRecap.glass.GlassMoment
import io.mywallet.uihome.yearRecap.glass.GlassTap
import io.mywallet.uihome.yearRecap.glass.PI_F
import io.mywallet.uihome.yearRecap.glass.Vec3
import io.mywallet.uihome.yearRecap.glass.length
import io.mywallet.uihome.yearRecap.glass.mix
import io.mywallet.uihome.yearRecap.glass.smoothstep
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/** What a color's light around a spark is multiplied by to stay clean over the blue sky. */
private val HALO_FILTER = Vec3(1f, 0.6f, 0.5f)

/** Where the bursts open on the way to the viewer. */
private const val BURST_DEPTH = -90f
private const val BURST_LIFE = 3f

/** How fast the air stops the sparks, and how far they droop by the end. */
private const val BURST_DRAG = 3.4f
private const val BURST_DROOP = 52f

/** Sparks in a point of the radius. */
private const val BURST_DENSITY = 0.72f

/** Between two sparks around the vertical axis, in radians, which spreads them evenly over the ball. */
private const val GOLDEN_ANGLE = 2.39996f

/** How long a rocket flies up before it opens, and from how far below. */
private const val ROCKET_FLIGHT = 0.6f
private const val ROCKET_CLIMB = 260f

/** A firework feels like a blow as it opens, from the smallest to the largest one. */
private const val SMALL_BLOW_STRENGTH = 0.35f
private const val LARGE_BLOW_STRENGTH = 1f
private const val SMALL_BURST_RADIUS = 34f
private const val LARGE_BURST_RADIUS = 128f

/** The crackle after the blow as the sparks fly apart: when each tick comes, and its strength in shares of the blow. */
private val CRACKLE = listOf(0.12 to 0.5f, 0.2 to 0.42f, 0.31 to 0.33f, 0.45 to 0.25f)

/**
 * Fireworks far behind everything else on a page, which the hand feels as they open. They start over every [period]
 * seconds, and the hand feels them the first time alone.
 */
internal class YearRecapFireworks(private val bursts: List<Burst>, private val period: Double) {
    /** A ball of one [color] around a smaller one of another, its [heart]: where on the board it opens, and when. */
    class Burst(
        val x: Float,
        val y: Float,
        val radius: Float,
        val color: Vec3,
        val heart: Vec3,
        val start: Double
    )

    /** The colors of a spark: of its trail, of the light around it and of its hot part. */
    private class SparkLook(val color: Vec3) {
        val halo = color * HALO_FILTER
        val white = mix(color, Vec3.ONE, 2 / 3f)
    }

    /** How far the sparks have flown from the [middle] of a burst of [radius] in the seconds [time] since it opened. */
    private class SparkFlight(private val middle: Vec3, radius: Float, time: Float) {
        private val spread = radius * (1 - exp(-BURST_DRAG * time))
        private val droop = BURST_DROOP * (time / BURST_LIFE).pow(1.6f)

        fun getPlace(direction: Vec3) = Vec3(
            middle.x + direction.x * spread,
            middle.y + direction.y * spread - droop,
            middle.z + direction.z * spread
        )
    }

    val taps: List<GlassTap> = bursts.flatMap { burst ->
        val size = (burst.radius - SMALL_BURST_RADIUS) / (LARGE_BURST_RADIUS - SMALL_BURST_RADIUS)
        val blow = mix(SMALL_BLOW_STRENGTH, LARGE_BLOW_STRENGTH, size)
        listOf(GlassTap(burst.start, GlassTap.Feel.THUMP, blow)) +
            CRACKLE.map { (delay, strength) ->
                GlassTap(burst.start + delay, GlassTap.Feel.TICK, blow * strength)
            }
    }

    fun addTo(frame: GlassFrame, moment: GlassMoment) {
        for (index in bursts.indices) addBurst(frame, index, moment)
    }

    /** Sends a rocket up and opens it into a ball of sparks that slow down, droop and go out. */
    private fun addBurst(frame: GlassFrame, index: Int, moment: GlassMoment) {
        val elapsed = moment.time - bursts[index].start + ROCKET_FLIGHT
        if (elapsed <= 0) return
        val time = (elapsed % period).toFloat() - ROCKET_FLIGHT
        if (time >= BURST_LIFE) return
        if (time > 0) {
            addSparks(frame, index, time)
        } else {
            addRocket(
                frame,
                bursts[index],
                -time / ROCKET_FLIGHT
            )
        }
    }

    /** A rocket with the share [left] of its flight still ahead. */
    private fun addRocket(frame: GlassFrame, burst: Burst, left: Float) {
        fun getPlace(share: Float) = Vec3(
            burst.x - 0.3f * burst.x * share,
            burst.y - ROCKET_CLIMB * share * share,
            BURST_DEPTH
        )

        val head = getPlace(left)
        val trail = head - getPlace(left + 0.18f)
        frame.add(
            listOf(
                makeStroke(
                    head,
                    trail,
                    width = 4f,
                    color = mix(burst.color, Vec3.ONE, 0.5f),
                    opacity = 1f
                ),
                GlassLight(GlassLight.Kind.GLOW, head, size = 26f, color = burst.color),
                GlassLight(GlassLight.Kind.DOT, head, size = 5f)
            )
        )
    }

    /** The ball that has opened [time] seconds ago. */
    private fun addSparks(frame: GlassFrame, index: Int, time: Float) {
        val burst = bursts[index]
        val middle = Vec3(burst.x, burst.y, BURST_DEPTH)
        val age = time / BURST_LIFE
        val fade = 1 - smoothstep(0.5f, 1f, age)
        val count = (burst.radius * BURST_DENSITY).toInt()
        val smoke = 0.17f * smoothstep(0f, 0.1f, time) * exp(-0.8f * time) * fade
        val flash = smoothstep(0f, 0.05f, time) * exp(-6 * time)
        val ball = SparkLook(burst.color)
        val heart = SparkLook(burst.heart)
        val flight = SparkFlight(middle, burst.radius, time)
        val tailFlight = SparkFlight(middle, burst.radius, 0.12f * time)

        val lights = ArrayList<GlassLight>(2 + 4 * count)
        lights += GlassLight(GlassLight.Kind.DOT, middle, burst.radius * 2.6f, burst.color, smoke)
        lights += GlassLight(GlassLight.Kind.GLOW, middle, burst.radius * 2, opacity = flash)
        for (spark in 0 until count) {
            val seed = spark.toFloat()
            val isHeart = spark % 3 == 0
            val look = if (isHeart) heart else ball
            val height = 1 - 2 * (seed + 0.5f) / count
            val around = sqrt(1 - height * height)
            val angle = seed * GOLDEN_ANGLE + index
            val reach = (if (isHeart) 0.52f else 0.9f) * (1 + 0.14f * sin(seed * 2.4f))
            val direction = Vec3(
                around * cos(angle) * reach,
                height * reach,
                around * sin(angle) * reach
            )
            // The sparks twinkle as they burn out
            val twinkle = 0.5f + 0.5f * sin(time * 13 + seed * 2.1f)
            val shine = fade * (1 - 0.75f * smoothstep(0.35f, 0.65f, age) * twinkle)
            val head = flight.getPlace(direction)
            val way = head - tailFlight.getPlace(direction)
            // The hot part of the trail, which gets shorter as the spark slows down
            val tip = way * min(1f, (6 + 60 * exp(-2 * time)) / max(length(way), 1f))
            val ember = flight.getPlace(direction * (0.8f + 0.3f * sin(seed * 5.3f))) +
                Vec3(4 * sin(seed * 7.1f), 4 * cos(seed * 3.7f) - 5 * age, 0f)
            val emberShine = shine * (0.6f + 0.4f * sin(time * 11 + seed * 3.3f))
            lights += GlassLight(GlassLight.Kind.GLOW, head, 16f, look.halo, 0.6f * shine)
            lights += makeStroke(head, way, 3.6f, look.color, shine * exp(-0.35f * time))
            lights += makeStroke(head + tip * 0.25f, tip, 4.6f, look.white, shine)
            lights += GlassLight(GlassLight.Kind.DOT, ember, 2.6f, look.white, emberShine)
        }
        frame.add(lights)
    }

    /** A streak of light that [way] leads to its [head], thinning out at both ends. */
    private fun makeStroke(
        head: Vec3,
        way: Vec3,
        width: Float,
        color: Vec3,
        opacity: Float
    ): GlassLight {
        val length = 1.3f * max(width, sqrt(way.x * way.x + way.y * way.y))
        return GlassLight(
            GlassLight.Kind.RAY,
            head - way / 2f,
            length,
            color,
            opacity,
            turn = atan2(way.y, way.x) * 180 / PI_F,
            slenderness = length / width
        )
    }

    companion object {
        /** The colors of the sparks. */
        val GOLD = Vec3(1f, 0.76f, 0.30f)
        val ROSE = Vec3(1f, 0.42f, 0.62f)
        val MINT = Vec3(0.36f, 1f, 0.70f)
        val ICE = Vec3(0.55f, 0.88f, 1f)
    }
}
