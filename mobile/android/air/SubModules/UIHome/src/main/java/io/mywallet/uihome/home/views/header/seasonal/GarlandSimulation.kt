package io.mywallet.uihome.home.views.header.seasonal

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.random.Random

/**
 * Physics and lights of the New Year garland over the card, in units of a card 378 wide with `y` pointing down.
 * A port of Classic's `src/components/mintCard/helpers/GarlandSimulation.ts`. Bulbs pulled until they
 * snap away wear the garland out: it sparks, then its wire breaks and it goes dark, and then the wire tears again and
 * drops the pieces nothing holds, as `damage` keeps.
 */
class GarlandSimulation {
    enum class Feedback { TOGGLE, MODE, SNAP, CLINK, BREAK, TEAR }

    private class SettledRope(
        val x: FloatArray,
        val y: FloatArray,
        val prevX: FloatArray,
        val prevY: FloatArray
    )

    private val damage = GarlandDamage.shared

    enum class Mode { STEADY, WAVE, CHASE, TWINKLE, BREATHE, ALTERNATE, FLASH, RAINBOW, WARM }

    companion object {
        const val CARD_WIDTH = 378f
        const val BULB_COUNT = 13

        // Bulbs and the box are drawn at this share of their sprites' size
        const val BULB_SCALE = 0.84f

        // Sprite order: yellow, red, lime, cyan, purple, warm white
        const val PALETTE_SIZE = 6
        val LIGHT_COLORS = arrayOf(
            floatArrayOf(1f, 0.62f, 0.1f),
            floatArrayOf(1f, 0.06f, 0.08f),
            floatArrayOf(0.45f, 1f, 0.05f),
            floatArrayOf(0.05f, 0.72f, 1f),
            floatArrayOf(0.66f, 0.2f, 1f),
            floatArrayOf(1f, 0.8f, 0.45f)
        )
        const val BOX_X = 16f
        const val BOX_Y = 11f
        const val BOX_ANGLE_DEGREES = 4f

        private const val BULB_RADIUS = 7.2f * BULB_SCALE
        private const val SOCKET_LENGTH = 5.5f * BULB_SCALE
        private const val GLASS_LENGTH = 20f * BULB_SCALE
        private const val BODY_LENGTH = SOCKET_LENGTH + GLASS_LENGTH * 0.5f

        // Even bulbs take red, green and purple and odd ones orange and blue, as on a two-channel
        // string, so in the alternate mode each color lights in one phase only
        private val BULB_COLORS = intArrayOf(1, 0, 2, 3, 4, 0, 1, 3, 2, 0, 4, 3, 1)
        private val RAINBOW_COLORS = intArrayOf(1, 0, 2, 3, 4)
        private const val WARM_COLOR = 5

        // Equal steps across the card, from near its left edge to near its right one
        private val SOCKET_X = FloatArray(BULB_COUNT) { 26f + it * 326f / 12 }

        // The box, four hooks halfway between bulbs 1|2, 4|5, 7|8 and 10|11, and the end short of the corner's rounding
        private val ROPE_ANCHORS = arrayOf(
            floatArrayOf(22f, 9f),
            floatArrayOf(66.75f, 1.5f),
            floatArrayOf(148.25f, 1.5f),
            floatArrayOf(229.75f, 1.5f),
            floatArrayOf(311.25f, 1.5f),
            floatArrayOf(368f, 7f)
        )
        private const val ROPE_SEGMENT = 4.6f
        private const val ROPE_SAG = 3f
        private const val SOFT_ANCHOR_WEIGHT = 0.3f
        private const val SOFT_ANCHOR_PULL = 0.3f
        private const val BULB_WEIGHT = 0.45f

        private const val GRAVITY = 1500f
        private const val GRAVITY_TILT_BIAS = 0.3f
        private const val GRAVITY_RATE = 10f
        private const val INERTIA_SCALE = 60f
        private const val INERTIA_DECAY = 6f
        private const val INERTIA_RATE = 20f
        private const val SHAKE_ACCELERATION = 14f

        // The bulbs lag behind a card tilt and swing, then come to rest while the tilt holds
        private const val TILT_FREQUENCY = 32f
        private const val TILT_SWING = 2f
        private const val SHIMMER_DEPTH = 0.03f
        private const val SHIMMER_MIN_PERIOD = 1.7f
        private const val SHIMMER_PERIOD_RANGE = 1.2f
        private const val STEP = 1f / 120
        private const val MAX_STEPS_PER_FRAME = 5
        private const val MAX_FRAME_TIME = 0.05f
        private const val ITERATIONS = 12
        private const val ROPE_DAMPING = 0.993f
        private const val BULB_DAMPING = 0.9955f
        private const val MAX_SPEED = 5f
        private const val MAX_GRAB_SPEED = 20f
        private const val SETTLE_STEPS = 300
        private const val SETTLE_DAMPING = 0.95f

        // Below these the garland counts as at rest
        private const val REST_STEP = 0.002f
        private const val REST_SPRING_OFFSET = 1e-3f
        private const val REST_SPRING_VELOCITY = 1e-2f
        private const val REST_FLEX = 1e-4f
        private const val REST_GRAVITY = 5e-3f
        private const val REST_INERTIA = 30f
        private const val REST_FLASH = 0.01f
        private const val REST_LIGHT_CHANGE = 1e-4f

        // A wire torn the same way always settles the same way, so each way settles once
        private val settledRopes = HashMap<String, SettledRope>()

        private const val TOUCH_RADIUS = 13f
        private const val FINGER_REACH = 6f
        private const val FINGER_MAX_STEP = 6f
        private const val FINGER_DRAG = 0.55f
        private const val MAX_PUSHED_SPEED = 2.6f
        private const val CONTACT_DISTANCE = 7f
        private const val CONTACT_RELEASE_DISTANCE = 11f
        private const val SWIPE_THRESHOLD = 6f
        private const val SWIPE_LEAVE_THRESHOLD = 3f
        private const val BULB_HIT_DISTANCE = BULB_RADIUS + 11
        private const val WIRE_HIT_DISTANCE = 12f
        private const val BOX_HIT_RADIUS_X = 30f
        private const val BOX_HIT_RADIUS_Y = 24f

        // The strip along the bulbs, from over the wire to under the glass, where a swipe that
        // lights or puts out the bulbs may begin, and which no swipe of the card takes over
        private const val STRIP_MARGIN_X = 12f
        private const val STRIP_MARGIN_TOP = 8f
        private const val STRIP_MARGIN_BOTTOM = 10f
        private const val GRAB_START_DISTANCE = 5f
        private const val GRAB_SNAP_DISTANCE = 110f
        private const val GRAB_PULL = 0.45f
        private const val MOVE_DISTANCE = 7f
        private const val TAP_TIME = 0.32f
        private const val TAP_KICK = 0.7f
        private const val START_KICK = 1.2f

        // A held bulb rises towards the viewer on a critically damped spring with a 0.25 s response, up for at least
        // 0.22 s
        private const val LIFT_FREQUENCY = 2 * PI.toFloat() / 0.25f
        private const val LIFT_MIN_TIME = 0.22f

        // A finger resting on a bulb lifts it this soon, so the loupe shows at once
        private const val LIFT_HOLD_TIME = 0.12f

        // A moving lifted bulb stretches along its motion and narrows across it
        private const val FLEX_MAX = 0.08f
        private const val FLEX_PER_SPEED = 0.0002f
        private const val FLEX_FREQUENCY = 2 * PI.toFloat() / 0.444f
        private const val FLEX_DAMPING_RATIO = 0.56f

        private const val SWEEP_DELAY = 0.7f
        private const val SWEEP_INTERVAL = 0.055f
        private const val POWER_FLASH = 0.9f
        private const val FLASH_DECAY = 7f
        private const val FLASH_INTERVAL = 0.09f
        private const val FLASH_CHANCE = 0.32f
        private const val LIGHT_RISE_RATE = 26f
        private const val LIGHT_FALL_RATE = 8f
        private const val COLOR_RATE = 5f
        private const val LOOSE_CONTACT_SPEED = 430f
        private const val CLINK_SPEED = 90f
        private const val CLINK_INTERVAL = 0.09f
        private const val SNAP_FLICKER = 0.25f
        private const val MODE_FLICKER = 0.07f
        private const val LED_FLASH_DECAY = 5f

        private val MODE_LED_COLORS = arrayOf(
            floatArrayOf(1f, 0.79f, 0.24f),
            floatArrayOf(0f, 0.7f, 0.91f),
            floatArrayOf(1f, 0.16f, 0.24f),
            floatArrayOf(0.56f, 0.83f, 0.23f),
            floatArrayOf(0.6f, 0.3f, 1f),
            floatArrayOf(0.2f, 0.9f, 0.75f),
            floatArrayOf(1f, 0.42f, 0.66f),
            floatArrayOf(1f, 1f, 1f),
            floatArrayOf(1f, 0.68f, 0.35f)
        )
        private val HUE_OFFSETS = floatArrayOf(5f, 3f, 1f)

        // Sparks of a worn garland, from the wire at a socket, in card units and seconds
        private const val SPARK_INTERVAL_MIN = 0.6f
        private const val SPARK_INTERVAL_RANGE = 1.6f
        private const val SPARK_COUNT_MIN = 6
        private const val SPARK_COUNT_RANGE = 9
        private const val SPARK_SPEED_MIN = 60f
        private const val SPARK_SPEED_RANGE = 100f
        private const val SPARK_LIFE_MIN = 0.25f
        private const val SPARK_LIFE_RANGE = 0.35f
        private const val SPARK_GRAVITY = 400f
        private const val SPARK_UPWARD_SHARE = 2f / 3
        private const val SPARK_FLASH_RADIUS = 16f
        private const val SPARK_FLASH_ALPHA = 1f
        private const val SPARK_FLASH_DURATION = 0.12f
        private const val SPARK_FLICKER_TIME = 0.15f
        private const val SPARK_FLICKER_INTERVAL = 0.03f
        private const val SPARK_FLICKER_MIN = 0.3f

        // The break: three waves of sparks and a white flash where the wire parted, sparks dripping from both ends,
        // and every bulb flickering wildly before all go dark
        private const val BREAK_BURST_DURATION = 0.8f
        private val BREAK_WAVE_TIMES = floatArrayOf(0f, 0.25f, 0.5f)
        private const val BREAK_WAVE_COUNT_MIN = 24
        private const val BREAK_WAVE_COUNT_RANGE = 7
        private const val BREAK_SPEED_MIN = 100f
        private const val BREAK_SPEED_RANGE = 160f
        private const val BREAK_LIFE_MIN = 0.3f
        private const val BREAK_LIFE_RANGE = 0.5f
        private const val BREAK_FLASH_RADIUS = 40f
        private const val BREAK_FLASH_ALPHA = 1f
        private const val BREAK_FLASH_DURATION = 0.25f
        private const val BREAK_DRIP_START = 0.5f
        private const val BREAK_DRIP_TIME = 0.4f
        private const val BREAK_DRIP_INTERVAL = 0.04f
        private const val BREAK_DRIP_SPEED_MIN = 20f
        private const val BREAK_DRIP_SPEED_RANGE = 40f
        private const val BREAK_DRIP_LIFE_MIN = 0.3f
        private const val BREAK_DRIP_LIFE_RANGE = 0.2f
        private const val BREAK_FLICKER_INTERVAL = 0.025f
        private const val BREAK_FLICKER_MAX = 1.3f

        // A piece of the torn wire that nothing holds falls off and fades away in this time
        private const val FALL_FADE_TIME = 0.4f

        // A bulb whose middle is above this has swung up from where it hangs
        private const val HANGING_Y = 14f

        // Room for three full waves of the break with its drips and a shower still in flight
        const val MAX_SPARKS = 192
        const val MAX_FLASHES = 12

        private fun randomArray(from: Float, range: Float) = FloatArray(BULB_COUNT) {
            from +
                Random.nextFloat() * range
        }
    }

