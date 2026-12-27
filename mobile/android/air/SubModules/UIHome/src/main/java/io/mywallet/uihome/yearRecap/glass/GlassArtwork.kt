package io.mywallet.uihome.yearRecap.glass

import android.graphics.RectF
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin

/**
 * The artwork of a page. It is drawn on a board 402 pt wide and 540 pt tall, which the scene fits into the room above the
 * page's text on any screen, so an artwork places its parts by the board alone. Only its large number stands by the text.
 *
 * It is made on a thread of its own, where all of its meshes are worked out, and its frames on the one that draws them.
 */
internal interface GlassArtwork {
    /** What the hand feels as the page goes on. */
    val taps: List<GlassTap> get() = emptyList()

    /** Gets what comes from the network. The artwork shows without it too, and what comes appears on it at once. */
    suspend fun load() = Unit

    fun makeFrame(moment: GlassMoment, board: GlassBoard): GlassFrame
}

/**
 * Something the hand feels [time] seconds into a page, together with what the page shows then. Its
 * [strength] is from 0 to 1.
 */
internal class GlassTap(val time: Double, val feel: Feel, val strength: Float) {
    enum class Feel { TICK, THUMP, LANDING }
}

/** The board as large as it fits into the free area of a screen. */
internal class GlassBoard private constructor(
    /** Pixels of the screen in a point of the board. */
    val scale: Float,
    /** The whole screen in the board's points, y up, for what runs to its edges. */
    val screen: GlassRect,
    /** The line the large number of a page stands on, at one height on all of them. */
    val numberLine: Float,
    /**
     * How large the number and the page's titles are on the board, and how far the small one is from the number at the full
     * size.
     */
    val numberScale: Float,
    val labelGap: Float,
    private val copyTop: Float?
) {
    fun getStage(contentAlpha: Float = 1f) =
        GlassStage(screen.width, screen.height, -screen.minX, screen.maxY, copyTop, contentAlpha)

    companion object {
        const val WIDTH = 402f
        const val HEIGHT = 540f

        /** How far above the page's text its large number stands. */
        const val NUMBER_GAP = 23f

        /** How far the middle of a number's small title is over the number's top. */
        const val LABEL_GAP = 42f

        /**
         * [area] is the room for the artwork on a screen of [width] and [height], y down, all in pixels. The page's text
         * starts under it where [hasCopy]. Everything but the number and the titles takes the [share] of its full size and
         * stands [lift] pixels higher.
         */
        fun fit(
            area: RectF,
            width: Float,
            height: Float,
            hasCopy: Boolean,
            share: Float = 1f,
            lift: Float = 0f,
            numberGap: Float = NUMBER_GAP,
            labelGap: Float = LABEL_GAP
        ): GlassBoard {
            val full = max(0.01f, min(area.width() / WIDTH, area.height() / HEIGHT))
            val scale = full * share
            val middle = area.centerY() - lift
            return GlassBoard(
                scale,
                GlassRect(
                    -area.centerX() / scale,
                    (middle - height) / scale,
                    width / scale,
                    height / scale
                ),
                (middle - area.bottom + numberGap * full) / scale,
                1 / share,
                labelGap,
                if (hasCopy) area.bottom / scale else null
            )
        }
    }
}

/** A rectangle with y pointing up. */
internal class GlassRect(val minX: Float, val minY: Float, val width: Float, val height: Float) {
    val maxX get() = minX + width
    val maxY get() = minY + height
}

/** How far the eye is from the artwork, in points of the board, for a gentle perspective. */
internal const val EYE_DISTANCE = 1300f

/** The screen's size and the middle of the artwork's area on it, y down, all in points of the board. */
internal class GlassStage(
    val width: Float,
    val height: Float,
    val originX: Float,
    val originY: Float,
    /** Where the page's text starts on the screen. */
    val copyTop: Float?,
    /** How much of everything but the sky shows. */
    val contentAlpha: Float = 1f
)

/** From 1 to rest at 0 in the seconds [elapsed], passing it every half of [period]. */
internal fun settle(elapsed: Double, period: Double, damping: Double): Float {
    val time = max(0.0, elapsed)
    return (exp(-damping * time) * cos(2 * PI * time / period)).toFloat()
}

/** A moment of a page, in seconds from its start, and how far its movements have come by then. */
internal class GlassMoment(
    val time: Double,
    /** How far a finger has turned the artwork to the right and down, in degrees. */
    val turn: Vec2 = Vec2.ZERO
) {
    /**
     * The time of a slow steady turn, in seconds from where it brings the artwork to look best. The page may stay open
     * after that, and the turn then sways about that place.
     */
    val drift: Float
        get() {
            val left = time - PAGE_DURATION
            return (if (left < 0) left else DRIFT_REACH * sin(left / DRIFT_REACH)).toFloat()
        }

    /** From 0 at [start] to 1 after [duration], slowing down toward the end. */
    fun progress(start: Double, duration: Double): Float {
        val linear = min(1.0, max(0.0, (time - start) / duration))
        return (1 - (1 - linear).pow(3)).toFloat()
    }

    /** From 0 at [start] past 1 and back to rest at it, in about 0.7 s. */
    fun spring(start: Double): Float {
        val elapsed = time - start
        if (elapsed <= 0) return 0f
        if (elapsed >= 1.5) return 1f
        return (1 - exp(-6.5 * elapsed) * (cos(9 * elapsed) + 0.72 * sin(9 * elapsed))).toFloat()
    }

    /** From -1 to 1 and back over [period] seconds. */
    fun sway(period: Double, phase: Double = 0.0) = sin(2 * PI * (time / period + phase)).toFloat()

    companion object {
        /** By this time of a page its artwork has turned to where it looks best. */
        const val PAGE_DURATION = 6.0

        /** How many seconds of a slow turn it sways by. */
        private const val DRIFT_REACH = 2.0

        /** A number from 0 to 1 that is always the same for the same seed. */
        fun random(seed: Double, salt: Double): Double {
            val value = sin(seed * 12.9898 + salt * 78.233) * 43758.5453
            return value - floor(value)
        }
    }
}

