package io.mywallet.uihome.yearRecap.glass

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.withSign

/** What a surface of revolution goes around. */
internal enum class GlassAxis { Y, Z }

/** How many loops of a bow lie in a circle, how far they rise in radians, how long and how high they are. */
private class BowTier(val count: Int, val rise: Float, val length: Float, val height: Float)

/** From the lowest loops to the one in the middle. */
private val BOW_TIERS = listOf(
    BowTier(7, 0.20f, 0.52f, 0.17f),
    BowTier(5, 0.72f, 0.44f, 0.16f),
    BowTier(3, 1.18f, 0.34f, 0.13f),
    BowTier(1, 1.57f, 0.27f, 0.10f)
)

/** How far to each side of a point a bent mesh looks for the way its surface turns. */
private const val BEND_STEP = 0.1f

/** A surface of revolution through [profile], points of radius and height from the bottom of the axis to its top. */
internal fun GlassMesh.Companion.revolution(
    profile: List<Vec2>,
    axis: GlassAxis = GlassAxis.Y,
    segments: Int = 96
): GlassMesh {
    val turns = List(segments) { getWayAround(it, segments) }
    val rings = profile.mapIndexed { index, point ->
        val tangent = profile[min(index + 1, profile.lastIndex)] - profile[max(index - 1, 0)]
        val outward = if (point.x < 1e-4f) {
            Vec2(0f, if (index == 0) -1f else 1f)
        } else {
            normalize(Vec2(tangent.y, -tangent.x))
        }
        turns.map { GlassSpot(spin(point, it, axis), spin(outward, it, axis)) }
    }
    return GlassMeshBuilder().apply { addRings(rings) }.build()
}

/** The cosine and the sine of the angle that a [step] is at, when as many as [steps] go around. */
private fun getWayAround(step: Int, steps: Int): Vec2 {
    val angle = step.toFloat() / steps * 2 * PI_F
    return Vec2(cos(angle), sin(angle))
}

/**
 * Where a [point] of radius and height gets by a [turn] around the [axis]. As seen from the end of the axis it goes
 * counter-clockwise, and so the outside of a surface winds counter-clockwise too.
 */
private fun spin(point: Vec2, turn: Vec2, axis: GlassAxis) = when (axis) {
    GlassAxis.Y -> Vec3(point.x * turn.x, point.y, -point.x * turn.y)
    GlassAxis.Z -> Vec3(point.x * turn.x, point.x * turn.y, point.y)
}

/**
 * A surface around the y axis through [profile], points of radius and height from the bottom to the top, that [shape]
 * bends into waves, drips or scallops: it takes a point of the profile with the angle around the axis, from the front
 * to the right, and returns where the point goes. An end of the profile that stays on the axis closes the surface.
 */
internal fun GlassMesh.Companion.sculpture(
    profile: List<Vec2>,
    segments: Int = 160,
    shape: (Vec2, Float) -> Vec2
): GlassMesh = surface(
    profile.map { point ->
        List(segments) { segment ->
            val angle = segment.toFloat() / segments * 2 * PI_F
            val (radius, height) = shape(point, angle)
            Vec3(radius * sin(angle), height, radius * cos(angle))
        }
    }
)

/**
 * A surface through [rings] of the same number of points, from its foot to its top, which run around it from the front
 * to the right.
 */
internal fun GlassMesh.Companion.surface(rings: List<List<Vec3>>): GlassMesh =
    surfaces(listOf(rings))

/** Several surfaces, each through rings as those of [surface], all in one mesh. */
internal fun GlassMesh.Companion.surfaces(parts: List<List<List<Vec3>>>): GlassMesh {
    val builder = GlassMeshBuilder()
    for (rings in parts) builder.addRings(getSpots(rings))
    return builder.build()
}

