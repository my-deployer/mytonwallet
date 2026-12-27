package io.mywallet.uihome.yearRecap.artwork

import android.graphics.Bitmap
import io.mywallet.uihome.yearRecap.glass.GlassArtwork
import io.mywallet.uihome.yearRecap.glass.GlassBoard
import io.mywallet.uihome.yearRecap.glass.GlassBody
import io.mywallet.uihome.yearRecap.glass.GlassCounter
import io.mywallet.uihome.yearRecap.glass.GlassFrame
import io.mywallet.uihome.yearRecap.glass.GlassLight
import io.mywallet.uihome.yearRecap.glass.GlassMesh
import io.mywallet.uihome.yearRecap.glass.GlassMoment
import io.mywallet.uihome.yearRecap.glass.GlassPose
import io.mywallet.uihome.yearRecap.glass.GlassSnowbank
import io.mywallet.uihome.yearRecap.glass.GlassSurface
import io.mywallet.uihome.yearRecap.glass.GlassTap
import io.mywallet.uihome.yearRecap.glass.GlassTint
import io.mywallet.uihome.yearRecap.glass.GlassTypesetter
import io.mywallet.uihome.yearRecap.glass.PI_F
import io.mywallet.uihome.yearRecap.glass.Quat
import io.mywallet.uihome.yearRecap.glass.Vec2
import io.mywallet.uihome.yearRecap.glass.Vec3
import io.mywallet.uihome.yearRecap.glass.addBackdrop
import io.mywallet.uihome.yearRecap.glass.addSnowfall
import io.mywallet.uihome.yearRecap.glass.addTurnable
import io.mywallet.uihome.yearRecap.glass.bow
import io.mywallet.uihome.yearRecap.glass.settle
import io.mywallet.uihome.yearRecap.glass.slab
import io.mywallet.uihome.yearRecap.glass.surface
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/** How far above the screen the box falls from. */
private const val DROP_MARGIN = 40f

/** The middle of the snow, which the viewer looks at from a little above. */
private val GROUND = GlassPose(Vec3(0f, -101f, 0f), pitch = 11f)

/**
 * The lower box stands on the first swell and presses down the snow at its nearest corner, and the cane sticks in the
 * last one.
 */
private val BANK = GlassSnowbank(
    depth = 4f,
    swells = listOf(
        GlassSnowbank.Swell(Vec2(0f, -12f), Vec2(140f, 78f), 17f),
        GlassSnowbank.Swell(Vec2(-117f, -14f), Vec2(54f, 54f), 23f),
        GlassSnowbank.Swell(Vec2(118f, -40f), Vec2(56f, 46f), 25f),
        GlassSnowbank.Swell(Vec2(-113f, 46f), Vec2(65f, 47f), 19f),
        GlassSnowbank.Swell(Vec2(-12f, 68f), Vec2(62f, 38f), 20f),
        GlassSnowbank.Swell(Vec2(66f, 62f), Vec2(46f, 42f), 14.5f),
        GlassSnowbank.Swell(Vec2(130f, 34f), Vec2(50f, 54f), 22f)
    )
)

/**
 * Wrapped in foil of these colors, which gets deeper where it reflects the ground, with large snowflakes of the last
 * one.
 */
private val LOWER_FOIL =
    GlassTint(Vec3(0.92f, 0.50f, 1f), Vec3(0.40f, 0.09f, 0.78f), Vec3(1f, 0.10f, 0.60f))
private val UPPER_FOIL =
    GlassTint(Vec3(1f, 0.62f, 0.84f), Vec3(0.88f, 0.06f, 0.46f), Vec3(0.46f, 0.12f, 0.90f))

/** The sizes of the boxes without their lids, in points. */
private val LOWER_SIZE = Vec3(180f, 132f, 160f)
private val UPPER_SIZE = Vec3(144f, 113f, 115f)
private val LOWER_PLACE = Vec3(0f, 9f, -14f)
private const val LOWER_YAW = -13f

/** How the upper box stands on the lower one: how far from the middle of the lid, x and z, and how it is turned. */
private val UPPER_SHIFT = Vec2(3f, 2f)
private const val UPPER_YAW = 25f

/**
 * How far a lid reaches over the walls of its box and how high it is, in shares of the box's width as everything below.
 */
private const val LID_REACH = 0.035f
private const val LID_HEIGHT = 0.16f
private const val WALL = 0.022f
private const val CORNER = 0.035f

