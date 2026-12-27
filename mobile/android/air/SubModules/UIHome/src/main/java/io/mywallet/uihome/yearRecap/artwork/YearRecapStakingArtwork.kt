package io.mywallet.uihome.yearRecap.artwork

import android.graphics.Bitmap
import io.mywallet.uihome.yearRecap.glass.COIN_FACE
import io.mywallet.uihome.yearRecap.glass.GlassArtwork
import io.mywallet.uihome.yearRecap.glass.GlassBoard
import io.mywallet.uihome.yearRecap.glass.GlassBody
import io.mywallet.uihome.yearRecap.glass.GlassCounter
import io.mywallet.uihome.yearRecap.glass.GlassFigures
import io.mywallet.uihome.yearRecap.glass.GlassFrame
import io.mywallet.uihome.yearRecap.glass.GlassLamp
import io.mywallet.uihome.yearRecap.glass.GlassLight
import io.mywallet.uihome.yearRecap.glass.GlassLine
import io.mywallet.uihome.yearRecap.glass.GlassMesh
import io.mywallet.uihome.yearRecap.glass.GlassMoment
import io.mywallet.uihome.yearRecap.glass.GlassPicture
import io.mywallet.uihome.yearRecap.glass.GlassPose
import io.mywallet.uihome.yearRecap.glass.GlassSnowbank
import io.mywallet.uihome.yearRecap.glass.GlassSurface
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
import io.mywallet.uihome.yearRecap.glass.coin
import io.mywallet.uihome.yearRecap.glass.cylinder
import io.mywallet.uihome.yearRecap.glass.mix
import io.mywallet.uihome.yearRecap.glass.needles
import io.mywallet.uihome.yearRecap.glass.normalize
import io.mywallet.uihome.yearRecap.glass.rimmedCoin
import io.mywallet.uihome.yearRecap.glass.sculpture
import io.mywallet.uihome.yearRecap.glass.slab
import io.mywallet.uihome.yearRecap.glass.smoothCurve
import io.mywallet.uihome.yearRecap.glass.smoothstep
import io.mywallet.uihome.yearRecap.glass.star
import io.mywallet.uihome.yearRecap.glass.trunk
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking

/** Lying coins are seen at a sharp angle, so a deeper gold parts one from another. */
private val STACK_GOLD =
    GlassTint(Vec3(1f, 0.91f, 0.50f), Vec3(0.80f, 0.50f, 0.08f), Vec3(0.66f, 0.36f, 0.04f))

private class StakingTier(
    val radius: Float,
    val boughs: Int,
    /** How far the tier is turned to the right where the tree looks best, in radians. */
    val rest: Float,
    /** So many coins hang evenly from the tips of its boughs, the first one from the front. */
    val coins: Int,
    val coinScale: Float
)

/**
 * The tiers from the lowest one up. From tier to tier the coins are half a step apart, so that they hang as on a
 * chequered board.
 */
private val TIERS = listOf(
    StakingTier(radius = 113f, boughs = 12, rest = 0.10f, coins = 0, coinScale = 1f),
    StakingTier(radius = 93f, boughs = 12, rest = 0.5f - PI_F / 4, coins = 4, coinScale = 1f),
    StakingTier(radius = 72f, boughs = 8, rest = 0.5f, coins = 4, coinScale = 0.92f),
    StakingTier(radius = 50f, boughs = 8, rest = 0.5f - PI_F / 4, coins = 4, coinScale = 0.76f)
)

/** Half of a tier's section in its radii, from the middle of the bottom around the hem to the top. */
private val TIER_SECTION = listOf(
    Vec2(
        0f,
        -0.02f
    ),
    Vec2(0.50f, -0.05f), Vec2(0.82f, -0.10f), Vec2(0.94f, -0.10f), Vec2(1f, -0.03f),
    Vec2(
        0.985f,
        0.06f
    ),
    Vec2(0.90f, 0.14f), Vec2(0.76f, 0.23f), Vec2(0.60f, 0.37f), Vec2(0.43f, 0.58f),
    Vec2(0.28f, 0.82f), Vec2(0.14f, 0.97f), Vec2(0f, 1.01f)
)
private val SECTION = smoothCurve(TIER_SECTION, 5)

