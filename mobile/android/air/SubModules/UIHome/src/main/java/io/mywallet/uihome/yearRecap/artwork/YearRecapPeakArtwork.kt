package io.mywallet.uihome.yearRecap.artwork

import android.graphics.Bitmap
import io.mywallet.uihome.yearRecap.glass.EYE_DISTANCE
import io.mywallet.uihome.yearRecap.glass.GlassArtwork
import io.mywallet.uihome.yearRecap.glass.GlassBoard
import io.mywallet.uihome.yearRecap.glass.GlassBody
import io.mywallet.uihome.yearRecap.glass.GlassCounter
import io.mywallet.uihome.yearRecap.glass.GlassFrame
import io.mywallet.uihome.yearRecap.glass.GlassLamp
import io.mywallet.uihome.yearRecap.glass.GlassLight
import io.mywallet.uihome.yearRecap.glass.GlassMoment
import io.mywallet.uihome.yearRecap.glass.GlassPose
import io.mywallet.uihome.yearRecap.glass.GlassSurface
import io.mywallet.uihome.yearRecap.glass.GlassTint
import io.mywallet.uihome.yearRecap.glass.GlassTypesetter
import io.mywallet.uihome.yearRecap.glass.PI_F
import io.mywallet.uihome.yearRecap.glass.Vec2
import io.mywallet.uihome.yearRecap.glass.Vec3
import io.mywallet.uihome.yearRecap.glass.addBackdrop
import io.mywallet.uihome.yearRecap.glass.addSnowfall
import io.mywallet.uihome.yearRecap.glass.mix
import kotlin.math.PI
import kotlin.math.acos
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/** Where the mountain stands with all that is on it and around it, over the page's number and its title. */
private val SCENE = GlassPose(Vec3(0f, 28f, 0f), scale = 0.93f)

/** How the whole of it is turned, and how far it turns to and fro, in degrees. */
private const val MOUNTAIN_YAW = -9f
private const val MOUNTAIN_SWING = 6f
private const val MOUNTAIN_PITCH = 12f
private val FOOT = Vec3(0f, YearRecapMountain.FOOT_HEIGHT, 0f)
private val ICE =
    GlassTint(Vec3(0.92f, 1f, 1f), Vec3(0.30f, 0.55f, 0.97f), Vec3(0.20f, 0.44f, 0.95f))
private val BANK_POSE = GlassPose(YearRecapMountain.BANK_PLACE)

/** The flag flies away from the board's end, to the left where the summit is farther to the right than this. */
private const val LEFT_FLAG_START = YearRecapMountain.RIDGE_REACH * 0.4f

private const val CORE_WIDTH = 9f
private const val GOLD_WIDTH = 26.5f
private const val GLOW_WIDTH = 59.5f
private const val GLOW_STEP = 6

/**
 * Which share of the way to the eye the line is brought closer, so that nothing covers it. The lights there are as much
 * smaller as they are closer, so they look their size.
 */
private const val LINE_SHARE = 0.1f
private const val LINE_SCALE = 1 - LINE_SHARE
private val EYE = Vec3(0f, 0f, EYE_DISTANCE)
private val DAWN_LIGHT = Vec3(1f, 0.62f, 0.25f)
private val DAWN_LAMP = Vec3(1f, 0.80f, 0.45f)
private val LINE_GLOW = Vec3(1f, 0.6f, 0.2f)
private val GOLD_LIGHT = Vec3(1f, 0.66f, 0.16f)
private val WARM_LIGHT = Vec3(1f, 0.93f, 0.80f)
private val GOLD_SPARK = Vec3(1f, 0.84f, 0.36f)
private const val DRAWING_START = 0.4
private const val DRAWING_DURATION = 1.25

/** How often a glint runs along the finished line, and how long it takes. */
private const val GLINT_PERIOD = 3.2
private const val GLINT_DURATION = 1.3
private const val SPARK_COUNT = 12