/** The sides of a rectangle's middle that its corners are on, x and z, from the right end of the front to the right. */
private val CORNER_SIDES = listOf(Vec2(1f, 1f), Vec2(1f, -1f), Vec2(-1f, -1f), Vec2(-1f, 1f))
private const val CORNER_STEPS = 8

/** How wide the ribbon is and how far it stands out of the foil. */
private const val RIBBON_WIDTH = 0.155f
private const val RIBBON_LIFT = 0.008f
private const val BOW_SIZE = 0.68f

/** The boxes fall one after another. */
private const val FALL_DURATION = 0.36
private const val UPPER_START = 0.62
private const val CANE_START = 1.05

/** How hard the larger and the smaller box land. */
private const val LOWER_LANDING_STRENGTH = 0.85f
private const val UPPER_LANDING_STRENGTH = 0.65f

private const val SPLASH_COUNT = 22
private const val SPLASH_DURATION = 0.75

/** How tall the mark before the number is, in heights of the number's capitals. */
private const val UNIT_HEIGHT = 0.88f

/** How far from the edges of the lower lid and from the upper box confetti comes down between them. */
private const val LEDGE_MARGIN = 7f

/**
 * The number of Telegram gifts under two boxes that fall on top of each other beside a candy cane, in a shower of
 * confetti.
 *
 * [title] is over the number and the mark [unit] before it, and [format] makes the text of [count] and of the numbers
 * it counts up through.
 */