    val ropeCount: Int

    // Rope nodes come first, then one node per bulb center
    val x: FloatArray
    val y: FloatArray
    val attach: IntArray

    // How much of each node is still there: 1 while it hangs, down to 0 as its piece falls off the torn wire, and 0
    // once it is gone and neither moves nor takes touches
    val presence: FloatArray
    val intensity = FloatArray(BULB_COUNT)
    val colorWeights = FloatArray(BULB_COUNT * PALETTE_SIZE)

    // A slight unsteadiness of each lit filament, as a factor of its brightness
    val shimmer = FloatArray(BULB_COUNT) { 1f }

    // How far each bulb is lifted towards the viewer, from 0 to 1
    val lift = FloatArray(BULB_COUNT)

    // The stretch of each lifted bulb along its motion, as the amount times cos 2θ and sin 2θ of the motion's angle θ
    val flexX = FloatArray(BULB_COUNT)
    val flexY = FloatArray(BULB_COUNT)
    val ledColor = FloatArray(3)

    // Sparks in flight, the first `sparkCount` of them, and the flashes where they were born
    val sparkX = FloatArray(MAX_SPARKS)
    val sparkY = FloatArray(MAX_SPARKS)
    val sparkVelocityX = FloatArray(MAX_SPARKS)
    val sparkVelocityY = FloatArray(MAX_SPARKS)
    val sparkAge = FloatArray(MAX_SPARKS)
    val sparkLife = FloatArray(MAX_SPARKS)
    var sparkCount = 0
        private set
    val flashX = FloatArray(MAX_FLASHES)
    val flashY = FloatArray(MAX_FLASHES)
    val flashRadius = FloatArray(MAX_FLASHES)
    val flashAlpha = FloatArray(MAX_FLASHES)
    val flashAge = FloatArray(MAX_FLASHES)
    val flashDuration = FloatArray(MAX_FLASHES)
    var flashCount = 0
        private set
    var mode = Mode.WAVE
        private set
    var boxPress = 0f
        private set
    var ledLevel = 0f
        private set
    var onFeedback: ((Feedback) -> Unit)? = null

    private val prevX: FloatArray
    private val prevY: FloatArray
    private val weight: FloatArray
    private val restX: FloatArray
    private val restY: FloatArray
    private val restLength: FloatArray
    private val torn: BooleanArray
    private val isFalling: BooleanArray

    // The box, the hooks and the wire's end, which hold the wire up
    private val isAnchor: BooleanArray