/** The points of a [surface] with its outward normals there. */
private fun getSpots(rings: List<List<Vec3>>): List<List<GlassSpot>> =
    rings.mapIndexed { index, ring ->
        val below = rings[max(index - 1, 0)]
        val above = rings[min(index + 1, rings.lastIndex)]
        ring.mapIndexed { side, point ->
            val before = ring[(side + ring.size - 1) % ring.size]
            val after = ring[(side + 1) % ring.size]
            val aroundX = after.x - before.x
            val aroundY = after.y - before.y
            val aroundZ = after.z - before.z
            if (sqrt(aroundX * aroundX + aroundY * aroundY + aroundZ * aroundZ) > 1e-6f) {
                val upX = above[side].x - below[side].x
                val upY = above[side].y - below[side].y
                val upZ = above[side].z - below[side].z
                val x = aroundY * upZ - aroundZ * upY
                val y = aroundZ * upX - aroundX * upZ
                val z = aroundX * upY - aroundY * upX
                val length = sqrt(x * x + y * y + z * z)
                GlassSpot(point, Vec3(x / length, y / length, z / length))
            } else {
                GlassSpot(point, Vec3(0f, if (index == 0) -1f else 1f, 0f))
            }
        }
    }

/** A ball of radius 1. */
internal fun GlassMesh.Companion.ball(): GlassMesh {
    val profile = List(41) { step ->
        val angle = step / 40f * PI_F
        Vec2(sin(angle), -cos(angle))
    }
    return revolution(profile, segments = 72)
}

/** A round tube bent into a ring of radius 1 facing the viewer, [width] across the ring and [depth] along its axis. */
internal fun GlassMesh.Companion.ring(width: Float, depth: Float): GlassMesh {
    val middle = 1 - width / 2
    val sides = 32
    val segments = 128

    // Squared off a little, as a coin's lip is
    fun swell(value: Float) = (if (value < 0) -1 else 1) * abs(value).pow(0.72f)

    fun getSection(angle: Float) =
        Vec2(swell(cos(angle)) * width / 2, swell(sin(angle)) * depth / 2)

    val section = List(sides) { side ->
        // Offset by half a step, so that no point falls on the poles, where the section's slope is undefined
        val angle = -(side + 0.5f) / sides * 2 * PI_F
        val point = getSection(angle)
        val slope = getSection(angle + 0.02f) - getSection(angle - 0.02f)
        Vec2(middle + point.x, point.y) to normalize(Vec2(slope.y, -slope.x))
    }
    val rings = List(segments) { segment ->
        val turn = getWayAround(segment, segments)
        section.map { (point, normal) ->
            GlassSpot(spin(point, turn, GlassAxis.Z), spin(normal, turn, GlassAxis.Z))
        }
    }
    return GlassMeshBuilder().apply { addRings(rings, isLoop = true) }.build()
}

/** A cylinder of radius 1 and height 2 around the y axis, its rims rounded off by [rounding]. */
internal fun GlassMesh.Companion.cylinder(rounding: Float): GlassMesh {
    val rim = List(11) { step ->
        val angle = step / 10f * PI_F / 2
        Vec2(1 - rounding + rounding * sin(angle), -1 + rounding - rounding * cos(angle))
    }
    val bottom = listOf(Vec2(0f, -1f)) + rim
    return revolution(bottom + bottom.asReversed().map { Vec2(it.x, -it.y) })
}

/** A round tube of [radius] through [points], with round ends. */
internal fun GlassMesh.Companion.tube(
    points: List<Vec3>,
    radius: Float,
    sides: Int = 28
): GlassMesh {
    val last = points.lastIndex
    val tangents = points.indices.map {
        normalize(points[min(it + 1, last)] - points[max(it - 1, 0)])
    }
    // Each ring's frame is the one before it turned with the path, so the tube never twists
    var side = getTubeSide(tangents[0])
    val capSteps = 10
    val rings = ArrayList<List<GlassSpot>>(points.size + 2 * capSteps)
    points.forEachIndexed { index, point ->
        val tangent = tangents[index]
        side = normalize(side - tangent * dot(side, tangent))
        if (index == 0) {
            for (step in 0 until capSteps) {
                val angle = (1 - step.toFloat() / capSteps) * PI_F / 2
                rings.add(getTubeRing(point, side, tangent, -angle, radius, sides))
            }
        }
        rings.add(getTubeRing(point, side, tangent, 0f, radius, sides))
        if (index == last) {
            for (step in 1..capSteps) {
                val angle = step.toFloat() / capSteps * PI_F / 2
                rings.add(getTubeRing(point, side, tangent, angle, radius, sides))
            }
        }
    }
    return GlassMeshBuilder().apply { addRings(rings) }.build()
}

