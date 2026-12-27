package io.mywallet.uihome.yearRecap.artwork

import io.mywallet.uihome.yearRecap.artwork.YearRecapFireworks.Burst
import io.mywallet.uihome.yearRecap.artwork.YearRecapFireworks.Companion.GOLD
import io.mywallet.uihome.yearRecap.artwork.YearRecapFireworks.Companion.ICE
import io.mywallet.uihome.yearRecap.artwork.YearRecapFireworks.Companion.MINT
import io.mywallet.uihome.yearRecap.artwork.YearRecapFireworks.Companion.ROSE
import io.mywallet.uihome.yearRecap.glass.GlassArtwork
import io.mywallet.uihome.yearRecap.glass.GlassBoard
import io.mywallet.uihome.yearRecap.glass.GlassBody
import io.mywallet.uihome.yearRecap.glass.GlassFrame
import io.mywallet.uihome.yearRecap.glass.GlassLight
import io.mywallet.uihome.yearRecap.glass.GlassLine
import io.mywallet.uihome.yearRecap.glass.GlassMesh
import io.mywallet.uihome.yearRecap.glass.GlassMoment
import io.mywallet.uihome.yearRecap.glass.GlassPose
import io.mywallet.uihome.yearRecap.glass.GlassRect
import io.mywallet.uihome.yearRecap.glass.GlassSnowcap
import io.mywallet.uihome.yearRecap.glass.GlassSurface
import io.mywallet.uihome.yearRecap.glass.GlassTint
import io.mywallet.uihome.yearRecap.glass.GlassTypesetter
import io.mywallet.uihome.yearRecap.glass.PI_F
import io.mywallet.uihome.yearRecap.glass.Vec2
import io.mywallet.uihome.yearRecap.glass.Vec3
import io.mywallet.uihome.yearRecap.glass.addBackdrop
import io.mywallet.uihome.yearRecap.glass.addLargeText
import io.mywallet.uihome.yearRecap.glass.addSnowfall
import io.mywallet.uihome.yearRecap.glass.ball
import io.mywallet.uihome.yearRecap.glass.distance
import io.mywallet.uihome.yearRecap.glass.figure
import io.mywallet.uihome.yearRecap.glass.mix
import io.mywallet.uihome.yearRecap.glass.outlineLine
import io.mywallet.uihome.yearRecap.glass.revolution
import io.mywallet.uihome.yearRecap.glass.sculpture
import io.mywallet.uihome.yearRecap.glass.settle
import io.mywallet.uihome.yearRecap.glass.smoothCurve
import io.mywallet.uihome.yearRecap.glass.star
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.withSign

/** How far above the screen everything on a string drops in from. */
private const val DROP_MARGIN = 60f

/**
 * Half the width of a digit's line, where its flat face starts, half its thickness and how round its inner corners are.
 */
private const val DIGIT_RADIUS = 24f
private const val DIGIT_BEVEL = 10f
private const val DIGIT_THICKNESS = 13f
private const val DIGIT_FILLET = 3f

/** Between two points of a digit's line. */
private const val LINE_STEP = 2.8f

/** Between two points of its arcs, in degrees. */
private const val ARC_STEP = 4f

/** How far under its place a digit starts to grow. */
private const val DIGIT_RISE = 80f

/** A place for a digit: its middle at rest, what it is turned by there, in degrees, and when it starts to grow. */
private class CoverDigitPlace(
    val tint: GlassTint,
    val place: Vec3,
    val yaw: Float,
    val roll: Float,
    val start: Double
)

