package io.mywallet.uihome.yearRecap.artwork

import io.mywallet.uihome.yearRecap.glass.GlassBody
import io.mywallet.uihome.yearRecap.glass.GlassMesh
import io.mywallet.uihome.yearRecap.glass.GlassPose
import io.mywallet.uihome.yearRecap.glass.GlassSnowPad
import io.mywallet.uihome.yearRecap.glass.GlassSurface
import io.mywallet.uihome.yearRecap.glass.GlassTint
import io.mywallet.uihome.yearRecap.glass.PI_F
import io.mywallet.uihome.yearRecap.glass.Vec2
import io.mywallet.uihome.yearRecap.glass.Vec3
import io.mywallet.uihome.yearRecap.glass.length
import io.mywallet.uihome.yearRecap.glass.needles
import io.mywallet.uihome.yearRecap.glass.normalize
import io.mywallet.uihome.yearRecap.glass.surfaces
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.round
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/** All in shares of the tree's height. */
private class SmallFirTier(
    val radius: Float,
    val foot: Float,
    val height: Float,
    val boughs: Int,
    /** How large the snow on a bough is. */
    val snow: Float
) {
    /** How far the slope goes along the tier's height. */
    val slopeLength = length(Vec2(radius, height))
}

/** The tiers from the lowest one up. */
private val TIERS = listOf(
    SmallFirTier(radius = 0.38f, foot = 0.03f, height = 0.46f, boughs = 7, snow = 0.098f),
    SmallFirTier(radius = 0.30f, foot = 0.30f, height = 0.42f, boughs = 6, snow = 0.088f),
    SmallFirTier(radius = 0.21f, foot = 0.58f, height = 0.42f, boughs = 5, snow = 0.072f)
)

/** How far in a hem goes between two boughs and how far down their tips hang, in the tier's radii. */
private const val BOUGH_DEPTH = 0.24f
private const val BOUGH_DROOP = 0.20f

/** Under a hem, to where the bottom of a tier rises. */
private const val HOLLOW = 0.08f
private const val SEGMENTS = 84
private const val SLOPE_STEPS = 16
private const val PAD_SIDES = 16

/**
 * How much farther down a tier's slope the tip of a bough is than the hem between two of them, as a share of the slope.
 */
private const val BOUGH_REACH = 0.06f

/** In shares of the tree's height. */
private const val TWIG_LENGTH = 0.17f
private val NEEDLE_SIZE = Vec3(0.026f, 0.008f, 0.09f)
private const val NEEDLE_OVERHANG = 0.05f

/** How far up a tier its twigs begin, a little under the point it ends in. */
private const val TWIGS_END = 0.96f

/** How far a twig turns to the side of the bough it grows from, in radians. */
private const val TWIG_LEAN = 0.35f

/** A small fir with snow on its boughs, which stands in the snow. */
internal class YearRecapSmallFir {
    private val boughs = GlassMesh.surfaces(TIERS.indices.map(::makeTierRings))
    private val needles: List<GlassMesh>
    private val snow: GlassMesh

    init {
        val tierSnow = TIERS.indices.map(::layBoughSnow)
        needles = TIERS.indices.map { growTierNeedles(it, tierSnow[it]) }
        val pads = tierSnow.flatten()
        snow = GlassSnowPad.makeMesh(pads.map { it.pad }, PAD_SIDES) { index, place ->
            getSnowPoint(pads[index], place)
        }
    }

    /** The tree whose foot is at [pose], as high as its scale. */
    fun bodies(pose: GlassPose): List<GlassBody> = buildList(2 + needles.size) {
        add(GlassBody(boughs, pose, GlassTint.BOUGH, GlassSurface.BOUGH))
        add(GlassBody(snow, pose, GlassTint.SNOW, GlassSurface.SNOW))
        for (mesh in needles) add(GlassBody(mesh, pose, GlassTint.FIR, GlassSurface.NEEDLES))
    }
}

/** The snow on a bough of a [tier]. */
private class BoughSnow(
    val tier: Int,
    val pad: GlassSnowPad,
    /** Of its middle around the tier. */
    val angle: Float,
    /** How far up the slope its middle is, as a share of it. */
    val share: Float
)