/**
 * A stripe that winds around a [tube] of [radius] through the same [points], which lie in the plane of x and y, and
 * over its round far end. It makes a turn every [pitch] and covers [share] of it.
 */
internal fun GlassMesh.Companion.stripe(
    points: List<Vec3>,
    radius: Float,
    pitch: Float,
    share: Float
): GlassMesh {
    val lengths = FloatArray(points.size)
    for (index in 1..points.lastIndex) {
        lengths[index] = lengths[index - 1] + distance(points[index - 1], points[index])
    }
    val whole = lengths.last()
    val end = whole + radius * PI_F / 2
    val sides = 28
    val columns = 6
    val builder = GlassMeshBuilder()

    fun addSpot(place: Float, turn: Float) {
        val along = min(max(0f, place), whole)
        val high = max(1, lengths.indexOfFirst { it >= along })
        val low = high - 1
        val point = mix(
            points[low],
            points[high],
            (along - lengths[low]) / (lengths[high] - lengths[low])
        )
        val tangent = normalize(points[min(high + 1, points.lastIndex)] - points[max(low - 1, 0)])
        val side = Vec3(tangent.y, -tangent.x, 0f)
        val cap = min(max(0f, place - whole) / radius, PI_F / 2)
        val normal =
            (side * cos(turn) + cross(tangent, side) * sin(turn)) * cos(cap) + tangent * sin(cap)
        // A little over the tube, so that it does not flicker
        builder.addVertex(point + normal * radius * 1.015f, normal)
    }

    val rows = ((end / pitch + share) * sides).toInt()
    for (row in 0..rows) {
        val turn = row.toFloat() / sides - share
        for (column in 0..columns) {
            addSpot(min(end, pitch * (turn + share * column / columns)), turn * 2 * PI_F)
        }
    }
    for (row in 0 until rows) {
        for (column in 0 until columns) {
            val a = row * (columns + 1) + column
            val b = a + columns + 1
            builder.addTriangle(a, b, a + 1)
            builder.addTriangle(b, b + 1, a + 1)
        }
    }
    return builder.build()
}

/** Straight sticks with round ends along [lines], all in one mesh. */
internal fun GlassMesh.Companion.sticks(lines: List<Pair<Vec3, Vec3>>, radius: Float): GlassMesh {
    val sides = 12
    val angles = List(5) { it / 4f * PI_F / 2 }
    val builder = GlassMeshBuilder()
    for ((from, to) in lines) {
        val tangent = normalize(to - from)
        val side = getTubeSide(tangent)
        builder.addRings(
            angles.asReversed().map { getTubeRing(from, side, tangent, -it, radius, sides) } +
                angles.map { getTubeRing(to, side, tangent, it, radius, sides) }
        )
    }
    return builder.build()
}

/** A way across a tube that goes along [tangent]. */
private fun getTubeSide(tangent: Vec3) =
    normalize(cross(tangent, if (abs(tangent.z) < 0.9f) Vec3.FRONT else Vec3.UP))

/** A tube's ring around [point], or one of its rounded end [angle] along from the rim toward the tip. */
private fun getTubeRing(
    point: Vec3,
    side: Vec3,
    tangent: Vec3,
    angle: Float,
    radius: Float,
    sides: Int
): List<GlassSpot> {
    val other = cross(tangent, side)
    return List(sides) { index ->
        val (cosine, sine) = getWayAround(index, sides)
        val normal = (side * cosine + other * sine) * cos(angle) + tangent * sin(angle)
        GlassSpot(point + normal * radius, normal)
    }
}

/**
 * A thin body with round edges around a bent sheet. [middle] takes how far across the sheet a place is, from -1 to 1,
 * and how far along it, from 0 to 1.
 */
