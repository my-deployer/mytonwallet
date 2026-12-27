package io.mywallet.uihome.yearRecap.glass

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Lengths are in shares of the snow's thickness: how long a swell is on average, how far it reaches into the next one
 * and how far over the end of the snow, and how round the snow is there.
 */
private const val SWELL_LENGTH = 5.4f
private const val OVERLAP = 1.2f
private const val END_OVERLAP = 0.8f
private const val END_ROUNDNESS = 1.3f

/** The least length of the snow, which is thinner on a shorter side. */
private const val LEAST_LENGTH = 3.4f

/** How far the middle line of the snow is under the plate's edge, and how far over it at both ends, which bulge. */
private const val SINK = 0.12f
private const val END_LIFT = 0.16f

/** How far a swell goes up from there, down over the plate's face and out in front of it. */
private const val RISE = 1.12f
private const val HANG = 0.85f
private const val LIP = 0.42f

/** How much the snow rather piles up than sticks out of a slope, from 0 up. */
private const val WEIGHT = 1.4f

/** The radius of the sharpest inner corner it goes into. */
private const val LEAST_CORNER = 1f

/**
 * How flat the top of a swell is, from 2 for an ellipse up: along the edge and across it, where a wide one is flatter.
 */
private const val FLATNESS = 2.5f
private const val CROSS_FLATNESS = 1.36f

/**
 * How softly two swells blend, how much wider than that the shade in the fold between them is, and how long the normals
 * are where it is the darkest. Their length is how open a place is.
 */
private const val FOLD = 0.16f
private const val SHADE_SPREAD = 2f
private const val SHADE_OPENNESS = 0.75f

/** How far to the front a star goes near its border, in its radii, and how steep a side of it snow stays on. */
private const val STAR_DEPTH = 0.14f
private const val STAR_STEEPNESS = 0.15f

/** Points of the snow around its middle line, and the least of its rings along it. */
private const val SIDES = 32
private const val LEAST_STEPS = 24

/** Points of a border to each side that round off its corners, and the least of them that are long enough for snow. */
private const val SMOOTHING_REACH = 5
private const val LEAST_COUNT = 13

/**
 * Thick snow on the upper sides of a plate that faces the viewer: on each a few swells in a row that have grown into
 * one another, with a full round border that bulges over both faces of the plate.
 */
internal object GlassSnowcap {
    /**
     * The snow on a plate with this [outline], in one mesh. It is [depth] from the middle of the plate to a face.
     * [steepness] is how steep a side snow stays on, from 0 to 1. Only the highest of the sides has snow where
     * [isOnlyOnTop], and [seed] makes the swells differ from those on another plate.
     */
    fun makeMesh(
        outline: GlassOutline,
        depth: Float,
        thickness: Float,
        steepness: Float,
        isOnlyOnTop: Boolean = false,
        seed: Int = 0
    ): GlassMesh {
        val step = thickness / 6
        val sharpestTurn = step / (LEAST_CORNER * thickness)
        var sides = resampleOutline(outline, step).flatMap {
            findUpperSides(it, steepness, sharpestTurn)
        }
        if (isOnlyOnTop) {
            sides =
                listOfNotNull(sides.maxByOrNull { side -> side.maxOf { it.point.y } })
        }
        val builder = GlassMeshBuilder()
        sides.forEachIndexed { index, side ->
            Cap(side, step, depth, thickness, seed + index).addTo(builder)
        }
        return builder.build()
    }

    /** The snow on a star, [thickness] high in its radii. */
    fun makeStarSnow(thickness: Float) = makeMesh(
        listOf(STAR_CORNERS),
        depth = STAR_DEPTH,
        thickness = thickness,
        steepness = STAR_STEEPNESS
    )

    /**
     * The parts of a closed [border] that turn up and are long enough for snow, its corners rounded off. They end at an
     * inner corner where the border turns by more than [sharpestTurn] between two points.
     */
    private fun findUpperSides(
        border: List<Vec2>,
        steepness: Float,
        sharpestTurn: Float
    ): List<List<Spot>> {
        val count = border.size
        var line = border
        repeat(2) {
            val sharp = line
            line = List(count) { index ->
                var x = 0f
                var y = 0f
                for (offset in -SMOOTHING_REACH..SMOOTHING_REACH) {
                    val point = sharp[(index + offset + count) % count]
                    x += point.x
                    y += point.y
                }
                Vec2(x / (2 * SMOOTHING_REACH + 1), y / (2 * SMOOTHING_REACH + 1))
            }
        }
        val spots = List(count) { Spot(line[it], getOutward(line, it)) }
        val isBare = BooleanArray(count) { index ->
            val here = spots[index].outward
            val next = spots[(index + 1) % count].outward
            here.y < 1 - steepness || here.y * next.x - here.x * next.y > sharpestTurn
        }
        val start = isBare.indexOf(true)
        if (start < 0) return emptyList()

        val sides = ArrayList<List<Spot>>()
        var side = ArrayList<Spot>()
        // Once around from a bare place to itself, which ends the last side
        for (offset in 1..count) {
            val index = (start + offset) % count
            if (!isBare[index]) {
                side.add(spots[index])
                continue
            }
            if (side.size >= LEAST_COUNT) sides.add(side)
            side = ArrayList()
        }
        return sides
    }

    /** A point of the plate's border and the way out of the plate there. */
    private class Spot(val point: Vec2, val outward: Vec2)

    /**
     * Its middle is at [place] on the way along the edge, and it goes [reach] far to both sides. How high it is, how
     * low it hangs and how far it is moved to the viewer are in shares of the usual.
     */
    private class Swell(
        val place: Float,
        val reach: Float,
        val height: Float,
        val hang: Float,
        val shift: Float
    )

