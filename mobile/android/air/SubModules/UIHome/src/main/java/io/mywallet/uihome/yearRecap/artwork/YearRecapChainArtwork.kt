package io.mywallet.uihome.yearRecap.artwork

import android.graphics.Bitmap
import io.mywallet.uihome.yearRecap.glass.GlassArtwork
import io.mywallet.uihome.yearRecap.glass.GlassBoard
import io.mywallet.uihome.yearRecap.glass.GlassBody
import io.mywallet.uihome.yearRecap.glass.GlassCounter
import io.mywallet.uihome.yearRecap.glass.GlassFrame
import io.mywallet.uihome.yearRecap.glass.GlassLight
import io.mywallet.uihome.yearRecap.glass.GlassMesh
import io.mywallet.uihome.yearRecap.glass.GlassMoment
import io.mywallet.uihome.yearRecap.glass.GlassPicture
import io.mywallet.uihome.yearRecap.glass.GlassPose
import io.mywallet.uihome.yearRecap.glass.GlassSnowbank
import io.mywallet.uihome.yearRecap.glass.GlassSurface
import io.mywallet.uihome.yearRecap.glass.GlassTap
import io.mywallet.uihome.yearRecap.glass.GlassTint
import io.mywallet.uihome.yearRecap.glass.GlassTypesetter
import io.mywallet.uihome.yearRecap.glass.PI_F
import io.mywallet.uihome.yearRecap.glass.Vec2
import io.mywallet.uihome.yearRecap.glass.Vec3
import io.mywallet.uihome.yearRecap.glass.addBackdrop
import io.mywallet.uihome.yearRecap.glass.addSnowfall
import io.mywallet.uihome.yearRecap.glass.addTurnable
import io.mywallet.uihome.yearRecap.glass.ball
import io.mywallet.uihome.yearRecap.glass.coin
import io.mywallet.uihome.yearRecap.glass.heap
import io.mywallet.uihome.yearRecap.glass.mix
import io.mywallet.uihome.yearRecap.glass.revolution
import io.mywallet.uihome.yearRecap.glass.settle
import io.mywallet.uihome.yearRecap.glass.smoothCurve
import io.mywallet.uihome.yearRecap.glass.smoothstep
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/** How far above the screen the globe falls from. */
private const val DROP_MARGIN = 40f
private const val FALL_DURATION = 0.4

/** How hard the globe lands. */
private const val LANDING_STRENGTH = 0.8f

/** The middle of the snow, which the viewer looks at from a little above. */
private val GROUND = GlassPose(Vec3(0f, -89f, 0f), pitch = 11f)

/** The globe presses down the first swell, and the others lie around it from the left to the right. */
private val BANK = GlassSnowbank(
    depth = 4f,
    swells = listOf(
        GlassSnowbank.Swell(Vec2(0f, 0f), Vec2(122f, 124f), 15.5f),
        GlassSnowbank.Swell(Vec2(-112f, -44f), Vec2(62f, 50f), 27f),
        GlassSnowbank.Swell(Vec2(-131f, 34f), Vec2(49f, 56f), 18f),
        GlassSnowbank.Swell(Vec2(-66f, 83f), Vec2(66f, 46f), 17.5f),
        GlassSnowbank.Swell(Vec2(34f, 90f), Vec2(58f, 41f), 17f),
        GlassSnowbank.Swell(Vec2(118f, 54f), Vec2(57f, 52f), 19f),
        GlassSnowbank.Swell(Vec2(127f, -18f), Vec2(48f, 56f), 22f)
    )
)

/** How high over the ground the foot of the globe is, sunk into the snow. */
private const val FOOT_HEIGHT = 9f

/** The outline of the turned wooden base from its foot up, points of radius and height. */
private val BASE_PROFILE = listOf(
    Vec2(
        0f,
        0f
    ),
    Vec2(110f, 0f), Vec2(114f, 3f), Vec2(115f, 9f), Vec2(113f, 15f), Vec2(108f, 18.5f),
    Vec2(
        100f,
        20f
    ),
    Vec2(96f, 24f), Vec2(94f, 31f), Vec2(94.5f, 38f), Vec2(97f, 43f), Vec2(98f, 46f),
    Vec2(
        102f,
        47f
    ),
    Vec2(105f, 50f), Vec2(105.5f, 54f), Vec2(104f, 57.5f), Vec2(100f, 59f), Vec2(0f, 60f)
)
private val BASE_TINT =
    GlassTint(Vec3(0.24f, 0.48f, 1f), Vec3(0.08f, 0.22f, 0.76f), Vec3(0.05f, 0.14f, 0.58f))
