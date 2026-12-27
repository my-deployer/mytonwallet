package io.mywallet.uihome.yearRecap.artwork

import io.mywallet.uihome.yearRecap.glass.GlassBody
import io.mywallet.uihome.yearRecap.glass.GlassFrame
import io.mywallet.uihome.yearRecap.glass.GlassMesh
import io.mywallet.uihome.yearRecap.glass.GlassPose
import io.mywallet.uihome.yearRecap.glass.GlassSurface
import io.mywallet.uihome.yearRecap.glass.GlassTint
import io.mywallet.uihome.yearRecap.glass.PI_F
import io.mywallet.uihome.yearRecap.glass.Quat
import io.mywallet.uihome.yearRecap.glass.Vec2
import io.mywallet.uihome.yearRecap.glass.Vec3
import io.mywallet.uihome.yearRecap.glass.mix
import io.mywallet.uihome.yearRecap.glass.normalize
import io.mywallet.uihome.yearRecap.glass.sheet
import io.mywallet.uihome.yearRecap.glass.smoothstep
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.pow
import kotlin.math.sin

private const val PIECE_COUNT = 330

/**
 * When the pieces come in from above, in seconds of the page: those from before it are in the air as it opens. The
 * shower then starts over, for as long as the page is open.
 */
private const val SHOWER_START = -7f
private const val SHOWER_END = 6f

/** How high over the ground the pieces start, above the screen. */
private const val START_HEIGHT = 585f

/** How far to each side they fall, and how far from the viewer and to them. */
private const val WIDTH = 212f
private val DEPTHS = Vec2(-150f, 100f)

/** Where the pieces fall that would hit the boxes: behind them, or every third one in front of them. */
private const val DETOUR_BEHIND = -150f
private const val DETOUR_FRONT = 114f

/** In points a second. */
private val FALL_SPEED = Vec2(82f, 150f)

/**
 * How far the air carries a piece to the sides and to the viewer, and how high over its landing place it does so in
 * full.
 */
private val FLUTTER = Vec2(12f, 7f)
private const val FLUTTER_HEIGHT = 160f

/** In radians a second. */
private val SPIN = Vec2(2.6f, 5.4f)

/** How long before its landing a piece starts to turn flat. */
private const val SETTLING_DURATION = 0.3f

/** How high a piece lies over the snow, whose surface is uneven. */
private const val REST_HEIGHT = 2.5f

/** Nothing lies on the ground before the boxes stand on it. */
private const val FIRST_LANDING = 1f

/** Where a piece that misses the snow gets smaller and where it is gone. */
private const val VANISHING_START = -4f
private const val VANISHING_END = -40f

/** The colors of the box's print and gold. */
private val TINTS = listOf(
    GlassTint(Vec3(1f, 0.42f, 0.72f), Vec3(0.94f, 0.08f, 0.48f), Vec3(0.74f, 0.02f, 0.36f)),
    GlassTint(Vec3(0.42f, 0.95f, 0.94f), Vec3(0.04f, 0.66f, 0.74f), Vec3(0.02f, 0.46f, 0.56f)),
    GlassTint(Vec3(1f, 0.90f, 0.48f), Vec3(0.96f, 0.66f, 0.10f), Vec3(0.76f, 0.46f, 0.04f)),
    GlassTint(Vec3(0.82f, 0.62f, 1f), Vec3(0.52f, 0.22f, 0.96f), Vec3(0.36f, 0.10f, 0.76f)),
    GlassTint(Vec3(1f, 1f, 1f), Vec3(0.80f, 0.87f, 0.98f), Vec3(0.64f, 0.72f, 0.88f))
)

/** The lengths of a scrap of paper and of a curl, in points. */
private val SCRAP_SIZE = Vec2(9f, 13f)
private val CURL_SIZE = Vec2(17f, 23f)

/** In a scrap's lengths: half of its width and how far it is bent. */
private val SCRAP_SHAPE = Vec2(0.30f, 0.13f)

/** In a curl's lengths: half of its strip's width and the radius of its turns. */
private val CURL_SHAPE = Vec2(0.10f, 0.17f)
private const val CURL_TURNS = 1.6f
private const val THICKNESS = 0.024f

/** The multiples of these numbers, without what is before the point, fill a cube evenly. */
private val SEED_STEPS = Vec3(0.81917f, 0.67104f, 0.54970f)

/**
 * Scraps of paper and foil that tumble down from above on the [ground] all the time and stay where they land.
 * [getFloor] takes a place of the ground, x and z, and returns what is under it.
 */