/** The four digits row by row. The lower ones stand a little wider. */
private val DIGITS = listOf(
    CoverDigitPlace(
        makeEnamel(0.10f, 0.50f, 1f),
        Vec3(-81f, 136f, 0f),
        yaw = 10f,
        roll = 4f,
        start = 0.1
    ),
    CoverDigitPlace(
        makeEnamel(0.98f, 0.27f, 0.24f),
        Vec3(81f, 136f, 0f),
        yaw = -8f,
        roll = -4f,
        start = 0.25
    ),
    CoverDigitPlace(
        makeEnamel(0.16f, 0.74f, 0.38f),
        Vec3(-86f, -76f, 0f),
        yaw = 8f,
        roll = -4f,
        start = 0.4
    ),
    CoverDigitPlace(
        makeEnamel(1f, 0.76f, 0.14f),
        Vec3(86f, -76f, 0f),
        yaw = -8f,
        roll = 4f,
        start = 0.55
    )
)
private const val DIGIT_SCALE = 0.92f

/** The most the title under them takes. */
private const val TITLE_WIDTH = 300f

/**
 * How thick the snow on the top of a digit is, before the digit is scaled, and how steep a side it stays on, from 0
 * to 1.
 */
private const val SNOW_THICKNESS = 9f
private const val SNOW_STEEPNESS = 0.2f

/** In radii of what hangs on a string: how thick the snow on a bauble and on the star is. */
private const val BAUBLE_SNOW = 0.19f
private const val STAR_SNOW = 0.17f

private const val CAP_RADIUS = 5.6f
private const val EYELET_RADIUS = 3.5f

/** From a bauble to the top of the eyelet it hangs by. */
private const val HOOK_LENGTH = 14f

/** Where a bauble is at rest, how large it is and when it drops in. */
private class CoverBauble(
    val place: Vec3,
    val radius: Float,
    val tint: GlassTint,
    val start: Double
)

private val LAVENDER =
    GlassTint(Vec3(0.84f, 0.74f, 1f), Vec3(0.48f, 0.30f, 0.98f), Vec3(0.44f, 0.28f, 0.94f))

/** Small baubles far behind the digits. */
private val BAUBLES = listOf(
    CoverBauble(Vec3(-193f, 69f, -90f), 16f, GlassTint.RED, start = 0.9),
    CoverBauble(Vec3(193f, 10f, -90f), 13f, GlassTint.GREEN, start = 1.0),
    CoverBauble(Vec3(0f, -142f, -90f), 14f, LAVENDER, start = 1.1)
)
private const val STRING_LENGTH = 60f

/** The star in the middle of the four digits. */
private val STAR_PLACE = Vec3(1f, 38f, -40f)
private const val STAR_RADIUS = 20f
private const val STAR_START = 0.6
private const val STAR_EYELET = 5f

/** How deep the star's tip goes into its eyelet. */
private const val STAR_TIP = 2.4f

/**
 * A string of lights: its middle, how fast it rises to the sides, how much it leans to the right and when it drops in.
 */
private class CoverGarland(val place: Vec3, val rise: Float, val tilt: Float, val start: Double)

/** The strings of lights behind the upper and the lower digits. */
private val GARLANDS = listOf(
    CoverGarland(Vec3(0f, 200f, -70f), rise = 0.0015f, tilt = -0.02f, start = 0.2),
    CoverGarland(Vec3(0f, -22f, -70f), rise = 0.0012f, tilt = 0.15f, start = 0.35)
)

/** Pieces of a string from its middle to an end. */
private const val GARLAND_STEPS = 20
private const val BULB_SPACING = 37f

/** The outline of a lamp that hangs from the origin with its tip down, for a radius of 1. */
private val BULB_PROFILE = listOf(
    Vec2(0f, -3.1f),
    Vec2(0.34f, -2.9f),
    Vec2(0.8f, -2.2f),
    Vec2(1f, -1.45f),
    Vec2(0.9f, -0.75f),
    Vec2(0.6f, -0.2f),
    Vec2(0f, 0f)
)
private const val BULB_RADIUS = 4f
private const val SOCKET_LENGTH = 3f

/** The end of a socket under the knot on the string, and the lamp in it. */
private val SOCKET_POSE = GlassPose(Vec3(0f, -SOCKET_LENGTH, 0f))
private val BULB_POSE = GlassPose(scale = BULB_RADIUS)
private val BULB_AMBER =
    GlassTint(Vec3(1f, 0.70f, 0.20f), Vec3(1f, 0.52f, 0.10f), Vec3(0.98f, 0.46f, 0.06f))