    private val softAnchors = mutableListOf<Int>()
    private val power = BooleanArray(BULB_COUNT)
    private val flash = FloatArray(BULB_COUNT)
    private val flicker = FloatArray(BULB_COUNT)
    private val flashOn = BooleanArray(BULB_COUNT)
    private val lastClink = FloatArray(BULB_COUNT)
    private val contact = IntArray(BULB_COUNT)
    private val contactX = FloatArray(BULB_COUNT)
    private val twinkleRate = randomArray(1.4f, 2.4f)
    private val twinklePhase = randomArray(0f, (PI * 2).toFloat())
    private val twinkleRate2 = randomArray(2.2f, 3f)
    private val twinklePhase2 = randomArray(0f, (PI * 2).toFloat())
    private val liftVelocity = FloatArray(BULB_COUNT)
    private val liftSince = FloatArray(BULB_COUNT) { -1f }
    private val flexVelocityX = FloatArray(BULB_COUNT)
    private val flexVelocityY = FloatArray(BULB_COUNT)

    // The brightness of each bulb before sparks make it flicker into `intensity`
    private val level = FloatArray(BULB_COUNT)
    private val sparkFlicker = FloatArray(BULB_COUNT)
    private val flickerFactor = FloatArray(BULB_COUNT) { 1f }

    private var time = 0f
    private var accumulator = 0f
    private var flashTimer = 0f
    private var ledFlash = 0f
    private var gravityX = 0f
    private var gravityY = 1f
    private var targetGravityX = 0f
    private var targetGravityY = 1f
    private var inertiaX = 0f
    private var inertiaY = 0f
    private var targetInertiaX = 0f
    private var targetInertiaY = 0f
    private var tiltX = 0f
    private var tiltY = 0f
    private var smoothTiltX = 0f
    private var smoothTiltY = 0f
    private var smoothTiltVelocityX = 0f
    private var smoothTiltVelocityY = 0f
    private var fingerX = 0f
    private var fingerY = 0f
    private var fingerTargetX = 0f
    private var fingerTargetY = 0f
    private var isFingerOn = false
    private var isFingerPressed = false
    private var grab = -1
    private var grabOffsetX = 0f
    private var grabOffsetY = 0f
    private var downBulb = -1
    private var downTime = 0f
    private var downX = 0f
    private var downY = 0f
    private var isDown = false
    private var isDownOnBox = false
    private var isDownMoved = false
    private var isGrabPending = false
    private var sweepTime = -1f
    private var sweepIndex = BULB_COUNT
    private var isSweepOn = false
    private var sparkTimer = SPARK_INTERVAL_MIN
    private var flickerTimer = 0f

    // Time since this garland's wire broke, while it still sparks, or -1
    private var burstTime = -1f
    private var burstWave = 0
    private var burstLink = -1

    // How many of the shared tears this garland has taken up
    private var appliedBreaks = 0

    // Time of the next drip of sparks from the torn ends, since the wire broke
    private var dripTime = 0f

    // The largest change of a bulb's level and of its color in the last frame
    private var levelChange = 0f
    private var colorChange = 0f

    init {
        val xs = mutableListOf<Float>()
        val ys = mutableListOf<Float>()
        val lengths = mutableListOf<Float>()
        val pinned = mutableListOf<Boolean>()
        for (s in 0 until ROPE_ANCHORS.size - 1) {
            val x0 = ROPE_ANCHORS[s][0]
            val y0 = ROPE_ANCHORS[s][1]
            val x1 = ROPE_ANCHORS[s + 1][0]
            val y1 = ROPE_ANCHORS[s + 1][1]
            val span = hypot(x1 - x0, y1 - y0)
            val length = span + 8 * ROPE_SAG * ROPE_SAG / (3 * span)
            val count = ceil(length / ROPE_SEGMENT).toInt()
            for (k in (if (s == 0) 0 else 1)..count) {
                val t = k.toFloat() / count
                xs.add(x0 + (x1 - x0) * t)
                ys.add(y0 + (y1 - y0) * t + 4 * ROPE_SAG * t * (1 - t))
                pinned.add(k == 0 || k == count)
                if (k > 0) lengths.add(length / count)
            }
        }

        ropeCount = xs.size
        val count = ropeCount + BULB_COUNT
        x = FloatArray(count)
        y = FloatArray(count)
        prevX = FloatArray(count)
        prevY = FloatArray(count)
        weight = FloatArray(count)
        presence = FloatArray(count) { 1f }
        isFalling = BooleanArray(count)
        isAnchor = BooleanArray(ropeCount) { pinned[it] }
        torn = BooleanArray(ropeCount - 1)
        restX = xs.toFloatArray()
        restY = ys.toFloatArray()
        restLength = lengths.toFloatArray()
        for (i in 0 until ropeCount) {
            val isSoft = pinned[i] && i > 0 && i < ropeCount - 1
            x[i] = xs[i]
            y[i] = ys[i]
            weight[i] = if (pinned[i]) (if (isSoft) SOFT_ANCHOR_WEIGHT else 0f) else 1f
            if (isSoft) softAnchors.add(i)
        }
        attach = IntArray(BULB_COUNT) { b ->
            var best = 1
            var bestDistance = Float.MAX_VALUE
            for (i in 1 until ropeCount - 1) {
                val distance = abs(xs[i] - SOCKET_X[b])
                if (!pinned[i] && distance < bestDistance) {
                    bestDistance = distance
                    best = i
                }
            }
            best
        }
        for (b in 0 until BULB_COUNT) {
            val k = ropeCount + b
            x[k] = x[attach[b]]
            y[k] = y[attach[b]] + BODY_LENGTH
            weight[k] = BULB_WEIGHT
            colorWeights[b * PALETTE_SIZE + BULB_COLORS[b]] = 1f
        }
        applyBreaks(isAnimated = false)
        x.copyInto(prevX)
        y.copyInto(prevY)

        settle()
        for (b in 0 until BULB_COUNT) kick(b, START_KICK)
        updateLed()
    }

    // Hangs the wire as it comes to rest, with extra damping so it gets there sooner
    private fun settle() {
        val key = torn.joinToString("") { if (it) "1" else "0" }
        val settled = settledRopes.getOrPut(key) {
            repeat(SETTLE_STEPS) { step(0f, 0f, 0f, 0f, SETTLE_DAMPING) }
            SettledRope(x.copyOf(), y.copyOf(), prevX.copyOf(), prevY.copyOf())
        }
        settled.x.copyInto(x)
        settled.y.copyInto(y)
        settled.prevX.copyInto(prevX)
        settled.prevY.copyInto(prevY)
    }

    /** Whether the rope link between rope nodes `link` and `link + 1` is torn */
    fun isLinkBroken(link: Int) = torn[link]

    /** Whether the broken garland has gone dark for good, its bulbs and the box's LED out */
    val isDark: Boolean
        get() = damage.isBroken && (burstTime < 0f || burstTime >= BREAK_BURST_DURATION)

    private val isBursting: Boolean get() = burstTime >= 0f && burstTime < BREAK_BURST_DURATION

    /** Whether a bulb is held up or still on its way down */
    val isLifted: Boolean
        get() = liftSince.any { it >= 0f } || lift.any { it > 0.001f }

    /** Whether every bulb hangs down on the card, so that no more than the faint end of its light shows over the card */
    val isHangingDown: Boolean
        get() = sparkCount == 0 && flashCount == 0 &&
            (ropeCount until ropeCount + BULB_COUNT).all { presence[it] == 0f || y[it] > HANGING_Y }

