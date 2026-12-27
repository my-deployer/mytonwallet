package io.mywallet.uihome.yearRecap.glass

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.withSign

/** How much a figure's edge is like a square's, from 2 for a round one up. */
private const val FIGURE_SQUARENESS = 2.6f

/**
 * A figure's edge from the front face to the back one: how far out a point is and how far to the front, from 0 to 1.
 */
private val FIGURE_EDGE = List(17) { step ->
    val angle = (0.5f - step / 16f) * PI_F
    Vec2(
        max(0f, cos(angle)).pow(2 / FIGURE_SQUARENESS),
        abs(sin(angle)).pow(2 / FIGURE_SQUARENESS).withSign(sin(angle))
    )
}

/** How far apart the points of a figure's border are. */
private const val FIGURE_STEP = 2f

/** The corners of a rectangle counter-clockwise from the right upper one, each on its side of the middle. */
private val QUADRANTS = listOf(Vec2(1f, 1f), Vec2(-1f, 1f), Vec2(-1f, -1f), Vec2(1f, -1f))

/**
 * The curves of the right upper corner of a rounded rectangle whose sides go over into its corners smoothly, from the
 * right side to the top: how far their ends and controls are from the two sides, in radii.
 */
private val CONTINUOUS_CORNER = listOf(
    listOf(
        Vec2(0f, 1.528665f),
        Vec2(0f, 1.088490f),
        Vec2(0f, 0.868407f),
        Vec2(0.074911f, 0.631494f)
    ),
    listOf(
        Vec2(0.074911f, 0.631494f),
        Vec2(0.169060f, 0.372824f),
        Vec2(0.372824f, 0.169060f),
        Vec2(0.631494f, 0.074911f)
    ),
    listOf(
        Vec2(0.631494f, 0.074911f),
        Vec2(0.868407f, 0f),
        Vec2(1.088490f, 0f),
        Vec2(1.528665f, 0f)
    )
)

/**
 * The upper edge of an upright round plate, which snow lies on: its radius, half its depth between its round rims, and
 * their radius.
 */
private const val LEDGE_RADIUS = 100f
private const val LEDGE_DEPTH = 2f
private const val LEDGE_RIM = 11f

/** How far in front of a coin's middle its face is, in its radii. */
internal const val COIN_FACE = 0.14f

/**
 * The corners of a star of radius 1 before they are rounded, from the top counter-clockwise, every other one a notch.
 */
internal val STAR_CORNERS: List<Vec2> = List(10) { index ->
    val angle = (0.5f + index / 5f) * PI_F
    Vec2(cos(angle), sin(angle)) * if (index % 2 == 0) 1.08f else 0.54f
}

/** A point of a plate's outline and the way out of the plate there. */
private class PlateSpot(val point: Vec2, val outward: Vec2)

/**
 * A coin of radius 1 facing the viewer, in the shape of the logo's coin on the wallet's first screen. One that
 * [isSmall] on the screen gets by with fewer triangles.
 */
internal fun GlassMesh.Companion.coin(isSmall: Boolean = false): GlassMesh {
    val steps = if (isSmall) 28 else 64
    val profile = List(steps + 1) { step ->
        val share = step.toFloat() / steps
        val height = -cos(share * PI_F)
        // The sine of `PI_F` itself is a little below 0 and has no such power
        Vec2(
            sin(min(share, 1 - share) * PI_F).pow(2f / 7),
            abs(height).pow(0.5f).withSign(height) * COIN_FACE
        )
    }
    return revolution(profile, GlassAxis.Z, segments = if (isSmall) 64 else 128)
}

/** A small coin of radius 1 facing the viewer, with a raised rim around its faces. */
internal fun GlassMesh.Companion.rimmedCoin(): GlassMesh {
    val face = COIN_FACE * 0.62f
    val front = listOf(
        Vec2(1f, 0f),
        Vec2(1f, 0.5f * COIN_FACE),
        Vec2(0.985f, 0.86f * COIN_FACE),
        Vec2(0.94f, COIN_FACE),
        Vec2(0.88f, COIN_FACE),
        Vec2(0.83f, 0.86f * COIN_FACE),
        Vec2(0.80f, face),
        Vec2(0.76f, face),
        Vec2(0.4f, face),
        Vec2(0f, face)
    )
    val back = front.drop(1).asReversed().map { Vec2(it.x, -it.y) }
    return revolution(smoothCurve(back + front, steps = 2), GlassAxis.Z, segments = 64)
}