/** The dark body under the needles: a little smaller and flat underneath, so that the hem is all needles. */
private val BODY_SECTION = SECTION.map { Vec2(it.x * 0.98f, max(it.y, -0.02f) - 0.015f) }

/** The point of the section where the hem is the widest. */
private val HEM = SECTION.indices.maxBy { SECTION[it].x }

/** The last point of the section that needles still grow over. */
private val NEEDLES_END = SECTION.indexOfLast { it.x > 0.04f }

/** How far in the hem goes between two boughs and how far down their tips hang, in the tier's radii. */
private const val BOUGH_DEPTH = 0.17f
private const val BOUGH_DROOP = 0.12f
private const val BOUGH_SEGMENTS = 24

/** How high over a hem the next tier stands, in the tier's radii. */
private const val TIER_STEP = 0.62f

/** In points: how long a twig is, how wide, thick and long its needles are, and how far they hang below the hem. */
private const val TWIG_LENGTH = 30f
private val NEEDLE_SIZE = Vec3(3.7f, 1.1f, 15f)
private const val NEEDLE_OVERHANG = 16f

/** How far a twig turns to the side of the bough it grows from, in radians. */
private const val TWIG_LEAN = 0.35f

/** The garland winds once around a tier between these radii of its slope, a little over the boughs. */
private const val GARLAND_START_RADIUS = 0.78f
private const val GARLAND_END_RADIUS = 0.62f
private const val GARLAND_GAP = 0.14f
private const val BULBS_PER_BOUGH = 2
private const val STRING_STEPS = 6
private const val STRING_WIDTH = 1.8f
private const val STRING_OPACITY = 0.25f

/** The colors of the bulbs, which take turns along the garland. */
private val BULB_COLORS = listOf(
    Vec3(1f, 0.24f, 0.20f),
    Vec3(1f, 0.76f, 0.18f),
    Vec3(0.30f, 0.92f, 0.42f),
    Vec3(0.24f, 0.62f, 1f),
    Vec3(0.90f, 0.36f, 1f)
)

/** The light around a bulb, deeper than the bulb, as it adds to the color behind it. */
private val BULB_GLOWS = BULB_COLORS.map { it * it }

/** The middle of a bulb that is on. */
private val BULB_HEARTS = BULB_COLORS.map { mix(it, Vec3.ONE, 0.7f) }

/** From the string to a bulb on it. */
private val BULB_LIFT = Vec3(0f, 0f, 5f)

/** The bulbs light up one after another from the foot of the tree to its star. */
private const val GARLAND_START = 0.5
private const val GARLAND_DURATION = 0.4

/** The middle of the lowest hem. */
private val TREE_PLACE = Vec3(0f, -16f, 0f)

/** The viewer looks at the tree from a little above. */
private const val TREE_PITCH = 11f
private val TREE_POSE = GlassPose(TREE_PLACE, pitch = TREE_PITCH)

/** In radians a second. */
private const val TREE_SPEED = 0.2f
private const val TRUNK_RADIUS = 15f

/** From the lowest hem down to the ground. */
private const val TRUNK_LENGTH = 89f
private val GROUND = TREE_POSE.placing(GlassPose(Vec3(0f, -TRUNK_LENGTH, 0f)))

/** The trunk rises out of the snow, and the tiers open on it one after another from the lowest one up. */
private const val TRUNK_START = 0.0
private const val TIER_START = 0.04
private const val TIER_INTERVAL = 0.08

/** How much farther a tier has to turn when it starts to open, in radians. */
private const val TIER_TURN = 1.6f
private const val TIER_TURN_DURATION = 1.1

/** From when a tier starts to open to its first coin, and from one coin to the next. */
private const val COIN_DELAY = 0.22
private const val COIN_INTERVAL = 0.04

/** The star comes out on the first tier and goes up with the top of the tree. */
private const val STAR_START = 0.12
private const val STAR_RADIUS = 33f
private val STAR_HALO = Vec3(1f, 0.80f, 0.27f)

