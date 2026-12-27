package io.mywallet.uihome.yearRecap.glass

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/** How round the border of a swell is, as a share of its height. The rest of its top is a low dome. */
private const val ROUNDNESS = 0.68f

/** The least that is, at which a swell is an ellipsoid. */
private const val LEAST_FLATNESS = 2f

/** How far the snow goes down under its widest place, as a share of how high it rises over it. */
private const val UNDERSIDE = 0.75f

/**
 * How much wider the shade in a fold is than the fold itself, how far apart the slopes of its two sides are where it is
 * the darkest, and how long the normals are there. Their length is how open a place is.
 */
private const val SHADE_SPREAD = 1.8f
private const val DEEPEST_SHADE = 1f
private const val SHADE_OPENNESS = 0.45f

/** How far to both sides of a fold its swells round off into each other, in points. */
private const val FOLD_SOFTNESS = 4f

/** How long the line is that the mesh is spread from, as a share of the snow's width. */
private const val LINE_SHARE = 0.62f

/** Rings of the mesh from the middle of its bottom to the widest place and from there to the middle of its top. */
private const val LOWER_RINGS = 10
private const val UPPER_RINGS = 44

/** How many times the way to the border is halved to find it. */
private const val BORDER_STEPS = 16

/**
 * A thick pillow of fresh snow: a few large [swells] that have grown into one another, with a full round border. Its
 * widest place is [depth] under the ground.
 */
internal class GlassSnowbank(private val depth: Float = 0f, private val swells: List<Swell>) {
    /**
     * Its middle is at [place] on the ground, x and z. It goes [reach] far to the sides and to the viewer, and is
     * [height] high over the widest place of the snow.
     */
    class Swell(val place: Vec2, val reach: Vec2, val height: Float)

    private val meanHeight = swells.fold(0f) { sum, swell -> sum + swell.height } / swells.size

    /** The square of a height over which two swells blend. */
    private val blend = FOLD_SOFTNESS * meanHeight

    /** How high over the ground the snow is at a [place] of it, x and z, or null where there is none. */
    fun getHeight(place: Vec2): Float? {
        val spot = Spot()
        spot.moveTo(place.x, place.y)
        return if (spot.square > 0) sqrt(spot.square) - depth else null
    }

    fun makeMesh(segments: Int = 270): GlassMesh {
        // The ways to the border fan out from a line across the snow and go almost straight to the front, so that each
        // of them crosses the border once, also where swells part
        val line = LINE_SHARE * swells.maxOf { abs(it.place.x) + it.reach.x }
        val spot = Spot()
        val starts = FloatArray(segments)
        val ends = Array(segments) { segment ->
            val angle = segment.toFloat() / segments * 2 * PI_F
            starts[segment] = line * sin(angle)
            findBorder(starts[segment], normalize(Vec2(sin(angle).pow(3), cos(angle))), spot)
        }
        val rings = LOWER_RINGS + UPPER_RINGS + 1
        val builder = GlassMeshBuilder(rings * segments)
        // From the middle of the bottom around the border to the middle of the top. Little of the bottom is seen.
        for (ring in -LOWER_RINGS..UPPER_RINGS) {
            val turn = ring.toFloat() / (if (ring < 0) LOWER_RINGS else UPPER_RINGS) * PI_F / 2
            val share = if (ring < 0) -UNDERSIDE else 1f
            for (segment in 0 until segments) {
                val x = starts[segment] + (ends[segment].x - starts[segment]) * cos(turn)
                val z = ends[segment].y * cos(turn)
                spot.moveTo(x, z)
                val height = sqrt(max(0f, spot.square))
                val up = 2 * height / share
                val steepness =
                    sqrt(spot.slopeX * spot.slopeX + up * up + spot.slopeZ * spot.slopeZ)
                val scale = mix(1f, SHADE_OPENNESS, spot.getShade()) / steepness
                builder.addVertex(
                    x = x,
                    y = share * height - depth,
                    z = z,
                    normalX = -spot.slopeX * scale,
                    normalY = up * scale,
                    normalZ = -spot.slopeZ * scale
                )
            }
        }
        for (ring in 0 until rings - 1) {
            for (side in 0 until segments) {
                val a = ring * segments + side
                val b = ring * segments + (side + 1) % segments
                builder.addTriangle(a, b, a + segments)
                builder.addTriangle(b, b + segments, a + segments)
            }
        }
        return builder.build()
    }