private val ORANGE =
    GlassTint(Vec3(1f, 0.63f, 0.24f), Vec3(1f, 0.42f, 0.06f), Vec3(1f, 0.50f, 0.12f))

/** The outline of the brass band that holds the ball, in the same way. */
private val BAND_PROFILE = listOf(
    Vec2(
        94f,
        57f
    ),
    Vec2(102f, 58f), Vec2(103.5f, 60f), Vec2(102f, 62f), Vec2(100.5f, 63f), Vec2(100.5f, 67f),
    Vec2(103f, 69f), Vec2(103f, 72f), Vec2(100f, 73f), Vec2(94f, 72f)
)

private const val BALL_RADIUS = 136f

/** The middle of the ball over the foot of the base. */
private const val BALL_HEIGHT = 164f

/** Where the ball ends inside the base, below its middle. */
private const val BALL_FOOT = 102f
private const val BALL_STEPS = 60

/** The snow inside, from the middle of the ball: how high its middle and its border at the glass are. */
private const val FLOOR = -66f
private const val FLOOR_BORDER = -92f

/** The first swell fills the ball up to the glass, and the coin stands in the second one. */
private val FLOOR_SNOW = GlassSnowbank(
    swells = listOf(
        GlassSnowbank.Swell(Vec2(0f, 0f), Vec2(97f, 97f), 19f),
        GlassSnowbank.Swell(Vec2(8f, 16f), Vec2(64f, 58f), 30f),
        GlassSnowbank.Swell(Vec2(-44f, 24f), Vec2(46f, 48f), 25f),
        GlassSnowbank.Swell(Vec2(55f, 28f), Vec2(36f, 42f), 22.5f)
    )
)

private const val COIN_RADIUS = 87f
private val COIN_PLACE = Vec3(0f, 14f, 6f)

/** The snow on the coin. */
private val SNOW = GlassSnowbank(
    depth = -3f,
    swells = listOf(
        GlassSnowbank.Swell(Vec2(2f, 0f), Vec2(54f, 21f), 10f),
        GlassSnowbank.Swell(Vec2(17f, 1f), Vec2(44f, 22f), 16.5f),
        GlassSnowbank.Swell(Vec2(-47f, 0f), Vec2(33f, 19f), 12.5f),
        GlassSnowbank.Swell(Vec2(58f, 0f), Vec2(25f, 17.5f), 10.5f)
    )
)

/** Where the firs stand, from the middle of the ball, how far they are turned and how high they are. */
private val FIRS = listOf(
    GlassPose(Vec3(-69f, -75f, -16f), yaw = 0f, scale = 86f),
    GlassPose(Vec3(70f, -75f, -14f), yaw = 20f, scale = 68f)
)

private class GlobeBauble(
    /** Where on the ground its middle is. */
    val place: Vec3,
    val radius: Float,
    /** How far it is turned, in degrees. */
    val roll: Float,
    /** For how many seconds the landing throws it up. */
    val hop: Float,
    val tint: GlassTint
)

/** The baubles lying beside the globe. */
private val BAUBLES = listOf(
    GlobeBauble(Vec3(-147f, 29f, 26f), radius = 17f, roll = 38f, hop = 0.29f, ORANGE),
    GlobeBauble(Vec3(-124f, 23.5f, 58f), radius = 12f, roll = -52f, hop = 0.38f, GlassTint.GREEN),
    GlobeBauble(Vec3(146f, 24f, 34f), radius = 14f, roll = -36f, hop = 0.34f, GlassTint.GOLD)
)

private const val FLAKE_COUNT = 160

/** How far from the middle of the ball the flakes can be. */
private const val FLAKE_REACH = 129f

/** The radius of the coin with its snow, which they go around. */
private const val COIN_REACH = 100f

/** The multiples of these numbers, without what is before the point, fill a cube evenly. */
private val FLAKE_SEEDS = List(FLAKE_COUNT) { index ->
    Vec3(
        fract(0.81917f * (index + 1)),
        fract(0.67104f * (index + 1)),
        fract(0.54970f * (index + 1))
    )
}
private val OTHER_FLAKE_SEEDS = List(FLAKE_COUNT) { index ->
    Vec3(
        fract(0.75488f * (index + 1)),
        fract(0.56984f * (index + 1)),
        fract(0.41421f * (index + 1))
    )
}

private const val SPLASH_COUNT = 44
private const val SPLASH_DURATION = 0.75
private val SPLASH_SEEDS =
    List(SPLASH_COUNT) { index -> Vec2(fract(0.75488f * index), fract(0.56984f * index)) }

