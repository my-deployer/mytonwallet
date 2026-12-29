package io.mywallet.uihome.yearRecap.artwork

import io.mywallet.uihome.yearRecap.glass.GlassArtwork
import io.mywallet.uihome.yearRecap.glass.GlassBoard
import io.mywallet.uihome.yearRecap.glass.GlassBody
import io.mywallet.uihome.yearRecap.glass.GlassCounter
import io.mywallet.uihome.yearRecap.glass.GlassFigures
import io.mywallet.uihome.yearRecap.glass.GlassFrame
import io.mywallet.uihome.yearRecap.glass.GlassLamp
import io.mywallet.uihome.yearRecap.glass.GlassLight
import io.mywallet.uihome.yearRecap.glass.GlassMesh
import io.mywallet.uihome.yearRecap.glass.GlassMoment
import io.mywallet.uihome.yearRecap.glass.GlassPose
import io.mywallet.uihome.yearRecap.glass.GlassSnowbank
import io.mywallet.uihome.yearRecap.glass.GlassSnowbank.Swell
import io.mywallet.uihome.yearRecap.glass.GlassSurface
import io.mywallet.uihome.yearRecap.glass.GlassTap
import io.mywallet.uihome.yearRecap.glass.GlassText
import io.mywallet.uihome.yearRecap.glass.GlassTint
import io.mywallet.uihome.yearRecap.glass.GlassTypesetter
import io.mywallet.uihome.yearRecap.glass.PI_F
import io.mywallet.uihome.yearRecap.glass.Vec2
import io.mywallet.uihome.yearRecap.glass.Vec3
import io.mywallet.uihome.yearRecap.glass.addBackdrop
import io.mywallet.uihome.yearRecap.glass.addSnowfall
import io.mywallet.uihome.yearRecap.glass.addTurning
import io.mywallet.uihome.yearRecap.glass.getTurnPose
import io.mywallet.uihome.yearRecap.glass.mix
import io.mywallet.uihome.yearRecap.glass.remainder
import io.mywallet.uihome.yearRecap.glass.revolution
import io.mywallet.uihome.yearRecap.glass.sculpture
import io.mywallet.uihome.yearRecap.glass.smoothCurve
import io.mywallet.uihome.yearRecap.glass.smoothstep
import io.mywallet.uihome.yearRecap.glass.tube
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

/** The snow that both candles stand in. */
private val GROUND = GlassPose(Vec3(0f, -101f, 0f), pitch = 11f)

/** Each candle has a hill of its own with two swells in front, and one in the back joins the hills. */
private val BANK = GlassSnowbank(
    swells = listOf(
        Swell(Vec2(-90f, -6f), Vec2(82f, 82f), 20f),
        Swell(Vec2(92f, -8f), Vec2(80f, 80f), 20f),
        Swell(Vec2(5f, -16f), Vec2(62f, 72f), 24f),
        Swell(Vec2(-130f, 34f), Vec2(52f, 54f), 19f),
        Swell(Vec2(-64f, 52f), Vec2(60f, 50f), 20.5f),
        Swell(Vec2(60f, 44f), Vec2(46f, 47f), 18f),
        Swell(Vec2(121f, 38f), Vec2(59f, 56f), 21f)
    )
)

/** Ahead of the page, so that the first candle comes up in the snow. */
private const val BANK_START = -0.12

private const val CANDLE_RADIUS = 46f
private const val CANDLE_DISTANCE = 90f

/** The bottom of the candles on the board. */
private const val CANDLE_BASE = -85f
private const val TALLEST_CANDLE = 224f
private const val CANDLE_PITCH = 17f

/**
 * In the candle's radii from the height where it stretches: its bottom under it, its rim and its pool of melted wax
 * over it.
 */
private const val CANDLE_FOOT = 0.42f
private const val CANDLE_RIM = 1.13f
private const val POOL_HEIGHT = 0.96f
private const val SHORTEST_CANDLE = (CANDLE_FOOT + CANDLE_RIM) * CANDLE_RADIUS
private val RED =
    GlassTint(Vec3(1f, 0.32f, 0.25f), Vec3(0.90f, 0.12f, 0.12f), Vec3(0.70f, 0.07f, 0.09f))
private val GREEN =
    GlassTint(Vec3(0.42f, 0.88f, 0.50f), Vec3(0.12f, 0.66f, 0.33f), Vec3(0.07f, 0.48f, 0.23f))

