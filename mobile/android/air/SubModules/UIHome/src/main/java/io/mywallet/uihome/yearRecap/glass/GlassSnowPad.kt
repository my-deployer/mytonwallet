package io.mywallet.uihome.yearRecap.glass

import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/** How much flatter than an ellipsoid the top of a pad is, from 0 up. */
private const val FLATNESS = 0.6f

/** The square of a height over which two swells blend, in a pad's size. */
private const val BLEND = 0.045f

/**
 * How high over the slope the widest place of a pad is, in its size, and how far it goes down from there, as a share of
 * how high it rises over it.
 */
private const val LIFT = 0.20f
private const val UNDERSIDE = 0.75f

/** How long the normals are in the deepest fold between two swells. Their length is how open a place is. */
private const val FOLD_OPENNESS = 0.55f

/** From one section of a pad to the next across its width. */
private const val SECTION_STEPS = 22

/** How many times a stretch is cut down to find the highest place of a section or a border. */
private const val CREST_STEPS = 14
private const val BORDER_STEPS = 12

/**
 * A plump cushion of fresh snow on a slope: a swell or two grown into one another, with a full round border. A place in
 * it is how far to the right of its middle and how far down the slope from there it is. [size] is about half of its
 * width on one bough.
 */
internal class GlassSnowPad(shape: Int, private val size: Float) {
    private val swells = SHAPES[shape % SHAPES.size]

    /** How thick the snow is at a [place], 0 around the pad. */
    fun getThickness(place: Vec2): Float {
        val square = getSquare(place.x / size, place.y / size)
        return if (square > 0) (LIFT + sqrt(square)) * size else 0f
    }

    /** The square of the height over the widest place, which is below 0 around the pad. */
    private fun getSquare(x: Float, y: Float): Float {
        var sum = 0f
        for (index in swells.indices) sum += swells[index].getWeight(x, y)
        return BLEND * ln(sum)
    }

    /** How deep in a fold a place is, from 0 to 1. */
    private fun getFold(x: Float, y: Float): Float {
        var sum = 0f
        var slopeX = 0f
        var slopeY = 0f
        var steepness = 0f
        for (index in swells.indices) {
            val swell = swells[index]
            val weight = swell.getWeight(x, y)
            val slope = swell.getSlope(x, y)
            sum += weight
            slopeX += weight * slope.x
            slopeY += weight * slope.y
            steepness += weight * lengthSquared(slope)
        }
        slopeX /= sum
        slopeY /= sum
        // The slopes of the swells are far apart in a fold
        val spread = steepness / sum - (slopeX * slopeX + slopeY * slopeY)
        return smoothstep(0f, 1f, sqrt(max(0f, spread)))
    }

    /** Where it is the highest between the upper and the lower border [aside] of its middle. */
    private fun findCrest(aside: Float): Float {
        var upper = -1f
        var lower = 1f
        repeat(CREST_STEPS) {
            val third = (lower - upper) / 3
            if (getSquare(aside, upper + third) > getSquare(aside, lower - third)) {
                lower -= third
            } else {
                upper += third
            }
        }
        return (upper + lower) / 2
    }

    /** How far it goes up or down the slope, as [way] is -1 or 1, from a place inside it. */
    private fun findBorder(aside: Float, crest: Float, way: Float): Float {
        var inside = 0f
        var outside = 1.5f
        repeat(BORDER_STEPS) {
            val middle = (inside + outside) / 2
            if (getSquare(aside, crest + way * middle) > 0) inside = middle else outside = middle
        }
        return inside
    }

    /** How far it reaches to a [side], which is -1 or 1. */
    private fun findEnd(side: Float): Float {
        var inside = 0f
        var outside = 1.6f
        repeat(BORDER_STEPS) {
            val middle = (inside + outside) / 2
            if (getSquare(side * middle, findCrest(side * middle)) > 0) {
                inside = middle
            } else {
                outside = middle
            }
        }
        return inside
    }