private const val COIN_RADIUS = 20f
private const val CAP_RADIUS = 5f

/** From the hem to a coin's top. */
private const val COIN_GAP = 5f

/** How far a coin goes outward for a point down, to lie on the tier under it. */
private const val COIN_LEAN = 0.5f
private const val PERCENT_SIZE = 34f

/** On the front face of a coin. */
private val PERCENT_POSE = GlassPose(Vec3(0f, 0f, COIN_FACE + 0.02f), scale = 1 / COIN_RADIUS)
private val DOWN = Vec3(0f, -1f, 0f)

/**
 * The snow that the tree and everything around it stand in. The first swell is under the tree, the next two rise behind
 * the stacks, each gift has one, and the coin in front of the trunk lies on the last but one.
 */
private val BANK = GlassSnowbank(
    depth = 10f,
    swells = listOf(
        GlassSnowbank.Swell(Vec2(2f, -10f), Vec2(112f, 66f), 13f),
        GlassSnowbank.Swell(Vec2(-34f, -50f), Vec2(66f, 36f), 22f),
        GlassSnowbank.Swell(Vec2(66f, -46f), Vec2(58f, 34f), 19f),
        GlassSnowbank.Swell(Vec2(-107f, 30f), Vec2(49f, 52f), 12f),
        GlassSnowbank.Swell(Vec2(109f, 14f), Vec2(48f, 48f), 12f),
        GlassSnowbank.Swell(Vec2(-12f, 58f), Vec2(52f, 37f), 15.5f),
        GlassSnowbank.Swell(Vec2(62f, 48f), Vec2(41f, 36f), 13.5f)
    )
)

private const val STACK_COIN = 23f
private const val STACK_STEP = 6.1f

/** The stacks of coins around the trunk from the far one to the near one: where on the ground they are and how high. */
private val STACKS = listOf(
    Vec3(55f, 4f, -13f) to 4,
    Vec3(-57f, 4f, -4f) to 3,
    Vec3(-13f, 8.5f, 61f) to 1
)
private const val STACK_START = 0.35
private const val STACK_INTERVAL = 0.04

private class StakingGift(val place: Vec3, val size: Float, val yaw: Float, val tint: GlassTint)

/**
 * The gifts are wrapped in foil of these colors, which gets deeper where it reflects the ground, with large snowflakes
 * of the last one.
 */
private val PURPLE_FOIL =
    GlassTint(Vec3(0.92f, 0.50f, 1f), Vec3(0.40f, 0.09f, 0.78f), Vec3(1f, 0.10f, 0.60f))
private val BLUE_FOIL =
    GlassTint(Vec3(0.45f, 0.86f, 1f), Vec3(0.02f, 0.36f, 0.86f), Vec3(1f, 0.10f, 0.60f))
private val GIFTS = listOf(
    StakingGift(Vec3(97f, 15f, 22f), size = 37f, yaw = -26f, BLUE_FOIL),
    StakingGift(Vec3(-97f, 18f, 37f), size = 46f, yaw = 24f, PURPLE_FOIL)
)
private const val GIFT_START = 0.45

/** A box one point wide and its ribbon, whose bow is almost as wide as the box. */
private val BOX_SIZE = Vec3(1f, 0.86f, 1f)
private val RIBBON_SIZE = Vec3(0.19f, 0.89f, 1.03f)
private const val BOW_SIZE = 0.92f

/** Of the second ribbon and of the bow, on the box. */
private val SIDE_RIBBON_POSE = GlassPose(yaw = 90f)
private val BOW_POSE = GlassPose(Vec3(0f, RIBBON_SIZE.y / 2, 0f), scale = BOW_SIZE)

/**
 * The year's rewards under a Christmas tree, which stands in the snow among coins and gifts and is hung with them.
 *
 * [format] makes the text of [amount] and of the numbers it counts up through, without a currency, which the mark
 * [unit] stands for. [title] is over them. [logo] is the token's round logo on the coins; without one they are golden
 * and bear a percent sign.
 */