/** Snow on the edge of an upright coin of radius 1, for which [bank] has a hundred points. */
internal fun GlassMesh.Companion.heap(bank: GlassSnowbank): GlassMesh =
    bank.makeMesh(segments = 90).bent { bendOverLedge(it) / LEDGE_RADIUS + Vec3.UP }

/**
 * Where a point over flat ground gets, from the middle of the ledge, as the ground bends over it: to the sides around
 * the plate, and to the front and the back over the rims and down.
 */
private fun bendOverLedge(point: Vec3): Vec3 {
    val turn = point.x / LEDGE_RADIUS
    val ahead = max(0f, abs(point.z) - LEDGE_DEPTH)
    val bend = min(ahead / LEDGE_RIM, PI_F / 2)
    val distance =
        LEDGE_RADIUS - LEDGE_RIM + (LEDGE_RIM + point.y) * cos(bend) - (ahead - LEDGE_RIM * bend)
    return Vec3(
        distance * sin(turn),
        distance * cos(turn) - LEDGE_RADIUS,
        (min(abs(point.z), LEDGE_DEPTH) + (LEDGE_RIM + point.y) * sin(bend)).withSign(point.z)
    )
}

/** A slab of [size] facing the viewer, its corners rounded by [corner] and its rims by [rim]. */
internal fun GlassMesh.Companion.slab(size: Vec3, corner: Float, rim: Float): GlassMesh {
    val steps = 16
    val half = size.xy / 2f - corner
    val outline = QUADRANTS.flatMapIndexed { index, sign ->
        List(steps + 1) { step ->
            val angle = (index + step.toFloat() / steps) * PI_F / 2
            val outward = Vec2(cos(angle), sin(angle))
            PlateSpot(half * sign + outward * corner, outward)
        }
    }
    return makePlate(outline, size.z, rim)
}

/** A slab whose sides go over into its corners smoothly. The corners are smaller where [size] has no room for them. */
internal fun GlassMesh.Companion.pane(size: Vec3, corner: Float, rim: Float): GlassMesh {
    val steps = 12
    val half = size.xy / 2f
    val radius = min(corner, min(half.x, half.y) / CONTINUOUS_CORNER[0][0].y)
    // How far each point is from the two sides
    val bend = CONTINUOUS_CORNER.flatMap { (a, b, c, d) ->
        List(steps + 1) { step ->
            val share = step.toFloat() / steps
            val left = 1 - share
            val inset =
                a * (left * left * left) + b * (3 * left * left * share) +
                    c * (3 * left * share * share) +
                    d * (share * share * share)
            val way =
                (b - a) * (left * left) + (c - b) * (2 * left * share) + (d - c) * (share * share)
            PlateSpot(inset * radius, normalize(Vec2(-way.y, way.x)))
        }
    }
    val outline = QUADRANTS.flatMapIndexed { index, sign ->
        (
            if (index % 2 == 0) {
                bend
            } else {
                bend.asReversed()
            }
            ).map {
            PlateSpot(
                (half - it.point) * sign,
                it.outward * sign
            )
        }
    }
    return makePlate(outline, size.z, rim)
}

/** A tile with a half side of 1 facing the viewer, its outline a squircle as an app icon's, [depth] deep. */
internal fun GlassMesh.Companion.squircle(depth: Float): GlassMesh {
    val power = 4.6f
    val count = 128
    val outline = List(count) { index ->
        val angle = index.toFloat() / count * 2 * PI_F
        val way = Vec2(cos(angle), sin(angle))
        val point = way * (abs(way.x).pow(power) + abs(way.y).pow(power)).pow(-1 / power)
        val slope = Vec2(
            abs(point.x).pow(power - 1).withSign(point.x),
            abs(point.y).pow(power - 1).withSign(point.y)
        )
        PlateSpot(point, normalize(slope))
    }
    return makePlate(outline, depth, rim = depth * 0.45f)
}