/** What a finger tips up and down turns around this place. */
private val TURN_MIDDLE = Vec3(0f, 40f, 0f)

/** How many of the flakes in the sky are near enough to see their arms. */
private const val FLAKE_COUNT = 15

/** Adds what a finger can turn, as one. To the sides it turns like a turntable that lies on [ground]. */
internal inline fun GlassFrame.addTurnable(
    ground: GlassPose,
    moment: GlassMoment,
    add: (GlassFrame) -> Unit
) {
    val turnable = GlassFrame()
    add(turnable)
    add(turnable, getTurn(ground, moment))
}

internal fun getTurn(ground: GlassPose, moment: GlassMoment): GlassPose {
    val spin = GlassPose(
        Vec3.ZERO,
        ground.rotation * GlassPose(yaw = moment.turn.x).rotation * ground.rotation.inverse,
        1f
    )
    val tip = GlassPose(pitch = moment.turn.y)
    return tip.copy(position = TURN_MIDDLE - tip.point(TURN_MIDDLE))
        .placing(spin.copy(position = ground.position - spin.point(ground.position)))
}

/** Stars and snow that falls slowly at three depths, behind the artwork. */
internal fun GlassFrame.addBackdrop(moment: GlassMoment, screen: GlassRect) {
    val time = moment.time

    fun random(seed: Double, salt: Int) = GlassMoment.random(seed, salt.toDouble())

    val lights = ArrayList<GlassLight>(20 + 34 + FLAKE_COUNT)
    for (index in 0 until 20) {
        val seed = index.toDouble()
        val shine = (0.5 + 0.5 * sin(time * (0.8 + random(seed, 3)) + seed * 2.4)).toFloat()
        lights += GlassLight(
            GlassLight.Kind.DOT,
            Vec3(
                (screen.minX + random(seed, 1) * screen.width).toFloat(),
                (screen.maxY - random(seed, 2) * screen.height * 0.72).toFloat(),
                -200f
            ),
            size = (2.4 + 1.6 * random(seed, 4)).toFloat(),
            opacity = 0.33f + 0.56f * shine
        )
    }
    for (index in 0 until 34) {
        val depth = (index % 3) / 2.0
        lights += GlassLight(
            GlassLight.Kind.DOT,
            getFlakePlace(index + 100.0, 16 + 30 * depth, -150f, time, screen),
            size = (4 + 5 * depth).toFloat(),
            opacity = (0.22 + 0.33 * depth).toFloat()
        )
    }
    for (index in 0 until FLAKE_COUNT) {
        val seed = index + 300.0
        val side = if (index % 2 == 0) 1 else -1
        lights += GlassLight.flake(
            getFlakePlace(seed, 15 + 14 * random(seed, 5), -150f, time, screen),
            size = (11 + 8 * random(seed, 4)).toFloat(),
            opacity = (0.62 + 0.30 * random(seed, 6)).toFloat(),
            turn = (2 * PI * random(seed, 7) + side * 0.4 * time).toFloat(),
            tumble = (
                2 * PI * random(
                    seed,
                    8
                ) + side * (0.9 + 1.1 * random(seed, 9)) * time
                ).toFloat(),
            axis = (PI * random(seed, 10) + 0.15 * time).toFloat()
        )
    }
    add(lights)
}

/** A few large flakes out of focus, falling close to the viewer in front of the artwork. */
internal fun GlassFrame.addSnowfall(moment: GlassMoment, screen: GlassRect) {
    add(
        List(7) { index ->
            val seed = index + 200.0
            GlassLight(
                GlassLight.Kind.DOT,
                getFlakePlace(
                    seed,
                    62 + 26 * GlassMoment.random(seed, 5.0),
                    160f,
                    moment.time,
                    screen
                ),
                size = (8 + 6 * GlassMoment.random(seed, 4.0)).toFloat(),
                opacity = 0.55f
            )
        }
    )
}

private fun getFlakePlace(
    seed: Double,
    speed: Double,
    depth: Float,
    time: Double,
    screen: GlassRect
): Vec3 {
    val travel = screen.height + 60.0
    val fall = (GlassMoment.random(seed, 1.0) * travel + time * speed) % travel
    val drift = 14 * sin(time * (0.4 + 0.5 * GlassMoment.random(seed, 3.0)) + seed)
    val x = screen.minX + GlassMoment.random(seed, 2.0) * screen.width + drift
    return Vec3(x.toFloat(), (screen.maxY + 30 - fall).toFloat(), depth)
}