    /**
     * How full the snow is at a place of the edge, how low it hangs, how far it is moved to the viewer and how much of
     * the shade of a fold is there.
     */
    private class Section(val fullness: Float, val hang: Float, val shift: Float, val shade: Float)

    /** Points around the middle line, from the front over the top to the back, and how open the snow is there. */
    private class Ring(val points: List<Vec3>, val openness: Float)

    /** The snow on one upper side of a plate, whose [edge] has places as far apart as [step]. */
    private class Cap(
        private val edge: List<Spot>,
        private val step: Float,
        private val depth: Float,
        thickness: Float,
        seed: Int
    ) {
        private val length = step * (edge.size - 1)
        private val thickness = min(thickness, length / LEAST_LENGTH)
        private val swells = makeSwells(seed)

        private fun makeSwells(seed: Int): List<Swell> {
            val count = max(1, (length / SWELL_LENGTH / thickness).roundToInt())

            fun vary(index: Int, way: Int) = sin(2.4f * index + 1.7f * seed + way)

            // Every other one is large
            val sizes = List(count) { index ->
                if ((index + seed) % 2 == 0) {
                    1.3f + 0.2f * vary(index, 0)
                } else {
                    0.8f + 0.15f * vary(index, 1)
                }
            }
            val whole = sizes.fold(0f) { sum, size -> sum + size }
            var start = 0f
            return sizes.mapIndexed { index, size ->
                val end = start + length * size / whole
                val from = start - (if (index == 0) END_OVERLAP else OVERLAP) * thickness
                val to = end + (if (index == count - 1) END_OVERLAP else OVERLAP) * thickness
                start = end
                Swell(
                    place = (from + to) / 2,
                    reach = (to - from) / 2,
                    height = min(1.1f, sqrt(size)),
                    hang = 1 + 0.25f * vary(index, 2),
                    shift = 0.3f * vary(index, 4)
                )
            }
        }

        /** Adds rings around the middle line from one end of the snow to the other, which close to a point there. */
        fun addTo(builder: GlassMeshBuilder) {
            val steps = max(LEAST_STEPS, (edge.size / 1.4f).toInt())
            // Closer to one another at both ends
            val rings = List(steps + 1) { makeRing((1 - cos(it.toFloat() / steps * PI_F)) / 2) }
            val start = normalize(Vec3(edge[0].point - edge[1].point, 0f))
            val end =
                normalize(Vec3(edge[edge.lastIndex].point - edge[edge.lastIndex - 1].point, 0f))
            val spots = rings.mapIndexed { index, ring ->
                val points = ring.points
                List(SIDES) { side ->
                    val normal = when (index) {
                        0 -> start

                        steps -> end

                        else -> {
                            val around =
                                points[(side + 1) % SIDES] - points[(side + SIDES - 1) % SIDES]
                            normalize(
                                cross(
                                    around,
                                    rings[index + 1].points[side] - rings[index - 1].points[side]
                                )
                            )
                        }
                    }
                    GlassSpot(points[side], normal * ring.openness)
                }
            }
            builder.addRings(spots)
        }

        /** The ring at a [share] of the way along the edge. */
        private fun makeRing(share: Float): Ring {
            val last = edge.size - 1
            val place = share * last
            val low = min(place.toInt(), last - 1)
            val rest = place - low
            val section = getSection(place * step)
            val fullness = section.fullness
            val up =
                normalize(mix(edge[low].outward, edge[low + 1].outward, rest) + Vec2(0f, WEIGHT))
            val point = mix(edge[low].point, edge[low + 1].point, rest)
            val middle = point + up * mix(END_LIFT, -SINK, fullness) * thickness
            val swell = thickness * fullness
            val rise = RISE * swell
            // The border goes up at the folds
            val hang = HANG * swell * fullness * section.hang
            val reach = (depth + LIP * thickness) * fullness * (2 - fullness)
            val flatness = max(2f, CROSS_FLATNESS * reach / max(rise, 0.01f * thickness))
            val points = List(SIDES) { side ->
                val turn = side.toFloat() / SIDES * 2 * PI_F
                val bulge = sqrt(1 - abs(cos(turn)).pow(flatness))
                val spot = middle + up * (if (sin(turn) > 0) rise else -hang) * bulge
                Vec3(spot, reach * cos(turn) + section.shift * thickness * fullness)
            }
            return Ring(points, mix(1f, SHADE_OPENNESS, section.shade))
        }

        /** The section [distance] along the edge. */
        private fun getSection(distance: Float): Section {
            val squares = FloatArray(swells.size) { index ->
                val swell = swells[index]
                val share = min(3f, abs(distance - swell.place) / swell.reach)
                swell.height * swell.height * (1 - share.pow(FLATNESS))
            }
            val top = squares.max()
            var sum = 0f
            var hang = 0f
            var shift = 0f
            var wideSum = 0f
            var wideSquares = 0f
            for (index in squares.indices) {
                // The highest swell counts fully and those under it less
                val near = exp((squares[index] - top) / FOLD)
                val wide = exp((squares[index] - top) / (SHADE_SPREAD * FOLD))
                sum += near
                hang += swells[index].hang * near
                shift += swells[index].shift * near
                wideSum += wide
                wideSquares += wide * wide
            }
            val end = max(0f, 1 - min(distance, length - distance) / (END_ROUNDNESS * thickness))
            return Section(
                fullness = sqrt(max(0f, (top + FOLD * ln(sum)) * (1 - end * end))),
                hang = hang / sum,
                shift = shift / sum,
                shade = min(1f, 2 * (1 - wideSquares / (wideSum * wideSum)))
            )
        }
    }
}
