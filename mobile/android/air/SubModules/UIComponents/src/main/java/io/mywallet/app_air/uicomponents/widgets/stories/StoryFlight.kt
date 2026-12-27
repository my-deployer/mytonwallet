package io.mywallet.app_air.uicomponents.widgets.stories

import android.graphics.RectF
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

// The window's springs, as iOS opens and closes an app, and the source's as the window hands over
// to it, after a flick a softer one (damping ratio, response in s)
internal val STORY_OPEN_SPRING = StorySpring(0.86, 0.42)
internal val STORY_CLOSE_SPRING = StorySpring(0.9, 0.36)
internal val STORY_LANDING_SPRING = StorySpring(0.8, 0.3)
internal val STORY_FLICK_LANDING_SPRING = StorySpring(0.7, 0.3)

// After a swipe, the close's spring responds in 0.42 s when the finger lets go at rest, down to
// 0.26 s at 2000 dp/s or more; from 1000 dp/s on, the swipe is a flick, fully at 2000 dp/s
private const val CLOSE_DAMPING = 0.9
private const val SWIPE_RESPONSE_AT_REST = 0.42
private const val SWIPE_RESPONSE_FAST = 0.26
private const val FAST_SWIPE = 2000.0
private const val FLICK_START = 1000.0

// A flick carries the window on shrinking evenly over the last quarter of the way, in the source's
// shape: a card to 75 % of its size, one wider than half the screen, such as a banner, to 94 % and
// a pill to 88 %; after a slower swipe a card lands at 102 % at most
private const val CARD_FLICK_DEPTH = 0.25f
private const val WIDE_FLICK_DEPTH = 0.06f
private const val PILL_FLICK_DEPTH = 0.12f
private const val SWIPE_LANDING_SCALE = 1.02f

// A corner heading straight the way the window travels responds this much faster, and one
// heading away this much slower; around a pill only a little, so its sides stay straight
internal const val CORNER_LEAD = 0.56
private const val NARROW_CORNER_LEAD = 0.25

// The window takes the source's shape over this part of the way at the source's end, both ways
private const val SOURCE_SHAPE_FRACTION = 0.25

// The screen behind is back at rest over this part of the way at the source's end, so nothing
// dims or blurs what lies around the source as the window hands over to it
private const val BEHIND_GONE = 0.03

// Two fades run on clocks of their own: the story's content over its background, eased out, and
// the story and the source's picture into each other, eased in and out. Opening, the cross-fade
// runs from the first frame over 150 ms, the content showing throughout. Closing, both fit into
// the flight, as long as the flight foresees it, stepping on 1/120 s at a time, until the window
// hands over: the content fades from the first frame over half of it, 60 to 120 ms, and the
// cross-fade from halfway through that over 60 % of it, 80 to 150 ms, ending by 90 % of it where
// it can in 80 ms.
private const val FADE_DURATION = 0.15
private const val CONTENT_FADE_SHARE = 0.5
private const val CONTENT_FADE_SHORTEST = 0.06
private const val CONTENT_FADE_LONGEST = 0.12
private const val CROSSFADE_SHARE = 0.6
private const val CROSSFADE_SHORTEST = 0.08
private const val CROSSFADE_END_SHARE = 0.9
private const val FORESIGHT_STEP = 1.0 / 120

// The card's picture lands at 104 % at most, or less where the screen is narrower
private const val PICTURE_LANDING_SCALE = 1.04f

// A source wider than this many times its height, the pill, is the window itself at the source's
// end of the way. Over the quarter of the way at the pill's end the window has the pill's
// proportions, up to a tenth taller further out, so it starts softly, and its corners stand in
// line, so it never tapers; it then grows on a curve to the open window's height, as iOS does.
private const val NARROW_SOURCE_SHAPE = 3f
private const val PILL_SHAPE_KEPT = 0.25
private const val PILL_HEIGHT_EXTRA = 0.1

// The open window is in place once every corner stands within 0.5 dp of its place and moves
// slower than 20 dp/s; the closing one hands over to the source within 3 dp, 1 dp for a pill, and
// below 150 dp/s
private const val OPEN_PLACE_DISTANCE = 0.5f
private const val OPEN_PLACE_SPEED = 20.0
private const val CLOSE_PLACE_DISTANCE = 3f
private const val NARROW_PLACE_DISTANCE = 1f
private const val CLOSE_PLACE_SPEED = 150.0