    /** Whether nothing moves: no touch, sweep, sparks or falling pieces, and the wire, bulbs and springs at rest */
    val isAtRest: Boolean
        get() {
            if (isDown || isFingerOn || sweepIndex < BULB_COUNT || burstTime >= 0f) return false
            if (sparkCount > 0 || flashCount > 0 || ledFlash > REST_FLASH) return false
            if (!isSpringAtRest(smoothTiltX, smoothTiltVelocityX, tiltX)) return false
            if (!isSpringAtRest(smoothTiltY, smoothTiltVelocityY, tiltY)) return false
            if (abs(targetGravityX - gravityX) > REST_GRAVITY) return false
            if (abs(targetGravityY - gravityY) > REST_GRAVITY) return false
            if (hypot(inertiaX, inertiaY) > REST_INERTIA) return false
            if (hypot(targetInertiaX, targetInertiaY) > REST_INERTIA) return false
            for (i in x.indices) {
                if (isFalling[i] && presence[i] > 0f) return false
                if (weight[i] == 0f) continue
                val stepX = x[i] - prevX[i]
                val stepY = y[i] - prevY[i]
                if (stepX * stepX + stepY * stepY > REST_STEP * REST_STEP) return false
            }
            for (b in 0 until BULB_COUNT) {
                if (flicker[b] > 0f || flash[b] > REST_FLASH || sparkFlicker[b] > 0f) return false
                if (!isSpringAtRest(lift[b], liftVelocity[b], 0f)) return false
                if (abs(flexX[b]) > REST_FLEX || abs(flexY[b]) > REST_FLEX) return false
                if (abs(flexVelocityX[b]) > REST_FLEX) return false
                if (abs(flexVelocityY[b]) > REST_FLEX) return false
            }
            return true
        }

    private fun isSpringAtRest(value: Float, velocity: Float, target: Float) =
        abs(value - target) <= REST_SPRING_OFFSET && abs(velocity) <= REST_SPRING_VELOCITY

    /** Whether the lights stay as they are: all off, or the garland gone dark */
    val areLightsStatic: Boolean
        get() {
            if (mode == Mode.RAINBOW || colorChange > REST_LIGHT_CHANGE) return false
            if (isDark) return true
            return power.none { it } && !damage.isSparking && levelChange <= REST_LIGHT_CHANGE
        }

    /** Lights all bulbs in the steady mode, for a garland that stands still */
    fun lightUp() {
        if (damage.isBroken) {
            power.fill(false)
            level.fill(0f)
            intensity.fill(0f)
            updateLed()
            return
        }
        mode = Mode.STEADY
        power.fill(true)
        level.fill(1f)
        intensity.fill(1f)
        updateLed()
    }

    fun startSweep() {
        sweepTime = time + SWEEP_DELAY
        sweepIndex = 0
        isSweepOn = true
    }

    fun nextMode() {
        if (damage.isBroken) return
        mode = Mode.entries[(mode.ordinal + 1) % Mode.entries.size]
        ledFlash = 1f
        flicker.fill(MODE_FLICKER)
        if (power.none { it }) {
            sweepTime = time
            sweepIndex = 0
            isSweepOn = true
        }
        onFeedback?.invoke(Feedback.MODE)
    }

    /** Screen-space gravity: `x` to the right, `y` down, `z` towards the viewer, of any length */
    fun setGravity(x: Float, y: Float, z: Float) {
        val biasedY = y + GRAVITY_TILT_BIAS * sqrt(x * x + y * y + z * z)
        val length = sqrt(x * x + biasedY * biasedY + z * z)
        if (length == 0f) return
        targetGravityX = x / length
        targetGravityY = biasedY / length
    }

    /**
     * The direction of the card tilt in screen axes from -1 to 1: the side of the card that moves away from the viewer.
     * The card raises its layers towards it, and the garland draws its parts over the card the same way.
     */
    fun setCardTilt(x: Float, y: Float) {
        tiltX = x
        tiltY = y
    }

    /** Screen-space acceleration of the device in m/s², `y` down */
    fun setAcceleration(x: Float, y: Float) {
        targetInertiaX = -x * INERTIA_SCALE
        targetInertiaY = -y * INERTIA_SCALE
        if (hypot(x, y) <= SHAKE_ACCELERATION) return
        for (b in 0 until BULB_COUNT) {
            if (Random.nextFloat() < 0.15f) flicker[b] = 0.08f + Random.nextFloat() * 0.1f
        }
    }

    /** Whether a touch at the point lands on the garland and belongs to it rather than to the card under it */
    fun hitTest(x: Float, y: Float) =
        isOverBox(x, y) || findBulb(x, y) >= 0 || isOverWire(x, y) || isOverStrip(x, y)

    fun pointerDown(x: Float, y: Float): Boolean {
        if (isDown || !hitTest(x, y)) return false
        isDown = true
        isDownMoved = false
        downTime = time
        downX = x
        downY = y
        fingerX = x
        fingerY = y
        fingerTargetX = x
        fingerTargetY = y
        if (isOverBox(x, y)) {
            isDownOnBox = true
            isFingerOn = false
            boxPress = 1f
            return true
        }
        isDownOnBox = false
        isFingerOn = true
        isFingerPressed = true
        downBulb = findBulb(x, y)
        isGrabPending = downBulb >= 0
        return true
    }

    fun pointerMove(x: Float, y: Float) {
        if (!isDown) return
        fingerTargetX = x
        fingerTargetY = y
        if (isDownOnBox && !isOverBox(x, y)) {
            isDownMoved = true
            boxPress = 0f
        }
        if (isGrabPending && hypot(x - downX, y - downY) > GRAB_START_DISTANCE) {
            isGrabPending = false
            if (abs(x - downX) < 1.5f * abs(y - downY)) {
                val k = ropeCount + downBulb
                grab = downBulb
                grabOffsetX = this.x[k] - x
                grabOffsetY = this.y[k] - y
            }
        }
        if (hypot(x - downX, y - downY) > MOVE_DISTANCE) isDownMoved = true
    }

    fun pointerUp() {
        if (!isDown) return
        if (isDownOnBox) {
            boxPress = 0f
            if (!isDownMoved) nextMode()
        } else if (downBulb >= 0 && !isDownMoved && time - downTime < TAP_TIME) {
            setPower(downBulb, !power[downBulb])
            kick(downBulb, TAP_KICK)
        }
        pointerCancel()
    }

    fun pointerCancel() {
        isDown = false
        isDownOnBox = false
        isGrabPending = false
        isFingerOn = false
        isFingerPressed = false
        boxPress = 0f
        grab = -1
        contact.fill(0)
    }