/**
 * The year's balance as the ridge of a mountain of ice and snow, which turns slowly to and fro: spurs run down from it
 * on all sides, and a line of light runs along it to the flag on its summit.
 *
 * [points] are two or more of the year's balances with time and share of the highest balance from 0 to 1, [format]
 * makes the text of [amount] and of the numbers it counts up through, [title] is over them, and [logo] is a square
 * picture with a white logo on blue, whose white is printed on the flag.
 */
internal class YearRecapPeakArtwork(
    typesetter: GlassTypesetter,
    points: List<Vec2>,
    title: String,
    amount: Double,
    logo: Bitmap?,
    format: (Double) -> String
) : GlassArtwork {
    private val mountain = YearRecapMountain(points)
    private val bank = YearRecapMountain.BANK.makeMesh()
    private val flag = YearRecapFlag(if (mountain.summit.x > LEFT_FLAG_START) -1f else 1f, logo)
    private val line = mountain.line
    private val summit = mountain.summit
    private val summitStart = getPassingTime(mountain.summitIndex)
    private val counter = GlassCounter(typesetter, title, amount, isAmount = true, format = format)

    override val taps get() = counter.taps

    override fun makeFrame(moment: GlassMoment, board: GlassBoard): GlassFrame {
        val frame = GlassFrame()
        frame.addBackdrop(moment, board.screen)
        addDawn(frame, moment)
        val pose = getPose(moment, moment.spring(0.1))
        frame.add(GlassBody(mountain.ice, pose, ICE, GlassSurface.ICE, restScale = SCENE.scale))
        frame.add(
            GlassBody(
                mountain.snow,
                pose,
                GlassTint.SNOW,
                GlassSurface.SNOW,
                restScale = SCENE.scale
            )
        )
        val ground = getPose(moment, moment.spring(0.0))
        frame.add(GlassBody(bank, ground.placing(BANK_POSE), GlassTint.SNOW, GlassSurface.SNOW))
        flag.addTo(
            frame,
            moment,
            foot = pose.point(summit - Vec3(0f, 8f, 0f)),
            scale = SCENE.scale * moment.spring(summitStart + 0.12)
        )
        val linePose = getLinePose(pose)
        addLine(frame, moment, linePose)
        addBurst(frame, moment, linePose)
        frame.addSnowfall(moment, board.screen)

        counter.addTo(frame, moment, board)
        return frame
    }

    /**
     * Where the mountain is when it has grown to [scale]: its foot stays in place as it grows and turns, by itself and
     * by a finger.
     */
    private fun getPose(moment: GlassMoment, scale: Float): GlassPose {
        val pose = GlassPose(
            yaw = MOUNTAIN_YAW + MOUNTAIN_SWING * moment.sway(9.0) + moment.turn.x,
            pitch = MOUNTAIN_PITCH + moment.turn.y,
            scale = scale
        )
        return SCENE.placing(pose.copy(position = FOOT - pose.point(FOOT)))
    }

    /** The pose of the line on a [mountain], brought so close to the eye that nothing covers it. */
    private fun getLinePose(mountain: GlassPose) = GlassPose(
        mix(mountain.position, EYE, LINE_SHARE),
        mountain.rotation,
        mountain.scale * LINE_SCALE
    )

    /** The light that rises behind the summit. */
    private fun addDawn(frame: GlassFrame, moment: GlassMoment) {
        val glow = moment.spring(summitStart)
        val place = getPose(moment, 1f).point(summit)
        frame.lamps.add(
            GlassLamp(
                place + Vec3(0f, 6f, 37f),
                reach = 80f,
                color = DAWN_LAMP,
                strength =
                    0.4f * glow
            )
        )
        val middle = place + Vec3(0f, 9f, -140f)
        frame.add(
            GlassLight(
                GlassLight.Kind.GLOW,
                middle,
                size = 300 * glow,
                color = DAWN_LIGHT,
                opacity = 0.32f
            )
        )
    }

    /** The line up to its bright head, and later the glint that runs along it. */
    private fun addLine(frame: GlassFrame, moment: GlassMoment, pose: GlassPose) {
        val last = line.lastIndex.toFloat()
        val head = getCourse(moment.time - DRAWING_START, DRAWING_DURATION)
        if (head <= 0) return
        val reached = (head * last).toInt()
        val drawn = ArrayList<Vec3>(reached + 2)
        for (index in 0..reached) drawn.add(pose.point(line[index]))
        drawn.add(pose.point(getLinePoint(head * last)))
        frame.add(
            (drawn.indices step GLOW_STEP).map {
                GlassLight(
                    GlassLight.Kind.GLOW,
                    drawn[it],
                    GLOW_WIDTH * LINE_SCALE,
                    LINE_GLOW,
                    opacity = 0.09f
                )
            }
        )
        frame.add(
            drawn.map {
                GlassLight(
                    GlassLight.Kind.DOT,
                    it,
                    GOLD_WIDTH * LINE_SCALE,
                    GOLD_LIGHT,
                    opacity = 0.16f
                )
            }
        )
        frame.add(drawn.map { GlassLight(GlassLight.Kind.DOT, it, CORE_WIDTH * LINE_SCALE) })

        val rest = max(0.0, moment.time - DRAWING_START - DRAWING_DURATION) % GLINT_PERIOD
        val glint = if (head < 1) {
            head
        } else {
            getCourse(rest - GLINT_PERIOD + GLINT_DURATION, GLINT_DURATION)
        }
        frame.add(
            GlassLight(
                GlassLight.Kind.GLOW,
                pose.point(getLinePoint(glint * last)),
                size = 68 * LINE_SCALE,
                color = WARM_LIGHT,
                opacity = min(1f, 8 * glint * (1 - glint))
            )
        )
    }

    /** The light thrown out of the summit as the line comes to it. */
    private fun addBurst(frame: GlassFrame, moment: GlassMoment, pose: GlassPose) {
        val spread = moment.progress(summitStart, 1.3)
        val fading = 1 - moment.progress(summitStart + 0.25, 1.2)
        if (spread <= 0 || fading <= 0) return
        val middle = pose.point(line[mountain.summitIndex]) + Vec3(0f, 0f, 4f)
        frame.add(
            GlassLight(
                GlassLight.Kind.GLOW,
                middle,
                size = (64 + 213 * spread) * LINE_SCALE,
                color = WARM_LIGHT,
                opacity = 0.8f * fading * fading
            )
        )
        frame.add(
            GlassLight(
                GlassLight.Kind.RING,
                middle,
                size = 277 * spread * LINE_SCALE,
                color = WARM_LIGHT,
                opacity = 0.6f * fading
            )
        )
        frame.add(
            List(SPARK_COUNT) { index ->
                val isLarge = index % 2 == 0
                val angle = (index + 0.3f) / SPARK_COUNT * 2 * PI_F
                val reach = (if (isLarge) 126 else 89) * spread
                val way = Vec3(cos(angle) * reach, sin(angle) * reach - 28 * spread * spread, 0f)
                GlassLight(
                    GlassLight.Kind.DOT,
                    middle + way * LINE_SCALE,
                    size = (if (isLarge) 9.6f else 6.4f) * fading * min(
                        1f,
                        2 * spread
                    ) * LINE_SCALE,
                    color = if (index % 3 == 0) GOLD_SPARK else Vec3.ONE
                )
            }
        )
    }

    private fun getLinePoint(index: Float): Vec3 {
        val low = index.toInt()
        return mix(line[low], line[min(low + 1, line.lastIndex)], index - floor(index))
    }

    /** When the line's head comes to a point of it. */
    private fun getPassingTime(index: Int) =
        DRAWING_START + DRAWING_DURATION * acos(1 - 2.0 * index / line.lastIndex) / PI

    /** How far along the line its head is after [elapsed] seconds, from 0 to 1, gathering speed and slowing down. */
    private fun getCourse(elapsed: Double, duration: Double) =
        (1 - cos(PI * min(1.0, max(0.0, elapsed / duration)))).toFloat() / 2
}