// A corner's speed comes from where it stands this many seconds earlier
private const val SPEED_INTERVAL = 0.001

// A frame moves a motion on by this much at most, however late it comes
private const val MAX_FRAME_STEP = 1.0 / 30

/** The close's spring after a swipe let go at [speed], in dp a second toward the source or down. */
internal fun makeSwipeCloseSpring(speed: Double) = StorySpring(
    CLOSE_DAMPING,
    SWIPE_RESPONSE_AT_REST +
        (SWIPE_RESPONSE_FAST - SWIPE_RESPONSE_AT_REST) * share(speed, 0.0, FAST_SWIPE)
)

/** How much of a flick a swipe let go at [speed] is, from 0 to 1, in dp a second. */
internal fun measureFlick(speed: Double) = share(speed, FLICK_START, FAST_SWIPE)

/**
 * Where the window rests at one end of its way, in pixels, and how far the screen behind has
 * receded there, from 0 to 1.
 */
internal class StoryWindow(
    val left: Float,
    val top: Float,
    val width: Float,
    val height: Float,
    val radius: Float,
    val behind: Float
) {
    val centerX: Float get() = left + width / 2
    val centerY: Float get() = top + height / 2
}

/**
 * One open or close of the stories, as iOS opens and closes an app, in plain numbers. The window
 * moves between the source's frame and the open one and flows rather than scales: each of its
 * corners runs its own spring, the ones in the direction of travel faster, so in flight it is a
 * tapered quad that settles into a rectangle.
 *
 * The window's shape follows how far along its way it is, the same both ways, so a close is the
 * open played backwards. It has the open one's proportions but over the last quarter of the way at
 * the source's end; out of a pill, far wider than tall, it starts as the pill and its width and
 * height grow apart. In it, the source's picture, as the source looks at rest, and the story
 * cross-fade into each other on a clock of their own: over 150 ms from the open's first frame,
 * and on a close within the flight, as long as the flight foresees it, just after the story's
 * content over its own background has started to fade out on a clock of its own, so the window
 * gets there as the source. A close hands over to the source only once both fades end, the window
 * waiting on the source if it gets there sooner, and a turn back fades each back from where it
 * stands at the same pace. A card's picture fills the window, and one wider than half the screen,
 * such as a banner, is as wide as the window, so its content never grows far past its size; a
 * pill's stands in it as at rest, smaller only in a window smaller than the pill, on the pill's
 * color.
 *
 * After a swipe, the window's centre flies on a spring of its own, from where the finger left it at
 * the finger's speed, so a sideways flick bends its path and one away from the source swings it out
 * before it comes back, while the window shrinks on its corners' springs around it. It stays on
 * the screen [screenWidth] by [screenHeight] pixels, slowing as it nears an edge.
 */