    fun advance(frameTime: Float) {
        val dt = min(MAX_FRAME_TIME, frameTime)
        time += dt

        val gravityK = 1 - exp(-dt * GRAVITY_RATE)
        gravityX += (targetGravityX - gravityX) * gravityK
        gravityY += (targetGravityY - gravityY) * gravityK
        advanceTilt(dt)
        val decay = exp(-dt * INERTIA_DECAY)
        targetInertiaX *= decay
        targetInertiaY *= decay
        val inertiaK = 1 - exp(-dt * INERTIA_RATE)
        inertiaX += (targetInertiaX - inertiaX) * inertiaK
        inertiaY += (targetInertiaY - inertiaY) * inertiaK

        val x0 = fingerX
        val y0 = fingerY

        // Another garland may have torn the shared wire
        applyBreaks(isAnimated = true)
        accumulator += dt
        var steps = floor(accumulator / STEP).toInt()
        if (steps > MAX_STEPS_PER_FRAME) {
            steps = MAX_STEPS_PER_FRAME
            accumulator = 0f
        } else {
            accumulator -= steps * STEP
        }
        for (s in 0 until steps) {
            val from = s.toFloat() / steps
            val to = (s + 1).toFloat() / steps
            fingerX = x0 + (fingerTargetX - x0) * to
            fingerY = y0 + (fingerTargetY - y0) * to
            step(
                x0 + (fingerTargetX - x0) * from,
                y0 + (fingerTargetY - y0) * from,
                fingerX,
                fingerY
            )
        }

        updateSweep()
        updateFall(dt)
        updateSparks(dt)
        updateLights(dt)
        updateLift(dt)
        updateLed()
        ledFlash *= exp(-dt * LED_FLASH_DECAY)
    }

    private fun step(x0: Float, y0: Float, x1: Float, y1: Float, extraDamping: Float = 1f) {
        val swingX = (smoothTiltX - tiltX) * TILT_SWING * GRAVITY
        val swingY = (smoothTiltY - tiltY) * TILT_SWING * GRAVITY
        val ax = (gravityX * GRAVITY + inertiaX + swingX) * STEP * STEP
        val ay = (gravityY * GRAVITY + inertiaY + swingY) * STEP * STEP
        val maxSpeed = if (grab >= 0) MAX_GRAB_SPEED else MAX_SPEED

        for (i in x.indices) {
            if (weight[i] == 0f || presence[i] == 0f) continue
            val damping = (if (i < ropeCount) ROPE_DAMPING else BULB_DAMPING) * extraDamping
            var vx = (x[i] - prevX[i]) * damping
            var vy = (y[i] - prevY[i]) * damping
            val speed = hypot(vx, vy)
            if (speed > maxSpeed) {
                vx *= maxSpeed / speed
                vy *= maxSpeed / speed
            }
            prevX[i] = x[i]
            prevY[i] = y[i]
            x[i] += vx + ax
            y[i] += vy + ay
        }

        if (grab >= 0) {
            val k = ropeCount + grab
            x[k] += (x1 + grabOffsetX - x[k]) * GRAB_PULL
            y[k] += (y1 + grabOffsetY - y[k]) * GRAB_PULL
        }
        if (isFingerOn && isFingerPressed) pushFinger(x0, y0, x1, y1)

        // A torn link holds nothing, so the pieces hang from what still holds them
        for (iteration in 0 until ITERATIONS) {
            for (i in 0 until ropeCount - 1) {
                if (!torn[i]) constrain(i, i + 1, restLength[i], 1f, false)
            }
            if (iteration % 2 == 1) {
                for (i in 0 until ropeCount - 2) {
                    if (torn[i] || torn[i + 1]) continue
                    constrain(i, i + 2, (restLength[i] + restLength[i + 1]) * 0.975f, 0.15f, true)
                }
            }
            for (b in 0 until BULB_COUNT) {
                constrain(
                    attach[b],
                    ropeCount + b,
                    BODY_LENGTH,
                    1f,
                    false
                )
            }
            for (i in softAnchors) {
                x[i] += (restX[i] - x[i]) * SOFT_ANCHOR_PULL
                y[i] += (restY[i] - y[i]) * SOFT_ANCHOR_PULL
            }
        }

        collideBulbs()
        if (grab >= 0) {
            val k = ropeCount + grab
            if (hypot(x1 + grabOffsetX - x[k], y1 + grabOffsetY - y[k]) > GRAB_SNAP_DISTANCE) snap()
        }
    }

    private fun constrain(a: Int, b: Int, rest: Float, stiffness: Float, onlyShorter: Boolean) {
        val wa = weight[a]
        val wb = weight[b]
        val sum = wa + wb
        if (sum == 0f || presence[a] == 0f || presence[b] == 0f) return
        val dx = x[b] - x[a]
        val dy = y[b] - y[a]
        val distance = hypot(dx, dy).takeIf { it > 0f } ?: 1e-6f
        if (onlyShorter && distance >= rest) return
        val c = (distance - rest) / (distance * sum) * stiffness
        x[a] += dx * c * wa
        y[a] += dy * c * wa
        x[b] -= dx * c * wb
        y[b] -= dy * c * wb
    }

    // The finger drags what it passes towards its own velocity instead of pushing it away, so bulbs follow it softly
    private fun pushFinger(x0: Float, y0: Float, x1: Float, y1: Float) {
        val ex = x1 - x0
        val ey = y1 - y0
        val el = ex * ex + ey * ey
        val fvx = ex.coerceIn(-FINGER_MAX_STEP, FINGER_MAX_STEP) * FINGER_DRAG
        val fvy = ey.coerceIn(-FINGER_MAX_STEP, FINGER_MAX_STEP) * FINGER_DRAG

        for (i in x.indices) {
            if (weight[i] == 0f || isFalling[i]) continue
            val isBulb = i >= ropeCount
            val b = i - ropeCount
            if (isBulb && b == grab) continue

            val t = (
                if (el >
                    0f
                ) {
                    ((x[i] - x0) * ex + (y[i] - y0) * ey) / el
                } else {
                    0f
                }
                ).coerceIn(0f, 1f)
            var dx = x[i] - (x0 + ex * t)
            var dy = y[i] - (y0 + ey * t)
            val distance = hypot(dx, dy)
            val reach = TOUCH_RADIUS + if (isBulb) BULB_RADIUS * 0.9f else 1f
            val outerReach = reach + FINGER_REACH

            if (distance < outerReach) {
                val k = (if (isBulb) 0.09f else 0.035f) * (1 - distance / outerReach)
                var vx = x[i] - prevX[i]
                var vy = y[i] - prevY[i]
                vx += (fvx - vx) * k
                vy += (fvy - vy) * k
                if (distance < reach) {
                    if (distance < 1e-3f) {
                        dx = if (ey == 0f) 1f else -ey
                        dy = ex
                    }
                    val dl = hypot(dx, dy).takeIf { it > 0f } ?: 1f
                    val push = (reach - distance) * (if (isBulb) 0.025f else 0.01f)
                    vx += dx / dl * push
                    vy += dy / dl * push
                }
                val speed = hypot(vx, vy)
                if (speed > MAX_PUSHED_SPEED) {
                    vx *= MAX_PUSHED_SPEED / speed
                    vy *= MAX_PUSHED_SPEED / speed
                }
                prevX[i] = x[i] - vx
                prevY[i] = y[i] - vy
            }

            if (!isBulb) continue
            if (distance < reach + CONTACT_DISTANCE) {
                if (contact[b] == 0) {
                    contact[b] = 2
                    contactX[b] = x1
                }
                if (contact[b] == 2 && swipeBulb(b, x1, SWIPE_THRESHOLD)) contact[b] = 1
            } else if (distance > reach + CONTACT_RELEASE_DISTANCE) {
                if (contact[b] == 2) swipeBulb(b, x1, SWIPE_LEAVE_THRESHOLD)
                contact[b] = 0
            }
        }
    }