/** A plate [depth] deep facing the viewer, whose [outline] goes counter-clockwise, its rims rounded by [rim]. */
private fun makePlate(outline: List<PlateSpot>, depth: Float, rim: Float): GlassMesh {
    fun getRing(turn: Float, side: Float) = outline.map { spot ->
        GlassSpot(
            Vec3(
                spot.point - spot.outward * rim * (1 - cos(turn)),
                side * (depth / 2 - rim + rim * sin(turn))
            ),
            Vec3(spot.outward * cos(turn), side * sin(turn))
        )
    }

    val turns = List(11) { it / 10f * PI_F / 2 }
    val rings = turns.asReversed().map { getRing(it, -1f) } + turns.map { getRing(it, 1f) }
    return GlassMeshBuilder().apply {
        addRings(rings)
        addCap(rings.first(), isFirst = true)
        addCap(rings.last(), isFirst = false)
    }.build()
}

/** A star of radius 1 facing the viewer, puffed up in the middle, its corners rounded. */
internal fun GlassMesh.Companion.star(): GlassMesh {
    val depth = 0.42f
    val steps = 26
    val corners = STAR_CORNERS
    val outline = corners.flatMapIndexed { index, corner ->
        val before = corners[(index + corners.size - 1) % corners.size]
        val after = corners[(index + 1) % corners.size]
        val from = mix(corner, before, 0.3f)
        val to = mix(corner, after, 0.3f)
        // A curve across the corner, then the straight edge to where the next one starts
        val turn = List(11) { step ->
            val share = step / 10f
            mix(mix(from, corner, share), mix(corner, to, share), share)
        }
        val next = mix(corner, after, 0.7f)
        turn + List(4) { mix(to, next, (it + 1) / 5f) }
    }
    val count = outline.size

    fun getHeight(share: Float) = depth * max(0f, 1 - share.pow(2.2f)).pow(0.62f)

    fun getRing(share: Float, side: Float): List<GlassSpot> {
        val here = clamp(share, 0.02f, 0.985f)
        val inner = here - 0.012f
        val outer = here + 0.012f
        val height = side * getHeight(share)
        val climb = side * getHeight(outer) - side * getHeight(inner)
        return List(count) { index ->
            val across = Vec3(outline[index] * outer - outline[index] * inner, climb)
            val around =
                Vec3(
                    outline[(index + 1) % count] * here -
                        outline[(index + count - 1) % count] * here,
                    0f
                )
            GlassSpot(Vec3(outline[index] * share, height), normalize(cross(across, around)) * side)
        }
    }

    val radii = List(steps + 1) { sin(it.toFloat() / steps * PI_F / 2) }
    val rings = radii.map { getRing(it, -1f) } + radii.asReversed().drop(1).map { getRing(it, 1f) }
    return GlassMeshBuilder().apply { addRings(rings) }.build()
}

/**
 * A flat arrow bent around the origin, [radius] away from it, from the angle [start] clockwise to the angle [end], both
 * in radians. It is one plate [thickness] deep that faces the viewer. [head] is the width of its head and its length.
 */
internal fun GlassMesh.Companion.arrow(
    radius: Float,
    start: Float,
    end: Float,
    width: Float,
    head: Vec2,
    thickness: Float
): GlassMesh {
    val length = (start - end) * radius
    val half = width / 2
    val neck = length - head.y
    val rim = thickness * 0.4f
    // One side of the arrow: how far along it a point is and how far from its middle line
    val barb = Vec2(neck, head.x / 2)
    val tip = Vec2(length, 0f)
    val inner = Vec2(neck, half)
    val tail = List(11) { step ->
        val angle = step / 10f * PI_F / 2
        Vec2(half - half * cos(angle), half * sin(angle))
    }
    val shaft = (1 until 24).map { Vec2(mix(half, neck - 2, it / 24f), half) }
    val side =
        tail + shaft + roundCorner(inner, Vec2(half, half), barb, 1.6f) +
            roundCorner(barb, inner, tip, 7.5f) +
            roundCorner(tip, barb, Vec2(barb.x, -barb.y), 7f).take(5)

    fun getSpot(index: Int, outward: Vec2, turn: Float, sign: Float): GlassSpot {
        val place = side[index] - outward * rim * (1 - cos(turn))
        val aside = max(0f, place.y) * sign
        val angle = start - place.x / radius
        val away = Vec3(cos(angle), sin(angle), 0f)
        val ahead = Vec3(sin(angle), -cos(angle), 0f)
        return GlassSpot(
            away * (radius + aside) +
                Vec3(0f, 0f, (thickness / 2 - rim).withSign(turn) + rim * sin(turn)),
            (ahead * outward.x + away * outward.y * sign) * cos(turn) + Vec3(0f, 0f, sin(turn))
        )
    }

    val turns = (-5..5).filter { it != 0 }.map { it / 5f * PI_F / 2 }
    val rings = side.indices.map { index ->
        val way = normalize(side[min(index + 1, side.lastIndex)] - side[max(index - 1, 0)])
        val outward = when (index) {
            0 -> Vec2(-1f, 0f)
            side.lastIndex -> Vec2(1f, 0f)
            else -> Vec2(-way.y, way.x)
        }
        turns.map { getSpot(index, outward, it, 1f) } +
            turns.asReversed().map { getSpot(index, outward, it, -1f) }
    }
    return GlassMeshBuilder().apply { addRings(rings) }.build()
}

