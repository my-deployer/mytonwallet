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
import io.mywallet.uihome.yearRecap.glass.GlassOutline
import io.mywallet.uihome.yearRecap.glass.GlassPose
import io.mywallet.uihome.yearRecap.glass.GlassSnowbank
import io.mywallet.uihome.yearRecap.glass.GlassSnowcap
import io.mywallet.uihome.yearRecap.glass.GlassSurface
import io.mywallet.uihome.yearRecap.glass.GlassTap
import io.mywallet.uihome.yearRecap.glass.GlassTint
import io.mywallet.uihome.yearRecap.glass.GlassTypesetter
import io.mywallet.uihome.yearRecap.glass.PI_F
import io.mywallet.uihome.yearRecap.glass.Vec2
import io.mywallet.uihome.yearRecap.glass.Vec3
import io.mywallet.uihome.yearRecap.glass.addBackdrop
import io.mywallet.uihome.yearRecap.glass.addSnowfall
import io.mywallet.uihome.yearRecap.glass.addTurnable
import io.mywallet.uihome.yearRecap.glass.clamp
import io.mywallet.uihome.yearRecap.glass.distance
import io.mywallet.uihome.yearRecap.glass.dot
import io.mywallet.uihome.yearRecap.glass.mix
import io.mywallet.uihome.yearRecap.glass.normalize
import io.mywallet.uihome.yearRecap.glass.plate
import io.mywallet.uihome.yearRecap.glass.settle
import io.mywallet.uihome.yearRecap.glass.smoothstep
import io.mywallet.uihome.yearRecap.glass.sticks
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/** How far above the screen everything falls from. */
private const val DROP_MARGIN = 40f

/** The middle of the snow, which the viewer looks at from a little above. */
private val GROUND = GlassPose(Vec3(0f, -101f, 0f), pitch = 11f)

/** The large star stands on the two swells in the back, and the small ones lie on the four in front of them. */
private val BANK = GlassSnowbank(
    swells = listOf(
        GlassSnowbank.Swell(Vec2(-58f, -22f), Vec2(104f, 50f), 16f),
        GlassSnowbank.Swell(Vec2(74f, -20f), Vec2(88f, 48f), 26f),
        GlassSnowbank.Swell(Vec2(-100f, 32f), Vec2(70f, 53f), 23f),
        GlassSnowbank.Swell(Vec2(0f, 52f), Vec2(53f, 43f), 20.5f),
        GlassSnowbank.Swell(Vec2(84f, 43f), Vec2(49f, 43f), 22f),
        GlassSnowbank.Swell(Vec2(135f, 6f), Vec2(43f, 44f), 18f)
    )
)

private val GOLD = GlassTint(Vec3(1f, 0.72f, 0.09f), Vec3(1f, 0.70f, 0.08f), Vec3(1f, 0.70f, 0.08f))
private val HALO = Vec3(1f, 0.80f, 0.27f)

/**
 * The large star: its size, where the snow holds it, how far above that place its middle is and how it is turned, in
 * degrees.
 */
private const val STAR_RADIUS = 166f
private val STAR_FOOT = Vec3(0f, 0f, -14f)
private const val STAR_HEIGHT = 146f
private const val STAR_ROLL = 7f
private const val STAR_YAW = -16f
private const val STAR_FALL = 0.42

/** How hard the large star lands. */
private const val LANDING_STRENGTH = 0.85f

/** How thick the snow on it is, in points, and how steep a side it stays on, from 0 to 1. */
private const val STAR_SNOW = 11f
private const val STAR_SNOW_STEEPNESS = 0.30f

/**
 * The size of a star in its mesh. The points along a mesh's border are always as far apart, so a large one has rounder
 * corners.
 */
private const val MESH_RADIUS = 200f

/** In shares of that: how far out its tips and its notches would be if they were sharp, and how round they are. */
private const val TIP_REACH = 1.26f
private const val TIP_RADIUS = 0.16f
private const val NOTCH_REACH = 0.56f
private const val NOTCH_RADIUS = 0.08f

/**
 * The corners of the narrowing cut that the notch under the left arm runs on into, as in the sign of Telegram Stars,
 * and the number of that notch.
 */
private val CUT = listOf(
    YearRecapStarCorner(Vec2(-0.62f, -0.05f), 0.26f),
    YearRecapStarCorner(Vec2(0.16f, 0.06f), 0.024f),
    YearRecapStarCorner(Vec2(-0.55f, -0.31f), 0.26f)
)
private const val CUT_CORNER = 3

/** How far the straight lines that a round corner is made of are from its arc, in the points of the mesh. */
private const val ARC_FLATNESS = 0.02f