private val BULB_HEART = Vec3(1f, 0.96f, 0.78f)

/** Redder than it looks, as it adds to the blue of the sky. */
private val WARM_GLOW = Vec3(1f, 0.46f, 0.10f)

private val FIREWORKS = YearRecapFireworks(
    bursts = listOf(
        Burst(x = -96f, y = 266f, radius = 104f, color = ROSE, heart = GOLD, start = 0.9),
        Burst(x = 112f, y = 290f, radius = 86f, color = GOLD, heart = MINT, start = 1.2),
        Burst(x = 0f, y = 322f, radius = 38f, color = MINT, heart = ICE, start = 1.9),
        Burst(x = 26f, y = 284f, radius = 112f, color = MINT, heart = GOLD, start = 2.7),
        Burst(x = -134f, y = 306f, radius = 42f, color = GOLD, heart = ROSE, start = 3.4),
        Burst(x = 104f, y = 270f, radius = 104f, color = ROSE, heart = GOLD, start = 4.0),
        Burst(x = -84f, y = 284f, radius = 100f, color = GOLD, heart = ROSE, start = 4.8),
        Burst(x = 136f, y = 318f, radius = 40f, color = MINT, heart = GOLD, start = 5.3)
    ),
    period = 6.0
)

/** The middle line of a 6, which runs down to the left into its ring and around it. */
private val SIX = List(16) { step ->
    val share = step / 16f
    val left = 1 - share
    Vec2(20f, 76f) * (left * left) + Vec2(-49f, 16f) * (2 * share * left) +
        Vec2(-49f, -32f) * (share * share)
} + makeArc(Vec2(0f, -32f), Vec2(49f, 44f), 180f, 540f)

/** The middle lines of the digits from 0 to 9, 152 tall, of round arcs and straight strokes. */
private val DIGIT_LINES = listOf(
    makeArc(Vec2(0f, 26f), Vec2(50f, 50f), 90f, 180f) +
        makeArc(Vec2(0f, -26f), Vec2(50f, 50f), 180f, 360f) +
        makeArc(Vec2(0f, 26f), Vec2(50f, 50f), 0f, 84f),
    listOf(Vec2(-28f, 50f)) +
        makeArc(Vec2(6f, 70f), Vec2(6f, 6f), 130f, 0f) +
        Vec2(12f, -76f),
    makeArc(Vec2(0f, 30f), Vec2(46f, 46f), 172f, -48f) +
        makeArc(Vec2(-38f, -68f), Vec2(8f, 8f), 132f, 270f) +
        Vec2(50f, -76f),
    makeArc(Vec2(0f, 40f), Vec2(42f, 36f), 158f, -90f) +
        makeArc(Vec2(-12f, 4f), Vec2(0.5f, 0.5f), 90f, 270f) +
        makeArc(Vec2(0f, -36f), Vec2(50f, 40f), 90f, -156f),
    listOf(Vec2(54f, -45f)) +
        makeArc(Vec2(-38f, -37f), Vec2(8f, 8f), 270f, 157f) +
        makeArc(Vec2(10f, 64f), Vec2(12f, 12f), 157f, 0f) +
        Vec2(22f, -76f),
    listOf(Vec2(40f, 76f)) +
        makeArc(Vec2(-26f, 66f), Vec2(10f, 10f), 90f, 172f) +
        makeArc(Vec2(-37f, 17f), Vec2(6f, 6f), 172f, 300f) +
        makeArc(Vec2(0f, -26f), Vec2(50f, 50f), 120f, -152f),
    SIX,
    listOf(Vec2(-46f, 76f)) +
        makeArc(Vec2(34f, 66f), Vec2(10f, 10f), 90f, -20f) +
        Vec2(-8f, -76f),
    makeArc(Vec2(0f, 40f), Vec2(43f, 36f), 270f, 624f) +
        makeArc(Vec2(0f, -36f), Vec2(50f, 40f), 84f, -270f),
    SIX.map { -it }
)