/** Half of the candlestick's dish in the candle's radii, from the middle of its bottom around its rim. */
private val DISH_OUTLINE = listOf(
    Vec2(
        0f,
        -0.44f
    ),
    Vec2(0.4f, -0.44f), Vec2(0.74f, -0.41f), Vec2(0.98f, -0.32f), Vec2(1.12f, -0.19f),
    Vec2(
        1.23f,
        -0.10f
    ),
    Vec2(1.28f, 0f), Vec2(1.23f, 0.09f), Vec2(1.13f, 0.08f), Vec2(1.07f, -0.02f),
    Vec2(0.98f, -0.14f), Vec2(0.80f, -0.22f), Vec2(0.4f, -0.25f), Vec2(0f, -0.25f)
)

/** The middle of the dish over the candle's bottom. */
private const val DISH_HEIGHT = 14f

private const val WICK_RADIUS = 2.4f
private const val WICK_LENGTH = 19f
private val WICK_COLOR = Vec3(0.13f, 0.04f, 0.05f)
private val WICK_TINT = GlassTint(WICK_COLOR, WICK_COLOR, WICK_COLOR)

/**
 * How far over the pool the flame starts, its middle over its start, where the light comes from, and its height with
 * the light around it.
 */
private const val FLAME_LIFT = 9f
private const val FLAME_MIDDLE = 34f
private const val FLAME_SIZE = 104f

/** How much nearer to the viewer than its start a flame is, and the warm air around it. */
private const val FLAME_DEPTH = 24f
private const val HALO_DEPTH = -20f

/**
 * From the start of a flame to its two lamps. One shines through the wax under the flame, the other on the pool and the
 * front of the rim.
 */
private val WAX_LAMP_PLACE = Vec3(0f, -14f, 0f)
private val WAX_LAMP_COLOR = Vec3(1f, 0.60f, 0.24f)
private val POOL_LAMP_PLACE = Vec3(0f, 4f, 26f)
private val POOL_LAMP_COLOR = Vec3(1f, 0.74f, 0.34f)

/** The width a candle has on the board for its number and its title. */
private const val LABEL_ROOM = 164f

/** How long the second candle waits after the first one. */
private const val CANDLE_DELAY = 0.18
private const val GROWTH_START = 0.3

/** The growth's spring takes twice the time of the others. */
private const val GROWTH_PACE = 0.5
private const val FLAME_START = 0.35

