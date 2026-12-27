package io.mywallet.uihome.yearRecap.artwork

import android.graphics.Bitmap
import io.mywallet.uihome.yearRecap.glass.COIN_FACE
import io.mywallet.uihome.yearRecap.glass.GlassArtwork
import io.mywallet.uihome.yearRecap.glass.GlassBoard
import io.mywallet.uihome.yearRecap.glass.GlassBody
import io.mywallet.uihome.yearRecap.glass.GlassCounter
import io.mywallet.uihome.yearRecap.glass.GlassFade
import io.mywallet.uihome.yearRecap.glass.GlassFigures
import io.mywallet.uihome.yearRecap.glass.GlassFrame
import io.mywallet.uihome.yearRecap.glass.GlassLight
import io.mywallet.uihome.yearRecap.glass.GlassMesh
import io.mywallet.uihome.yearRecap.glass.GlassMoment
import io.mywallet.uihome.yearRecap.glass.GlassPicture
import io.mywallet.uihome.yearRecap.glass.GlassPose
import io.mywallet.uihome.yearRecap.glass.GlassSnowbank
import io.mywallet.uihome.yearRecap.glass.GlassSnowbank.Swell
import io.mywallet.uihome.yearRecap.glass.GlassSnowcap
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
import io.mywallet.uihome.yearRecap.glass.arrow
import io.mywallet.uihome.yearRecap.glass.coin
import io.mywallet.uihome.yearRecap.glass.heap
import io.mywallet.uihome.yearRecap.glass.mix
import io.mywallet.uihome.yearRecap.glass.smoothstep
import io.mywallet.uihome.yearRecap.glass.star
import kotlin.math.acos
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext

/** How far the tokens turn around as they change places, in degrees. */
private const val TOKEN_TURN = 180f

/** The snow on the tokens, in another shape on each. */
private val HEAPS = listOf(
    GlassSnowbank(
        depth = -3f,
        swells = listOf(
            Swell(Vec2(-4f, 0f), Vec2(54f, 21f), 10f),
            Swell(Vec2(-16f, 1f), Vec2(40f, 22f), 17f),
            Swell(Vec2(44f, 0f), Vec2(34f, 19f), 13f),
            Swell(Vec2(-54f, 0f), Vec2(26f, 17.5f), 10f)
        )
    ),
    GlassSnowbank(
        depth = -3f,
        swells = listOf(
            Swell(Vec2(2f, 0f), Vec2(54f, 21f), 10f),
            Swell(Vec2(22f, 1f), Vec2(42f, 22f), 16.5f),
            Swell(Vec2(-45f, 0f), Vec2(34f, 19f), 12.5f),
            Swell(Vec2(57f, 0f), Vec2(25f, 17.5f), 10.5f)
        )
    ),
    GlassSnowbank(
        depth = -3f,
        swells = listOf(
            Swell(Vec2(0f, 0f), Vec2(54f, 21f), 10f),
            Swell(Vec2(3f, 1f), Vec2(38f, 22f), 17f),
            Swell(Vec2(-50f, 0f), Vec2(31f, 18f), 11.5f),
            Swell(Vec2(49f, 0f), Vec2(31f, 19f), 13.5f)
        )
    )
)

/** How thick the snow on the star is, in its radii. */
private const val STAR_SNOW = 0.11f

/** The size of a token's initials and the room for them, in shares of its radius. */
private const val INITIALS_SIZE = 0.93f
private const val INITIALS_ROOM = 1.26f

/** How deep the initials stand out of a token, in the text's points. */
private const val INITIALS_DEPTH = 5f
private val LAVENDER =
    GlassTint(Vec3(0.80f, 0.82f, 1f), Vec3(0.45f, 0.42f, 0.98f), Vec3(0.53f, 0.53f, 1f))

/** From the front of a token to its back. */
private val TURN_AROUND = GlassPose(yaw = 180f)

/** The ring has this many places even without tokens. */
private const val LEAST_PLACE_COUNT = 2

/**
 * The ring of tokens and of the arrows between them, turned a little so that its right side is nearer. Angles on it run
 * counter-clockwise from its right.
 */
private val RING_PLACE = Vec3(0f, 42f, 0f)
private const val RING_YAW = -16f
private const val RING_PITCH = 8f

/** What the ring turns on as a finger turns it. */
private val GROUND = GlassPose(RING_PLACE, pitch = RING_PITCH)

/** The light behind the ring. */
private val GLOW_PLACE = RING_PLACE - Vec3(0f, 0f, 90f)
private val GLOW_COLOR = Vec3(0.45f, 0.78f, 1f)

/** Where the first of two and of three tokens is when the ring looks best, in radians. */
private val REST_ANGLES = floatArrayOf(2.25f, 1.45f)