/** Where its flat face starts and half its thickness. */
private const val MESH_BEVEL = 0.10f
private const val MESH_THICKNESS = 0.17f

/**
 * How far the paper plane stands out of the star, and the tips of the star that it does not have: the top and the right
 * foot.
 */
private const val PLANE_HEIGHT = 0.018f
private val TIPS_BEHIND_PLANE = setOf(0, 6)

/**
 * The sprinkles on the large star's face, in shares of its size: how long they are without their round ends, half their
 * thickness, and how far their middle lines are from one another, from the outline of what they lie on and from the
 * plane beside it.
 */
private const val SPRINKLE_LENGTH = 0.048f
private const val SPRINKLE_RADIUS = 0.019f
private const val SPRINKLE_GAP = 0.065f
private const val SPRINKLE_MARGIN = 0.085f
private const val SPRINKLE_PLANE_MARGIN = 0.035f

/**
 * How far from the plane's edge over the right foot none lies on the plane, which slopes down there. That edge goes
 * from the notch between the feet to the one over the right foot.
 */
private const val SPRINKLE_SLOPE = 0.13f
private val SLOPE_START = getStarCorner(5).place
private val SLOPE_END = getStarCorner(7).place

/** The lowest place for the middle of one, over the stars that stand before its feet. */
private const val SPRINKLE_BOTTOM = -0.62f
private val SPRINKLE_TINTS = listOf(
    Vec3(1f, 0.42f, 0.66f),
    Vec3(1f, 1f, 1f),
    Vec3(0.16f, 0.56f, 1f),
    Vec3(0.30f, 0.86f, 0.62f),
    Vec3(0.98f, 0.24f, 0.26f),
    Vec3(0.66f, 0.46f, 1f)
).map { GlassTint(it, it, it) }

/**
 * How many places for a sprinkle are tried. The multiples of the steps, without what is before the point, fill a cube
 * evenly.
 */
private const val SPRINKLE_TRIES = 1200
private val SEED_STEPS = Vec3(0.81917f, 0.67104f, 0.54970f)

/** The snow flying up from under the large star. */
private const val SPLASH_COUNT = 22
private const val SPLASH_DURATION = 0.75

/** The stars around it. */
private val PILE = listOf(
    YearRecapPiledStar(Vec2(-80f, 66f), 5f, 24f, 14f, -46f, -12f),
    YearRecapPiledStar(Vec2(73f, 70f), 3f, 23f, -10f, -50f, -12f),
    YearRecapPiledStar(Vec2(-6f, 72f), 5f, 23f, 6f, -52f, 8f),
    YearRecapPiledStar(Vec2(-132f, 46f), 9f, 20f, 30f, -40f, 34f),
    YearRecapPiledStar(Vec2(132f, 28f), 7f, 20f, -26f, -36f, 10f)
)
private const val PILE_START = 0.45
private const val PILE_INTERVAL = 0.09
private const val PILE_FALL = 0.45

/** How much nearer to the viewer they start, so that they pass the large one. */
private const val PILE_APPROACH = 90f

/** The stars that keep falling behind the snow. */
private val SHOWER = listOf(
    YearRecapShowerStar(-132f, 13f, 0.0),
    YearRecapShowerStar(118f, 15f, 0.05),
    YearRecapShowerStar(-52f, 11f, 0.12),
    YearRecapShowerStar(70f, 12f, 0.18),
    YearRecapShowerStar(164f, 11f, 0.25),
    YearRecapShowerStar(-166f, 14f, 0.30),
    YearRecapShowerStar(14f, 12f, 0.36),
    YearRecapShowerStar(-98f, 11f, 0.43),
    YearRecapShowerStar(134f, 13f, 0.49),
    YearRecapShowerStar(-22f, 12f, 0.56)
)
private const val SHOWER_START = 1.3
private const val SHOWER_PERIOD = 6.5
private const val SHOWER_DEPTH = -110f

/** A corner of a star's outline before it is rounded, in shares of the star's size. */
private class YearRecapStarCorner(val place: Vec2, val radius: Float)

/** Where on the snow a star lies, how far over it, how large it is and how it is turned, in degrees. */
private class YearRecapPiledStar(
    val place: Vec2,
    val lift: Float,
    val radius: Float,
    val yaw: Float,
    val pitch: Float,
    val roll: Float
)

/** How far to the side a star falls, how large it is and the share of the way it starts at. */
private class YearRecapShowerStar(val x: Float, val radius: Float, val phase: Double)