    // A pressed finger crossing a bulb to the right lights it, to the left puts it out
    private fun swipeBulb(b: Int, fingerX: Float, threshold: Float): Boolean {
        if (!isFingerPressed || grab >= 0) return true
        val dx = fingerX - contactX[b]
        if (abs(dx) <= threshold) return false
        setPower(b, dx > 0)
        return true
    }

    private fun collideBulbs() {
        val minDistance = BULB_RADIUS * 1.9f
        for (b in 0 until BULB_COUNT - 1) {
            val a = ropeCount + b
            val c = a + 1
            if (isFalling[a] || isFalling[c]) continue
            val dx = x[c] - x[a]
            val dy = y[c] - y[a]
            val distance = hypot(dx, dy)
            if (distance >= minDistance || distance < 1e-4f) continue

            val nx = dx / distance
            val ny = dy / distance
            val half = (minDistance - distance) * 0.5f
            val relativeX = (x[c] - prevX[c]) - (x[a] - prevX[a])
            val relativeY = (y[c] - prevY[c]) - (y[a] - prevY[a])
            val approach = -(relativeX * nx + relativeY * ny)
            x[a] -= nx * half
            y[a] -= ny * half
            x[c] += nx * half
            y[c] += ny * half
            if (approach / STEP > CLINK_SPEED && time - lastClink[b] > CLINK_INTERVAL) {
                lastClink[b] = time
                onFeedback?.invoke(Feedback.CLINK)
            }
        }
    }

    private fun updateSweep() {
        while (sweepIndex < BULB_COUNT && time >= sweepTime + sweepIndex * SWEEP_INTERVAL) {
            val k = sweepIndex
            setPower(if (isSweepOn) k else BULB_COUNT - 1 - k, isSweepOn, isQuiet = k % 2 == 1)
            sweepIndex++
        }
    }

    private fun updateLights(dt: Float) {
        levelChange = 0f
        colorChange = 0f
        if (isDark) {
            level.fill(0f)
            intensity.fill(0f)
            return
        }
        updateFlicker(dt)
        if (mode == Mode.FLASH) {
            flashTimer -= dt
            if (flashTimer <= 0f) {
                flashTimer = FLASH_INTERVAL
                for (b in 0 until BULB_COUNT) flashOn[b] = Random.nextFloat() < FLASH_CHANCE
            }
        }

        val colorK = 1 - exp(-dt * COLOR_RATE)
        for (b in 0 until BULB_COUNT) {
            val k = ropeCount + b
            val speed = hypot(x[k] - prevX[k], y[k] - prevY[k]) / STEP
            if (speed > LOOSE_CONTACT_SPEED && Random.nextFloat() < 0.05f) {
                flicker[b] = 0.06f + Random.nextFloat() * 0.1f
            }

            var loose = 1f
            if (flicker[b] > 0f) {
                flicker[b] -= dt
                loose = if (Random.nextBoolean()) 0.08f else 1f
            }
            flash[b] *= exp(-dt * FLASH_DECAY)
            val target = (if (power[b]) 1f else 0f) * (modeLevel(b) * loose + flash[b] * 0.8f)
            val rate = if (target > level[b]) LIGHT_RISE_RATE else LIGHT_FALL_RATE
            val change = (target - level[b]) * (1 - exp(-rate * dt))
            level[b] += change
            levelChange = max(levelChange, abs(change))
            intensity[b] = if (isFalling[k]) 0f else level[b] * flickerFactor[b]
            val shimmerPeriod = SHIMMER_MIN_PERIOD + SHIMMER_PERIOD_RANGE * ((b * 0.618f) % 1)
            val shimmerPhase = time * 2 * PI.toFloat() / shimmerPeriod + b * 2.399f
            shimmer[b] = 1 + SHIMMER_DEPTH * sin(shimmerPhase)

            updateColor(b, colorK)
        }
    }

    private fun modeLevel(b: Int, t: Float = time): Float = when (mode) {
        Mode.WAVE -> 0.08f + 0.92f * (0.5f + 0.5f * sin(t * 3.4f - b * 0.62f)).pow(1.6f)

        Mode.CHASE -> if (((floor(t * 6).toInt() - b) % 3 + 3) % 3 == 0) 1f else 0.04f

        Mode.TWINKLE -> {
            val p = 0.5f + 0.5f * sin(t * twinkleRate[b] + twinklePhase[b])
            val q = 0.5f + 0.5f * sin(t * twinkleRate2[b] + twinklePhase2[b])
            0.15f + 0.85f * (p * q).pow(0.8f)
        }

        Mode.BREATHE -> 0.06f + 0.94f * (0.5f - 0.5f * cos(t * 1.6f))

        Mode.ALTERNATE -> 0.04f + 0.96f * (0.5f - 0.5f * cos(t * 1.6f + (b % 2) * PI.toFloat()))

        Mode.FLASH -> if (flashOn[b]) 1f else 0.03f

        Mode.WARM -> 0.93f + 0.07f * sin(t * 7.3f + b * 2.1f) * sin(t * 4.1f + b)

        Mode.STEADY, Mode.RAINBOW -> 1f
    }

    // Each bulb blends the sprites of the palette: its own color, the warm white or a hue running along the rainbow
    private fun updateColor(b: Int, k: Float) {
        val offset = b * PALETTE_SIZE
        var first = BULB_COLORS[b]
        var second = first
        var mix = 0f
        if (mode == Mode.WARM) {
            first = WARM_COLOR
            second = WARM_COLOR
        } else if (mode == Mode.RAINBOW) {
            val position = ((time * 0.11f + b.toFloat() / BULB_COUNT) % 1f) * RAINBOW_COLORS.size
            val index = position.toInt()
            first = RAINBOW_COLORS[index]
            second = RAINBOW_COLORS[(index + 1) % RAINBOW_COLORS.size]
            mix = position - index
        }
        for (c in 0 until PALETTE_SIZE) {
            val target = (if (c == first) 1 - mix else 0f) + (if (c == second) mix else 0f)
            val change = (target - colorWeights[offset + c]) * k
            colorWeights[offset + c] += change
            colorChange = max(colorChange, abs(change))
        }
    }

    /** Whether the bulb is held: pulled by a finger, or pressed for a moment */
    private fun isHeld(b: Int) =
        grab == b || (isDown && isGrabPending && downBulb == b && time - downTime >= LIFT_HOLD_TIME)

    private fun updateLift(dt: Float) {
        val decay = exp(-LIFT_FREQUENCY * dt)
        val substeps = max(1, ceil(dt / STEP).toInt())
        val h = dt / substeps
        for (b in 0 until BULB_COUNT) {
            val isHeld = isHeld(b)
            if (isHeld && liftSince[b] < 0f) liftSince[b] = time
            val isUp = isHeld || (liftSince[b] >= 0f && time - liftSince[b] < LIFT_MIN_TIME)
            if (!isUp) liftSince[b] = -1f

            val target = if (isUp) 1f else 0f
            val offset = lift[b] - target
            val term = liftVelocity[b] + offset * LIFT_FREQUENCY
            liftVelocity[b] = (liftVelocity[b] - term * LIFT_FREQUENCY * dt) * decay
            lift[b] = target + (offset + term * dt) * decay

            val k = ropeCount + b
            val velocityX = (x[k] - prevX[k]) / STEP
            val velocityY = (y[k] - prevY[k]) / STEP
            val speed = hypot(velocityX, velocityY)
            val amount = min(FLEX_MAX, speed * FLEX_PER_SPEED) * lift[b]
            // cos 2θ and sin 2θ of the motion's angle θ
            val share = if (speed > 0f) amount / (speed * speed) else 0f
            val targetX = share * (velocityX * velocityX - velocityY * velocityY)
            val targetY = share * 2 * velocityX * velocityY
            repeat(substeps) {
                flexVelocityX[b] += (
                    -FLEX_FREQUENCY * FLEX_FREQUENCY * (flexX[b] - targetX) -
                        2 * FLEX_DAMPING_RATIO * FLEX_FREQUENCY * flexVelocityX[b]
                    ) * h
                flexVelocityY[b] += (
                    -FLEX_FREQUENCY * FLEX_FREQUENCY * (flexY[b] - targetY) -
                        2 * FLEX_DAMPING_RATIO * FLEX_FREQUENCY * flexVelocityY[b]
                    ) * h
                flexX[b] += flexVelocityX[b] * h
                flexY[b] += flexVelocityY[b] * h
            }
        }
    }