internal class YearRecapStakingArtwork(
    typesetter: GlassTypesetter,
    title: String,
    amount: Double,
    unit: Bitmap?,
    logo: Bitmap?,
    format: (Double) -> String
) : GlassArtwork {
    private class Tier(index: Int) {
        val look = TIERS[index]
        val boughs = GlassMesh.sculpture(BODY_SECTION, segments = look.boughs * BOUGH_SEGMENTS) {
                point,
                angle
            ->
            bendBough(point, angle, look.boughs)
        }
        val needles = growNeedles(index)

        /** The garland's string and the bulbs on it. */
        val string = makeGarland(look.rest, look.boughs)
        val bulbs = string.filterIndexed { place, _ -> place % STRING_STEPS == 0 }
    }

    private class Logo(val picture: GlassPicture, val rim: GlassTint)

    /** The needles are most of the work for this artwork, so the tiers are worked out at the same time. */
    private val tiers = runBlocking(Dispatchers.Default) {
        TIERS.indices.map { index -> async { Tier(index) } }.awaitAll()
    }
    private val trunk: GlassMesh = GlassMesh.trunk(TRUNK_RADIUS, TRUNK_LENGTH)
    private val bank = BANK.makeMesh()
    private val cylinder: GlassMesh = GlassMesh.cylinder(rounding = 0.3f)
    private val star: GlassMesh = GlassMesh.star()
    private val box = GlassMesh.slab(BOX_SIZE, corner = 0.12f, rim = 0.12f)
    private val ribbon = GlassMesh.slab(RIBBON_SIZE, corner = 0.05f, rim = 0.05f)
    private val bow: GlassMesh = GlassMesh.bow()
    private val coin: GlassMesh = GlassMesh.coin(isSmall = true)
    private val stackCoin = GlassMesh.rimmedCoin()
    private val logo = logo?.let { image ->
        GlassTint.ofEdge(image)?.let { rim -> Logo(GlassPicture(image), rim) }
    }

    /** Only the coins without a logo bear it. */
    private val percent = if (this.logo == null) {
        typesetter.setNumber("%", PERCENT_SIZE, isRaised = true)
    } else {
        null
    }
    private val amount =
        GlassCounter(typesetter, title, amount, isAmount = true, unit = unit, format = format)

    override val taps get() = amount.taps

    override fun makeFrame(moment: GlassMoment, board: GlassBoard): GlassFrame {
        val frame = GlassFrame()
        frame.addBackdrop(moment, board.screen)
        frame.addTurnable(TREE_POSE, moment) { scene ->
            val tree = GlassPose(TREE_PLACE, pitch = TREE_PITCH, roll = 1.2f * moment.sway(5.6))
            val bankPose = GROUND.placing(GlassPose(scale = moment.spring(0.0)))
            scene.add(GlassBody(bank, bankPose, GlassTint.SNOW, GlassSurface.SNOW))
            addStacks(scene, moment)
            val top = addTree(scene, tree, moment)
            addGifts(scene, moment)
            addStar(scene, top, moment)
        }
        frame.addSnowfall(moment, board.screen)

        amount.addTo(frame, moment, board)
        return frame
    }

    // Tree

    /** Grows the tree out of the snow and returns where its top is. */
    private fun addTree(frame: GlassFrame, tree: GlassPose, moment: GlassMoment): Vec3 {
        val trunkGrowth = moment.spring(TRUNK_START)
        var height = TRUNK_LENGTH * (trunkGrowth - 1)
        var top = height
        val trunkPose = tree.placing(GlassPose(Vec3(0f, -TRUNK_LENGTH, 0f), scale = trunkGrowth))
        frame.add(GlassBody(trunk, trunkPose, GlassTint.WOOD, GlassSurface.WOOD, restScale = 1f))
        tiers.forEachIndexed { index, tier ->
            val look = tier.look
            val start = TIER_START + TIER_INTERVAL * index
            val growth = moment.spring(start)
            val turn = look.rest + TREE_SPEED * moment.drift -
                TIER_TURN * (1 - moment.progress(start, TIER_TURN_DURATION))
            val pose = tree.placing(
                GlassPose(
                    Vec3(0f, height, 0f),
                    yaw = turn * 180 / PI_F,
                    scale =
                        look.radius * growth
                )
            )
            hangCoins(frame, look, pose, turn, start, isInFront = false, moment)
            frame.add(
                GlassBody(
                    tier.boughs,
                    pose,
                    GlassTint.BOUGH,
                    GlassSurface.BOUGH,
                    restScale = look.radius
                )
            )
            frame.add(
                GlassBody(
                    tier.needles,
                    pose,
                    GlassTint.FIR,
                    GlassSurface.NEEDLES,
                    restScale = look.radius
                )
            )
            addGarland(frame, index, pose, growth, moment)
            hangCoins(frame, look, pose, turn, start, isInFront = true, moment)
            top = max(top, height + look.radius * growth)
            height += look.radius * TIER_STEP * growth
        }
        return tree.point(Vec3(0f, top, 0f))
    }

    /**
     * A tier's garland, along which a wave of light runs. The coins cover it, although it winds around the tree in
     * front of them.
     */
    private fun addGarland(
        frame: GlassFrame,
        tier: Int,
        pose: GlassPose,
        growth: Float,
        moment: GlassMoment
    ) {
        val bulbs = tiers[tier].bulbs
        val string = tiers[tier].string.map(pose::point)
        frame.add(GlassLine(string, width = STRING_WIDTH, glow = 0f, opacity = STRING_OPACITY))
        val lights = ArrayList<GlassLight>(3 * bulbs.size)
        bulbs.forEachIndexed { index, bulb ->
            val share = (tier + index.toDouble() / bulbs.size) / TIERS.size
            val light = moment.progress(GARLAND_START + GARLAND_DURATION * share, 0.3)
            val shine = 0.62f + 0.38f * moment.sway(2.4, phase = -index / 5.0)
            val place = pose.point(bulb) + BULB_LIFT
            val color = index % BULB_COLORS.size
            lights += GlassLight(GlassLight.Kind.GLOW, place, 32 * light, BULB_GLOWS[color], shine)
            lights += GlassLight(GlassLight.Kind.DOT, place, 13 * growth, BULB_COLORS[color])
            lights += GlassLight(GlassLight.Kind.DOT, place, 9f, BULB_HEARTS[color], shine * light)
        }
        frame.add(lights)
    }

    /**
     * Hangs those of the coins around a tier that are in front of the tree or behind it. The tier is at [pose], turned
     * by [turn], and starts to open at [start].
     */
    private fun hangCoins(
        frame: GlassFrame,
        look: StakingTier,
        pose: GlassPose,
        turn: Float,
        start: Double,
        isInFront: Boolean,
        moment: GlassMoment
    ) {
        for (place in 0 until look.coins) {
            val angle = 2 * PI_F * place / look.coins
            if ((cos(angle + turn) >= 0) != isInFront) continue
            val scale = look.coinScale * moment.spring(start + COIN_DELAY + COIN_INTERVAL * place)
            hangCoin(frame, pose, angle, turn, scale)
        }
    }

    /** Hangs a coin from the tip of a bough at [angle] around a [tier], which is turned by [turn]. */
    private fun hangCoin(
        frame: GlassFrame,
        tier: GlassPose,
        angle: Float,
        turn: Float,
        scale: Float
    ) {
        val hook = tier.point(Vec3(0.95f * sin(angle), -0.18f, 0.95f * cos(angle)))
        val right = sin(angle + turn)
        val down = getHangingWay(right, cos(angle + turn))
        val cap = GlassPose(
            hook + down * COIN_GAP / 2f,
            Quat.between(DOWN, down),
            CAP_RADIUS * scale
        )
        frame.add(GlassBody(cylinder, cap, GlassTint.BRASS, GlassSurface.BRASS))
        val radius = COIN_RADIUS * scale
        val pose = GlassPose(hook + down * (COIN_GAP + radius), yaw = 50 * right)
            .placing(GlassPose(pitch = -14f, scale = radius))
        frame.add(
            GlassBody(
                coin,
                pose,
                logo?.rim ?: GlassTint.GOLD,
                GlassSurface.ENAMEL,
                picture = logo?.picture
            )
        )
        if (percent != null) {
            frame.add(GlassFigures(percent, pose.placing(PERCENT_POSE), depth = 3f))
        }
    }

    private fun addStar(frame: GlassFrame, top: Vec3, moment: GlassMoment) {
        val growth = moment.spring(STAR_START)
        val place = top + Vec3(0f, 8 + 14 * growth, 14f)
        val behind = place - Vec3(0f, 0f, 44f)
        frame.add(
            GlassLight(GlassLight.Kind.GLOW, behind, 220 * growth, STAR_HALO, opacity = 0.34f)
        )
        frame.lamps +=
            GlassLamp(place - Vec3(0f, 6f, 5f), reach = 52f, STAR_HALO, strength = 1.5f * growth)
        val yaw = 14 * moment.sway(5.0) + 120 * (1 - growth)
        val pose = GlassPose(place, yaw = yaw, roll = 5f, scale = STAR_RADIUS * growth)
        frame.add(GlassBody(star, pose, GlassTint.BRASS, GlassSurface.BRASS))
    }

    // Foot

    private fun addStacks(frame: GlassFrame, moment: GlassMoment) {
        var start = STACK_START
        for ((place, count) in STACKS) {
            for (index in 0 until count) {
                val growth = moment.spring(start)
                start += STACK_INTERVAL
                // A stack is never quite straight
                val aside = 1.6f * sin(index * 2.4f + place.x)
                val offset = Vec3(aside, STACK_STEP * index + 24 * max(0f, 1 - growth), 0f)
                val pose = GROUND.placing(
                    GlassPose(
                        place + offset,
                        pitch = -90f,
                        scale =
                            STACK_COIN * growth
                    )
                )
                frame.add(GlassBody(stackCoin, pose, STACK_GOLD, GlassSurface.BRASS))
            }
        }
    }

    private fun addGifts(frame: GlassFrame, moment: GlassMoment) {
        GIFTS.forEachIndexed { index, gift ->
            val growth = moment.spring(GIFT_START + 0.12 * index)
            val pose = GROUND.placing(
                GlassPose(
                    gift.place,
                    yaw = gift.yaw,
                    scale =
                        gift.size * growth
                )
            )
            frame.add(GlassBody(box, pose, gift.tint, GlassSurface.FOIL, restScale = gift.size))
            frame.add(
                GlassBody(
                    ribbon,
                    pose.placing(SIDE_RIBBON_POSE),
                    GlassTint.PEARL,
                    GlassSurface.PEARL
                )
            )
            frame.add(GlassBody(ribbon, pose, GlassTint.PEARL, GlassSurface.PEARL))
            frame.add(GlassBody(bow, pose.placing(BOW_POSE), GlassTint.PEARL, GlassSurface.PEARL))
        }
    }
}