    /** The sections of its surface from left to right, each of so many [sides]. */
    private fun makeSections(sides: Int): List<Section> {
        val left = -findEnd(-1f)
        val right = findEnd(1f)
        return List(SECTION_STEPS + 1) { step ->
            val aside = mix(left, right, 0.5f - 0.5f * cos(step.toFloat() / SECTION_STEPS * PI_F))
            val crest = findCrest(aside)
            val isInside = getSquare(aside, crest) > 0
            val down = if (isInside) findBorder(aside, crest, 1f) else 0f
            val up = if (isInside) findBorder(aside, crest, -1f) else 0f
            val openness = FloatArray(sides)
            val points = List(sides) { side ->
                val angle = side.toFloat() / sides * 2 * PI_F
                val along = crest + mix(-up, down, 0.5f + 0.5f * cos(angle))
                val height =
                    sqrt(max(0f, getSquare(aside, along))) * if (angle < PI_F) 1f else -UNDERSIDE
                openness[side] = mix(1f, FOLD_OPENNESS, getFold(aside, along))
                Vec3(aside, along, LIFT + height) * size
            }
            Section(points, openness)
        }
    }

    /**
     * A ring from the lower border over the top and back under the snow: [points] of a place and the height over the
     * slope there, and how open it is.
     */
    private class Section(val points: List<Vec3>, val openness: FloatArray)

    /** Its [middle], how far it reaches to the sides and down the slope, and how high it is, in the pad's size. */
    private class Swell(
        private val middle: Vec2,
        private val reach: Vec2,
        private val height: Float
    ) {
        fun getWeight(x: Float, y: Float): Float {
            val share = getShare((x - middle.x) / reach.x, (y - middle.y) / reach.y)
            return exp(height * height * (1 - share * (1 + FLATNESS * (share - 1))) / BLEND)
        }

        fun getSlope(x: Float, y: Float): Vec2 {
            val wayX = (x - middle.x) / reach.x
            val wayY = (y - middle.y) / reach.y
            val steepness = -2 * height * (1 + FLATNESS * (2 * getShare(wayX, wayY) - 1))
            return Vec2(steepness * wayX / reach.x, steepness * wayY / reach.y)
        }

        private fun getShare(wayX: Float, wayY: Float) = wayX * wayX + wayY * wayY
    }

    companion object {
        /** The swells of pads of different shapes, of which boughs side by side take turns. */
        private val SHAPES = listOf(
            listOf(
                Swell(Vec2(-0.20f, 0.02f), Vec2(0.80f, 0.60f), 0.44f),
                Swell(Vec2(0.55f, 0.04f), Vec2(0.45f, 0.46f), 0.34f)
            ),
            listOf(Swell(Vec2(0f, 0f), Vec2(1f, 0.62f), 0.42f)),
            listOf(
                Swell(Vec2(0.28f, 0.05f), Vec2(0.70f, 0.64f), 0.46f),
                Swell(Vec2(-0.50f, -0.05f), Vec2(0.50f, 0.46f), 0.34f)
            ),
            listOf(Swell(Vec2(-0.05f, 0.04f), Vec2(0.88f, 0.70f), 0.48f)),
            listOf(
                Swell(Vec2(-0.42f, -0.02f), Vec2(0.56f, 0.52f), 0.38f),
                Swell(Vec2(0.30f, 0.04f), Vec2(0.68f, 0.60f), 0.44f)
            )
        )

        /**
         * Many [pads] in one mesh, their sections of so many [sides]. [slope] takes the number of a pad, a place in it
         * and the height over the slope.
         */
        fun makeMesh(pads: List<GlassSnowPad>, sides: Int, slope: (Int, Vec3) -> Vec3): GlassMesh {
            val builder = GlassMeshBuilder(pads.size * (SECTION_STEPS + 1) * sides)
            pads.forEachIndexed { index, pad ->
                val sections = pad.makeSections(sides)
                val rings = sections.map { section -> section.points.map { slope(index, it) } }
                val start = builder.vertexCount
                for (ring in rings.indices) {
                    val last = rings[max(ring - 1, 0)]
                    val next = rings[min(ring + 1, rings.lastIndex)]
                    // The first and the last ring are a point each, so the one next to them tells how the snow turns
                    val around = if (ring == 0) {
                        next
                    } else if (ring == rings.lastIndex) {
                        last
                    } else {
                        rings[ring]
                    }
                    for (side in 0 until sides) {
                        val turn = around[(side + 1) % sides] - around[(side + sides - 1) % sides]
                        val normal =
                            normalize(cross(next[side] - last[side], turn)) *
                                sections[ring].openness[side]
                        builder.addVertex(rings[ring][side], normal)
                    }
                }
                for (ring in 0 until rings.lastIndex) {
                    for (side in 0 until sides) {
                        val a = start + ring * sides + side
                        val b = start + ring * sides + (side + 1) % sides
                        builder.addTriangle(a, a + sides, b)
                        builder.addTriangle(b, a + sides, b + sides)
                    }
                }
            }
            return builder.build()
        }
    }
}