    // Exact step of a critically damped spring, as in `CardPressMotion`, so the frame rate does not change the swing
    private fun advanceTilt(dt: Float) {
        val decay = exp(-TILT_FREQUENCY * dt)
        val offsetX = smoothTiltX - tiltX
        val termX = smoothTiltVelocityX + offsetX * TILT_FREQUENCY
        smoothTiltVelocityX = (smoothTiltVelocityX - termX * TILT_FREQUENCY * dt) * decay
        smoothTiltX = tiltX + (offsetX + termX * dt) * decay
        val offsetY = smoothTiltY - tiltY
        val termY = smoothTiltVelocityY + offsetY * TILT_FREQUENCY
        smoothTiltVelocityY = (smoothTiltVelocityY - termY * TILT_FREQUENCY * dt) * decay
        smoothTiltY = tiltY + (offsetY + termY * dt) * decay
    }

    private fun updateLed() {
        if (mode == Mode.RAINBOW) {
            val hue = (time * 0.3f) % 1f
            for (c in 0 until 3) {
                val k = (hue * 6 + HUE_OFFSETS[c]) % 6
                ledColor[c] = 1 - min(k, 4 - k).coerceIn(0f, 1f)
            }
        } else {
            MODE_LED_COLORS[mode.ordinal].copyInto(ledColor)
        }
        ledLevel = when {
            damage.isBroken -> if (isBursting) Random.nextFloat() else 0f
            power.any { it } -> min(1f, 0.75f + 0.2f * sin(time * 3) + ledFlash)
            else -> 0.2f
        }
    }

    private fun setPower(b: Int, isOn: Boolean, isQuiet: Boolean = false) {
        if (power[b] == isOn || damage.isBroken) return
        power[b] = isOn
        if (isOn) flash[b] = POWER_FLASH
        if (!isQuiet) onFeedback?.invoke(Feedback.TOGGLE)
    }

    private fun kick(b: Int, strength: Float) {
        val k = ropeCount + b
        prevX[k] += (Random.nextFloat() - 0.5f) * strength
        prevY[k] += (Random.nextFloat() - 0.7f) * strength * 0.5f
    }

    private fun snap() {
        val b = grab
        flicker[b] = SNAP_FLICKER
        grab = -1
        onFeedback?.invoke(Feedback.SNAP)
        if (damage.recordSnap(b)) {
            if (damage.isBroken) tearAgain(b) else breakWire(b)
        } else if (damage.isSparking) {
            spark(b)
        }
    }

    private fun breakWire(b: Int) {
        val link = getTearLink(b)
        damage.addBreak(link)
        applyBreaks(isAnimated = true)
        burstLink = link
        burstTime = 0f
        burstWave = 0
        dripTime = BREAK_DRIP_START
        addFlash(
            (x[link] + x[link + 1]) / 2,
            (y[link] + y[link + 1]) / 2,
            BREAK_FLASH_RADIUS,
            BREAK_FLASH_ALPHA,
            BREAK_FLASH_DURATION
        )
        onFeedback?.invoke(Feedback.BREAK)
    }

    // The dead wire tears quietly, only baring copper at the new ends
    private fun tearAgain(b: Int) {
        damage.addBreak(getTearLink(b))
        applyBreaks(isAnimated = true)
        onFeedback?.invoke(Feedback.TEAR)
    }

    // The link next to the pulled bulb's socket on the side of the farther anchor of its piece, so the bulb stays
    // hanging from the nearer one, or on the side of the only anchor, which leaves the rest of the piece to fall
    private fun getTearLink(b: Int): Int {
        val a = attach[b]
        var left = -1
        var i = a
        while (i > 0 && !torn[i - 1]) {
            i--
            if (isAnchor[i]) left = i
        }
        var right = -1
        i = a
        while (i < ropeCount - 1 && !torn[i]) {
            i++
            if (isAnchor[i]) right = i
        }
        return when {
            left < 0 -> a
            right < 0 -> a - 1
            a - left >= right - a -> a - 1
            else -> a
        }
    }

    // Takes up the shared tears this garland lacks. A piece of the wire left without anchors falls off with its bulbs,
    // or is gone at once for a garland made torn.
    private fun applyBreaks(isAnimated: Boolean) {
        val links = damage.breakLinks
        while (appliedBreaks < links.size) {
            val link = links[appliedBreaks++]
            torn[link] = true
            dropIfLoose(link, isAnimated)
            dropIfLoose(link + 1, isAnimated)
        }
    }

    private fun dropIfLoose(node: Int, isAnimated: Boolean) {
        var first = node
        while (first > 0 && !torn[first - 1]) first--
        var last = node
        while (last < ropeCount - 1 && !torn[last]) last++
        for (i in first..last) if (isAnchor[i]) return
        for (i in first..last) drop(i, isAnimated)
        for (b in 0 until BULB_COUNT) {
            if (attach[b] !in first..last) continue
            drop(ropeCount + b, isAnimated)
            if (grab == b) grab = -1
            if (downBulb == b) isGrabPending = false
        }
    }

    private fun drop(i: Int, isAnimated: Boolean) {
        isFalling[i] = true
        if (!isAnimated) presence[i] = 0f
    }

    private fun updateFall(dt: Float) {
        for (i in presence.indices) {
            if (!isFalling[i] || presence[i] == 0f) continue
            presence[i] = max(0f, presence[i] - dt / FALL_FADE_TIME)
        }
    }

    // A shower of sparks from the wire at the bulb's socket, which shakes the light of the bulb and its neighbors
    private fun spark(b: Int) {
        sparkTimer = SPARK_INTERVAL_MIN + Random.nextFloat() * SPARK_INTERVAL_RANGE
        val a = attach[b]
        emitSparks(
            x[a],
            y[a],
            SPARK_COUNT_MIN + Random.nextInt(SPARK_COUNT_RANGE),
            SPARK_SPEED_MIN,
            SPARK_SPEED_RANGE,
            SPARK_LIFE_MIN,
            SPARK_LIFE_RANGE,
            SPARK_UPWARD_SHARE
        )
        addFlash(x[a], y[a], SPARK_FLASH_RADIUS, SPARK_FLASH_ALPHA, SPARK_FLASH_DURATION)
        for (n in max(0, b - 1)..min(BULB_COUNT - 1, b + 1)) sparkFlicker[n] = SPARK_FLICKER_TIME
    }