internal class YearRecapGiftsArtwork(
    typesetter: GlassTypesetter,
    title: String,
    count: Int,
    unit: Bitmap?,
    format: (Int) -> String
) : GlassArtwork {
    private val bank = BANK.makeMesh()
    private val lower = Present(LOWER_SIZE, LOWER_FOIL)
    private val upper = Present(UPPER_SIZE, UPPER_FOIL)
    private val bow: GlassMesh = GlassMesh.bow()
    private val cane = YearRecapCandyCane()
    private val confetti = YearRecapConfetti(GROUND, ::getFloor)
    private val number = GlassCounter(
        typesetter,
        title,
        count.toDouble(),
        isAmount = false,
        unit = unit,
        unitHeight = UNIT_HEIGHT
    ) { format(it.roundToInt()) }

    override val taps = number.taps + listOf(
        GlassTap(FALL_DURATION, GlassTap.Feel.LANDING, LOWER_LANDING_STRENGTH),
        GlassTap(UPPER_START + FALL_DURATION, GlassTap.Feel.LANDING, UPPER_LANDING_STRENGTH)
    )

    override fun makeFrame(moment: GlassMoment, board: GlassBoard): GlassFrame {
        val frame = GlassFrame()
        frame.addBackdrop(moment, board.screen)
        frame.addTurnable(GROUND, moment) { turnable ->
            val bankPose = GROUND.placing(GlassPose(scale = moment.spring(0.0)))
            turnable.add(GlassBody(bank, bankPose, GlassTint.SNOW, GlassSurface.SNOW))
            addPresents(turnable, board.screen.maxY + DROP_MARGIN, moment.time)
            cane.addTo(turnable, GROUND, board.screen.maxY, moment.time - CANE_START)
            confetti.addTo(turnable, moment.time)
            addSplash(turnable, moment.time - FALL_DURATION)
        }
        frame.addSnowfall(moment, board.screen)
        number.addTo(frame, moment, board)
        return frame
    }

    private fun addPresents(frame: GlassFrame, top: Float, time: Double) {
        val upperLanding = time - UPPER_START - FALL_DURATION
        var shake = 3.5f * settle(time - FALL_DURATION, period = 0.36, damping = 5.0)
        // The lower box shakes again under the upper one
        if (time >= UPPER_START + FALL_DURATION) {
            shake -=
                1.6f * settle(upperLanding, period = 0.3, damping = 6.0)
        }
        val lowerPlace = LOWER_PLACE + Vec3(0f, getDrop(top - GROUND.position.y, time), 0f)
        val ground = GROUND.placing(GlassPose(lowerPlace, yaw = LOWER_YAW, roll = shake))
        lower.addTo(frame, ground)
        if (time <= UPPER_START) return

        val height = lower.height + getDrop(top - ground.position.y, time - UPPER_START)
        val roll = 4 * settle(upperLanding, period = 0.34, damping = 6.0)
        val pose = ground.placing(
            GlassPose(Vec3(UPPER_SHIFT.x, height, UPPER_SHIFT.y), yaw = UPPER_YAW, roll = roll)
        )
        upper.addTo(frame, pose)
        val bowPlace = Vec3(0f, upper.height + RIBBON_LIFT * UPPER_SIZE.x, 0f)
        val bowPose = pose.placing(GlassPose(bowPlace, scale = BOW_SIZE * UPPER_SIZE.x))
        frame.add(GlassBody(bow, bowPose, GlassTint.PEARL, GlassSurface.PEARL))
    }

    /** How far over its place a box is [elapsed] seconds after it has started to fall from [height]. */
    private fun getDrop(height: Float, elapsed: Double): Float {
        val share = min(1.0, elapsed / FALL_DURATION).toFloat()
        return height * (1 - share * share)
    }

    /** The snow that the lower box throws up [elapsed] seconds after its landing. */
    private fun addSplash(frame: GlassFrame, elapsed: Double) {
        if (elapsed <= 0 || elapsed >= SPLASH_DURATION) return
        val share = (elapsed / SPLASH_DURATION).toFloat()
        frame.add(
            List(SPLASH_COUNT) { index ->
                val across = 2 * (index + 0.5f) / SPLASH_COUNT - 1
                val vigor = 0.6f + 0.4f * sin(index * 2.4f)
                val place = Vec3(
                    across * (110 + 80 * share),
                    24 + 4 * share * (1 - share) * 90 * vigor,
                    80f
                )
                GlassLight(
                    GlassLight.Kind.DOT,
                    GROUND.point(place),
                    size = (7 + 7 * vigor) * (1 - share),
                    opacity = 0.9f
                )
            }
        )
    }

    /**
     * A closed box in [foil] with a ribbon, one wide in its meshes, as the print of the foil is made for that. `size`
     * is that of the box without its lid, in points.
     */
    private class Present(size: Vec3, private val foil: GlassTint) {
        /** How high the top of its lid is, in points. */
        val height = size.y + WALL * size.x
        private val width = size.x
        private val box: GlassMesh
        private val lid: GlassMesh

        /** The parts of the ribbon in the box's and in the lid's own space. */
        private val boxRibbon: List<Pair<GlassMesh, GlassPose>>
        private val lidRibbon: List<Pair<GlassMesh, GlassPose>>

        init {
            val boxSize = size / size.x
            val lidSize = Vec3(1 + 2 * LID_REACH, LID_HEIGHT, boxSize.z + 2 * LID_REACH)
            box = makeOpenBox(boxSize)
            lid = makeOpenBox(lidSize)
            boxRibbon = makeRibbon(boxSize, isLid = false)
            lidRibbon = makeRibbon(lidSize, isLid = true)
        }

        /** Adds the box with its bottom at [pose]. */
        fun addTo(frame: GlassFrame, pose: GlassPose) {
            val foot = pose.placing(GlassPose(scale = width))
            // The lid is a box turned over
            val top = pose.placing(GlassPose(Vec3(0f, height, 0f), roll = 180f, scale = width))
            frame.add(GlassBody(box, foot, foil, GlassSurface.WRAPPING))
            frame.add(GlassBody(lid, top, foil, GlassSurface.WRAPPING))
            addRibbon(frame, boxRibbon, foot)
            addRibbon(frame, lidRibbon, top)
        }

        private fun addRibbon(
            frame: GlassFrame,
            ribbon: List<Pair<GlassMesh, GlassPose>>,
            pose: GlassPose
        ) {
            for ((mesh, place) in ribbon) {
                frame.add(GlassBody(mesh, pose.placing(place), GlassTint.PEARL, GlassSurface.PEARL))
            }
        }
    }
}

/** What confetti comes down on at a [place] of the ground, x and z. */
private fun getFloor(place: Vec2): YearRecapConfetti.Floor {
    val middle = Vec2(LOWER_PLACE.x, LOWER_PLACE.z)
    if (isOver(place, UPPER_SIZE, LEDGE_MARGIN, middle + UPPER_SHIFT, LOWER_YAW + UPPER_YAW)) {
        return YearRecapConfetti.Floor.Blocked
    }
    if (isOver(place, LOWER_SIZE, -LEDGE_MARGIN, middle, LOWER_YAW)) {
        return YearRecapConfetti.Floor.Height(
            LOWER_PLACE.y + LOWER_SIZE.y + (WALL + RIBBON_LIFT) * LOWER_SIZE.x
        )
    }
    if (isOver(place, LOWER_SIZE, LEDGE_MARGIN, middle, LOWER_YAW) ||
        YearRecapCandyCane.covers(place)
    ) {
        return YearRecapConfetti.Floor.Blocked
    }
    return BANK.getHeight(place)?.let { YearRecapConfetti.Floor.Height(it) }
        ?: YearRecapConfetti.Floor.None
}