internal fun GlassMesh.Companion.sheet(
    rows: Int,
    sides: Int,
    thickness: Float,
    middle: (across: Float, along: Float) -> Vec3
): GlassMesh = surface(
    List(rows + 1) { row ->
        // Closer to one another at both ends
        val turn = mix(0.02f, PI_F - 0.02f, row.toFloat() / rows)
        val along = (1 - cos(turn)) / 2
        List(sides) { side ->
            val angle = side.toFloat() / sides * 2 * PI_F
            val across = -cos(angle)
            val right =
                middle(min(1f, across + 0.01f), along) - middle(max(-1f, across - 0.01f), along)
            val ahead =
                middle(across, min(1f, along + 0.01f)) - middle(across, max(0f, along - 0.01f))
            val lift = abs(sin(angle) * sin(turn)).pow(0.4f).withSign(sin(angle))
            middle(across, along) + normalize(cross(right, ahead)) * lift * thickness / 2f
        }
    }
)

/** A bow of ribbon loops around the y axis, half as wide as 1 to each side. */
internal fun GlassMesh.Companion.bow(): GlassMesh = surfaces(
    BOW_TIERS.flatMapIndexed { index, tier -> List(tier.count) { getBowLoop(tier, index, it) } }
)

/** The rings of one loop of a bow. [index] is the number of its [tier], and [loop] is its own number there. */
private fun getBowLoop(tier: BowTier, index: Int, loop: Int): List<List<Vec3>> {
    val steps = 30
    val sides = 14
    val halfWidth = 0.105f
    val halfThickness = 0.007f
    val turn = (loop + 0.45f * index) / tier.count * 2 * PI_F + 0.3f
    val flat = Vec3(sin(turn), 0f, cos(turn))
    val way = flat * cos(tier.rise) + Vec3(0f, sin(tier.rise), 0f)
    val across = normalize(cross(Vec3.UP, flat))
    val up = cross(way, across)

    // The middle of the ribbon, which goes out along the way, turns around and comes back over itself
    fun getMiddle(angle: Float) = way * tier.length * (1 - cos(angle)) / 2f -
        up * tier.height * sin(angle) * sin(angle / 2).pow(1.3f)

    return List(steps + 1) { step ->
        val angle = mix(0.3f, 2 * PI_F - 0.3f, step.toFloat() / steps)
        val place = getMiddle(angle)
        val ahead = normalize(getMiddle(angle + 0.02f) - getMiddle(angle - 0.02f))
        val outward = cross(ahead, across)
        // Gathered where the loop is tied
        val width = halfWidth * mix(0.45f, 1f, smoothstep(0f, 0.55f, (1 - cos(angle)) / 2))
        List(sides) { side ->
            val (cosine, sine) = getWayAround(side, sides)
            val lift = abs(sine).pow(0.35f).withSign(sine)
            place + across * cosine * width + outward * lift * halfThickness
        }
    }
}

/**
 * This mesh with every point where [shape] takes it. The normals turn with the surface and keep their lengths.
 * It takes a mesh that still has its copies.
 */
internal fun GlassMesh.bent(shape: (Vec3) -> Vec3): GlassMesh {
    val old = checkNotNull(vertices) { "The copies of the mesh are freed" }
    val corners = checkNotNull(triangles) { "The copies of the mesh are freed" }
    val right = Vec3.RIGHT * BEND_STEP
    val up = Vec3.UP * BEND_STEP
    val front = Vec3.FRONT * BEND_STEP
    val data = FloatArray(old.limit())
    for (start in data.indices step GlassMesh.VERTEX_SIZE) {
        val place = Vec3(old[start], old[start + 1], old[start + 2])
        val normal = Vec3(old[start + 3], old[start + 4], old[start + 5])
        val x = shape(place + right) - shape(place - right)
        val y = shape(place + up) - shape(place - up)
        val z = shape(place + front) - shape(place - front)
        val turned = cross(y, z) * normal.x + cross(z, x) * normal.y + cross(x, y) * normal.z
        val point = shape(place)
        val outward = normalize(turned) * length(normal)
        data[start] = point.x
        data[start + 1] = point.y
        data[start + 2] = point.z
        data[start + 3] = outward.x
        data[start + 4] = outward.y
        data[start + 5] = outward.z
    }
    return GlassMesh(data, IntArray(corners.limit()) { corners[it] })
}