/** The way a coin hangs down, by how far to the right and to the front of the tree it is. */
private fun getHangingWay(right: Float, front: Float) = normalize(
    Vec3(
        COIN_LEAN * right,
        -1f,
        COIN_LEAN * front
    )
)

private fun square(value: Float) = value * value

// Shapes of a tier, in its radii

/** Where a [point] of the section goes at [angle] around the tier: out and down to the tips of its boughs. */
private fun bendBough(point: Vec2, angle: Float, boughs: Int): Vec2 {
    val tip = sqrt(square(cos(angle * boughs / 2)) + 0.02f)
    val share = smoothstep(0.2f, 1f, point.x)
    return Vec2(
        point.x * (1 - BOUGH_DEPTH * share * (1 - tip)),
        point.y - BOUGH_DROOP * share * tip
    )
}

/** Twigs over the boughs of a [tier], where the coins do not hide them. */
private fun growNeedles(tier: Int): GlassMesh {
    val boughs = TIERS[tier].boughs
    val radius = TIERS[tier].radius
    val upperCoins = if (tier + 1 < TIERS.size) getHungCoins(tier + 1, tier) else emptyList()
    val coins = getHungCoins(tier, tier) + upperCoins
    return GlassMesh.needles(
        slope = { share, angle ->
            val position = mix(HEM.toFloat(), NEEDLES_END.toFloat(), share)
            val index = min(position.toInt(), SECTION.size - 2)
            val point =
                bendBough(mix(SECTION[index], SECTION[index + 1], position - index), angle, boughs)
            Vec3(point.x * sin(angle), point.y, point.x * cos(angle))
        },
        boughs = boughs,
        twig = TWIG_LENGTH / radius,
        needle = NEEDLE_SIZE / radius,
        // Less at the tips of the boughs, which hang lower than the rest of the hem
        overhang = { angle ->
            NEEDLE_OVERHANG / radius *
                (1 - 0.4f * square(cos(angle * boughs / 2)))
        },
        lean = { angle -> TWIG_LEAN * sin(angle * boughs) },
        isTaken = { point -> coins.any { it.isHiddenBy(point, radius) } }
    )
}