/** A round corner at [corner] between two straight ways, [reach] long along each. */
private fun roundCorner(corner: Vec2, from: Vec2, to: Vec2, reach: Float): List<Vec2> {
    val a = corner + normalize(from - corner) * reach
    val b = corner + normalize(to - corner) * reach
    return List(9) { step ->
        val share = step / 8f
        mix(mix(a, corner, share), mix(corner, b, share), share)
    }
}

/**
 * A plate in the shape of a thick line along [line], one figure even where the line meets itself. The points are close
 * to one another, and the last one is joined to the first where [isLoop]. [radius] is half the line's width, the faces
 * start [bevel] from the border and are [thickness] from the middle of the plate, and [fillet] is how round the corners
 * are where strokes meet.
 */
internal fun GlassMesh.Companion.figure(
    line: List<Vec2>,
    isLoop: Boolean,
    radius: Float,
    bevel: Float,
    thickness: Float,
    fillet: Float
): GlassMesh {
    // Drawn too thick and cut back, which leaves the corners between strokes round
    val outline = outlineLine(line, isLoop, radius + fillet)
    return plate(outline, inset = fillet, bevel = bevel, thickness = thickness)
}

/**
 * A plate that faces the viewer, [inset] inside [outline]. Its faces are flat, and its edge is as round as a coin's.
 * The faces start [bevel] from the border and are [thickness] from the middle of the plate.
 */
internal fun GlassMesh.Companion.plate(
    outline: GlassOutline,
    inset: Float = 0f,
    bevel: Float,
    thickness: Float
): GlassMesh {
    val borders = resampleOutline(insetOutline(outline, inset + bevel), FIGURE_STEP)
    val sides = FIGURE_EDGE.size
    // How far the normals go out and to the front along the edge
    val slopes = FIGURE_EDGE.map { edge ->
        Vec2(
            edge.x.pow(FIGURE_SQUARENESS - 1) / bevel,
            abs(edge.y).pow(FIGURE_SQUARENESS - 1).withSign(edge.y) / thickness
        )
    }
    val builder = GlassMeshBuilder()
    for (border in borders) {
        val start = builder.vertexCount
        border.forEachIndexed { index, point ->
            val outward = getOutward(border, index)
            FIGURE_EDGE.forEachIndexed { side, edge ->
                val place = point + outward * bevel * edge.x
                val slope = slopes[side]
                builder.addVertex(
                    Vec3(place, thickness * edge.y),
                    normalize(Vec3(outward * slope.x, slope.y))
                )
            }
            val next = (index + 1) % border.size
            for (side in 0 until sides - 1) {
                val a = start + index * sides + side
                val c = start + next * sides + side
                builder.addTriangle(a, a + 1, c)
                builder.addTriangle(a + 1, c + 1, c)
            }
        }
    }
    // The points of the borders are the first ones of the edge and, on the back, the last ones
    val corners = triangulate(borders)
    for (index in corners.indices step 3) {
        val a = corners[index]
        val b = corners[index + 1]
        val c = corners[index + 2]
        builder.addTriangle(a * sides, b * sides, c * sides)
        builder.addTriangle((c + 1) * sides - 1, (b + 1) * sides - 1, (a + 1) * sides - 1)
    }
    return builder.build()
}