/** The body of a tier under its needles, from the hollow under it to its top. */
private fun makeTierRings(tier: Int): List<List<Vec3>> = buildList {
    val look = TIERS[tier]
    add(List(SEGMENTS) { Vec3(0f, look.foot + HOLLOW, 0f) })
    for (step in 0 until SLOPE_STEPS) {
        add(
            List(SEGMENTS) {
                getSlopePoint(
                    tier,
                    step.toFloat() / SLOPE_STEPS,
                    it.toFloat() / SEGMENTS * 2 * PI_F
                )
            }
        )
    }
    add(List(SEGMENTS) { Vec3(0f, look.foot + look.height, 0f) })
}

/** The needles of a [tier], none of which stick out of its [snow]. */
private fun growTierNeedles(tier: Int, snow: List<BoughSnow>): GlassMesh {
    val boughs = TIERS[tier].boughs
    return GlassMesh.needles(
        slope = { share, angle -> getSlopePoint(tier, share * TWIGS_END, angle) },
        boughs = boughs,
        twig = TWIG_LENGTH,
        needle = NEEDLE_SIZE,
        overhang = { NEEDLE_OVERHANG },
        lean = { angle -> TWIG_LEAN * sin(angle * boughs + 2 * tier) },
        snow = { share, angle -> getSnowThickness(tier, snow, share * TWIGS_END, angle) },
        isTaken = { false }
    )
}

/** A place on a tier, [share] of the way from its hem to its top. */
private fun getSlopePoint(tier: Int, share: Float, angle: Float): Vec3 {
    val look = TIERS[tier]
    val low = 1 - share
    val wave = cos(angle * look.boughs / 2 + tier)
    val tip = sqrt(wave * wave + 0.02f)
    val radius = look.radius * low.pow(0.85f) * (1 - BOUGH_DEPTH * low * (1 - tip))
    val height = look.foot + look.height * share - BOUGH_DROOP * look.radius * tip * low * low
    return Vec3(radius * sin(angle), height, radius * cos(angle))
}

/** The snow on the boughs of a [tier]. It is a little larger or smaller, higher or lower on each. */
private fun layBoughSnow(tier: Int): List<BoughSnow> {
    val look = TIERS[tier]
    return List(look.boughs) { index ->
        val seed = (index * index + 3 * tier + index).toFloat()
        BoughSnow(
            tier,
            GlassSnowPad(
                shape = 2 * index + tier,
                size =
                    look.snow * (1 + 0.13f * sin(2.4f * seed + 1))
            ),
            angle = (index * PI_F - tier) * 2 / look.boughs,
            share = 0.36f + 0.05f * sin(3.1f * seed)
        )
    }
}

/** How much farther up the slope of a [tier] the hem is at [angle] than at the tips of its boughs. */
private fun getHemRise(tier: Int, angle: Float) =
    BOUGH_REACH * (1 - abs(cos(angle * TIERS[tier].boughs / 2 + tier)))

/** Where a [place] in the snow on a bough is, with its height over the slope. */
private fun getSnowPoint(snow: BoughSnow, place: Vec3): Vec3 {
    val tier = snow.tier
    val look = TIERS[tier]
    val angle = snow.angle + place.x / (look.radius * (1 - snow.share))
    val outward = normalize(Vec3(look.height * sin(angle), look.radius, look.height * cos(angle)))
    val share = snow.share - place.y / look.slopeLength - getHemRise(tier, angle)
    return getSlopePoint(tier, share, angle) + outward * place.z
}

/** How thick the snow is [share] of the way up a [tier]. */
private fun getSnowThickness(
    tier: Int,
    tierSnow: List<BoughSnow>,
    share: Float,
    angle: Float
): Float {
    val look = TIERS[tier]
    val snow = tierSnow[((angle * look.boughs / 2 + tier) / PI_F).roundToInt() % look.boughs]
    val turns = (angle - snow.angle) / (2 * PI_F)
    val aside = (turns - round(turns)) * 2 * PI_F
    val down = (snow.share - share - getHemRise(tier, angle)) * look.slopeLength
    return snow.pad.getThickness(Vec2(aside * look.radius * (1 - snow.share), down))
}