internal class StoryFlight(
    private val source: StoryWindow,
    private val open: StoryWindow,
    screenWidth: Float,
    screenHeight: Float,
    /** Pixels per dp. */
    private val density: Float,
    openness: Double,
    /**
     * Each corner's offset from its place on [open], x then y, as a drag left it, which fades as
     * the corner nears the source.
     */
    private val deviations: FloatArray = FloatArray(8)
) {
    /** How far along its way each corner is, from 0 at the source to 1 open. */
    val progress = DoubleArray(4) { openness }

    /** Where the window's corners stand, x then y, clockwise from the top left. */
    val corners = FloatArray(8)

    /** The rectangle the window is drawn as, mapped onto [corners]. */
    var width = 0f
        private set
    var height = 0f
        private set
    var radius = 0f
        private set

    /** How far the screen behind has receded, from 0 to 1. */
    var behind = 0f
        private set

    /**
     * Over the story in the window, the source's picture in the middle, [innerPictureScale] times
     * its size on both axes, as much as it shows: a card's as little as fills the window, and a
     * pill's at its own size, or as much as fits in a window smaller than it, on the pill's color.
     */
    var innerPictureAlpha = 0f
        private set
    var innerPictureScale = 1f
        private set

    /** How much of the story's content over its own background shows, from 0 to 1. */
    var contentAlpha = 1f
        private set

    /** How far a flick has shrunk the closing window evenly, from 1 for not at all. */
    var flickScale = 1f
        private set

    /**
     * Whether the source is a pill, far wider than tall and round at its ends, which the window
     * itself turns into; a banner as wide is not.
     */
    val isNarrow = source.width > source.height * NARROW_SOURCE_SHAPE &&
        source.radius * 2 >= source.height - 1

    /**
     * Whether the source, not a pill, is wider than half the screen, as a banner is: its picture is
     * as wide as the window, and a flick carries the window on past it only a little.
     */
    val isWide = !isNarrow && source.width > screenWidth / 2

    /**
     * The largest scale a card takes over at from the close button: its picture shows at 104 %,
     * never wider than the screen. A pill lands at its own size.
     */
    val landingScale = if (isNarrow) {
        1f
    } else {
        min(PICTURE_LANDING_SCALE, max(1f, screenWidth / max(1f, source.width)))
    }

    /**
     * The source's scale as the window hands over to it, its change a second, which a flick sets
     * going, and the spring the source settles on from there.
     */
    var handOverScale = 1f
        private set
    var handOverScaleVelocity = 0f
        private set
    val handOverSpring: StorySpring
        get() = if (flick > 0) STORY_FLICK_LANDING_SPRING else STORY_LANDING_SPRING

    /**
     * Seconds into a close until the window stands where it hands over to the source, as the
     * flight foresaw it as the close set off, which the fades are timed from.
     */
    var landingTime = 0.0
        private set

    /** How far along its way the window is as a whole. */
    val openness: Double get() = progress.average()

    /**
     * Seconds until the current flight's slowest corner, or its centre, rests and the fades end,
     * a close's at the latest as long after.
     */
    val duration: Double
        get() {
            val rest = max(legs.maxOfOrNull { it.restsAt } ?: 0.0, centerRestsAt)
            val content = (contentFade.start ?: rest) + contentFade.length
            val picture = (pictureFade.start ?: rest) + pictureFade.length
            return maxOf(rest, content, picture)
        }

    private class Leg(
        val from: Double,
        val to: Double,
        val spring: StorySpring,
        /** Of the leg's way per second. */
        val velocity: Double
    ) {
        val restsAt = spring.duration(velocity) / 1000.0
        var time = 0.0

        fun locate(time: Double): Double {
            val way = if (time >= restsAt) 1.0 else spring.position(time, velocity)
            return from + (to - from) * way
        }
    }

    private var legs = emptyList<Leg>()
    private var clock = 0.0

    // The centre's own spring after a swipe: its destination, how far off it the centre started
    // and how fast, in pixels and pixels a second, and when it rests
    private var centerSpring: StorySpring? = null
    private var centerTargetX = 0f
    private var centerTargetY = 0f
    private var centerStartX = 0.0
    private var centerStartY = 0.0
    private var centerSpeedX = 0.0
    private var centerSpeedY = 0.0
    private var centerRestsAt = 0.0

    // Where the window may go: the screen, and the source and the open window where they reach
    // past it
    private val boundsLeft = minOf(0f, source.left, open.left)
    private val boundsTop = minOf(0f, source.top, open.top)
    private val boundsRight = maxOf(screenWidth, source.left + source.width, open.left + open.width)
    private val boundsBottom =
        maxOf(screenHeight, source.top + source.height, open.top + open.height)

    /** Whether the window flies back into the source. */
    var isClosing = false
        private set
    private var isSwipe = false
    private var flick = 0f

    // The story's content, from 0 shown to 1 gone, and the cross-fade, from 0 showing the story to
    // 1 showing the source's picture
    private val contentFade = StoryFade(0.0)
    private val pictureFade = StoryFade(if (openness <= 0) 1.0 else 0.0)

    // The window as [measureWindow] last found it
    private var measuredWidth = 0f
    private var measuredHeight = 0f
    private var measuredCenterX = 0f
    private var measuredCenterY = 0f
    private val point = FloatArray(2)
    private val center = FloatArray(2)
    private val goals = FloatArray(8)
    private val earlierProgress = DoubleArray(4)
    private val earlierCorners = FloatArray(8)

    init {
        place()
    }

    /**
     * Springs the window to [target], 0 at the source or 1 open, each corner from where it is and
     * at the speed it has unless given [velocities], in ways per second. The corners in the
     * direction of travel respond faster and the ones behind slower. After a swipe, [flick] says
     * how much of a flick it was, from 0 to 1, and the window's centre flies on the same spring on
     * its own, from where it is at [centerVelocity], x then y in pixels a second; once it does, it
     * goes on so at the speed it has.
     */
    fun fly(
        target: Double,
        spring: StorySpring,
        velocities: DoubleArray? = null,
        flick: Double? = null,
        centerVelocity: FloatArray? = null
    ) {
        val speeds = velocities ?: DoubleArray(4) { index ->
            val leg = legs.getOrNull(index) ?: return@DoubleArray 0.0
            (leg.to - leg.from) * leg.spring.velocity(leg.time, leg.velocity)
        }
        val destination = if (target >= 0.5) open else source
        if (centerVelocity != null || centerSpring != null) {
            locateCenter(openness, clock, center)
            val speedX = centerVelocity?.get(0)?.toDouble() ?: measureCenterSpeed(0)
            val speedY = centerVelocity?.get(1)?.toDouble() ?: measureCenterSpeed(1)
            centerSpring = spring
            centerTargetX = destination.centerX
            centerTargetY = destination.centerY
            centerStartX = (center[0] - destination.centerX).toDouble()
            centerSpeedX = speedX
            // A wide window goes up and down only along its way, whose edges close in on the source:
            // a centre on a spring of its own would reach the source's while the window is still
            // tall, and stretch the window past the source
            centerStartY = if (isWide) 0.0 else (center[1] - destination.centerY).toDouble()
            centerSpeedY = if (isWide) 0.0 else speedY
            // Within a fraction of a dp
            centerRestsAt = max(
                spring.duration(centerStartX / density, centerSpeedX / density),
                spring.duration(centerStartY / density, centerSpeedY / density)
            ) / 1000.0
        }
        isClosing = target < openness
        // A fade under way turns back at once at its pace; an open sets both off at once, the
        // content back from where a close left it, and a close times them once it knows when it
        // lands
        val end = if (isClosing) 1.0 else 0.0
        contentFade.turn(end, clock)
        val isPictureTurning = pictureFade.turn(end, clock)
        if (!isClosing) {
            contentFade.start = 0.0
            pictureFade.start = 0.0
            if (!isPictureTurning) pictureFade.duration = FADE_DURATION
        }
        clock = 0.0
        val dx = destination.centerX - (corners[0] + corners[2] + corners[4] + corners[6]) / 4
        val dy = destination.centerY - (corners[1] + corners[3] + corners[5] + corners[7]) / 4
        val length = hypot(dx, dy)
        val directionX = if (length > 1) (dx / length).toDouble() else 0.0
        val directionY = if (length > 1) (dy / length).toDouble() else 0.0
        isSwipe = flick != null
        this.flick = (flick ?: 0.0).coerceIn(0.0, 1.0).toFloat()
        val cornerLead = if (isNarrow) NARROW_CORNER_LEAD else CORNER_LEAD
        legs = List(4) { index ->
            val lead = cornerDirection(index, directionX, directionY)
            val span = target - progress[index]
            Leg(
                progress[index],
                target,
                spring.responding(1 - cornerLead * lead),
                if (abs(span) > 0.0001) speeds[index] / span else 0.0
            )
        }
        locateCorners(DoubleArray(4) { target }, Double.POSITIVE_INFINITY, goals)
        handOverScale = landingScale
        handOverScaleVelocity = 0f
        if (isClosing) timeClosingFades(foreseeLanding())
        place()
    }

    /**
     * Moves the flight to [time] seconds in, and tells whether the window is in place, which it
     * is once the cross-fade has ended too. Opening, it is once every corner stands within 0.5 dp
     * of the screen and moves slower than 20 dp/s, and it then settles exactly there. Closing, it
     * is once the source's picture shows fully, no larger than the source lands, and every corner
     * stands within 3 dp of where the source takes over, 1 dp for a pill, and moves slower than
     * 150 dp/s: the source takes it the rest of the way, rather than the picture waiting on the
     * springs' tails. A window that rests sooner waits there.
     */
    fun update(time: Double): Boolean {
        if (legs.isEmpty()) return true
        clock = time
        legs.forEach { it.time = time }
        locateWays(time, progress)
        locateWays(time - SPEED_INTERVAL, earlierProgress)
        place()
        val isFaded = contentFade.isDone(time) && pictureFade.isDone(time)
        val hasLanded = hasLanded(time)
        locateCorners(earlierProgress, time - SPEED_INTERVAL, earlierCorners)
        val isInPlace = isFaded && isSettled(corners, earlierCorners) &&
            (!isClosing || isLandingShown(innerPictureScale))
        val isDone = isInPlace || (hasLanded && isFaded)
        if (isClosing && isDone) handOver()
        // The open window settles exactly on the screen; the closing one hands over where it is,
        // or rests on the source
        if ((isInPlace && !isClosing) || hasLanded) {
            legs.forEachIndexed { index, leg -> progress[index] = leg.to }
            place()
        }
        return isDone
    }

    // The source takes over as large as its picture in the window stands, and as fast as it
    // shrinks
    private fun handOver() {
        measureWindow(earlierProgress.average())
        val earlierScale = measurePictureScale(max(1f, measuredWidth), max(1f, measuredHeight))
        handOverScale = innerPictureScale
        handOverScaleVelocity = (handOverScale - earlierScale) / SPEED_INTERVAL.toFloat()
    }

    // Puts how far along its way each corner is [time] seconds in into [out]
    private fun locateWays(time: Double, out: DoubleArray) {
        legs.forEachIndexed { index, leg -> out[index] = leg.locate(time) }
    }

    private fun hasLanded(time: Double) = legs.all { time >= it.restsAt } && time >= centerRestsAt

    // Whether every corner in [corners], [earlier] where it stood a moment before, stands near
    // enough to its place and moves slowly enough there
    private fun isSettled(corners: FloatArray, earlier: FloatArray): Boolean {
        val distance = density * when {
            !isClosing -> OPEN_PLACE_DISTANCE
            isNarrow -> NARROW_PLACE_DISTANCE
            else -> CLOSE_PLACE_DISTANCE
        }
        val speedLimit = density * if (isClosing) CLOSE_PLACE_SPEED else OPEN_PLACE_SPEED
        return (0 until 4).all { index ->
            val x = 2 * index
            val y = x + 1
            val speed = hypot(corners[x] - earlier[x], corners[y] - earlier[y]) / SPEED_INTERVAL
            abs(corners[x] - goals[x]) < distance && abs(corners[y] - goals[y]) < distance &&
                speed < speedLimit
        }
    }

    // Whether a card's picture the window ends on, at [scale], stands no larger than it lands
    private fun isLandingShown(scale: Float): Boolean {
        val cap = if (isSwipe) min(landingScale, SWIPE_LANDING_SCALE) else landingScale
        return isNarrow || scale <= cap
    }

    // Steps the close on 1/120 s at a time, drawing nothing, until the window stands where it
    // hands over to the source, and tells when that is
    private fun foreseeLanding(): Double {
        val ways = DoubleArray(4)
        val earlierWays = DoubleArray(4)
        val foreseen = FloatArray(8)
        val earlier = FloatArray(8)
        var time = 0.0
        while (!hasLanded(time)) {
            locateWays(time, ways)
            locateWays(time - SPEED_INTERVAL, earlierWays)
            locateCorners(ways, time, foreseen)
            locateCorners(earlierWays, time - SPEED_INTERVAL, earlier)
            measureWindow(ways.average())
            val scale = measurePictureScale(max(1f, measuredWidth), max(1f, measuredHeight))
            if (isSettled(foreseen, earlier) && isLandingShown(scale)) break
            time += FORESIGHT_STEP
        }
        return time
    }

    // Fits the closing fades into the flight, [landing] seconds until the window hands over: the
    // content's from the first frame, and the cross-fade from halfway through it, or at once and
    // at its pace where it is under way
    private fun timeClosingFades(landing: Double) {
        landingTime = landing
        val contentLength =
            (CONTENT_FADE_SHARE * landing).coerceIn(CONTENT_FADE_SHORTEST, CONTENT_FADE_LONGEST)
        val crossfadeStart = contentLength / 2
        val crossfadeEnd = CROSSFADE_END_SHARE * landing
        var crossfadeLength =
            (CROSSFADE_SHARE * landing).coerceIn(CROSSFADE_SHORTEST, FADE_DURATION)
        if (crossfadeStart + crossfadeLength > crossfadeEnd) {
            crossfadeLength = max(CROSSFADE_SHORTEST, crossfadeEnd - crossfadeStart)
        }
        contentFade.start = 0.0
        contentFade.duration = contentLength
        if (pictureFade.start == null) {
            pictureFade.start = crossfadeStart
            pictureFade.duration = crossfadeLength
        }
    }

    // The scale the source's picture stands at in a [width] by [height] window: a pill's at its own
    // size, so its label never grows, smaller only to fit a window smaller than it, a wide card's
    // as wide as the window, and another card's filling it
    private fun measurePictureScale(width: Float, height: Float): Float {
        val acrossScale = width / source.width
        val downScale = height / source.height
        return when {
            isNarrow -> minOf(1f, acrossScale, downScale)
            isWide -> acrossScale
            else -> max(acrossScale, downScale)
        }
    }

    private fun place() {
        locateCorners(progress, clock, corners)
        val openness = openness
        measureWindow(openness)
        width = max(1f, measuredWidth)
        height = max(1f, measuredHeight)
        behind = lerp(source.behind, open.behind, share(openness, BEHIND_GONE, 1.0))
        val way = openness.toFloat().coerceIn(0f, 1f)
        radius = if (isNarrow) {
            // A capsule while less than twice the open window's radius tall, and that radius after
            minOf(height / 2, width / 2, max(open.radius, lerp(source.radius, open.radius, way)))
        } else {
            lerp(source.radius, open.radius, way).coerceIn(0f, min(width, height) / 2)
        }
        contentAlpha = 1 - easeOut(contentFade.measure(clock))
        innerPictureAlpha = smoothStep(pictureFade.measure(clock))
        innerPictureScale = measurePictureScale(width, height)
        flickScale = measureFlickScale(openness)
    }

    /** Puts where the source stands into [out], as small as a flick has shrunk the window. */
    fun measureSourceFrame(out: RectF) {
        val width = source.width * flickScale
        val height = source.height * flickScale
        out.set(
            source.centerX - width / 2,
            source.centerY - height / 2,
            source.centerX + width / 2,
            source.centerY + height / 2
        )
    }

    /** Puts where the window rests open, or where a drag left it, into [out]. */
    fun measureOpenFrame(out: RectF) {
        out.set(open.left, open.top, open.left + open.width, open.top + open.height)
    }

    // How far a flick has shrunk the closing window evenly, [openness] along the way: over the
    // last quarter, where the window has or takes the source's shape
    private fun measureFlickScale(openness: Double): Float {
        if (!isClosing || flick <= 0f) return 1f
        val depth = when {
            isNarrow -> PILL_FLICK_DEPTH
            isWide -> WIDE_FLICK_DEPTH
            else -> CARD_FLICK_DEPTH
        }
        return 1 - depth * flick * (1 - smoothStep(openness / SOURCE_SHAPE_FRACTION))
    }

    // Puts where the corners stand, each [ways] along its way, [time] s into the flight, into
    // [out]. Each stands where its own way puts it on the window, around the window's centre.
    private fun locateCorners(ways: DoubleArray, time: Double, out: FloatArray) {
        val openness = ways.average()
        locateCenter(openness, time, point)
        measureWindow(openness)
        val wayX = measuredCenterX
        val wayY = measuredCenterY
        // A pill's window brings its corners in line as it nears the quarter of the way at the
        // pill's end, and keeps them so there, so it has the pill's proportions and never tapers
        val lead = if (isNarrow) {
            smoothStep((openness - PILL_SHAPE_KEPT) / PILL_SHAPE_KEPT).toDouble()
        } else {
            1.0
        }
        for (index in 0 until 4) {
            measureWindow(openness + (ways[index] - openness) * lead)
            val deviation = ways[index].toFloat()
            out[2 * index] = point[0] + measuredCenterX - wayX +
                cornerSignX(index) * measuredWidth / 2 + deviations[2 * index] * deviation
            out[2 * index + 1] = point[1] + measuredCenterY - wayY +
                cornerSignY(index) * measuredHeight / 2 + deviations[2 * index + 1] * deviation
        }
        if (centerSpring != null) keepOnScreen(out)
    }

    // Puts where the window's centre stands [openness] along its way, [time] s into the flight,
    // into [out]: on the straight way between the windows, or after a swipe where its own spring
    // takes it, slowing as the window nears the screen's edge
    private fun locateCenter(openness: Double, time: Double, out: FloatArray) {
        measureWindow(openness)
        out[0] = measuredCenterX
        out[1] = measuredCenterY
        val spring = centerSpring ?: return
        val isAtRest = time >= centerRestsAt
        val offsetX = if (isAtRest) 0.0 else spring.offset(time, centerStartX, centerSpeedX)
        val offsetY = if (isAtRest) 0.0 else spring.offset(time, centerStartY, centerSpeedY)
        val x = centerTargetX + offsetX.toFloat()
        val y = centerTargetY + offsetY.toFloat()
        val halfWidth = measuredWidth / 2
        val halfHeight = measuredHeight / 2
        out[0] += bandOffset(
            x - measuredCenterX,
            measuredCenterX - halfWidth - boundsLeft,
            boundsRight - measuredCenterX - halfWidth
        )
        if (isWide) return
        out[1] += bandOffset(
            y - measuredCenterY,
            measuredCenterY - halfHeight - boundsTop,
            boundsBottom - measuredCenterY - halfHeight
        )
    }

    // How fast the centre's own spring moves it now on [axis], 0 for x, in pixels a second
    private fun measureCenterSpeed(axis: Int): Double {
        val spring = centerSpring ?: return 0.0
        if (clock >= centerRestsAt) return 0.0
        val start = if (axis == 0) centerStartX else centerStartY
        val speed = if (axis == 0) centerSpeedX else centerSpeedY
        val now = spring.offset(clock, start, speed)
        val earlier = spring.offset(clock - SPEED_INTERVAL, start, speed)
        return (now - earlier) / SPEED_INTERVAL
    }

    // Holds the corners in [out] on the screen's edge where one would lead or lag past it
    private fun keepOnScreen(out: FloatArray) {
        for (index in 0 until 4) {
            out[2 * index] = out[2 * index].coerceIn(boundsLeft, boundsRight)
            out[2 * index + 1] = out[2 * index + 1].coerceIn(boundsTop, boundsBottom)
        }
    }

    // Measures the window [openness] along its way. It grows from the source's size to the open
    // one's. Out of a card it has the open one's proportions but over the quarter of the way at
    // the source's end; out of a pill see [measurePillHeight], never smaller than the pill. A wide
    // source's window has its top and its bottom go straight from the source's to the open one's,
    // so it grows only as fast as the parts inside it go their ways, and its edges only ever close
    // in on the source or open out from it, wherever the source stands.
    private fun measureWindow(openness: Double) {
        val way = openness.toFloat()
        measuredCenterX = lerp(source.centerX, open.centerX, way)
        measuredWidth = max(1f, lerp(source.width, open.width, if (isNarrow) max(0f, way) else way))
        val flickScale = measureFlickScale(openness)
        var height = if (isNarrow) {
            measurePillHeight(openness)
        } else {
            lerp(
                heightInShape(source, measuredWidth),
                heightInShape(open, measuredWidth),
                smoothStep(openness / SOURCE_SHAPE_FRACTION)
            )
        }
        if (isWide) {
            val top = lerp(source.top, open.top, way)
            val bottom = lerp(
                source.top + source.height,
                open.top + open.height,
                way.coerceIn(0f, 1f)
            )
            height = bottom - top
            measuredCenterY = top + height / 2
        } else {
            measuredCenterY = lerp(source.centerY, open.centerY, way)
        }
        measuredHeight = height * flickScale
        measuredWidth *= flickScale
    }

    // A pill's window's height [openness] along its way: over the quarter of the way at the pill's
    // end it keeps the pill's proportions, up to a tenth taller further out, so it starts softly;
    // then it runs on to the open window's height on a curve that sets off at that pace and meets
    // the way's own pace at the end
    private fun measurePillHeight(openness: Double): Float {
        val shape = (source.height / max(1f, source.width)).toDouble()
        val start = source.height.toDouble()
        val end = open.height.toDouble()
        val widthGrowth = (open.width - source.width).toDouble()
        if (openness <= PILL_SHAPE_KEPT) {
            val width = source.width + widthGrowth * max(0.0, openness)
            val extra = 1 + PILL_HEIGHT_EXTRA * smoothStep(openness / PILL_SHAPE_KEPT)
            return (width * shape * extra).toFloat()
        }
        if (openness >= 1) return (end + (end - start) * (openness - 1)).toFloat()
        // The cubic Hermite curve from the end of the soft start, at its pace, to the open window
        val joint = (source.width + widthGrowth * PILL_SHAPE_KEPT) * shape * (1 + PILL_HEIGHT_EXTRA)
        val pace = widthGrowth * shape * (1 + PILL_HEIGHT_EXTRA)
        val length = 1 - PILL_SHAPE_KEPT
        val s = (openness - PILL_SHAPE_KEPT) / length
        val startWeight = 2 * s * s * s - 3 * s * s + 1
        val startPaceWeight = s * s * s - 2 * s * s + s
        val endWeight = -2 * s * s * s + 3 * s * s
        val endPaceWeight = s * s * s - s * s
        return (
            startWeight * joint + startPaceWeight * length * pace + endWeight * end +
                endPaceWeight * length * (end - start)
            ).toFloat()
    }

    private companion object {
        // The height [window]'s shape has at [width], exactly its own at its own width
        fun heightInShape(window: StoryWindow, width: Float) =
            width * window.height / max(1f, window.width)

        fun cornerSignX(corner: Int) = if (corner == 1 || corner == 2) 1f else -1f

        fun cornerSignY(corner: Int) = if (corner >= 2) 1f else -1f

        fun easeOut(x: Double): Float {
            val rest = 1 - x.coerceIn(0.0, 1.0).toFloat()
            return 1 - rest * rest
        }

        fun smoothStep(x: Double): Float {
            val clamped = x.coerceIn(0.0, 1.0).toFloat()
            return clamped * clamped * (3 - 2 * clamped)
        }
    }
}