/**
 * The network a person has used the most: its coin in a snow globe, which falls into the snow and whirls up the snow
 * inside.
 *
 * [title] is over the [name] of the network, and [logo] covers both faces of its coin.
 */
internal class YearRecapChainArtwork(
    typesetter: GlassTypesetter,
    title: String,
    name: String,
    logo: Bitmap
) : GlassArtwork {
    private val bank = BANK.makeMesh()
    private val base = GlassMesh.revolution(smoothCurve(BASE_PROFILE, 6))
    private val band = GlassMesh.revolution(smoothCurve(BAND_PROFILE, 5))
    private val ball = makeBallWall()
    private val floor = FLOOR_SNOW.makeMesh(segments = 180)
    private val coin: GlassMesh = GlassMesh.coin()
    private val snow = GlassMesh.heap(SNOW)
    private val fir = YearRecapSmallFir()
    private val bauble = GlassMesh.ball()
    private val hanger = YearRecapHanger()
    private val picture = GlassPicture(logo)
    private val rim = GlassTint.ofEdge(logo) ?: GlassTint.BLUE
    private val number = GlassCounter(typesetter, title, value = 0.0, isAmount = false) { name }

    override val taps = listOf(GlassTap(FALL_DURATION, GlassTap.Feel.LANDING, LANDING_STRENGTH))

    override fun makeFrame(moment: GlassMoment, board: GlassBoard): GlassFrame {
        val frame = GlassFrame()
        frame.addBackdrop(moment, board.screen)
        frame.addTurnable(GROUND, moment) { scene ->
            val ground = GROUND.placing(GlassPose(scale = moment.spring(0.0)))
            scene.add(GlassBody(bank, ground, GlassTint.SNOW, GlassSurface.SNOW))
            val fall = min(1.0, moment.time / FALL_DURATION).toFloat()
            val landing = moment.time - FALL_DURATION
            val top = board.screen.maxY + DROP_MARGIN - GROUND.position.y
            val shake = 4.5f * settle(landing, period = 0.5, damping = 5.0)
            val globe = GROUND.placing(
                GlassPose(Vec3(0f, FOOT_HEIGHT + top * (1 - fall * fall), 0f), roll = shake)
            )
            scene.add(GlassBody(base, globe, BASE_TINT, GlassSurface.LACQUER))
            scene.add(GlassBody(band, globe, GlassTint.BRASS, GlassSurface.BRASS))
            addBaubles(scene, ground, landing)
            val middle = globe.placing(GlassPose(Vec3(0f, BALL_HEIGHT, 0f)))
            addScene(scene, middle, landing, moment)
            addFlakes(scene, middle, landing)
            scene.add(
                GlassBody(ball, middle, GlassTint.CLEAR, GlassSurface.CLEAR, castsShadow = false)
            )
            addSplash(scene, landing)
        }
        frame.addSnowfall(moment, board.screen)
        number.addTo(frame, moment, board)
        return frame
    }

    /** The baubles in the snow, which hop as the globe lands beside them. */
    private fun addBaubles(frame: GlassFrame, ground: GlassPose, landing: Double) {
        for (look in BAUBLES) {
            val place = look.place + Vec3(0f, getHop(landing.toFloat(), look.hop), 0f)
            val roll = look.roll + 14 * settle(landing, period = 0.7, damping = 5.0)
            val pose = ground.placing(GlassPose(place, pitch = 24f, roll = roll))
            val baublePose = pose.placing(GlassPose(scale = look.radius))
            frame.add(hanger.eyelet(pose, 1.34f * look.radius, 0.24f * look.radius))
            frame.add(hanger.cap(pose, 0.92f * look.radius, 0.34f * look.radius))
            frame.add(GlassBody(bauble, baublePose, look.tint, GlassSurface.LACQUER))
        }
    }

    /** What stands inside the ball around [middle]. */
    private fun addScene(
        frame: GlassFrame,
        middle: GlassPose,
        landing: Double,
        moment: GlassMoment
    ) {
        val scene = middle.placing(GlassPose(yaw = -9 + 7 * moment.sway(7.0)))
        val floorPose = scene.placing(GlassPose(Vec3(0f, FLOOR_BORDER, 0f)))
        frame.add(GlassBody(floor, floorPose, GlassTint.SNOW, GlassSurface.SNOW))
        for (pose in FIRS) frame.items += fir.bodies(scene.placing(pose))
        val roll = 5 * settle(landing, period = 0.62, damping = 4.0) - 5
        val foot = scene.placing(
            GlassPose(COIN_PLACE - Vec3(0f, COIN_RADIUS, 0f), pitch = -7f, roll = roll)
        )
        val pose = foot.placing(GlassPose(Vec3(0f, COIN_RADIUS, 0f), scale = COIN_RADIUS))
        frame.add(GlassBody(coin, pose, rim, GlassSurface.ENAMEL, picture = picture))
        frame.add(GlassBody(snow, pose, GlassTint.SNOW, GlassSurface.SNOW))
    }

    /** The snow inside, [elapsed] seconds after the landing has thrown it up. It whirls ever slower as it sinks. */
    private fun addFlakes(frame: GlassFrame, middle: GlassPose, elapsed: Double) {
        if (elapsed <= 0) return
        val time = elapsed.toFloat()
        val whirl = 1 - exp(-1.1f * time)
        val lights = ArrayList<GlassLight>(FLAKE_COUNT)
        for (index in 0 until FLAKE_COUNT) {
            val seed = FLAKE_SEEDS[index]
            val other = OTHER_FLAKE_SEEDS[index]
            val way = 0.75f * seed.x + time / mix(8f, 20f, other.x)
            val rounds = way.toInt()
            val share = way - rounds
            // Half of it stays down once it has come there
            if (rounds != 0 && index % 2 != 0) continue
            // The snow is lower near the glass
            val height = (1 - exp(-mix(2f, 7f, other.y) * time)) * (1 - share)
            val foot = mix(FLOOR, FLOOR_BORDER, 0.8f * seed.y)
            val y = mix(foot, 0.94f * FLAKE_REACH, height)
            val room = sqrt(square(FLAKE_REACH) - square(y))
            val nearest = sqrt(max(0f, square(COIN_REACH) - square(y - COIN_PLACE.y)))
            val angle = 2 * PI_F * seed.z + (1.6f + 1.6f * other.y) * whirl + 0.10f * time +
                0.12f * sin(1.3f * time + 9 * other.z)
            val x = mix(nearest, room, 0.1f + 0.9f * seed.y) * sin(angle)
            val z = room * mix(0.4f, 1f, other.y) * cos(angle)
            // Fainter in front of the logo
            val apart = sqrt(square(x - COIN_PLACE.x) + square(y - COIN_PLACE.y)) / COIN_RADIUS
            val clearness = 1 - 0.55f * smoothstep(0f, 40f, z) * smoothstep(1f, 0.6f, apart)
            val birth = if (rounds == 0) 1f else smoothstep(0f, 0.08f, share)
            lights += GlassLight(
                GlassLight.Kind.DOT,
                middle.point(Vec3(x, y, z)),
                size = mix(2.4f, 7f, square(other.z)),
                opacity = smoothstep(0f, 0.08f, height) * birth * clearness
            )
        }
        frame.add(lights)
    }

    /** The snow that the globe throws up [elapsed] seconds after its landing. */
    private fun addSplash(frame: GlassFrame, elapsed: Double) {
        if (elapsed <= 0 || elapsed >= SPLASH_DURATION) return
        val share = (elapsed / SPLASH_DURATION).toFloat()
        val lights = List(SPLASH_COUNT) { index ->
            // Away from the foot of the globe on all sides but the far one
            val angle = mix(-1.9f, 1.9f, index.toFloat() / (SPLASH_COUNT - 1))
            val seed = SPLASH_SEEDS[index]
            val away = 124 + 72 * share * mix(0.4f, 1f, seed.x)
            val height = 12 + 4 * share * (1 - share) * mix(25f, 125f, seed.y)
            GlassLight(
                GlassLight.Kind.DOT,
                GROUND.point(Vec3(away * sin(angle), height, away * cos(angle))),
                size = mix(6f, 17f, seed.x) * (1 - share),
                opacity = 0.9f
            )
        }
        frame.add(lights)
    }
}

private fun square(value: Float) = value * value

/** What is after the point of [value]. */
private fun fract(value: Float) = value - floor(value)

/** The ball around its middle, open where it goes into the base. */
private fun makeBallWall(): GlassMesh {
    val start = asin(BALL_FOOT / BALL_RADIUS)
    val profile = List(BALL_STEPS + 1) { step ->
        val angle = mix(-start, PI_F / 2, step.toFloat() / BALL_STEPS)
        Vec2(cos(angle), sin(angle)) * BALL_RADIUS
    }
    return GlassMesh.revolution(profile, segments = 144)
}

/** How high something is [elapsed] seconds after it is thrown up for [duration]. It hops once more for half as long. */
private fun getHop(elapsed: Float, duration: Float) = 900 *
    maxOf(
        0f,
        elapsed * (duration - elapsed),
        (elapsed - duration) * (1.5f * duration - elapsed)
    )