/**
 * Whether a [place] is over the lid of a box of [size] or no farther than [margin] from it. The box stands on [middle]
 * and is turned by [yaw].
 */
private fun isOver(place: Vec2, size: Vec3, margin: Float, middle: Vec2, yaw: Float): Boolean {
    val angle = yaw * PI_F / 180
    val way = place - middle
    val reach = Vec2(size.x, size.z) / 2f + LID_REACH * size.x + margin
    val turned = Vec2(
        cos(angle) * way.x - sin(angle) * way.y,
        sin(angle) * way.x + cos(angle) * way.y
    )
    return abs(turned.x) < reach.x && abs(turned.y) < reach.y
}

/** A box of [size] without a top, standing on the origin. */
private fun makeOpenBox(size: Vec3): GlassMesh {
    val edge = 0.004f
    val rim = WALL / 2
    // How far inside the box's outline and how high each ring is: up the outer side, over the rim and down to the inner
    // bottom
    val section = buildList {
        add(Vec2(0.45f * size.z, 0f))
        add(Vec2(2 * edge, 0f))
        add(Vec2(0f, 2 * edge))
        add(Vec2(0f, 4 * edge))
        add(Vec2(0f, size.y - 2 * rim))
        for (step in 0..8) {
            val angle = step / 8f * PI_F
            add(Vec2(rim * (1 - cos(angle)), size.y - rim + rim * sin(angle)))
        }
        add(Vec2(WALL, size.y - 2 * rim))
        add(Vec2(WALL, WALL + 2 * edge))
        add(Vec2(WALL + 2 * edge, WALL))
        add(Vec2(0.45f * size.z, WALL))
    }
    return GlassMesh.surface(
        section.map { ring ->
            makeRoundRectangle(
                width = size.x - 2 * ring.x,
                depth = size.z - 2 * ring.x,
                corner = max(0.002f, CORNER - ring.x)
            ).map { Vec3(it.x, ring.y, it.y) }
        }
    )
}

/** A rectangle with round corners from the right end of the front around to the right, as points of x and z. */
private fun makeRoundRectangle(width: Float, depth: Float, corner: Float): List<Vec2> {
    val half = Vec2(width, depth) / 2f - corner
    return CORNER_SIDES.flatMapIndexed { index, side ->
        (0..CORNER_STEPS).map { step ->
            val angle = (index + step.toFloat() / CORNER_STEPS) * PI_F / 2
            half * side + Vec2(sin(angle), cos(angle)) * corner
        }
    }
}

/** The ribbon over the walls of an open box of [size], and under its bottom where that is the top of a lid. */
private fun makeRibbon(size: Vec3, isLid: Boolean): List<Pair<GlassMesh, GlassPose>> {
    val depth = WALL + 2 * RIBBON_LIFT
    val rim = 0.45f * depth

    fun makeStrip(length: Float) =
        GlassMesh.slab(Vec3(RIBBON_WIDTH, length, depth), corner = rim, rim = rim)

    val upright = makeStrip(size.y + 2 * RIBBON_LIFT)
    val reach = Vec2(size.x, size.z) / 2f - WALL / 2
    val walls = listOf(
        upright to GlassPose(Vec3(0f, size.y / 2, reach.y)),
        upright to GlassPose(Vec3(0f, size.y / 2, -reach.y)),
        upright to GlassPose(Vec3(reach.x, size.y / 2, 0f), yaw = 90f),
        upright to GlassPose(Vec3(-reach.x, size.y / 2, 0f), yaw = 90f)
    )
    if (!isLid) return walls
    val lying = GlassPose(Vec3(0f, WALL / 2, 0f), pitch = 90f)
    val turned = lying.copy(rotation = Quat.around(Vec3.UP, PI_F / 2) * lying.rotation)
    return walls + listOf(
        makeStrip(size.z + 2 * RIBBON_LIFT) to lying,
        makeStrip(size.x + 2 * RIBBON_LIFT) to turned
    )
}