internal class YearRecapConfetti(
    private val ground: GlassPose,
    private val getFloor: (Vec2) -> Floor
) {
    /** What is under a place of the ground. */
    sealed interface Floor {
        class Height(val value: Float) : Floor

        /** Something that confetti cannot lie on. */
        object Blocked : Floor

        object None : Floor
    }

    private val scrap = GlassMesh.sheet(rows = 8, sides = 12, thickness = THICKNESS) {
            across,
            along
        ->
        Vec3(SCRAP_SHAPE.x * across, along - 0.5f, SCRAP_SHAPE.y * (1 - (2 * along - 1).pow(2)))
    }
    private val curl = GlassMesh.sheet(rows = 44, sides = 10, thickness = THICKNESS) {
            across,
            along
        ->
        val angle = CURL_TURNS * 2 * PI_F * along
        Vec3(
            along - 0.5f + CURL_SHAPE.x * across,
            CURL_SHAPE.y * sin(angle),
            CURL_SHAPE.y * cos(angle)
        )
    }
    private val pieces = (0 until PIECE_COUNT).map { makePiece(it) }
        .filter { it.start + it.landing >= FIRST_LANDING }

    /** Adds the pieces at the [time] of the page. */
    fun addTo(frame: GlassFrame, time: Double) {
        for (piece in pieces) {
            val age = time.toFloat() - piece.start
            val again = age % (SHOWER_END - SHOWER_START)
            piece.getBody(age)?.let { frame.add(it) }
            // A piece that comes in again falls exactly onto itself, so those on the ground stay as many as they are
            if (again < age && again < piece.landing) piece.getBody(again)?.let { frame.add(it) }
        }
    }

    private fun makePiece(index: Int): Piece {
        val seed = getFraction(SEED_STEPS * (index + 1f))
        val other = getFraction(seed * 7.3f)
        val isCurl = index % 6 == 5
        val sizes = if (isCurl) CURL_SIZE else SCRAP_SIZE
        val spot = Vec2(WIDTH * (2 * seed.x - 1), mix(DEPTHS.x, DEPTHS.y, seed.y))
        val floor = getFloor(spot)
        val detour = if (index % 3 == 0) DETOUR_FRONT else DETOUR_BEHIND
        return Piece(
            ground = ground,
            mesh = if (isCurl) curl else scrap,
            tint = TINTS[(other.x * TINTS.size).toInt()],
            surface = if (isCurl || other.z < 0.4f) GlassSurface.BRASS else GlassSurface.PAINT,
            size = mix(sizes.x, sizes.y, other.z),
            start = mix(SHOWER_START, SHOWER_END, seed.z),
            spot = if (floor == Floor.Blocked) Vec2(spot.x, detour) else spot,
            fallSpeed = mix(FALL_SPEED.x, FALL_SPEED.y, other.y),
            phase = 2 * PI_F * other.x,
            spin = mix(SPIN.x, SPIN.y, other.x) * (if (other.y < 0.5f) 1 else -1),
            axis = normalize(Vec3(1f, 2 * other.y - 1, 2 * other.z - 1)),
            rest = GlassPose(
                yaw = 360 * other.y,
                pitch = if (isCurl) 0f else -90 + 20 * (other.z - 0.5f)
            ).rotation,
            floor = if (floor is Floor.Height) floor.value + REST_HEIGHT else null
        )
    }

    private class Piece(
        private val ground: GlassPose,
        private val mesh: GlassMesh,
        private val tint: GlassTint,
        private val surface: GlassSurface,
        private val size: Float,
        /** When it comes in for the first time, in seconds of the page. */
        val start: Float,
        /** The place it comes down on, x and z. */
        private val spot: Vec2,
        private val fallSpeed: Float,
        private val phase: Float,
        private val spin: Float,
        private val axis: Vec3,
        private val rest: Quat,
        /** How high it lies there, if there is anything to lie on. */
        private val floor: Float?
    ) {
        /** In seconds after its start. */
        val landing = if (floor == null) {
            Float.POSITIVE_INFINITY
        } else {
            (START_HEIGHT - floor) / fallSpeed
        }

        /** The piece once it lies, the same in all frames. */
        private val landedBody = if (floor == null) null else makeBody(landing)

        /** The piece at [age] seconds after it came in, unless it is out of sight. */
        fun getBody(age: Float) = if (age < landing) makeBody(age) else landedBody

        private fun makeBody(time: Float): GlassBody? {
            if (time <= 0) return null
            val place = getPlace(time)
            val visibleSize = size * smoothstep(VANISHING_END, VANISHING_START, place.y)
            if (visibleSize <= 0) return null
            val pose = ground.placing(GlassPose(place, getRotation(time), visibleSize))
            // The shadow of a piece in the air is too small to look like more than dirt
            return GlassBody(mesh, pose, tint, surface, castsShadow = time == landing)
        }

        private fun getPlace(time: Float): Vec3 {
            val height = START_HEIGHT - fallSpeed * time
            val flutter = smoothstep(0f, FLUTTER_HEIGHT, height - (floor ?: 0f))
            return Vec3(
                spot.x + flutter * FLUTTER.x * sin(2.3f * time + phase),
                height,
                spot.y + flutter * FLUTTER.y * sin(1.7f * time + 2 * phase)
            )
        }

        private fun getRotation(time: Float): Quat {
            val tumbling = Quat.around(axis, phase + spin * time)
            val settlingStart = landing - SETTLING_DURATION
            // One that never lands never turns flat
            if (time <= settlingStart) return tumbling
            return Quat.mix(tumbling, rest, smoothstep(settlingStart, landing, time))
        }
    }
}

private fun getFraction(vector: Vec3) =
    Vec3(vector.x - floor(vector.x), vector.y - floor(vector.y), vector.z - floor(vector.z))