/**
 * The time a motion has run, moved on by each frame of the display: by nothing on the first frame,
 * and by a thirtieth of a second at most on a late one, so a slow frame, such as the first one of a
 * heavy page, slows the motion down rather than skipping part of it.
 */
internal class StoryFrameClock {
    private var previousFrameNanos: Long? = null
    private var elapsed = 0.0

    /** Moves the motion on to the frame drawn at [frameTimeNanos], and returns the seconds run. */
    fun step(frameTimeNanos: Long): Double {
        previousFrameNanos?.let {
            elapsed += ((frameTimeNanos - it) / 1e9).coerceIn(0.0, MAX_FRAME_STEP)
        }
        previousFrameNanos = frameTimeNanos
        return elapsed
    }
}

/**
 * A fade between 0 and 1 on a clock of its own, evenly over [duration] from one end to the other:
 * from where it set off, toward the end it heads for, from when it set off, once it has.
 */
private class StoryFade(private var from: Double) {
    private var target = from
    var start: Double? = null
    var duration = FADE_DURATION

    /** Seconds it takes from where it set off to its end. */
    val length: Double get() = abs(target - from) * duration

    /** Where it stands [time] seconds in. */
    fun measure(time: Double): Double {
        val start = start ?: return from
        val step = ((time - start) / duration).coerceAtLeast(0.0)
        return if (target > from) min(target, from + step) else max(target, from - step)
    }

    fun isDone(time: Double) = measure(time) == target

    /**
     * Heads for [end] from where it stands [time] seconds into the motion before, which starts the
     * clock over, and tells whether it was under way, which sets it off again at once at the same
     * pace; otherwise it waits to be set off.
     */
    fun turn(end: Double, time: Double): Boolean {
        from = measure(time)
        target = end
        val isUnderWay = from > 0 && from < 1
        start = if (isUnderWay) 0.0 else null
        return isUnderWay
    }
}

/** How far [corner], 0 top left and on clockwise, points along (x, y) from the window's centre. */
internal fun cornerDirection(corner: Int, x: Double, y: Double): Double {
    val cornerX = if (corner == 1 || corner == 2) 1.0 else -1.0
    val cornerY = if (corner >= 2) 1.0 else -1.0
    return (cornerX * x + cornerY * y) / sqrt(2.0)
}

// How far [value] is from [start] to [end], from 0 to 1
private fun share(value: Double, start: Double, end: Double) =
    ((value - start) / (end - start)).coerceIn(0.0, 1.0).toFloat()

// Exact at both ends, so a window that settles stands exactly on its place
private fun lerp(from: Float, to: Float, progress: Float) = from * (1 - progress) + to * progress