/** The only digit whose line closes on itself. */
private const val LOOPED_DIGIT = 0

/**
 * The year in thick enamel digits with a little snow on them, made as the coins of the other pages, which float in the
 * air, two over two, with strings of lights, small baubles and fireworks behind them and a large title below.
 *
 * [year] has four digits.
 */
internal class YearRecapCoverArtwork(typesetter: GlassTypesetter, year: String, title: String) :
    GlassArtwork {
    private class Digit(val plate: GlassMesh, val snow: GlassMesh)

    private val digits = year.mapIndexed { index, digit -> makeDigit(digit.digitToInt(), index) }
    private val hanger = YearRecapHanger()
    private val ball: GlassMesh = GlassMesh.ball()
    private val ballSnow = makeBallSnow()
    private val star: GlassMesh = GlassMesh.star()
    private val starSnow = GlassSnowcap.makeStarSnow(STAR_SNOW)
    private val bulb = GlassMesh.revolution(smoothCurve(BULB_PROFILE, 5), segments = 32)
    private val title = typesetter.setLargeText(title, TITLE_WIDTH)

    override val taps get() = FIREWORKS.taps

    override fun makeFrame(moment: GlassMoment, board: GlassBoard): GlassFrame {
        val frame = GlassFrame()
        frame.addBackdrop(moment, board.screen)
        FIREWORKS.addTo(frame, moment)
        for (index in GARLANDS.indices) addGarland(frame, index, moment, board.screen)
        for (index in BAUBLES.indices) addBauble(frame, index, moment, board.screen)
        addStar(frame, moment, board.screen)
        for (index in digits.indices) addDigit(frame, index, moment)
        frame.addLargeText(title, board.numberLine, moment, board.numberScale)
        frame.addSnowfall(moment, board.screen)
        return frame
    }

    /** A string of lamps from edge to edge of the screen, which light up one after another. */
    private fun addGarland(frame: GlassFrame, index: Int, moment: GlassMoment, screen: GlassRect) {
        val garland = GARLANDS[index]
        val phase = 0.4 * index
        val sway = 3 * moment.sway(5.2, phase)
        val drop =
            (screen.maxY + DROP_MARGIN - garland.place.y) * (1 - moment.spring(garland.start))

        fun getPoint(x: Float) =
            garland.place + Vec3(x, drop + sway + (garland.rise * x + garland.tilt) * x, 0f)

        // One side of the screen can be farther than the other, as the board is in the middle of its free area
        val bulbsAside = ceil(max(screen.maxX, -screen.minX) / BULB_SPACING).toInt()
        val end = (bulbsAside + 1) * BULB_SPACING
        val points =
            List(2 * GARLAND_STEPS + 1) { getPoint(end * (it - GARLAND_STEPS) / GARLAND_STEPS) }
        frame.add(GlassLine(points, width = 1.3f, glow = 0.1f, opacity = 0.7f))
        val lights = ArrayList<GlassLight>(4 * bulbsAside)
        for (bulbIndex in 0 until 2 * bulbsAside) {
            val knot = GlassPose(
                getPoint((bulbIndex - bulbsAside + 0.5f) * BULB_SPACING),
                roll = 5 * moment.sway(3.4, phase + bulbIndex * 0.29)
            )
            val socket = knot.placing(SOCKET_POSE)
            val light = min(1f, moment.spring(garland.start + 0.8 + 0.08 * bulbIndex)) *
                (0.86f + 0.14f * moment.sway(1.9, phase + bulbIndex * 0.37))
            val heart = socket.point(Vec3(0f, -1.5f * BULB_RADIUS, 0f))
            frame.add(GlassBody(bulb, socket.placing(BULB_POSE), BULB_AMBER, light = 0.9f * light))
            frame.add(hanger.cap(socket, -1f, 0.75f * BULB_RADIUS))
            lights +=
                GlassLight(
                    GlassLight.Kind.GLOW,
                    heart - Vec3(0f, 0f, 8f),
                    52f,
                    WARM_GLOW,
                    0.6f * light
                )
            lights +=
                GlassLight(GlassLight.Kind.DOT, heart + Vec3(0f, 0f, 6f), 8f, BULB_HEART, light)
        }
        frame.add(lights)
    }

    private fun addBauble(frame: GlassFrame, index: Int, moment: GlassMoment, screen: GlassRect) {
        val bauble = BAUBLES[index]
        val pose =
            hang(frame, bauble.place, bauble.radius + HOOK_LENGTH, bauble.start, moment, screen)
        frame.add(hanger.eyelet(pose, bauble.radius + HOOK_LENGTH - EYELET_RADIUS, EYELET_RADIUS))
        frame.add(hanger.cap(pose, bauble.radius - 0.7f, CAP_RADIUS))
        frame.add(
            GlassBody(
                ball,
                pose.placing(GlassPose(scale = bauble.radius)),
                bauble.tint,
                GlassSurface.LACQUER
            )
        )
        // Seen from another side on each
        val snowPose = pose.placing(GlassPose(yaw = 130f * index, scale = bauble.radius))
        frame.add(GlassBody(ballSnow, snowPose, GlassTint.SNOW, GlassSurface.SNOW))
    }

    /** A golden star in the light between the digits. */
    private fun addStar(frame: GlassFrame, moment: GlassMoment, screen: GlassRect) {
        val eyeletHeight = STAR_RADIUS + STAR_EYELET - STAR_TIP
        val pose = hang(frame, STAR_PLACE, eyeletHeight + STAR_EYELET, STAR_START, moment, screen)
        frame.add(
            GlassLight(
                GlassLight.Kind.GLOW,
                pose.position - Vec3(0f, 0f, 30f),
                size = 110f,
                color = WARM_GLOW,
                opacity = 0.4f + 0.06f * moment.sway(2.4)
            )
        )
        val starPose = pose.placing(GlassPose(yaw = 22 * moment.sway(5.6), scale = STAR_RADIUS))
        frame.add(hanger.eyelet(pose, eyeletHeight, STAR_EYELET))
        frame.add(GlassBody(star, starPose, GlassTint.BRASS, GlassSurface.BRASS))
        frame.add(GlassBody(starSnow, starPose, GlassTint.SNOW, GlassSurface.SNOW))
    }

    /**
     * Drops a string in from above the screen at [start] and returns where what hangs on it is: its middle comes to
     * rest at [place], and the string holds it [reach] above the middle.
     */
    private fun hang(
        frame: GlassFrame,
        place: Vec3,
        reach: Float,
        start: Double,
        moment: GlassMoment,
        screen: GlassRect
    ): GlassPose {
        val elapsed = moment.time - start
        val drop =
            (screen.maxY + DROP_MARGIN - place.y) * settle(elapsed, period = 1.5, damping = 4.8)
        val swing =
            5 * settle(elapsed, period = 1.9, damping = 1.1) +
                2 * moment.sway(4.1 + 0.8 * start, start)
        val knot = GlassPose(place + Vec3(0f, reach + STRING_LENGTH + drop, 0f), roll = swing)
        val ends = listOf(knot.position, knot.point(Vec3(0f, -STRING_LENGTH, 0f)))
        frame.add(GlassLine(ends, width = 1.2f, glow = 0.15f, startOpacity = 0f))
        return knot.placing(GlassPose(Vec3(0f, -STRING_LENGTH - reach, 0f)))
    }

    /** A digit with its snow, which grows on its way up and stays afloat at its place, bobbing at its own pace. */
    private fun addDigit(frame: GlassFrame, index: Int, moment: GlassMoment) {
        val look = DIGITS[index]
        val elapsed = moment.time - look.start
        val phase = 0.27 * index
        val side = if (look.place.x < 0) 1f else -1f
        val shortage = settle(elapsed, period = 2.2, damping = 3.4)
        val rise = DIGIT_RISE * shortage
        val drift = Vec3(
            1.5f * moment.sway(7.1, phase + 0.2),
            4 * moment.sway(4.4 + 0.35 * index, phase) - rise,
            0f
        )
        val spin = side * 70 * settle(elapsed, period = 2.4, damping = 2.0)
        val swing = side * 9 * settle(elapsed, period = 2.6, damping = 1.4)
        val pose = GlassPose(
            look.place + drift,
            yaw = look.yaw + spin + 5 * moment.sway(6.3, phase),
            roll = look.roll + swing + 1.5f * moment.sway(5.2, phase + 0.4),
            scale = DIGIT_SCALE * (1 - shortage)
        )
        val digit = digits[index]
        frame.add(GlassBody(digit.plate, pose, look.tint, GlassSurface.ENAMEL))
        frame.add(GlassBody(digit.snow, pose, GlassTint.SNOW, GlassSurface.SNOW))
    }

    private companion object {
        /** The digit [value] at the place [index] of the year, its middle at the origin. */
        fun makeDigit(value: Int, index: Int): Digit {
            val isLoop = value == LOOPED_DIGIT
            val filled = fillLine(DIGIT_LINES[value], isLoop)
            val middle = Vec2((filled.minOf { it.x } + filled.maxOf { it.x }) / 2, 0f)
            val line = filled.map { it - middle }
            return Digit(
                plate = GlassMesh.figure(
                    line,
                    isLoop,
                    radius = DIGIT_RADIUS,
                    bevel = DIGIT_BEVEL,
                    thickness = DIGIT_THICKNESS,
                    fillet = DIGIT_FILLET
                ),
                snow = GlassSnowcap.makeMesh(
                    outlineLine(line, isLoop, DIGIT_RADIUS),
                    depth = DIGIT_THICKNESS,
                    thickness = SNOW_THICKNESS,
                    steepness = SNOW_STEEPNESS,
                    isOnlyOnTop = true,
                    seed = index
                )
            )
        }
    }
}