    private fun updateSparks(dt: Float) {
        var i = 0
        while (i < sparkCount) {
            sparkAge[i] += dt
            if (sparkAge[i] >= sparkLife[i]) {
                moveSpark(--sparkCount, i)
                continue
            }
            sparkVelocityY[i] += SPARK_GRAVITY * dt
            sparkX[i] += sparkVelocityX[i] * dt
            sparkY[i] += sparkVelocityY[i] * dt
            i++
        }
        i = 0
        while (i < flashCount) {
            flashAge[i] += dt
            if (flashAge[i] >= flashDuration[i]) {
                moveFlash(--flashCount, i)
                continue
            }
            i++
        }

        if (burstTime >= 0f) {
            burstTime += dt
            val link = burstLink
            while (burstWave < BREAK_WAVE_TIMES.size && burstTime >= BREAK_WAVE_TIMES[burstWave]) {
                emitSparks(
                    (x[link] + x[link + 1]) / 2,
                    (y[link] + y[link + 1]) / 2,
                    BREAK_WAVE_COUNT_MIN + Random.nextInt(BREAK_WAVE_COUNT_RANGE),
                    BREAK_SPEED_MIN,
                    BREAK_SPEED_RANGE,
                    BREAK_LIFE_MIN,
                    BREAK_LIFE_RANGE,
                    SPARK_UPWARD_SHARE
                )
                burstWave++
            }
            val dripEnd = BREAK_DRIP_START + BREAK_DRIP_TIME
            while (dripTime <= burstTime && dripTime < dripEnd) {
                for (end in link..link + 1) {
                    emitSparks(
                        x[end],
                        y[end],
                        1,
                        BREAK_DRIP_SPEED_MIN,
                        BREAK_DRIP_SPEED_RANGE,
                        BREAK_DRIP_LIFE_MIN,
                        BREAK_DRIP_LIFE_RANGE,
                        SPARK_UPWARD_SHARE
                    )
                }
                dripTime += BREAK_DRIP_INTERVAL
            }
            if (burstTime >= max(BREAK_BURST_DURATION, dripEnd)) burstTime = -1f
        } else if (damage.isSparking) {
            sparkTimer -= dt
            if (sparkTimer <= 0f) spark(damage.nextSparkBulb())
        }
    }

    // Every few hundredths of a second a sparking bulb takes a new share of its light, and while the wire breaks every
    // bulb does, wildly
    private fun updateFlicker(dt: Float) {
        flickerTimer -= dt
        val isNewShare = flickerTimer <= 0f
        if (isNewShare) {
            flickerTimer = if (isBursting) BREAK_FLICKER_INTERVAL else SPARK_FLICKER_INTERVAL
        }
        for (b in 0 until BULB_COUNT) {
            sparkFlicker[b] = max(0f, sparkFlicker[b] - dt)
            flickerFactor[b] = when {
                !isNewShare && (isBursting || sparkFlicker[b] > 0f) -> flickerFactor[b]

                isBursting -> Random.nextFloat() * BREAK_FLICKER_MAX

                sparkFlicker[b] > 0f ->
                    SPARK_FLICKER_MIN + Random.nextFloat() * (1 - SPARK_FLICKER_MIN)

                else -> 1f
            }
        }
    }

    // Sparks fly in every direction, more often up than down
    private fun emitSparks(
        fromX: Float,
        fromY: Float,
        count: Int,
        speedMin: Float,
        speedRange: Float,
        lifeMin: Float,
        lifeRange: Float,
        upwardShare: Float
    ) {
        repeat(count) {
            if (sparkCount >= MAX_SPARKS) return
            val i = sparkCount++
            val angle = Random.nextFloat() * PI.toFloat()
            val speed = speedMin + Random.nextFloat() * speedRange
            val upward = if (Random.nextFloat() < upwardShare) -1f else 1f
            sparkX[i] = fromX
            sparkY[i] = fromY
            sparkVelocityX[i] = cos(angle) * speed
            sparkVelocityY[i] = upward * sin(angle) * speed
            sparkAge[i] = 0f
            sparkLife[i] = lifeMin + Random.nextFloat() * lifeRange
        }
    }

    private fun addFlash(atX: Float, atY: Float, radius: Float, alpha: Float, duration: Float) {
        if (flashCount >= MAX_FLASHES) return
        val i = flashCount++
        flashX[i] = atX
        flashY[i] = atY
        flashRadius[i] = radius
        flashAlpha[i] = alpha
        flashAge[i] = 0f
        flashDuration[i] = duration
    }

    private fun moveSpark(from: Int, to: Int) {
        sparkX[to] = sparkX[from]
        sparkY[to] = sparkY[from]
        sparkVelocityX[to] = sparkVelocityX[from]
        sparkVelocityY[to] = sparkVelocityY[from]
        sparkAge[to] = sparkAge[from]
        sparkLife[to] = sparkLife[from]
    }

    private fun moveFlash(from: Int, to: Int) {
        flashX[to] = flashX[from]
        flashY[to] = flashY[from]
        flashRadius[to] = flashRadius[from]
        flashAlpha[to] = flashAlpha[from]
        flashAge[to] = flashAge[from]
        flashDuration[to] = flashDuration[from]
    }

    private fun findBulb(x: Float, y: Float): Int {
        var best = -1
        var bestDistance = BULB_HIT_DISTANCE
        for (b in 0 until BULB_COUNT) {
            val k = ropeCount + b
            if (isFalling[k]) continue
            val distance = hypot(this.x[k] - x, this.y[k] - y)
            if (distance < bestDistance) {
                bestDistance = distance
                best = b
            }
        }
        return best
    }

    private fun isOverWire(x: Float, y: Float) = (0 until ropeCount).any {
        !isFalling[it] && hypot(this.x[it] - x, this.y[it] - y) < WIRE_HIT_DISTANCE
    }

    // Between and around the bulbs, so a swipe along them belongs to the garland wherever it begins. A broken garland
    // lights nothing, and its hanging pieces would make the strip cover the card.
    private fun isOverStrip(x: Float, y: Float): Boolean {
        if (damage.isBroken) return false
        var left = Float.MAX_VALUE
        var right = -Float.MAX_VALUE
        var bottom = -Float.MAX_VALUE
        for (b in 0 until BULB_COUNT) {
            val k = ropeCount + b
            left = minOf(left, this.x[k])
            right = maxOf(right, this.x[k])
            bottom = maxOf(bottom, this.y[k] + BULB_RADIUS)
        }
        var top = Float.MAX_VALUE
        for (i in 0 until ropeCount) top = minOf(top, this.y[i])
        return x >= left - STRIP_MARGIN_X && x <= right + STRIP_MARGIN_X &&
            y >= top - STRIP_MARGIN_TOP && y <= bottom + STRIP_MARGIN_BOTTOM
    }

    // The first bulb hangs next to the box and wins the touches closer to it
    private fun isOverBox(x: Float, y: Float): Boolean {
        val bx = x - BOX_X
        val by = y - BOX_Y
        if ((bx / BOX_HIT_RADIUS_X).pow(2) + (by / BOX_HIT_RADIUS_Y).pow(2) >= 1) return false
        val k = ropeCount
        val bulbDistance = (this.x[k] - x).pow(2) + (this.y[k] - y).pow(2)
        return bulbDistance > (bx * bx + by * by) * 1.2f || bulbDistance > (BULB_RADIUS + 6).pow(2)
    }
}
