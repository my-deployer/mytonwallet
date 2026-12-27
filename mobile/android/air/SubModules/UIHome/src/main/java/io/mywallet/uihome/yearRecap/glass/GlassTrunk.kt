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
 * A root: at which angle around the y axis from the front to the right it lies, how far it goes out of the trunk and
 * how high it starts to, in points.
 */
private class TrunkRoot(val angle: Float, val reach: Float, val height: Float)

private val ROOTS = listOf(
    TrunkRoot(-1.42f, 4.0f, 26f),
    TrunkRoot(-0.24f, 4.0f, 21f),
    TrunkRoot(1.16f, 4.0f, 25f),
    TrunkRoot(2.36f, 3.8f, 24f),
    TrunkRoot(3.54f, 3.6f, 24f)
)

/**
 * A ridge: at which angle it is at the top, the root it runs down into, how far beside the root's middle it gets there,
 * in radians, how wide it is, as a share of the others, and how far it stands out of them, in points.
 */
private class TrunkRidge(
    val angle: Float,
    val root: Int,
    val side: Float,
    val width: Float,
    val lift: Float
)

private val RIDGES = listOf(
    TrunkRidge(-1.72f, 0, -0.10f, 1f, 0f),
    TrunkRidge(-1.15f, 0, 0.12f, 1f, 0f),
    TrunkRidge(-0.58f, 1, -0.12f, 1.05f, 0.1f),
    TrunkRidge(-0.01f, 1, 0.13f, 0.95f, -0.2f),
    TrunkRidge(0.56f, 2, -0.14f, 1.05f, 0.1f),
    TrunkRidge(1.12f, 2, 0.10f, 1f, 0f),
    TrunkRidge(1.70f, 3, -0.12f, 1f, 0f),
    TrunkRidge(2.30f, 3, 0.12f, 1f, 0f),
    TrunkRidge(2.88f, 4, -0.20f, 1f, 0f),
    TrunkRidge(3.46f, 4, 0f, 1f, 0f),
    TrunkRidge(4.04f, 4, 0.20f, 1f, 0f)
)

/** In points: how wide a ridge is to each side, how far down it goes there, and how softly two of them meet. */
private const val RIDGE_WIDTH = 4.2f
private const val RIDGE_DEPTH = 2.2f
private const val RIDGE_SOFTNESS = 0.22f

/** How wide the ridges get in a root, where they lie over each other. */
private const val ROOT_WIDTH = 1.08f

/** How deep the wood is under the backs of the ridges and, at the foot, between the roots. */
private const val FOLD_DEPTH = 3f
private const val FOOT_DEPTH = 2.6f

/** How far to its sides a place looks for what hides the light from it, in points. */
private val FOLD_REACHES = floatArrayOf(1.5f, 3f, 5f, 8f)

private const val SEGMENTS = 160
private const val SEGMENT_ANGLE = 2 * PI_F / SEGMENTS

/**
 * The trunk of an old fir from the ground up, in points: thick ridges run down it, gather and spread into roots. The
 * snow hides its foot, which stays open.
 *
 * A normal is as long as its place is open, from 0 deep in a fold to 1: see [GlassSurface.folds].
 */
internal fun GlassMesh.Companion.trunk(radius: Float, length: Float): GlassMesh {
    // Only a few rings where the lowest boughs hide them
    val heights = List(54) { it.toFloat() } + listOf(54f, 62f, 74f, length)
    val reaches = heights.map { getTrunkReaches(it, radius) }
    val foldSegments =
        IntArray(FOLD_REACHES.size) { (FOLD_REACHES[it] / radius / SEGMENT_ANGLE).roundToInt() }
    val top = heights.size * SEGMENTS
    val builder = GlassMeshBuilder(top + 1)
    heights.forEachIndexed { ring, height ->
        val below = max(ring - 1, 0)
        val above = min(ring + 1, heights.lastIndex)

        fun getReach(segment: Int) = reaches[ring][(segment + SEGMENTS) % SEGMENTS]

        // How much of the light from one side what rises there hides
        fun getShade(segment: Int, side: Int): Float {
            var slope = Float.NEGATIVE_INFINITY
            for (index in FOLD_REACHES.indices) {
                val rise = getReach(segment + side * foldSegments[index]) - getReach(segment)
                slope = max(slope, rise / FOLD_REACHES[index])
            }
            return max(0f, slope) / sqrt(1 + slope * slope)
        }

        for (segment in 0 until SEGMENTS) {
            val angle = segment * SEGMENT_ANGLE
            val out = Vec3(sin(angle), 0f, cos(angle))
            val right = Vec3(cos(angle), 0f, -sin(angle))
            val reach = getReach(segment)
            val aroundSlope =
                (getReach(segment + 1) - getReach(segment - 1)) / (2 * SEGMENT_ANGLE * reach)
            val upSlope =
                (reaches[above][segment] - reaches[below][segment]) /
                    (heights[above] - heights[below])
            val openness = 1 - 0.45f * (getShade(segment, -1) + getShade(segment, 1))
            builder.addVertex(
                out * reach + Vec3(0f, height, 0f),
                normalize(out - right * aroundSlope - Vec3(0f, upSlope, 0f)) * openness
            )
            val a = ring * SEGMENTS + segment
            val b = ring * SEGMENTS + (segment + 1) % SEGMENTS
            if (ring == above) {
                // The last ring is closed with a cap
                builder.addTriangle(a, b, top)
            } else {
                builder.addTriangle(a, b, a + SEGMENTS)
                builder.addTriangle(b, b + SEGMENTS, a + SEGMENTS)
            }
        }
    }
    builder.addVertex(Vec3(0f, length, 0f), Vec3.UP)
    return builder.build()
}

/** How far from the y axis the trunk's surface is at a [height], for each segment around it. */
private fun getTrunkReaches(height: Float, radius: Float): FloatArray {
    // A soft maximum of the ridges and of the wood under them
    val sums = FloatArray(SEGMENTS)
    sums.fill(exp(-mix(FOLD_DEPTH, FOOT_DEPTH, smoothstep(28f, 4f, height)) / RIDGE_SOFTNESS))
    RIDGES.forEachIndexed { index, ridge ->
        val root = ROOTS[ridge.root]
        val gather = smoothstep(root.height + 6, 3f, height)
        // The root goes out faster and faster, until it turns down into the snow
        val way = 1.9f * max(0f, 1 - height / root.height).pow(2.4f)
        val spread = way / (1 + way.pow(4)).pow(0.25f)
        val wave = 0.05f * sin(0.11f * height + 2.4f * index)
        val middle = mix(ridge.angle + wave, root.angle + ridge.side, gather)
        val width = RIDGE_WIDTH * mix(ridge.width, ROOT_WIDTH, gather)
        val top = mix(ridge.lift, 0f, gather) + root.reach * spread
        for (segment in sums.indices) {
            val aside = abs(remainder(segment * SEGMENT_ANGLE - middle, 2 * PI_F)) * radius / width
            sums[segment] += exp((top - RIDGE_DEPTH * aside.pow(2.3f)) / RIDGE_SOFTNESS)
        }
    }
    return FloatArray(SEGMENTS) { radius + RIDGE_SOFTNESS * ln(sums[it]) }
}