private fun makeEnamel(red: Float, green: Float, blue: Float): GlassTint {
    val color = Vec3(red, green, blue)
    return GlassTint(color, color, color)
}

/** The snow on a ball of radius 1: a cap whose round border hangs lower at some places. */
private fun makeBallSnow(): GlassMesh {
    // Around the border from inside the ball, then over the top
    val section = List(37) { Vec2(mix(-0.7f, PI_F / 2, it / 36f), 0f) }
    return GlassMesh.sculpture(section, segments = 72) { spot, angle ->
        val share = cos(spot.x)
        val polar = share * (0.98f + 0.12f * sin(2 * angle + 0.6f) + 0.07f * sin(3 * angle + 2))
        val height = 0.4f + 0.6f * sqrt(1 - share.pow(7)).withSign(spot.x)
        val radius = 1 + BAUBLE_SNOW * height * (1 + 0.3f * polar * sin(angle + 1))
        Vec2(sin(polar), cos(polar)) * radius
    }
}

/**
 * Points along an ellipse around [middle] between two angles in degrees, counted counter-clockwise from its right.
 */
private fun makeArc(middle: Vec2, radii: Vec2, from: Float, to: Float): List<Vec2> {
    val steps = ceil(abs(to - from) / ARC_STEP).toInt()
    return List(steps + 1) { step ->
        val angle = mix(from, to, step.toFloat() / steps) * PI_F / 180
        middle + radii * Vec2(cos(angle), sin(angle))
    }
}

/** [line] with points along its straight strokes too. */
private fun fillLine(line: List<Vec2>, isLoop: Boolean): List<Vec2> {
    val ends = if (isLoop) line + line.first() else line
    val points = ends.zipWithNext().flatMap { (from, to) ->
        val steps = ceil(distance(from, to) / LINE_STEP - 0.01f).toInt()
        List(steps) { mix(from, to, it.toFloat() / steps) }
    }
    return if (isLoop) points else points + line.last()
}