/**
 * The number of Telegram Stars under a large golden star with sprinkles, which has fallen into the snow with smaller
 * ones around it.
 *
 * [title] is over the number and the mark [unit] before it, and [format] makes the text of [count] and of the numbers
 * it counts up through.
 */
internal class YearRecapStarsArtwork(
    typesetter: GlassTypesetter,
    title: String,
    count: Int,
    unit: Bitmap?,
    format: (Int) -> String
) : GlassArtwork {
    /** A star and the paper plane that stands out of it. */
    private val bodies: List<GlassMesh>
    private val snow: GlassMesh

    /** A mesh for each color. */
    private val sprinkles: List<GlassMesh>
    private val bank = BANK.makeMesh()

    /** How high over the ground the stars around the large one lie. */
    private val pileHeights = PILE.map { (BANK.getHeight(it.place) ?: 0f) + it.lift }
    private val number =
        GlassCounter(typesetter, title, count.toDouble(), isAmount = false, unit = unit) {
            format(it.roundToInt())
        }

    override val taps = number.taps + GlassTap(STAR_FALL, GlassTap.Feel.LANDING, LANDING_STRENGTH)

    init {
        val outline = makeStarOutline()
        val planeOutline = makeStarOutline(TIPS_BEHIND_PLANE)
        bodies = listOf(
            GlassMesh.plate(
                outline,
                bevel = MESH_BEVEL * MESH_RADIUS,
                thickness =
                    MESH_THICKNESS * MESH_RADIUS
            ),
            GlassMesh.plate(
                planeOutline,
                bevel = MESH_BEVEL * MESH_RADIUS,
                thickness = (MESH_THICKNESS + PLANE_HEIGHT) * MESH_RADIUS
            )
        )
        snow = GlassSnowcap.makeMesh(
            outline,
            depth = MESH_THICKNESS * MESH_RADIUS,
            thickness = STAR_SNOW * MESH_RADIUS / STAR_RADIUS,
            steepness = STAR_SNOW_STEEPNESS
        )
        sprinkles = makeSprinkleLines(outline[0], planeOutline[0]).map {
            GlassMesh.sticks(it, SPRINKLE_RADIUS * MESH_RADIUS)
        }
    }

    override fun makeFrame(moment: GlassMoment, board: GlassBoard): GlassFrame {
        val frame = GlassFrame()
        frame.addBackdrop(moment, board.screen)
        val top = board.screen.maxY + DROP_MARGIN
        addShower(frame, top, moment)
        frame.addTurnable(GROUND, moment) { turnable ->
            val bankPose = GROUND.placing(GlassPose(scale = moment.spring(0.0)))
            turnable.add(GlassBody(bank, bankPose, GlassTint.SNOW, GlassSurface.SNOW))
            addStar(turnable, top, moment)
            for (index in PILE.indices) addPiled(turnable, index, top, moment)
        }
        frame.addSnowfall(moment, board.screen)
        number.addTo(frame, moment, board)
        return frame
    }

    private fun addStar(frame: GlassFrame, top: Float, moment: GlassMoment) {
        val fall = min(1.0, max(0.0, moment.time / STAR_FALL))
        val elapsed = moment.time - STAR_FALL
        val foot = GROUND.placing(
            GlassPose(
                STAR_FOOT + Vec3(0f, (top + STAR_RADIUS) * (1 - fall * fall).toFloat(), 0f),
                roll =
                    STAR_ROLL + 6 * settle(elapsed, period = 1.1, damping = 3.2) +
                        0.8f * moment.sway(5.6)
            )
        )
        val pose = foot.placing(
            GlassPose(
                Vec3(0f, STAR_HEIGHT, 0f),
                yaw = STAR_YAW + 5 * moment.sway(6.8),
                scale = STAR_RADIUS / MESH_RADIUS
            )
        )
        val light = moment.progress(STAR_FALL, 0.8)
        frame.add(
            GlassLight(
                GlassLight.Kind.GLOW,
                foot.point(Vec3(0f, STAR_HEIGHT, -90f)),
                size = 3.1f * STAR_RADIUS * light,
                color = HALO,
                opacity = 0.30f + 0.04f * moment.sway(3.8)
            )
        )
        addBodies(frame, pose)
        frame.add(GlassBody(snow, pose, GlassTint.SNOW, GlassSurface.SNOW))
        for (index in sprinkles.indices) {
            frame.add(GlassBody(sprinkles[index], pose, SPRINKLE_TINTS[index], GlassSurface.ENAMEL))
        }
        addSplash(frame, elapsed)
    }

    /** The snow that the large star throws up [elapsed] seconds after its landing. */
    private fun addSplash(frame: GlassFrame, elapsed: Double) {
        if (elapsed <= 0 || elapsed >= SPLASH_DURATION) return
        val share = (elapsed / SPLASH_DURATION).toFloat()
        frame.add(
            List(SPLASH_COUNT) { index ->
                val across = 2 * (index + 0.5f) / SPLASH_COUNT - 1
                val vigor = 0.6f + 0.4f * sin(index * 2.4f)
                val place = Vec3(
                    across * (90 + 95 * share),
                    24 + 4 * share * (1 - share) * 105 * vigor,
                    40f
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

    private fun addPiled(frame: GlassFrame, index: Int, top: Float, moment: GlassMoment) {
        val look = PILE[index]
        val start = PILE_START + PILE_INTERVAL * index
        val side = if (index % 2 == 0) 1f else -1f
        val fall = min(1.0, max(0.0, (moment.time - start) / PILE_FALL))
        val elapsed = moment.time - start - PILE_FALL
        if (fall <= 0) return
        val away = (1 - fall * fall).toFloat()
        val rocking = 10 * settle(elapsed, period = 0.6, damping = 6.0)
        val height = pileHeights[index] + (top - GROUND.position.y) * away
        val pose = GROUND.placing(
            GlassPose(
                Vec3(look.place.x, height, look.place.y + PILE_APPROACH * away),
                yaw = look.yaw + side * 60 * away,
                pitch = look.pitch + rocking,
                roll = look.roll + side * 120 * away,
                scale = look.radius / MESH_RADIUS
            )
        )
        addBodies(frame, pose)
    }

    private fun addShower(frame: GlassFrame, top: Float, moment: GlassMoment) {
        val bottom = GROUND.position.y - 10
        for (index in SHOWER.indices) {
            val look = SHOWER[index]
            val way = (moment.time - SHOWER_START) / SHOWER_PERIOD - look.phase
            if (way <= 0) continue
            val share = (way % 1).toFloat()
            val pose = GlassPose(
                Vec3(
                    look.x + 6 * moment.sway(3.3, look.phase),
                    mix(top, bottom, share),
                    SHOWER_DEPTH
                ),
                yaw = 50 * moment.sway(3.1, look.phase),
                pitch = 14f,
                roll = (if (index % 2 == 0) 220 else -220) * way.toFloat(),
                scale = look.radius / MESH_RADIUS * (1 - smoothstep(0.93f, 1f, share))
            )
            addBodies(frame, pose)
        }
    }

    private fun addBodies(frame: GlassFrame, pose: GlassPose) {
        for (mesh in bodies) frame.add(GlassBody(mesh, pose, GOLD, GlassSurface.ENAMEL))
    }
}

/**
 * The outline of the sign of Telegram Stars around the origin. Where it has no tip, it goes straight from notch to
 * notch.
 */
private fun makeStarOutline(missingTips: Set<Int> = emptySet()): GlassOutline {
    val corners = (0 until 10).filter { it !in missingTips }
        .flatMap { if (it == CUT_CORNER) CUT else listOf(getStarCorner(it)) }
    val points = corners.map { it.place * MESH_RADIUS }
    val line = arrayListOf((points[points.size - 1] + points[0]) / 2f)
    corners.forEachIndexed { index, corner ->
        val before = points[(index + points.size - 1) % points.size]
        val after = points[(index + 1) % points.size]
        line.addAll(roundCorner(before, points[index], after, corner.radius * MESH_RADIUS))
    }
    return listOf(line)
}

/** The corners go from the top counter-clockwise, every other one a notch. */
private fun getStarCorner(index: Int): YearRecapStarCorner {
    val angle = (0.5f + index / 5f) * PI_F
    val way = Vec2(cos(angle), sin(angle))
    return if (index % 2 == 0) {
        YearRecapStarCorner(way * TIP_REACH, TIP_RADIUS)
    } else {
        YearRecapStarCorner(way * NOTCH_REACH, NOTCH_RADIUS)
    }
}

/** The arc of [radius] that touches both sides of a [corner], from the side of [before] to that of [after]. */
private fun roundCorner(before: Vec2, corner: Vec2, after: Vec2, radius: Float): List<Vec2> {
    val toBefore = normalize(before - corner)
    val toAfter = normalize(after - corner)
    val halfAngle = acos(dot(toBefore, toAfter)) / 2
    val middle = corner + normalize(toBefore + toAfter) * (radius / sin(halfAngle))
    val reach = radius / tan(halfAngle)
    val start = corner + toBefore * reach - middle
    val end = corner + toAfter * reach - middle
    val angle = atan2(start.x * end.y - start.y * end.x, dot(start, end))
    val steps = ceil(abs(angle) / (2 * acos(1 - ARC_FLATNESS / radius))).toInt()
    return List(steps + 1) { step ->
        val turn = angle * step / steps
        middle +
            Vec2(
                start.x * cos(turn) - start.y * sin(turn),
                start.x * sin(turn) + start.y * cos(turn)
            )
    }
}

/**
 * Where sprinkles of each color lie on the face of a star and of the plane that stands out of it, none touching another
 * or an edge. [star] and [plane] are the borders of the two.
 */
private fun makeSprinkleLines(star: List<Vec2>, plane: List<Vec2>): List<List<Pair<Vec3, Vec3>>> {
    // Each sprinkle is one end of its line, the middle and the other end
    val sprinkles = List(SPRINKLE_TINTS.size) { ArrayList<List<Vec2>>() }
    for (index in 1..SPRINKLE_TRIES) {
        val middle =
            Vec2(getFraction(SEED_STEPS.x * index), getFraction(SEED_STEPS.y * index)) * 2f - 1f
        if (middle.y <= SPRINKLE_BOTTOM) continue
        val angle = getFraction(SEED_STEPS.z * index) * PI_F
        val half = Vec2(cos(angle), sin(angle)) * SPRINKLE_LENGTH / 2f
        val points = listOf(middle - half, middle, middle + half)
        if (!isFree(points, sprinkles) || !isOnFace(points, star, plane)) continue
        // Each gets the color whose nearest sprinkle is the farthest
        val color = sprinkles.maxBy { others ->
            others.minOfOrNull { distance(it[1], middle) } ?: Float.POSITIVE_INFINITY
        }
        color.add(points)
    }
    return sprinkles.map { color ->
        color.filter { !isOnSlope(it[1]) }.map {
            placeOnFace(it[0], plane) to
                placeOnFace(it[2], plane)
        }
    }
}

/** Whether all [points] are far enough from the [sprinkles] that lie already. */
private fun isFree(points: List<Vec2>, sprinkles: List<List<List<Vec2>>>): Boolean {
    for (color in sprinkles) {
        for (other in color) {
            for (place in other) {
                for (point in points) {
                    val x = point.x - place.x
                    val y = point.y - place.y
                    if (sqrt(x * x + y * y) <= SPRINKLE_GAP) return false
                }
            }
        }
    }
    return true
}

/** Whether all [points] lie on the plane or all on the rest of the star, far enough from the edges. */
private fun isOnFace(points: List<Vec2>, star: List<Vec2>, plane: List<Vec2>) =
    points.all { getDepth(it, plane) > SPRINKLE_MARGIN } ||
        points.all {
            getDepth(it, plane) < -SPRINKLE_PLANE_MARGIN &&
                getDepth(it, star) > SPRINKLE_MARGIN
        }

/** Whether a [point] of the plane is where that slopes down to the star. */
private fun isOnSlope(point: Vec2): Boolean {
    val way = normalize(SLOPE_END - SLOPE_START)
    val place = point - SLOPE_START
    val height = way.x * place.y - way.y * place.x
    return place.x in 0f..SLOPE_END.x && height >= 0 && height < SPRINKLE_SLOPE
}

/** The place of a sprinkle's [point] in the mesh. */
private fun placeOnFace(point: Vec2, plane: List<Vec2>): Vec3 {
    val lift = if (getDepth(point, plane) > 0) PLANE_HEIGHT else 0f
    return Vec3(point, MESH_THICKNESS + lift + 0.6f * SPRINKLE_RADIUS) * MESH_RADIUS
}

/** How far inside a [border] of the mesh a [point] is, in shares of its size as the point, and below 0 outside. */
private fun getDepth(point: Vec2, border: List<Vec2>): Float {
    val pointX = point.x * MESH_RADIUS
    val pointY = point.y * MESH_RADIUS
    var square = Float.POSITIVE_INFINITY
    var isInside = false
    var from = border[border.size - 1]
    for (index in border.indices) {
        val to = border[index]
        val wayX = to.x - from.x
        val wayY = to.y - from.y
        val x = pointX - from.x
        val y = pointY - from.y
        val share = clamp((x * wayX + y * wayY) / max(wayX * wayX + wayY * wayY, 1e-12f), 0f, 1f)
        val awayX = x - wayX * share
        val awayY = y - wayY * share
        square = min(square, awayX * awayX + awayY * awayY)
        if ((from.y <= pointY) != (to.y <= pointY) && x < wayX * y / wayY) isInside = !isInside
        from = to
    }
    val depth = sqrt(square) / MESH_RADIUS
    return if (isInside) depth else -depth
}

private fun getFraction(value: Float) = value - floor(value)