/** In radians a second. */
private const val DRIFT_SPEED = 0.05f
private const val ENTRANCE_START = 0.12
private const val ENTRANCE_DURATION = 1.9

/** In radians. */
private const val ENTRANCE_TURN = 5f
private const val EXCHANGE_START = 2.9
private const val EXCHANGE_DURATION = 1.5

/** The share of its size that the ring loses as it turns the fastest, so that the tokens stay on the screen. */
private const val ENTRANCE_SQUEEZE = 0.2f
private const val EXCHANGE_SQUEEZE = 0.08f

private val CYAN = GlassTint(Vec3(0.80f, 0.95f, 1f), Vec3(0.52f, 0.82f, 1f), Vec3(0.40f, 0.72f, 1f))

/** How far from the middle of the ring the arrows are. */
private const val ARROW_DISTANCE = 150f
private const val ARROW_WIDTH = 9f
private val ARROW_HEAD = Vec2(29f, 24f)
private const val ARROW_THICKNESS = 5f

/** How transparent an arrow gets toward its tail, and the share of its way that takes. */
private const val TAIL_OPACITY = 0.45f
private const val TAIL_SHARE = 0.55f

/** From a token's rim to where the arrow away from it starts, and to the tip of the arrow coming to it. */
private const val TAIL_ROOM = 13f
private const val HEAD_ROOM = 13f

/**
 * The tokens swapped most often changing places along the arrows between them, over the number of swaps.
 *
 * [title] is over the number, [format] makes the text of [count] and of the numbers it counts up through, and [tokens]
 * are three at most.
 */