/** Two burning wax candles, as tall as the numbers of transfers sent and received. */
internal class YearRecapTransfersArtwork(
    private val typesetter: GlassTypesetter,
    sent: Int,
    received: Int,
    sentTitle: String,
    receivedTitle: String,
    private val format: (Int) -> String
) : GlassArtwork {
    private class Candle(
        val x: Float,
        val tint: GlassTint,
        val count: Int,
        val height: Float,
        /** Turns another side of the melted wax to the viewer. */
        val yaw: Float,
        val title: GlassText,
        val start: Double
    )

    private class Halo(val size: Float, val color: Vec3, val opacity: Float)

    /**
     * Runs down the wall at an [angle] from the front to the right, to the height [end]. [width] is half of its width
     * and [depth] how far it stands out.
     */
    private class Drip(val angle: Float, val end: Float, val width: Float, val depth: Float)

    private val bank = BANK.makeMesh()
    private val wax = makeWax()
    private val dish = makeDish()
    private val wick = makeWick()
    private val candles: List<Candle>

    /** What the numbers and the titles still have room at, the same for both of each, so that they stand as pairs. */
    private val largestNumberScale: Float
    private val largestTitleScale: Float

    // Both numbers count at once, so they share the ticks
    override val taps: List<GlassTap> = GlassCounter.makeTicks { progress ->
        "${format(getCount(sent, progress))} ${format(getCount(received, progress))}"
    }

    init {
        val largest = maxOf(sent, received, 1).toFloat()

        fun makeCandle(
            count: Int,
            title: String,
            tint: GlassTint,
            side: Float,
            yaw: Float,
            start: Double
        ) = Candle(
            x = side * CANDLE_DISTANCE,
            tint = tint,
            count = count,
            height = max(SHORTEST_CANDLE, TALLEST_CANDLE * count / largest),
            yaw = yaw,
            title = typesetter.setLabel(title),
            start = start
        )

        candles = listOf(
            makeCandle(sent, sentTitle, RED, side = -1f, yaw = 0f, start = 0.0),
            makeCandle(received, receivedTitle, GREEN, side = 1f, yaw = 150f, start = CANDLE_DELAY)
        )
        largestNumberScale = getLargestScale(
            // They are the widest while they count
            listOf(sent, received).map {
                typesetter.setNumber(format(it), GlassTypesetter.NUMBER_SIZE, evenness = 1f)
            }
        )
        largestTitleScale = getLargestScale(candles.map { it.title })
    }

    override fun makeFrame(moment: GlassMoment, board: GlassBoard): GlassFrame {
        val frame = GlassFrame()
        frame.addBackdrop(moment, board)
        frame.addTurning(GROUND, moment) { scene ->
            val bankPose = GROUND.placing(GlassPose(scale = moment.spring(BANK_START)))
            scene.add(GlassBody(bank, bankPose, GlassTint.SNOW, GlassSurface.SNOW))
            for (candle in candles) addCandle(scene, candle, moment)
        }
        frame.addSnowfall(moment, board)
        for (candle in candles) addLabel(frame, candle, moment, board)
        return frame
    }

    private fun addCandle(frame: GlassFrame, candle: Candle, moment: GlassMoment) {
        val entry = moment.spring(candle.start)
        val growth = GlassMoment(
            moment.time * GROWTH_PACE
        ).spring((candle.start + GROWTH_START) * GROWTH_PACE)
        val height = mix(SHORTEST_CANDLE, candle.height, growth)
        val pose = GlassPose(
            Vec3(candle.x, CANDLE_BASE, 0f),
            pitch = CANDLE_PITCH,
            roll = (1 - entry) * 24,
            scale = entry
        )

        fun place(level: Float, scale: Float = 1f) =
            pose.placing(GlassPose(Vec3(0f, level, 0f), yaw = candle.yaw, scale = scale))

        val pool = height - (CANDLE_RIM - POOL_HEIGHT) * CANDLE_RADIUS
        val stretch = height - SHORTEST_CANDLE

        val flameStart = pose.point(Vec3(0f, pool + FLAME_LIFT, 0f))
        addLight(frame, candle, flameStart, moment)
        // A light of its own keeps the wick dark next to the flame
        frame.add(GlassBody(wick, place(pool), WICK_TINT, light = 0.85f))
        frame.add(
            GlassBody(
                wax,
                place(CANDLE_FOOT * CANDLE_RADIUS + stretch / 2, CANDLE_RADIUS),
                candle.tint,
                GlassSurface.WAX,
                stretch = Vec3(0f, stretch / CANDLE_RADIUS, 0f)
            )
        )
        frame.add(
            GlassBody(dish, place(DISH_HEIGHT, CANDLE_RADIUS), GlassTint.BRASS, GlassSurface.BRASS)
        )
        addFlame(frame, candle, flameStart, moment)
    }

    private fun getFlicker(candle: Candle, moment: GlassMoment) =
        0.6f * moment.sway(1.3, phase = candle.start) +
            0.4f * moment.sway(0.47, phase = candle.start)

    /** What a flame lights around itself: the air, brighter for a moment when it catches, and the wax. */
    private fun addLight(frame: GlassFrame, candle: Candle, start: Vec3, moment: GlassMoment) {
        val age = moment.time - candle.start - FLAME_START
        if (age <= 0) return
        val size = moment.spring(candle.start + FLAME_START)
        val flash = 1 + 0.7f * exp(-3.2 * age).toFloat()
        val light = size * flash * (1 + 0.08f * getFlicker(candle, moment))
        frame.lamps +=
            GlassLamp(start + WAX_LAMP_PLACE, reach = 88f, WAX_LAMP_COLOR, strength = 1.35f * light)
        frame.lamps +=
            GlassLamp(
                start + POOL_LAMP_PLACE,
                reach = 46f,
                POOL_LAMP_COLOR,
                strength =
                    0.55f * light
            )
        val haloPlace = start + Vec3(0f, FLAME_MIDDLE * size, HALO_DEPTH)
        frame.add(
            HALOS.map { halo ->
                GlassLight(
                    GlassLight.Kind.GLOW,
                    haloPlace,
                    halo.size * light,
                    halo.color,
                    halo.opacity
                )
            }
        )
    }

    private fun addFlame(frame: GlassFrame, candle: Candle, start: Vec3, moment: GlassMoment) {
        val flicker = getFlicker(candle, moment)
        val size = FLAME_SIZE * moment.spring(candle.start + FLAME_START) * (1 + 0.05f * flicker)
        // It faces the viewer however far the candle has turned, so it stands straight over the wick
        val rise = moment.getTurnPose(GROUND).rotation.inverse
            .act(Vec3(0f, 0.44f * size, FLAME_DEPTH))
        frame.add(
            GlassLight(
                GlassLight.Kind.FLAME,
                start + rise,
                size,
                turn = 2.5f * flicker,
                time = (moment.time + 3 * candle.start).toFloat()
            )
        )
    }

    private fun addLabel(
        frame: GlassFrame,
        candle: Candle,
        moment: GlassMoment,
        board: GlassBoard
    ) {
        // There as the page opens, ahead of the candles
        val entry = mix(0.8f, 1f, moment.spring(0.0))
        val numberScale = min(board.numberScale, largestNumberScale)
        val titleScale = min(board.numberScale, largestTitleScale)
        val count = getCount(candle.count, GlassCounter.getProgress(moment.time))
        val number = typesetter.setNumber(
            format(count),
            GlassTypesetter.NUMBER_SIZE,
            evenness = GlassCounter.getEvenness(moment.time)
        )
        val height = number.height * numberScale
        val numberPose = GlassPose(
            Vec3(candle.x, board.numberLine + height / 2, 0f),
            scale =
                entry * numberScale
        )
        frame.add(GlassFigures(number, numberPose))
        val titlePose = GlassPose(
            Vec3(candle.x, board.numberLine + height + board.labelGap * board.numberScale, 0f),
            scale = entry * titleScale
        )
        frame.add(GlassFigures(candle.title, titlePose, opacity = GlassTypesetter.LABEL_OPACITY))
    }

    private companion object {
        /** The warm air around a flame, from the widest light to the closest one. */
        private val HALOS = listOf(
            Halo(380f, Vec3(1f, 0.72f, 0.28f), 0.26f),
            Halo(200f, Vec3(1f, 0.78f, 0.30f), 0.48f)
        )
        private val DRIPS = listOf(
            Drip(-2.05f, 0.36f, 0.19f, 0.16f),
            Drip(-0.62f, 0.32f, 0.20f, 0.17f),
            Drip(-0.14f, 0.62f, 0.17f, 0.14f),
            Drip(0.85f, 0.42f, 0.20f, 0.16f),
            Drip(1.45f, 0.50f, 0.19f, 0.13f),
            Drip(2.30f, 0.34f, 0.20f, 0.17f),
            Drip(2.98f, 0.52f, 0.20f, 0.16f)
        )

        /**
         * A candle of radius 1 with a melted rim, a shallow pool inside it and drips down its wall. It stretches under
         * the drips, so they and the rim keep their shape at any height.
         */
        private fun makeWax(): GlassMesh {
            val foot = listOf(
                Vec2(0f, -CANDLE_FOOT),
                Vec2(0.45f, -CANDLE_FOOT),
                Vec2(0.76f, -0.40f),
                Vec2(0.93f, -0.28f)
            )
            val wall = List(8) { Vec2(1f, -0.12f + 0.14f * it) }
            val top = listOf(
                Vec2(1f, 0.95f),
                Vec2(0.96f, 1.07f),
                Vec2(0.88f, CANDLE_RIM),
                Vec2(0.80f, 1.11f),
                Vec2(0.735f, 1.03f),
                Vec2(0.65f, 0.97f),
                Vec2(0.42f, POOL_HEIGHT),
                Vec2(0f, POOL_HEIGHT)
            )
            return GlassMesh.sculpture(smoothCurve(foot + wall + top, 6), segments = 256) {
                    point,
                    angle
                ->
                val rim = smoothstep(0.6f, 1.1f, point.y) * smoothstep(0.5f, 0.86f, point.x)
                val outside = smoothstep(0.84f, 0.98f, point.x)
                val y =
                    point.y +
                        rim * (0.055f * sin(2 * angle + 0.7f) + 0.035f * sin(3 * angle + 2.1f))
                var x = point.x + 0.035f * rim * outside
                for (drip in DRIPS) {
                    val across = remainder(angle - drip.angle, 2 * PI_F)
                    val along = min(0f, point.y - drip.end)
                    val offset = (point.y - drip.end) / 0.16f
                    val drop = exp(-offset * offset)
                    val width =
                        drip.width *
                            (1.02f + 0.40f * drop + 0.9f * smoothstep(0.72f, 1.05f, point.y))
                    val share = max(0f, 1 - (across * across + along * along) / (width * width))
                    x += outside * drip.depth * (0.85f + 0.40f * drop) * share.pow(1.6f)
                }
                Vec2(x, y)
            }
        }

        /** A candlestick's dish with a thick rolled rim, in the candle's radii. */
        private fun makeDish() = GlassMesh.revolution(smoothCurve(DISH_OUTLINE, 6))

        /** A bent wick growing out of the pool, in points. */
        private fun makeWick(): GlassMesh {
            val bend = listOf(
                Vec3(0f, -4f, 0f),
                Vec3(0.4f, 4f, 0f),
                Vec3(-0.4f, 11f, 0f),
                Vec3(1.6f, WICK_LENGTH, 0f)
            )
            return GlassMesh.tube(smoothCurve(bend, 6), WICK_RADIUS, sides = 16)
        }

        private fun getCount(value: Int, progress: Double) = (value * progress).roundToInt()

        private fun getLargestScale(texts: List<GlassText>) = LABEL_ROOM / texts.maxOf { it.width }
    }
}