    /** Where the snow ends on the [way] from [start] on the line across it. */
    private fun findBorder(start: Float, way: Vec2, spot: Spot): Vec2 {
        var inside = 0f
        var outside = swells.maxOf { length(it.place) + max(it.reach.x, it.reach.y) } * 1.2f
        repeat(BORDER_STEPS) {
            val middle = (inside + outside) / 2
            spot.moveTo(start + way.x * middle, way.y * middle)
            if (spot.square > 0) inside = middle else outside = middle
        }
        return Vec2(start + way.x * inside, way.y * inside)
    }

    /** The surface over one place of the ground after another. */
    private inner class Spot {
        /** The square of the height over the widest place, which is below 0 around the snow, and its slope. */
        var square = 0f
            private set
        var slopeX = 0f
            private set
        var slopeZ = 0f
            private set

        /** Those of each swell alone, and the largest of the squares. */
        private val squares = FloatArray(swells.size)
        private val slopesX = FloatArray(swells.size)
        private val slopesZ = FloatArray(swells.size)
        private var top = 0f

        /** The mean of the slopes, as `takeMean` found it the last time. */
        private var meanX = 0f
        private var meanZ = 0f

        private val flatnesses = FloatArray(swells.size) { index ->
            val swell = swells[index]
            max(LEAST_FLATNESS, 2 * ROUNDNESS * min(swell.reach.x, swell.reach.y) / swell.height)
        }

        fun moveTo(x: Float, z: Float) {
            top = Float.NEGATIVE_INFINITY
            for (index in squares.indices) {
                val swell = swells[index]
                val flatness = flatnesses[index]
                val wayX = (x - swell.place.x) / swell.reach.x
                val wayZ = (z - swell.place.y) / swell.reach.y
                val share = max(1e-4f, sqrt(wayX * wayX + wayZ * wayZ))
                val full = swell.height * swell.height
                val steepness = -full * flatness * share.pow(flatness - 2)
                squares[index] = full * (1 - share.pow(flatness))
                slopesX[index] = steepness * wayX / swell.reach.x
                slopesZ[index] = steepness * wayZ / swell.reach.y
                top = max(top, squares[index])
            }
            val sum = takeMean(blend)
            square = top + blend * ln(sum)
            slopeX = meanX
            slopeZ = meanZ
        }

        /** How much of the shade of a fold there is, from 0 to 1. */
        fun getShade(): Float {
            val wideBlend = SHADE_SPREAD * blend
            val sum = takeMean(wideBlend)
            var spread = 0f
            for (index in squares.indices) {
                val x = slopesX[index] - meanX
                val z = slopesZ[index] - meanZ
                spread += (x * x + z * z) * getWeight(index, wideBlend)
            }
            // How far the slopes of the swells are from their mean
            return smoothstep(0f, DEEPEST_SHADE, sqrt(spread / sum) / meanHeight)
        }

        /**
         * Finds the mean of the swells' slopes over [blend] and returns how much the swells count together, the highest
         * one fully and those under it less.
         */
        private fun takeMean(blend: Float): Float {
            var sum = 0f
            var x = 0f
            var z = 0f
            for (index in squares.indices) {
                val weight = getWeight(index, blend)
                sum += weight
                x += slopesX[index] * weight
                z += slopesZ[index] * weight
            }
            meanX = x / sum
            meanZ = z / sum
            return sum
        }

        private fun getWeight(index: Int, blend: Float) = exp((squares[index] - top) / blend)
    }
}