internal class YearRecapSwapsArtwork(
    typesetter: GlassTypesetter,
    title: String,
    count: Int,
    private val tokens: List<Token>,
    format: (Int) -> String
) : GlassArtwork {
    class Token(
        /** Stand for the token until its logo has loaded. */
        val initials: String,
        val loadLogo: suspend () -> Bitmap?
    )

    private class TokenSize(val radius: Float, val distance: Float)

    private class Logo(val picture: GlassPicture, val rim: GlassTint)

    private val placeCount = max(LEAST_PLACE_COUNT, tokens.size)
    private val size = TOKEN_SIZES[placeCount - LEAST_PLACE_COUNT]

    /** Snow of a different shape for each token. */
    private val heaps = List(placeCount) { GlassMesh.heap(HEAPS[it]) }
    private val coin: GlassMesh = GlassMesh.coin()

    /** Takes the place of a missing token. */
    private val star: GlassMesh = GlassMesh.star()
    private val starSnow = GlassSnowcap.makeStarSnow(STAR_SNOW)
    private val arrow: GlassMesh
    private val arrowFade: GlassFade

    private val number =
        GlassCounter(typesetter, title, count.toDouble(), isAmount = false) {
            format(it.roundToInt())
        }
    private val initials = tokens.map { token ->
        val letters = INITIALS_SIZE * size.radius
        val width = typesetter.setNumber(token.initials, letters, isRaised = true).width
        typesetter.setNumber(
            token.initials,
            letters * min(1f, INITIALS_ROOM * size.radius / width),
            isRaised = true
        )
    }
    private val initialsPose = GlassPose(Vec3(0f, 0f, COIN_FACE + 0.02f), scale = 1 / size.radius)

    /** In the order of the tokens. [load] replaces the list while the drawing thread reads it. */
    @Volatile
    private var logos: List<Logo?> = tokens.map { null }

    init {
        val halfWay = PI_F / placeCount
        val tail = halfWay - getRimAngle(size.distance, size.radius + TAIL_ROOM)
        val tip = getRimAngle(size.distance, size.radius + HEAD_ROOM) - halfWay
        val solid = mix(tail, tip, TAIL_SHARE)
        arrow = GlassMesh.arrow(
            radius = ARROW_DISTANCE,
            start = tail,
            end = tip,
            width = ARROW_WIDTH,
            head = ARROW_HEAD,
            thickness = ARROW_THICKNESS
        )
        arrowFade = GlassFade(
            start = getRingPoint(tail, ARROW_DISTANCE).xy,
            end = getRingPoint(solid, ARROW_DISTANCE).xy,
            opacity = TAIL_OPACITY
        )
    }

    override val taps: List<GlassTap> get() = number.taps

    override suspend fun load() = coroutineScope {
        // The page and its picture share the artwork, and it loads for each of them
        val loads = tokens.mapIndexed { index, token ->
            if (logos[index] == null) async { token.loadLogo() } else null
        }
        loads.forEachIndexed { index, load ->
            val bitmap = load?.await() ?: return@forEachIndexed
            val rim = withContext(Dispatchers.Default) { GlassTint.ofEdge(bitmap) } ?: LAVENDER
            if (logos[index] != null) return@forEachIndexed
            val logo = Logo(GlassPicture(bitmap), rim)
            logos = logos.mapIndexed { place, shown -> if (place == index) logo else shown }
        }
    }

    override fun makeFrame(moment: GlassMoment, board: GlassBoard): GlassFrame {
        val frame = GlassFrame()
        frame.addBackdrop(moment, board.screen)
        frame.addTurnable(GROUND, moment) { addRing(it, moment) }
        // Under the number, so that no flake covers it
        frame.addSnowfall(moment, board.screen)
        number.addTo(frame, moment, board)
        return frame
    }

    /** Tokens and arrows taking turns. They whirl in, and later every token moves on to the next one's place. */
    private fun addRing(frame: GlassFrame, moment: GlassMoment) {
        val growth = moment.spring(ENTRANCE_START)
        val whirl = 1 - moment.progress(ENTRANCE_START, ENTRANCE_DURATION)
        val exchange =
            smoothstep(0f, 1f, ((moment.time - EXCHANGE_START) / EXCHANGE_DURATION).toFloat())
        val squeeze = ENTRANCE_SQUEEZE * sqrt(whirl) + EXCHANGE_SQUEEZE * sin(PI_F * exchange)
        val ring = GlassPose(
            RING_PLACE + Vec3(0f, 4 * moment.sway(5.0), 0f),
            yaw = RING_YAW + 5 * moment.sway(6.5),
            pitch = RING_PITCH,
            scale = growth * (1 - squeeze)
        )

        val step = 2 * PI_F / placeCount
        val lead = REST_ANGLES[placeCount - LEAST_PLACE_COUNT] - DRIFT_SPEED * moment.drift +
            ENTRANCE_TURN * whirl + step * (1 - exchange)
        frame.add(
            GlassLight(
                GlassLight.Kind.GLOW,
                GLOW_PLACE,
                size = 420 * growth,
                color = GLOW_COLOR,
                opacity = 0.22f
            )
        )
        for (index in 0 until placeCount) addArrow(frame, lead - step * (index + 0.5f), ring)
        for (index in 0 until placeCount) {
            val place = ring.point(getRingPoint(lead - step * index, size.distance))
            addToken(frame, index, place, size.radius * ring.scale, TOKEN_TURN * exchange, moment)
        }
    }

    /** An arrow with the middle of its way at [angle]. */
    private fun addArrow(frame: GlassFrame, angle: Float, ring: GlassPose) {
        frame.add(
            GlassBody(
                arrow,
                ring.placing(GlassPose(roll = angle * 180 / PI_F)),
                CYAN,
                GlassSurface.LACQUER,
                fade = arrowFade
            )
        )
    }

    private fun addToken(
        frame: GlassFrame,
        index: Int,
        place: Vec3,
        scale: Float,
        turn: Float,
        moment: GlassMoment
    ) {
        val sway = moment.sway(4.4, phase = index / 3.0)
        val pose =
            GlassPose(
                place,
                yaw = 6 * sway - 12 + turn,
                pitch = 10f,
                roll = 5 * sway,
                scale = scale
            )
        if (index >= tokens.size) {
            frame.add(GlassBody(star, pose, GlassTint.BRASS, GlassSurface.BRASS))
            frame.add(GlassBody(starSnow, pose, GlassTint.SNOW, GlassSurface.SNOW))
            return
        }
        val logo = logos[index]
        frame.add(
            GlassBody(
                coin,
                pose,
                logo?.rim ?: LAVENDER,
                GlassSurface.ENAMEL,
                picture = logo?.picture
            )
        )
        frame.add(GlassBody(heaps[index], pose, GlassTint.SNOW, GlassSurface.SNOW))
        if (logo != null) return
        addInitials(frame, index, pose)
        addInitials(frame, index, pose.placing(TURN_AROUND))
    }

    private fun addInitials(frame: GlassFrame, index: Int, face: GlassPose) {
        frame.add(GlassFigures(initials[index], face.placing(initialsPose), depth = INITIALS_DEPTH))
    }

    private companion object {
        /** The tokens' radius, and how far from the middle of the ring they are, for two and for three of them. */
        private val TOKEN_SIZES = listOf(TokenSize(88f, 112f), TokenSize(63f, 124f))
    }
}

/**
 * The angle between a token [distance] away from the middle of the ring and a point of the arrows' circle that is
 * [side] away from the token's middle.
 */
private fun getRimAngle(distance: Float, side: Float) = acos(
    (ARROW_DISTANCE * ARROW_DISTANCE + distance * distance - side * side) /
        (2 * ARROW_DISTANCE * distance)
)

/** A point of the ring in its own space. */
private fun getRingPoint(angle: Float, distance: Float) =
    Vec3(cos(angle), sin(angle), 0f) * distance