/** A coin in the space of a tier, in points. */
private class HungCoin(
    private val middle: Vec3,
    /** Away from the tree. */
    private val front: Vec3,
    private val radius: Float,
    /** Whether the needles over its top are those it hangs from. */
    private val isOwn: Boolean
) {
    /** Whether a needle at [point], in radii of the tier, grows through the coin or in front of it. */
    fun isHiddenBy(point: Vec3, tierRadius: Float): Boolean {
        val wayX = point.x * tierRadius - middle.x
        val wayY = point.y * tierRadius - middle.y
        val wayZ = point.z * tierRadius - middle.z
        val depth = wayX * front.x + wayY * front.y + wayZ * front.z
        val asideX = wayX - front.x * depth
        val asideY = wayY - front.y * depth
        val asideZ = wayZ - front.z * depth
        val distance = sqrt(asideX * asideX + asideY * asideY + asideZ * asideZ)
        // Tips of the hem may cover its cap and touch its top
        if (isOwn && asideY > radius - 6) return false
        return (abs(depth) < 4 && distance < radius) || (depth > 0 && distance < 0.95f * radius)
    }
}

/** The coins that hang from the tier [index] where the tree looks best, as they are around the tier [other]. */
private fun getHungCoins(index: Int, other: Int): List<HungCoin> {
    val look = TIERS[index]
    val turn = look.rest - TREE_SPEED
    val view = GlassPose(yaw = turn * 180 / PI_F, pitch = TREE_PITCH).rotation.inverse
    val lift = if (index == other) 0f else TIERS[other].radius * TIER_STEP
    val toOther = GlassPose(Vec3(0f, lift, 0f), yaw = (look.rest - TIERS[other].rest) * 180 / PI_F)
    return List(look.coins) { place ->
        val angle = 2 * PI_F * place / look.coins
        val radius = COIN_RADIUS * look.coinScale
        val outward = Vec3(sin(angle), 0f, cos(angle))
        val down = view.act(getHangingWay(sin(angle + turn), cos(angle + turn)))
        val hook = (outward * 0.95f - Vec3(0f, 0.18f, 0f)) * look.radius
        val middle = hook + down * (COIN_GAP + radius)
        HungCoin(
            toOther.point(middle),
            toOther.rotation.act(outward),
            radius,
            isOwn =
                index == other
        )
    }
}

/**
 * The garland's way around a tier, from the low end to the high one. They meet at the back of a tier turned by [rest].
 */
private fun makeGarland(rest: Float, boughs: Int): List<Vec3> {
    val steps = boughs * BULBS_PER_BOUGH * STRING_STEPS
    return List(steps) { step ->
        val share = step.toFloat() / steps
        val angle = 2 * PI_F * share + PI_F - rest + 0.6f
        val radius = mix(GARLAND_START_RADIUS, GARLAND_END_RADIUS, share)
        val index = SECTION.indexOfLast { it.x >= radius }
        val low = SECTION[index]
        val high = SECTION[index + 1]
        // Straight from bough to bough, as the tips stick out the farthest
        val point = bendBough(low + (high - low) * (low.x - radius) / (low.x - high.x), 0f, boughs)
        val distance = point.x + GARLAND_GAP
        Vec3(distance * sin(angle), point.y + GARLAND_GAP, distance * cos(angle))
    }
}
